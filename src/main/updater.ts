// Actualizaciones desde las releases publicas del repositorio (no hace falta ninguna credencial).
// Instalador de Windows y AppImage: descarga e instala con electron-updater (comprueba el hash sha512 de latest*.yml).
// .deb y version portable de Windows: solo avisa y abre la pagina de la release.
import { app, net, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/ipc'
import { compareVersions } from '../core/version'

const REPO = 'TheWolf1724/WolfMail_Reader'
const PAGE = `https://github.com/${REPO}/releases/latest`

let status: UpdateStatus = { state: 'idle', auto: false }
let notify: (s: UpdateStatus) => void = () => undefined
let configured = false

export function canAutoUpdate(): boolean {
  if (!app.isPackaged) return false
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_DIR
  if (process.platform === 'linux') return !!process.env.APPIMAGE
  return false
}

function set(p: Partial<UpdateStatus>): UpdateStatus {
  status = { ...status, auto: canAutoUpdate(), ...p }
  notify(status)
  return status
}

function configure(): void {
  if (configured) return
  configured = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = null
  autoUpdater.setFeedURL({ provider: 'github', owner: 'TheWolf1724', repo: 'WolfMail_Reader' })
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => set({ state: 'ready', version: i.version, percent: 100 }))
  autoUpdater.on('error', (e) => set({ state: 'error', message: e?.message ?? 'Error' }))
}

export function initUpdater(onChange: (s: UpdateStatus) => void): void {
  notify = onChange
  status = { state: 'idle', auto: canAutoUpdate() }
}

export function getUpdateStatus(): UpdateStatus { return status }

export async function checkForUpdate(): Promise<UpdateStatus> {
  if (status.state === 'checking' || status.state === 'downloading' || status.state === 'ready') return status
  set({ state: 'checking', message: undefined, percent: undefined })
  try {
    if (canAutoUpdate()) {
      configure()
      const r = await autoUpdater.checkForUpdates()
      const v = r?.updateInfo.version
      return v && compareVersions(v, app.getVersion()) > 0 ? set({ state: 'available', version: v }) : set({ state: 'none', version: undefined })
    }
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WolfMail' } })
    if (!res.ok) throw new Error(`GitHub ${res.status}`)
    const j = (await res.json()) as { tag_name?: string }
    const v = String(j.tag_name ?? '').replace(/^v/i, '')
    if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error('Respuesta no valida')
    return compareVersions(v, app.getVersion()) > 0 ? set({ state: 'available', version: v }) : set({ state: 'none', version: undefined })
  } catch (e) {
    return set({ state: 'error', message: (e as Error).message })
  }
}

/** Descarga (si se puede) o abre la pagina; con la descarga lista, reinicia para instalar. */
export async function installUpdate(): Promise<'downloading' | 'restarting' | 'opened' | 'error'> {
  try {
    if (!canAutoUpdate()) { await shell.openExternal(PAGE); return 'opened' }
    configure()
    if (status.state === 'ready') { setImmediate(() => autoUpdater.quitAndInstall(false, true)); return 'restarting' }
    if (status.state !== 'available') return 'error'
    set({ state: 'downloading', percent: 0 })
    void autoUpdater.downloadUpdate().catch((e: Error) => set({ state: 'error', message: e.message }))
    return 'downloading'
  } catch { return 'error' }
}
