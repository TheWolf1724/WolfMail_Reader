# Retomar WolfMail en otro equipo

Documento de continuidad: lo que hay que saber para seguir sin perder progreso. No contiene claves ni datos personales (las credenciales viven fuera del repositorio; ver "Credenciales").

Estado de referencia: **v0.9.0** publicada (2026-12-18, GitHub: releases v0.9.0 y v0.8.3). **Desarrollo PARADO a peticion del usuario hasta completar las pruebas reales: ver `docs/PRUEBAS.md`.** El usuario avisara cuando retomar. Repo: https://github.com/TheWolf1724/WolfMail_Reader (rama `main`, publico).

## 1. Que es (y que no)
- Lector de correo de **solo lectura**: abre `.msg`, `.eml`, `.emlx`, `.mbox` (Gmail Takeout, Thunderbird, Maildir), `.pst`, `.ost`, `winmail.dat` (TNEF) y cuentas IMAP Google/Outlook. Windows y Linux, instalable y portable.
- **No es un buzon ni un cliente de correo.** Jamas envia correo: responder/reenviar solo abre un borrador con `mailto:` y la cita (con formato) pasa por el portapapeles.
- En pruebas **nunca** se abre `mailto`: usar `WOLFMAIL_NO_OPEN=<fichero>` (solo funciona fuera del paquete).
- Imprimir, responder, reenviar y exportar tienen boton en pantalla y atajo (Ctrl+P, Ctrl+R, Ctrl+Mayus+R, Ctrl+Mayus+F).

## 2. Puesta en marcha
```
git clone https://github.com/TheWolf1724/WolfMail_Reader.git && cd WolfMail_Reader
npm ci
npm test               # vitest, nucleo (44 pruebas)
npm run typecheck
npm run dev
xvfb-run -a node scripts/e2e.mjs <carpeta-capturas>   # prueba de humo de la app real (24 comprobaciones)
npm run test:xss       # bateria de HTML malicioso
```
Si falta el binario de Electron tras `npm ci`: `node node_modules/electron/install.js`.

## 3. Publicar una version (proceso completo)
1. Subir version en `package.json` y anotar `CHANGELOG.md`. Versionado X.Y.Z: **X** cambios gordos, **Y** medios, **Z** pequenos.
2. `npm test`, `npm run typecheck`, `scripts/e2e.mjs`, `npm run test:xss`.
3. Linux: `npm run dist:linux` (AppImage + .deb). Windows: `npm run dist:win` (setup NSIS + portable) **desde Linux, necesita Wine** (ver abajo).
4. **Obligatorio antes de publicar:** `xvfb-run -a node scripts/smoke-pkg.mjs release/WolfMail-X.Y.Z-linux-portable.AppImage`. Arranca el paquete real y comprueba que la interfaz carga. (Un fuse mal puesto dejo tres versiones con la ventana en blanco.)
5. Comprobar que el `sha512` de `release/latest.yml` coincide con el `.exe` (base64 de `sha512sum`).
6. `gh release create vX.Y.Z --target main` subiendo: `.deb`, `.AppImage`, `-windows-portable.exe`, `-windows-setup.exe`, `-windows-setup.exe.blockmap`, **`latest.yml` y `latest-linux.yml`** (sin ellos el actualizador no ve la version).
7. **Maximo 2 releases** en GitHub: borrar la mas antigua con `gh release delete vX.Y.Z --cleanup-tag -y`.
8. Commit y `git push origin main`.

### Publicar con un comando
`node scripts/release.mjs --dry-run` comprueba paquetes, hashes de `latest*.yml`, CHANGELOG, git limpio y permiso de push; sin `--dry-run` hace push, `gh release create` con los 7 ficheros y deja solo 2 releases. Antes: quitar "(preparada, sin publicar)" del titulo de la version en `CHANGELOG.md` y commitear.

