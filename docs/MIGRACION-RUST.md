# Migracion de WolfMail a Rust: medidas de partida y lista de tareas

Documento de planificacion (no hay codigo Rust todavia). Fecha: 2026-12-17. Estado de partida: WolfMail v0.8.3 (Electron 45 + React + TypeScript).

## 1. Medidas de partida (WolfMail 0.8.3, Linux x64, 8 nucleos, Xvfb)

Metodo: `scripts` temporales; arranque del binario empaquetado con `--remote-debugging-port`; memoria = suma de **PSS** de todo el arbol de procesos (`/proc/<pid>/smaps_rollup`, reparte las paginas compartidas); corpus sintetico de 30.000 mensajes de texto (mbox de 46 MB). Dos ejecuciones consecutivas.

| Medida | Resultado |
|---|---|
| Instalador Windows (setup) | 117,3 MB |
| Windows portable | 106,2 MB |
| Linux AppImage / .deb | 122,1 MB / 97,6 MB |
| Instalado en disco (Linux / Windows descomprimido) | 283 MB / 367 MB |
| Codigo de la app (`app.asar`) | 9,2 MB (el resto es Chromium + Node: el binario `wolfmail` pesa 224 MB) |
| Arranque hasta ventana cargada | 0,56 - 0,90 s |
| Memoria en reposo (PSS / RSS, 6 procesos) | ~295 MB / ~660 MB |
| Memoria con 30.000 mensajes cargados (7 procesos) | ~440-465 MB PSS / ~920 MB RSS |
| Importar 30.000 mensajes (46 MB) | 23 - 25 s |
| Busqueda de texto sobre 30.000 mensajes | ~40 ms |
| Listar 100 resultados | ~40 ms |
| Biblioteca en disco (30.000 mensajes) | ~142 MB (3x el mbox original: texto + indice FTS5) |

Lectura: el tamano y la memoria base los pone **Chromium + Node**, no nuestro codigo. Busqueda y listado ya son rapidos. El punto mejorable de verdad es la **importacion** (23-25 s) y la **biblioteca en disco**.
No medido: Windows real (solo tamanos de fichero), consumo con PST grandes, impresion.

## 1b. Prototipo medido (2026-12-17): importacion en Rust

`rust/bench-import` (no es codigo de produccion): lee el mismo mbox de 30.000 mensajes, lo divide, lo parsea en paralelo (`mail-parser` + `rayon`) y lo inserta en **el mismo esquema SQLite + FTS5** que WolfMail (`rusqlite` con SQLite incluido, WAL, lotes de 500, sentencias preparadas). Incluye deduplicacion, `msg_refs`, busqueda de hilo por `In-Reply-To` y adjuntos. Simplificado: no aplica todas las reglas de hilos ni `wm_fold`.

| | TypeScript (hoy) | Rust (prototipo) |
|---|---|---|
| Importar 30.000 mensajes | 23 - 25 s | **3,0 s** (~8x) |
| Dividir + parsear (8 nucleos) | incluido arriba | 0,03 s + 0,11 s |
| Busqueda FTS | ~40 ms | ~47 ms (igual) |
| Memoria maxima del proceso | (proceso auxiliar de Electron) | 220 MB (lee el fichero entero; en streaming seria mucho menos) |
| Binario | - | 2,6 MB |
| Biblioteca en disco | 140 MB | 193 MB (sin explicar; investigar en la fase 2: probable diferencia de lotes/checkpoint o de columnas) |

Conclusion: **el nucleo en Rust compensa claramente en velocidad de importacion** (el cuello de botella pasa a ser SQLite/FTS5, no el parseo). La busqueda no mejora (ya era rapida). El tamano del instalador y la memoria base solo mejoran con Tauri (fase 0 pendiente: requiere las librerias WebKitGTK del sistema).

Decision tomada: **GO para el nucleo en Rust** (fases 1-2), tambien utilizable dentro de Electron si Tauri no supera la fase 0. **Tauri: pendiente de la fase 0.**

Entorno: Rust instalado a nivel de usuario (`~/.cargo`, `~/.rustup`, sin modificar el PATH: `export PATH=$HOME/.cargo/bin:$PATH`). Para Tauri en Linux hacen falta (con sudo): `build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev patchelf` y, para el `.exe` desde Linux, `nsis lld clang llvm`.

## 2. Objetivos medibles de la version Rust (para decidir si merece la pena)

