// Prueba del modulo nativo a traves de la misma API que usa la app (engine.ts).
import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findNative, loadNative, openLibrary } from '../src/core/engine'
import { Library } from '../src/core/library'
import { importPaths } from '../src/core/importer'

const NATIVE = findNative([join(__dirname, '..', 'native')])
const mk = (id: string, subj: string, extra = '', body = 'hola mundo factura') =>
  `Message-ID: <${id}>\r\nFrom: Ana Perez <ana@example.com>\r\nTo: Luis <luis@example.com>\r\nSubject: ${subj}\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n${extra}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`

describe.skipIf(!NATIVE || !existsSync(NATIVE))('motor nativo Rust', () => {
  it('importa, lista, busca y lee adjuntos con la API de la app', async () => {
    const mod = loadNative(NATIVE)!
    expect(mod).toBeTruthy()
    const dir = mkdtempSync(join(tmpdir(), 'wm-native-'))
    const inbox = join(dir, 'entrada'); mkdirSync(inbox)
    writeFileSync(join(inbox, '1.eml'), mk('a@x', 'Presupuesto año'))
    writeFileSync(join(inbox, '2.eml'), mk('b@x', 'RE: Presupuesto año', 'In-Reply-To: <a@x>\r\nReferences: <a@x>\r\n', 'respuesta'))
    expect(mod.importStart(join(dir, 'lib'), [inbox], 7)).toBe(true)
    let st = mod.importPoll()
    for (let i = 0; i < 200 && !st?.done; i++) { await new Promise((r) => setTimeout(r, 25)); st = mod.importPoll() }
    expect(st?.done).toBe(true)
    expect(st?.progress).toMatchObject({ jobId: 7, phase: 'terminado', added: 2, failed: 0 })

    const { lib, engine } = openLibrary(join(dir, 'lib'), NATIVE)
    expect(engine).toBe('rust')
    expect(lib.stats()).toEqual({ sources: 1, messages: 2 })
    // los numeros de JS llegan como flotantes: el filtro debe aceptarlos
    const src = lib.listSources()[0]
    expect(src.messageCount).toBe(2)
    const f = { sourceId: src.id, grouped: true, query: 'presupuesto', sort: 'date-desc' as const }
    expect(lib.count(f)).toBe(1)
    const rows = lib.list(f, 0, 50)
    expect(rows).toHaveLength(1)
    expect(rows[0].threadCount).toBe(2)
    const m = lib.getMessage(rows[0].id)!
    expect(m.subject).toContain('Presupuesto')
    expect(lib.getThread(rows[0].threadId)).toHaveLength(2)
    expect(lib.listFolders(src.id).length).toBeGreaterThan(0)
    lib.markRead(rows[0].id, false)
    expect(lib.count({ unreadOnly: true })).toBe(1)
    expect(lib.readAttachment(99999)).toBeNull()
    lib.removeSource(src.id)
    expect(lib.stats().messages).toBe(0)
    lib.close()
  })
  it('una segunda importacion simultanea se rechaza y cancelar funciona', async () => {
    const mod = loadNative(NATIVE)!
    const dir = mkdtempSync(join(tmpdir(), 'wm-native2-'))
    mkdirSync(join(dir, 'e'))
    for (let i = 0; i < 300; i++) writeFileSync(join(dir, 'e', `${i}.eml`), mk(`m${i}@x`, `Asunto ${i}`))
    expect(mod.importStart(join(dir, 'lib'), [join(dir, 'e')], 1)).toBe(true)
    expect(mod.importStart(join(dir, 'lib'), [join(dir, 'e')], 2)).toBe(false)
    mod.importCancel()
    let st = mod.importPoll()
    for (let i = 0; i < 200 && !st?.done; i++) { await new Promise((r) => setTimeout(r, 25)); st = mod.importPoll() }
    expect(st?.done).toBe(true)
    expect(['cancelado', 'terminado']).toContain(st?.progress.phase)
  })
  it('una biblioteca creada por TypeScript se abre con Rust y al reves (migracion sin perder correo)', async () => {
    const mod = loadNative(NATIVE)!
    const dir = mkdtempSync(join(tmpdir(), 'wm-compat-'))
    const inbox = join(dir, 'entrada'); mkdirSync(inbox)
    writeFileSync(join(inbox, '1.eml'), mk('t1@x', 'Creado por TypeScript'))
    writeFileSync(join(inbox, '2.eml'), mk('t2@x', 'RE: Creado por TypeScript', 'In-Reply-To: <t1@x>\r\nReferences: <t1@x>\r\n', 'segundo'))
    const ts = new Library(join(dir, 'lib'))
    await importPaths(ts, [inbox])
    ts.close()
    // Rust lee lo que escribio TypeScript, busca y anade mas correo en la misma base.
    const { lib } = openLibrary(join(dir, 'lib'), NATIVE)
    expect(lib.stats().messages).toBe(2)
    expect(lib.count({ query: 'typescript', grouped: true })).toBe(1)
    expect(lib.list({ grouped: true }, 0, 10)[0].threadCount).toBe(2)
    lib.close()
    writeFileSync(join(inbox, '3.eml'), mk('t3@x', 'Anadido por Rust', 'In-Reply-To: <t2@x>\r\nReferences: <t1@x> <t2@x>\r\n', 'tercero'))
    expect(mod.importStart(join(dir, 'lib'), [inbox], 1)).toBe(true)
    let st = mod.importPoll()
    for (let i = 0; i < 200 && !st?.done; i++) { await new Promise((r) => setTimeout(r, 25)); st = mod.importPoll() }
    expect(st?.progress).toMatchObject({ added: 1, duplicates: 2 }) // los dos anteriores se reconocen como ya importados
    // TypeScript vuelve a abrir la base escrita por Rust: el hilo sigue unido y la busqueda funciona.
    const back = new Library(join(dir, 'lib'))
    expect(back.stats().messages).toBe(3)
    expect(back.count({ grouped: true })).toBe(1)
    expect(back.count({ query: 'rust' })).toBe(1)
    back.close()
  })
})