### Motor nativo Rust (desde 0.9.0)
- Requiere el toolchain de Rust (`rustup`), y para Windows `cargo install cargo-xwin` + `rustup target add x86_64-pc-windows-msvc` (sin Wine). `npm run build:native` compila Linux y Windows a `native/*.node` (ignorado por git) y **escribe `src/core/native-hashes.ts`** (hash que verifica la app empaquetada).
- `npm run dist:*` ya llama a `build:native`. Despues de empaquetar: `git checkout src/core/native-hashes.ts` para no versionar hashes locales.
- `xvfb-run -a node scripts/smoke-pkg.mjs <AppImage>` exige `motor de la biblioteca: rust`. Sin el modulo la app funciona igual con el nucleo TypeScript (`WOLFMAIL_ENGINE=ts` lo fuerza).
- Plan por sprints y estado: `docs/PLAN-SPRINTS.md`.

### Wine para el .exe desde Linux
- `electron-builder --win` llama a `wine` para el NSIS. Se usa un shim `wine`/`wine64` en un directorio puesto delante en `PATH` que ejecuta `wine-seguro <prefijo> "$@"` (script local del autor que vigila y cierra Wine si se cuelga). El prefijo debe estar en el HOME (`~/.wine-build`); en `/tmp` Wine lo rechaza.
- Lanzar con `xvfb-run -a`. Al terminar, cerrar Wine (`wine-matar <prefijo>`) y comprobar que no queda `wineserver`.
- `7za ... ERR_ELECTRON_BUILDER_CANNOT_EXECUTE` es intermitente: repetir. Para solo el portable: `npx electron-builder --win portable`.
- `signAndEditExecutable: false`: los `.exe` **no estan firmados** (SmartScreen avisara).
- Fuses (`electronFuses` en `electron-builder.yml`): `runAsNode` y `enableNodeCliInspectArguments` en false; **`grantFileProtocolExtraPrivileges` debe quedar en true** (en false el paquete no carga su interfaz). `smoke-pkg.mjs` lo detecta.

## 4. Arquitectura (resumen; detalle en DISENO.md)
- `src/core` sin Electron: lectores `parse/` (msg, eml, mbox, pst, tnef, rtf), `library.ts` (SQLite `node:sqlite` + FTS5, `wm_fold` para busqueda sin acentos), `query.ts`, `importer.ts`, `imap.ts`, `oauth.ts`, `reply.ts`, `strip.ts`, `version.ts`.
- `src/main`: ventana, IPC validado (`handle()` exige `file://`), worker en `utilityProcess`, `store.ts` (ajustes/cuentas cifradas con safeStorage), `updater.ts` (electron-updater).
- `src/preload` + `src/shared/ipc.ts`: puente. Todo canal nuevo va en `CHANNELS` y `WolfApi`.
- `src/renderer`: React; color solo con variables de `styles.css`; textos en espanol como clave de `i18n.ts` (traduccion inglesa en `EN`).
- Seguridad: sandbox + contextIsolation, CSP, DOMPurify, iframe del cuerpo con `sandbox="allow-same-origin"` (sin scripts), esquema `wolfmail-att://a/<id>`, impresion en ventana sin JavaScript. **No cambiar CSP ni aislamiento sin revision.**
- Actualizador: `electron-updater` con feed GitHub **publico** (no hay token). AppImage y setup de Windows se actualizan solos; `.deb` y portable abren la pagina de descarga. Nada se instala sin que el usuario pulse. Se desactiva en Ajustes > Actualizaciones.

## 5. Reglas del proyecto
- Solo lectura: nunca escribir, mover ni borrar en cuentas o ficheros del usuario. IMAP con `readOnly: true`.
- Sin emojis; iconos SVG propios (`Icons.tsx`). Teclado, roles ARIA y contraste en todo cambio de interfaz.
- Una fecha de cabecera ilegible queda **nula**, nunca "ahora".
- Datos de prueba: `tests/fixtures` y los PST/OST de `node_modules/pst-extractor/example/testdata`. **Jamas subir correos reales, capturas con correos reales, rutas personales ni credenciales** (el repo es publico).
- Los commits usan el correo `noreply` de GitHub, no un correo personal (ver seccion 8).

