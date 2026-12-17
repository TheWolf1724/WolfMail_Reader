//! MBOX en streaming (Gmail Takeout, Thunderbird): una `Vec<u8>` por mensaje, sin cargar el fichero entero.
use crate::model::NormalizedMessage;
use crate::rfc822::parse_rfc822;
use crate::ParseOptions;
use base64::Engine;
use regex::Regex;
use regex::bytes::Regex as BRegex;
use std::io::{BufRead, BufReader, Read};
use std::sync::LazyLock;

const MAX_MESSAGE: usize = 512 * 1024 * 1024;
const MAX_LINE: u64 = 1 << 24;

static FROM_LINE: LazyLock<BRegex> =
    LazyLock::new(|| BRegex::new(r"(?-u)^From \S+[^\n]{0,400}\d{2}:\d{2}(:\d{2})?\s|^From \S+ [^\n]{1,400}\d{4}\s*$").unwrap());

pub struct MboxReader<R: Read> {
    r: BufReader<R>,
    current: Vec<u8>,
    has: bool,
    prev_blank: bool,
    started: bool,
    size: usize,
    overflow: bool,
    done: bool,
    max_message: usize,
}

impl<R: Read> MboxReader<R> {
    pub fn new(r: R) -> Self { Self::with_limit(r, MAX_MESSAGE) }
    pub fn with_limit(r: R, max_message: usize) -> Self {
        Self { r: BufReader::with_capacity(1 << 20, r), current: vec![], has: false, prev_blank: true, started: false, size: 0, overflow: false, done: false, max_message }
    }
    fn flush(&mut self) -> Option<Vec<u8>> {
        let skipped = self.overflow;
        self.size = 0;
        self.overflow = false;
        let mut cur = std::mem::take(&mut self.current);
        self.has = false;
        if cur.is_empty() || skipped { return None; }
        while cur.last() == Some(&b'\n') { cur.pop(); }
        cur.push(b'\n');
        Some(cur)
    }
}

impl<R: Read> Iterator for MboxReader<R> {
    type Item = Vec<u8>;
    fn next(&mut self) -> Option<Vec<u8>> {
        if self.done { return None; }
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = (&mut self.r).take(MAX_LINE).read_until(b'\n', &mut line).unwrap_or(0);
            if n == 0 {
                self.done = true;
                return self.flush();
            }
            if line.last() == Some(&b'\n') { line.pop(); }
            else if n as u64 >= MAX_LINE {
                // una linea de mas de 16 MB no es correo: se descarta el resto
                let mut skip = Vec::new();
                let _ = self.r.read_until(b'\n', &mut skip);
                line.clear();
            }
            if line.last() == Some(&b'\r') { line.pop(); }
            if self.prev_blank && line.starts_with(b"From ") && line.len() < 1000 && FROM_LINE.is_match(&line) {
                let m = if self.started { self.flush() } else { None };
                self.started = true;
                self.prev_blank = false;
                if m.is_some() { return m; }
                continue;
            }
            if line.starts_with(b">") {
                let k = line.iter().take_while(|&&b| b == b'>').count();
                if line[k..].starts_with(b"From ") { line.remove(0); }
            }
            self.prev_blank = line.is_empty();
            if self.started {
                self.size += line.len() + 1;
                if self.size > self.max_message { self.overflow = true; self.current.clear(); }
                else if !self.overflow { if self.has { self.current.push(b'\n'); } self.current.extend_from_slice(&line); self.has = true; }
            } else if !line.is_empty() {
                // Fichero sin linea "From " inicial: un solo mensaje.
                self.started = true;
                self.current.extend_from_slice(&line);
                self.has = true;
            }
        }
    }
}

static UNREAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(unread|no le[ií]do|sin leer)$").unwrap());
static MAILBOXES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(inbox|recibidos|bandeja de entrada|sent|enviados|drafts|borradores|spam|trash|papelera|archived|archivados)$").unwrap());
static SYSTEM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(destacados|starred|important|importante|categor[ií]a|category|opened|abierto|chat|chats|unread|no le[ií]do|sin leer)").unwrap());
static GLABELS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?im)^X-Gmail-Labels:\s*((?:.*\r?\n(?:[ \t].*\r?\n)*))").unwrap());
static STATUS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?im)^Status:[ \t]*(\S*)").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"=\?([\w-]+)\?([QqBb])\?([^?]*)\?=").unwrap());
static UNFOLD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r?\n[ \t]+").unwrap());

