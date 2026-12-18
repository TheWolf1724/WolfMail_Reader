# WolfMail

**Lector de correo electrónico de solo lectura para Windows y Linux.** Abre en un solo sitio todo tu correo antiguo y actual (Outlook, Google, archivos sueltos y cuentas IMAP), lo reúne en una biblioteca local y lo busca al instante.

> WolfMail **no es un buzón y nunca envía correo**. No escribe, mueve ni borra nada en tus ficheros ni en tus cuentas. Todo se queda en tu equipo.

**[Descargar la última versión (0.9.0)](https://github.com/TheWolf1724/WolfMail_Reader/releases/latest)** · Windows 10/11 y Linux · gratuito, sin telemetría, licencia MIT

![Lectura de un mensaje con la lista de conversaciones, las carpetas y la búsqueda](docs/img/lector-claro.png)

*Tres paneles: orígenes y carpetas, lista de conversaciones y lectura. La captura usa mensajes de prueba públicos.*

## Para qué sirve

- **Consultar archivos de correo** que ya no puedes abrir cómodamente: un `.pst` de Outlook de varios GB, una exportación de Google Takeout, una carpeta de `.eml` o un `.msg` que te mandaron.
- **Buscar en todo el histórico a la vez**, aunque vengan de orígenes distintos.
- **Leer conversaciones completas**, incluidos los mensajes de otras carpetas (por ejemplo, tus Enviados).
- **Conservar o exportar** lo que necesites: guardar un mensaje como `.eml`, exportarlo a PDF, imprimirlo o volcar los resultados de una búsqueda.

## Qué puede abrir

| Origen | Formatos | Notas |
| --- | --- | --- |
| Outlook | `.msg`, `.oft`, `.pst`, `.ost` | Cuerpo HTML, texto o solo RTF; adjuntos; mensajes adjuntos; árbol de carpetas |
| Google | `.mbox` de Takeout | Etiquetas de Gmail y mensajes no leídos |
| General | `.eml`, `.emlx`, `.mbox`, carpetas enteras | Se detecta por el contenido, no solo por la extensión; `winmail.dat` (TNEF) se descompone |
| Cuentas | IMAP (Gmail, Outlook / Microsoft 365, otros) | Solo lectura; OAuth 2.0 con PKCE o contraseña de aplicación. Ver [docs/CUENTAS.md](docs/CUENTAS.md) |

## Capturas

| Pantalla de inicio | Atajos de teclado (tema oscuro) |
| --- | --- |
| ![Pantalla de bienvenida: arrastra archivos o carpetas, o usa los botones](docs/img/bienvenida.png) | ![Diálogo de atajos de teclado y sintaxis de búsqueda en tema oscuro](docs/img/atajos-oscuro.png) |

## Características

- **Importación en segundo plano** con barra de progreso y cancelación; buzones de cientos de miles de mensajes.
- **Búsqueda de texto completo** sin distinguir mayúsculas ni acentos, con operadores:

  | Operador | Ejemplo |
  | --- | --- |
  | `de:` / `para:` | `de:ana para:luis` |
  | `asunto:` | `asunto:"presupuesto 2024"` |
  | `adjunto:` | `adjunto:factura.pdf` |
  | `carpeta:` / `etiqueta:` | `carpeta:enviados etiqueta:obra` |
  | `antes:` / `despues:` | `despues:2023-01-01 antes:2024-01-01` |
  | `tiene:adjunto` / `es:noleido` | `tiene:adjunto es:noleido` |

  Un guion delante excluye (`-de:spam`) y las comillas agrupan frases.
- **Conversaciones** agrupadas por hilo, con todos los mensajes relacionados.
- **Etiquetas propias** (hasta 20 por mensaje): locales, aparecen en la barra lateral y se buscan con `etiqueta:`. Nunca se escriben en tu cuenta ni en el fichero original.
- **Abrir sin guardar**: en Ajustes puedes elegir que los ficheros abiertos con doble clic solo se vean y se eliminen al cerrar la aplicación.
- **Exportar resultados**: el botón de la cabecera de la lista guarda los mensajes mostrados como `.eml` numerados.
- **Imprimir, exportar a PDF o guardar como `.eml`** desde cualquier mensaje.
- **Tema claro, oscuro o automático**, texto escalable (85 %-160 %), interfaz en español e inglés.
- **Accesible**: manejable por teclado (pulsa `F1` para ver los atajos), roles ARIA, foco visible, alto contraste.

## Seguridad y privacidad

- Los correos HTML se limpian (DOMPurify) y se muestran en un marco aislado, sin scripts ni formularios.
- Las **imágenes remotas se bloquean** por defecto (evitan el rastreo de apertura); las muestras mensaje a mensaje si quieres.
- Los enlaces piden confirmación mostrando la dirección real. Los adjuntos ejecutables nunca se abren desde la aplicación.
- Las credenciales se cifran con el llavero del sistema. Si no hay llavero, solo duran la sesión.
- IMAP usa únicamente modo de solo lectura (`EXAMINE`); una prueba automática contra un servidor simulado comprueba que no se emite ningún comando que modifique el buzón.
- **Sin telemetría.** La única conexión de red son las cuentas que añadas y la consulta de actualizaciones (que puedes ignorar).
- Los lectores de formatos están sometidos a pruebas de fuzzing y, si un fichero malformado hiciera fallar un lector, el error se contiene y el mensaje se omite.

## Última versión: 0.9.0

Novedades principales (lista completa en el [CHANGELOG](CHANGELOG.md)):

- **Motor nuevo en Rust**: importar 30.000 mensajes pasa de 19 s y 290 MB de memoria a 5 s y 16 MB. Respaldo automático al motor TypeScript.
- **Etiquetas propias**, locales y buscables con `etiqueta:`.
- **Abrir sin guardar**: ver un fichero sin añadirlo a la biblioteca.
- **Exportar resultados** de una búsqueda como `.eml`.
- Mensajes incrustados dentro de un PST convertidos a `.eml` adjunto.
- Endurecimiento: fuzzing de todos los lectores, límite de referencias de hilos y auditoría de dependencias (`cargo audit`) sin vulnerabilidades conocidas.

Todos los instalables y portables de Windows y Linux están en la [página de la versión](https://github.com/TheWolf1724/WolfMail_Reader/releases/tag/v0.9.0). Se conservan siempre las dos últimas versiones.

## Instalación

Descarga la última versión desde la [página de versiones](https://github.com/TheWolf1724/WolfMail_Reader/releases):

| Sistema | Instalable | Portable |
| --- | --- | --- |
| Windows 10/11 (64 bits) | `WolfMail-X.Y.Z-windows-setup.exe` | `WolfMail-X.Y.Z-windows-portable.exe` |
| Linux (64 bits) | `WolfMail-X.Y.Z-linux-amd64.deb` | `WolfMail-X.Y.Z-linux-portable.AppImage` |

- **Windows:** los ejecutables no están firmados, así que SmartScreen puede avisar. Pulsa "Más información" y "Ejecutar de todas formas".
- **Linux, AppImage:** `chmod +x WolfMail-*.AppImage && ./WolfMail-*.AppImage`. Si da el error `libfuse.so.2` (Ubuntu 22.04 y posteriores), instala `libfuse2` o ejecuta `APPIMAGE_EXTRACT_AND_RUN=1 ./WolfMail-*.AppImage`.
- **Modo portable:** guarda los datos junto al ejecutable, en `WolfMailData`. También se activa con un archivo `portable.flag` junto al programa o con `--portable`. En la versión instalada, los datos van al perfil del usuario.

### Actualizaciones

En Ajustes > Actualizaciones. El instalador de Windows y el AppImage se actualizan solos; el `.deb` y el portable de Windows abren la página de descarga.

## Uso rápido

1. Arrastra archivos o carpetas a la ventana, o usa **Abrir archivos** (`Ctrl+O`) / **Abrir carpeta** (`Ctrl+Mayús+O`).
2. Navega por carpetas a la izquierda, la lista en el centro y la lectura a la derecha.
3. Busca con `Ctrl+F` o `/`. `F1` muestra todos los atajos.

### Responder y reenviar

WolfMail es un lector: **no envía correo**. Responder (`Ctrl+R`), responder a todos (`Ctrl+Mayús+R`) y reenviar (`Ctrl+Mayús+F`) solo abren tu programa de correo habitual con destinatarios y asunto preparados, y dejan el mensaje original en el portapapeles para que lo pegues tú. El envío lo haces siempre desde tu programa de correo.

## Cómo está hecho

Electron + TypeScript + React. El motor que lee los formatos, mantiene la biblioteca SQLite (con FTS5) y ejecuta las búsquedas está escrito en **Rust** (`rust/`), unas 4 veces más rápido al importar y con mucha menos memoria que la versión TypeScript, que se conserva como respaldo: si el módulo nativo no carga o su huella no coincide, la aplicación vuelve sola a TypeScript. Una batería de pruebas compara ambos motores mensaje a mensaje.

En una medición con 300.000 mensajes sintéticos, el motor Rust los importó en unos 2 minutos usando unos 250 MB de memoria.

## Desarrollo

Requisitos: Node.js 24 o superior. Para el motor nativo: Rust (`rustup`) y, para generar el `.exe` desde Linux, `cargo-xwin`.

```bash
npm install
npm run dev          # aplicación en modo desarrollo
npm test             # pruebas del núcleo y comparativas Rust/TypeScript
npm run typecheck
npm run build:native # compila el motor Rust a native/*.node
npm run dist:linux   # .deb y AppImage en release/
npm run dist:win     # instalador NSIS y portable en release/
cd rust && cargo test
xvfb-run -a node scripts/e2e.mjs   # prueba de humo de la aplicación real (Linux)
```

`WOLFMAIL_ENGINE=ts|rust` fuerza un motor. Estructura: `src/core` (lectores, biblioteca, IMAP, OAuth; sin Electron), `src/main`, `src/preload`, `src/renderer`, `rust/`, `docs/`, `tests/`. Plan y estado en [docs/PLAN-SPRINTS.md](docs/PLAN-SPRINTS.md); diseño en [docs/DISENO.md](docs/DISENO.md).

## Estado

Probado con ficheros de ejemplo, pruebas automáticas y un servidor IMAP simulado. Pendiente de más pruebas con uso real: cuentas IMAP/OAuth reales, Windows real (instalador y actualizador) y lectores de pantalla.

## Licencia

MIT. Las dependencias conservan sus licencias propias. Marca y autoría: TheWolf1724.
