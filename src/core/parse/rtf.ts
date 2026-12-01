// Outlook guarda a veces el cuerpo solo como RTF comprimido. Aqui se descomprime y se
// convierte a HTML (si el RTF encapsula HTML) o a texto plano.
import { decompressRTF } from '@kenjiuno/decompressrtf'
import { dropBlocks } from '../strip'

export function rtfFromCompressed(data: Uint8Array | number[]): string | null {
  try {
    const out = decompressRTF(Array.from(data))
    return Buffer.from(out).toString('latin1')
  } catch {
    return null
  }
}

// Grupos de RTF que no son texto del mensaje (fuentes, colores, estilos, imagenes...).
const SKIP_GROUPS = /^\\(fonttbl|colortbl|stylesheet|info|pict|object|latentstyles|listtable|listoverridetable|rsidtbl|generator|themedata|datastore|xmlnstbl|mmathPr|header|footer|fldinst)\b/

const WIN1252 = new TextDecoder('windows-1252')

const decoders = new Map<number, TextDecoder>()
function decodeBytes(bytes: number[], cp: number): string {
  if (!bytes.length) return ''
  let d = decoders.get(cp)
  if (!d) {
    try { d = new TextDecoder(cp === 65001 ? 'utf-8' : cp === 932 ? 'shift_jis' : cp === 936 ? 'gbk' : cp === 949 ? 'euc-kr' : cp === 950 ? 'big5' : 'windows-' + cp) } catch { d = WIN1252 }
    decoders.set(cp, d)
  }
  return d.decode(Uint8Array.from(bytes))
}

const SYMBOLS: Record<string, string> = {
  lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', endash: '\u2013', emdash: '\u2014',
  bullet: '\u2022', enspace: ' ', emspace: ' ', qmspace: ' '
}

/** Convierte RTF a texto plano o, si lleva HTML encapsulado (\fromhtml), a HTML. */
export function rtfToContent(rtf: string): { text: string; html: string | null } {
  const fromHtml = /\\fromhtml/.test(rtf.slice(0, 2000))
  const out: string[] = []
  const stack: { skip: boolean; htmlrtf: boolean; uc: number }[] = []
  const cpm = /\\ansicpg(\d+)/.exec(rtf.slice(0, 3000))
  const cp = cpm ? parseInt(cpm[1], 10) : 1252
  let skip = false
  let htmlrtf = false
  let uc = 1
  let i = 0
  const n = rtf.length
  while (i < n) {
    const c = rtf[i]
    if (c === '{') {
      stack.push({ skip, htmlrtf, uc })
      i++
      // {\*\htmltag ...} en RTF encapsulado: su contenido es HTML real.
      if (fromHtml && rtf.startsWith('\\*\\htmltag', i)) {
        const m = /^\\\*\\htmltag\d*\s?/.exec(rtf.slice(i, i + 20))
        if (m) i += m[0].length
        skip = false
      } else if (rtf.startsWith('\\*', i) || SKIP_GROUPS.test(rtf.slice(i, i + 24))) skip = true
      continue
    }
    if (c === '}') {
      const s = stack.pop()
      if (s) { skip = s.skip; htmlrtf = s.htmlrtf; uc = s.uc }
      i++
      continue
    }
    if (c === '\\') {
      const next = rtf[i + 1]
      if (next === "'") {
        // Los escapes \'xx consecutivos se decodifican juntos: en paginas de doble byte (japones, chino...) forman un caracter.
        const bytes: number[] = []
        while (rtf.startsWith("\\'", i)) {
          const b = parseInt(rtf.slice(i + 2, i + 4), 16)
          if (!Number.isNaN(b)) bytes.push(b)
          i += 4
        }
        if (!skip && !(fromHtml && htmlrtf)) out.push(decodeBytes(bytes, cp))
        continue
      }
      if (next === '\\' || next === '{' || next === '}') {
        if (!skip && !(fromHtml && htmlrtf)) out.push(next)
        i += 2
        continue
      }
      if (next === '~' || next === '_' || next === '-') {
        if (!skip && !(fromHtml && htmlrtf)) out.push(next === '~' ? '\u00a0' : next === '_' ? '-' : '')
        i += 2
        continue
      }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40))
      if (!m) { i += 2; continue }
      const word = m[1]
      const arg = m[2] === undefined ? null : parseInt(m[2], 10)
      i += m[0].length
      if (word === 'uc' && arg !== null) uc = Math.max(0, arg)
      else if (word === 'htmlrtf') htmlrtf = arg !== 0
      else if (!skip && !(fromHtml && htmlrtf)) {
        if (word === 'par' || word === 'line') out.push(fromHtml ? '' : '\n')
        else if (SYMBOLS[word] !== undefined) out.push(SYMBOLS[word])
        else if (word === 'tab') out.push(fromHtml ? '' : '\t')
        else if (word === 'u' && arg !== null) {
          out.push(String.fromCodePoint(Math.min(Math.max(arg < 0 ? arg + 65536 : arg, 0), 0x10ffff)))
          // \ucN: tras \u se descartan N caracteres de respaldo (por defecto 1).
          for (let k = 0; k < uc; k++) {
            if (rtf.startsWith("\\'", i)) i += 4
            else if (i < rtf.length && rtf[i] !== '\\' && rtf[i] !== '{' && rtf[i] !== '}') i++
          }
        }
      }
      continue
    }
    if (c === '\r' || c === '\n') { i++; continue }
    if (!skip && !(fromHtml && htmlrtf)) out.push(c)
    i++
  }
  const body = out.join('')
  if (fromHtml) {
    return { text: htmlToPlain(body), html: body }
  }
  return { text: body.replace(/[ \t]+\n/g, '\n').trim(), html: null }
}

function htmlToPlain(html: string): string {
  return dropBlocks(html, ['script', 'style'])
        .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
