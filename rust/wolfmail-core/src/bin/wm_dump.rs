//! Vuelca los mensajes de un fichero como JSON (una linea por mensaje). Sirve para las pruebas diferenciales contra TypeScript.
use std::path::Path;
use wolfmail_core::{parse_file, ParseOptions};

fn main() {
    let Some(p) = std::env::args().nth(1) else { eprintln!("uso: wm_dump <fichero>"); std::process::exit(2) };
    let opts = ParseOptions { default_folder: "x".into() };
    let r = parse_file(Path::new(&p), &opts, |m| {
        let mut v = serde_json::to_value(&m).unwrap();
        v["attachments"] = serde_json::Value::Array(m.attachments.iter().map(|a| serde_json::json!({
            "name": a.name, "mime": a.mime, "size": a.size, "cid": a.cid, "inline": a.inline
        })).collect());
        println!("{v}");
    });
    if let Err(e) = r { eprintln!("{e}"); std::process::exit(1); }
}
