//! Outlook .msg (CFB + propiedades MAPI). Lectura propia sobre el crate `cfb`.
use crate::model::{Address, NormalizedAttachment, NormalizedMessage};
use crate::rfc822::parse_rfc822;
use crate::rtf::{rtf_from_compressed, rtf_to_content};
use crate::ParseOptions;
use cfb::CompoundFile;
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};

type Cf<'a> = CompoundFile<Cursor<&'a [u8]>>;

const MAX_DEPTH: u32 = 5;

struct Node<'a, 'b> {
    cf: &'b mut Cf<'a>,
    base: String,
    fixed: HashMap<u32, [u8; 8]>,
    cp: u32,
}

fn stream(cf: &mut Cf, path: &str) -> Option<Vec<u8>> {
    if !cf.is_stream(path) { return None; }
    let mut s = cf.open_stream(path).ok()?;
    let mut v = Vec::new();
    s.read_to_end(&mut v).ok()?;
    Some(v)
}

fn decode_cp(b: &[u8], cp: u32) -> String {
    let enc = match cp {
        65001 | 20127 => encoding_rs::UTF_8,
        n => encoding_rs::Encoding::for_label(format!("windows-{n}").as_bytes()).or_else(|| encoding_rs::Encoding::for_label(format!("cp{n}").as_bytes())).unwrap_or(encoding_rs::WINDOWS_1252),
    };
    enc.decode(b).0.into_owned()
}

fn utf16(b: &[u8]) -> String {
    let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&u)
}

impl<'a, 'b> Node<'a, 'b> {
    fn open(cf: &'b mut Cf<'a>, base: String, header: usize) -> Self {
        let mut fixed = HashMap::new();
        if let Some(p) = stream(cf, &format!("{base}/__properties_version1.0")) {
            for e in p.get(header..).unwrap_or(&[]).chunks_exact(16) {
                let tag = u32::from_le_bytes([e[0], e[1], e[2], e[3]]);
                let mut v = [0u8; 8];
                v.copy_from_slice(&e[8..16]);
                fixed.insert(tag, v);
            }
        }
        let cp = fixed.get(&0x3FFD0003).map(|v| u32::from_le_bytes([v[0], v[1], v[2], v[3]])).filter(|&c| c > 0).unwrap_or(1252);
        Node { cf, base, fixed, cp }
    }
    fn int(&self, id: u32) -> Option<u32> { self.fixed.get(&((id << 16) | 3)).map(|v| u32::from_le_bytes([v[0], v[1], v[2], v[3]])) }
    fn boolean(&self, id: u32) -> bool { self.fixed.get(&((id << 16) | 0xb)).is_some_and(|v| v[0] != 0) }
    fn time(&self, id: u32) -> Option<i64> {
        let v = self.fixed.get(&((id << 16) | 0x40))?;
        let ft = u64::from_le_bytes(*v);
        let ms = (ft / 10_000) as i64 - 11_644_473_600_000;
        if ft == 0 || ms < 0 { None } else { Some(ms / 1000 * 1000) }
    }
    fn string(&mut self, id: u32) -> Option<String> {
        if let Some(b) = stream(self.cf, &format!("{}/__substg1.0_{:04X}001F", self.base, id)) { return Some(utf16(&b).trim_end_matches('\0').to_string()); }
        let b = stream(self.cf, &format!("{}/__substg1.0_{:04X}001E", self.base, id))?;
        Some(decode_cp(&b, self.cp).trim_end_matches('\0').to_string())
    }
    fn binary(&mut self, id: u32) -> Option<Vec<u8>> { stream(self.cf, &format!("{}/__substg1.0_{:04X}0102", self.base, id)) }
}

fn addr(name: Option<String>, email: Option<String>) -> Address {
    let email = email.unwrap_or_default();
    let name = name.filter(|n| *n != email).unwrap_or_default();
    Address { name, email }
}

fn decode_html(data: &[u8], cp: Option<u32>) -> String {
    let label = match cp { Some(1252) => "windows-1252", Some(28591) => "iso-8859-1", Some(28605) => "iso-8859-15", Some(1250) => "windows-1250", Some(1251) => "windows-1251", Some(20127 | 65001) | None => "utf-8", Some(_) => "utf-8" };
    if label == "utf-8" {
        return match std::str::from_utf8(data) { Ok(s) => s.to_string(), Err(_) => encoding_rs::WINDOWS_1252.decode(data).0.into_owned() };
    }
    encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::WINDOWS_1252).decode(data).0.into_owned()
}

