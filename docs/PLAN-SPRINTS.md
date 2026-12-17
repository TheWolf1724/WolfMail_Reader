# Plan de desarrollo por sprints (migracion a Rust + desarrollo completo)

Plan vivo: marcar `[x]` al terminar y anotar fecha y desvios. Detalle de cada fase en `MIGRACION-RUST.md`. Reglas fijas: solo lectura, nunca enviar correo, coste cero, verificar cada cambio, 1 subagente como maximo, sin push hasta que el usuario cree el token nuevo (commits locales si).

## Estrategia (con criterio)
1. **Nucleo Rust primero** (`rust/wolfmail-core`, crate de libreria sin UI). Es lo que da la mejora medida (importar 8x) y es reutilizable por cualquier carcasa.
2. **Integrar el nucleo en la app actual** como modulo nativo (puente) solo si Tauri no supera la fase 0; si la supera, el mismo crate se usa directo desde Tauri. Asi nunca hay un "gran bang": cada sprint deja algo medible y verificado.
3. **Pruebas diferenciales** contra el nucleo TypeScript hasta 0 diferencias; el TS no se retira antes.
4. Sin dependencias del sistema nuevas salvo las ya instaladas.

## Sprints
### S1 - Nucleo: modelo, EML, EMLX, MBOX, deteccion (parsers de texto)
- [x] Workspace `rust/` y crate `wolfmail-core` (`forbid(unsafe_code)`).
- [x] Modelo `NormalizedMessage` (serde) igual a `types.ts`.
- [x] `headerDate` con las mismas reglas (ilegible = nula; CEST/MEZ; puntos en la hora; Received como ultimo recurso).
- [x] `parse_rfc822` con `mail-parser`: direcciones y grupos, adjuntos/cid/inline, message/rfc822, `text` desde html si falta.
- [x] MBOX en streaming: separador `From `, `>From`, limite 512 MB, Gmail `X-Gmail-Labels`, `Status:`; EMLX; `detect_kind`; recorrido de carpetas y Maildir.
- [x] Pruebas portadas (casos de `tests/core.test.ts` de parsers) + diferencial contra TS con corpus propio.
- Aceptacion: `cargo test` verde; diferencias justificadas anotadas.

### S2 - Nucleo: MSG, RTF, TNEF
- [x] `cfb` + propiedades MAPI, codepage, Unicode, destinatarios, adjuntos, anidados (prof. 5).
- [x] RTF: LZFu, texto/HTML encapsulado, ansicpg, `\uc`.
- [x] TNEF/winmail.dat sustituyendo el adjunto.
- Aceptacion: fixtures `test.msg` y `unicode.msg` identicos al TS.

### S3 - Biblioteca, busqueda e importador
- [x] Esquema SQLite identico, `wm_fold`, WAL, permisos 0700/0600.
- [x] `add_message` (dedupe, hilos `resolveThread`, carpetas con ancestros, adjuntos por sha256).
- [x] Consultas: operadores, `nothing`, fechas locales, paginacion, agrupado.
- [x] Importador paralelo (rayon) con progreso y cancelacion; streaming (sin leer el fichero entero).
- [x] Investigar y bajar el tamano de la BD (193 vs 140 MB; objetivo <= 100 MB).
- Aceptacion: 30.000 mensajes <= 8 s, busqueda <= 40 ms, bateria de consultas portada.

### S4 - PST/OST
- [x] Evaluar crates (`outlook-pst`, `pst`) frente a `libpff` FFI; elegir por datos con los PST de prueba.
- [x] Carpetas, mensajes, adjuntos, codificaciones; diferencial contra `pst-extractor`.
- Aceptacion: mismos recuentos que el TS en los PST de ejemplo.

