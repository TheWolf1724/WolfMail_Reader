//! Importa ficheros/carpetas a una biblioteca: `wm_import <carpeta-biblioteca> <ruta>...` (imprime el resumen en JSON).
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use wolfmail_core::{importer::import_paths, library::Library};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 { eprintln!("uso: wm_import <biblioteca> <ruta>..."); std::process::exit(2); }
    let mut lib = Library::open(std::path::Path::new(&args[0])).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
    let t = Instant::now();
    let cancel = AtomicBool::new(false);
    let paths: Vec<_> = args[1..].iter().map(Into::into).collect();
    let r = import_paths(&mut lib, &paths, 1, &cancel, &mut |_| {});
    let mut v = serde_json::to_value(&r).unwrap();
    v["ms"] = (t.elapsed().as_millis() as u64).into();
    println!("{v}");
}
