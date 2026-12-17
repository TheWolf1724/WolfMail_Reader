// Prueba diferencial: el nucleo Rust (wm_dump) debe leer igual que el parser TypeScript.
// Se omite si el binario no esta compilado (cd rust && cargo build --release -p wolfmail-core).
import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseFile } from '../src/core/parse'
import { copyFileSync } from 'node:fs'

const BIN = join(__dirname, '..', 'rust', 'target', 'release', 'wm_dump')
const dir = mkdtempSync(join(tmpdir(), 'wm-diff-'))

const att = (name: string, extra = '') => `--B\r\nContent-Type: application/pdf; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\n${extra}Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n`
const base = (h: string, body: string) => `Message-ID: <m@x>\r\nFrom: Ana <ana@example.com>\r\nTo: luis@example.com\r\nDate: Tue, 03 Mar 2020 11:00:00 +0100\r\nMIME-Version: 1.0\r\n${h}\r\n\r\n${body}`
const CASES: Record<string, string> = {
  'texto.eml': base('Subject: Hola\r\nContent-Type: text/plain; charset=utf-8', 'Cuerpo simple\r\n'),
  'acentos.eml': 'From: =?UTF-8?Q?Jos=C3=A9_Mu=C3=B1oz?= <jose@example.com>\r\nTo: "Pérez, Ana" <ana@x.com>, b@x.com\r\nCc: c@x.com\r\nSubject: =?UTF-8?Q?Presupuesto_a=C3=B1o?=\r\nDate: Tue, 03 Mar 2020 11:00:00 +0100\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nSe\xC3\xB1or =C3=B1and=C3=BA\r\n'.replace('\xC3\xB1', 'ñ'),
  'html.eml': base('Subject: Solo html\r\nContent-Type: text/html; charset=utf-8', '<p>Hola <b>mundo</b></p><style>x{}</style>'),
  'alternativo.eml': base('Subject: Alt\r\nContent-Type: multipart/alternative; boundary="B"', '--B\r\nContent-Type: text/plain\r\n\r\nplano\r\n--B\r\nContent-Type: text/html\r\n\r\n<p>rico</p>\r\n--B--\r\n'),
  'adjuntos.eml': base('Subject: Adj\r\nContent-Type: multipart/mixed; boundary="B"', '--B\r\nContent-Type: text/plain\r\n\r\ncuerpo\r\n' + att('doc.pdf') + att('otro.pdf') + '--B--\r\n'),
  'inline.eml': base('Subject: Img\r\nContent-Type: multipart/related; boundary="B"', '--B\r\nContent-Type: text/html\r\n\r\n<img src="cid:logo@x">\r\n--B\r\nContent-Type: image/png; name="logo.png"\r\nContent-ID: <logo@x>\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--B--\r\n'),
  'refs.eml': base('Subject: RE: hilo\r\nIn-Reply-To: <A@x>\r\nReferences: <R1@x> <R2@x>\r\nContent-Type: text/plain', 'x\r\n'),
  'fecha-mala.eml': 'From: a@b.c\r\nSubject: s\r\nDate: garbage\r\nContent-Type: text/plain\r\n\r\nx\r\n',
  'grupo.eml': 'From: a@b.c\r\nTo: Equipo: x@y.com, z@y.com;\r\nSubject: g\r\nContent-Type: text/plain\r\n\r\nx\r\n',
  'latin1.eml': 'From: a@b.c\r\nSubject: l\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: 8bit\r\n\r\ncaf\xE9 ma\xF1ana\r\n'
}
const MBOX = `From a@b.c Mon Jan  1 10:00:00 2024\nMessage-ID: <1@x>\nFrom: a@b.c\nSubject: uno\nDate: Mon, 1 Jan 2024 10:00:00 +0000\nX-Gmail-Labels: Recibidos,Clientes\n\nhola\n>From aqui\n\nFrom d@e.f Mon Jan  1 11:00:00 2024\nMessage-ID: <2@x>\nFrom: d@e.f\nSubject: dos\nStatus: O\nDate: Mon, 1 Jan 2024 11:00:00 +0000\n\nadios\n\nFrom g@h.i Mon Jan  1 12:00:00 2024\nFrom: g@h.i\nSubject: tres\nX-Gmail-Labels: Enviados,Unread\n\nx\n`

const run = (p: string): Record<string, unknown>[] => execFileSync(BIN, [p], { maxBuffer: 1 << 28 }).toString().trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))

async function ts(p: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  for await (const m of parseFile(p, { defaultFolder: 'x' })) out.push(m as unknown as Record<string, unknown>)
  return out
}

