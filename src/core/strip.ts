export function dropBlocks(html: string, names: string[]): string {
  const low = html.toLowerCase()
  let out = ''
  let pos = 0
  for (;;) {
    let at = -1
    let name = ''
    for (const n of names) {
      const i = low.indexOf('<' + n, pos)
      if (i >= 0 && (at < 0 || i < at)) { at = i; name = n }
    }
    if (at < 0) break
    out += html.slice(pos, at) + ' '
    const end = low.indexOf('</' + name + '>', at)
    if (end < 0) { pos = html.length; break }
    pos = end + name.length + 3
  }
  return out + html.slice(pos)
}