## 6. Pendiente (por prioridad)
**PENDIENTE URGENTE de privacidad (2026-12-18, auditoria hecha):** no hay claves, tokens ni contrasenas en el repo ni en el historial. Dos fugas menores, YA PREPARADAS pero sin publicar porque el token del llavero de `gh` perdio el permiso de escritura (403):
1. **Rutas del equipo dentro de los `.node` publicados** (`/home/rea/.cargo/...`): corregido en `scripts/build-native.mjs` (`--remap-path-prefix`); los paquetes de `release/` ya estan reconstruidos sin rutas (comprobado con `strings`). Falta SUBIRLOS: `git push origin main` y `gh release upload v0.9.0 release/WolfMail-0.9.0-* release/latest*.yml release/*.blockmap --clobber` (comprobar antes con `node scripts/release.mjs --dry-run`).
2. **Correo profesional como autor de 34 commits antiguos** (metadatos): `scripts/reescribir-historial.sh` (simulacion ya verificada: 0 commits con el correo, mismo arbol) y despues `scripts/reescribir-historial.sh --push` (force-push de main y etiquetas v0.8.3/v0.9.0; copia en /tmp/wolfmail-antes.bundle). Orden: primero push normal y subida de assets, luego el script. GitHub puede conservar los SHA viejos en cache.
Requisito comun: token nuevo de grano fino con Contents RW + Releases RW (`! gh auth login --with-token`). El token pegado en el chat debe revocarse.

**Estado (2026-12-18):** migracion a Rust (S1-S5 y parte de S6-S8) hecha y **publicada en 0.9.0**. Todo esta commiteado y subido a `main`; no hay trabajo a medias. Esperando las pruebas reales de `docs/PRUEBAS.md`. Al retomar:
1. Leer los fallos que anote el usuario y corregirlos primero (ambos motores si es regla de lectura).
2. Revocar el token de GitHub que se pego en un chat y crear uno nuevo (grano fino: Contents RW + Releases RW sobre WolfMail_Reader); cargarlo con `! gh auth login --with-token`.
3. Opcional segun resultados: optimizar busquedas con operadores en 300.000 mensajes (columnas pre-plegadas; cambio de esquema con migracion), IMAP completo en Rust (valorado de poco valor), `.olm`, decision Tauri (S9: recomendacion, no migrar), reemplazar `chrono`, reescribir historial para quitar el correo personal de los commits antiguos (requiere confirmar; fuerza push).
4. Publicar siguiendo la seccion 3 con `node scripts/release.mjs --dry-run` y luego sin `--dry-run` (verifica paquetes, hashes, changelog, git limpio, push, release y retencion de 2 versiones).

Necesita al usuario o un entorno real:
1. Pegar la cita con formato (Ctrl+V) en **Gmail real**; si no acepta bien, valorar abrir la redaccion de Gmail o un `.eml` con `X-Unsent: 1` para Outlook.
2. Probar IMAP y OAuth con **cuentas reales** (Google y Microsoft; la redireccion es `http://localhost:puerto/callback`, escucha en 127.0.0.1 y ::1; guia en `CUENTAS.md`).
3. Probar los `.exe` en un **Windows real** (solo se verifico bajo Wine: arranca y carga la interfaz), incluido el actualizador de Windows y la instalacion silenciosa.
4. Probar la actualizacion real (descargar e instalar) desde una version anterior a una nueva.
5. Revision con **lector de pantalla** (NVDA/Orca).
6. Firma de codigo de los `.exe` (certificado de pago).

