//! Modulo nativo (N-API) de WolfMail: expone el nucleo Rust a Electron con la misma API que `src/core/library.ts`.
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use wolfmail_core::importer::import_paths;
use wolfmail_core::library::Library;
use wolfmail_core::model::{ImportProgress, ListFilter, NormalizedMessage};

fn err<E: std::fmt::Display>(e: E) -> Error { Error::from_reason(e.to_string()) }
/// Un panico no debe cruzar la frontera con Node (abortaria Electron): se convierte en error JS.
fn g<T>(f: impl FnOnce() -> Result<T>) -> Result<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|_| Err(err("fallo interno del motor nativo")))
}
fn val<T: serde::Serialize>(t: &T) -> Result<Value> { serde_json::to_value(t).map_err(err) }

/// Version del contrato JS <-> nativo. Si cambia la API, se sube y `engine.ts` rechaza un modulo viejo.
#[napi]
pub fn api_version() -> u32 { 1 }

#[napi]
pub fn core_version() -> String { env!("CARGO_PKG_VERSION").to_string() }

#[napi]
pub struct NativeLibrary { lib: Option<Library> }

#[napi]
impl NativeLibrary {
    #[napi(constructor)]
    pub fn new(dir: String) -> Result<Self> { Ok(Self { lib: Some(Library::open(Path::new(&dir)).map_err(err)?) }) }

    fn l(&self) -> Result<&Library> { self.lib.as_ref().ok_or_else(|| err("biblioteca cerrada")) }

    #[napi]
    pub fn close(&mut self) { self.lib = None; }

    #[napi]
    pub fn stats(&self) -> Result<Value> { g(|| { let (s, m) = self.l()?.stats().map_err(err)?; Ok(json!({"sources": s, "messages": m})) }) }

    #[napi]
    pub fn list_sources(&self) -> Result<Value> { g(|| { val(&self.l()?.list_sources().map_err(err)?) }) }

    #[napi]
    pub fn list_folders(&self, source_id: i64) -> Result<Value> { g(|| { val(&self.l()?.list_folders(source_id).map_err(err)?) }) }

    #[napi]
    pub fn count(&self, filter: Value) -> Result<i64> {
        g(|| { let f: ListFilter = serde_json::from_value(filter).map_err(err)?; self.l()?.count(&f).map_err(err) })
    }

    #[napi]
    pub fn list(&self, filter: Value, offset: i64, limit: i64) -> Result<Value> {
        g(|| { let f: ListFilter = serde_json::from_value(filter).map_err(err)?; val(&self.l()?.list(&f, offset, limit).map_err(err)?) })
    }

    #[napi]
    pub fn get_message(&self, id: i64) -> Result<Value> { g(|| { val(&self.l()?.get_message(id).map_err(err)?) }) }

    #[napi]
    pub fn get_thread(&self, thread_id: String) -> Result<Value> { g(|| { val(&self.l()?.get_thread(&thread_id).map_err(err)?) }) }

    #[napi]
    pub fn add_user_label(&self, id: i64, label: String) -> Result<bool> { g(|| self.l()?.add_user_label(id, &label).map_err(err)) }

    #[napi]
    pub fn remove_user_label(&self, id: i64, label: String) -> Result<()> { g(|| self.l()?.remove_user_label(id, &label).map_err(err)) }

    #[napi]
    pub fn list_user_labels(&self) -> Result<Value> { g(|| val(&self.l()?.list_user_labels().map_err(err)?)) }

    #[napi]
    pub fn mark_read(&self, id: i64, read: bool) -> Result<()> { g(|| { self.l()?.mark_read(id, read).map_err(err) }) }

    #[napi]
    pub fn remove_source(&mut self, id: i64) -> Result<()> {
        let lib = self.lib.as_mut().ok_or_else(|| err("biblioteca cerrada"))?;
        g(|| lib.remove_source(id).map_err(err))
    }

    #[napi]
    pub fn mark_temporary(&self, source_id: i64) -> Result<()> { g(|| self.l()?.mark_temporary(source_id).map_err(err)) }

    #[napi]
    pub fn purge_temporary(&mut self) -> Result<u32> {
        let lib = self.lib.as_mut().ok_or_else(|| err("biblioteca cerrada"))?;
        g(|| Ok(lib.purge_temporary().map_err(err)? as u32))
    }

    #[napi]
    pub fn compact(&self) -> Result<u32> { g(|| { Ok(self.l()?.compact().map_err(err)? as u32) }) }

    /// `{ info, data }` o `null`.
    #[napi]
    pub fn read_attachment(&self, id: i64) -> Result<Option<AttachmentData>> {
        g(|| Ok(self.l()?.read_attachment(id).map_err(err)?.map(|(info, data)| AttachmentData { info: serde_json::to_value(info).unwrap_or(Value::Null), data: data.into() })))
    }

