// Proceso auxiliar: importa ficheros y sincroniza cuentas sin bloquear la interfaz.
import { Library } from '../core/library'
import { importPaths } from '../core/importer'
import { loadNative } from '../core/engine'
import { syncImap, type ImapAccount } from '../core/imap'
import type { ImportProgress } from '../core/types'

type Msg =
  | { type: 'import'; jobId: number; dir: string; paths: string[]; nativePath?: string | null }
  | { type: 'sync'; jobId: number; dir: string; account: ImapAccount; nativePath?: string | null }
  | { type: 'cancel' }

const port = (process as unknown as { parentPort: { on(e: 'message', cb: (m: { data: Msg }) => void): void; postMessage(m: unknown): void } }).parentPort
let ac: AbortController | null = null
let loadNativeCancel: (() => void) | null = null
const send = (p: ImportProgress): void => port.postMessage({ type: 'progress', progress: p })

/** Importacion con el motor Rust: se lanza en un hilo nativo y se sondea el progreso. */
async function nativeImport(mod: NonNullable<ReturnType<typeof loadNative>>, dir: string, paths: string[], jobId: number): Promise<ImportProgress> {
  if (!mod.importStart(dir, paths, jobId)) throw new Error('Ya hay una importacion en curso')
  let last: ImportProgress | null = null
  for (;;) {
    const st = mod.importPoll()
    if (st) { last = st.progress; if (!st.done) send(st.progress) }
    if (st?.done) return st.progress
    if (ac?.signal.aborted) mod.importCancel()
    await new Promise((r) => setTimeout(r, 120))
    if (!st && last) return last
  }
}

port.on('message', async ({ data }) => {
  if (data.type === 'cancel') { ac?.abort(); loadNativeCancel?.(); return }
  ac = new AbortController()
  let lib: Library | null = null
  try {
    const mod = data.type === 'import' ? loadNative(data.nativePath) : null
    if (mod) loadNativeCancel = () => mod.importCancel()
    let r: ImportProgress
    if (data.type === 'import' && mod) r = await nativeImport(mod, data.dir, data.paths, data.jobId)
    else {
      lib = new Library(data.dir)
      r = data.type === 'import'
        ? await importPaths(lib, data.paths, { jobId: data.jobId, signal: ac.signal, onProgress: send })
        : await syncImap(lib, data.account, { jobId: data.jobId, signal: ac.signal, onProgress: send })
    }
    port.postMessage({ type: 'done', result: r })
  } catch (e) {
    port.postMessage({ type: 'done', result: { jobId: data.jobId, file: '', phase: 'error', processed: 0, added: 0, duplicates: 0, failed: 1, message: (e as Error).message } })
  } finally {
    try { lib?.close() } catch { /* nada */ }
    ac = null
    loadNativeCancel = null
  }
})