Mejoras pequenas conocidas:
- (Hecho en 0.9.0, sin publicar) titulos en filas truncadas, botones de adjunto de 32 px, HTML valido en las tarjetas, estado ocupado al imprimir/exportar PDF, menu nativo traducido al ingles, `wm_fold` en `resolveThread`. Sigue pendiente: la barra de acciones se repite en cada tarjeta expandida.
- Soltar un fichero encima del iframe del cuerpo: el overlay de arrastre ya se quita con `dragend`/`blur`, pero no se ha reproducido el caso en un Windows real.

Ideas aceptadas para el futuro (hechas en 0.9.0: etiquetas locales y abrir sin guardar):
- Soporte de `.olm` (Outlook para Mac).
- Opcion de vista "solo no leidos" por origen.

## 7. Descartado (y por que)
- **Enviar correo / ser un cliente o buzon:** fuera de alcance por decision del usuario ("no envies ningun correo bajo ningun concepto").
- **Borrador que deja Gmail al responder:** es comportamiento de Gmail, no de WolfMail; no se puede evitar desde un `mailto`.
- **Token en el actualizador:** el repo es publico, no hace falta; meter un token en un binario publico seria un riesgo. Solo se necesitaria si el repo pasara a privado.
- **Lista de rutas autorizadas en `startImport`:** solo seria explotable con el renderer ya comprometido (no hay XSS) y complica el arrastre; riesgo aceptado.
- **Abrir `.doc/.xls/.ppt` adjuntos desde la lista blanca:** se quitaron de `SAFE_OPEN` (macros). `.rtf/.odt/.csv` siguen permitidos con aviso.
- **Sanear con regex el cuerpo del correo:** se usa DOMPurify; la regex solo se aplica en el documento de impresion como defensa extra.
- **`antes:`/`despues:` en UTC:** descartado, ahora hora local.
- **Sincronizar escribiendo en el servidor (marcar leido en IMAP, mover, borrar):** prohibido por la regla de solo lectura.

## 8. Privacidad del repositorio publico
- Revision hecha el 2026-12-17: sin claves, tokens, correos ni rutas personales en los ficheros ni en el historial (salvo el correo del autor en los metadatos de commits antiguos; ver nota).
- Para evitarlo hacia delante: `git config user.email "<id>+TheWolf1724@users.noreply.github.com"` y en GitHub activar "Keep my email addresses private" y "Block command line pushes that expose my email".
- `.gitignore` excluye `.env*`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `credentials.*`, `secrets.*`, `*.token`, `WolfMailData/`, `release/`.
- Los ajustes y cuentas del usuario viven en su carpeta de datos (o `WolfMailData` en modo portable), nunca en el repo.

## 9. Credenciales (donde estan, no su valor)
- **GitHub:** token personal de grano fino de la cuenta `TheWolf1724`, guardado en el llavero de `gh` del equipo del autor. En otro equipo: `gh auth login --with-token` con un token nuevo (permisos de contenido y releases del repo). Si se filtra, revocarlo en GitHub > Settings > Developer settings.
- Resto de claves: **no hay** (sin firma de codigo, sin servidores propios, sin claves API). Los identificadores OAuth de Google/Microsoft los crea cada usuario para su cuenta (`CUENTAS.md`).
- El autor guarda una copia privada de lo anterior fuera de GitHub (fichero `WolfMail-CLAVES-Y-TOKENS-PRIVADO.txt` en su escritorio).

## 10. Mapa de documentos
- `docs/PRUEBAS.md` lista de pruebas reales pendientes · `docs/PLAN-SPRINTS.md` plan y bitacora de la migracion · `docs/MIGRACION-RUST.md` medidas de partida y plan de migracion a Rust (sin decidir) · `README.md` uso y descarga · `CHANGELOG.md` historial · `docs/DISENO.md` diseno y accesibilidad · `docs/CONSTRUCCION.md` empaquetado · `docs/CUENTAS.md` IMAP/OAuth · `docs/memoria/estado.md` bitacora de estado · `CLAUDE.md` reglas para el asistente.
