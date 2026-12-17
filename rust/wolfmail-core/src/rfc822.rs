//! Mensaje RFC 822 en bruto -> `NormalizedMessage` (equivale a `parseRfc822` de common.ts).
use crate::date::header_date;
use crate::model::{Address, NormalizedAttachment, NormalizedMessage};
use crate::text::cut_chars;
use crate::threading::{clean_message_id, parse_references};
use crate::ParseOptions;
use mail_parser::{Addr, Address as MpAddress, MessageParser, MimeHeaders, PartType};

fn flatten(a: Option<&MpAddress>) -> Vec<Address> {
    let mut out = Vec::new();
    let mut push = |x: &Addr| {
        let (name, email) = (x.name().unwrap_or(""), x.address().unwrap_or(""));
        if !name.is_empty() || !email.is_empty() {
            out.push(Address { name: name.to_string(), email: email.to_string() });
        }
    };
    match a {
        Some(MpAddress::List(l)) => l.iter().for_each(&mut push),
        Some(MpAddress::Group(gs)) => gs.iter().flat_map(|g| g.addresses.iter()).for_each(&mut push),
        None => {}
    }
    out
}

/// Cabeceras en bruto: hasta la primera linea en blanco (maximo 200.000 caracteres).
pub fn raw_headers(raw: &[u8]) -> String {
    let find = |pat: &[u8]| raw.windows(pat.len()).position(|w| w == pat);
    let end = match (find(b"\r\n\r\n"), find(b"\n\n")) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => raw.len(),
    };
    let s = String::from_utf8_lossy(&raw[..end]);
    cut_chars(&s, 200_000).to_string()
}

pub fn parse_rfc822(raw: &[u8], opts: &ParseOptions) -> Option<NormalizedMessage> {
    let m = MessageParser::default().parse(raw)?;
    let headers = raw_headers(raw);

    let text_part = m.text_bodies().find(|p| matches!(p.body, PartType::Text(_)));
    let html = m.html_bodies().find(|p| p.is_text_html()).and_then(|p| p.text_contents()).map(str::to_string);
    let text = match text_part.and_then(|p| p.text_contents()) {
        Some(t) => t.replace("\r\n", "\n"), // igual que el nucleo TypeScript: saltos de linea \n
        None => String::new(), // sin parte text/plain: la biblioteca usa `strip_tags(html)` (igual que TS)
    };

    let mut attachments: Vec<NormalizedAttachment> = m
        .attachments()
        .map(|a| {
            let mime = a
                .content_type()
                .map(|c| format!("{}/{}", c.ctype(), c.subtype().unwrap_or("octet-stream")))
                .unwrap_or_else(|| "application/octet-stream".into());
            let cid = a.content_id().map(|c| c.trim_matches(['<', '>']).to_string()).filter(|c| !c.is_empty());
            let inline = a.content_disposition().is_some_and(|d| d.ctype().eq_ignore_ascii_case("inline")) || cid.is_some();
            let name = a.attachment_name().map(str::to_string).unwrap_or_else(|| if mime.starts_with("message/") { "mensaje.eml".into() } else { "adjunto".into() });
            let data = a.contents().to_vec();
            NormalizedAttachment { name, mime, size: data.len(), cid, inline, data }
        })
        .collect();
    // winmail.dat (TNEF): se sustituye por los adjuntos reales que contiene.
    for i in (0..attachments.len()).rev() {
        let a = &attachments[i];
        let is_t = a.name.eq_ignore_ascii_case("winmail.dat") || a.mime.to_ascii_lowercase().contains("ms-tnef");
        if !is_t { continue; }
        let inner = crate::tnef::parse_tnef(&a.data);
        if inner.is_empty() { continue; }
        let rep = inner.into_iter().map(|f| NormalizedAttachment { mime: crate::tnef::mime_from_name(&f.name).into(), size: f.data.len(), name: f.name, cid: None, inline: false, data: f.data });
        attachments.splice(i..=i, rep);
    }

    let hdr = |n: &str| m.header_raw(n).map(|s| s.trim().to_string());
    Some(NormalizedMessage {
        message_id: hdr("Message-ID").filter(|s| !s.is_empty()),
        in_reply_to: hdr("In-Reply-To").and_then(|s| clean_message_id(&s)).map(|_| hdr("In-Reply-To").unwrap()),
        references: hdr("References").map(|s| parse_references(&s)).unwrap_or_default(),
        subject: m.subject().unwrap_or("").to_string(),
        from: flatten(m.from()).into_iter().next(),
        to: flatten(m.to()),
        cc: flatten(m.cc()),
        bcc: flatten(m.bcc()),
        date: header_date(&headers),
        text,
        html,
        headers,
        attachments,
        folder: opts.default_folder.clone(),
        labels: vec![],
        unread: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn o() -> ParseOptions { ParseOptions { default_folder: "x".into() } }

    #[test]
    fn eml_simple_con_adjunto() {
        let raw = "From: =?utf-8?Q?Mar=C3=ADa?= <maria@ex.com>\r\nTo: a@b.c, \"Z\" <z@b.c>\r\nSubject: =?utf-8?B?SG9sYQ==?=\r\nMessage-ID: <ID1@ex.com>\r\nDate: Tue, 03 Mar 2020 11:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\ncuerpo\r\n--B\r\nContent-Type: text/plain; name=\"a.txt\"\r\nContent-Disposition: attachment; filename=\"a.txt\"\r\n\r\nhola\r\n--B--\r\n";
        let m = parse_rfc822(raw.as_bytes(), &o()).unwrap();
        assert_eq!(m.from.as_ref().unwrap().name, "María");
        assert_eq!(m.subject, "Hola");
        assert_eq!(m.to.len(), 2);
        assert_eq!(m.text.trim(), "cuerpo");
        assert_eq!(m.attachments.len(), 1);
        assert_eq!(m.attachments[0].name, "a.txt");
        assert_eq!(m.date, Some(1583229600000));
        assert_eq!(m.message_id.as_deref(), Some("<ID1@ex.com>"));
    }

    #[test]
    fn solo_html_genera_texto() {
        let raw = "From: a@b.c\r\nContent-Type: text/html\r\n\r\n<p>Hola <b>mundo</b></p>";
        let m = parse_rfc822(raw.as_bytes(), &o()).unwrap();
        assert_eq!(m.text, "");
        assert!(m.html.is_some());
    }
}
