# ESTADO del proyecto — WolfMail

## Estado actual
**WolfMail v0.8.3** publicada (2026-12-02) en https://github.com/TheWolf1724/WolfMail_Reader. Lector de correo de solo lectura (Electron + React + TypeScript) con actualizador automatico. Suite verde: vitest 44, e2e 24, xss.

## Siguiente paso
Leer **`docs/RETOMAR.md`**: puesta en marcha, proceso de publicacion, pendiente, ideas aceptadas y descartadas. Despues, lo pendiente que necesita entorno real: cita en Gmail, IMAP/OAuth con cuentas, `.exe` en Windows real, lector de pantalla.

## Decisiones recientes
- 2026-12-01: fuses de Electron; `grantFileProtocolExtraPrivileges` debe ser `true` (con `false` el paquete queda en blanco). Prueba obligatoria del paquete real: `scripts/smoke-pkg.mjs`.
- 2026-12-01: actualizador con electron-updater sobre el feed publico de GitHub; no hay token.
- Nunca se envia correo; en pruebas nunca se abre `mailto` (`WOLFMAIL_NO_OPEN`).

Bitacora detallada: `docs/memoria/estado.md`.
