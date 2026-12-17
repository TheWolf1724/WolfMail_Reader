//! PST/OST (ANSI, Unicode y OST 2013) sobre `outlook-pst-ost` (Microsoft, Rust puro). Solo lectura.
//! Estructura del recorrido adaptada de `pst-markdown` 0.2.0 (MIT OR Apache-2.0).
use crate::model::{Address, NormalizedAttachment, NormalizedMessage};
use crate::pst_cache::CachedReader;
use crate::rfc822::parse_rfc822;
use crate::rtf::{rtf_from_compressed, rtf_to_content};
use crate::ParseOptions;
use outlook_pst::ltp::prop_context::PropertyValue;
use outlook_pst::ltp::table_context::TableContext;
use outlook_pst::messaging::attachment::{Attachment, AttachmentData, AnsiAttachment, UnicodeAttachment};
use outlook_pst::messaging::folder::Folder;
use outlook_pst::messaging::message::{AnsiMessage, Message, UnicodeMessage};
use outlook_pst::messaging::store::{AnsiStore, EntryId, Store, UnicodeStore};
use outlook_pst::ndb::node_id::NodeId;
use outlook_pst::{AnsiPstFile, UnicodePstFile};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::rc::Rc;

const MESSAGE_CLASS: u16 = 0x001A;
const SUBJECT: u16 = 0x0037;
const CLIENT_SUBMIT_TIME: u16 = 0x0039;
const SENDER_NAME: u16 = 0x0C1A;
const SENDER_EMAIL: u16 = 0x0C1F;
const RECIPIENT_TYPE: u16 = 0x0C15;
const DELIVERY_TIME: u16 = 0x0E06;
const MESSAGE_FLAGS: u16 = 0x0E07;
const BODY: u16 = 0x1000;
const RTF_COMPRESSED: u16 = 0x1009;
const HTML: u16 = 0x1013;
const INTERNET_MESSAGE_ID: u16 = 0x1035;
const IN_REPLY_TO: u16 = 0x1042;
const TRANSPORT_HEADERS: u16 = 0x007D;
const DISPLAY_NAME: u16 = 0x3001;
const EMAIL_ADDRESS: u16 = 0x3003;
const ATTACH_DATA: u16 = 0x3701;
const ATTACH_FILENAME: u16 = 0x3704;
const ATTACH_LONG_FILENAME: u16 = 0x3707;
const ATTACH_MIME: u16 = 0x370E;
const ATTACH_CONTENT_ID: u16 = 0x3712;
const SMTP_ADDRESS: u16 = 0x39FE;
const INTERNET_CPID: u16 = 0x3FDE;
const MESSAGE_CODEPAGE: u16 = 0x3FFD;
const NID_ROOT_FOLDER: u32 = 0x122;

fn charset(cp: u32) -> &'static encoding_rs::Encoding {
    use encoding_rs::*;
    match cp {
        65001 | 20127 => UTF_8,
        932 => SHIFT_JIS, 936 => GBK, 949 | 51949 => EUC_KR, 950 => BIG5, 54936 => GB18030, 20866 => KOI8_R, 21866 => KOI8_U, 10000 => MACINTOSH,
        1250..=1258 | 874 => Encoding::for_label(format!("windows-{cp}").as_bytes()).unwrap_or(WINDOWS_1252),
        28591..=28599 | 28603 | 28605 => Encoding::for_label(format!("iso-8859-{}", if cp == 28603 { 13 } else if cp == 28605 { 15 } else { cp - 28590 }).as_bytes()).unwrap_or(WINDOWS_1252),
        _ => WINDOWS_1252,
    }
}

fn decode(b: &[u8], cp: u32) -> String { charset(cp).decode(b).0.into_owned() }

fn string(v: Option<&PropertyValue>, cp: u32) -> Option<String> {
    let t = match v? {
        PropertyValue::Unicode(u) => String::from_utf16_lossy(u.buffer()),
        PropertyValue::String8(s) => decode(s.buffer(), cp),
        _ => return None,
    };
    Some(t.trim_end_matches('\0').to_string())
}
fn integer(v: Option<&PropertyValue>) -> Option<i64> {
    match v? { PropertyValue::Integer16(n) => Some(*n as i64), PropertyValue::Integer32(n) => Some(*n as i64), PropertyValue::Integer64(n) => Some(*n), _ => None }
}
fn time_ms(v: Option<&PropertyValue>) -> Option<i64> {
    match v? { PropertyValue::Time(ft) if *ft > 0 => Some(ft / 10_000 - 11_644_473_600_000), _ => None }
}
fn binary(v: Option<&PropertyValue>) -> Option<&[u8]> { match v? { PropertyValue::Binary(b) => Some(b.buffer()), _ => None } }

