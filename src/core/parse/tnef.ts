// Decodificador de TNEF (winmail.dat): Outlook empaqueta ahi los adjuntos reales cuando el correo se envia en "RTF enriquecido".
// Formato: firma 0x223E9F78, clave (2 bytes) y una lista de atributos [nivel(1) id(4) longitud(4) datos checksum(2)].

const SIGNATURE = 0x223e9f78
const ATT_RENDDATA = 0x00069002 // inicia un adjunto
const ATT_TITLE = 0x00018010 // nombre corto del adjunto
const ATT_DATA = 0x0006800f // contenido del adjunto
const LVL_ATTACHMENT = 2

export interface TnefFile { name: string; data: Buffer }

export function isTnef(buf: Buffer): boolean {
  return buf.length >= 6 && buf.readUInt32LE(0) === SIGNATURE
}

export function parseTnef(buf: Buffer): TnefFile[] {
  const files: TnefFile[] = []
  if (!isTnef(buf)) return files
  let pos = 6
  let cur: { name: string; data: Buffer | null } | null = null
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
      else if (cur && id === ATT_TITLE) cur.name = buf.subarray(start, end).toString('latin1').replace(/\0.*$/s, '').replace(/[\\/:*?"<>|]/g, '_')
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
