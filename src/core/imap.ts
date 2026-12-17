// Sincronizacion de solo lectura por IMAP (Gmail, Outlook y servidores genericos).
// Nunca se modifican ni se borran mensajes en el servidor: los buzones se abren en modo lectura.
import { ImapFlow, type ListResponse } from 'imapflow'
import type { Library } from './library'
import type { ImportProgress, SourceKind } from './types'
import { parseRfc822 } from './parse/common'

/** Donde guarda la sincronizacion lo que descarga: el nucleo TypeScript o el modulo nativo (mismo esquema). */
export interface ImapSink<P = unknown> {
  addSource(kind: SourceKind, name: string, path: string | null): number
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void
  /** Convierte un mensaje en bruto en algo guardable (puede ser asincrono). */
  prepare(raw: Buffer, folder: string, unread: boolean): Promise<P>
  add(sourceId: number, p: P): 'added' | 'duplicate'
  transaction<T>(fn: () => T): T
}

/** Sumidero sobre la biblioteca TypeScript. */
export function tsSink(lib: Library): ImapSink<Awaited<ReturnType<typeof parseRfc822>>> {
  return {
    addSource: (k, n, p) => lib.addSource(k, n, p),
    getMeta: (key) => { const r = lib.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined; return r ? r.value : null },
    setMeta: (key, v) => { lib.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, v) },
    prepare: (raw, folder, unread) => parseRfc822(raw, { defaultFolder: folder }, { unread, folder }),
    add: (id, m) => lib.addMessage(id, m).status,
    transaction: (fn) => lib.transaction(fn)
  }
}

/** Metodos del modulo nativo que usa la sincronizacion (ver `rust/wolfmail-node`). */
export interface NativeSyncLib {
  addSource(kind: string, name: string, path: string | null): number
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void
  begin(): void
  commit(): void
  rollback(): void
  addRaw(sourceId: number, raw: Buffer, folder: string, unread: boolean): { status: 'added' | 'duplicate'; id: number }
}

/** Sumidero sobre el modulo nativo: el mensaje se lee y guarda en Rust. */
export function nativeSink(lib: NativeSyncLib): ImapSink<{ raw: Buffer; folder: string; unread: boolean }> {
  return {
    addSource: (k, n, p) => lib.addSource(k, n, p),
    getMeta: (key) => lib.getMeta(key),
    setMeta: (key, v) => lib.setMeta(key, v),
    prepare: async (raw, folder, unread) => ({ raw, folder, unread }),
    add: (id, p) => lib.addRaw(id, p.raw, p.folder, p.unread).status,
    transaction: (fn) => {
      lib.begin()
      try { const r = fn(); lib.commit(); return r } catch (e) { try { lib.rollback() } catch { /* ya revertida */ } throw e }
    }
  }
}

export interface ImapAccount {
  id: string
  label: string
  host: string
  port: number
  secure: boolean
  user: string
  auth: { kind: 'password'; password: string } | { kind: 'oauth'; accessToken: string }
}

export interface SyncOptions {
  jobId?: number
  signal?: AbortSignal
  onProgress?: (p: ImportProgress) => void
  /** Maximo de mensajes por carpeta en esta pasada (0 = sin limite). */
  limitPerFolder?: number
}

const SKIP_USE = new Set(['\\Flagged', '\\Important'])
const BATCH = 40

function metaKey(accountId: string, folder: string): string {
  return `imap:${accountId}:${folder}`
}

function getMeta(sink: ImapSink<never>, key: string): { validity: string; lastUid: number } | null {
  const v = sink.getMeta(key)
  return v ? JSON.parse(v) : null
}

function setMeta(sink: ImapSink<never>, key: string, v: { validity: string; lastUid: number }): void {
  sink.setMeta(key, JSON.stringify(v))
}

export function orderMailboxes(list: Pick<ListResponse, 'path' | 'flags' | 'specialUse'>[]): typeof list {
  const usable = list.filter((m) => !m.flags?.has('\\Noselect') && !m.flags?.has('\\NonExistent') && !(m.specialUse && SKIP_USE.has(m.specialUse)))
  // "Todos" va al final: asi cada mensaje conserva primero su carpeta mas especifica.
  return [...usable].sort((a, b) => Number(a.specialUse === '\\All') - Number(b.specialUse === '\\All'))
}

