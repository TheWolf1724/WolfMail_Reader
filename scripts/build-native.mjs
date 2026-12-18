// Compila el modulo nativo Rust (rust/wolfmail-node) y lo copia a native/ con el nombre que busca engine.ts.
// Uso: node scripts/build-native.mjs [linux|win|all]   (por defecto: la plataforma actual)
// Windows se compila desde Linux con cargo-xwin (sin Wine): cargo install cargo-xwin; rustup target add x86_64-pc-windows-msvc
// Ademas escribe src/core/native-hashes.ts (sha256 de cada .node) para que la app empaquetada verifique el modulo antes de cargarlo.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const root = join(import.meta.dirname, '..')
const rust = join(root, 'rust')
const out = join(root, 'native')
const env = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}:${process.env.PATH}`, XWIN_ACCEPT_LICENSE: '1',
  // Que el binario publicado no lleve rutas del equipo de compilacion (usuario, ~/.cargo, ~/.rustup).
  RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} --remap-path-prefix=${homedir()}=/build --remap-path-prefix=${root}=/src`.trim() }
const want = process.argv[2] ?? (process.platform === 'win32' ? 'win' : 'linux')
mkdirSync(out, { recursive: true })
const run = (args) => execFileSync('cargo', args, { cwd: rust, env, stdio: 'inherit' })

if (want === 'linux' || want === 'all') {
  run(['build', '--release', '-p', 'wolfmail-node'])
  copyFileSync(join(rust, 'target', 'release', 'libwolfmail_node.so'), join(out, 'wolfmail-linux-x64.node'))
}
if (want === 'win' || want === 'all') {
  run(['xwin', 'build', '--release', '--target', 'x86_64-pc-windows-msvc', '-p', 'wolfmail-node'])
  copyFileSync(join(rust, 'target', 'x86_64-pc-windows-msvc', 'release', 'wolfmail_node.dll'), join(out, 'wolfmail-win32-x64.node'))
}

const hashes = {}
for (const f of readdirSync(out).filter((n) => n.endsWith('.node')).sort()) hashes[f] = createHash('sha256').update(readFileSync(join(out, f))).digest('hex')
writeFileSync(join(root, 'src', 'core', 'native-hashes.ts'),
  `// GENERADO por scripts/build-native.mjs: no editar. Vacio = sin verificacion (desarrollo).\nexport const NATIVE_HASHES: Record<string, string> = ${JSON.stringify(hashes, null, 2)}\n`)
console.log('native/:', Object.keys(hashes).join(', '))
