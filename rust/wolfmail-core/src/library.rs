//! Biblioteca local: indice SQLite (FTS5) y adjuntos en disco. Mismo esquema que la version TypeScript.
use crate::model::*;
use crate::query::{fold, parse_query, query_to_sql};
use crate::text::{make_snippet, strip_tags};
use crate::threading::{clean_message_id, normalize_subject};
use rusqlite::{functions::FunctionFlags, params, params_from_iter, types::Value, Connection, OptionalExtension};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Maximo de identificadores (Message-ID, In-Reply-To, References) que se consultan al ubicar un mensaje en un hilo.
const MAX_REFS: usize = 100;
const SCHEMA_VERSION: &str = "1";

pub const SCHEMA: &str = include_str!("schema.sql");

pub const MAX_USER_LABELS: i64 = 20;

/// Etiqueta valida: 1 a 40 caracteres visibles, sin controles ni marcas bidi; espacios colapsados.
pub fn clean_label(l: &str) -> String {
    let s: String = l.chars().map(|c| if c.is_control() || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { ' ' } else { c }).collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect::<String>().trim().to_string()
}

pub type Result<T> = std::result::Result<T, String>;
fn e<T: std::fmt::Display>(x: T) -> String { x.to_string() }

#[derive(Debug, PartialEq, Eq)]
pub enum AddStatus { Added, Duplicate }
#[derive(Debug)]
pub struct AddResult { pub status: AddStatus, pub id: i64 }

pub fn fmt_addr(a: &Address) -> String { if a.name.is_empty() { a.email.clone() } else { format!("{} <{}>", a.name, a.email) } }
pub fn addr_text(l: &[Address]) -> String { l.iter().map(fmt_addr).collect::<Vec<_>>().join(", ") }

pub struct Library {
    pub conn: Connection,
    pub dir: PathBuf,
    pub blob_dir: PathBuf,
    folder_cache: HashMap<(i64, String), i64>,
}

static RE_PREFIX: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)^\s*(re|rv|fwd?|enc)\s*:").unwrap());
static COUNTER: AtomicU64 = AtomicU64::new(0);

fn mkdir_private(p: &Path) -> Result<()> {
    std::fs::create_dir_all(p).map_err(e)?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700)); }
    Ok(())
}

