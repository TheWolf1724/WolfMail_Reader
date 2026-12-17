use std::{fs::File, io::Read, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind { Eml, Msg, Mbox, Pst }

pub const SUPPORTED_EXTENSIONS: [&str; 8] = ["eml", "emlx", "msg", "oft", "mbox", "mbx", "pst", "ost"];
const CFB_MAGIC: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

pub fn ext_of(p: &Path) -> String { p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase() }

/// Fichero dentro de cur/ o new/ (Maildir).
pub fn is_maildir_file(p: &Path) -> bool {
    p.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("cur") || n.eq_ignore_ascii_case("new"))
}

/// Formato por firma y, si no basta, por extension (igual que `detectKind`).
pub fn detect_kind(p: &Path) -> std::io::Result<Option<Kind>> {
    let mut head = [0u8; 16];
    let n = File::open(p)?.read(&mut head)?;
    let h = &head[..n];
    if h.starts_with(b"!BDN") { return Ok(Some(Kind::Pst)); }
    if h.starts_with(&CFB_MAGIC) { return Ok(Some(Kind::Msg)); }
    if h.starts_with(b"From ") { return Ok(Some(Kind::Mbox)); }
    let ext = ext_of(p);
    Ok(match ext.as_str() {
        "eml" | "emlx" => Some(Kind::Eml),
        "mbox" | "mbx" => Some(Kind::Mbox),
        _ if is_maildir_file(p) => Some(Kind::Eml),
        _ => None,
    })
}

/// Recorre una carpeta (ordenada por nombre) y devuelve los ficheros de correo.
pub fn find_mail_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut es: Vec<_> = rd.flatten().collect();
    es.sort_by_key(|e| e.file_name());
    for e in es {
        let p = e.path();
        let Ok(t) = e.file_type() else { continue };
        let name = e.file_name().to_string_lossy().to_string();
        if t.is_dir() { find_mail_files(&p, out); }
        else if !t.is_file() { continue }
        else if SUPPORTED_EXTENSIONS.contains(&ext_of(&p).as_str()) { out.push(p) }
        else if is_maildir_file(&p) && !name.starts_with('.') { out.push(p) }
        else if p.extension().is_none() && !name.starts_with('.') && matches!(detect_kind(&p), Ok(Some(Kind::Mbox))) { out.push(p) }
    }
}