| Objetivo | Hoy | Meta |
|---|---|---|
| Instalador Windows | 117 MB | <= 15 MB |
| AppImage | 122 MB | <= 25 MB |
| Memoria en reposo (PSS total, **incluido el webview**) | ~295 MB | <= 150 MB (el webview del sistema sigue contando; la mejora real esperada es ~50 %, no 90 %) |
| Arranque | 0,6-0,9 s | <= 0,4 s |
| Importar 30.000 mensajes | 23-25 s | <= 8 s |
| Busqueda / listado | ~40 ms | <= 40 ms (no empeorar) |
| Biblioteca en disco | 142 MB | <= 100 MB |

Si en la fase 0 (seccion 4) no se alcanzan las metas de tamano, memoria o impresion, **se para la migracion** (puerta de decision).

## 3. Arquitectura destino (recomendada)

- **Tauri 2** como carcasa: Rust + webview del sistema (WebView2 en Windows, WebKitGTK en Linux). Se **conserva la interfaz React** (es la parte con mas trabajo de accesibilidad y pruebas) y se reescribe `src/core` y `src/main` en Rust.
- Workspace Cargo con crates separados: `wolfmail-core` (sin UI; parsers, biblioteca, consulta), `wolfmail-imap` (IMAP + OAuth), `wolfmail-app` (Tauri: ventana, comandos, actualizador).
- Se mantiene el **mismo esquema SQLite y el mismo formato de ajustes/cuentas** para que los usuarios conserven su biblioteca al actualizar de 0.x (Electron) a 1.0 (Rust).
- Alternativa descartada por ahora: interfaz nativa (egui/iced/Slint). Obliga a rehacer toda la accesibilidad (hoy resuelta con ARIA en la web) y el visor HTML del cuerpo del correo. Se reconsidera solo si el webview del sistema resulta inaceptable.

## 4. Lista de tareas

Convenciones: [ ] pendiente. Cada fase termina con criterios de aceptacion. Version objetivo: **1.0.0** (cambio gordo).

### Fase 0 - Prueba de viabilidad (spike) y puerta de decision (1-2 semanas)
Objetivo: descubrir ya lo que puede matar la migracion.
- [ ] Proyecto Tauri 2 minimo cargando la interfaz React actual (`src/renderer`) con datos simulados.
- [ ] **Visor del cuerpo del correo**: iframe `sandbox` + CSP + `srcdoc` en WebView2 y en WebKitGTK; comprobar CSS, imagenes `data:`, esquema propio de adjuntos, tamano del iframe, enlaces `#ancla`, bloqueo de navegacion.
- [ ] **Imprimir y exportar a PDF** en ambos sistemas: `wry::WebView::print`, API `PrintToPdf` de WebView2, `PrintOperation` de WebKitGTK. Decidir mecanismo y calidad.
- [ ] **Portapapeles con HTML + texto** (crate `arboard` o plugin): comprobar pegado con formato en Gmail/Outlook en Windows, X11 y Wayland.
- [ ] **Arrastrar y soltar** de ficheros y carpetas (evento nativo de Tauri con rutas).
- [ ] **Compilar el `.exe` desde Linux** (`cargo-xwin` + NSIS) sin GitHub Actions (regla de coste cero). Si no es viable, decidir alternativa (maquina Windows local, o MSVC en VM).
- [ ] **Actualizador** `tauri-plugin-updater` con `latest.json` en las Releases de GitHub; generar y guardar la **clave de firma del actualizador** (minisign) fuera del repo.
- [ ] Medir tamano, memoria y arranque del esqueleto frente a las metas de la seccion 2.
- [ ] Accesibilidad: recorrer con Orca (Linux) y NVDA (Windows) la interfaz en el webview del sistema; comparar con Chromium.
- Aceptacion: informe con resultados y decision GO / NO-GO / GO parcial (por ejemplo solo parsers en Rust dentro de Electron).