/// Filas de una tabla: id de fila y las columnas pedidas.
fn rows(table: &dyn TableContext, wanted: &[u16]) -> Vec<(u32, HashMap<u16, PropertyValue>)> {
    let ctx = table.context();
    let cols: Vec<_> = ctx.columns().iter().enumerate().filter(|(_, c)| wanted.contains(&c.prop_id())).collect();
    let mut out = vec![];
    for row in table.rows_matrix() {
        let id = u32::from(row.id());
        let Ok(values) = row.columns(ctx) else { continue };
        let mut found = HashMap::new();
        for (i, c) in &cols {
            if let Some(Some(v)) = values.get(*i) {
                if let Ok(v) = table.read_column(v, c.prop_type()) { found.insert(c.prop_id(), v); }
            }
        }
        out.push((id, found));
    }
    out
}

enum Kind { Unicode(Rc<UnicodeStore>), Ansi(Rc<AnsiStore>) }

pub struct Pst { kind: Kind, store: Rc<dyn Store> }

impl Pst {
    pub fn open(path: &std::path::Path) -> Result<Self, String> {
        let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
        Self::from_reader(f)
    }
    pub fn from_reader<R: Read + Seek + 'static>(r: R) -> Result<Self, String> {
        let mut reader = CachedReader::new(r, 256 * 1024, 64).map_err(|e| e.to_string())?;
        let mut h = [0u8; 12];
        reader.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        if reader.read_exact(&mut h).is_err() || &h[..4] != b"!BDN" { return Err("No es un PST/OST".into()); }
        let ver = u16::from_le_bytes([h[10], h[11]]);
        reader.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        match ver {
            14 | 15 => {
                let s = AnsiStore::read(Rc::new(AnsiPstFile::read_from(Box::new(reader)).map_err(|e| e.to_string())?)).map_err(|e| e.to_string())?;
                Ok(Pst { store: s.clone(), kind: Kind::Ansi(s) })
            }
            23 | 36 => {
                let s = UnicodeStore::read(Rc::new(UnicodePstFile::read_from(Box::new(reader)).map_err(|e| e.to_string())?)).map_err(|e| e.to_string())?;
                Ok(Pst { store: s.clone(), kind: Kind::Unicode(s) })
            }
            n => Err(format!("Version de PST no soportada: {n}")),
        }
    }

    fn entry_id(&self, node: u32) -> Result<EntryId, String> { self.store.properties().make_entry_id(NodeId::from(node)).map_err(|e| e.to_string()) }

    fn subfolders(&self, folder: &dyn Folder) -> Vec<Rc<dyn Folder>> {
        let Some(t) = folder.hierarchy_table() else { return vec![] };
        t.rows_matrix().filter_map(|r| self.entry_id(u32::from(r.id())).ok()).filter_map(|id| self.store.open_folder(&id).ok()).collect()
    }

    /// Recorre las carpetas en profundidad y entrega cada mensaje de correo a `f` con su ruta de carpeta.
    pub fn walk(&self, default_folder: &str, opts: &ParseOptions, f: &mut dyn FnMut(NormalizedMessage) -> bool) -> Result<(), String> {
        let root = self.store.open_folder(&self.entry_id(NID_ROOT_FOLDER)?).map_err(|e| e.to_string())?;
        let mut stack: Vec<(Rc<dyn Folder>, Vec<String>)> = vec![(root, vec![])];
        while let Some((folder, path)) = stack.pop() {
            let mut subs = vec![];
            for sub in self.subfolders(folder.as_ref()) {
                let name = sub.properties().display_name().unwrap_or_default();
                let name = name.trim_end_matches('\0');
                let name = if name.is_empty() { "Carpeta" } else { name }.replace('/', "-");
                let mut p = path.clone();
                p.push(name);
                subs.push((sub, p));
            }
            stack.extend(subs.into_iter().rev());
            let Some(table) = folder.contents_table() else { continue };
            let label = if path.is_empty() { default_folder.to_string() } else { path.join("/") };
            for (id, vals) in rows(table.as_ref(), &[MESSAGE_CLASS, MESSAGE_CODEPAGE]) {
                let cp = integer(vals.get(&MESSAGE_CODEPAGE)).map_or(1252, |c| c as u32);
                let class = string(vals.get(&MESSAGE_CLASS), cp);
                if !is_mail(class.as_deref()) { continue; }
                if let Ok(m) = self.read_message(id, &label, opts) {
                    if !f(m) { return Ok(()); }
                }
            }
        }
        Ok(())
    }

    fn read_message(&self, id: u32, folder: &str, opts: &ParseOptions) -> Result<NormalizedMessage, String> {
        let eid = self.entry_id(id)?;
        // Mensaje concreto (necesario para abrir sus adjuntos) y adjuntos leidos.
        let (msg, atts): (Rc<dyn Message>, Vec<NormalizedAttachment>) = match &self.kind {
            Kind::Unicode(s) => {
                let m = UnicodeMessage::read(s.clone(), &eid, None).map_err(|e| e.to_string())?;
                let mut out = vec![];
                if let Some(t) = m.attachment_table() {
                    for (aid, _) in rows(t.as_ref(), &[]) {
                        if let Ok(a) = UnicodeAttachment::read(m.clone(), NodeId::from(aid), None) { if let Some(x) = convert_attachment(a.as_ref(), opts) { out.push(x); } }
                    }
                }
                (m, out)
            }
            Kind::Ansi(s) => {
                let m = AnsiMessage::read(s.clone(), &eid, None).map_err(|e| e.to_string())?;
                let mut out = vec![];
                if let Some(t) = m.attachment_table() {
                    for (aid, _) in rows(t.as_ref(), &[]) {
                        if let Ok(a) = AnsiAttachment::read(m.clone(), NodeId::from(aid), None) { if let Some(x) = convert_attachment(a.as_ref(), opts) { out.push(x); } }
                    }
                }
                (m, out)
            }
        };
        Ok(convert(msg.as_ref(), atts, folder, opts))
    }
}

