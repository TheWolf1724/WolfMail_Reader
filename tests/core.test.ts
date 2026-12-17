import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library } from '../src/core/library'
import { importPaths } from '../src/core/importer'
import { parseQuery, queryToSql, tokenize } from '../src/core/query'
import { normalizeSubject, cleanMessageId } from '../src/core/threading'
import { rtfToContent } from '../src/core/parse/rtf'

const FIX = join(__dirname, 'fixtures')
const PST = join(__dirname, '..', 'node_modules', 'pst-extractor', 'example', 'testdata', 'enron.pst')
const OST = join(__dirname, '..', 'node_modules', 'pst-extractor', 'example', 'testdata', 'pstextractortest@outlook.com.ost')

let dir: string
let lib: Library
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'wolfmail-')); lib = new Library(join(dir, 'lib')) })
afterEach(() => { lib.close(); rmSync(dir, { recursive: true, force: true }) })

const eml = (id: string, subj: string, extra = '', body = 'Hola mundo') =>
  `Message-ID: <${id}>\r\nFrom: Ana Perez <ana@example.com>\r\nTo: Luis <luis@example.com>\r\nSubject: ${subj}\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n${extra}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`

describe('consulta', () => {
  it('tokeniza frases y operadores', () => {
    expect(tokenize('de:ana "hola mundo" -spam')).toEqual(['de:ana', '"hola mundo"', '-spam'])
  })
  it('interpreta operadores', () => {
    const q = parseQuery('de:ana asunto:factura despues:2020-01-01 tiene:adjunto es:noleido palabra')
    expect(q.from).toEqual(['ana'])
    expect(q.subject).toEqual(['factura'])
    expect(q.after).toBe(new Date(2020, 0, 1).getTime())
    expect(q.hasAttachment).toBe(true)
    expect(q.unread).toBe(true)
    expect(q.fts).toEqual(['"palabra"*'])
  })
  it('escapa comillas y no admite inyeccion SQL', () => {
    const s = queryToSql(parseQuery(`de:"x'; DROP TABLE messages;--" "a\\"b"`))
    expect(s.where.join(' ')).not.toContain('DROP')
    expect(s.params.length).toBeGreaterThan(0)
  })
  it('normaliza asuntos y message-id', () => {
    expect(normalizeSubject('RE: Re[2]: RV: Hola  mundo')).toBe('hola mundo')
    expect(cleanMessageId(' <ABC@x> ')).toBe('abc@x')
  })
})