/// Copia un sub-almacen (mensaje incrustado) a un .msg independiente.
fn extract_embedded(cf: &mut Cf, prefix: &str) -> Option<Vec<u8>> {
    let entries: Vec<(String, bool)> = cf.walk_storage(prefix).ok()?.filter(|e| e.path().to_string_lossy() != prefix).map(|e| (e.path().to_string_lossy().to_string(), e.is_storage())).collect();
    let mut out = CompoundFile::create(Cursor::new(Vec::new())).ok()?;
    for (p, is_storage) in entries {
        let rel = &p[prefix.len()..];
        if is_storage { out.create_storage_all(rel).ok()?; continue; }
        let mut data = stream(cf, &p)?;
        if rel == "/__properties_version1.0" && data.len() >= 24 {
            data.splice(24..24, [0u8; 8]); // la cabecera de un mensaje incrustado mide 24 bytes; la de uno raiz, 32
        }
        let mut s = out.create_stream(rel).ok()?;
        s.write_all(&data).ok()?;
    }
    if let Some(n) = stream(cf, "/__nameid_version1.0/__substg1.0_00020102") {
        // tablas de propiedades con nombre: se copian para que Outlook pueda abrir el adjunto
        let _ = out.create_storage("/__nameid_version1.0");
        for id in ["00020102", "00030102", "00040102"] {
            if let Some(d) = stream(cf, &format!("/__nameid_version1.0/__substg1.0_{id}")) { out.create_stream(format!("/__nameid_version1.0/__substg1.0_{id}")).ok()?.write_all(&d).ok()?; }
        }
        let _ = n;
    }
    out.flush().ok()?;
    Some(out.into_inner().into_inner())
}

pub fn parse_msg_bytes(buf: &[u8], opts: &ParseOptions) -> Result<NormalizedMessage, String> {
    let mut cf = CompoundFile::open(Cursor::new(buf)).map_err(|e| e.to_string())?;
    convert(&mut cf, String::new(), 32, opts, 0)
}

