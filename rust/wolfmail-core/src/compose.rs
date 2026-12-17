//! Compone un `.eml` (RFC 822/MIME) a partir de un mensaje normalizado. Se usa para mensajes incrustados (PST) y exportaciones.
use crate::model::{Address, NormalizedMessage};
use base64::Engine;

fn b64_lines(data: &[u8]) -> String {
    let s = base64::engine::general_purpose::STANDARD.encode(data);
    s.as_bytes().chunks(76).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\r\n")
}

/// Palabra codificada RFC 2047 (UTF-8, base64) si hace falta; si no, el texto tal cual.
fn encode_word(s: &str) -> String {
    let clean: String = s.chars().filter(|c| !matches!(c, '\r' | '\n')).collect();
    if clean.is_ascii() && !clean.contains("=?") { return clean; }
    // Troceo en palabras de <= 45 bytes para respetar el limite de 75 caracteres por palabra codificada.
    let mut words = vec![];
    let mut cur = String::new();
    for ch in clean.chars() {
        if cur.len() + ch.len_utf8() > 45 { words.push(std::mem::take(&mut cur)); }
        cur.push(ch);
    }
    if !cur.is_empty() { words.push(cur); }
    words.iter().map(|w| format!("=?UTF-8?B?{}?=", base64::engine::general_purpose::STANDARD.encode(w))).collect::<Vec<_>>().join("\r\n ")
}

fn addr(a: &Address) -> String {
    let email: String = a.email.chars().filter(|c| !c.is_whitespace() && !matches!(c, '<' | '>' | ',' | '"')).collect();
    if a.name.is_empty() { return email; }
    let name: String = a.name.chars().filter(|c| !matches!(c, '\r' | '\n')).collect();
    let shown = if name.is_ascii() {
        if name.chars().any(|c| matches!(c, ',' | ';' | '<' | '>' | '(' | ')' | '@' | ':' | '\\' | '"' | '[' | ']' | '.')) { format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\"")) } else { name }
    } else { encode_word(&name) };
    format!("{shown} <{email}>")
}

fn list(l: &[Address]) -> String { l.iter().map(addr).collect::<Vec<_>>().join(", ") }

fn rfc_date(ms: i64) -> Option<String> {
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.format("%a, %d %b %Y %H:%M:%S +0000").to_string())
}

/// Cabeceras + cuerpo (texto y HTML) + adjuntos. Sin fecha conocida no se inventa la de hoy.
pub fn compose_eml(m: &NormalizedMessage) -> Vec<u8> {
    let mut h = String::new();
    if let Some(f) = &m.from { h += &format!("From: {}\r\n", addr(f)); }
    if !m.to.is_empty() { h += &format!("To: {}\r\n", list(&m.to)); }
    if !m.cc.is_empty() { h += &format!("Cc: {}\r\n", list(&m.cc)); }
    h += &format!("Subject: {}\r\n", encode_word(&m.subject));
    if let Some(d) = m.date.and_then(rfc_date) { h += &format!("Date: {d}\r\n"); }
    if let Some(id) = &m.message_id { h += &format!("Message-ID: {}\r\n", id.replace(['\r', '\n'], "")); }
    h += "MIME-Version: 1.0\r\n";

    let text_part = |body: &str, sub: &str| format!("Content-Type: text/{sub}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n", b64_lines(body.as_bytes()));
    let body = match (&m.html, m.text.is_empty()) {
        (Some(html), _) if !html.is_empty() => {
            let t = if m.text.is_empty() { crate::text::strip_tags(html) } else { m.text.clone() };
            format!("Content-Type: multipart/alternative; boundary=\"wm-alt\"\r\n\r\n--wm-alt\r\n{}--wm-alt\r\n{}--wm-alt--\r\n", text_part(&t, "plain"), text_part(html, "html"))
        }
        _ => text_part(&m.text, "plain"),
    };
    if m.attachments.is_empty() {
        return format!("{h}{body}").into_bytes();
    }
    let mut out = format!("{h}Content-Type: multipart/mixed; boundary=\"wm-mix\"\r\n\r\n--wm-mix\r\n{body}");
    for a in &m.attachments {
        let name = encode_word(&a.name);
        let mime = if a.mime.is_empty() || a.mime.contains(['\r', '\n']) { "application/octet-stream" } else { a.mime.as_str() };
        out += &format!("--wm-mix\r\nContent-Type: {mime}; name=\"{name}\"\r\nContent-Disposition: {}; filename=\"{name}\"\r\n", if a.inline { "inline" } else { "attachment" });
        if let Some(c) = &a.cid { out += &format!("Content-ID: <{}>\r\n", c.replace(['\r', '\n', '<', '>'], "")); }
        out += &format!("Content-Transfer-Encoding: base64\r\n\r\n{}\r\n", b64_lines(&a.data));
    }
    out += "--wm-mix--\r\n";
    out.into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::NormalizedAttachment;
    use crate::{rfc822::parse_rfc822, ParseOptions};

    #[test]
    fn ida_y_vuelta_conserva_campos() {
        let m = NormalizedMessage {
            message_id: Some("<id1@x>".into()),
            subject: "Presupuesto año Ω con un asunto bastante largo para forzar varias palabras codificadas en la cabecera".into(),
            from: Some(Address { name: "José Muñoz".into(), email: "jose@x.com".into() }),
            to: vec![Address { name: String::new(), email: "a@b.c".into() }, Address { name: "Zoë".into(), email: "z@b.c".into() }],
            cc: vec![Address { name: String::new(), email: "c@b.c".into() }],
            date: Some(1583229600000),
            text: "Hola señor\nlínea 2".into(),
            html: Some("<p>Hola <b>señor</b></p>".into()),
            attachments: vec![NormalizedAttachment { name: "informe ñ.pdf".into(), mime: "application/pdf".into(), size: 4, cid: None, inline: false, data: b"%PDF".to_vec() }],
            ..Default::default()
        };
        let raw = compose_eml(&m);
        let p = parse_rfc822(&raw, &ParseOptions { default_folder: "x".into() }).unwrap();
        assert_eq!(p.subject, m.subject);
        assert_eq!(p.from, m.from);
        assert_eq!(p.to, m.to);
        assert_eq!(p.cc, m.cc);
        assert_eq!(p.date, m.date);
        assert_eq!(p.message_id, m.message_id);
        assert_eq!(p.text.trim(), m.text);
        assert_eq!(p.html.as_deref().map(str::trim), m.html.as_deref());
        assert_eq!(p.attachments.len(), 1);
        assert_eq!(p.attachments[0].name, "informe ñ.pdf");
        assert_eq!(p.attachments[0].data, b"%PDF");
    }

    #[test]
    fn sin_fecha_no_inventa_y_las_cabeceras_no_se_inyectan() {
        let m = NormalizedMessage { subject: "a\r\nBcc: evil@x".into(), text: "x".into(), message_id: Some("<i@x>\r\nX: y".into()), ..Default::default() };
        let raw = String::from_utf8(compose_eml(&m)).unwrap();
        assert!(!raw.contains("\r\nDate:"));
        assert!(!raw.contains("\r\nBcc:"));
        assert!(!raw.contains("\r\nX: y"));
    }
}