describe('importacion', () => {
  it('lee eml con adjunto, imagen inline y conserva acentos', async () => {
    const p = join(dir, 'a.eml')
    const raw = [
      'Message-ID: <m1@x>', 'From: =?UTF-8?Q?Jos=C3=A9_Mu=C3=B1oz?= <jose@example.com>', 'To: luis@example.com',
      'Subject: =?UTF-8?Q?Presupuesto_a=C3=B1o?=', 'Date: Tue, 03 Mar 2020 11:00:00 +0100', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/html; charset=utf-8', '',
      '<p>Hola <b>mundo</b></p><img src="cid:logo@x">', '--B',
      'Content-Type: image/png; name="logo.png"', 'Content-ID: <logo@x>', 'Content-Disposition: inline; filename="logo.png"', 'Content-Transfer-Encoding: base64', '', 'iVBORw0KGgo=', '--B',
      'Content-Type: application/pdf; name="doc.pdf"', 'Content-Disposition: attachment; filename="doc.pdf"', 'Content-Transfer-Encoding: base64', '', 'JVBERi0xLjQK', '--B--', ''
    ].join('\r\n')
    writeFileSync(p, raw)
    const r = await importPaths(lib, [p])
    expect(r.added).toBe(1)
    const list = lib.list({}, 0, 10)
    expect(list[0].subject).toBe('Presupuesto año')
    expect(list[0].fromName).toBe('José Muñoz')
    expect(list[0].hasAttachments).toBe(true)
    const m = lib.getMessage(list[0].id)!
    expect(m.attachments.map((a) => a.name).sort()).toEqual(['doc.pdf', 'logo.png'])
    expect(m.attachments.find((a) => a.name === 'logo.png')!.cid).toBe('logo@x')
    const data = lib.readAttachment(m.attachments.find((a) => a.name === 'doc.pdf')!.id)!
    expect(data.data.toString('latin1')).toBe('%PDF-1.4\n')
  })

  it('lee mbox estilo Gmail con etiquetas, deshace ">From" y agrupa hilos', async () => {
    const p = join(dir, 'Takeout.mbox')
    const m1 = eml('a@x', 'Reunion', 'X-Gmail-Labels: Recibidos,Importante,Clientes\r\n', 'Hola\r\n>From aqui con escape\r\nfin')
    const m2 = eml('b@x', 'Re: Reunion', 'In-Reply-To: <a@x>\r\nReferences: <a@x>\r\nX-Gmail-Labels: Enviados,Clientes\r\n', 'Respuesta')
    writeFileSync(p, `From 1@xxx Mon Mar  2 10:00:00 +0000 2020\n${m1.replace(/\r\n/g, '\n')}\nFrom 2@xxx Mon Mar  2 11:00:00 +0000 2020\n${m2.replace(/\r\n/g, '\n')}\n`)
    const r = await importPaths(lib, [p])
    expect(r.added).toBe(2)
    const rows = lib.list({ grouped: true }, 0, 10)
    expect(rows).toHaveLength(1)
    expect(rows[0].threadCount).toBe(2)
    const thread = lib.getThread(rows[0].threadId)
    expect(thread).toHaveLength(2)
    expect(thread[0].text).toContain('From aqui con escape')
    expect(thread[0].labels).toContain('Clientes')
    expect(lib.listFolders(1).map((f) => f.path)).toContain('Takeout/Recibidos')
    expect(lib.count({ query: 'etiqueta:clientes' })).toBe(2)
  })

  it('no une hilos de asunto generico entre desconocidos', async () => {
    const p = join(dir, 'Hilos.mbox')
    const m1 = eml('ana@x', 'Factura', '', 'uno')
    const m2 = eml('luis@z', 'Re: Factura', '', 'dos').replace('ana@example.com', 'pepe@otro.org').replace('luis@example.com', 'eva@otro.org')
    writeFileSync(p, `From 1@xxx Mon Mar  2 10:00:00 +0000 2020\n${m1.replace(/\r\n/g, '\n')}\nFrom 2@xxx Mon Mar  2 11:00:00 +0000 2020\n${m2.replace(/\r\n/g, '\n')}\n`)
    await importPaths(lib, [p])
    expect(lib.list({ grouped: true }, 0, 10)).toHaveLength(2)
  })

  it('deduplica por Message-ID al reimportar', async () => {
    const p = join(dir, 'a.eml')
    writeFileSync(p, eml('dup@x', 'Uno'))
    await importPaths(lib, [p])
    const r = await importPaths(lib, [p])
    expect(r.added).toBe(0)
    expect(r.duplicates).toBe(1)
    expect(lib.stats().messages).toBe(1)
  })

  it('busca por texto, remitente, fecha y excluye terminos', async () => {
    const d = join(dir, 'in'); mkdirSync(d)
    writeFileSync(join(d, '1.eml'), eml('1@x', 'Factura enero', '', 'Importe pendiente de cobro'))
    writeFileSync(join(d, '2.eml'), eml('2@x', 'Vacaciones', '', 'Nos vamos a la playa'))
    await importPaths(lib, [d])
    expect(lib.count({ query: 'factura' })).toBe(1)
    expect(lib.count({ query: 'cobro' })).toBe(1)
    expect(lib.count({ query: 'de:ana' })).toBe(2)
    expect(lib.count({ query: 'playa -factura' })).toBe(1)
    expect(lib.count({ query: '-playa' })).toBe(1)
    expect(lib.count({ query: 'antes:2020-01-01' })).toBe(0)
    expect(lib.count({ query: 'despues:2020-01-01' })).toBe(2)
    expect(lib.count({ query: 'facturá' })).toBe(1) // sin distinguir acentos
    expect(lib.count({ query: 'asunto:FACTURÁ' })).toBe(1) // operadores: sin acentos ni mayusculas
    expect(lib.count({ query: 'de:PÉREZ' })).toBe(2)
  })

  it('ordena y pagina', async () => {
    const d = join(dir, 'in'); mkdirSync(d)
    for (let i = 0; i < 5; i++) writeFileSync(join(d, `${i}.eml`), eml(`${i}@x`, `Asunto ${i}`).replace('02 Mar 2020 10:00:00', `0${i + 1} Mar 2020 10:00:00`))
    await importPaths(lib, [d])
    const rows = lib.list({ sort: 'date-desc' }, 0, 2)
    expect(rows.map((r) => r.subject)).toEqual(['Asunto 4', 'Asunto 3'])
    expect(lib.list({ sort: 'date-asc' }, 4, 2).map((r) => r.subject)).toEqual(['Asunto 4'])
  })
})

