// Publica la version de package.json en GitHub (Releases) siguiendo docs/RETOMAR.md seccion 3.
// Uso: node scripts/release.mjs --dry-run   (comprueba todo y no sube nada)
//      node scripts/release.mjs             (push + release + dejar solo 2 releases)
// Requiere: gh con token de escritura (Contents + Releases), paquetes ya construidos en release/ y smoke-pkg pasado.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

// Token de este repositorio (fuera del repo, permisos 600). Solo se usa para TheWolf1724/WolfMail_Reader.
// El llavero de gh lo comparten otros proyectos y puede cambiar; este fichero no.
try { process.env.GH_TOKEN ||= readFileSync(join(homedir(), '.config', 'wolfmail-secretos', 'github-token'), 'utf8').trim() } catch { /* sin fichero: se usa el llavero de gh */ }

const dry = process.argv.includes('--dry-run')
const root = join(import.meta.dirname, '..')
const v = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const rel = join(root, 'release')
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim()
let bad = 0
const check = (name, ok, extra = '') => { console.log(ok ? 'OK   ' : 'FALLO', name, ok ? '' : extra); if (!ok) bad++ }

const files = [
  `WolfMail-${v}-linux-amd64.deb`, `WolfMail-${v}-linux-portable.AppImage`, `WolfMail-${v}-windows-portable.exe`,
  `WolfMail-${v}-windows-setup.exe`, `WolfMail-${v}-windows-setup.exe.blockmap`, 'latest.yml', 'latest-linux.yml'
]
for (const f of files) check(`existe release/${f}`, existsSync(join(rel, f)))
const sha512 = (f) => createHash('sha512').update(readFileSync(join(rel, f))).digest('base64')
if (existsSync(join(rel, 'latest.yml'))) {
  const y = readFileSync(join(rel, 'latest.yml'), 'utf8')
  check('latest.yml es de esta version', y.includes(`version: ${v}`))
  check('latest.yml: sha512 coincide con el setup', y.includes(sha512(`WolfMail-${v}-windows-setup.exe`)))
}
if (existsSync(join(rel, 'latest-linux.yml'))) {
  const y = readFileSync(join(rel, 'latest-linux.yml'), 'utf8')
  check('latest-linux.yml: sha512 coincide con el AppImage', y.includes(sha512(`WolfMail-${v}-linux-portable.AppImage`)))
}
const clog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const m = new RegExp(`^## ${v.replace(/\./g, '\\.')}[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(clog)
check(`CHANGELOG tiene la seccion ${v} (sin "sin publicar" en el titulo)`, !!m && !/sin publicar/i.test(clog.split('\n').find((l) => l.startsWith('## ' + v)) ?? ''), 'quita "(preparada, sin publicar)" del titulo')
check('arbol de git limpio', sh('git', ['status', '--porcelain']) === '', 'hay cambios sin commit')
check('native-hashes.ts es el de plantilla', !/"wolfmail-/.test(readFileSync(join(root, 'src/core/native-hashes.ts'), 'utf8')), 'git checkout src/core/native-hashes.ts')
try { sh('git', ['push', '--dry-run', 'origin', 'main']); check('el push a GitHub esta permitido', true) } catch (e) { check('el push a GitHub esta permitido', false, String(e.stderr).split('\n').slice(-3).join(' ')) }
try { sh('git', ['rev-parse', `v${v}`]); check(`la etiqueta v${v} no existe aun`, false, 'ya existe') } catch { check(`la etiqueta v${v} no existe aun`, true) }

if (bad) { console.error(`\n${bad} comprobacion(es) fallida(s): no se publica.`); process.exit(1) }
if (dry) { console.log('\nSimulacion correcta. Quita --dry-run para publicar.'); process.exit(0) }

console.log('\nSubiendo commits...')
console.log(sh('git', ['push', 'origin', 'main']))
const notes = m?.[1].trim() ?? ''
console.log(sh('gh', ['release', 'create', `v${v}`, '--target', 'main', '--title', `WolfMail ${v}`, '--notes', notes, ...files.map((f) => join(rel, f))]))
// Maximo 2 releases: se borra la mas antigua (con su etiqueta).
const list = JSON.parse(sh('gh', ['release', 'list', '--json', 'tagName,createdAt', '--limit', '50']))
list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
for (const r of list.slice(2)) { console.log('Borrando release antigua', r.tagName); sh('gh', ['release', 'delete', r.tagName, '--cleanup-tag', '-y']) }
console.log('Publicada la', v)
