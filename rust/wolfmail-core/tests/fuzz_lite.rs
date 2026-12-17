//! Fuzz ligero: muta ficheros validos (bits, truncados, trozos repetidos) y exige que ningun lector entre en panico.
//! Determinista (semilla fija). Para una campana larga: `FUZZ_ITERS=200000 cargo test --release fuzz`.
use std::path::Path;
use wolfmail_core::{guarded, mbox, msg, rfc822, rtf, tnef, ParseOptions};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 }
    fn below(&mut self, n: usize) -> usize { if n == 0 { 0 } else { (self.next() % n as u64) as usize } }
}

fn mutate(src: &[u8], r: &mut Rng) -> Vec<u8> {
    let mut v = src.to_vec();
    match r.below(6) {
        0 => { for _ in 0..1 + r.below(8) { if !v.is_empty() { let i = r.below(v.len()); v[i] ^= 1 << r.below(8); } } }
        1 => { let n = r.below(v.len() + 1); v.truncate(n); }
        2 => { if v.len() > 4 { let a = r.below(v.len()); let b = (a + r.below(64)).min(v.len()); let chunk = v[a..b].to_vec(); let at = r.below(v.len()); v.splice(at..at, chunk); } }
        3 => { for _ in 0..1 + r.below(4) { if !v.is_empty() { let i = r.below(v.len()); v[i] = [0x00, 0xff, 0x7f, 0x80][r.below(4)]; } } }
        4 => { if v.len() > 8 { let a = r.below(v.len() - 4); v.drain(a..a + r.below(4).min(v.len() - a)); } }
        _ => { for i in 0..r.below(16) { let at = r.below(src.len().max(1)).min(v.len().saturating_sub(1)); if let Some(b) = v.get_mut(at) { *b = (i as u8).wrapping_mul(37); } } }
    }
    v
}

fn iters() -> usize {
    // En debug (cargo test normal) el lector de PST es ~40 veces mas lento: campana corta. Campana larga: FUZZ_ITERS con --release.
    std::env::var("FUZZ_ITERS").ok().and_then(|s| s.parse().ok()).unwrap_or(if cfg!(debug_assertions) { 40 } else { 1500 })
}

fn fuzz(name: &str, seeds: &[Vec<u8>], f: impl Fn(&[u8]) + std::panic::RefUnwindSafe) {
    let mut r = Rng(0x9e3779b97f4a7c15);
    let mut bad = vec![];
    // Se silencia el mensaje de panico por defecto durante la campana.
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    for i in 0..iters() {
        let seed = &seeds[i % seeds.len()];
        let m = mutate(seed, &mut r);
        if guarded(|| f(&m)).is_none() { bad.push(m); if bad.len() >= 3 { break; } }
    }
    std::panic::set_hook(prev);
    if !bad.is_empty() {
        let dir = std::env::temp_dir();
        for (i, b) in bad.iter().enumerate() { let p = dir.join(format!("wm-fuzz-{name}-{i}.bin")); std::fs::write(&p, b).unwrap(); eprintln!("panico guardado en {}", p.display()); }
        panic!("{name}: {} entradas provocan panico", bad.len());
    }
}