const norm = (m: Record<string, any>) => ({
  messageId: m.messageId ?? null,
  inReplyTo: m.inReplyTo ?? null,
  references: m.references,
  subject: m.subject,
  from: m.from, to: m.to, cc: m.cc, bcc: m.bcc,
  date: m.date,
  text: String(m.text).replace(/\s+/g, ' ').trim(),
  html: m.html === null ? null : String(m.html).replace(/\s+/g, ' ').trim(),
  attachments: m.attachments.map((a: any) => ({ name: a.name, mime: a.mime, size: a.size, cid: a.cid, inline: a.inline })).sort((a: any, b: any) => a.name.localeCompare(b.name)),
  folder: m.folder, labels: m.labels, unread: m.unread
})

const tAttr = (level: number, id: number, data: Buffer): Buffer => {
  const h = Buffer.alloc(9); h[0] = level; h.writeUInt32LE(id, 1); h.writeUInt32LE(data.length, 5)
  return Buffer.concat([h, data, Buffer.alloc(2)])
}
const tnef = (files: [string, string][]): Buffer => {
  const head = Buffer.alloc(6); head.writeUInt32LE(0x223e9f78, 0)
  return Buffer.concat([head, ...files.flatMap(([n, d]) => [tAttr(2, 0x00069002, Buffer.alloc(14)), tAttr(2, 0x00018010, Buffer.from(n + '\0')), tAttr(2, 0x0006800f, Buffer.from(d))])])
}
const withTnef = (data: Buffer): string => `From: a@x.com\r\nTo: b@x.com\r\nSubject: t\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\ncuerpo\r\n--B\r\nContent-Type: application/ms-tnef; name="winmail.dat"\r\nContent-Transfer-Encoding: base64\r\n\r\n${data.toString('base64').replace(/(.{76})/g, '$1\r\n')}\r\n--B--\r\n`
CASES['tnef.eml'] = withTnef(tnef([['informe.txt', 'hola'], ['datos.csv', 'a,b']]))
CASES['tnef-malo.eml'] = withTnef(Buffer.from('basura que no es tnef'))
const PSTDIR = join(__dirname, '..', 'node_modules', 'pst-extractor', 'example', 'testdata')
const PSTS = ['enron.pst', 'pstextractortest@outlook.com.ost', 'pstextractortestpdf@outlook.com.ost']
const key = (m: any): string => `${m.folder}|${m.subject}|${m.date}|${m.messageId}|${m.text.length}`
const MSGS = ['test.msg', 'unicode.msg']
describe.skipIf(!existsSync(BIN))('nucleo Rust = nucleo TypeScript', () => {
  for (const f of PSTS) {
    it(f, async () => {
      const p = join(PSTDIR, f)
      const a = (await ts(p)).map(norm).sort((x, y) => key(x).localeCompare(key(y)))
      const b = run(p).map(norm).sort((x, y) => key(x).localeCompare(key(y)))
      expect(b.length).toBe(a.length)
      if (f === 'enron.pst') {
        // Diferencia justificada: pst-extractor parte la direccion Lotus Notes en los espacios ("Enron Global Technology@ENRON"); Rust conserva el valor completo.
        const bad = a.filter((m, i) => !(m.from?.name === b[i].from?.name && m.from?.email === b[i].from?.email)).length
        expect(bad).toBeLessThanOrEqual(2)
        expect(b.map((m) => ({ ...m, from: null }))).toEqual(a.map((m) => ({ ...m, from: null })))
        return
      }
      expect(b).toEqual(a)
    })
  }

  for (const f of MSGS) {
    it(f, async () => {
      const p = join(dir, f)
      copyFileSync(join(__dirname, 'fixtures', f), p)
      const strip = (m: any) => ({ ...norm(m), attachments: norm(m).attachments.map((a: any) => (a.mime === 'application/vnd.ms-outlook' ? { ...a, size: 0 } : a)) })
      expect((run(p)).map(strip)).toEqual((await ts(p)).map(strip))
    })
  }

  mkdirSync(dir, { recursive: true })
  for (const [name, raw] of Object.entries({ ...CASES, 'buzon.mbox': MBOX })) {
    it(name, async () => {
      const p = join(dir, name)
      writeFileSync(p, Buffer.from(raw, 'latin1').toString('latin1') === raw && name === 'latin1.eml' ? Buffer.from(raw, 'latin1') : raw)
      const a = (await ts(p)).map(norm)
      const b = run(p).map(norm)
      expect(b).toEqual(a)
    })
  }
})