export async function syncImap<P>(lib: ImapSink<P>, acc: ImapAccount, opts: SyncOptions = {}): Promise<ImportProgress> {
  const state: ImportProgress = { jobId: opts.jobId ?? 0, file: acc.label, phase: 'leyendo', processed: 0, added: 0, duplicates: 0, failed: 0 }
  const emit = (): void => opts.onProgress?.({ ...state })
  const client = new ImapFlow({
    host: acc.host, port: acc.port, secure: acc.secure, doSTARTTLS: acc.secure ? undefined : true, logger: false,
    auth: acc.auth.kind === 'oauth' ? { user: acc.user, accessToken: acc.auth.accessToken } : { user: acc.user, pass: acc.auth.password }
  })
  client.on('error', () => { /* se informa al fallar la operacion en curso */ })
  const sourceId = lib.addSource('imap', acc.label, `imap://${acc.id}`)
  const meta = lib as unknown as ImapSink<never>
  try {
    await client.connect()
    const boxes = orderMailboxes(await client.list())
    for (const box of boxes) {
      if (opts.signal?.aborted) break
      try {
      const delim = (box as { delimiter?: string }).delimiter
      const folderPath = delim && delim !== '/' ? box.path.split(delim).join('/') : box.path
      const lock = await client.getMailboxLock(box.path, { readOnly: true })
      try {
        const mb = client.mailbox
        if (!mb || typeof mb === 'boolean') continue
        const key = metaKey(acc.id, box.path)
        const prev = getMeta(meta, key)
        const validity = String(mb.uidValidity)
        let from = prev && prev.validity === validity ? prev.lastUid + 1 : 1
        if (!mb.exists) { setMeta(meta, key, { validity, lastUid: prev?.validity === validity ? prev.lastUid : 0 }); continue }
        const uids = ((await client.search({ uid: `${from}:*` }, { uid: true })) || []).filter((u) => u >= from).sort((a, b) => a - b)
        const todo = opts.limitPerFolder ? uids.slice(-opts.limitPerFolder) : uids
        state.file = `${acc.label}: ${box.path}`
        emit()
        // Si un mensaje no se puede leer, el marcador no pasa de el: se reintentara en la proxima sincronizacion.
        let stuckAt = 0
        for (let i = 0; i < todo.length; i += BATCH) {
          if (opts.signal?.aborted) break
          const chunk = todo.slice(i, i + BATCH)
          const parsed: P[] = []
          for await (const msg of client.fetch(chunk.join(','), { uid: true, source: true, flags: true }, { uid: true })) {
            try {
              if (!msg.source) { state.failed++; if (!stuckAt) stuckAt = msg.uid; continue }
              parsed.push(await lib.prepare(msg.source, folderPath, !msg.flags?.has('\\Seen')))
            } catch { state.failed++; if (!stuckAt) stuckAt = msg.uid }
            state.processed++
          }
          state.phase = 'guardando'
          lib.transaction(() => {
            for (const m of parsed) {
              try {
                const r = lib.add(sourceId, m)
                if (r === 'added') state.added++
                else state.duplicates++
              } catch { state.failed++ }
            }
          })
          state.phase = 'leyendo'
          const upTo = stuckAt ? Math.max(0, stuckAt - 1) : chunk[chunk.length - 1]
          if (!prev || prev.validity !== validity || upTo > prev.lastUid) setMeta(meta, key, { validity, lastUid: upTo })
          emit()
        }
      } finally {
        lock.release()
      }
      } catch (e) {
        if (!client.usable) throw e
        state.failed++
        state.message = `${box.path}: ${(e as Error).message}`
      }
    }
    state.phase = opts.signal?.aborted ? 'cancelado' : 'terminado'
  } catch (e) {
    state.phase = 'error'
    state.message = (e as Error).message
  } finally {
    await client.logout().catch(() => client.close())
  }
  emit()
  return { ...state }
}
