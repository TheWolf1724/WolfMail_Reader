// Decodificador de TNEF (winmail.dat): Outlook empaqueta ahi los adjuntos reales cuando el correo se envia en "RTF enriquecido".
// Formato: firma 0x223E9F78, clave (2 bytes) y una lista de atributos [nivel(1) id(4) longitud(4) datos checksum(2)].

const SIGNATURE = 0x223e9f78
const ATT_RENDDATA = 0x00069002 // inicia un adjunto
const ATT_TITLE = 0x00018010 // nombre corto del adjunto
const ATT_ATTACHMENT = 0x00069005 // propiedades MAPI del adjunto (incluye el nombre largo)
const PR_ATTACH_LONG_FILENAME = 0x3707
const ATT_DATA = 0x0006800f // contenido del adjunto
const LVL_ATTACHMENT = 2

export interface TnefFile { name: string; data: Buffer }

export function isTnef(buf: Buffer): boolean {
  return buf.length >= 6 && buf.readUInt32LE(0) === SIGNATURE
}

const clean = (n: string): string => n.replace(/\0.*$/s, '').replace(/[\\/:*?"<>|]/g, '_')

/** Lee las propiedades MAPI de un adjunto y devuelve el nombre largo si lo hay. */
function longName(b: Buffer): string | null {
  try {
    let p = 4
    const count = b.readUInt32LE(0)
    for (let k = 0; k < count && p + 4 <= b.length; k++) {
      const tag = b.readUInt32LE(p); p += 4
      const type = tag & 0xffff
      const id = tag >>> 16
      if (id >= 0x8000 || type & 0x1000) return null // propiedades con nombre o multivaluadas: no se siguen
      let size: number
      if (type === 0x1e || type === 0x1f || type === 0x102 || type === 0x0d) {
        const vals = b.readUInt32LE(p); const len = b.readUInt32LE(p + 4); p += 8
        if (vals !== 1 || p + len > b.length) return null
        if (id === PR_ATTACH_LONG_FILENAME && (type === 0x1e || type === 0x1f)) {
          const s = b.subarray(p, p + len).toString(type === 0x1f ? 'utf16le' : 'latin1')
          return clean(s) || null
        }
        size = (len + 3) & ~3
      } else if (type === 0x02 || type === 0x03 || type === 0x0b || type === 0x04 || type === 0x0a) size = 4
      else if (type === 0x05 || type === 0x07 || type === 0x14 || type === 0x06 || type === 0x40) size = 8
      else if (type === 0x48) size = 16
      else return null
      p += size
    }
  } catch { /* datos truncados */ }
  return null
}

export function parseTnef(buf: Buffer): TnefFile[] {
  const files: TnefFile[] = []
  if (!isTnef(buf)) return files
  let pos = 6
  let cur: { name: string; data: Buffer | null; long?: boolean } | null = null
  const push = (): void => { if (cur?.data) files.push({ name: cur.name || `adjunto${files.length + 1}`, data: cur.data }) }
  while (pos + 9 <= buf.length) {
    const level = buf[pos]
    const id = buf.readUInt32LE(pos + 1)
    const len = buf.readUInt32LE(pos + 5)
    const start = pos + 9
    const end = start + len
    if (end + 2 > buf.length) break // truncado: se devuelve lo ya leido
    if (level === LVL_ATTACHMENT) {
      if (id === ATT_RENDDATA) { push(); cur = { name: '', data: null } }
      else if (cur && id === ATT_TITLE) { if (!cur.long) cur.name = clean(buf.subarray(start, end).toString('latin1')) }
      else if (cur && id === ATT_ATTACHMENT) { const ln = longName(buf.subarray(start, end)); if (ln) { cur.name = ln; cur.long = true } }
      else if (cur && id === ATT_DATA) cur.data = Buffer.from(buf.subarray(start, end))
    }
    pos = end + 2
  }
  push()
  return files
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', txt: 'text/plain',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip', msg: 'application/vnd.ms-outlook', eml: 'message/rfc822'
}

export function mimeFromName(name: string): string {
  return MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'
}
