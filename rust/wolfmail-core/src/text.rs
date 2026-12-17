//! Texto plano a partir de HTML (equivale a `stripTags`/`dropBlocks`) y utilidades de cadenas.
use regex::{Captures, Regex};
use std::sync::LazyLock;

/// Quita bloques `<name ...>...</name>` (lineal, sin regex perezosas).
pub fn drop_blocks(html: &str, names: &[&str]) -> String {
    let low = html.to_ascii_lowercase(); // mismos indices que html (solo ASCII cambia)
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    loop {
        let mut at: Option<(usize, &str)> = None;
        for n in names {
            if let Some(i) = low[pos..].find(&format!("<{n}")) {
                let i = pos + i;
                if at.map_or(true, |(a, _)| i < a) {
                    at = Some((i, n));
                }
            }
        }
        let Some((a, name)) = at else { break };
        out.push_str(&html[pos..a]);
        out.push(' ');
        match low[a..].find(&format!("</{name}>")) {
            Some(e) => pos = a + e + name.len() + 3,
            None => {
                pos = html.len();
                break;
            }
        }
    }
    out.push_str(&html[pos..]);
    out
}

static BLOCK_END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>|</(p|div|tr|li|h[1-6]|blockquote)>").unwrap());
static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>").unwrap());
static ENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)&(#x?[0-9a-f]+|[a-z]+);").unwrap());
static SP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t\u{a0}]+").unwrap());
static NLSP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r" ?\n ?").unwrap());
static NL3: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());

fn entity(c: &Captures) -> String {
    let e = &c[1];
    if let Some(num) = e.strip_prefix('#') {
        let code = if let Some(h) = num.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16).ok() } else { num.parse::<u32>().ok() };
        return match code.filter(|&n| n > 0 && n < 0x110000).and_then(char::from_u32) {
            Some(ch) => ch.to_string(),
            None => c[0].to_string(),
        };
    }
    match e.to_ascii_lowercase().as_str() {
        "nbsp" => " ",
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" | "laquo" | "raquo" => "\"",
        "apos" => "'",
        "ndash" | "mdash" => "-",
        "hellip" => "...",
        "iexcl" => "!",
        "iquest" => "?",
        _ => return c[0].to_string(),
    }
    .to_string()
}

pub fn strip_tags(html: &str) -> String {
    let html = if html.len() > 5_000_000 { cut_chars(html, 5_000_000) } else { html };
    let s = drop_blocks(html, &["script", "style", "head"]);
    let s = BLOCK_END.replace_all(&s, "\n");
    let s = TAG.replace_all(&s, " ");
    let s = ENT.replace_all(&s, entity);
    let s = SP.replace_all(&s, " ");
    let s = NLSP.replace_all(&s, "\n");
    NL3.replace_all(&s, "\n\n").trim().to_string()
}

pub fn cut_chars(s: &str, max: usize) -> &str {
    if s.len() <= max { return s; }
    let mut i = max;
    while !s.is_char_boundary(i) { i -= 1; }
    &s[..i]
}

/// Primeros 160 caracteres con los espacios colapsados.
pub fn make_snippet(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn html_a_texto() {
        assert_eq!(strip_tags("<style>x{}</style><p>Hola&nbsp;&amp; adi&oacute;s</p><p>b</p>"), "Hola & adi&oacute;s\nb");
        assert_eq!(strip_tags("a<script>alert(1)</script>b"), "a b");
        assert_eq!(strip_tags("&#65;&#x42;&#0;"), "AB&#0;");
    }
}
