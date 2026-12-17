// Prueba diferencial de la biblioteca: importar el mismo mbox con TypeScript y con Rust debe dar los mismos datos.
import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { Library } from '../src/core/library'
import { importPaths } from '../src/core/importer'

const BIN = join(__dirname, '..', 'rust', 'target', 'release', 'wm_import')
const GEN = join(__dirname, '..', 'scripts', 'gen-mbox.mjs')

type Row = Record<string, unknown>
const all = (db: DatabaseSync, sql: string): Row[] => db.prepare(sql).all() as Row[]

/** Mensajes en forma comparable. thread_id y ids dependen del orden/azar: se compara la particion en hilos. */
function snapshot(db: DatabaseSync) {
  const msgs = all(db, `SELECT m.dedup_key, m.message_id, m.in_reply_to, m.subject_norm, m.subject, m.from_name, m.from_email, m.to_text, m.cc_text,
      m.to_json, m.cc_json, m.bcc_json, m.date, m.snippet, m.body_text, m.body_html, m.labels, m.has_attachments, m.unread, f.path AS folder, m.thread_id
    FROM messages m JOIN folders f ON f.id = m.folder_id ORDER BY m.dedup_key`)
  const threads = new Map<string, string[]>()
  for (const m of msgs) { const t = String(m.thread_id); threads.set(t, [...(threads.get(t) ?? []), String(m.dedup_key)]) }
  const partition = [...threads.values()].map((v) => v.sort().join(',')).sort()
  const atts = all(db, `SELECT m.dedup_key, a.name, a.mime, a.size, a.cid, a.inline, a.hash FROM attachments a JOIN messages m ON m.id = a.message_id ORDER BY m.dedup_key, a.name, a.hash`)
  const folders = all(db, `SELECT path, name, depth FROM folders ORDER BY path`)
  return { msgs: msgs.map(({ thread_id, ...r }) => r), partition, atts, folders }
}

describe.skipIf(!existsSync(BIN))('biblioteca Rust = biblioteca TypeScript', () => {
  it('importa igual un mbox sintetico (2000 mensajes) y contesta igual a las busquedas', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wm-difflib-'))
    const mbox = join(dir, 'Takeout.mbox')
    execFileSync('node', [GEN, mbox, '2000', '7'])
    const ts = new Library(join(dir, 'ts'))
    await importPaths(ts, [mbox])
    const out = JSON.parse(execFileSync(BIN, [join(dir, 'rs'), mbox]).toString())
    expect(out.failed).toBe(0)
    const rs = new DatabaseSync(join(dir, 'rs', 'biblioteca.db'))
    const a = snapshot(ts.db)
    const b = snapshot(rs)
    expect(b.msgs.length).toBe(a.msgs.length)
    expect(b.folders).toEqual(a.folders)
    expect(b.atts).toEqual(a.atts)
    expect(b.partition).toEqual(a.partition)
    expect(b.msgs).toEqual(a.msgs)
    // La busqueda de texto completo da los mismos resultados.
    for (const q of ['factura', 'señor', 'garantia', 'reunion obra', '"pago revision"']) {
      const sql = `SELECT COUNT(*) c FROM messages_fts WHERE messages_fts MATCH ?`
      const fa = (ts.db.prepare(sql).get(`"${q.replace(/"/g, '').split(' ')[0]}"*`) as Row).c
      const fb = (rs.prepare(sql).get(`"${q.replace(/"/g, '').split(' ')[0]}"*`) as Row).c
      expect(fb).toBe(fa)
    }
    ts.close(); rs.close()
  }, 120_000)
})
