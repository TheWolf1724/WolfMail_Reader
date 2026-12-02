---
name: estado-wolfmail
description: Estado de WolfMail y punto de RETOMAR
metadata:
  type: project
---

Ultima actualizacion: 2026-11-25 (v0.4.0 publicada; releases en GitHub: 0.4.0 y 0.3.3). **RETOMAR** desde "Pendiente".

## Hecho (v0.3.0 barra de acciones y revision de codigo; v0.2.0: imprimir y responder via mailto; repo https://github.com/TheWolf1724/WolfMail_Reader, releases con max. 2 versiones por sistema)
## Hecho (v0.1.0)
- Nucleo probado (vitest): lectores eml/emlx/mbox(Gmail Takeout)/msg(+RTF)/pst/ost, biblioteca SQLite+FTS5, hilos, busqueda con operadores, IMAP de solo lectura, OAuth PKCE. Ver `docs/DISENO.md`.
- App Electron: 3 paneles, lista virtualizada, conversaciones, tema claro/oscuro, accesibilidad, ajustes, cuentas, importar por arrastre/menu, exportar PDF/.eml.
- Prueba e2e con la app real (`scripts/e2e.mjs`, 12 comprobaciones) y capturas.
- Paquetes: AppImage y .deb generados y probados en Linux; Windows NSIS + portable (ver `docs/CONSTRUCCION.md`).

## Decisiones
- Electron + `node:sqlite` (sin modulos nativos). Publicado en GitHub el 2026-11-25 a peticion del usuario (token en llavero de gh). Es un lector, NO un buzon: no enviar correo, responder/reenviar solo por mailto.
- Cuerpo del correo siempre sobre "papel" claro, incluso en tema oscuro.

## Pendiente
- Probar la cita con formato (Ctrl+V) en el Gmail real del usuario; si Gmail no acepta bien el pegado, valorar abrir Gmail compose o .eml con X-Unsent para Outlook.
- El borrador que crea Gmail al responder es del programa de correo, no de WolfMail.
- AppImage requiere libfuse2 o APPIMAGE_EXTRACT_AND_RUN=1.
- Verificar IMAP/OAuth con cuentas reales (necesita credenciales del usuario).
- Revision de accesibilidad con lector de pantalla real.
- Firma de codigo de los .exe (requiere certificado de pago): hoy sin firmar.
- Ideas: .olm, etiquetas locales.


## 2026-12-01 (0.7.1)
Rondas de auditoria de seguridad y 2 de bugs con agentes: arreglado casi todo. Pendiente aceptado: lista de rutas autorizadas en startImport (solo explotable con renderer comprometido), limites de tamano en mbox por mensaje, firmar .exe (de pago), probar IMAP/OAuth real, pegar la cita en Gmail real.

## 2026-12-02 (0.8.3)
Publicadas 0.8.3 y 0.8.2. Actualizador con electron-updater (repo publico, sin token), prueba del paquete real (scripts/smoke-pkg.mjs), fuses corregidos (grantFileProtocolExtraPrivileges debe ser true). Tres rondas de revision con agentes aplicadas. Pendiente aceptado: lista de rutas autorizadas en startImport, titles en filas truncadas de la lista, iframe que recibe drops, probar .exe en Windows real, IMAP/OAuth reales, cita en Gmail real, lector de pantalla, firma de codigo.