### Fase 1 - Nucleo de lectura en Rust (`wolfmail-core`)
Orden por riesgo: primero lo mas facil de verificar.
- [ ] Modelo de datos (`NormalizedMessage`, `MessageRow`, `ListFilter`...) equivalente a `src/core/types.ts`, con `serde`.
- [ ] **EML/EMLX**: crate `mail-parser`; cabeceras RFC 2047/2231, charsets con `encoding_rs`, adjuntos y `cid`, fechas (`headerDate` con las reglas actuales: ilegible = nula; abreviaturas CEST/MEZ, puntos en la hora).
- [ ] **MBOX** en streaming (Gmail Takeout con `X-Gmail-Labels` decodificadas, Thunderbird sin extension, Maildir): lectura con buffer/`memmap2`, lineas `From ` robustas, limite por mensaje, `>From`.
- [ ] **MSG (CFB/MAPI)**: crate `cfb` + lectura propia de propiedades MAPI; codepage del HTML (`internetCodepage`), Unicode, destinatarios, adjuntos, **mensajes adjuntos anidados** (profundidad maxima 5), RTF comprimido.
- [ ] **RTF**: descompresion LZFu (port del algoritmo), conversion a texto/HTML encapsulado, `\ansicpg` y paginas de doble byte, simbolos, `\uc`.
- [ ] **TNEF/winmail.dat**: port del decodificador con nombre largo MAPI.
- [ ] **PST/OST**: decision de la fase 0: (a) `libpff` por FFI (C, maduro; aislar en un proceso o crate con `unsafe` acotado) o (b) lector propio en Rust. Carpetas, mensajes, adjuntos, codificaciones. **Es la tarea mas grande y arriesgada.**
- [ ] **Deteccion de formato** por firma (`detectKind`), limites de tamano (512 MB por .eml/.msg y por mensaje de mbox).
- [ ] **Pruebas diferenciales**: ejecutar el parser TypeScript actual y el Rust sobre los mismos ficheros (`tests/fixtures`, PST de `pst-extractor`, corpus propio de casos raros) y comparar campo a campo. Ningun parser TS se retira hasta tener 0 diferencias justificadas.
- [ ] **Fuzzing** (`cargo-fuzz`) de cada parser con ficheros corruptos; `#![forbid(unsafe_code)]` salvo el crate FFI de PST.
- Aceptacion: todos los casos de `tests/core.test.ts` portados a `cargo test` en verde; fuzzing sin panics durante N horas.

### Fase 2 - Biblioteca, hilos y busqueda
- [ ] SQLite con `rusqlite` (feature `bundled` con FTS5), WAL, `synchronous=NORMAL`, `busy_timeout`; **mismo esquema** que hoy; migraciones numeradas para futuros cambios.
- [ ] Funcion `wm_fold` (NFD sin diacriticos + minusculas, crate `unicode-normalization`) registrada en SQLite.
- [ ] Importacion **paralela**: parsear en varios hilos (`rayon`), un unico escritor con transacciones por lotes y sentencias preparadas; deduplicacion por Message-ID/hash; blobs de adjuntos por sha256 con permisos privados.
- [ ] Hilos (`resolveThread`): mismas reglas (participantes comunes, fusion de hilos, asunto normalizado).
- [ ] Busqueda: operadores (`de:`, `para:`, `asunto:`, `adjunto:`, `carpeta:`, `etiqueta:`, `antes:`/`despues:` en hora local, `tiene:`, `es:`, comillas, negacion) y consulta sin terminos validos = sin resultados; paginacion y conteo coherentes.
- [ ] Optimizacion de espacio: indice FTS5 de contenido externo o `detail=column`, compresion opcional de cuerpos (zstd), `VACUUM` incremental; objetivo <= 100 MB para 30.000 mensajes.
- [ ] Carpetas (arbol con ancestros), origenes, borrado de origen en una transaccion, `compact`.
- [ ] Benchmarks (`criterion`) con el corpus de 30.000 mensajes y comparacion con las metas.
- Aceptacion: batería de pruebas de consulta portada; importar 30.000 mensajes <= 8 s; busqueda <= 40 ms.

### Fase 3 - Carcasa Tauri, seguridad y IPC
- [ ] Comandos Tauri tipados (`tauri-specta` para generar los tipos TypeScript y evitar desajustes UI/Rust). Mismos canales que `CHANNELS`.
- [ ] **Capabilities/permisos de minimo privilegio**; sin acceso del webview al sistema de ficheros ni a la red; comprobar el origen de cada invocacion.
- [ ] CSP estricta y navegacion externa bloqueada; DevTools solo en desarrollo; esquema propio `wolfmail-att://` con `register_uri_scheme_protocol` (solo imagenes, cabeceras `nosniff` y `sandbox`).
- [ ] **Saneado del HTML en Rust** con `ammonia` (equivalente a DOMPurify + las reglas actuales: sin scripts, formularios, `base`, `meta`, `link`, estilos peligrosos); el renderer ya no recibe HTML sin sanear. Conservar la capa de defensa del iframe sandbox.
- [ ] Sustitucion `cid:` por imagenes `data:` en Rust, deteccion de contenido remoto sin regex cuadraticas, limites de tamano.
- [ ] Trabajos largos (importar/sincronizar) en hilos con `CancellationToken`, eventos de progreso, un solo trabajo activo.
- [ ] Ajustes y cuentas: JSON con escritura atomica y reintentos (antivirus en Windows), validacion al cargar, apartar ficheros corruptos; secretos en el **llavero del sistema** (crate `keyring`: Secret Service / Windows Credential Manager); mantener la lectura del formato cifrado actual para migrar.
- [ ] Menus nativos (traducidos), atajos, instancia unica con paso de argumentos (`tauri-plugin-single-instance`), asociaciones de fichero `.msg/.eml/.mbox/.pst` en el instalador, **modo portable** (`portable.flag`, `--portable`, carpeta `WolfMailData`).
- [ ] Abrir enlaces (`mailto:` filtrado a to/subject/body/cc/bcc, http/https), abrir adjuntos con lista blanca, guardar adjuntos (`wx`, nombres seguros sin caracteres bidi ni nombres reservados de Windows), temporales con borrado a los 15 min y limpieza al arrancar.
- [ ] Responder/reenviar sin enviar nunca: mailto + portapapeles HTML/texto, cita en el idioma de la interfaz, limites de longitud por sistema.
- [ ] Imprimir y exportar PDF segun la decision de la fase 0; exportar `.eml` y guardar el original.
- Aceptacion: la interfaz React actual funciona contra el backend Rust; bateria XSS portada en verde; ninguna capacidad innecesaria concedida.