describe('formatos de Outlook', () => {
  it('lee .msg con adjunto y cabeceras de transporte', async () => {
    const r = await importPaths(lib, [join(FIX, 'test.msg')])
    expect(r.added).toBe(1)
    const m = lib.getMessage(lib.list({}, 0, 1)[0].id)!
    expect(m.subject).toBe('asdf')
    expect(m.fromEmail).toContain('@')
    expect(m.attachments[0].name).toMatch(/\.jpg$/)
    const a = lib.readAttachment(m.attachments[0].id)!
    expect(a.data.byteLength).toBe(122784)
    expect(a.data[0]).toBe(0xff) // firma JPEG
    expect(m.date).toBe(Date.UTC(2018, 2, 23, 16, 6, 29))
  })

  it('lee .msg Unicode sin cabeceras', async () => {
    const r = await importPaths(lib, [join(FIX, 'unicode.msg')])
    expect(r.added).toBe(1)
    expect(lib.list({}, 0, 1)[0].subject).toBe('A memo.')
  })

  it.skipIf(!existsSync(PST))('lee un PST real con jerarquia de carpetas', async () => {
    const r = await importPaths(lib, [PST])
    expect(r.added).toBe(71) // recuento independiente recorriendo el PST con la propia libreria
    expect(r.failed).toBe(0)
    const folders = lib.listFolders(1)
    expect(folders.length).toBeGreaterThan(1)
    const all = lib.list({}, 0, 100)
    expect(all.every((r) => r.date !== null && r.date < Date.UTC(2010, 0, 1))).toBe(true) // fechas del correo, no la de importacion
    const row = lib.list({ query: 'enron' }, 0, 1)[0]
    expect(row).toBeDefined()
    const m = lib.getMessage(row.id)!
    expect(m.text.length + (m.html?.length ?? 0)).toBeGreaterThan(0)
  })

  it.skipIf(!existsSync(OST))('lee un OST', async () => {
    const r = await importPaths(lib, [OST])
    expect(r.failed).toBe(0)
    expect(r.phase).toBe('terminado')
  })
})

describe('robustez', () => {
  it('fichero corrupto no rompe la importacion de los demas', async () => {
    const d = join(dir, 'in'); mkdirSync(d)
    writeFileSync(join(d, 'mal.msg'), Buffer.from('esto no es un msg'))
    writeFileSync(join(d, 'bien.eml'), eml('ok@x', 'Bien'))
    const r = await importPaths(lib, [d])
    expect(r.added).toBe(1)
  })
  it('cancelar detiene la importacion', async () => {
    const d = join(dir, 'in'); mkdirSync(d)
    for (let i = 0; i < 3; i++) writeFileSync(join(d, `${i}.eml`), eml(`${i}@x`, `A${i}`))
    const ac = new AbortController(); ac.abort()
    const r = await importPaths(lib, [d], { signal: ac.signal })
    expect(r.phase).toBe('cancelado')
    expect(r.added).toBe(0)
  })
  it('borrar un origen limpia mensajes e indice', async () => {
    const p = join(dir, 'a.eml'); writeFileSync(p, eml('x@x', 'Uno', '', 'palabraunica'))
    await importPaths(lib, [p])
    lib.removeSource(1)
    expect(lib.stats().messages).toBe(0)
    expect(lib.count({ query: 'palabraunica' })).toBe(0)
    expect(lib.compact()).toBe(0)
  })
})

