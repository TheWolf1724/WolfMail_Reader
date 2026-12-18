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

### S5 - Integracion del nucleo Rust en la app (modulo nativo N-API) [replanificado]
Decision (2026-12-17): el spike de Tauri mostro que la RAM no mejora y que impresion/PDF, actualizador firmado y .exe en Windows real no estan probados; la carcasa Electron actual si lo esta. Por eso el nucleo Rust entra primero **dentro de Electron** como modulo nativo (`.node`, N-API estable: no hay que recompilar por version de Electron), con **respaldo automatico al nucleo TypeScript** si no carga. Tauri queda como decision posterior (S9) con datos.
- [x] Crate `rust/wolfmail-node` (cdylib, napi): clase `NativeLibrary` con la misma API que `Library` (stats, listSources, listFolders, count, list, getMessage, getThread, markRead, removeSource, compact, readAttachment) + `importPaths` asincrono con progreso y cancelacion + `addRaw` para IMAP.
- [x] `src/core/engine.ts`: carga el nativo, valida la version y cae a TS si falla; `WOLFMAIL_ENGINE=ts|rust`.
- [x] Worker y proceso principal usan el motor; IMAP sigue en TS hasta S6 (misma base de datos, compatible).
- [x] Empaquetado: `.node` por plataforma (Linux, Windows con `cargo-xwin`), `asarUnpack`, `electron-builder.yml`; smoke del paquete con el motor Rust activo.
- [x] Pruebas: e2e y XSS con ambos motores; diferencial TS-vs-Rust sobre la API completa.
- Aceptacion: app empaquetada importa 30.000 mensajes con el motor Rust, e2e (24) y smoke en verde en Linux; .node de Windows arranca bajo Wine.

### S6 - IMAP y OAuth (solo lectura) en Rust
- [ ] `async-imap` + rustls, EXAMINE, UID/UIDVALIDITY, STARTTLS; OAuth PKCE 127.0.0.1/::1.
- [ ] Pruebas con servidor simulado. (Prueba con cuentas reales: la hace el usuario.)

### S7 - Empaquetado, actualizador y release
- [ ] AppImage/.deb (Linux) y .exe NSIS/portable (`cargo-xwin`), actualizador firmado, smoke del paquete.
- [ ] Documentos (`RETOMAR`, `CONSTRUCCION`, `README`, `CHANGELOG`).

