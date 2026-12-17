// Prueba de humo del PAQUETE real (AppImage): lo extrae, lo arranca bajo Xvfb y comprueba que la interfaz carga.
// Uso: xvfb-run -a node scripts/smoke-pkg.mjs release/WolfMail-X.Y.Z-linux-portable.AppImage
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const img = resolve(process.argv[2] ?? '')
const dir = mkdtempSync(join(tmpdir(), 'wm-pkg-'))
let child
const fail = (m) => { console.error('FALLO ' + m); cleanup(); process.exit(1) }
function cleanup() { try { child?.kill('SIGKILL') } catch { /* nada */ } rmSync(dir, { recursive: true, force: true }) }

execFileSync(img, ['--appimage-extract'], { cwd: dir, stdio: 'ignore' })
let log = ''
const port = 9600 + Math.floor(Math.random() * 300)
child = spawn(join(dir, 'squashfs-root', 'wolfmail'), ['--no-sandbox', `--user-data-dir=${join(dir, 'ud')}`, `--remote-debugging-port=${port}`], { stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d))
await new Promise((r) => setTimeout(r, 9000))
let pages = []
try { pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json() } catch { fail('no responde el depurador') }
const page = pages.find((p) => p.type === 'page')
if (!page) fail('no hay ventana')
if (!/renderer\/index\.html/.test(page.url)) fail('URL inesperada: ' + page.url)
if (page.title !== 'WolfMail') fail('titulo: ' + page.title)
if (/ERR_FILE_NOT_FOUND|Failed to load/.test(log)) fail('errores al cargar:\n' + log.slice(0, 500))
console.log('OK    el paquete arranca y carga la interfaz')
// El paquete debe usar el motor nativo (Rust) salvo que se pida lo contrario con WOLFMAIL_ENGINE=ts.
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket')) })
const info = await new Promise((res) => {
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) res(d.result?.result?.value) }
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'window.wolf.appInfo()', awaitPromise: true, returnByValue: true } }))
})
ws.close()
const wantEngine = process.env.WOLFMAIL_ENGINE === 'ts' ? 'ts' : 'rust'
if (info?.engine !== wantEngine) fail(`motor de la biblioteca: ${info?.engine} (se esperaba ${wantEngine})\n` + log.slice(0, 600))
console.log(`OK    motor de la biblioteca: ${info.engine}`)
cleanup()