fn convert(cf: &mut Cf, base: String, header: usize, opts: &ParseOptions, depth: u32) -> Result<NormalizedMessage, String> {
    let mut n = Node::open(cf, base.clone(), header);
    if n.fixed.is_empty() && n.string(0x0037).is_none() && n.string(0x1000).is_none() {
        return Err("No es un mensaje .msg valido".into());
    }
    let mut date = n.time(0x0039).or(n.time(0x0E06)).or(n.time(0x3007));
    let mut message_id = n.string(0x1035).filter(|s| !s.is_empty());
    let (mut in_reply_to, mut references) = (None, vec![]);
    let headers = n.string(0x007D).unwrap_or_default();
    let (mut from, mut to, mut cc, mut bcc): (Option<Address>, Vec<Address>, Vec<Address>, Vec<Address>) = (None, vec![], vec![], vec![]);

    let mut from_headers = false;
    if !headers.trim().is_empty() {
        if let Some(p) = parse_rfc822(format!("{headers}\r\n\r\n").as_bytes(), opts) {
            if p.from.as_ref().is_some_and(|f| !f.email.is_empty()) { from = p.from.clone(); from_headers = true; }
            if !p.to.is_empty() { to = p.to; }
            if !p.cc.is_empty() { cc = p.cc; }
            message_id = p.message_id.or(message_id);
            in_reply_to = p.in_reply_to;
            references = p.references;
            date = date.or(p.date);
        }
    }
    let sender_name = n.string(0x0C1A);
    let sender_email = n.string(0x0C1F).unwrap_or_default();
    if !from_headers {
        let smtp = n.string(0x5D01).unwrap_or_default();
        let atype = n.string(0x0C1E).unwrap_or_default();
        let email = if !smtp.is_empty() { smtp } else if atype == "SMTP" { sender_email.clone() } else if sender_email.contains('@') { sender_email.clone() } else { String::new() };
        if !email.is_empty() || sender_name.as_deref().is_some_and(|s| !s.is_empty()) {
            from = Some(addr(sender_name.clone(), Some(if email.is_empty() { sender_email.clone() } else { email })));
        }
    }
    if to.is_empty() || (cc.is_empty() && bcc.is_empty()) {
        let (mut t, mut c, mut b) = (vec![], vec![], vec![]);
        for i in 0..100_000u32 {
            let rb = format!("{base}/__recip_version1.0_#{i:08X}");
            if !n.cf.is_storage(&rb) { break; }
            let mut r = Node::open(n.cf, rb, 8);
            let (name, smtp, email) = (r.string(0x3001), r.string(0x39FE).filter(|s| !s.is_empty()), r.string(0x3003));
            let a = addr(name, smtp.or(email));
            match r.int(0x0C15) { Some(2) => c.push(a), Some(3) => b.push(a), _ => t.push(a) }
        }
        if to.is_empty() { to = t; }
        if cc.is_empty() { cc = c; }
        bcc = b;
    }

    let mut text = n.string(0x1000).unwrap_or_default();
    let mut html: Option<String> = None;
    let cp_html = n.int(0x3FDE);
    if let Some(h) = n.binary(0x1013).filter(|h| !h.is_empty()) { html = Some(decode_html(&h, cp_html)); }
    else if let Some(h) = n.string(0x1013).filter(|h| !h.is_empty()) { html = Some(h); }
    if html.is_none() && text.trim().is_empty() {
        if let Some(rtf) = n.binary(0x1009).and_then(|c| rtf_from_compressed(&c)) {
            let c = rtf_to_content(&rtf);
            text = c.text;
            html = c.html;
        }
    }

    let subject = n.string(0x0037).or_else(|| n.string(0x0E1D)).unwrap_or_default();
    let mut attachments = vec![];
    for i in 0..100_000u32 {
        let ab = format!("{base}/__attach_version1.0_#{i:08X}");
        if !n.cf.is_storage(&ab) { break; }
        let mut a = Node::open(n.cf, ab.clone(), 8);
        let long = a.string(0x3707).filter(|s| !s.is_empty());
        let short = a.string(0x3704).filter(|s| !s.is_empty());
        let file_name = long.clone().or(short.clone());
        let emb = format!("{ab}/__substg1.0_3701000D");
        if a.int(0x3705) == Some(5) && a.cf.is_storage(&emb) {
            if depth >= MAX_DEPTH { continue; }
            let Some(data) = extract_embedded(a.cf, &emb) else { continue };
            let nested = convert(a.cf, emb, 24, opts, depth + 1).ok();
            let nm = file_name.or_else(|| a.string(0x3001).filter(|s| !s.is_empty())).or_else(|| nested.as_ref().map(|m| m.subject.clone()).filter(|s| !s.is_empty())).unwrap_or_else(|| "mensaje".into());
            let name = if nm.to_ascii_lowercase().ends_with(".msg") { nm } else { format!("{nm}.msg") };
            attachments.push(NormalizedAttachment { name, mime: "application/vnd.ms-outlook".into(), size: data.len(), cid: None, inline: false, data });
            continue;
        }
        let Some(data) = a.binary(0x3701) else { continue };
        let cid = a.string(0x3712).map(|c| c.trim_matches(['<', '>']).to_string()).filter(|c| !c.is_empty());
        let hidden = a.boolean(0x7FFE);
        let name = file_name.or_else(|| a.string(0x3001).filter(|s| !s.is_empty())).unwrap_or_else(|| "adjunto".into());
        let mime = a.string(0x370E).filter(|s| !s.is_empty()).unwrap_or_else(|| "application/octet-stream".into());
        attachments.push(NormalizedAttachment { name, mime, size: data.len(), inline: cid.is_some() && hidden, cid, data });
    }

    let headers = if headers.is_empty() { synthetic_headers(&subject, from.as_ref(), &to, date) } else { headers };
    Ok(NormalizedMessage { message_id, in_reply_to, references, subject, from, to, cc, bcc, date, text, html, headers, attachments, folder: opts.default_folder.clone(), labels: vec![], unread: false })
}

fn synthetic_headers(subject: &str, from: Option<&Address>, to: &[Address], date: Option<i64>) -> String {
    let f = |a: &Address| if a.name.is_empty() { a.email.clone() } else { format!("{} <{}>", a.name, a.email) };
    let mut v = vec![];
    if let Some(a) = from { v.push(format!("From: {}", f(a))); }
    if !to.is_empty() { v.push(format!("To: {}", to.iter().map(f).collect::<Vec<_>>().join(", "))); }
    v.push(format!("Subject: {subject}"));
    if let Some(ms) = date { if let Some(d) = chrono::DateTime::from_timestamp_millis(ms) { v.push(format!("Date: {}", d.format("%a, %d %b %Y %H:%M:%S GMT"))); } }
    v.push("(Este mensaje .msg no conserva las cabeceras de transporte originales.)".into());
    v.join("\r\n")
}
