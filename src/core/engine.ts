// Motor de la biblioteca: modulo nativo Rust (rapido) con respaldo automatico al nucleo TypeScript.
// WOLFMAIL_ENGINE=ts fuerza TypeScript; =rust exige el nativo (error si no carga).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { NATIVE_HASHES } from './native-hashes'
import { Library } from './library'
import type { FolderInfo, ImportProgress, ListFilter, MessageFull, MessageRow, SourceInfo } from './types'

/** Version del contrato con `rust/wolfmail-node` (api_version). */
export const NATIVE_API = 1

/** Lo que el proceso principal necesita de una biblioteca (la implementan `Library` y el modulo nativo). */
export interface LibraryApi {
  stats(): { sources: number; messages: number }
  listSources(): SourceInfo[]
  listFolders(sourceId: number): FolderInfo[]
  count(f: ListFilter): number
  list(f: ListFilter, offset: number, limit: number): MessageRow[]
  getMessage(id: number): MessageFull | null
  getThread(threadId: string): MessageFull[]
  markRead(id: number, read: boolean): void
  addUserLabel(id: number, label: string): boolean
  removeUserLabel(id: number, label: string): void
  listUserLabels(): { label: string; count: number }[]
  removeSource(id: number): void
  markTemporary(sourceId: number): void
  purgeTemporary(): number
  compact(): number
  readAttachment(id: number): { info: { id: number; messageId: number; name: string; mime: string; size: number; cid: string | null; inline: boolean }; data: Buffer } | null
  close(): void
}

export interface NativeModule {
  NativeLibrary: new (dir: string) => LibraryApi
  apiVersion(): number
  coreVersion(): string
  importStart(dir: string, paths: string[], jobId: number): boolean
  importPoll(): { progress: ImportProgress; done: boolean } | null
  importCancel(): void
}

export const nativeFileName = (): string => `wolfmail-${process.platform}-${process.arch}.node`

/** Primer fichero nativo que exista en los directorios dados. */
export function findNative(dirs: string[]): string | null {
  for (const d of dirs) {
    const p = join(d, nativeFileName())
    if (existsSync(p)) return p
  }
  return null
}

let cache: { path: string; mod: NativeModule | null; error?: string } | null = null

/** Carga y valida el modulo nativo. Devuelve `null` (y `lastNativeError`) si no se puede usar. */
export function loadNative(path: string | null | undefined): NativeModule | null {
  if (process.env.WOLFMAIL_ENGINE === 'ts') return null
  if (!path) return null
  if (cache?.path === path) return cache.mod
  try {
    // En el paquete, el .node (fuera del asar) debe coincidir con el hash fijado al compilar (dentro del asar, con su integridad).
    const want = NATIVE_HASHES[basename(path)]
    if (want && createHash('sha256').update(readFileSync(path)).digest('hex') !== want) throw new Error('el modulo nativo no coincide con el hash esperado')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(path) as NativeModule
    if (mod.apiVersion?.() !== NATIVE_API) throw new Error(`version de API incompatible (${mod.apiVersion?.()} != ${NATIVE_API})`)
    cache = { path, mod }
    return mod
  } catch (e) {
    cache = { path, mod: null, error: (e as Error).message }
    if (process.env.WOLFMAIL_ENGINE === 'rust') throw e
    return null
  }
}

export const lastNativeError = (): string | undefined => cache?.error

export interface Opened { lib: LibraryApi; engine: 'rust' | 'ts' }

/** Abre la biblioteca con el motor mejor disponible. */
export function openLibrary(dir: string, nativePath?: string | null): Opened {
  const mod = loadNative(nativePath)
  if (mod) {
    try { return { lib: new mod.NativeLibrary(dir), engine: 'rust' } } catch (e) {
      if (process.env.WOLFMAIL_ENGINE === 'rust') throw e
      cache = { path: nativePath ?? '', mod: null, error: (e as Error).message }
    }
  }
  return { lib: new Library(dir) as unknown as LibraryApi, engine: 'ts' }
}