### S9 - (opcional) Carcasa Tauri
- [ ] Solo si la fase 0 ampliada (impresion/PDF, actualizador firmado, .exe en Windows real) sale favorable y el usuario lo confirma: mismo nucleo, UI React.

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
- 2026-12-17: S5 hecho: `rust/wolfmail-node` (napi 3, 5,6 MB Linux / 4,7 MB Windows compilado con cargo-xwin sin Wine), `src/core/engine.ts` (carga, validacion de API, hash sha256 fijado en el asar, respaldo a TS), worker con importacion nativa por sondeo (hilo propio, cancelable), `appInfo.engine`, `scripts/build-native.mjs`, `extraResources` en electron-builder. Verificado: vitest 63/63 (+2 del motor), e2e 25/25 con Rust y con TS, AppImage empaquetado arranca con motor rust (hash verificado) y con ts. Pendiente: .node de Windows arrancando bajo Wine/Windows real (se prueba al empaquetar el .exe), hacer release 0.9.0 cuando haya token.
- 2026-12-17: S6 (parcial, decision): el IMAP completo en Rust no compensa (la red va por `imapflow`, no se puede probar con cuentas reales aqui); en su lugar la sincronizacion guarda por el motor Rust (`ImapSink`, `NativeLibrary.addRaw/addSource/getMeta/setMeta/begin/commit/rollback`) con prueba de equivalencia TS-nativo (`tests/imap-sink.test.ts`). OAuth y red siguen en TS.
- 2026-12-17: S7 (parcial): `.exe` portable empaquetado con el `.node` de Windows (cargo-xwin) y arrancado bajo Wine: `appInfo.engine = rust`, hash verificado, interfaz cargada; Wine cerrado. Pendiente: Windows real, instalador NSIS, release 0.9.0 (falta token de GitHub con escritura).
- 2026-12-17: S8 (parcial): fuzz ligero 40.000 mutaciones por lector sin panicos (bug de RTF corregido); compatibilidad de bases TS<->Rust probada. **Rendimiento 300.000 mensajes sinteticos (378 MB mbox):** importar 115 s; la curva superlineal venia de cadenas `References` de cientos de IDs del generador sintetico y destapo un riesgo real, ya corregido: tope de 100 identificadores por mensaje en ambos motores, pico 247 MB, BD 1,1 GB; busquedas con ~190.000 coincidencias 2,5-3,2 s (operadores `de:`/`asunto:` recorren todo con `wm_fold`). Pendiente: optimizar esos dos puntos, `cargo audit`/`deny`, accesibilidad con lector de pantalla, 1.0.0.
- 2026-12-17: `cargo audit` (1659 avisos): 1 vulnerabilidad media en el SQLite empaquetado (RUSTSEC-2026-0459, libsqlite3-sys 0.35) -> corregida actualizando rusqlite 0.37 -> 0.41 (libsqlite3-sys 0.39.1); quedo solo el aviso informativo de `chrono` sin mantenimiento (sin solucion disponible; valorar `time`/`jiff`). Repetir `cargo audit` antes de cada release.
- 2026-12-17 (cierre del dia): 0.9.0 preparada en local, **sin publicar**. Hecho: AppImage y .deb (humo OK, motor rust), setup de Windows. Falta: repetir `npx electron-builder --win portable` (7za intermitente) y regenerar `release/latest.yml` (el actual es el viejo), verificar sha512, `cargo audit`, crear token nuevo de GitHub (Contents + Releases), `git push`, `gh release create v0.9.0`, borrar la release mas antigua (maximo 2). Despues: S9 (decision Tauri), IMAP completo en Rust, optimizar busqueda con operadores en 300.000 mensajes, pruebas en Windows real y con cuentas reales.
- 2026-12-17: `tests/imap-sync.test.ts`: servidor IMAP falso (TLS) que registra comandos. Verificado: la sincronizacion solo usa EXAMINE (ningun SELECT/STORE/APPEND/COPY/EXPUNGE/DELETE...), el marcador por UID evita descargar dos veces y los dos motores guardan lo mismo (leido/no leido por \\Seen). Sigue sin probarse con cuentas reales ni OAuth.
- 2026-12-17: funcion nueva **etiquetas locales** (ambos motores, IPC, UI con chips + barra lateral + `etiqueta:`): vitest 71, Rust 8 de biblioteca, e2e 28/28 con Rust y con TS, XSS OK. Los paquetes 0.9.0 ya construidos NO la incluyen: hay que reconstruirlos antes de publicar.
- 2026-12-17: funcion **abrir sin guardar** (ajuste `openedFiles`, origenes temporales marcados en `meta`, purga al arrancar y al salir, nunca toca un origen previo): vitest 72, Rust 9, e2e 28/28 y `scripts/e2e-temp.mjs` (3 arranques reales) OK. Reconstruir paquetes antes de publicar.
- 2026-12-17: funcion **exportar resultados** a carpeta de .eml (IPC `exportResults`, `buildEml` compartido con "Guardar como .eml", `WOLFMAIL_EXPORT_DIR` solo fuera del paquete para probar): e2e 30/30 con Rust y TS.
- 2026-12-17 (noche): paquetes 0.9.0 RECONSTRUIDOS con todas las funciones (etiquetas, abrir sin guardar, exportar): AppImage y .deb (humo OK motor rust), setup y portable de Windows (portable bajo Wine: engine rust), `latest.yml` regenerado a mano con el sha512 del setup, `latest-linux.yml` de electron-builder. Falta solo: token de GitHub, push, `gh release create v0.9.0` (subiendo .deb, .AppImage, 2 .exe, .blockmap, latest.yml, latest-linux.yml) y borrar la release mas antigua.
- 2026-12-17: `compose.rs` (compositor RFC 822 con prueba de ida y vuelta e inyeccion de cabeceras) y mensajes incrustados de PST convertidos a `.eml` adjunto. **Sin verificar con un PST real**: los 3 ficheros de prueba no traen mensajes incrustados; pedir un PST con adjuntos .msg/.eml para comprobarlo. No se recorren los adjuntos del mensaje incrustado.
- 2026-12-17: `scripts/release.mjs` (verificacion + publicacion + retencion de 2 releases). Simulacion actual: todo OK salvo 3 puntos esperados (titulo del CHANGELOG, arbol sin commitear y el 403 del token).
- 2026-12-18: **0.9.0 PUBLICADA** (`scripts/release.mjs`: push, release con 7 ficheros, retencion de 2 versiones; v0.8.2 borrada). Paquetes reconstruidos con todo el codigo (Linux humo OK; `win-unpacked` bajo Wine: engine rust). README reescrito con capturas (`docs/img/`, solo datos de prueba), notas de la release mejoradas. App del equipo limpiada (`~/.config/WolfMail`, temporales). **Desarrollo parado hasta completar `docs/PRUEBAS.md`.** Pendiente al retomar: ver `docs/RETOMAR.md` seccion 6.
- 2026-12-18 (auditoria de privacidad): repo sin secretos. Rutas de compilacion en los .node corregidas (remap) y paquetes reconstruidos; reescritura de historial preparada (`scripts/reescribir-historial.sh`). NADA de esto publicado: el token de gh ya no tiene permiso de escritura (403). Ver RETOMAR.md.
- 2026-12-18: privacidad RESUELTA y publicada: .node sin rutas (assets de v0.9.0 resubidos, latest.yml verificado), historial reescrito sin el correo profesional (main y etiquetas v0.8.3/v0.9.0 con force-push). Token propio del repo en ~/.config/wolfmail-secretos/github-token (scripts lo usan; el llavero de gh lo pisan otras sesiones).
