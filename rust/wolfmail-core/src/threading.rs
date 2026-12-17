use regex::Regex;
use std::sync::LazyLock;

static PREFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*((re|rv|fw|fwd|enc|r|aw|wg|sv|vs|tr)\s*(\[\d+\])?\s*:\s*)+").unwrap());
static WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static REF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^<>\s]+>").unwrap());
static BARE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[^\s<>]+@[^\s<>]+$").unwrap());

pub fn normalize_subject(subject: &str) -> String {
    let s = PREFIX.replace(subject, "");
    WS.replace_all(&s, " ").trim().to_lowercase()
}

pub fn clean_message_id(id: &str) -> Option<String> {
    let inner = REF.find(id).map(|m| &m.as_str()[1..m.as_str().len() - 1]);
    let v = match inner {
        Some(v) => v.trim(),
        None => {
            if !BARE.is_match(id.trim()) {
                return None;
            }
            id.trim()
        }
    };
    if v.is_empty() { None } else { Some(v.to_lowercase()) }
}

pub fn parse_references(value: &str) -> Vec<String> {
    REF.find_iter(value).filter_map(|m| clean_message_id(m.as_str())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn asunto_y_ids() {
        assert_eq!(normalize_subject("RE: Re[2]:  Hola   Mundo"), "hola mundo");
        assert_eq!(clean_message_id("<ABC@x.com>").as_deref(), Some("abc@x.com"));
        assert_eq!(clean_message_id("basura"), None);
        assert_eq!(parse_references("<a@b> <C@D>\n <e@f>"), vec!["a@b", "c@d", "e@f"]);
    }
}
