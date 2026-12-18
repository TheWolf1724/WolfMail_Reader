# Lista de pruebas reales (0.9.0)

El desarrollo esta **parado hasta completar estas pruebas**. Hasta ahora todo se probo con ficheros de ejemplo, pruebas automaticas (vitest, Rust, e2e), un servidor IMAP simulado y Windows bajo Wine. Marca cada punto y anota lo que falle (version, pasos, fichero de ejemplo sin datos personales si se puede).

Antes de empezar, la app debe estar sin datos: borrar `~/.config/WolfMail` (Linux) o `%APPDATA%\WolfMail` (Windows). En modo portable, la carpeta `WolfMailData`.

## 1. Instalacion y arranque
- [ ] Windows: setup.exe instala, crea acceso directo, arranca. Anotar el aviso de SmartScreen.
- [ ] Windows: el portable arranca desde una carpeta cualquiera y guarda en `WolfMailData`.
- [ ] Windows: Ajustes/Acerca de muestra motor `rust` (si dice `ts`, el modulo nativo no cargo: apuntar el motivo).
- [ ] Windows: doble clic sobre `.eml`, `.msg`, `.pst` abre la app (si la asociacion esta registrada) y respeta el ajuste "Ficheros abiertos con doble clic".
- [ ] Windows: desinstalar limpia (los datos de usuario se conservan o no segun lo esperado).
- [ ] Linux: AppImage y `.deb` arrancan, motor `rust`.

## 2. Correo real (solo en tu equipo; nada se sube)
- [ ] Un `.pst` real grande (varios GB): importa con barra de progreso, se puede cancelar, memoria razonable.
- [ ] Un PST con **mensajes adjuntos (.msg/.eml dentro de un mensaje)**: aparecen como `.eml` adjunto y se abren. (Ruta aun no verificada con un fichero real.)
- [ ] Un `.mbox` de Google Takeout: etiquetas de Gmail, no leidos, conversaciones.
- [ ] `.msg` sueltos y `winmail.dat`: cuerpo, adjuntos, acentos, fechas.
- [ ] Una carpeta con muchos `.eml`.
- [ ] Fechas, acentos y caracteres no latinos correctos; ningun mensaje con fecha "de hoy" inventada.
- [ ] Cuerpo HTML: imagenes remotas bloqueadas por defecto; "Mostrar en este mensaje" funciona.

## 3. Uso diario (varios dias)
- [ ] Busqueda: texto libre y operadores (`de:`, `para:`, `asunto:`, `adjunto:`, `carpeta:`, `etiqueta:`, `antes:`, `despues:`, `tiene:adjunto`, `es:noleido`, exclusion con `-`). Anotar lo lento.
- [ ] Etiquetas propias: poner, quitar, buscar, aparecen en la barra lateral.
- [ ] Abrir sin guardar: el origen temporal desaparece al cerrar; uno ya guardado nunca se borra.
- [ ] Exportar resultados a `.eml`: se abren en otro programa y conservan asunto y adjuntos.
- [ ] Imprimir, exportar a PDF, guardar como `.eml`, guardar adjuntos.
- [ ] Responder/Reenviar: solo abren el programa de correo con el borrador; **no se envia nada**. Probar el pegado de la cita en Gmail/Outlook reales.
- [ ] Tema claro/oscuro/automatico, escalado de texto, ventana estrecha, ingles.

## 4. Cuentas IMAP (guia en `docs/CUENTAS.md`)
- [ ] Gmail con OAuth (o contrasena de aplicacion): sincroniza, solo lectura (no cambia leidos/no leidos en el servidor).
- [ ] Outlook / Microsoft 365 con OAuth.
- [ ] Segunda sincronizacion: solo baja lo nuevo.
- [ ] Credenciales cifradas con el llavero; sin llavero solo duran la sesion.

## 5. Actualizador
- [ ] Desde una version anterior, Ajustes > Actualizaciones encuentra la nueva, descarga, comprueba el hash e instala (setup de Windows y AppImage).
- [ ] .deb y portable de Windows abren la pagina de descarga.

## 6. Accesibilidad
- [ ] Orca (Linux) o NVDA (Windows): regiones, arbol, lista, dialogos y anuncios de estado.
- [ ] Solo teclado: todo accesible (F1 muestra los atajos). Alto contraste de Windows.

## 7. Rendimiento
- [ ] Biblioteca de cientos de miles de mensajes: lista fluida; las busquedas con operadores (`de:`, `asunto:`) tardan unos 3 s con 300.000 mensajes (optimizacion pendiente si molesta).

## Al terminar
Pasar los fallos a `docs/RETOMAR.md` seccion 6 y retomar el desarrollo con `docs/PLAN-SPRINTS.md`.
