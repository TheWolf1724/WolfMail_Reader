use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use wolfmail_core::importer::{import_one, import_paths};
use wolfmail_core::library::Library;
use wolfmail_core::model::ListFilter;

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("wm-rs-{name}-{}-{}", std::process::id(), chrono::Utc::now().timestamp_nanos_opt().unwrap()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn eml(id: &str, subj: &str, extra: &str, body: &str) -> String {
    format!("Message-ID: <{id}>\r\nFrom: Ana Perez <ana@example.com>\r\nTo: Luis <luis@example.com>\r\nSubject: {subj}\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n{extra}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n")
}

fn lib_with(files: &[(&str, String)]) -> (Library, PathBuf) {
    let d = tmp("lib");
    let mut lib = Library::open(&d.join("lib")).unwrap();
    let inbox = d.join("entrada");
    std::fs::create_dir_all(&inbox).unwrap();
    for (n, c) in files { std::fs::write(inbox.join(n), c).unwrap(); }
    // Una carpeta = un unico origen (la deduplicacion y los hilos son por origen).
    let r = import_one(&mut lib, &inbox);
    assert_eq!(r.failed, 0, "{r:?}");
    (lib, d)
}

fn q(lib: &Library, query: &str) -> Vec<String> {
    let f = ListFilter { query: Some(query.into()), ..Default::default() };
    lib.list(&f, 0, 100).unwrap().into_iter().map(|r| r.subject).collect()
}

#[test]
fn importa_deduplica_y_busca() {
    let a = eml("a1@x", "Presupuesto año", "", "Hola mundo factura");
    let (lib, _d) = lib_with(&[("a.eml", a.clone()), ("b.eml", a), ("c.eml", eml("c1@x", "Otro", "", "nada"))]);
    assert_eq!(lib.count(&ListFilter::default()).unwrap(), 2); // el duplicado no cuenta
    assert_eq!(q(&lib, "factura"), vec!["Presupuesto año"]);
    assert_eq!(q(&lib, "de:ANA asunto:ANO"), vec!["Presupuesto año"]); // sin acentos y sin mayusculas
    assert_eq!(q(&lib, "???").len(), 0); // consulta sin terminos validos = nada
    assert_eq!(q(&lib, "-factura"), vec!["Otro"]);
}

#[test]
fn agrupa_hilos_y_fusiona() {
    let (lib, _d) = lib_with(&[
        ("1.eml", eml("t1@x", "Plan", "", "uno")),
        ("2.eml", eml("t2@x", "RE: Plan", "In-Reply-To: <t1@x>\r\nReferences: <t1@x>\r\n", "dos")),
        ("3.eml", eml("t3@x", "Aparte", "", "tres")),
    ]);
    let f = ListFilter { grouped: true, ..Default::default() };
    assert_eq!(lib.count(&f).unwrap(), 2);
    let rows = lib.list(&f, 0, 10).unwrap();
    assert_eq!(rows.iter().find(|r| r.subject.contains("Plan")).unwrap().thread_count, 2);
    let th = lib.get_thread(&rows.iter().find(|r| r.subject.contains("Plan")).unwrap().thread_id).unwrap();
    assert_eq!(th.len(), 2);
}

#[test]
fn asuntos_genericos_de_gente_distinta_no_se_unen() {
    let a = "Message-ID: <g1@x>\r\nFrom: a@a.com\r\nTo: b@b.com\r\nSubject: Factura\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n\r\nx\r\n".to_string();
    let b = "Message-ID: <g2@x>\r\nFrom: c@c.com\r\nTo: d@d.com\r\nSubject: RE: Factura\r\nDate: Mon, 02 Mar 2020 11:00:00 +0000\r\n\r\ny\r\n".to_string();
    let (lib, _d) = lib_with(&[("a.eml", a), ("b.eml", b)]);
    assert_eq!(lib.count(&ListFilter { grouped: true, ..Default::default() }).unwrap(), 2);
}

#[test]
fn adjuntos_carpetas_y_borrado_de_origen() {
    let raw = "Message-ID: <p1@x>\r\nFrom: a@a.com\r\nTo: b@b.com\r\nSubject: Con adjunto\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\ncuerpo\r\n--B\r\nContent-Type: application/pdf; name=\"doc.pdf\"\r\nContent-Disposition: attachment; filename=\"doc.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--B--\r\n".to_string();
    let (mut lib, d) = lib_with(&[("p.eml", raw)]);
    let row = lib.list(&ListFilter::default(), 0, 10).unwrap().remove(0);
    assert!(row.has_attachments);
    let m = lib.get_message(row.id).unwrap().unwrap();
    assert_eq!(m.attachments[0].name, "doc.pdf");
    let (_, data) = lib.read_attachment(m.attachments[0].id).unwrap().unwrap();
    assert_eq!(data, b"%PDF-1.4\n");
    assert_eq!(q(&lib, "adjunto:DOC").len(), 1);
    assert_eq!(q(&lib, "tiene:adjunto").len(), 1);
    let src = lib.list_sources().unwrap()[0].id;
    lib.remove_source(src).unwrap();
    assert_eq!(lib.stats().unwrap(), (0, 0));
    assert_eq!(lib.compact().unwrap(), 1);
    assert!(lib.get_message(row.id).unwrap().is_none());
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn mbox_gmail_carpetas_con_ancestros_y_no_leidos() {
    let mbox = "From a@b.c Mon Jan  1 10:00:00 2024\nMessage-ID: <1@x>\nFrom: a@b.c\nSubject: uno\nX-Gmail-Labels: Recibidos,Unread\n\nhola\n\nFrom d@e.f Mon Jan  1 11:00:00 2024\nMessage-ID: <2@x>\nFrom: d@e.f\nSubject: dos\nX-Gmail-Labels: Clientes\n\nx\n".to_string();
    let (lib, d) = lib_with(&[("Takeout.mbox", mbox)]);
    // (la carpeta entrada/ aporta el nivel raiz)
    let src = lib.list_sources().unwrap()[0].id;
    let paths: Vec<String> = lib.list_folders(src).unwrap().into_iter().map(|f| f.path).collect();
    assert_eq!(paths, vec!["entrada", "entrada/Takeout", "entrada/Takeout/Clientes", "entrada/Takeout/Recibidos"]);
    assert_eq!(lib.count(&ListFilter { unread_only: true, ..Default::default() }).unwrap(), 1);
    assert_eq!(q(&lib, "carpeta:clientes"), vec!["dos"]);
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn cancelar_detiene_la_importacion() {
    let d = tmp("cancel");
    let mut lib = Library::open(&d.join("lib")).unwrap();
    std::fs::write(d.join("a.eml"), eml("c@x", "x", "", "y")).unwrap();
    let cancel = AtomicBool::new(true);
    let r = import_paths(&mut lib, &[d.join("a.eml")], 1, &cancel, &mut |_| {});
    assert_eq!(r.phase, "cancelado");
    assert_eq!(lib.stats().unwrap().1, 0);
}

#[test]
fn miles_de_references_no_bloquean_y_se_unen_por_las_ultimas() {
    let refs: String = (0..5000).map(|i| format!("<r{i}@x>")).collect::<Vec<_>>().join(" ");
    let (lib, _d) = lib_with(&[
        ("1.eml", eml("r4999@x", "Origen", "", "uno")),
        ("2.eml", eml("fin@x", "RE: Origen", &format!("References: {refs}\r\nIn-Reply-To: <r4999@x>\r\n"), "dos")),
    ]);
    let t = std::time::Instant::now();
    assert_eq!(lib.count(&ListFilter { grouped: true, ..Default::default() }).unwrap(), 1);
    assert!(t.elapsed().as_secs() < 5);
}

#[test]
fn etiquetas_del_usuario_se_buscan_y_se_limpian() {
    let (mut lib, _d) = lib_with(&[("a.eml", eml("l1@x", "Uno", "", "x")), ("b.eml", eml("l2@x", "Dos", "", "y"))]);
    let rows = lib.list(&ListFilter::default(), 0, 10).unwrap();
    let id = rows.iter().find(|r| r.subject == "Uno").unwrap().id;
    assert!(lib.add_user_label(id, "  Urgente \u{202e}  cliente ").unwrap());
    assert!(!lib.add_user_label(id, "Urgente cliente").unwrap()); // repetida
    assert!(!lib.add_user_label(id, "   ").unwrap()); // vacia
    assert!(!lib.add_user_label(99999, "x").unwrap()); // mensaje inexistente
    assert_eq!(lib.get_message(id).unwrap().unwrap().user_labels, vec!["Urgente cliente"]);
    assert_eq!(q(&lib, "etiqueta:URGENTE"), vec!["Uno"]);
    assert_eq!(q(&lib, "-etiqueta:urgente"), vec!["Dos"]);
    assert_eq!(lib.list_user_labels().unwrap()[0].count, 1);
    for i in 0..30 { lib.add_user_label(id, &format!("t{i}")).unwrap(); }
    assert_eq!(lib.get_message(id).unwrap().unwrap().user_labels.len(), 20); // tope
    lib.remove_user_label(id, "urgente cliente").unwrap(); // distinto caso: no borra
    assert!(lib.get_message(id).unwrap().unwrap().user_labels.contains(&"Urgente cliente".to_string()));
    lib.remove_user_label(id, "Urgente cliente").unwrap();
    assert_eq!(q(&lib, "etiqueta:urgente").len(), 0);
    let src = lib.list_sources().unwrap()[0].id;
    lib.remove_source(src).unwrap();
    assert_eq!(lib.list_user_labels().unwrap().len(), 0); // borrado en cascada
}

#[test]
fn origenes_temporales_se_purgan_y_los_guardados_no() {
    let d = tmp("temp");
    let mut lib = Library::open(&d.join("lib")).unwrap();
    let keep = d.join("keep.eml");
    let tmpf = d.join("tmp.eml");
    std::fs::write(&keep, eml("k@x", "Guardado", "", "a")).unwrap();
    std::fs::write(&tmpf, eml("t@x", "Temporal", "", "b")).unwrap();
    import_one(&mut lib, &keep);
    import_one(&mut lib, &tmpf);
    let src = lib.list_sources().unwrap();
    assert!(src.iter().all(|s| !s.temporary));
    let t_id = src.iter().find(|s| s.path.as_deref().is_some_and(|p| p.ends_with("tmp.eml"))).unwrap().id;
    lib.mark_temporary(t_id).unwrap();
    assert!(lib.list_sources().unwrap().iter().find(|s| s.id == t_id).unwrap().temporary);
    assert_eq!(lib.purge_temporary().unwrap(), 1);
    let left = lib.list_sources().unwrap();
    assert_eq!(left.len(), 1);
    assert!(left[0].path.as_deref().unwrap().ends_with("keep.eml"));
    assert_eq!(lib.purge_temporary().unwrap(), 0);
    assert_eq!(lib.stats().unwrap().1, 1);
}
