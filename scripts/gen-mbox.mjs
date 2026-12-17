// Genera un mbox sintetico (sin datos reales) para pruebas de rendimiento y diferenciales.
// Uso: node scripts/gen-mbox.mjs <salida.mbox> [n=1000] [semilla=1]
import { createWriteStream } from 'node:fs'

const [out, nArg, seedArg] = process.argv.slice(2)
const N = Number(nArg ?? 1000)
let seed = Number(seedArg ?? 1)
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
const pick = (a) => a[Math.floor(rnd() * a.length)]
const WORDS = ['factura', 'presupuesto', 'reunión', 'proyecto', 'señor', 'año', 'contrato', 'pedido', 'envío', 'garantía', 'obra', 'cliente', 'oferta', 'pago', 'revisión', 'informe', 'plano', 'entrega', 'incidencia', 'café']
const NAMES = ['Ana Pérez', 'José Muñoz', 'Luis García', 'María López', 'Zoë Ångström', 'Carlos Ruiz', 'Elena Martín']
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ')
const s = createWriteStream(out)
let thread = 0
const threads = []
for (let i = 0; i < N; i++) {
  const reply = threads.length && rnd() < 0.35
  const t = reply ? pick(threads) : { id: ++thread, subj: sentence(3), refs: [] }
  if (!reply) threads.push(t)
  const mid = `m${i}-${thread}@gen.test`
  const from = pick(NAMES)
  const to = pick(NAMES)
  const date = new Date(Date.UTC(2020, 0, 1) + Math.floor(rnd() * 3 * 365 * 864e5)).toUTCString()
  const subj = (reply ? 'RE: ' : '') + t.subj
  const att = rnd() < 0.2
  const body = Array.from({ length: 3 + Math.floor(rnd() * 12) }, () => sentence(8 + Math.floor(rnd() * 10))).join('\n')
  const labels = ['Recibidos', pick(['Clientes', 'Obras', 'Proveedores']), rnd() < 0.3 ? 'Unread' : ''].filter(Boolean).join(',')
  const head = [
    `From ${from.split(' ')[0].toLowerCase()}@gen.test Mon Jan  1 00:00:00 2021`,
    `Message-ID: <${mid}>`,
    ...(reply ? [`In-Reply-To: <${t.refs.at(-1)}>`, `References: ${t.refs.map((r) => `<${r}>`).join(' ')}`] : []),
    `From: ${from} <${from.split(' ')[0].toLowerCase()}@gen.test>`, `To: ${to} <${to.split(' ')[0].toLowerCase()}@gen.test>`,
    `Subject: ${subj}`, `Date: ${date}`, `X-Gmail-Labels: ${labels}`, 'MIME-Version: 1.0'
  ]
  t.refs.push(mid)
  let msg
  if (att) {
    msg = [...head, 'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain; charset=utf-8', '', body, '--B',
      `Content-Type: application/pdf; name="doc${i % 7}.pdf"`, `Content-Disposition: attachment; filename="doc${i % 7}.pdf"`, 'Content-Transfer-Encoding: base64', '', Buffer.from(`PDF-${i % 7}`.repeat(30)).toString('base64'), '--B--'].join('\n')
  } else msg = [...head, 'Content-Type: text/plain; charset=utf-8', '', body].join('\n')
  s.write(msg + '\n\n')
}
s.end()
