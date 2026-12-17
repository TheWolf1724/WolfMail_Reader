// Sincronizacion IMAP contra un servidor falso: solo lectura garantizada (ningun comando de escritura) y mismo resultado con ambos motores.
import { describe, it, expect, afterEach } from 'vitest'
import { createServer, type Server } from 'node:tls'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library } from '../src/core/library'
import { findNative, loadNative } from '../src/core/engine'
import { nativeSink, syncImap, tsSink, type NativeSyncLib } from '../src/core/imap'

const NATIVE = findNative([join(__dirname, '..', 'native')])
const msg = (id: string, subj: string) => `Message-ID: <${id}>\r\nFrom: Ana <ana@example.com>\r\nTo: luis@example.com\r\nSubject: ${subj}\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\ncuerpo ${id}\r\n`
const MAILS = [msg('a@x', 'Uno'), msg('b@x', 'Dos')]
const WRITES = /^(STORE|UID STORE|EXPUNGE|UID EXPUNGE|APPEND|COPY|UID COPY|UID MOVE|MOVE|DELETE|RENAME|CREATE|SELECT|SETFLAGS|CLOSE)\b/i

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

function start(commands: string[]): Promise<number> {
  const d = mkdtempSync(join(tmpdir(), 'wm-imap-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(d, 'k.pem'), '-out', join(d, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' })
  return new Promise((resolve) => {
    server = createServer({ key: readFileSync(join(d, 'k.pem')), cert: readFileSync(join(d, 'c.pem')) }, (sock) => {
      sock.write('* OK IMAP4rev1 listo\r\n')
      let buf = ''
      sock.on('data', (c) => {
        buf += c.toString('latin1')
        let i
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2)
          const m = /^(\S+) (.*)$/.exec(line)
          if (!m) continue
          const [, tag, cmd] = m
          commands.push(cmd)
          const up = cmd.toUpperCase()
          if (up.startsWith('CAPABILITY')) sock.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK ok\r\n`)
          else if (up.startsWith('LOGIN')) sock.write(`${tag} OK [CAPABILITY IMAP4rev1] ok\r\n`)
          else if (up.startsWith('ID')) sock.write(`* ID NIL\r\n${tag} OK ok\r\n`)
          else if (up.startsWith('LIST')) sock.write(up.includes('"*"') || up.includes(' *') ? `* LIST (\\HasNoChildren) "/" "INBOX"\r\n${tag} OK ok\r\n` : `* LIST (\\Noselect) "/" ""\r\n${tag} OK ok\r\n`)
          else if (up.startsWith('EXAMINE')) sock.write(`* 2 EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen)\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 3] ok\r\n${tag} OK [READ-ONLY] ok\r\n`)
          else if (up.startsWith('UID SEARCH')) sock.write(`* SEARCH 1 2\r\n${tag} OK ok\r\n`)
          else if (up.startsWith('UID FETCH')) {
            const uids = /^UID FETCH ([\d,:]+)/i.exec(cmd)![1].split(',').map(Number)
            for (const u of uids) if (MAILS[u - 1]) sock.write(`* ${u} FETCH (UID ${u} FLAGS (${u === 1 ? '\\Seen' : ''}) BODY[] {${Buffer.byteLength(MAILS[u - 1])}}\r\n${MAILS[u - 1]})\r\n`)
            sock.write(`${tag} OK ok\r\n`)
          } else if (up.startsWith('LOGOUT')) { sock.write(`* BYE\r\n${tag} OK ok\r\n`); sock.end() }
          else sock.write(`${tag} OK ok\r\n`)
        }
      })
      sock.on('error', () => { /* cliente cerrado */ })
    })
    server.listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port))
  })
}

const acc = (port: number) => ({ id: 'a1', label: 'Test', host: '127.0.0.1', port, secure: true, user: 'u', auth: { kind: 'password' as const, password: 'p' } })

describe('sincronizacion IMAP', () => {
  it('descarga en modo solo lectura (nunca SELECT ni comandos de escritura) con el nucleo TypeScript', async () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    const cmds: string[] = []
    const port = await start(cmds)
    const lib = new Library(mkdtempSync(join(tmpdir(), 'wm-imaplib-')))
    const r = await syncImap(tsSink(lib), acc(port), {})
    expect(r.phase).toBe('terminado')
    expect(r.added).toBe(2)
    expect(cmds.some((c) => /^EXAMINE/i.test(c))).toBe(true)
    expect(cmds.filter((c) => WRITES.test(c))).toEqual([])
    expect(lib.count({})).toBe(2)
    // segunda pasada: nada nuevo (marcador por UID)
    const again = await syncImap(tsSink(lib), acc(port), {})
    expect(again.added).toBe(0)
    lib.close()
  }, 60_000)

  it.skipIf(!NATIVE)('guarda lo mismo con el motor nativo', async () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    const cmds: string[] = []
    const port = await start(cmds)
    const mod = loadNative(NATIVE)!
    const dir = mkdtempSync(join(tmpdir(), 'wm-imapn-'))
    const nl = new mod.NativeLibrary(dir) as unknown as NativeSyncLib & { close(): void; count(f: object): number; list(f: object, o: number, l: number): { subject: string; unread: boolean }[] }
    const r = await syncImap(nativeSink(nl), acc(port), {})
    expect(r).toMatchObject({ phase: 'terminado', added: 2, failed: 0 })
    expect(cmds.filter((c) => WRITES.test(c))).toEqual([])
    expect(nl.count({})).toBe(2)
    const rows = nl.list({ sort: 'date-asc' }, 0, 10)
    expect(rows.map((x) => x.subject).sort()).toEqual(['Dos', 'Uno'])
    expect(rows.find((x) => x.subject === 'Uno')!.unread).toBe(false) // UID 1 tenia \\Seen
    expect(rows.find((x) => x.subject === 'Dos')!.unread).toBe(true)
    nl.close()
  }, 60_000)
})