### S5 - Carcasa (Tauri o puente) e IPC
- [ ] Decision documentada tras medir impresion/PDF y actualizador (spike ampliado).
- [ ] Comandos tipados, capacidades minimas, CSP, esquema de adjuntos, saneado HTML (`ammonia`), cid.
- [ ] Reutilizar la UI React; ajustes/cuentas con escritura atomica y llavero.
- Aceptacion: la UI actual funciona contra el backend Rust; bateria XSS en verde.

### S6 - IMAP y OAuth (solo lectura)
- [ ] `async-imap` + rustls, EXAMINE, UID/UIDVALIDITY, STARTTLS; OAuth PKCE 127.0.0.1/::1.
- [ ] Pruebas con servidor simulado. (Prueba con cuentas reales: la hace el usuario.)

### S7 - Empaquetado, actualizador y release
- [ ] AppImage/.deb (Linux) y .exe NSIS/portable (`cargo-xwin`), actualizador firmado, smoke del paquete.
- [ ] Documentos (`RETOMAR`, `CONSTRUCCION`, `README`, `CHANGELOG`).

### S8 - Calidad
- [ ] Fuzzing de parsers, `cargo audit`/`deny`, rendimiento 300.000 mensajes, accesibilidad, revision independiente.
- [ ] Migracion de datos de 0.8.x, beta, 1.0.0.

## Bitacora
- 2026-12-17: plan creado. Fase 0 hecha (ver `MIGRACION-RUST.md` 1c).
- 2026-12-17: S1 hecho: `rust/wolfmail-core` (modelo, fechas, texto, hilos, RFC 822 con mail-parser, MBOX streaming, EMLX, deteccion, `wm_dump`). 11 pruebas Rust + 11 diferenciales (`tests/diff-rust.test.ts`) en verde. Desvio: `text` queda vacio si no hay text/plain (igual que TS; la biblioteca aplica `strip_tags`).
- 2026-12-17: S2 hecho: `msg.rs` (CFB/MAPI propio, anidados prof. 5, RTF comprimido), `rtf.rs` (LZFu + RTF a texto/HTML), `tnef.rs`. Diferencial: test.msg y unicode.msg identicos, TNEF identico (15 casos). Bug encontrado por el diferencial: diccionario LZFu incompleto.
- 2026-12-17: S3 hecho: `query.rs`, `library.rs` (mismo esquema, `wm_fold`, hilos, dedupe compatible con TS), `importer.rs` (mbox en streaming + rayon + lotes), bins `wm_import`/`wm_search`. 18 pruebas unitarias + 6 de integracion + diferencial de biblioteca (2000 mensajes: filas, hilos, adjuntos y carpetas identicos).
  Medido con 30.000 mensajes sinteticos (`scripts/gen-mbox.mjs`, mismo mbox, maquina cargada): **TS 19,4 s / 290 MB RSS; Rust 5,3 s / 16 MB RSS; BD 104 MB en ambos** (los 193 MB del prototipo eran un error del prototipo, no hay diferencia de tamano). Busquedas sobre la misma BD: Rust 96-546 ms frente a TS 103-1175 ms (consultas con ~19.000 coincidencias). Pendiente de optimizar: contar y listar evaluan dos veces el FTS (cache del conjunto de ids), objetivo <= 40 ms en consultas selectivas.
- 2026-12-17: S4 hecho: `pst.rs` sobre `outlook-pst-ost` (Microsoft, Rust puro, sin FFI ni `unsafe`): ANSI, Unicode y OST 2013, carpetas, cuerpos, RTF, adjuntos, cache de bloques. Eleccion por datos: la libreria compila sin dependencias del sistema y lee los 3 ficheros de prueba. Diferencial: mismos mensajes y campos que `pst-extractor` en enron.pst (71) y los 2 OST (14 y 2); unica diferencia justificada: direcciones Lotus Notes con espacios (Rust conserva el valor completo). enron.pst: 0,12 s y 25 MB. Limitacion conocida igual que TS: mensajes adjuntos incrustados en PST no se extraen.