### Fase 4 - Cuentas IMAP y OAuth
- [ ] IMAP de **solo lectura** (`EXAMINE`, nunca `SELECT`/escritura) con `async-imap` sobre `tokio` + `rustls`; validacion de certificados por defecto, STARTTLS obligatorio sin SSL, sin `LOGIN` en claro.
- [ ] Sincronizacion incremental por UID y `UIDVALIDITY`, delimitadores de carpeta arbitrarios, carpetas con error no abortan, mensajes sin contenido se reintentan, marcador que no avanza sobre un mensaje fallido.
- [ ] OAuth 2.0 + PKCE (crate `oauth2`) para Google y Microsoft: servidor de retorno en 127.0.0.1 y ::1, `state` comprobado, redireccion `http://localhost:puerto/callback`, tiempo maximo 3 min; renovacion de tokens.
- [ ] Contrasena de aplicacion cifrada en el llavero.
- Aceptacion: pruebas con servidor IMAP simulado; **prueba manual con cuentas reales** (Google y Microsoft) por el usuario.

### Fase 5 - Empaquetado, actualizador y distribucion
- [ ] `tauri build` para **Windows** (NSIS; portable como `.exe` autonomo + datos en `WolfMailData`) y **Linux** (AppImage, .deb). Incrustar el instalador de WebView2 en modo `offlineInstaller` o `embedBootstrapper` segun el tamano.
- [ ] Perfil de release: `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = true`, `opt-level = 3` (evaluar `"s"` si el tamano pesa mas), asignador `mimalloc`; revisar dependencias con `cargo bloat`.
- [ ] Actualizador: publicar `latest.json` y firmas en cada Release; AppImage y NSIS se actualizan solos; .deb y portable abren la pagina; **nada se instala sin que el usuario lo pida**. Copia de seguridad de la clave de firma del actualizador (si se pierde, no hay mas actualizaciones).
- [ ] Script `scripts/smoke-pkg` equivalente: arrancar el paquete real y comprobar que la interfaz carga (en Linux y, bajo Wine o en Windows real, el `.exe`).
- [ ] Firma de codigo de Windows (certificado de pago) - decision del usuario.
- [ ] Mantener como maximo 2 releases por sistema; documentar el proceso en `docs/RETOMAR.md` y `docs/CONSTRUCCION.md`.
- Aceptacion: instalar, actualizar desde la version anterior y desinstalar en Linux y Windows reales; tamanos dentro de las metas.

### Fase 6 - Pruebas, accesibilidad y rendimiento
- [ ] Portar las 44 pruebas del nucleo y la bateria XSS; e2e de la app real con `tauri-driver` (WebDriver) en Linux y Windows (o puente CDP en WebView2); prueba de humo del paquete.
- [ ] Pruebas de rendimiento con corpus de 30.000 y 300.000 mensajes y PST grande; memoria maxima y tiempos; busqueda y listado virtualizado.
- [ ] Accesibilidad: lectores de pantalla (NVDA, Orca), alto contraste forzado, teclado, tamano de texto, objetivos tactiles >= 32 px.
- [ ] Revision de seguridad independiente (agente + `cargo audit` + `cargo deny`) y revision de licencias de dependencias.
- [ ] Beta publica etiquetada como pre-lanzamiento antes de la 1.0.0.