fn o() -> ParseOptions { ParseOptions { default_folder: "x".into() } }
fn fixture(p: &str) -> Vec<u8> { std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../").join(p)).unwrap_or_default() }

const EML: &str = "Message-ID: <a@x>\r\nFrom: =?UTF-8?Q?Jos=C3=A9?= <j@x.com>\r\nTo: a@b.c, \"Z\" <z@b.c>, Grupo: g@h.i;\r\nSubject: =?utf-8?B?SG9sYQ==?=\r\nDate: Tue, 03 Mar 2020 11:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: multipart/alternative; boundary=C\r\n\r\n--C\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=E9\r\n--C\r\nContent-Type: text/html\r\n\r\n<p>x &amp; y</p><script>1</script>\r\n--C--\r\n--B\r\nContent-Type: message/rfc822\r\n\r\nFrom: i@x\r\nSubject: dentro\r\n\r\nhola\r\n--B\r\nContent-Type: application/ms-tnef; name=winmail.dat\r\nContent-Transfer-Encoding: base64\r\n\r\neD+fIgAAAAAA\r\n--B--\r\n";
const MBOX: &str = "From a@b.c Mon Jan  1 10:00:00 2024\nX-Gmail-Labels: =?UTF-8?Q?Sin_le=C3=ADdo?=,Clientes\nSubject: s\n\nhola\n>From x\n\nFrom d@e.f Mon Jan  1 11:00:00 2024\nStatus: O\nSubject: t\n\nx\n";
const RTF: &str = "{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 {\\fonttbl{\\f0 Arial;}}\\htmlrtf {\\htmlrtf0 {\\*\\htmltag64 <p>}Hola \\'e9\\u8364?\\uc2\\u233 xx{\\*\\htmltag72 </p>}}\\par\\~\\-\\_ \\'83\\'84}";

fn tnef_sample() -> Vec<u8> {
    let attr = |level: u8, id: u32, data: &[u8]| { let mut v = vec![level]; v.extend(id.to_le_bytes()); v.extend((data.len() as u32).to_le_bytes()); v.extend(data); v.extend([0, 0]); v };
    let mut t = 0x223e9f78u32.to_le_bytes().to_vec(); t.extend([0, 0]);
    t.extend(attr(2, 0x00069002, &[0; 14])); t.extend(attr(2, 0x00018010, b"a.txt\0")); t.extend(attr(2, 0x0006800f, b"hola"));
    t
}

#[test]
fn fuzz_rfc822() { fuzz("rfc822", &[EML.as_bytes().to_vec()], |b| { rfc822::parse_rfc822(b, &o()); }); }

#[test]
fn fuzz_mbox() {
    fuzz("mbox", &[MBOX.as_bytes().to_vec()], |b| { for raw in mbox::MboxReader::new(b) { mbox::parse_mbox_bytes(&raw, &o()); } });
}

#[test]
fn fuzz_rtf() {
    fuzz("rtf", &[RTF.as_bytes().to_vec()], |b| { rtf::rtf_to_content(b); });
    // RTF comprimido (LZFu): cabecera + datos.
    let mut c = vec![0u8; 16]; c[4..8].copy_from_slice(&40u32.to_le_bytes()); c[8..12].copy_from_slice(b"LZFu"); c.extend([0x01, 0x00, 0x00, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48]);
    fuzz("lzfu", &[c], |b| { rtf::rtf_from_compressed(b); });
}

#[test]
fn fuzz_tnef() { fuzz("tnef", &[tnef_sample()], |b| { tnef::parse_tnef(b); }); }

#[test]
fn fuzz_msg() {
    let seeds: Vec<Vec<u8>> = ["tests/fixtures/test.msg", "tests/fixtures/unicode.msg"].iter().map(|p| fixture(p)).filter(|b| !b.is_empty()).collect();
    if seeds.is_empty() { return; }
    fuzz("msg", &seeds, |b| { let _ = msg::parse_msg_bytes(b, &o()); });
}

#[test]
fn fuzz_pst() {
    let seeds: Vec<Vec<u8>> = ["node_modules/pst-extractor/example/testdata/pstextractortestpdf@outlook.com.ost"].iter().map(|p| fixture(p)).filter(|b| !b.is_empty()).collect();
    if seeds.is_empty() { return; }
    // PST: se limita el numero de iteraciones por el tamano del fichero.
    fuzz("pst", &seeds, |b| {
        if let Ok(p) = wolfmail_core::pst::Pst::from_reader(std::io::Cursor::new(b.to_vec())) { let mut n = 0; let _ = p.walk("x", &o(), &mut |_| { n += 1; n < 50 }); }
    });
}