fn is_mail(class: Option<&str>) -> bool {
    match class { None | Some("") | Some("IPM") => true, Some(c) => { let l = c.to_ascii_lowercase(); ["ipm.note", "ipm.post", "report", "ipm.schedule.meeting"].iter().any(|p| l.starts_with(p)) } }
}

fn convert_attachment(a: &dyn Attachment, opts: &ParseOptions) -> Option<NormalizedAttachment> {
    let p = a.properties();
    let cp = 1252;
    let s = |id| string(p.get(id), cp).filter(|x| !x.is_empty());
    let data = match a.data()? {
        AttachmentData::Binary(b) => b.buffer().to_vec(),
        // Mensaje incrustado: se convierte en un .eml adjunto (sin sus propios adjuntos, que este lector no recorre).
        AttachmentData::Message(m) => {
            let inner = convert(m.as_ref(), vec![], "", opts);
            let name = s(ATTACH_LONG_FILENAME).or_else(|| s(ATTACH_FILENAME)).or_else(|| s(DISPLAY_NAME)).or_else(|| Some(inner.subject.clone()).filter(|x| !x.is_empty())).unwrap_or_else(|| "mensaje".into());
            let data = crate::compose::compose_eml(&inner);
            return Some(NormalizedAttachment { name: if name.to_ascii_lowercase().ends_with(".eml") { name } else { format!("{name}.eml") }, mime: "message/rfc822".into(), size: data.len(), cid: None, inline: false, data });
        }
    };
    let cid = s(ATTACH_CONTENT_ID).map(|c| c.trim_matches(['<', '>']).to_string()).filter(|c| !c.is_empty());
    let _ = ATTACH_DATA;
    Some(NormalizedAttachment {
        name: s(ATTACH_LONG_FILENAME).or_else(|| s(ATTACH_FILENAME)).or_else(|| s(DISPLAY_NAME)).unwrap_or_else(|| "adjunto".into()),
        mime: s(ATTACH_MIME).unwrap_or_else(|| "application/octet-stream".into()),
        size: data.len(), inline: cid.is_some(), cid, data,
    })
}

