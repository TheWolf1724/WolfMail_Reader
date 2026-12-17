//! Fecha de un mensaje a partir de sus cabeceras: ilegible = nula, nunca "ahora".
use chrono::{Local, NaiveDate, TimeZone, Utc};
use regex::Regex;
use std::sync::LazyLock;

static DATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:[A-Za-z]{3},?\s+)?\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:[+-]\d{4}|[A-Z]{1,5}))?").unwrap()
});
static PARSE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[A-Za-z]{3,9},?\s+)?(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([+-]\d{2}:?\d{2})|([A-Za-z]{1,5}))?\s*$").unwrap()
});
static UNFOLD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r?\n[ \t]+").unwrap());
static DATE_H: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?im)^Date:[ \t]*(.*)$").unwrap());
static RECEIVED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?im)^Received:.*;[ \t]*(.+)$").unwrap());
static PAREN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\([^)]*\)").unwrap());
static DOTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\d{1,2})\.(\d{2})\.(\d{2})(\s|$)").unwrap());

fn tz_offset_min(name: &str) -> Option<i32> {
    Some(match name.to_ascii_uppercase().as_str() {
        "Z" | "UT" | "UTC" | "GMT" | "WET" => 0,
        "EST" => -300, "EDT" => -240, "CST" => -360, "CDT" => -300,
        "MST" => -420, "MDT" => -360, "PST" => -480, "PDT" => -420,
        "CEST" | "MESZ" => 120, "CET" | "MEZ" | "BST" | "WEST" => 60,
        "EEST" => 180, "EET" => 120, "IST" => 330,
        _ => return None,
    })
}

fn month(m: &str) -> Option<u32> {
    let m = m.to_ascii_lowercase();
    let m = match &m[..m.len().min(3)] { "ene" => "jan", "abr" => "apr", "ago" => "aug", "dic" => "dec", x => x };
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].iter().position(|x| *x == m).map(|i| i as u32 + 1)
}

/// Equivale a `validTime`: milisegundos UTC o `None`.
pub fn valid_time(s: &str) -> Option<i64> {
    let s = DOTS.replace(s.trim(), "$1:$2:$3$4");
    let c = PARSE.captures(s.trim())?;
    let day: u32 = c[1].parse().ok()?;
    let mon = month(&c[2])?;
    let mut year: i32 = c[3].parse().ok()?;
    if c[3].len() <= 2 { year += if year < 50 { 2000 } else { 1900 }; }
    let (h, mi): (u32, u32) = (c[4].parse().ok()?, c[5].parse().ok()?);
    let sec: u32 = c.get(6).map_or(Some(0), |x| x.as_str().parse().ok())?;
    let naive = NaiveDate::from_ymd_opt(year, mon, day)?.and_hms_opt(h, mi, sec)?;
    let ms = if let Some(off) = c.get(7) {
        let t = off.as_str().replace(':', "");
        let sign = if t.starts_with('-') { -1 } else { 1 };
        let (oh, om): (i32, i32) = (t[1..3].parse().ok()?, t[3..5].parse().ok()?);
        naive.and_utc().timestamp_millis() - (sign * (oh * 60 + om)) as i64 * 60_000
    } else if let Some(z) = c.get(8) {
        naive.and_utc().timestamp_millis() - tz_offset_min(z.as_str())? as i64 * 60_000
    } else {
        Local.from_local_datetime(&naive).earliest()?.timestamp_millis()
    };
    let max = Utc::now().timestamp_millis() + 366 * 86_400_000;
    if ms < 0 || ms > max { None } else { Some(ms) }
}

/// Fecha del mensaje a partir de las cabeceras en bruto (misma logica que `headerDate` de TypeScript).
pub fn header_date(headers: &str) -> Option<i64> {
    let unfolded = UNFOLD.replace_all(headers, " ");
    if let Some(d) = DATE_H.captures(&unfolded) {
        let clean = PAREN.replace_all(&d[1], "");
        if let Some(t) = valid_time(clean.trim()) { return Some(t); }
        if let Some(m) = DATE_RE.find(&clean) {
            if let Some(t) = valid_time(m.as_str()) { return Some(t); }
        }
    }
    let rec: Vec<_> = RECEIVED.captures_iter(&unfolded).collect();
    for c in rec.iter().rev() {
        if let Some(t) = valid_time(PAREN.replace_all(&c[1], "").trim()) { return Some(t); }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    fn utc(y: i32, m: u32, d: u32, h: u32, mi: u32, s: u32) -> i64 {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, mi, s).unwrap().and_utc().timestamp_millis()
    }
    #[test]
    fn ilegible_es_nula() {
        assert_eq!(header_date("Date: garbage\r\nFrom: a@b.c"), None);
        assert_eq!(header_date("From: a@b.c"), None);
    }
    #[test]
    fn casos_de_ts() {
        assert_eq!(header_date("Date: Thu, 23 Aug 2001 15:49:51 -0700 (PDT),Thu, 23 Aug 2001 15:49:51 -0600"), Some(utc(2001, 8, 23, 22, 49, 51)));
        assert_eq!(header_date("Received: from x by y; Mon, 02 Mar 2020 10:00:00 +0000\r\nSubject: s"), Some(utc(2020, 3, 2, 10, 0, 0)));
        assert_eq!(header_date("Date: Tue, 03 Mar 2020\r\n 11:00:00 +0100"), Some(utc(2020, 3, 3, 10, 0, 0)));
        assert_eq!(header_date("Date: Mon, 1 Jan 2024 10:00:00 CEST\n"), Some(utc(2024, 1, 1, 8, 0, 0)));
        assert_eq!(header_date("Date: Mon, 1 Jan 2024 10.00.00 +0100\n"), Some(utc(2024, 1, 1, 9, 0, 0)));
    }
    #[test]
    fn futuro_absurdo_nulo() {
        assert_eq!(header_date("Date: Mon, 1 Jan 2999 10:00:00 +0000"), None);
    }
}
