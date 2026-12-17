//! Importador: ficheros y carpetas -> biblioteca. Lee en streaming, parsea en paralelo y guarda por lotes.
use crate::detect::{detect_kind, ext_of, find_mail_files, Kind};
use crate::library::Library;
use crate::mbox::{parse_mbox_bytes, MboxReader};
use crate::model::{ImportProgress, NormalizedMessage, SourceKind};
use crate::rfc822::parse_rfc822;
use crate::ParseOptions;
use rayon::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const BATCH: usize = 256;
const BATCH_BYTES: usize = 96 * 1024 * 1024;
const MAX_SINGLE_FILE: u64 = 512 * 1024 * 1024;

fn stem(p: &Path) -> String { p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default() }
fn base(p: &Path) -> String { p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default() }

fn folder_for(file: &Path, root: Option<&Path>, kind: Kind) -> String {
    if let Some(root) = root {
        let rel = file.parent().and_then(|d| d.strip_prefix(root).ok()).map(|r| r.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/")).unwrap_or_default();
        let dir = if rel.is_empty() { base(root) } else { rel };
        return if kind == Kind::Mbox { format!("{dir}/{}", stem(file)) } else { dir };
    }
    if kind == Kind::Mbox { return stem(file); }
    let d = file.parent().map(base).unwrap_or_default();
    if d.is_empty() { "Mensajes".into() } else { d }
}

struct Job<'a> { state: ImportProgress, last: Instant, on: &'a mut dyn FnMut(&ImportProgress) }
impl Job<'_> {
    fn tick(&mut self, force: bool) {
        if force || self.last.elapsed() > Duration::from_millis(150) { self.last = Instant::now(); (self.on)(&self.state); }
    }
}

/// Importa ficheros o carpetas. `cancel` se consulta entre lotes.
pub fn import_paths(lib: &mut Library, paths: &[PathBuf], job_id: i64, cancel: &AtomicBool, on_progress: &mut dyn FnMut(&ImportProgress)) -> ImportProgress {
    let mut job = Job { state: ImportProgress { job_id, phase: "leyendo".into(), ..Default::default() }, last: Instant::now() - Duration::from_secs(1), on: on_progress };
    for p in paths {
        if cancel.load(Ordering::Relaxed) { break; }
        let Ok(meta) = std::fs::metadata(p) else {
            job.state.failed += 1;
            job.state.message = Some(format!("No se puede leer {}", base(p)));
            continue;
        };
        let is_dir = meta.is_dir();
        let mut files = vec![];
        if is_dir { find_mail_files(p, &mut files); } else { files.push(p.clone()); }
        if files.is_empty() { job.state.message = Some(format!("La carpeta {} no contiene ficheros de correo compatibles.", base(p))); continue; }
        let source_kind = if is_dir { SourceKind::Folder } else {
            match detect_kind(p) {
                Ok(Some(k)) => match k { Kind::Eml => SourceKind::Eml, Kind::Msg => SourceKind::Msg, Kind::Mbox => SourceKind::Mbox, Kind::Pst => SourceKind::Pst },
                _ => { job.state.failed += 1; job.state.message = Some(format!("Formato no reconocido: {}", base(p))); continue; }
            }
        };
        let Ok(source_id) = lib.add_source(source_kind, &base(p), Some(&p.to_string_lossy())) else { job.state.failed += 1; continue };
        for file in files {
            if cancel.load(Ordering::Relaxed) { break; }
            job.state.file = base(&file);
            job.state.phase = "leyendo".into();
            job.tick(true);
            let Ok(Some(kind)) = detect_kind(&file) else { job.state.failed += 1; continue };
            if matches!(kind, Kind::Eml | Kind::Msg) && std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0) > MAX_SINGLE_FILE {
                job.state.failed += 1;
                job.state.message = Some(format!("{} es demasiado grande", base(&file)));
                continue;
            }
            let opts = ParseOptions { default_folder: folder_for(&file, if is_dir { Some(p) } else { None }, kind) };
            if let Err(msg) = import_file(lib, source_id, &file, kind, &opts, cancel, &mut job) {
                job.state.failed += 1;
                job.state.message = Some(format!("Error en {}: {msg}", base(&file)));
            }
        }
    }
    job.state.phase = if cancel.load(Ordering::Relaxed) { "cancelado" } else { "terminado" }.into();
    job.tick(true);
    job.state
}

fn save(lib: &mut Library, source_id: i64, batch: Vec<NormalizedMessage>, job: &mut Job) {
    if batch.is_empty() { return; }
    job.state.phase = "guardando".into();
    let r = lib.transaction(|l| {
        for m in &batch {
            match l.add_message(source_id, m) {
                Ok(r) if r.status == crate::library::AddStatus::Added => job.state.added += 1,
                Ok(_) => job.state.duplicates += 1,
                Err(_) => job.state.failed += 1,
            }
        }
        Ok(())
    });
    if r.is_err() { job.state.failed += batch.len() as i64; }
    job.state.phase = "leyendo".into();
}

fn import_file(lib: &mut Library, source_id: i64, file: &Path, kind: Kind, opts: &ParseOptions, cancel: &AtomicBool, job: &mut Job) -> Result<(), String> {
    match kind {
        Kind::Mbox => {
            let f = std::fs::File::open(file).map_err(|e| e.to_string())?;
            let mut reader = MboxReader::new(f);
            loop {
                if cancel.load(Ordering::Relaxed) { break; }
                let (mut raws, mut bytes) = (Vec::with_capacity(BATCH), 0usize);
                while raws.len() < BATCH && bytes < BATCH_BYTES {
                    match reader.next() { Some(r) => { bytes += r.len(); raws.push(r); } None => break }
                }
                if raws.is_empty() { break; }
                job.state.processed += raws.len() as i64;
                let parsed: Vec<NormalizedMessage> = raws.par_iter().filter_map(|r| crate::guarded(|| parse_mbox_bytes(r, opts)).flatten()).collect();
                job.state.failed += (raws.len() - parsed.len()) as i64;
                drop(raws);
                save(lib, source_id, parsed, job);
                job.tick(false);
            }
            Ok(())
        }
        _ => {
            // eml, emlx y msg: un mensaje por fichero (pocos objetos grandes).
            let mut batch = vec![];
            let r = crate::guarded(|| crate::parse_file(file, opts, |m| batch.push(m))).unwrap_or_else(|| Err("Fallo interno al leer el fichero".into()));
            let _ = ext_of(file);
            job.state.processed += batch.len() as i64;
            save(lib, source_id, batch, job);
            job.tick(false);
            r
        }
    }
}

/// Atajo para pruebas y utilidades: importa un fichero y devuelve el resumen.
pub fn import_one(lib: &mut Library, path: &Path) -> ImportProgress {
    let cancel = AtomicBool::new(false);
    import_paths(lib, &[path.to_path_buf()], 0, &cancel, &mut |_| {})
}

#[allow(dead_code)]
fn _unused(_: &[u8]) { let _ = parse_rfc822; }
