//! RTF comprimido (LZFu) y conversion RTF -> texto / HTML encapsulado (equivale a rtf.ts).
use crate::text::drop_blocks;

const INIT_DICT: &str = "{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx";

/// Descomprime RTF comprimido de MAPI (LZFu o sin comprimir "MELA"). Devuelve bytes latin1.
pub fn rtf_from_compressed(data: &[u8]) -> Option<Vec<u8>> {
    if data.len() < 16 { return None; }
    let le = |o: usize| u32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]) as usize;
    let (raw_size, magic) = (le(4), &data[8..12]);
    let body = &data[16..];
    if magic == b"MELA" { return Some(body[..raw_size.min(body.len())].to_vec()); }
    if magic != b"LZFu" || raw_size > 256 * 1024 * 1024 { return None; }
    let mut dict = [0u8; 4096];
    dict[..INIT_DICT.len()].copy_from_slice(INIT_DICT.as_bytes());
    debug_assert_eq!(INIT_DICT.len(), 207);
    let mut w = INIT_DICT.len();
    let mut out = Vec::with_capacity(raw_size.min(1 << 24));
    let mut i = 0;
    'outer: while i < body.len() && out.len() < raw_size {
        let ctl = body[i];
        i += 1;
        for bit in 0..8 {
            if ctl & (1 << bit) != 0 {
                if i + 1 >= body.len() { break 'outer; }
                let r = ((body[i] as usize) << 8) | body[i + 1] as usize;
                i += 2;
                let (off, len) = ((r >> 4) & 0xfff, (r & 0xf) + 2);
                if off == w { break 'outer; }
                let mut o = off;
                for _ in 0..len {
                    let c = dict[o];
                    out.push(c);
                    dict[w] = c;
                    w = (w + 1) & 4095;
                    o = (o + 1) & 4095;
                }
            } else {
                if i >= body.len() { break 'outer; }
                let c = body[i];
                i += 1;
                out.push(c);
                dict[w] = c;
                w = (w + 1) & 4095;
            }
            if out.len() >= raw_size { break 'outer; }
        }
    }
    Some(out)
}

const SKIP: [&str; 20] = ["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "latentstyles", "listtable", "listoverridetable", "rsidtbl", "generator", "themedata", "datastore", "xmlnstbl", "mmathPr", "header", "footer", "fldinst", "", ""];

fn skip_group(rest: &[u8]) -> bool {
    let r = &rest[..rest.len().min(24)];
    if !r.starts_with(b"\\") { return false; }
    SKIP.iter().filter(|n| !n.is_empty()).any(|n| {
        r[1..].starts_with(n.as_bytes()) && !r.get(1 + n.len()).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
    })
}

fn decode_bytes(bytes: &[u8], cp: u32) -> String {
    if bytes.is_empty() { return String::new(); }
    let label = match cp { 65001 => "utf-8".to_string(), 932 => "shift_jis".into(), 936 => "gbk".into(), 949 => "euc-kr".into(), 950 => "big5".into(), n => format!("windows-{n}") };
    let enc = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::WINDOWS_1252);
    enc.decode(bytes).0.into_owned()
}

fn symbol(w: &str) -> Option<&'static str> {
    Some(match w {
        "lquote" => "\u{2018}", "rquote" => "\u{2019}", "ldblquote" => "\u{201c}", "rdblquote" => "\u{201d}",
        "endash" => "\u{2013}", "emdash" => "\u{2014}", "bullet" => "\u{2022}", "enspace" | "emspace" | "qmspace" => " ",
        _ => return None,
    })
}

#[derive(Clone, Copy)]
struct St { skip: bool, htmlrtf: bool, uc: i32 }

pub struct RtfContent { pub text: String, pub html: Option<String> }

/// `&b[i..]` sin panico si `i` pasa del final (entradas truncadas).
fn tail(b: &[u8], i: usize) -> &[u8] { b.get(i..).unwrap_or(&[]) }

fn find(h: &[u8], needle: &[u8]) -> bool { h.windows(needle.len()).any(|w| w == needle) }

/// RTF (bytes latin1) -> texto plano o, si encapsula HTML (`\fromhtml`), HTML.
pub fn rtf_to_content(rtf: &[u8]) -> RtfContent {
    let from_html = find(&rtf[..rtf.len().min(2000)], b"\\fromhtml");
    let cp = {
        let head = &rtf[..rtf.len().min(3000)];
        head.windows(8).position(|w| w == b"\\ansicpg").and_then(|p| {
            let d: String = head[p + 8..].iter().take_while(|c| c.is_ascii_digit()).map(|&c| c as char).collect();
            d.parse::<u32>().ok()
        }).unwrap_or(1252)
    };
    let mut out = String::new();
    let mut stack: Vec<St> = vec![];
    let (mut skip, mut htmlrtf, mut uc) = (false, false, 1i32);
    let (mut i, n) = (0usize, rtf.len());
    while i < n {
        let c = rtf[i];
        if c == b'{' {
            stack.push(St { skip, htmlrtf, uc });
            i += 1;
            if from_html && tail(rtf, i).starts_with(b"\\*\\htmltag") {
                i += 10;
                while i < n && rtf[i].is_ascii_digit() { i += 1; }
                if i < n && rtf[i] == b' ' { i += 1; }
                skip = false;
            } else if tail(rtf, i).starts_with(b"\\*") || skip_group(&tail(rtf, i)) {
                skip = true;
            }
            continue;
        }
        if c == b'}' {
            if let Some(s) = stack.pop() { skip = s.skip; htmlrtf = s.htmlrtf; uc = s.uc; }
            i += 1;
            continue;
        }
        let emit = !skip && !(from_html && htmlrtf);
        if c == b'\\' {
            let next = rtf.get(i + 1).copied();
            if next == Some(b'\'') {
                let mut bytes = vec![];
                while tail(rtf, i).starts_with(b"\\'") {
                    let hex = rtf.get(i + 2..i + 4).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
                    if let Some(b) = hex { bytes.push(b); }
                    i += 4;
                }
                if emit { out.push_str(&decode_bytes(&bytes, cp)); }
                continue;
            }
            if matches!(next, Some(b'\\' | b'{' | b'}')) {
                if emit { out.push(next.unwrap() as char); }
                i += 2;
                continue;
            }
            if matches!(next, Some(b'~' | b'_' | b'-')) {
                if emit { match next { Some(b'~') => out.push('\u{a0}'), Some(b'_') => out.push('-'), _ => {} } }
                i += 2;
                continue;
            }
            // palabra de control: \letras[-digitos][ ]
            let mut j = i + 1;
            while j < n && rtf[j].is_ascii_alphabetic() && j - i <= 40 { j += 1; }
            if j == i + 1 { i += 2; continue; }
            let word = std::str::from_utf8(&rtf[i + 1..j]).unwrap_or("");
            let mut k = j;
            if k < n && rtf[k] == b'-' && k + 1 < n && rtf[k + 1].is_ascii_digit() { k += 1; }
            let ds = k;
            while k < n && rtf[k].is_ascii_digit() { k += 1; }
            let arg: Option<i64> = if k > ds { std::str::from_utf8(&rtf[j..k]).ok().and_then(|s| s.parse().ok()) } else { None };
            if k < n && rtf[k] == b' ' { k += 1; }
            i = k;
            if word == "uc" { if let Some(a) = arg { uc = a.max(0) as i32; } }
            else if word == "htmlrtf" { htmlrtf = arg != Some(0); }
            else if emit {
                if word == "par" || word == "line" { if !from_html { out.push('\n'); } }
                else if let Some(s) = symbol(word) { out.push_str(s); }
                else if word == "tab" { if !from_html { out.push('\t'); } }
                else if word == "u" {
                    if let Some(a) = arg {
                        let code = if a < 0 { a + 65536 } else { a }.clamp(0, 0x10ffff) as u32;
                        out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                        for _ in 0..uc {
                            if tail(rtf, i).starts_with(b"\\'") { i += 4; }
                            else if i < n && !matches!(rtf[i], b'\\' | b'{' | b'}') { i += 1; }
                        }
                    }
                }
            }
            continue;
        }
        if c == b'\r' || c == b'\n' { i += 1; continue; }
        if emit { out.push(c as char); }
        i += 1;
    }
    if from_html {
        let text = html_to_plain(&out);
        RtfContent { text, html: Some(out) }
    } else {
        let t = out.split('\n').map(|l| l.trim_end_matches([' ', '\t'])).collect::<Vec<_>>().join("\n");
        RtfContent { text: t.trim().to_string(), html: None }
    }
}

fn html_to_plain(html: &str) -> String {
    use regex::Regex;
    use std::sync::LazyLock;
    static BR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>|</p>|</div>|</tr>").unwrap());
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>").unwrap());
    static NL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());
    let s = drop_blocks(html, &["script", "style"]);
    let s = BR.replace_all(&s, "\n");
    let s = TAG.replace_all(&s, "");
    let s = s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">");
    NL.replace_all(&s, "\n\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rtf_texto_y_acentos() {
        let c = rtf_to_content(b"{\\rtf1\\ansi\\ansicpg1252{\\fonttbl{\\f0 Arial;}}\\f0 Hola \\'e9\\'f1 \\u8364?\\par Fin}");
        assert_eq!(c.text, "Hola \u{e9}\u{f1} \u{20ac}\nFin");
        assert!(c.html.is_none());
    }
    #[test]
    fn rtf_con_html_encapsulado() {
        let c = rtf_to_content(b"{\\rtf1\\ansi\\fromhtml1 \\htmlrtf {\\htmlrtf0 {\\*\\htmltag64 <p>}Hola{\\*\\htmltag72 </p>}}}");
        assert_eq!(c.html.as_deref(), Some("<p>Hola</p>"));
        assert_eq!(c.text, "Hola");
    }
    #[test]
    fn lzfu_sin_comprimir() {
        let mut d = vec![0u8; 16];
        d[4..8].copy_from_slice(&3u32.to_le_bytes());
        d[8..12].copy_from_slice(b"MELA");
        d.extend_from_slice(b"abc");
        assert_eq!(rtf_from_compressed(&d).unwrap(), b"abc");
    }
}