describe('rtf', () => {
  it('extrae texto plano', () => {
    expect(rtfToContent('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hola \\\'e1rbol\\par fin}').text).toContain('Hola árbol')
  })
  it('ignora tablas de fuentes y colores', () => {
    const r = rtfToContent('{\\rtf1\\ansi{\\fonttbl{\\f0\\fnil Arial;}{\\f1 Courier New;}}{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Riched20}Texto real\\par}')
    expect(r.text).toBe('Texto real')
  })
  it('desencapsula HTML', () => {
    const r = rtfToContent('{\\rtf1\\ansi\\fromhtml1 {\\*\\htmltag64 <p>}\\htmlrtf Hola\\htmlrtf0 {\\*\\htmltag72 </p>}}')
    expect(r.html).toContain('<p>')
  })
})

import { headerDate } from '../src/core/parse/common'
describe('fechas', () => {
  it('una cabecera Date ilegible no se convierte en la fecha de hoy', () => {
    expect(headerDate('Date: garbage\r\nFrom: a@b.c')).toBeNull()
    expect(headerDate('From: a@b.c')).toBeNull()
  })
  it('rescata la primera fecha de una cabecera duplicada', () => {
    expect(headerDate('Date: Thu, 23 Aug 2001 15:49:51 -0700 (PDT),Thu, 23 Aug 2001 15:49:51 -0600')).toBe(Date.UTC(2001, 7, 23, 22, 49, 51))
  })
  it('usa Received como ultimo recurso', () => {
    expect(headerDate('Received: from x by y; Mon, 02 Mar 2020 10:00:00 +0000\r\nSubject: s')).toBe(Date.UTC(2020, 2, 2, 10))
  })
  it('lee fechas normales y plegadas', () => {
    expect(headerDate('Date: Tue, 03 Mar 2020\r\n 11:00:00 +0100')).toBe(Date.UTC(2020, 2, 3, 10))
  })
})

describe('consultas negadas y limpieza (revision)', () => {
  it('-de: excluye y -"frase" se tokeniza', async () => {
    const d = join(dir, 'in'); mkdirSync(d)
    writeFileSync(join(d, '1.eml'), eml('1@x', 'Uno', '', 'foo bar baz'))
    writeFileSync(join(d, '2.eml'), eml('2@x', 'Dos', '', 'otra cosa').replace('Ana Perez <ana@example.com>', 'Pepe <pepe@example.com>'))
    await importPaths(lib, [d])
    expect(lib.count({})).toBe(2)
    expect(lib.count({ query: 'de:pepe' })).toBe(1)
    expect(lib.count({ query: '-de:ana' })).toBe(1)
    expect(lib.count({ query: 'cosa -"foo bar"' })).toBe(1)
    expect(lib.count({ query: '-"foo bar"' })).toBe(1)
    expect(tokenize('-"foo bar"')).toEqual(['-"foo bar"'])
    expect(lib.count({ query: '... foo' })).toBe(1)
  })
  it('hilos no se mezclan entre origenes', async () => {
    const a = join(dir, 'a.eml'), b = join(dir, 'b.eml')
    writeFileSync(a, eml('same@x', 'Hola')); writeFileSync(b, eml('same@x', 'Hola'))
    await importPaths(lib, [a]); await importPaths(lib, [b])
    const rows = lib.list({ grouped: true }, 0, 10)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.threadCount === 1)).toBe(true)
  })
})

