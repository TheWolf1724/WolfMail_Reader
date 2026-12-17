// La sincronizacion IMAP guarda igual por el nucleo TypeScript que por el modulo nativo (sin red: se alimentan mensajes en bruto).
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Library } from '../src/core/library'
import { findNative, loadNative } from '../src/core/engine'
import { nativeSink, tsSink, type ImapSink, type NativeSyncLib } from '../src/core/imap'

const NATIVE = findNative([join(__dirname, '..', 'native')])
const raw = (id: string, subj: string, extra = '', body = 'cuerpo del mensaje') => Buffer.from(
  `Message-ID: <${id}>\r\nFrom: Ana <ana@example.com>\r\nTo: luis@example.com\r\nSubject: ${subj}\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n${extra}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`)

async function feed<P>(sink: ImapSink<P>): Promise<string[]> {
  const src = sink.addSource('imap', 'Cuenta', 'imap://acc1')
  expect(sink.addSource('imap', 'Cuenta', 'imap://acc1')).toBe(src) // misma cuenta = mismo origen
  sink.setMeta('imap:acc1:INBOX', JSON.stringify({ validity: '1', lastUid: 5 }))
  expect(JSON.parse(sink.getMeta('imap:acc1:INBOX')!)).toEqual({ validity: '1', lastUid: 5 })
  expect(sink.getMeta('no-existe')).toBeNull()
  const msgs = [raw('a@x', 'Plan'), raw('b@x', 'RE: Plan', 'In-Reply-To: <a@x>\r\n', 'respuesta'), raw('a@x', 'Plan')]
  const prepared = await Promise.all(msgs.map((m, i) => sink.prepare(m, 'INBOX/Clientes', i === 0)))
  const out: string[] = []
  sink.transaction(() => { for (const p of prepared) out.push(sink.add(src, p)) })
  return out
}

const rows = (db: DatabaseSync) => db.prepare(`SELECT m.dedup_key, m.subject, m.from_email, m.date, m.body_text, m.unread, f.path folder FROM messages m JOIN folders f ON f.id = m.folder_id ORDER BY m.dedup_key`).all()

describe.skipIf(!NATIVE)('sumideros de IMAP', () => {
  it('TypeScript y nativo guardan lo mismo y detectan duplicados', async () => {
    const d = mkdtempSync(join(tmpdir(), 'wm-sink-'))
    const ts = new Library(join(d, 'ts'))
    const a = await feed(tsSink(ts))
    const mod = loadNative(NATIVE)!
    const nl = new mod.NativeLibrary(join(d, 'rs')) as unknown as NativeSyncLib & { close(): void }
    const b = await feed(nativeSink(nl))
    expect(b).toEqual(a)
    expect(a).toEqual(['added', 'added', 'duplicate'])
    nl.close(); ts.close()
    const rs = new DatabaseSync(join(d, 'rs', 'biblioteca.db'))
    expect(rows(rs)).toEqual(rows(new DatabaseSync(join(d, 'ts', 'biblioteca.db'))))
  })
  it('una transaccion fallida se revierte', async () => {
    const d = mkdtempSync(join(tmpdir(), 'wm-sink2-'))
    const mod = loadNative(NATIVE)!
    const nl = new mod.NativeLibrary(join(d, 'rs')) as unknown as NativeSyncLib & { close(): void }
    const sink = nativeSink(nl)
    const src = sink.addSource('imap', 'C', 'imap://x')
    const p = await sink.prepare(raw('z@x', 'Z'), 'INBOX', false)
    expect(() => sink.transaction(() => { sink.add(src, p); throw new Error('fallo') })).toThrow('fallo')
    nl.close()
    expect(rows(new DatabaseSync(join(d, 'rs', 'biblioteca.db')))).toHaveLength(0)
  })
})