impl Library {
    pub fn open(dir: &Path) -> Result<Self> {
        mkdir_private(dir)?;
        let blob_dir = dir.join("adjuntos");
        mkdir_private(&blob_dir)?;
        let conn = Connection::open(dir.join("biblioteca.db")).map_err(e)?;
        conn.create_scalar_function("wm_fold", 1, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |ctx| {
            Ok(match ctx.get_raw(0) {
                rusqlite::types::ValueRef::Text(t) => Value::Text(fold(&String::from_utf8_lossy(t))),
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(i) => Value::Integer(i),
                rusqlite::types::ValueRef::Real(r) => Value::Real(r),
                rusqlite::types::ValueRef::Blob(b) => Value::Blob(b.to_vec()),
            })
        }).map_err(e)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 15000; PRAGMA cache_size = -65536; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 268435456;").map_err(e)?;
        conn.execute_batch(SCHEMA).map_err(e)?;
        let v: Option<String> = conn.query_row("SELECT value FROM meta WHERE key='schema'", [], |r| r.get(0)).optional().map_err(e)?;
        if v.is_none() { conn.execute("INSERT INTO meta (key, value) VALUES ('schema', ?)", [SCHEMA_VERSION]).map_err(e)?; }
        #[cfg(unix)]
        for ext in ["", "-wal", "-shm"] {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir.join(format!("biblioteca.db{ext}")), std::fs::Permissions::from_mode(0o600));
        }
        Ok(Library { conn, dir: dir.to_path_buf(), blob_dir, folder_cache: HashMap::new() })
    }

    pub fn begin(&self) -> Result<()> { self.conn.execute_batch("BEGIN").map_err(e) }
    pub fn commit(&self) -> Result<()> { self.conn.execute_batch("COMMIT").map_err(e) }
    pub fn rollback(&mut self) { let _ = self.conn.execute_batch("ROLLBACK"); self.folder_cache.clear(); }

    pub fn transaction<T>(&mut self, f: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        self.begin()?;
        match f(self) {
            Ok(v) => { self.commit()?; Ok(v) }
            Err(x) => { self.rollback(); Err(x) }
        }
    }

    // ---------- Metadatos (marcadores de sincronizacion IMAP) ----------

    pub fn get_meta(&self, key: &str) -> Result<Option<String>> {
        self.conn.query_row("SELECT value FROM meta WHERE key = ?", [key], |r| r.get(0)).optional().map_err(e)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value]).map_err(e)?;
        Ok(())
    }

    // ---------- Origenes y carpetas ----------

    pub fn add_source(&mut self, kind: SourceKind, name: &str, path: Option<&str>) -> Result<i64> {
        if let Some(p) = path {
            let ex: Option<i64> = self.conn.query_row("SELECT id FROM sources WHERE path = ? AND kind = ?", params![p, kind.as_str()], |r| r.get(0)).optional().map_err(e)?;
            if let Some(id) = ex { return Ok(id); }
        }
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute("INSERT INTO sources (kind, name, path, added) VALUES (?,?,?,?)", params![kind.as_str(), name, path, now]).map_err(e)?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn remove_source(&mut self, id: i64) -> Result<()> {
        self.transaction(|s| {
            s.conn.execute("DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE source_id = ?)", [id]).map_err(e)?;
            let src: Option<(String, Option<String>)> = s.conn.query_row("SELECT kind, path FROM sources WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(e)?;
            if let Some((kind, Some(path))) = src {
                if kind == "imap" && path.starts_with("imap://") {
                    // Sin esto, volver a sincronizar la cuenta saltaria todo lo ya descargado.
                    s.conn.execute("DELETE FROM meta WHERE key LIKE ?", [format!("imap:{}:%", &path[7..])]).map_err(e)?;
                }
            }
            s.conn.execute("DELETE FROM msg_refs WHERE thread_id IN (SELECT thread_id FROM messages WHERE source_id = ?)", [id]).map_err(e)?;
            s.conn.execute("DELETE FROM sources WHERE id = ?", [id]).map_err(e)?;
            Ok(())
        })?;
        self.folder_cache.clear();
        Ok(())
    }

    /// Marca un origen como temporal: `purge_temporary` lo elimina (al arrancar y al salir).
    pub fn mark_temporary(&self, source_id: i64) -> Result<()> { self.set_meta(&format!("temp:{source_id}"), "1") }

    /// Elimina los origenes temporales y sus adjuntos huerfanos. Devuelve cuantos.
    pub fn purge_temporary(&mut self) -> Result<usize> {
        let keys: Vec<String> = {
            let mut st = self.conn.prepare("SELECT key FROM meta WHERE key LIKE 'temp:%'").map_err(e)?;
            let v = st.query_map([], |r| r.get(0)).map_err(e)?.flatten().collect();
            v
        };
        let mut n = 0;
        for k in keys {
            if let Ok(id) = k[5..].parse::<i64>() { self.remove_source(id)?; n += 1; }
            self.conn.execute("DELETE FROM meta WHERE key = ?", [&k]).map_err(e)?;
        }
        if n > 0 { self.compact()?; }
        Ok(n)
    }

    /// Elimina del disco los adjuntos que ya nadie referencia.
    pub fn compact(&self) -> Result<usize> {
        let mut st = self.conn.prepare("SELECT DISTINCT hash FROM attachments").map_err(e)?;
        let used: HashSet<String> = st.query_map([], |r| r.get(0)).map_err(e)?.flatten().collect();
        let mut removed = 0;
        for sub in std::fs::read_dir(&self.blob_dir).map_err(e)?.flatten() {
            let Ok(rd) = std::fs::read_dir(sub.path()) else { continue };
            for f in rd.flatten() {
                if !used.contains(f.file_name().to_string_lossy().as_ref()) && std::fs::remove_file(f.path()).is_ok() { removed += 1; }
            }
        }
        Ok(removed)
    }

    pub fn list_sources(&self) -> Result<Vec<SourceInfo>> {
        let mut st = self.conn.prepare("SELECT s.id, s.kind, s.name, s.path, s.added, (SELECT COUNT(*) FROM messages m WHERE m.source_id = s.id), EXISTS (SELECT 1 FROM meta WHERE key = 'temp:' || s.id) FROM sources s ORDER BY s.added").map_err(e)?;
        let v = st.query_map([], |r| Ok(SourceInfo { id: r.get(0)?, kind: SourceKind::parse(&r.get::<_, String>(1)?), name: r.get(2)?, path: r.get(3)?, added: r.get(4)?, message_count: r.get(5)?, temporary: r.get::<_, i64>(6)? == 1 })).map_err(e)?.flatten().collect();
        Ok(v)
    }

    pub fn ensure_folder(&mut self, source_id: i64, path: &str) -> Result<i64> {
        let p = if path.trim().is_empty() { "Sin carpeta" } else { path.trim() };
        if let Some(&id) = self.folder_cache.get(&(source_id, p.to_string())) { return Ok(id); }
        let parts: Vec<&str> = p.split('/').collect();
        let row: Option<i64> = self.conn.query_row("SELECT id FROM folders WHERE source_id = ? AND path = ?", params![source_id, p], |r| r.get(0)).optional().map_err(e)?;
        let id = match row {
            Some(id) => id,
            None => {
                // Los ancestros tambien existen como carpeta, para que el arbol se pueda plegar y mostrar completo.
                if parts.len() > 1 { self.ensure_folder(source_id, &parts[..parts.len() - 1].join("/"))?; }
                self.conn.execute("INSERT INTO folders (source_id, path, name, depth) VALUES (?,?,?,?)", params![source_id, p, parts[parts.len() - 1], parts.len() as i64 - 1]).map_err(e)?;
                self.conn.last_insert_rowid()
            }
        };
        self.folder_cache.insert((source_id, p.to_string()), id);
        Ok(id)
    }

    pub fn list_folders(&self, source_id: i64) -> Result<Vec<FolderInfo>> {
        let mut st = self.conn.prepare(
            "SELECT f.id, f.source_id, f.path, f.name, f.depth,
               (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id),
               (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id AND m.unread = 1)
             FROM folders f WHERE f.source_id = ? ORDER BY replace(f.path, '/', char(1)) COLLATE NOCASE").map_err(e)?;
        let rows: Vec<FolderInfo> = st.query_map([source_id], |r| Ok(FolderInfo { id: r.get(0)?, source_id: r.get(1)?, path: r.get(2)?, name: r.get(3)?, depth: r.get(4)?, count: r.get(5)?, unread: r.get(6)? })).map_err(e)?.flatten().collect();
        let paths: Vec<String> = rows.iter().map(|f| f.path.clone()).collect();
        Ok(rows.into_iter().filter(|f| f.count > 0 || paths.iter().any(|o| o.starts_with(&format!("{}/", f.path)))).collect())
    }

    // ---------- Escritura ----------

    fn store_blob(&self, data: &[u8]) -> Result<String> {
        let hash = hex::encode(Sha256::digest(data));
        let dir = self.blob_dir.join(&hash[..2]);
        let file = dir.join(&hash);
        if !file.exists() {
            mkdir_private(&dir)?;
            std::fs::write(&file, data).map_err(e)?;
            #[cfg(unix)]
            { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)); }
        }
        Ok(hash)
    }

    /// Clave de deduplicacion compatible con la version TypeScript (`mid:` o `h:` + sha1).
    pub fn dedup_key(m: &NormalizedMessage) -> String {
        if let Some(mid) = m.message_id.as_deref().and_then(clean_message_id) { return format!("mid:{mid}"); }
        let text: String = { let u: Vec<u16> = m.text.encode_utf16().take(2000).collect(); String::from_utf16_lossy(&u) };
        let date = m.date.map(|d| d.to_string()).unwrap_or_default();
        let s = format!("{}|{}|{}|{}|{}", date, m.subject, m.from.as_ref().map_or("", |f| &f.email), addr_text(&m.to), text);
        format!("h:{}", hex::encode(Sha1::digest(s.as_bytes())))
    }

    fn resolve_thread(&mut self, source_id: i64, m: &NormalizedMessage, mid: Option<&str>) -> Result<String> {
        let mut ids: Vec<String> = vec![];
        let irt = m.in_reply_to.as_deref().and_then(clean_message_id);
        for x in mid.map(str::to_string).into_iter().chain(m.references.iter().cloned()).chain(irt) {
            if !x.is_empty() && !ids.contains(&x) { ids.push(x); }
        }
        // Tope: un mensaje con miles de References no debe provocar miles de consultas (se conservan las ultimas, las mas cercanas).
        if ids.len() > MAX_REFS { let keep_first = mid.is_some() as usize; let tail = ids.split_off(ids.len() - (MAX_REFS - keep_first)); ids.truncate(keep_first); ids.extend(tail); }
        let mut thread: Option<String> = None;
        if !ids.is_empty() {
            let mut found: Vec<String> = vec![];
            {
                let mut q = self.conn.prepare_cached("SELECT thread_id FROM msg_refs WHERE source_id = ? AND message_id = ? LIMIT 1").map_err(e)?;
                for id in &ids {
                    if let Some(t) = q.query_row(params![source_id, id], |r| r.get::<_, String>(0)).optional().map_err(e)? {
                        if !found.contains(&t) { found.push(t); }
                    }
                }
            }
            if let Some(first) = found.first() {
                thread = Some(first.clone());
                // Un mensaje que une dos hilos conocidos los fusiona en uno solo.
                for other in &found[1..] {
                    self.conn.execute("UPDATE messages SET thread_id = ? WHERE source_id = ? AND thread_id = ?", params![first, source_id, other]).map_err(e)?;
                    self.conn.execute("UPDATE msg_refs SET thread_id = ? WHERE source_id = ? AND thread_id = ?", params![first, source_id, other]).map_err(e)?;
                }
            }
        }
        if thread.is_none() {
            // Mismo asunto normalizado y fecha cercana (30 dias); exige algun participante en comun.
            let norm = normalize_subject(&m.subject);
            let re_prefix = RE_PREFIX.is_match(&m.subject);
            if let (false, Some(date)) = (norm.is_empty(), m.date) {
                if m.in_reply_to.is_some() || !m.references.is_empty() || re_prefix {
                    let me = m.from.as_ref().map(|f| fold(&f.email)).unwrap_or_default();
                    let others: Vec<String> = m.to.iter().chain(m.cc.iter()).map(|a| fold(&a.email)).filter(|x| !x.is_empty()).collect();
                    if !me.is_empty() {
                        let like = format!("%{}%", me.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
                        let ph = if others.is_empty() { "''".to_string() } else { vec!["?"; others.len()].join(",") };
                        let sql = format!("SELECT thread_id FROM messages WHERE source_id = ? AND subject_norm = ? AND date BETWEEN ? AND ? AND (wm_fold(from_email) = ? OR wm_fold(from_email) IN ({ph}) OR wm_fold(to_text) LIKE ? ESCAPE '\\' OR wm_fold(cc_text) LIKE ? ESCAPE '\\') ORDER BY ABS(date - ?) LIMIT 1");
                        let mut p: Vec<Value> = vec![source_id.into(), norm.clone().into(), (date - 30 * 86_400_000).into(), (date + 30 * 86_400_000).into(), me.clone().into()];
                        p.extend(others.iter().map(|o| Value::from(o.clone())));
                        p.extend([like.clone().into(), like.into(), date.into()]);
                        thread = self.conn.query_row(&sql, params_from_iter(p), |r| r.get::<_, String>(0)).optional().map_err(e)?;
                    }
                }
            }
        }
        let thread = thread.unwrap_or_else(|| {
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let t = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0);
            let h = Sha1::digest(format!("{source_id}|{}|{}|{:?}|{t}|{n}|{}", mid.unwrap_or(""), m.subject, m.date, std::process::id()));
            format!("t{}", &hex::encode(h)[..16])
        });
        {
            let mut ins = self.conn.prepare_cached("INSERT OR IGNORE INTO msg_refs (source_id, message_id, thread_id) VALUES (?,?,?)").map_err(e)?;
            for id in &ids { ins.execute(params![source_id, id, thread]).map_err(e)?; }
        }
        Ok(thread)
    }

    pub fn add_message(&mut self, source_id: i64, m: &NormalizedMessage) -> Result<AddResult> {
        self.conn.execute_batch("SAVEPOINT msg").map_err(e)?;
        match self.add_message_inner(source_id, m) {
            Ok(r) => { self.conn.execute_batch("RELEASE msg").map_err(e)?; Ok(r) }
            Err(x) => { let _ = self.conn.execute_batch("ROLLBACK TO msg; RELEASE msg"); self.folder_cache.clear(); Err(x) }
        }
    }

    fn add_message_inner(&mut self, source_id: i64, m: &NormalizedMessage) -> Result<AddResult> {
        let key = Self::dedup_key(m);
        let dup: Option<i64> = self.conn.prepare_cached("SELECT id FROM messages WHERE source_id = ? AND dedup_key = ?").map_err(e)?.query_row(params![source_id, key], |r| r.get(0)).optional().map_err(e)?;
        if let Some(id) = dup { return Ok(AddResult { status: AddStatus::Duplicate, id }); }

        let mid = m.message_id.as_deref().and_then(clean_message_id);
        let folder_id = self.ensure_folder(source_id, &m.folder)?;
        let thread = self.resolve_thread(source_id, m, mid.as_deref())?;
        let none = Address::default();
        let from = m.from.as_ref().unwrap_or(&none);
        let body = if m.text.is_empty() { m.html.as_deref().map(strip_tags).unwrap_or_default() } else { m.text.clone() };
        let has_att = m.attachments.iter().any(|a| !a.inline || a.cid.is_none());
        self.conn.prepare_cached(
            "INSERT INTO messages (source_id, folder_id, dedup_key, message_id, in_reply_to, thread_id, subject_norm, subject,
               from_name, from_email, to_text, cc_text, to_json, cc_json, bcc_json, date, snippet, body_text, body_html,
               headers, labels, has_attachments, unread)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").map_err(e)?
            .execute(params![
                source_id, folder_id, key, mid, m.in_reply_to.as_deref().and_then(clean_message_id), thread, normalize_subject(&m.subject), m.subject,
                from.name, from.email, addr_text(&m.to), addr_text(&m.cc),
                serde_json::to_string(&m.to).map_err(e)?, serde_json::to_string(&m.cc).map_err(e)?, serde_json::to_string(&m.bcc).map_err(e)?,
                m.date, make_snippet(&body), m.text, m.html, m.headers,
                serde_json::to_string(&m.labels).map_err(e)?, has_att as i64, m.unread as i64
            ]).map_err(e)?;
        let id = self.conn.last_insert_rowid();
        for a in &m.attachments {
            let hash = self.store_blob(&a.data)?;
            self.conn.prepare_cached("INSERT INTO attachments (message_id, name, mime, size, cid, inline, hash) VALUES (?,?,?,?,?,?,?)").map_err(e)?
                .execute(params![id, if a.name.is_empty() { "adjunto" } else { &a.name }, if a.mime.is_empty() { "application/octet-stream" } else { &a.mime }, a.data.len() as i64, a.cid, a.inline as i64, hash]).map_err(e)?;
        }
        self.conn.prepare_cached("INSERT INTO messages_fts (rowid, subject, sender, recipients, body) VALUES (?,?,?,?,?)").map_err(e)?
            .execute(params![id, m.subject, fmt_addr(from), addr_text(&[m.to.clone(), m.cc.clone()].concat()), body]).map_err(e)?;
        Ok(AddResult { status: AddStatus::Added, id })
    }

    // ---------- Lectura ----------

    fn build_where(f: &ListFilter) -> (String, Vec<Value>) {
        let (mut w, mut p): (Vec<String>, Vec<Value>) = (vec![], vec![]);
        if let Some(s) = f.source_id.filter(|&s| s != 0) { w.push("m.source_id = ?".into()); p.push(s.into()); }
        if let Some(s) = f.folder_id.filter(|&s| s != 0) { w.push("m.folder_id = ?".into()); p.push(s.into()); }
        if f.unread_only { w.push("m.unread = 1".into()); }
        if f.with_attachments { w.push("m.has_attachments = 1".into()); }
        if let Some(q) = f.query.as_deref().filter(|q| !q.trim().is_empty()) {
            let part = query_to_sql(&parse_query(q));
            w.extend(part.where_);
            p.extend(part.params);
        }
        (if w.is_empty() { String::new() } else { format!("WHERE {}", w.join(" AND ")) }, p)
    }

    fn order_by(sort: Option<&str>, grouped: bool) -> String {
        let d = if grouped { "MAX(m.date)" } else { "m.date" };
        match sort {
            Some("date-asc") => format!("ORDER BY {d} ASC, m.id ASC"),
            Some("from") => "ORDER BY m.from_name COLLATE NOCASE, m.from_email COLLATE NOCASE, m.id".into(),
            Some("subject") => "ORDER BY m.subject_norm, m.id".into(),
            _ => format!("ORDER BY {d} DESC, m.id DESC"),
        }
    }

    pub fn count(&self, f: &ListFilter) -> Result<i64> {
        let (w, p) = Self::build_where(f);
        let sel = if f.grouped { "COUNT(DISTINCT m.thread_id)" } else { "COUNT(*)" };
        self.conn.query_row(&format!("SELECT {sel} FROM messages m {w}"), params_from_iter(p), |r| r.get(0)).map_err(e)
    }

    pub fn list(&self, f: &ListFilter, offset: i64, limit: i64) -> Result<Vec<MessageRow>> {
        let (w, mut p) = Self::build_where(f);
        let cols = "m.id, m.thread_id, m.source_id, m.folder_id, m.subject, m.from_name, m.from_email, m.to_text, m.date, m.snippet, m.has_attachments, m.unread";
        let sql = if f.grouped {
            format!("SELECT {cols}, COUNT(*) AS n FROM messages m {w} GROUP BY m.thread_id {} LIMIT ? OFFSET ?", Self::order_by(f.sort.as_deref(), true))
        } else {
            format!("SELECT {cols}, 1 AS n FROM messages m {w} {} LIMIT ? OFFSET ?", Self::order_by(f.sort.as_deref(), false))
        };
        p.push(limit.into());
        p.push(offset.into());
        let mut st = self.conn.prepare(&sql).map_err(e)?;
        let mut rows: Vec<MessageRow> = st.query_map(params_from_iter(p), row_to_list).map_err(e)?.flatten().collect();
        if f.grouped && !rows.is_empty() {
            // Tamano real de la conversacion (sin filtros): refleja todo el historico.
            let mut q = self.conn.prepare_cached("SELECT COUNT(*) FROM messages WHERE thread_id = ?").map_err(e)?;
            for r in rows.iter_mut() { r.thread_count = q.query_row([&r.thread_id], |x| x.get(0)).map_err(e)?; }
        }
        Ok(rows)
    }

    pub fn get_message(&self, id: i64) -> Result<Option<MessageFull>> {
        let r = self.conn.query_row(
            "SELECT m.id, m.thread_id, m.source_id, m.folder_id, m.subject, m.from_name, m.from_email, m.to_text, m.date, m.snippet, m.has_attachments, m.unread, 1,
                    m.to_json, m.cc_json, m.bcc_json, m.body_text, m.body_html, m.headers, f.path, m.labels
             FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?", [id],
            |r| Ok((row_to_list(r)?, r.get::<_, String>(13)?, r.get::<_, String>(14)?, r.get::<_, String>(15)?, r.get::<_, String>(16)?, r.get::<_, Option<String>>(17)?, r.get::<_, String>(18)?, r.get::<_, String>(19)?, r.get::<_, String>(20)?))).optional().map_err(e)?;
        let Some((row, to, cc, bcc, text, html, headers, folder_path, labels)) = r else { return Ok(None) };
        Ok(Some(MessageFull {
            row, to: serde_json::from_str(&to).unwrap_or_default(), cc: serde_json::from_str(&cc).unwrap_or_default(), bcc: serde_json::from_str(&bcc).unwrap_or_default(),
            text, html, headers, folder_path, labels: serde_json::from_str(&labels).unwrap_or_default(), user_labels: self.user_labels_of(id)?, attachments: self.get_attachments(id)?,
        }))
    }

    fn user_labels_of(&self, id: i64) -> Result<Vec<String>> {
        let mut st = self.conn.prepare_cached("SELECT label FROM user_labels WHERE message_id = ? ORDER BY label COLLATE NOCASE").map_err(e)?;
        let v = st.query_map([id], |r| r.get(0)).map_err(e)?.flatten().collect();
        Ok(v)
    }

    pub fn get_attachments(&self, message_id: i64) -> Result<Vec<AttachmentInfo>> {
        let mut st = self.conn.prepare("SELECT id, message_id, name, mime, size, cid, inline FROM attachments WHERE message_id = ? ORDER BY id").map_err(e)?;
        let v = st.query_map([message_id], |r| Ok(AttachmentInfo { id: r.get(0)?, message_id: r.get(1)?, name: r.get(2)?, mime: r.get(3)?, size: r.get(4)?, cid: r.get(5)?, inline: r.get::<_, i64>(6)? == 1 })).map_err(e)?.flatten().collect();
        Ok(v)
    }

    pub fn read_attachment(&self, id: i64) -> Result<Option<(AttachmentInfo, Vec<u8>)>> {
        let a = self.conn.query_row("SELECT id, message_id, name, mime, size, cid, inline, hash FROM attachments WHERE id = ?", [id],
            |r| Ok((AttachmentInfo { id: r.get(0)?, message_id: r.get(1)?, name: r.get(2)?, mime: r.get(3)?, size: r.get(4)?, cid: r.get(5)?, inline: r.get::<_, i64>(6)? == 1 }, r.get::<_, String>(7)?))).optional().map_err(e)?;
        let Some((info, hash)) = a else { return Ok(None) };
        if hash.len() < 2 || !hash.chars().all(|c| c.is_ascii_hexdigit()) { return Ok(None); }
        let file = self.blob_dir.join(&hash[..2]).join(&hash);
        Ok(std::fs::read(file).ok().map(|d| (info, d)))
    }

    /// Conversacion completa (todas las carpetas del mismo origen), en orden cronologico.
    pub fn get_thread(&self, thread_id: &str) -> Result<Vec<MessageFull>> {
        let mut st = self.conn.prepare("SELECT id FROM messages WHERE thread_id = ? ORDER BY date, id").map_err(e)?;
        let ids: Vec<i64> = st.query_map([thread_id], |r| r.get(0)).map_err(e)?.flatten().collect();
        let mut out = vec![];
        for id in ids { if let Some(m) = self.get_message(id)? { out.push(m); } }
        Ok(out)
    }

    /// Etiquetas del usuario (solo locales). Devuelve `true` si se anadio.
    pub fn add_user_label(&self, id: i64, label: &str) -> Result<bool> {
        let l = clean_label(label);
        if l.is_empty() { return Ok(false); }
        let n: i64 = self.conn.query_row("SELECT COUNT(*) FROM user_labels WHERE message_id = ?", [id], |r| r.get(0)).map_err(e)?;
        if n >= MAX_USER_LABELS { return Ok(false); }
        let c = self.conn.execute("INSERT OR IGNORE INTO user_labels (message_id, label) SELECT id, ? FROM messages WHERE id = ?", params![l, id]).map_err(e)?;
        Ok(c > 0)
    }

    pub fn remove_user_label(&self, id: i64, label: &str) -> Result<()> {
        self.conn.execute("DELETE FROM user_labels WHERE message_id = ? AND label = ?", params![id, clean_label(label)]).map_err(e)?;
        Ok(())
    }

    pub fn list_user_labels(&self) -> Result<Vec<LabelCount>> {
        let mut st = self.conn.prepare("SELECT label, COUNT(*) FROM user_labels GROUP BY label ORDER BY label COLLATE NOCASE").map_err(e)?;
        let v = st.query_map([], |r| Ok(LabelCount { label: r.get(0)?, count: r.get(1)? })).map_err(e)?.flatten().collect();
        Ok(v)
    }

    pub fn mark_read(&self, id: i64, read: bool) -> Result<()> {
        self.conn.execute("UPDATE messages SET unread = ? WHERE id = ?", params![!read as i64, id]).map_err(e)?;
        Ok(())
    }

    pub fn stats(&self) -> Result<(i64, i64)> {
        let a: i64 = self.conn.query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0)).map_err(e)?;
        let b: i64 = self.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).map_err(e)?;
        Ok((a, b))
    }
}

fn row_to_list(r: &rusqlite::Row) -> rusqlite::Result<MessageRow> {
    Ok(MessageRow {
        id: r.get(0)?, thread_id: r.get(1)?, source_id: r.get(2)?, folder_id: r.get(3)?, subject: r.get(4)?, from_name: r.get(5)?, from_email: r.get(6)?,
        to_text: r.get(7)?, date: r.get(8)?, snippet: r.get(9)?, has_attachments: r.get::<_, i64>(10)? == 1, unread: r.get::<_, i64>(11)? == 1, thread_count: r.get(12).unwrap_or(1),
    })
}