### Fase 7 - Migracion de usuarios y retirada de Electron
- [ ] Probar la actualizacion de 0.8.x (Electron) a 1.0.0 (Rust): la biblioteca, los ajustes y las cuentas se conservan; si el llavero cifrado no se puede leer, pedir de nuevo la contrasena sin perder correo.
- [ ] Mantener la rama Electron (0.8.x) como respaldo hasta cumplir paridad y estabilidad; despues archivarla.
- [ ] Actualizar `README`, `CHANGELOG`, `docs/DISENO.md`, `docs/CONSTRUCCION.md`, `docs/CUENTAS.md`, `docs/RETOMAR.md`.
- [ ] Publicar **1.0.0**.

## 5. Paridad funcional que no se puede perder (lista de comprobacion)
Formatos: msg, eml, emlx, mbox/Takeout, Maildir, pst, ost, winmail.dat, IMAP Google/Outlook. Interfaz: 3 paneles, lista virtual, conversaciones, busqueda con operadores, tema claro/oscuro, densidad, tamano de texto, panel de lectura derecha/abajo, ingles/espanol, atajos, arrastrar y soltar, abrir con doble clic. Acciones: imprimir, responder, responder a todos, reenviar (con cita con formato), exportar PDF y `.eml`, guardar adjuntos (uno y todos), abrir adjuntos con aviso, abrir `.msg`/`.eml` adjuntos. Privacidad y seguridad: imagenes remotas bloqueadas por defecto, enlaces con confirmacion, nunca se envia correo, solo lectura en IMAP. Distribucion: instalador, portable, actualizador, maximo 2 versiones.

## 6. Riesgos principales y plan B
| Riesgo | Plan B |
|---|---|
| PST sin lector Rust maduro | `libpff` por FFI aislado; o dejar PST en un proceso auxiliar |
| Impresion/PDF desigual entre sistemas | Generar PDF desde un documento HTML propio con el motor del webview; o mantener Electron |
| WebKitGTK peor en accesibilidad/CSS | Probar en la fase 0; si no basta, NO-GO o CEF experimental |
| No se puede compilar el .exe desde Linux | VM/maquina Windows local; no usar GitHub Actions (coste cero) |
| Perdida de la clave del actualizador | Copia en el gestor de contrasenas; documentarlo |
| Regresiones respecto a 0.8.x | Pruebas diferenciales y rama Electron viva hasta la paridad |
| Ganancia menor de la esperada | Puerta de decision de la fase 0; alternativa: parsers en Rust dentro de Electron |

## 7. Estimacion (orientativa, a validar en la fase 0)
Trabajo de una persona a tiempo completo: fase 0: 1-2 semanas; fase 1: 3-4; fase 2: 2; fase 3: 3; fase 4: 2; fase 5: 1-2; fase 6: 2; fase 7: 1. Total **~15-18 semanas**; el PST puede alargarlo. Con el ritmo de trabajo asistido de este proyecto se reduce, pero la fase 0 y las pruebas con cuentas y Windows reales dependen del usuario.

## 8. Alternativa recomendada si se quiere ganar sin reescribir todo
Mantener Electron y mover a Rust solo lo que mas gana: **importacion y parsers** (como modulo nativo o proceso auxiliar). Mejora velocidad (23-25 s a <= 8 s), seguridad frente a ficheros hostiles y tamano de la biblioteca, sin tocar impresion, interfaz ni actualizador. No reduce el tamano del instalador ni la memoria base.

## 1c. Fase 0 (spike de Tauri, 2026-12-17) - `rust/tauri-spike`
Resultados medidos en Linux (Xvfb, WebKitGTK 2.52):
- Binario Linux: **3,5 MB**. `.exe` de Windows compilado **desde Linux con `cargo-xwin`** (sin GitHub Actions): **3,1 MB**, PE32+ x86-64.
- Memoria en reposo (PSS, ventana vacia): **~190-300 MB entre los 3 procesos** (app 93 MB, WebKitWebProcess 77-179 MB, red 21 MB). Es similar a Electron en reposo; la ganancia de Tauri esta en el instalador, no en la RAM.
- Comprobado por IPC desde la propia pagina: comando Rust (`invoke`) OK; portapapeles con `text/html`+`text/plain` OK; iframe `sandbox="allow-same-origin"` renderiza el cuerpo y **no ejecuta scripts**; `window.print` existe.
- NO probado: .exe en Windows real (necesita WebView2), impresion a PDF real, arrastrar y soltar, actualizador firmado, lector de pantalla, captura visual (Xvfb no mostro la ventana).
- Veredicto parcial: viable, pero el beneficio de Tauri es sobre todo el tamano (117 MB -> ~15-25 MB); la RAM no mejora. Decision final tras probar impresion/PDF y el actualizador. El nucleo Rust (GO) es independiente.
