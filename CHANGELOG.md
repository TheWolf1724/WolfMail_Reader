# Registro de cambios

## 0.9.0 (preparada, sin publicar)
- **Motor nativo en Rust** (`rust/wolfmail-core` + `rust/wolfmail-node`): lectura de .eml/.emlx/.mbox/.msg/winmail.dat/.pst/.ost, biblioteca SQLite, hilos y busqueda reescritos en Rust, con el mismo esquema y las mismas reglas. Importar 30.000 mensajes: 19,4 s -> 5,3 s y 290 MB -> 16 MB de memoria; busquedas mas rapidas. Respaldo automatico al nucleo TypeScript si el modulo no carga (`WOLFMAIL_ENGINE=ts|rust` para forzarlo). El modulo se verifica por hash antes de cargarse.
- Pruebas diferenciales Rust-contra-TypeScript (`tests/diff-rust*.test.ts`): mismos mensajes, hilos, adjuntos y carpetas.
- **Etiquetas locales**: pon etiquetas a cualquier mensaje (hasta 20, 40 caracteres), aparecen en la barra lateral y se buscan con `etiqueta:`. Viven solo en la biblioteca local (tabla `user_labels`, compatible entre motores): nunca se escriben en la cuenta ni en el fichero de origen.
- **Abrir sin guardar**: nuevo ajuste "Ficheros abiertos con doble clic" (guardar en la biblioteca, que es lo de siempre, o solo verlos). En modo temporal el origen se marca como `temporal` y se elimina al cerrar (o al siguiente arranque si hubo un cierre brusco); un origen que ya estaba guardado nunca se elimina. Arrastrar y Abrir archivos siguen guardando.
- **Exportar resultados**: boton "Exportar" en la cabecera de la lista; guarda los mensajes de la busqueda o carpeta actual como ficheros `.eml` numerados en una carpeta (hasta 5000, nunca sobrescribe).
- La sincronizacion IMAP sigue en TypeScript (se migrara despues).
- Fuzz de todos los lectores (RFC 822, mbox, MSG, RTF, TNEF, PST): corregido un fallo de RTF truncado; los panicos del modulo nativo se capturan y no pueden tumbar la app.
- Interfaz: titulos con el texto completo en filas truncadas, botones de adjunto tactiles (32 px), HTML valido en las tarjetas, botones de imprimir/PDF con estado ocupado. Hilos: la comparacion de participantes ignora acentos y mayusculas.

## 0.8.3 - 2026-12-02
- Los ficheros temporales de adjuntos abiertos y PDF para imprimir se borran a los 15 minutos (antes, solo al cerrar la app).
- El boton de quitar origen es mas grande (32 px) para uso tactil.

## 0.8.2 - 2026-12-02
- Responder con la cita en texto ya no vacia el portapapeles del usuario.
- Guardar como .eml: no inventa la fecha de hoy si el mensaje no tiene fecha y los nombres con comillas o barras ya no rompen From/To.
- Los nombres de adjunto largos conservan su extension al guardarse, y se eliminan los caracteres de direccion (RTL) que disfrazaban extensiones.
- Un fallo al guardar un adjunto, PDF o .eml (disco lleno, fichero en uso) ahora avisa en vez de no hacer nada.
- Ajustes y cuentas corruptos se apartan como .corrupt-* en lugar de sobrescribirse, y los ajustes invalidos se sanean al cargar; el guardado reintenta si un antivirus bloquea el renombrado en Windows.
- Un mensaje de mbox de mas de 512 MB o una linea absurda ya no agotan la memoria.
- La cita al responder/reenviar sale en el idioma de la interfaz; asunto limitado a 250 caracteres y saltos de linea CRLF en el cuerpo del mailto.
- Alto contraste de Windows: el punto de no leido, el selector activo, la barra de progreso y la tarjeta actual siguen distinguiendose.
- La zona de arrastre se quita tambien si se cancela el arrastre o la ventana pierde el foco.

## 0.8.1 - 2026-12-01
- Actualizador: si no se puede iniciar (por ejemplo, hay una importacion en curso) ahora se muestra el motivo en vez de no hacer nada.
- RTF: los textos en paginas de doble byte (japones, chino, coreano) se decodifican bien.
- OAuth: el servidor de retorno atiende tambien en ::1, por si el navegador resuelve localhost por IPv6.

