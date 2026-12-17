//! Nucleo de WolfMail: lectura de correo (solo lectura). Sin UI ni red.
#![forbid(unsafe_code)]

pub mod compose;
pub mod date;
pub mod detect;
pub mod importer;
pub mod library;
pub mod mbox;
pub mod model;
pub mod msg;
pub mod pst;
mod pst_cache;
pub mod query;
pub mod rfc822;
pub mod rtf;
pub mod tnef;
pub mod text;
pub mod threading;

pub use model::{Address, NormalizedAttachment, NormalizedMessage};

/// Opciones comunes de lectura.
#[derive(Clone, Debug)]
pub struct ParseOptions {
    /// Carpeta por defecto para formatos sin jerarquia (eml, msg, mbox).
    pub default_folder: String,
}

use std::path::Path;

/// Lee un fichero de correo (eml, emlx, mbox) y entrega cada mensaje a `f`. Los formatos binarios llegan en sprints siguientes.
pub fn parse_file(path: &Path, opts: &ParseOptions, mut f: impl FnMut(NormalizedMessage)) -> Result<(), String> {
    use detect::{detect_kind, ext_of, Kind};
    let kind = detect_kind(path).map_err(|e| e.to_string())?.ok_or_else(|| "Formato no reconocido".to_string())?;
    match kind {
        Kind::Eml => {
            let raw = std::fs::read(path).map_err(|e| e.to_string())?;
            let body: &[u8] = if ext_of(path) == "emlx" {
                match raw.iter().position(|&b| b == b'\n') {
                    Some(nl) => {
                        let len = std::str::from_utf8(&raw[..nl]).ok().and_then(|s| s.trim().parse::<usize>().ok()).filter(|&n| n > 0);
                        match len { Some(n) => &raw[nl + 1..(nl + 1 + n).min(raw.len())], None => &raw[nl + 1..] }
                    }
                    None => &raw[..0],
                }
            } else { &raw };
            if let Some(m) = rfc822::parse_rfc822(body, opts) { f(m); }
            Ok(())
        }
        Kind::Mbox => {
            let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
            for raw in mbox::MboxReader::new(file) {
                if let Some(m) = mbox::parse_mbox_bytes(&raw, opts) { f(m); }
            }
            Ok(())
        }
        Kind::Msg => {
            let raw = std::fs::read(path).map_err(|e| e.to_string())?;
            f(msg::parse_msg_bytes(&raw, opts)?);
            Ok(())
        }
        Kind::Pst => {
            let pst = pst::Pst::open(path)?;
            pst.walk(&opts.default_folder, opts, &mut |m| { f(m); true })
        }
    }
}

/// Ejecuta `f` capturando panicos: un mensaje hostil que provoque un fallo interno se cuenta como ilegible y no tumba la app.
pub fn guarded<T>(f: impl FnOnce() -> T) -> Option<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).ok()
}
