// Prototipo de medida: importa un mbox a la MISMA estructura SQLite+FTS5 que WolfMail (src/core/library.ts)
// para comparar con la importacion actual en TypeScript. No es codigo de produccion.
use mail_parser::{Address, MessageParser, MimeHeaders};
use rayon::prelude::*;
use rusqlite::{params, Connection};
use sha1::{Digest, Sha1};
use std::time::Instant;

struct Row {
    dedup: String, mid: Option<String>, irt: Option<String>, subject_norm: String, subject: String,
    from_name: String, from_email: String, to_text: String, cc_text: String, to_json: String,
    date: Option<i64>, snippet: String, text: String, html: Option<String>, headers: String, has_att: i64, att: Vec<(String, String, usize)>,
}

fn addr_text(a: Option<&Address>) -> String {
    a.map(|a| a.iter().filter_map(|x| x.address().map(|e| format!("{} <{}>", x.name().unwrap_or(""), e))).collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

fn split_mbox(buf: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let n = buf.len();
    let mut at_line = true;
    let mut prev_blank = true;
    while i < n {
        if at_line && prev_blank && buf[i..].starts_with(b"From ") {
            if i > start { out.push(&buf[start..i]); }
            start = i;
        }
        // avanzar a la siguiente linea
        let mut j = i;
        while j < n && buf[j] != b'\n' { j += 1; }
        prev_blank = j == i || (j == i + 1 && buf[i] == b'\r');
        i = j + 1;
        at_line = true;
    }
    if start < n { out.push(&buf[start..]); }
    out
}

fn parse(raw: &[u8]) -> Option<Row> {
    let nl = raw.iter().position(|&b| b == b'\n').map(|p| p + 1).unwrap_or(0);
    let body = &raw[nl..];
    let m = MessageParser::default().parse(body)?;
    let subject = m.subject().unwrap_or("").to_string();
    let subject_norm = {
        let s = subject.trim_start_matches(|c: char| c.is_whitespace());
        let low = s.to_lowercase();
        let t = low.trim_start_matches("re:").trim_start_matches("fwd:").trim();
        t.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let from = m.from().and_then(|a| a.first());
    let text = m.body_text(0).map(|c| c.into_owned()).unwrap_or_default();
    let html = m.body_html(0).map(|c| c.into_owned());
    let snippet: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect();
    let mid = m.message_id().map(|s| s.to_lowercase());
    let mut h = Sha1::new();
    h.update(mid.clone().unwrap_or_else(|| format!("{}|{}", subject, text.len())));
    let att: Vec<(String, String, usize)> = m.attachments().map(|a| (a.attachment_name().unwrap_or("adjunto").to_string(), a.content_type().map(|c| c.ctype().to_string()).unwrap_or_default(), a.contents().len())).collect();
    let hdr_end = body.windows(2).position(|w| w == b"\n\n").or_else(|| body.windows(4).position(|w| w == b"\r\n\r\n")).unwrap_or(body.len().min(4000));
    Some(Row {
        dedup: hex::encode(h.finalize()), mid, irt: m.in_reply_to().as_text().map(|s| s.to_lowercase()), subject_norm, subject,
        from_name: from.and_then(|f| f.name()).unwrap_or("").to_string(), from_email: from.and_then(|f| f.address()).unwrap_or("").to_string(),
        to_text: addr_text(m.to()), cc_text: addr_text(m.cc()), to_json: "[]".into(), date: m.date().map(|d| d.to_timestamp() * 1000),
        snippet, text, html, headers: String::from_utf8_lossy(&body[..hdr_end.min(body.len())]).into_owned(), has_att: (!att.is_empty()) as i64, att,
    })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (src, db) = (&args[1], &args[2]);
    let t0 = Instant::now();
    let data = std::fs::read(src).unwrap();
    let parts = split_mbox(&data);
    let t_split = t0.elapsed();
    let rows: Vec<Row> = parts.par_iter().filter_map(|p| parse(p)).collect();
    let t_parse = t0.elapsed();
    let _ = std::fs::remove_file(db);
    let _ = std::fs::remove_file(format!("{db}-wal"));
    let _ = std::fs::remove_file(format!("{db}-shm"));
    let mut conn = Connection::open(db).unwrap();
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(include_str!("schema.sql")).unwrap();
    conn.execute("INSERT INTO sources (kind,name,path,added) VALUES ('mbox','big.mbox',?,0)", params![src]).unwrap();
    conn.execute("INSERT INTO folders (source_id,path,name,depth) VALUES (1,'big','big',0)", []).unwrap();
    let mut added = 0u32;
    for chunk in rows.chunks(500) {
        let tx = conn.transaction().unwrap();
        {
            let mut ins = tx.prepare_cached("INSERT OR IGNORE INTO messages (source_id,folder_id,dedup_key,message_id,in_reply_to,thread_id,subject_norm,subject,from_name,from_email,to_text,cc_text,to_json,cc_json,bcc_json,date,snippet,body_text,body_html,headers,labels,has_attachments,unread) VALUES (1,1,?,?,?,?,?,?,?,?,?,?,?, '[]','[]',?,?,?,?,?,'[]',?,0)").unwrap();
            let mut refs = tx.prepare_cached("INSERT OR IGNORE INTO msg_refs (source_id,message_id,thread_id) VALUES (1,?,?)").unwrap();
            let mut find = tx.prepare_cached("SELECT thread_id FROM msg_refs WHERE source_id = 1 AND message_id = ? LIMIT 1").unwrap();
            let mut fts = tx.prepare_cached("INSERT INTO messages_fts (rowid,subject,sender,recipients,body) VALUES (?,?,?,?,?)").unwrap();
            let mut att = tx.prepare_cached("INSERT INTO attachments (message_id,name,mime,size,cid,inline,hash) VALUES (?,?,?,?,NULL,0,'')").unwrap();
            for r in chunk {
                let thread = r.irt.as_ref().and_then(|i| find.query_row([i], |x| x.get::<_, String>(0)).ok()).unwrap_or_else(|| format!("t{}", &r.dedup[..16]));
                let n = ins.execute(params![r.dedup, r.mid, r.irt, thread, r.subject_norm, r.subject, r.from_name, r.from_email, r.to_text, r.cc_text, r.to_json, r.date, r.snippet, r.text, r.html, r.headers, r.has_att]).unwrap();
                if n == 1 {
                    let id = tx.last_insert_rowid();
                    if let Some(m) = &r.mid { refs.execute(params![m, thread]).unwrap(); }
                    fts.execute(params![id, r.subject, format!("{} <{}>", r.from_name, r.from_email), r.to_text, r.text]).unwrap();
                    for (nm, mi, sz) in &r.att { att.execute(params![id, nm, mi, *sz as i64]).unwrap(); }
                    added += 1;
                }
            }
        }
        tx.commit().unwrap();
    }
    let t_all = t0.elapsed();
    let t1 = Instant::now();
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM messages WHERE id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'presupuesto* AND factura*')", [], |x| x.get(0)).unwrap();
    println!("{{\"mensajes\":{added},\"dividir_ms\":{},\"parsear_ms\":{},\"total_ms\":{},\"busqueda_ms\":{},\"coincidencias\":{n}}}", t_split.as_millis(), (t_parse - t_split).as_millis(), t_all.as_millis(), t1.elapsed().as_millis());
}