fn convert(m: &dyn Message, attachments: Vec<NormalizedAttachment>, folder: &str, opts: &ParseOptions) -> NormalizedMessage {
    let props = m.properties();
    let get = |id: u16| props.get(id);
    let cp = integer(get(MESSAGE_CODEPAGE)).or_else(|| integer(get(INTERNET_CPID))).map_or(1252, |c| c as u32);
    let text = |id: u16| string(get(id), cp);
    let (mut to, mut cc, mut bcc): (Vec<Address>, Vec<Address>, Vec<Address>) = (vec![], vec![], vec![]);
    if let Some(t) = m.recipient_table() {
        for (_, v) in rows(t.as_ref(), &[RECIPIENT_TYPE, DISPLAY_NAME, EMAIL_ADDRESS, SMTP_ADDRESS]) {
            let s = |id| string(v.get(&id), cp);
            let email = s(SMTP_ADDRESS).filter(|x| !x.is_empty()).or_else(|| s(EMAIL_ADDRESS)).unwrap_or_default();
            let name = s(DISPLAY_NAME).filter(|n| *n != email && !n.is_empty()).unwrap_or_default();
            let a = Address { name, email };
            match integer(v.get(&RECIPIENT_TYPE)) { Some(2) => cc.push(a), Some(3) => bcc.push(a), _ => to.push(a) }
        }
    }
    let headers = text(TRANSPORT_HEADERS).unwrap_or_default();
    let mut from: Option<Address> = None;
    let mut message_id = text(INTERNET_MESSAGE_ID).filter(|s| !s.is_empty());
    let mut in_reply_to = text(IN_REPLY_TO).filter(|s| !s.is_empty());
    let mut references = vec![];
    let mut date = time_ms(get(CLIENT_SUBMIT_TIME)).or_else(|| time_ms(get(DELIVERY_TIME)));
    if !headers.trim().is_empty() {
        if let Some(p) = parse_rfc822(format!("{headers}\r\n\r\n").as_bytes(), opts) {
            if p.from.as_ref().is_some_and(|f| !f.email.is_empty()) { from = p.from.clone(); }
            message_id = p.message_id.or(message_id);
            in_reply_to = p.in_reply_to.or(in_reply_to);
            references = p.references;
            date = date.or(p.date);
            if to.is_empty() { to = p.to; }
            if cc.is_empty() { cc = p.cc; }
        }
    }
    let subject = text(SUBJECT).map(|s| { let mut c = s.chars(); if c.next() == Some('\u{1}') { c.next(); c.as_str().to_string() } else { s } }).unwrap_or_default();
    if from.is_none() {
        let e = text(SENDER_EMAIL).unwrap_or_default();
        let n = text(SENDER_NAME).unwrap_or_default();
        let a = Address { name: if !n.is_empty() && n != e { n.clone() } else { String::new() }, email: if e.contains('@') { e.clone() } else if !n.is_empty() { n.clone() } else { e.clone() } };
        if !(a.email.is_empty() && a.name.is_empty()) { from = Some(a); }
    }
    let mut body = text(BODY).unwrap_or_default();
    let mut html = match get(HTML) {
        Some(PropertyValue::Binary(b)) => Some(decode(b.buffer(), integer(get(INTERNET_CPID)).map_or(cp, |c| c as u32))).filter(|s| !s.is_empty()),
        v => string(v, cp).filter(|s| !s.is_empty()),
    };
    if html.is_none() && body.trim().is_empty() {
        if let Some(rtf) = binary(get(RTF_COMPRESSED)).and_then(rtf_from_compressed) {
            let c = rtf_to_content(&rtf);
            body = c.text;
            html = c.html;
        }
    }
    let headers = if headers.is_empty() {
        let f = |a: &Address| if a.name.is_empty() { a.email.clone() } else { format!("{} <{}>", a.name, a.email) };
        let mut v = vec![];
        if let Some(a) = &from { v.push(format!("From: {}", f(a))); }
        if !to.is_empty() { v.push(format!("To: {}", to.iter().map(f).collect::<Vec<_>>().join(", "))); }
        v.push(format!("Subject: {subject}"));
        if let Some(d) = date.and_then(chrono::DateTime::from_timestamp_millis) { v.push(format!("Date: {}", d.format("%a, %d %b %Y %H:%M:%S GMT"))); }
        v.push("(Mensaje de PST/OST sin cabeceras de transporte.)".into());
        v.join("\r\n")
    } else { headers };
    let read = integer(get(MESSAGE_FLAGS)).is_some_and(|f| f & 1 != 0);
    NormalizedMessage { message_id, in_reply_to, references, subject, from, to, cc, bcc, date, text: body, html, headers, attachments, folder: folder.to_string(), labels: vec![], unread: !read }
}
