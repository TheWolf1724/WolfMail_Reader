//! Sintaxis de busqueda del usuario -> SQL parametrizado (equivale a query.ts).
use chrono::{Local, NaiveDate, TimeZone};
use regex::Regex;
use rusqlite::types::Value;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

#[derive(Default, Debug)]
pub struct Negated { pub from: Vec<String>, pub to: Vec<String>, pub subject: Vec<String>, pub attachment: Vec<String>, pub folder: Vec<String>, pub label: Vec<String> }

#[derive(Default, Debug)]
pub struct ParsedQuery {
    pub fts: Vec<String>, pub fts_not: Vec<String>,
    pub from: Vec<String>, pub to: Vec<String>, pub subject: Vec<String>, pub attachment: Vec<String>, pub folder: Vec<String>, pub label: Vec<String>,
    pub not: Negated,
    pub before: Option<i64>, pub after: Option<i64>,
    pub has_attachment: bool, pub unread: bool,
    /// Habia texto de busqueda pero nada interpretable: no debe devolver todo.
    pub nothing: bool,
}

const OPERATORS: [&str; 22] = ["de", "from", "para", "to", "asunto", "subject", "adjunto", "attachment", "carpeta", "folder", "etiqueta", "label", "antes", "before", "despues", "after", "tiene", "has", "es", "is", "", ""];

static TOK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(-?\p{L}*:?)?"([^"]*)"|(\S+)"#).unwrap());
static OP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)^(\p{L}+):(.*)$").unwrap());
static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{4})-(\d{1,2})-(\d{1,2})$").unwrap());
static ALNUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]").unwrap());
static HAS_ATT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(adjunto|adjuntos|attachment|attachments)$").unwrap());
static IS_UNREAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(noleido|unread)$").unwrap());

pub fn tokenize(input: &str) -> Vec<String> {
    TOK.captures_iter(input).map(|c| match c.get(3) {
        Some(m) => m.as_str().to_string(),
        None => format!("{}\"{}\"", c.get(1).map_or("", |m| m.as_str()), &c[2]),
    }).collect()
}

fn unquote(v: &str) -> String {
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') { v[1..v.len() - 1].to_string() } else { v.to_string() }
}

pub fn fts_escape(term: &str) -> String { format!("\"{}\"", term.replace('"', "\"\"")) }

/// Medianoche local de `YYYY-MM-DD` (None si la fecha no existe).
fn parse_date(v: &str) -> Option<i64> {
    let c = DATE.captures(v)?;
    let d = NaiveDate::from_ymd_opt(c[1].parse().ok()?, c[2].parse().ok()?, c[3].parse().ok()?)?;
    Local.from_local_datetime(&d.and_hms_opt(0, 0, 0)?).earliest().map(|t| t.timestamp_millis())
}

pub fn parse_query(input: &str) -> ParsedQuery {
    let mut q = ParsedQuery::default();
    for tok in tokenize(input.trim()) {
        let neg = tok.starts_with('-') && tok.len() > 1;
        let body = if neg { &tok[1..] } else { &tok[..] };
        if let Some(op) = OP.captures(body) {
            let key = op[1].to_lowercase();
            if OPERATORS.iter().any(|o| !o.is_empty() && *o == key) {
                let val = unquote(&op[2]);
                if val.is_empty() { continue; }
                match key.as_str() {
                    "de" | "from" => (if neg { &mut q.not.from } else { &mut q.from }).push(val),
                    "para" | "to" => (if neg { &mut q.not.to } else { &mut q.to }).push(val),
                    "asunto" | "subject" => (if neg { &mut q.not.subject } else { &mut q.subject }).push(val),
                    "adjunto" | "attachment" => (if neg { &mut q.not.attachment } else { &mut q.attachment }).push(val),
                    "carpeta" | "folder" => (if neg { &mut q.not.folder } else { &mut q.folder }).push(val),
                    "etiqueta" | "label" => (if neg { &mut q.not.label } else { &mut q.label }).push(val),
                    "antes" | "before" => q.before = parse_date(&val).or(q.before),
                    "despues" | "after" => q.after = parse_date(&val).or(q.after),
                    "tiene" | "has" => if HAS_ATT.is_match(&val) { q.has_attachment = true },
                    "es" | "is" => if IS_UNREAD.is_match(&val) { q.unread = true },
                    _ => {}
                }
                continue;
            }
        }
        let term = unquote(body);
        if term.is_empty() || !ALNUM.is_match(&term) { continue; }
        let expr = if term.contains(' ') { fts_escape(&term) } else { format!("{}*", fts_escape(&term)) };
        if neg { q.fts_not.push(expr) } else { q.fts.push(expr) }
    }
    let n = &q.not;
    let any = !q.fts.is_empty() || !q.fts_not.is_empty() || !q.from.is_empty() || !q.to.is_empty() || !q.subject.is_empty() || !q.attachment.is_empty()
        || !q.folder.is_empty() || !q.label.is_empty() || [&n.from, &n.to, &n.subject, &n.attachment, &n.folder, &n.label].iter().any(|a| !a.is_empty())
        || q.before.is_some() || q.after.is_some() || q.has_attachment || q.unread;
    if !input.trim().is_empty() && !any { q.nothing = true; }
    q
}

/// Minusculas y sin acentos.
pub fn fold(s: &str) -> String {
    if s.is_ascii() { return s.to_ascii_lowercase(); } // camino rapido: sin acentos no hay nada que normalizar
    s.nfd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect::<String>().to_lowercase()
}