describe('respuesta y reenvio', () => {
  const text = 'Hola Ana,\n\nTe paso el presupuesto [image: logo] <http://x.example/y>.\n\nUn saludo\n\nPEPE\nTel 600 000 000\n[image:\nmap]\n\nEl lun, 26 oct 2026 a las 17:22, Luis <l@x.com> escribió:\n> mensaje antiguo\n'
  const base = { who: 'Pepe <p@x.com>', date: Date.UTC(2026, 10, 3, 10, 0), subject: 'Presupuesto', to: 'a@x.com' }
  it('cita el mensaje completo y limpio, sin marcadores ni enlaces sueltos', async () => {
    const { replyBody } = await import('../src/core/reply')
    const r = replyBody({ mode: 'reply', text, max: 8000, ...base })
    expect(r.truncated).toBe(false)
    for (const quiero of ['> Hola Ana,', '> Te paso el presupuesto.', '> Un saludo', '> Tel 600 000 000', '> > mensaje antiguo']) expect(r.body).toContain(quiero)
    for (const ruido of ['[image', 'http://']) expect(r.body).not.toContain(ruido)
  })
  it('une las lineas partidas del texto plano', async () => {
    const { unwrap } = await import('../src/core/reply')
    const l1 = 'Subject: Fwd: 40 VIV_EN EL HIGUERON_TB51 - Solicitud de Proyecto'
    expect(unwrap(`${l1}\nActualizado.\nSiguiente parrafo corto.`)).toBe(`${l1} Actualizado.\nSiguiente parrafo corto.`)
    expect(unwrap('Linea corta\notra linea')).toBe('Linea corta\notra linea')
  })
  it('si no cabe, recorta en limite de linea y devuelve el texto completo', async () => {
    const { replyBody } = await import('../src/core/reply')
    const largo = Array.from({ length: 300 }, (_, i) => `linea ${i} 😀 acentos áéí`).join('\n')
    const r = replyBody({ mode: 'reply', text: largo, max: 1500, ...base })
    expect(r.truncated).toBe(true)
    expect(encodeURIComponent(r.body).length).toBeLessThanOrEqual(1600)
    expect(r.body.endsWith('\n[...]')).toBe(true)
    expect(r.full).toContain('linea 299')
    expect(() => encodeURIComponent(r.body)).not.toThrow()
  })
})

describe('TNEF (winmail.dat)', () => {
  const attr = (level: number, id: number, data: Buffer): Buffer => {
    const h = Buffer.alloc(9); h[0] = level; h.writeUInt32LE(id, 1); h.writeUInt32LE(data.length, 5)
    return Buffer.concat([h, data, Buffer.alloc(2)])
  }
  const tnef = (files: [string, string][]): Buffer => {
    const head = Buffer.alloc(6); head.writeUInt32LE(0x223e9f78, 0)
    return Buffer.concat([head, ...files.flatMap(([n, d]) => [attr(2, 0x00069002, Buffer.alloc(14)), attr(2, 0x00018010, Buffer.from(n + '\0')), attr(2, 0x0006800f, Buffer.from(d))])])
  }
  it('extrae los adjuntos reales', async () => {
    const { parseTnef } = await import('../src/core/parse/tnef')
    const f = parseTnef(tnef([['informe.txt', 'hola'], ['datos.csv', 'a,b']]))
    expect(f.map((x) => x.name)).toEqual(['informe.txt', 'datos.csv'])
    expect(f[0].data.toString()).toBe('hola')
  })
  it('un winmail.dat dentro de un eml se sustituye por sus adjuntos y no rompe con basura', async () => {
    const { parseRfc822 } = await import('../src/core/parse/common')
    const b64 = (b: Buffer): string => b.toString('base64').replace(/(.{76})/g, '$1\r\n')
    const mk = (data: Buffer): Buffer => Buffer.from(`From: a@x.com\r\nTo: b@x.com\r\nSubject: t\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\ncuerpo\r\n--B\r\nContent-Type: application/ms-tnef; name="winmail.dat"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(data)}\r\n--B--\r\n`)
    const m = await parseRfc822(mk(tnef([['informe.txt', 'hola']])), { defaultFolder: 'x' })
    expect(m.attachments.map((a) => a.name)).toEqual(['informe.txt'])
    const bad = await parseRfc822(mk(Buffer.from('basura que no es tnef')), { defaultFolder: 'x' })
    expect(bad.attachments.map((a) => a.name)).toEqual(['winmail.dat'])
  })
})

describe('Reply-To', () => {
  it('lee las direcciones de Reply-To, tambien plegadas y con nombre', async () => {
    const { replyToAddresses } = await import('../src/core/reply')
    expect(replyToAddresses('From: a@x.com\r\nReply-To: "Lista Ventas" <ventas@x.com>,\r\n  otra@x.com\r\nSubject: s')).toEqual([{ name: 'Lista Ventas', email: 'ventas@x.com' }, { name: '', email: 'otra@x.com' }])
    expect(replyToAddresses('From: a@x.com\r\nSubject: sin reply-to')).toEqual([])
    expect(replyToAddresses('Reply-To: basura sin arroba')).toEqual([])
  })
})