/// Decodifica palabras RFC 2047 sueltas.
pub fn mime_words_decode(v: &str) -> String {
    WORD.replace_all(v, |c: &regex::Captures| {
        let bytes = if c[2].eq_ignore_ascii_case("b") {
            base64::engine::general_purpose::STANDARD.decode(c[3].as_bytes()).ok()
        } else {
            let t = c[3].replace('_', " ").into_bytes();
            let mut o = Vec::with_capacity(t.len());
            let mut i = 0;
            while i < t.len() {
                if t[i] == b'=' && i + 2 < t.len() + 0 && i + 2 <= t.len() - 1 + 0 {
                    if let Ok(b) = u8::from_str_radix(std::str::from_utf8(&t[i + 1..i + 3]).unwrap_or("zz"), 16) { o.push(b); i += 3; continue; }
                }
                o.push(t[i]); i += 1;
            }
            Some(o)
        };
        match (bytes, encoding_rs::Encoding::for_label(c[1].as_bytes())) {
            (Some(b), Some(enc)) => enc.decode(&b).0.into_owned(),
            _ => c[0].to_string(),
        }
    }).into_owned()
}

/// Aplica etiquetas de Gmail Takeout o `Status:` a un mensaje de mbox.
pub fn apply_mbox_meta(msg: &mut NormalizedMessage, default_folder: &str) {
    let h = format!("{}\n", msg.headers);
    if let Some(m) = GLABELS.captures(&h) {
        let joined = UNFOLD.replace_all(&m[1], "");
        let labels: Vec<String> = mime_words_decode(joined.trim()).split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        msg.unread = labels.iter().any(|l| UNREAD.is_match(l));
        let folder = labels.iter().find(|l| MAILBOXES.is_match(l)).or_else(|| labels.iter().find(|l| !SYSTEM.is_match(l))).or(labels.first());
        if let Some(f) = folder { msg.folder = format!("{}/{}", default_folder, f.replace('/', "-")); }
        msg.labels = labels;
    } else if let Some(st) = STATUS.captures(&msg.headers) {
        if !st[1].contains('R') { msg.unread = true; }
    }
}

pub fn parse_mbox_bytes(raw: &[u8], opts: &ParseOptions) -> Option<NormalizedMessage> {
    let mut m = parse_rfc822(raw, opts)?;
    apply_mbox_meta(&mut m, &opts.default_folder);
    Some(m)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn split(s: &str) -> Vec<String> { MboxReader::new(s.as_bytes()).map(|b| String::from_utf8(b).unwrap()).collect() }

    #[test]
    fn separa_y_deshace_from() {
        let v = split("From a@b.c Mon Jan  1 10:00:00 2024\nSubject: 1\n\nhola\n>From x\n\nFrom d@e.f Mon Jan  1 11:00:00 2024\nSubject: 2\n\nadios\n");
        assert_eq!(v.len(), 2);
        assert_eq!(v[0], "Subject: 1\n\nhola\nFrom x\n");
        assert_eq!(v[1], "Subject: 2\n\nadios\n");
    }
    #[test]
    fn sin_from_inicial_es_un_mensaje() {
        assert_eq!(split("Subject: x\n\ncuerpo\n").len(), 1);
    }
    #[test]
    fn limite_por_mensaje() {
        let big = format!("From a@b.c Mon Jan  1 10:00:00 2024\nSubject: big\n\n{}\nFrom a@b.c Mon Jan  1 11:00:00 2024\nSubject: ok\n\nx\n", "y".repeat(5000)).replace("\nFrom a@b.c Mon Jan  1 11", "\n\nFrom a@b.c Mon Jan  1 11");
        let v: Vec<_> = MboxReader::with_limit(big.as_bytes(), 1000).collect();
        assert_eq!(v.len(), 1);
        assert!(String::from_utf8_lossy(&v[0]).contains("ok"));
    }
    #[test]
    fn etiquetas_gmail() {
        let raw = b"From a@b.c Mon Jan  1 10:00:00 2024\nX-Gmail-Labels: Recibidos,Clientes,Unread\nSubject: s\n\nx\n";
        let o = ParseOptions { default_folder: "T".into() };
        let b = MboxReader::new(&raw[..]).next().unwrap();
        let m = parse_mbox_bytes(&b, &o).unwrap();
        assert_eq!(m.folder, "T/Recibidos");
        assert!(m.unread);
        assert_eq!(m.labels.len(), 3);
    }
}
