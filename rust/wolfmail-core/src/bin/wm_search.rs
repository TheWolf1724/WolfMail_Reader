//! Busca en una biblioteca: `wm_search <biblioteca> <consulta>` (mide el tiempo de conteo y listado).
use std::time::Instant;
use wolfmail_core::{library::Library, model::ListFilter};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    if a.len() < 2 { eprintln!("uso: wm_search <biblioteca> <consulta>"); std::process::exit(2); }
    let lib = Library::open(std::path::Path::new(&a[0])).unwrap();
    let f = ListFilter { query: Some(a[1].clone()), grouped: true, ..Default::default() };
    let t = Instant::now();
    let n = lib.count(&f).unwrap();
    let rows = lib.list(&f, 0, 50).unwrap();
    println!("{{\"count\":{n},\"rows\":{},\"ms\":{:.1}}}", rows.len(), t.elapsed().as_secs_f64() * 1000.0);
}