describe('robustez ante entradas hostiles', () => {
  it('stripTags y regex no son cuadraticos', async () => {
    const { stripTags } = await import('../src/core/library')
    const t0 = Date.now()
    stripTags('<style'.repeat(200000) + 'x')
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(stripTags('<style>a</style>hola<script>x</script>')).toContain('hola')
  })
})

describe('regresiones de la revision', () => {
  it('fechas con zona textual y Message-ID degenerado', async () => {
    const { headerDate } = await import('../src/core/parse/common')
    const { cleanMessageId } = await import('../src/core/threading')
    expect(headerDate('Date: Mon, 1 Jan 2024 10:00:00 CEST\n')).toBe(Date.parse('2024-01-01T08:00:00Z'))
    expect(headerDate('Date: Mon, 1 Jan 2024 10.00.00 +0100\n')).toBe(Date.parse('2024-01-01T09:00:00Z'))
    expect(cleanMessageId('<>')).toBeNull()
    expect(cleanMessageId('<a@b>')).toBe('a@b')
  })
})

describe('carpetas con mbox sin extension y Maildir', () => {
  it('las encuentra', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { findMailFiles } = await import('../src/core/parse')
    const d = mkdtempSync(join(tmpdir(), 'wm-md-'))
    mkdirSync(join(d, 'Maildir', 'cur'), { recursive: true })
    writeFileSync(join(d, 'Maildir', 'cur', '1700000000.M1.host:2,S'), 'Subject: a\n\nhola')
    writeFileSync(join(d, 'Inbox'), 'From a@b Mon Jan  1 10:00:00 2024\nSubject: x\n\nhi\n')
    writeFileSync(join(d, 'notas'), 'texto cualquiera')
    const out: string[] = []
    for await (const f of findMailFiles(d)) out.push(f)
    expect(out.map((p) => p.split('/').pop()).sort()).toEqual(['1700000000.M1.host:2,S', 'Inbox'])
  })
})

describe('RTF', () => {
  it('comillas, guiones y codepage', async () => {
    const { rtfToContent } = await import('../src/core/parse/rtf')
    expect(rtfToContent("{\\rtf1\\ansi don\\rquote t \\endash x}").text).toBe('don’t – x'.replace(' – x', ' –x').replace('t –x', 't –x'))
    expect(rtfToContent("{\\rtf1\\ansi\\ansicpg1251 \\'cf\\'f0\\'e8}").text).toBe('При')
  })
})

describe('TNEF nombre largo', () => {
  it('prefiere PR_ATTACH_LONG_FILENAME', async () => {
    const { parseTnef } = await import('../src/core/parse/tnef')
    const attr = (lvl: number, id: number, data: Buffer): Buffer => {
      const h = Buffer.alloc(9); h[0] = lvl; h.writeUInt32LE(id, 1); h.writeUInt32LE(data.length, 5)
      return Buffer.concat([h, data, Buffer.alloc(2)])
    }
    const name = Buffer.from('Presupuesto final 2024.xlsx\0', 'latin1')
    const pad = Buffer.alloc((4 - (name.length % 4)) % 4)
    const props = Buffer.alloc(16)
    props.writeUInt32LE(1, 0); props.writeUInt32LE((0x3707 << 16) | 0x1e, 4); props.writeUInt32LE(1, 8); props.writeUInt32LE(name.length, 12)
    const sig = Buffer.alloc(6); sig.writeUInt32LE(0x223e9f78, 0)
    const buf = Buffer.concat([sig, attr(2, 0x00069002, Buffer.alloc(14)), attr(2, 0x00018010, Buffer.from('PRESUP~1.XLS\0')),
      attr(2, 0x00069005, Buffer.concat([props, name, pad])), attr(2, 0x0006800f, Buffer.from('datos'))])
    const f = parseTnef(buf)
    expect(f.length).toBe(1)
    expect(f[0].name).toBe('Presupuesto final 2024.xlsx')
  })
})

