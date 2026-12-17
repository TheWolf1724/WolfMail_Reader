# Motor Rust de WolfMail

Workspace de Cargo con el nucleo de lectura (solo lectura; jamas envia correo).

| Crate | Que es |
|---|---|
| `wolfmail-core` | Libreria sin UI ni red: lectores (`rfc822`, `mbox`, `msg`, `rtf`, `tnef`, `pst`), fechas, hilos, `library` (SQLite + FTS5, mismo esquema que `src/core/library.ts`), `query`, `importer` (paralelo). `#![forbid(unsafe_code)]`. |
| `wolfmail-node` | Modulo N-API (`.node`) para Electron. Mismo contrato que `Library` de TypeScript; `engine.ts` lo carga. |
| `bench-import`, `tauri-spike` | Prototipos de la fase 0 (fuera del workspace; ver `docs/MIGRACION-RUST.md`). |

## Comandos
```bash
export PATH=$HOME/.cargo/bin:$PATH
cargo test -p wolfmail-core                    # unitarias + integracion + fuzz corto (debug)
FUZZ_ITERS=40000 cargo test --release --test fuzz_lite   # campana de fuzz larga
cargo build --release                          # binarios de apoyo: wm_dump, wm_import, wm_search
npm run build:native                           # (desde la raiz) .node de Linux y Windows -> native/
```
Herramientas: `wm_dump <fichero>` (JSON por mensaje, base de las pruebas diferenciales), `wm_import <biblioteca> <ruta>...`, `wm_search <biblioteca> <consulta>`.

## Reglas
- Una regla de lectura se cambia en este crate **y** en `src/core` mientras exista el nucleo TypeScript; `tests/diff-rust*.test.ts` exige que coincidan.
- `panic = "unwind"` a proposito: el modulo vive dentro de Electron. Los lectores se llaman con `guarded()` para convertir un panico en "mensaje ilegible".
- Dependencias: `mail-parser` (RFC 822), `cfb` (MSG), `outlook-pst-ost` (PST/OST, Microsoft), `rusqlite` (SQLite empaquetado con FTS5), `rayon`, `napi`.
