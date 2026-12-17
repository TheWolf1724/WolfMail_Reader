// Prueba real: un fichero abierto con doble clic (argumento) con el ajuste "solo verlo" no queda en la biblioteca.
// Uso: xvfb-run -a node scripts/e2e-temp.mjs
import { launch } from './cdp.mjs'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ud = mkdtempSync(join(tmpdir(), 'wm-temp-ud-'))
const f = join(mkdtempSync(join(tmpdir(), 'wm-temp-f-')), 'efimero.eml')
writeFileSync(f, 'Message-ID: <e@x>\r\nFrom: a@b.c\r\nTo: d@e.f\r\nSubject: Solo para verlo\r\nDate: Mon, 02 Mar 2020 10:00:00 +0000\r\n\r\ncuerpo\r\n')
let bad = 0
const check = (n, ok, x = '') => { console.log(ok ? 'OK   ' : 'FALLO', n, ok ? '' : JSON.stringify(x)); if (!ok) bad++ }
const stats = (a) => a.evaluate(`(async()=>JSON.stringify({s:(await window.wolf.listSources()).map(x=>({p:x.path,t:x.temporary})),m:(await window.wolf.stats()).messages}))()`).then(JSON.parse)
const env = { WOLFMAIL_NO_OPEN: join(ud, 'no.json') }

let a = await launch({ port: 9411, userDataDir: ud, env })
await a.sleep(1500)
await a.evaluate(`window.wolf.setSettings({openedFiles:'temporary'})`)
a.close(); await new Promise((r) => setTimeout(r, 1500))

a = await launch({ port: 9412, userDataDir: ud, extraArgs: [f], env })
await a.sleep(4000)
let st = await stats(a)
check('el fichero abierto aparece como origen temporal', st.m === 1 && st.s.length === 1 && st.s[0].t === true, st)
check('la interfaz lo marca como temporal', await a.evaluate(`document.querySelector('.badge.temp') !== null`))
a.close(); await new Promise((r) => setTimeout(r, 1500))

a = await launch({ port: 9413, userDataDir: ud, env })
await a.sleep(2500)
st = await stats(a)
check('al volver a abrir la aplicacion ya no esta', st.m === 0 && st.s.length === 0, st)
a.close()
process.exit(bad ? 1 : 0)