fn like(s: &str) -> String {
    let f = fold(s);
    let mut o = String::from("%");
    for c in f.chars() { if matches!(c, '\\' | '%' | '_') { o.push('\\'); } o.push(c); }
    o.push('%');
    o
}

pub struct SqlPart { pub where_: Vec<String>, pub params: Vec<Value> }

pub fn query_to_sql(q: &ParsedQuery) -> SqlPart {
    let mut w: Vec<String> = vec![];
    let mut p: Vec<Value> = vec![];
    let t = |s: String| Value::Text(s);
    if !q.fts.is_empty() || !q.fts_not.is_empty() {
        let mut expr = q.fts.join(" AND ");
        if !q.fts_not.is_empty() {
            let neg = q.fts_not.join(" OR ");
            expr = if expr.is_empty() { String::new() } else { format!("({expr}) NOT ({neg})") };
            if expr.is_empty() {
                w.push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".into());
                p.push(t(neg));
            }
        }
        if !expr.is_empty() {
            w.push("m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".into());
            p.push(t(expr));
        }
    }
    let two = |w: &mut Vec<String>, p: &mut Vec<Value>, tpl: &str, vals: &[String]| for v in vals { w.push(tpl.into()); p.push(t(like(v))); p.push(t(like(v))); };
    let one = |w: &mut Vec<String>, p: &mut Vec<Value>, tpl: &str, vals: &[String]| for v in vals { w.push(tpl.into()); p.push(t(like(v))); };
    two(&mut w, &mut p, r"(wm_fold(m.from_email) LIKE ? ESCAPE '\' OR wm_fold(m.from_name) LIKE ? ESCAPE '\')", &q.from);
    two(&mut w, &mut p, r"(wm_fold(m.to_text) LIKE ? ESCAPE '\' OR wm_fold(m.cc_text) LIKE ? ESCAPE '\')", &q.to);
    one(&mut w, &mut p, r"wm_fold(m.subject) LIKE ? ESCAPE '\'", &q.subject);
    one(&mut w, &mut p, r"EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND wm_fold(a.name) LIKE ? ESCAPE '\')", &q.attachment);
    one(&mut w, &mut p, r"m.folder_id IN (SELECT id FROM folders WHERE wm_fold(path) LIKE ? ESCAPE '\')", &q.folder);
    // `etiqueta:` busca en las etiquetas de origen (Gmail...) y en las del usuario.
    const HAS_LABEL: &str = r"(wm_fold(m.labels) LIKE ? ESCAPE '\' OR EXISTS (SELECT 1 FROM user_labels u WHERE u.message_id = m.id AND wm_fold(u.label) LIKE ? ESCAPE '\'))";
    two(&mut w, &mut p, HAS_LABEL, &q.label);
    two(&mut w, &mut p, r"NOT (wm_fold(m.from_email) LIKE ? ESCAPE '\' OR wm_fold(m.from_name) LIKE ? ESCAPE '\')", &q.not.from);
    two(&mut w, &mut p, r"NOT (wm_fold(m.to_text) LIKE ? ESCAPE '\' OR wm_fold(m.cc_text) LIKE ? ESCAPE '\')", &q.not.to);
    one(&mut w, &mut p, r"wm_fold(m.subject) NOT LIKE ? ESCAPE '\'", &q.not.subject);
    one(&mut w, &mut p, r"NOT EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND wm_fold(a.name) LIKE ? ESCAPE '\')", &q.not.attachment);
    one(&mut w, &mut p, r"m.folder_id NOT IN (SELECT id FROM folders WHERE wm_fold(path) LIKE ? ESCAPE '\')", &q.not.folder);
    two(&mut w, &mut p, &format!("NOT {HAS_LABEL}"), &q.not.label);
    if let Some(b) = q.before { w.push("m.date < ?".into()); p.push(Value::Integer(b)); }
    if let Some(a) = q.after { w.push("m.date >= ?".into()); p.push(Value::Integer(a)); }
    if q.has_attachment { w.push("m.has_attachments = 1".into()); }
    if q.unread { w.push("m.unread = 1".into()); }
    if q.nothing { w.push("0".into()); }
    SqlPart { where_: w, params: p }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tokeniza_y_operadores() {
        assert_eq!(tokenize(r#"de:ana "hola mundo" -spam"#), vec!["de:ana", "\"hola mundo\"", "-spam"]);
        let q = parse_query("de:ana asunto:factura despues:2020-01-01 tiene:adjunto es:noleido palabra");
        assert_eq!(q.from, vec!["ana"]);
        assert_eq!(q.subject, vec!["factura"]);
        assert!(q.has_attachment && q.unread);
        assert_eq!(q.fts, vec!["\"palabra\"*"]);
        assert!(q.after.is_some());
    }
    #[test]
    fn sin_terminos_validos_no_devuelve_todo() {
        assert!(parse_query("???").nothing);
        assert!(!parse_query("").nothing);
        assert!(parse_query("antes:no-es-fecha").nothing);
    }
    #[test]
    fn inyeccion_sql_va_parametrizada() {
        let s = query_to_sql(&parse_query("de:\"x'; DROP TABLE messages;--\""));
        assert!(!s.where_.join(" ").contains("DROP"));
        assert!(!s.params.is_empty());
    }
    #[test]
    fn fold_quita_acentos() { assert_eq!(fold("JOSÉ Muñoz"), "jose munoz"); }
}