    #[napi]
    pub fn add_source(&mut self, kind: String, name: String, path: Option<String>) -> Result<i64> {
        let lib = self.lib.as_mut().ok_or_else(|| err("biblioteca cerrada"))?;
        g(|| lib.add_source(wolfmail_core::model::SourceKind::parse(&kind), &name, path.as_deref()).map_err(err))
    }

    #[napi]
    pub fn get_meta(&self, key: String) -> Result<Option<String>> { g(|| self.l()?.get_meta(&key).map_err(err)) }

    #[napi]
    pub fn set_meta(&self, key: String, value: String) -> Result<()> { g(|| self.l()?.set_meta(&key, &value).map_err(err)) }

    #[napi]
    pub fn begin(&self) -> Result<()> { g(|| self.l()?.begin().map_err(err)) }

    #[napi]
    pub fn commit(&self) -> Result<()> { g(|| self.l()?.commit().map_err(err)) }

    #[napi]
    pub fn rollback(&mut self) -> Result<()> {
        let lib = self.lib.as_mut().ok_or_else(|| err("biblioteca cerrada"))?;
        g(|| { lib.rollback(); Ok(()) })
    }

    /// Anade un mensaje RFC 822 en bruto (lo usa la sincronizacion IMAP, que sigue en TypeScript).
    #[napi]
    pub fn add_raw(&mut self, source_id: i64, raw: Buffer, folder: String, unread: bool) -> Result<Value> {
        let lib = self.lib.as_mut().ok_or_else(|| err("biblioteca cerrada"))?;
        let r = g(|| {
            let opts = wolfmail_core::ParseOptions { default_folder: folder.clone() };
            let mut m: NormalizedMessage = wolfmail_core::rfc822::parse_rfc822(&raw, &opts).ok_or_else(|| err("mensaje ilegible"))?;
            m.unread = unread;
            m.folder = folder.clone();
            lib.add_message(source_id, &m).map_err(err)
        })?;
        Ok(json!({"status": if r.status == wolfmail_core::library::AddStatus::Added { "added" } else { "duplicate" }, "id": r.id}))
    }
}

#[napi(object)]
pub struct AttachmentData { pub info: Value, pub data: Buffer }

// ---------- Importacion en un hilo propio, con progreso por sondeo y cancelacion ----------

struct Job { progress: Arc<Mutex<ImportProgress>>, cancel: Arc<AtomicBool>, done: Arc<AtomicBool> }
static JOB: Mutex<Option<Job>> = Mutex::new(None);

/// Empieza una importacion. Devuelve `false` si ya hay una en curso.
#[napi]
pub fn import_start(dir: String, paths: Vec<String>, job_id: i64) -> Result<bool> {
    let mut slot = JOB.lock().map_err(err)?;
    if slot.as_ref().is_some_and(|j| !j.done.load(Ordering::SeqCst)) { return Ok(false); }
    let progress = Arc::new(Mutex::new(ImportProgress { job_id, phase: "leyendo".into(), ..Default::default() }));
    let (cancel, done) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    *slot = Some(Job { progress: progress.clone(), cancel: cancel.clone(), done: done.clone() });
    std::thread::spawn(move || {
        let fin = |p: ImportProgress| { if let Ok(mut g) = progress.lock() { *g = p; } };
        match Library::open(Path::new(&dir)) {
            Ok(mut lib) => {
                let pb: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
                let prog = progress.clone();
                let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    import_paths(&mut lib, &pb, job_id, &cancel, &mut |p| { if let Ok(mut g) = prog.lock() { *g = p.clone(); } })
                }));
                match r {
                    Ok(p) => fin(p),
                    Err(_) => fin(ImportProgress { job_id, phase: "error".into(), failed: 1, message: Some("Error interno al importar".into()), ..Default::default() }),
                }
            }
            Err(e) => fin(ImportProgress { job_id, phase: "error".into(), failed: 1, message: Some(e), ..Default::default() }),
        }
        done.store(true, Ordering::SeqCst);
    });
    Ok(true)
}

/// `{ progress, done }` de la importacion actual (o `null` si no hay).
#[napi]
pub fn import_poll() -> Result<Option<Value>> {
    let slot = JOB.lock().map_err(err)?;
    let Some(j) = slot.as_ref() else { return Ok(None) };
    let p = j.progress.lock().map_err(err)?.clone();
    Ok(Some(json!({"progress": serde_json::to_value(p).map_err(err)?, "done": j.done.load(Ordering::SeqCst)})))
}

#[napi]
pub fn import_cancel() { if let Ok(s) = JOB.lock() { if let Some(j) = s.as_ref() { j.cancel.store(true, Ordering::SeqCst); } } }
