#[tauri::command]
fn ping() -> String { "pong".into() }
#[tauri::command]
fn report(s: String) { if let Ok(p) = std::env::var("SPIKE_OUT") { let _ = std::fs::write(p, s); } }
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![ping, report])
        .run(tauri::generate_context!())
        .expect("error");
}