## 0.8.0 - 2026-12-01
- Actualizaciones desde las releases publicas de GitHub (sin ninguna credencial): Ajustes > Actualizaciones, con "Buscar ahora", aviso al encontrar una version nueva y opcion de desactivar la busqueda al arrancar.
- Instalador de Windows y AppImage: descargan e instalan la version nueva y reinician (se comprueba el hash sha512). .deb y portable de Windows: abren la pagina de descarga.
- Nada se descarga ni se instala sin que el usuario lo pida.
- CORRECCION IMPORTANTE: las versiones 0.6.1 a 0.7.1 empaquetadas mostraban la ventana en blanco (un fuse mal configurado impedia cargar la interfaz desde el asar). Esta version lo corrige; no usar las anteriores.

## 0.7.1 - 2026-12-01
- OAuth: la redireccion usa http://localhost:puerto, que es la que Microsoft y Google aceptan para aplicaciones de escritorio (antes 127.0.0.1, que Microsoft puede rechazar).
- Los dialogos de confirmacion dan el foco inicial a "Cancelar" (antes caia en el boton de cerrar).

## 0.7.0 - 2026-12-01
- Conversaciones: ya no se unen mensajes de asunto generico entre personas sin relacion, y un mensaje que enlaza dos hilos los fusiona.
- Los contadores de no leidos de las carpetas bajan al leer, y al abrir una conversacion se marcan leidos todos los mensajes desplegados.
- Importar una carpeta ahora encuentra buzones mbox sin extension (Thunderbird) y Maildir.
- Listas de mas de 460.000 mensajes: se puede llegar al final con el raton (desplazamiento escalado).
- Una carpeta IMAP con error ya no detiene la sincronizacion de las demas; un mensaje sin contenido se reintenta en la siguiente.
- Un fallo al abrir la biblioteca en la importacion ya no deja la app diciendo "importacion en curso".
- Buscar texto sin terminos validos ("???", "es:leido") ya no devuelve todos los mensajes.
- RTF: comillas, guiones y espacios duros correctos; respeta la pagina de codigos (cirilico, etc.).
- TNEF (winmail.dat): se usa el nombre largo del adjunto, no el 8.3.
- Cuerpo HTML: el recuadro encoge al reducir contenido, funcionan los enlaces internos (#ancla) y las URL con parentesis.
- Teclado: el boton de quitar origen ya responde a Enter/Espacio; el arbol de carpetas conserva el foco al plegar y las carpetas plegadas no se comparten entre origenes.
- Interfaz completa en ingles (dialogos, ayuda, cuentas) y documento de impresion en el idioma elegido.
- Un .eml/.msg de mas de 512 MB se rechaza en vez de agotar la memoria; las citas con formato no llevan fondos remotos.
- Las carpetas padre existen en el arbol aunque no tengan correos propios.

## 0.6.1 - 2026-12-01
Seguridad:
- Fuses de Electron: sin RunAsNode ni --inspect en el binario empaquetado, y solo se carga la app desde el asar.
- Eliminados tres ReDoS (deteccion de contenido remoto, lineas "From " del mbox, limpieza de script/style) que un correo hostil podia usar para colgar la app.
- La biblioteca y los adjuntos guardados se crean con permisos privados (0700/0600).
- Enlaces mailto: de un correo solo conservan to, subject, body, cc y bcc (se descarta attach=).
- IMAP sin SSL fuerza STARTTLS; el puerto 143 ahora funciona.
- El documento de impresion/PDF elimina base, meta, link, script, iframe, object, embed, form y svg del cuerpo.
- WOLFMAIL_NO_OPEN solo funciona fuera de la version empaquetada.
Errores corregidos:
- .msg con HTML en cp1252 ya no muestra caracteres rotos.
- Una subcarpeta ilegible ya no aborta la importacion de la carpeta; un mensaje corrupto no corta el resto del mbox.
- Modo portable: la carpeta de datos se fija antes de arrancar (cache y bloqueo de instancia incluidos); un fallo de arranque muestra un error en vez de dejar un proceso sin ventana.
- Message-ID vacio (<>) ya no fusiona mensajes distintos; fechas con CEST/MEZ o hora con puntos se leen; antes:/despues: usan hora local.
- Carpetas IMAP con delimitador "." forman arbol; orden correcto de subcarpetas; etiquetas Gmail con acentos decodificadas.
- Responder quita prefijos repetidos (Re: Re:, AW:); cancelar una importacion ya no desvia el foco despues; quitar origen avisa si falla.

## 0.6.0 - 2026-12-01
- Al abrir un unico fichero o carpeta (doble clic, arrastrar o Abrir archivos) se muestra directamente su primer mensaje.
- Boton "Guardar todos los adjuntos": elige una carpeta y guarda todos sin sobrescribir nada (anade (2), (3)... si el nombre existe).

## 0.5.1 - 2026-12-01
- Responder respeta la cabecera Reply-To (listas de correo, remitentes que piden otra direccion de respuesta).
- Se descartan estilos con construcciones de scripting heredadas (expression, behavior).
- Nombres reservados de Windows (CON, NUL, COM1...) ya no impiden guardar un adjunto o PDF.
- Nuevas pruebas: bateria de HTML malicioso (`npm run test:xss`), accesibilidad basica, errores de consola y apertura de mensajes adjuntos en la prueba e2e.

## 0.5.0 - 2026-12-01
- Adjuntos winmail.dat (TNEF) de Outlook: se sustituyen por los adjuntos reales que contienen.
- Los mensajes adjuntos (.msg y .eml) se abren dentro de WolfMail con el boton de abrir adjunto, sin ejecutar nada.

## 0.4.0 - 2026-11-25
- Responder y reenviar citan el mensaje con su formato original (negritas, tablas, firmas con logo e imagenes incrustadas): se copia al portapapeles como HTML y se pega con Ctrl+V en la redaccion. Nunca se incluyen imagenes remotas. El enlace mailto solo lleva destinatarios y asunto.
- Ajuste "Cita al responder": con formato (por defecto) o solo texto dentro del enlace.
- WolfMail no envia correo en ningun caso: solo abre un borrador en su programa de correo. Variable de pruebas WOLFMAIL_NO_OPEN para que las pruebas automaticas no abran nada.

## 0.3.3 - 2026-11-25
- Responder y reenviar citan el mensaje completo (con su historial), limpio de [image:] y enlaces sueltos y con las lineas partidas del texto plano re-unidas. Limite del enlace: 8000 caracteres (1900 en Windows). Si el mensaje no cabe, se copia el texto completo al portapapeles para pegarlo con Ctrl+V.

## 0.3.2 - 2026-11-25
- Responder y reenviar: el texto citado ya no arrastra marcadores [image: ...], enlaces <http://...>, firmas ni el historial anidado; se corta en un limite de linea (sin romper frases ni emojis) y la fecha tiene formato natural.

## 0.3.1 - 2026-11-25
- Corregido: los operadores de busqueda (de:, para:, asunto:, adjunto:, carpeta:, etiqueta:) distinguian acentos y mayusculas no ASCII; ahora `de:jose` encuentra a "José" y `de:lopez` a "López".

## 0.3.0 - 2026-11-25
- Barra de acciones fija sobre el lector: Responder, Responder a todos, Reenviar e Imprimir.
- Atajos Ctrl+P / Ctrl+R / Ctrl+Mayus+R / Ctrl+Mayus+F funcionando desde el menu.
- Corregido: las imagenes incrustadas (firmas, logos) no se veian; la deteccion de imagenes remotas era incompleta; el ajuste "Imagenes remotas: nunca" no se aplicaba.
- Seguridad: la ventana de impresion/PDF no puede navegar ni usar red; se quitan .doc/.xls/.ppt de la lista de adjuntos que se abren directamente; se borran temporales de sesiones anteriores.
- Imprimir/PDF funciona con correos HTML grandes; responder no falla con emojis ni sin programa de correo; responder a un mensaje propio va a sus destinatarios.
- No se puede quitar un origen durante una importacion; IMAP reintenta los mensajes que no se pudieron leer; la importacion limita la memoria con adjuntos grandes.
- RTF: comillas curvas, euro y \uc correctos. Menu Edicion con deshacer, cortar y pegar. Arbol de carpetas desplegado y accesible por teclado. Avisos que no se pisan.

## 0.2.0 - 2026-11-25
- Imprimir el mensaje (Ctrl+P): dialogo del sistema en Windows; en Linux abre un PDF en el visor para imprimir desde alli.
- Responder (Ctrl+R), responder a todos (Ctrl+Mayus+R) y reenviar (Ctrl+Mayus+F): abren el programa de correo del sistema con destinatarios, asunto y texto citado. WolfMail sigue siendo solo lector y no envia correo.
- El PDF incluye la lista de adjuntos.

## 0.1.0 - 2026-11-25
Primera version.
- Lectura de .msg, .eml, .emlx, .mbox (incluido Google Takeout), .pst y .ost; carpetas completas.
- Biblioteca local con busqueda de texto completo y operadores; conversaciones completas.
- Cuentas IMAP de solo lectura (Gmail, Outlook/Microsoft 365) con OAuth 2.0 PKCE o contrasena de aplicacion.
- Tema claro (por defecto) y oscuro; accesibilidad por teclado y lector de pantalla; diseno adaptable.
- Instalable y portable para Windows y Linux.