describe('version', () => {
  it('compara X.Y.Z', async () => {
    const { compareVersions } = await import('../src/core/version')
    expect(compareVersions('0.8.0', '0.7.1')).toBeGreaterThan(0)
    expect(compareVersions('v0.7.1', '0.7.1')).toBe(0)
    expect(compareVersions('0.7.10', '0.7.9')).toBeGreaterThan(0)
    expect(compareVersions('0.6.9', '0.7.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0)
  })
})

describe('RTF doble byte', () => {
  it('decodifica Shift-JIS por pares', async () => {
    const { rtfToContent } = await import('../src/core/parse/rtf')
    expect(rtfToContent("{\\rtf1\\ansi\\ansicpg932 \\'93\\'fa\\'96\\'7b}").text).toBe('日本')
  })
})

describe('mbox grande y lineas absurdas', () => {
  it('no se cuelga con una linea From enorme', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { splitMbox } = await import('../src/core/parse/mbox')
    const p = join(mkdtempSync(join(tmpdir(), 'wm-mb-')), 'x.mbox')
    writeFileSync(p, 'From ' + 'a'.repeat(300000) + '\nSubject: x\n\ncuerpo\n')
    const t0 = Date.now()
    const out: Buffer[] = []
    for await (const b of splitMbox(p)) out.push(b)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(out.length).toBe(1)
  })
})

describe('etiquetas del usuario', () => {
  it('se anaden, buscan con etiqueta:, se limpian y se borran con el origen', async () => {
    const inbox = join(dir, 'e'); mkdirSync(inbox)
    writeFileSync(join(inbox, 'a.eml'), eml('l1@x', 'Uno'))
    writeFileSync(join(inbox, 'b.eml'), eml('l2@x', 'Dos'))
    await importPaths(lib, [inbox])
    const id = lib.list({}, 0, 10).find((r) => r.subject === 'Uno')!.id
    expect(lib.addUserLabel(id, '  Urgente \u202e  cliente ')).toBe(true)
    expect(lib.addUserLabel(id, 'Urgente cliente')).toBe(false)
    expect(lib.addUserLabel(id, '   ')).toBe(false)
    expect(lib.addUserLabel(99999, 'x')).toBe(false)
    expect(lib.getMessage(id)!.userLabels).toEqual(['Urgente cliente'])
    expect(lib.list({ query: 'etiqueta:URGENTE' }, 0, 10).map((r) => r.subject)).toEqual(['Uno'])
    expect(lib.list({ query: '-etiqueta:urgente' }, 0, 10).map((r) => r.subject)).toEqual(['Dos'])
    for (let i = 0; i < 30; i++) lib.addUserLabel(id, 't' + i)
    expect(lib.getMessage(id)!.userLabels.length).toBe(20)
    lib.removeUserLabel(id, 'Urgente cliente')
    expect(lib.list({ query: 'etiqueta:urgente' }, 0, 10)).toHaveLength(0)
    lib.removeSource(lib.listSources()[0].id)
    expect(lib.listUserLabels()).toHaveLength(0)
  })
})

describe('origenes temporales', () => {
  it('se eliminan al purgar y un origen guardado no se toca', async () => {
    writeFileSync(join(dir, 'keep.eml'), eml('k@x', 'Guardado'))
    writeFileSync(join(dir, 'tmp.eml'), eml('t@x', 'Temporal'))
    await importPaths(lib, [join(dir, 'keep.eml')])
    await importPaths(lib, [join(dir, 'tmp.eml')])
    const tmp = lib.listSources().find((s) => s.path!.endsWith('tmp.eml'))!
    expect(lib.listSources().every((s) => !s.temporary)).toBe(true)
    lib.markTemporary(tmp.id)
    expect(lib.listSources().find((s) => s.id === tmp.id)!.temporary).toBe(true)
    expect(lib.purgeTemporary()).toBe(1)
    expect(lib.listSources().map((s) => s.path!.split('/').pop())).toEqual(['keep.eml'])
    expect(lib.purgeTemporary()).toBe(0)
    expect(lib.stats().messages).toBe(1)
  })
})
