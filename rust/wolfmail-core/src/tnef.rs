//! Decodificador TNEF (winmail.dat) con nombre largo MAPI (equivale a tnef.ts).
const SIGNATURE: u32 = 0x223e9f78;
const ATT_RENDDATA: u32 = 0x00069002;
const ATT_TITLE: u32 = 0x00018010;
const ATT_ATTACHMENT: u32 = 0x00069005;
const ATT_DATA: u32 = 0x0006800f;
const PR_ATTACH_LONG_FILENAME: u32 = 0x3707;
const LVL_ATTACHMENT: u8 = 2;

pub struct TnefFile { pub name: String, pub data: Vec<u8> }

fn u32le(b: &[u8], o: usize) -> Option<u32> { b.get(o..o + 4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]])) }

pub fn is_tnef(b: &[u8]) -> bool { b.len() >= 6 && u32le(b, 0) == Some(SIGNATURE) }

fn clean(n: &str) -> String {
    let n = n.split('\0').next().unwrap_or("");
    n.chars().map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect()
}

fn long_name(b: &[u8]) -> Option<String> {
    let count = u32le(b, 0)?;
    let mut p = 4usize;
    for _ in 0..count {
        if p + 4 > b.len() { break; }
        let tag = u32le(b, p)?;
        p += 4;
        let (ty, id) = (tag & 0xffff, tag >> 16);
        if id >= 0x8000 || ty & 0x1000 != 0 { return None; }
        let size = match ty {
            0x1e | 0x1f | 0x102 | 0x0d => {
                let vals = u32le(b, p)?;
                let len = u32le(b, p + 4)? as usize;
                p += 8;
                if vals != 1 || p + len > b.len() { return None; }
                if id == PR_ATTACH_LONG_FILENAME && (ty == 0x1e || ty == 0x1f) {
                    let s = if ty == 0x1f {
                        let u: Vec<u16> = b[p..p + len].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                        String::from_utf16_lossy(&u)
                    } else { b[p..p + len].iter().map(|&c| c as char).collect() };
                    let c = clean(&s);
                    return if c.is_empty() { None } else { Some(c) };
                }
                (len + 3) & !3
            }
            0x02 | 0x03 | 0x0b | 0x04 | 0x0a => 4,
            0x05 | 0x07 | 0x14 | 0x06 | 0x40 => 8,
            0x48 => 16,
            _ => return None,
        };
        p += size;
    }
    None
}

pub fn parse_tnef(buf: &[u8]) -> Vec<TnefFile> {
    let mut files = vec![];
    if !is_tnef(buf) { return files; }
    let mut pos = 6usize;
    struct Cur { name: String, data: Option<Vec<u8>>, long: bool }
    let mut cur: Option<Cur> = None;
    let push = |cur: &mut Option<Cur>, files: &mut Vec<TnefFile>| {
        if let Some(c) = cur.take() {
            if let Some(d) = c.data {
                let name = if c.name.is_empty() { format!("adjunto{}", files.len() + 1) } else { c.name };
                files.push(TnefFile { name, data: d });
            }
        }
    };
    while pos + 9 <= buf.len() {
        let level = buf[pos];
        let (Some(id), Some(len)) = (u32le(buf, pos + 1), u32le(buf, pos + 5)) else { break };
        let (start, end) = (pos + 9, pos + 9 + len as usize);
        if end + 2 > buf.len() { break; }
        if level == LVL_ATTACHMENT {
            if id == ATT_RENDDATA { push(&mut cur, &mut files); cur = Some(Cur { name: String::new(), data: None, long: false }); }
            else if let Some(c) = cur.as_mut() {
                if id == ATT_TITLE { if !c.long { c.name = clean(&buf[start..end].iter().map(|&b| b as char).collect::<String>()); } }
                else if id == ATT_ATTACHMENT { if let Some(l) = long_name(&buf[start..end]) { c.name = l; c.long = true; } }
                else if id == ATT_DATA { c.data = Some(buf[start..end].to_vec()); }
            }
        }
        pos = end + 2;
    }
    push(&mut cur, &mut files);
    files
}

pub fn mime_from_name(name: &str) -> &'static str {
    match name.rsplit('.').next().map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("pdf") => "application/pdf", Some("png") => "image/png", Some("jpg" | "jpeg") => "image/jpeg", Some("gif") => "image/gif",
        Some("txt") => "text/plain", Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("zip") => "application/zip", Some("msg") => "application/vnd.ms-outlook", Some("eml") => "message/rfc822",
        _ => "application/octet-stream",
    }
}
