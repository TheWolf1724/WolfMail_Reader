/// <reference types="electron-vite/node" />
import {
  app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeTheme, protocol, session, shell, utilityProcess,
  type MenuItemConstructorOptions, type UtilityProcess
} from 'electron'
import { checkForUpdate, getUpdateStatus, initUpdater, installUpdate } from './updater'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import MailComposer from 'nodemailer/lib/mail-composer'
import workerPath from './worker?modulePath'
import { findNative, lastNativeError, openLibrary, type LibraryApi } from '../core/engine'
import { quoteHead, replyBody, replyToAddresses } from '../core/reply'
import { PROVIDERS, refreshToken } from '../core/oauth'
import type { ImapAccount } from '../core/imap'
import type { ImportProgress, ListFilter, MessageFull, MessageRow, Settings } from '../core/types'
import type { ReplyOutcome, AccountView, AddPasswordAccount, AppInfo } from '../shared/ipc'
import { Store, type StoredAccount } from './store'
import { runOAuth } from './oauth-flow'

const isDev = !app.isPackaged
const SCHEME = 'wolfmail-att'
const ATT_URL = /^wolfmail-att:\/\/a\/(\d+)$/

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])

// ---------- Modo portable y carpeta de datos ----------
function resolveDataDir(): { dir: string; portable: boolean } {
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR ?? (process.env.APPIMAGE ? dirname(process.env.APPIMAGE) : dirname(app.getPath('exe')))
  const portableDir = join(exeDir, 'WolfMailData')
  if (!isDev && (existsSync(portableDir) || existsSync(join(exeDir, 'portable.flag')) || process.argv.includes('--portable') || !!process.env.PORTABLE_EXECUTABLE_DIR)) {
    return { dir: portableDir, portable: true }
  }
  return { dir: join(app.getPath('userData'), 'datos'), portable: false }
}

const SAFE_OPEN = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'txt', 'csv', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'zip', 'mp3', 'mp4', 'wav'])
const DANGEROUS = new Set([
  'exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'msp', 'js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'lnk', 'jar',
  'sh', 'bash', 'app', 'appimage', 'desktop', 'reg', 'hta', 'cpl', 'dll', 'pif', 'msc', 'apk', 'deb', 'rpm', 'run',
  'bin', 'command', 'scf', 'url', 'gadget', 'iso', 'dmg', 'pkg', 'inf', 'ocx', 'sys', 'chm', 'py', 'pl', 'rb'
])

let win: BrowserWindow | null = null
let lib: LibraryApi
let nativePath: string | null = null
let engine: 'rust' | 'ts' = 'ts'
let store: Store
let dataDir = ''
let portable = false
let worker: UtilityProcess | null = null
let tempJob: { jobId: number; paths: Set<string>; before: Set<number> } | null = null
let nextJob = 1
let activeJob = 0
const pendingOpen: string[] = []
const openDirs: string[] = []
/** Carpeta temporal con contenido del correo: se borra a los 15 minutos (si algo la mantiene abierta, al salir). */
function trackTemp(dir: string): void {
  openDirs.push(dir)
  setTimeout(() => {
    try { rmSync(dir, { recursive: true, force: true }); const i = openDirs.indexOf(dir); if (i >= 0) openDirs.splice(i, 1) } catch { /* se borra al salir */ }
  }, 15 * 60_000).unref()
}

const send = (channel: string, payload?: unknown): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// ---------- Utilidades ----------
const int = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`Parametro no valido: ${name}`)
  return v
}
const str = (v: unknown, name: string, max = 4096): string => {
  if (typeof v !== 'string' || v.length > max) throw new Error(`Parametro no valido: ${name}`)
  return v
}

function sanitizeFilter(f: unknown): ListFilter {
  const o = (f ?? {}) as Record<string, unknown>
  const out: ListFilter = {}
  if (o.sourceId !== undefined) out.sourceId = int(o.sourceId, 'sourceId')
  if (o.folderId !== undefined) out.folderId = int(o.folderId, 'folderId')
  if (typeof o.query === 'string') out.query = o.query.slice(0, 500)
  if (o.unreadOnly === true) out.unreadOnly = true
  if (o.withAttachments === true) out.withAttachments = true
  if (o.grouped === true) out.grouped = true
  if (o.sort === 'date-desc' || o.sort === 'date-asc' || o.sort === 'from' || o.sort === 'subject') out.sort = o.sort
  return out
}

/** Sustituye cid: por el esquema interno y devuelve el mensaje listo para mostrar. */
function present(m: MessageFull): MessageFull {
  if (!m.html) return m
  const byCid = new Map(m.attachments.filter((a) => a.cid).map((a) => [a.cid!.toLowerCase(), a.id]))
  const html = m.html.replace(/\bcid:([^"'\s)>]+)/gi, (full, cid: string) => {
    let key = cid
    try { key = decodeURIComponent(cid) } catch { /* cid mal codificado: se usa tal cual */ }
    const id = byCid.get(key.toLowerCase().replace(/^<|>$/g, ''))
    return id ? `${SCHEME}://a/${id}` : full
  })
  return { ...m, html }
}

// Nombres reservados de Windows (CON, NUL, COM1...) no se pueden crear como fichero.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i
const safeName = (n: string): string => {
  let c = n.replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/[\s.]+$/, '')
  if (c.length > 150) {
    // Se recorta el nombre, no la extension.
    const ext = extname(c).length <= 12 ? extname(c) : ''
    c = [...c.slice(0, c.length - ext.length)].slice(0, 150 - ext.length).join('') + ext
  }
  c = c || 'adjunto'
  return RESERVED.test(c) ? '_' + c : c
}

// ---------- Importacion y sincronizacion en proceso aparte ----------
function ensureWorker(): UtilityProcess {
  if (worker) return worker
  worker = utilityProcess.fork(workerPath, [], { serviceName: 'WolfMail importador' })
  worker.on('message', (m: { type: string; progress?: ImportProgress; result?: ImportProgress }) => {
    if (m.type === 'progress' && m.progress) send('progress', m.progress)
    if (m.type === 'done' && m.result) {
      activeJob = 0
      if (tempJob && tempJob.jobId === m.result.jobId) {
        try { for (const src of lib.listSources()) if (!tempJob.before.has(src.id) && src.path && tempJob.paths.has(src.path)) lib.markTemporary(src.id) } catch { /* se queda guardado */ }
        tempJob = null
      }
      send('progress', m.result)
      send('dataChanged')
    }
  })
  worker.on('exit', () => {
    if (activeJob) send('progress', { jobId: activeJob, file: '', phase: 'error', processed: 0, added: 0, duplicates: 0, failed: 1, message: 'El proceso de importacion se detuvo inesperadamente.' } satisfies ImportProgress)
    activeJob = 0
    tempJob = null
    worker = null
  })
  return worker
}

function startJob(msg: Record<string, unknown>): number {
  if (activeJob) throw new Error('Ya hay una importacion en curso. Espere a que termine o cancelela.')
  const jobId = nextJob++
  activeJob = jobId
  ensureWorker().postMessage({ ...msg, jobId, dir: dataDir, nativePath })
  return jobId
}

// ---------- Cuentas ----------
const view = (a: StoredAccount): AccountView => ({
  id: a.id, label: a.label, user: a.user, provider: a.provider, secretStored: !!a.secret
})

async function imapAccountFor(a: StoredAccount): Promise<ImapAccount> {
  const secret = store.getSecret(a)
  if (!secret) throw new Error('No hay credenciales guardadas para esta cuenta. Vuelva a anadirla.')
  if (a.provider === 'imap') {
    return { id: a.id, label: a.label, host: a.host, port: a.port, secure: a.secure, user: a.user, auth: { kind: 'password', password: secret } }
  }
  const parsed = JSON.parse(secret) as { clientId: string; clientSecret?: string; refresh: string }
  const { clientId, clientSecret } = parsed
  const t = await refreshToken(a.provider, clientId, clientSecret, parsed.refresh)
  if (t.refreshToken && t.refreshToken !== parsed.refresh) {
    store.putSecret(a, JSON.stringify({ clientId, clientSecret, refresh: t.refreshToken }))
    store.saveAccounts()
  }
  return { id: a.id, label: a.label, host: a.host, port: a.port, secure: true, user: a.user, auth: { kind: 'oauth', accessToken: t.accessToken } }
}

// ---------- Ventana ----------
function createWindow(): void {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 760, minHeight: 520, show: false,
    title: 'WolfMail', backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false
    }
  })
  // Si 'ready-to-show' no llega (algunos entornos graficos sin aceleracion), la ventana se muestra igualmente.
  const reveal = (): void => { if (win && !win.isDestroyed() && !win.isVisible()) win.show() }
  win.once('ready-to-show', reveal)
  win.webContents.once('did-finish-load', () => setTimeout(reveal, 400))
  win.on('closed', () => { win = null })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('did-finish-load', () => {
    if (pendingOpen.length) send('openPaths', pendingOpen.splice(0))
  })
  if (isDev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const MENU_EN: Record<string, string> = {
  'Archivo': 'File', 'Abrir archivos...': 'Open files...', 'Abrir carpeta...': 'Open folder...', 'Cuentas...': 'Accounts...',
  'Imprimir mensaje...': 'Print message...', 'Responder': 'Reply', 'Responder a todos': 'Reply all', 'Reenviar': 'Forward', 'Salir': 'Quit',
  'Edicion': 'Edit', 'Deshacer': 'Undo', 'Rehacer': 'Redo', 'Cortar': 'Cut', 'Copiar': 'Copy', 'Pegar': 'Paste', 'Seleccionar todo': 'Select all', 'Buscar': 'Search',
  'Ver': 'View', 'Ajustes...': 'Settings...', 'Aumentar zoom': 'Zoom in', 'Reducir zoom': 'Zoom out', 'Zoom normal': 'Actual size', 'Pantalla completa': 'Full screen',
  'Ayuda': 'Help', 'Atajos de teclado': 'Keyboard shortcuts', 'Acerca de WolfMail': 'About WolfMail'
}

/** Traduce las etiquetas del menu segun el idioma de los ajustes (la plantilla se escribe en espanol). */
function localizeMenu(items: MenuItemConstructorOptions[], lang: string): MenuItemConstructorOptions[] {
  if (lang !== 'en') return items
  return items.map((i) => ({ ...i, label: i.label ? (MENU_EN[i.label] ?? i.label) : i.label, submenu: Array.isArray(i.submenu) ? localizeMenu(i.submenu as MenuItemConstructorOptions[], lang) : i.submenu }))
}

function buildMenu(): void {
  const action = (a: string) => (): void => send('menu', a)
  const t: MenuItemConstructorOptions[] = [
    { label: 'Archivo', submenu: [
      { label: 'Abrir archivos...', accelerator: 'CmdOrCtrl+O', click: action('open-files') },
      { label: 'Abrir carpeta...', accelerator: 'CmdOrCtrl+Shift+O', click: action('open-folder') },
      { label: 'Cuentas...', click: action('accounts') },
      { label: 'Imprimir mensaje...', accelerator: 'CmdOrCtrl+P', click: action('print') },
      { label: 'Responder', accelerator: 'CmdOrCtrl+R', click: action('reply') },
      { label: 'Responder a todos', accelerator: 'CmdOrCtrl+Shift+R', click: action('reply-all') },
      { label: 'Reenviar', accelerator: 'CmdOrCtrl+Shift+F', click: action('forward') },
      { type: 'separator' }, { role: 'quit', label: 'Salir' }
    ] },
    { label: 'Edicion', submenu: [
      { role: 'undo', label: 'Deshacer' }, { role: 'redo', label: 'Rehacer' }, { type: 'separator' },
      { role: 'cut', label: 'Cortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Pegar' }, { role: 'selectAll', label: 'Seleccionar todo' },
      { label: 'Buscar', accelerator: 'CmdOrCtrl+F', click: action('search') }
    ] },
    { label: 'Ver', submenu: [
      { label: 'Ajustes...', accelerator: 'CmdOrCtrl+,', click: action('settings') },
      { type: 'separator' }, { role: 'zoomIn', label: 'Aumentar zoom' }, { role: 'zoomOut', label: 'Reducir zoom' },
      { role: 'resetZoom', label: 'Zoom normal' }, { type: 'separator' }, { role: 'togglefullscreen', label: 'Pantalla completa' },
      ...(isDev ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : [])
    ] },
    { label: 'Ayuda', submenu: [
      { label: 'Atajos de teclado', accelerator: 'F1', click: action('help') },
      { label: 'Acerca de WolfMail', click: action('about') }
    ] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(localizeMenu(t, store?.settings.language ?? 'es')))
}

// ---------- IPC ----------
function handle(channel: string, fn: (...args: unknown[]) => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async (event, ...args) => {
    const u = event.senderFrame?.url ?? ''
    const ok = u.startsWith('file://') || (isDev && /^http:\/\/localhost:\d+\//.test(u))
    if (!ok) throw new Error('Origen no permitido')
    return fn(...args)
  })
}

/** Mensaje de la biblioteca -> .eml (sin inventar fecha si no se conoce). */
async function buildEml(m: MessageFull): Promise<Buffer> {
  const attachments = m.attachments.map((a) => lib.readAttachment(a.id)).filter(Boolean).map((a) => ({
    filename: a!.info.name, content: a!.data, contentType: a!.info.mime, cid: a!.info.cid ?? undefined,
    contentDisposition: (a!.info.inline ? 'inline' : 'attachment') as 'inline' | 'attachment'
  }))
  const addrs = (l: { name: string; email: string }[]): { name: string; address: string }[] => l.map((x) => ({ name: x.name, address: x.email }))
  const mail = new MailComposer({
    from: m.fromEmail ? { name: m.fromName, address: m.fromEmail } : undefined,
    to: addrs(m.to), cc: addrs(m.cc), subject: m.subject, date: m.date ? new Date(m.date) : undefined,
    text: m.text, html: m.html ?? undefined, attachments
  })
  let buf: Buffer = await new Promise((res, rej) => mail.compile().build((e, b) => (e ? rej(e) : res(b))))
  // Sin fecha conocida no se inventa la de hoy: se quita la cabecera Date que anade el generador.
  if (!m.date) {
    const sep = buf.indexOf('\r\n\r\n')
    const head = buf.subarray(0, sep).toString('latin1').replace(/^Date:[^\r\n]*(?:\r\n[ \t][^\r\n]*)*\r\n/m, '')
    buf = Buffer.concat([Buffer.from(head, 'latin1'), buf.subarray(sep)])
  }
  return buf
}

function registerIpc(): void {
  handle('appInfo', (): AppInfo => ({ version: app.getVersion(), portable, dataDir, secureStorage: Store.canEncrypt(), platform: process.platform, engine }))
  handle('stats', () => lib.stats())
  handle('listSources', () => lib.listSources())
  handle('listFolders', (id) => lib.listFolders(int(id, 'sourceId')))
  handle('count', (f) => lib.count(sanitizeFilter(f)))
  handle('list', (f, off, lim) => lib.list(sanitizeFilter(f), int(off, 'offset'), Math.min(int(lim, 'limit'), 500)))
  handle('getMessage', (id) => { const m = lib.getMessage(int(id, 'id')); return m ? present(m) : null })
  handle('getThread', (t) => lib.getThread(str(t, 'threadId', 100)).map(present))
  handle('markRead', (id, read) => lib.markRead(int(id, 'id'), read === true))
  // Etiquetas locales del usuario: solo tocan la biblioteca de WolfMail, nunca la cuenta ni el fichero de origen.
  handle('addLabel', (id, label) => { const i = int(id, 'id'); lib.addUserLabel(i, str(label, 'label', 200)); return lib.getMessage(i)?.userLabels ?? [] })
  handle('removeLabel', (id, label) => { const i = int(id, 'id'); lib.removeUserLabel(i, str(label, 'label', 200)); return lib.getMessage(i)?.userLabels ?? [] })
  handle('listLabels', () => lib.listUserLabels())
  handle('removeSource', (id) => {
    if (activeJob) throw new Error('Hay una importacion en curso: espere a que termine o cancelela.')
    lib.removeSource(int(id, 'sourceId')); lib.compact(); send('dataChanged')
  })

  handle('pickFiles', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Abrir archivos de correo', properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Correo (msg, eml, mbox, pst, ost, emlx)', extensions: ['msg', 'eml', 'emlx', 'mbox', 'mbx', 'pst', 'ost', 'oft'] },
        { name: 'Todos los archivos', extensions: ['*'] }
      ]
    })
    return r.canceled ? [] : r.filePaths
  })
  handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Abrir carpeta de correo', properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('startImport', (paths, temporary) => {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) throw new Error('Lista de rutas no valida')
    const list = paths.map((p) => str(p, 'ruta', 4096))
    const jobId = startJob({ type: 'import', paths: list })
    // Solo se marcan como temporales los origenes que este trabajo crea: uno ya guardado por el usuario nunca se elimina.
    if (temporary === true) tempJob = { jobId, paths: new Set(list), before: new Set(lib.listSources().map((s) => s.id)) }
    return jobId
  })
  handle('cancelJob', () => { worker?.postMessage({ type: 'cancel' }) })

  handle('saveAllAttachments', async (id) => {
    const m = lib.getMessage(int(id, 'id'))
    if (!m) return null
    const list = m.attachments.filter((a) => !a.inline || !a.cid)
    if (!list.length) return null
    const r = await dialog.showOpenDialog(win!, { title: 'Guardar adjuntos en la carpeta', properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const dir = r.filePaths[0]
    let n = 0
    for (const info of list) {
      const a = lib.readAttachment(info.id)
      if (!a) continue
      // Nunca se sobrescribe: si el nombre existe se anade (2), (3)...
      const base = safeName(a.info.name)
      const ext = extname(base)
      const stem = ext ? base.slice(0, -ext.length) : base
      let file = join(dir, base)
      for (let i = 2; existsSync(file) && i < 1000; i++) file = join(dir, `${stem} (${i})${ext}`)
      writeFileSync(file, a.data, { flag: 'wx' })
      n++
    }
    return { dir, count: n }
  })
  handle('saveAttachment', async (id) => {
    const a = lib.readAttachment(int(id, 'id'))
    if (!a) return null
    const r = await dialog.showSaveDialog(win!, { title: 'Guardar adjunto', defaultPath: safeName(a.info.name) })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, a.data)
    return r.filePath
  })
  handle('openAttachment', async (id) => {
    const a = lib.readAttachment(int(id, 'id'))
    if (!a) return 'error'
    const ext = extname(a.info.name.replace(/[\s.]+$/, '')).slice(1).toLowerCase()
    // Un mensaje adjunto (.msg/.eml) se abre dentro de WolfMail: se lee como correo, no se ejecuta.
    if (ext === 'msg' || ext === 'eml') {
      if (activeJob) return 'busy'
      const dir = mkdtempSync(join(app.getPath('temp'), 'wolfmail-abrir-'))
      trackTemp(dir)
      const file = join(dir, safeName(a.info.name.replace(/\.(msg|eml)$/i, '')) + '.' + ext)
      writeFileSync(file, a.data, { mode: 0o600 })
      startJob({ type: 'import', paths: [file] })
      return 'imported'
    }
    // Lista blanca: html, svg, macros y cualquier formato desconocido solo se pueden guardar.
    if (DANGEROUS.has(ext) || !SAFE_OPEN.has(ext)) return 'blocked'
    const dir = mkdtempSync(join(app.getPath('temp'), 'wolfmail-abrir-'))
    trackTemp(dir)
    const file = join(dir, `${a.info.id}-${safeName(a.info.name)}`)
    writeFileSync(file, a.data, { mode: 0o600 })
    return (await shell.openPath(file)) === '' ? 'opened' : 'error'
  })
  handle('openExternal', async (url) => {
    const u = new URL(str(url, 'url', 8192))
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) return false
    if (u.protocol === 'mailto:') for (const k of [...u.searchParams.keys()]) if (!['subject', 'body', 'cc', 'bcc'].includes(k.toLowerCase())) u.searchParams.delete(k)
    await shell.openExternal(u.toString())
    return true
  })
  handle('exportPdf', (id) => exportPdf(int(id, 'id')))
  handle('openReply', (html, text) => openReply(html, text))
  handle('printMessage', (id) => printMessage(int(id, 'id')))
  handle('replyMessage', (id, mode) => {
    if (mode !== 'reply' && mode !== 'all' && mode !== 'forward') throw new Error('Modo no valido')
    return replyMessage(int(id, 'id'), mode)
  })
  handle('saveSource', async (id) => {
    const m = lib.getMessage(int(id, 'id'))
    if (!m) return null
    const r = await dialog.showSaveDialog(win!, { title: 'Guardar como .eml', defaultPath: safeName(m.subject || 'mensaje') + '.eml', filters: [{ name: 'Mensaje (.eml)', extensions: ['eml'] }] })
    if (r.canceled || !r.filePath) return null
    const buf = await buildEml(m)
    writeFileSync(r.filePath, buf)
    return r.filePath
  })

  // Exporta los mensajes de la busqueda actual como ficheros .eml en una carpeta elegida (maximo 5000, nunca sobrescribe).
  handle('exportResults', async (f) => {
    const filter = { ...sanitizeFilter(f), grouped: false }
    const total = lib.count(filter)
    if (!total) return null
    // Solo en pruebas (fuera del paquete): carpeta fija en vez del dialogo.
    const testDir = !app.isPackaged ? process.env.WOLFMAIL_EXPORT_DIR : undefined
    let dir = testDir ?? ''
    if (!dir) {
      const r = await dialog.showOpenDialog(win!, { title: 'Exportar resultados a una carpeta', properties: ['openDirectory', 'createDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      dir = r.filePaths[0]
    }
    if (testDir) mkdirSync(dir, { recursive: true })
    const rows: MessageRow[] = []
    for (let off = 0; off < Math.min(total, 5000); off += 500) rows.push(...lib.list(filter, off, 500))
    let n = 0
    for (const row of rows.slice(0, 5000)) {
      const m = lib.getMessage(row.id)
      if (!m) continue
      const base = `${String(n + 1).padStart(4, '0')}-${safeName(m.subject || 'mensaje').slice(0, 80)}`
      try { writeFileSync(join(dir, base + '.eml'), await buildEml(m), { flag: 'wx' }); n++ } catch { /* ya existe o no se pudo escribir: se sigue con el resto */ }
    }
    return { count: n, dir, truncated: total > 5000 }
  })

  handle('checkUpdate', () => checkForUpdate())
  handle('updateStatus', () => getUpdateStatus())
  handle('installUpdate', () => {
    if (activeJob) throw new Error('Hay una importacion en curso: espere a que termine.')
    return installUpdate()
  })
  handle('getSettings', () => store.settings)
  handle('setSettings', (patch) => {
    const p = patch as Partial<Settings>
    const clean: Partial<Settings> = {}
    if (p.theme === 'light' || p.theme === 'dark' || p.theme === 'system') clean.theme = p.theme
    if (p.language === 'es' || p.language === 'en') clean.language = p.language
    if (typeof p.fontScale === 'number') clean.fontScale = Math.min(1.6, Math.max(0.85, p.fontScale))
    if (p.density === 'comfortable' || p.density === 'compact') clean.density = p.density
    if (typeof p.grouped === 'boolean') clean.grouped = p.grouped
    if (p.loadRemoteImages === 'never' || p.loadRemoteImages === 'ask') clean.loadRemoteImages = p.loadRemoteImages
    if (typeof p.checkUpdates === 'boolean') clean.checkUpdates = p.checkUpdates
    if (p.replyQuote === 'rich' || p.replyQuote === 'text') clean.replyQuote = p.replyQuote
    if (p.readingPane === 'right' || p.readingPane === 'bottom') clean.readingPane = p.readingPane
    if (p.openedFiles === 'keep' || p.openedFiles === 'temporary') clean.openedFiles = p.openedFiles
    const prevLang = store.settings.language
    const s = store.setSettings(clean)
    nativeTheme.themeSource = s.theme
    if (s.language !== prevLang) buildMenu()
    return s
  })
  handle('systemPrefersDark', () => nativeTheme.shouldUseDarkColors)

  handle('listAccounts', () => store.accounts.map(view))
  handle('addPasswordAccount', (a) => {
    const o = a as AddPasswordAccount
    const acc: StoredAccount = {
      id: randomUUID(), label: str(o.label, 'label', 100) || str(o.user, 'user', 200), user: str(o.user, 'user', 200),
      provider: 'imap', host: str(o.host, 'host', 200), port: int(o.port, 'port'), secure: o.secure !== false
    }
    store.putSecret(acc, str(o.password, 'password', 500))
    store.accounts.push(acc)
    store.saveAccounts()
    return view(acc)
  })
  handle('startOAuth', async (provider, clientId, clientSecret, user) => {
    if (provider !== 'google' && provider !== 'microsoft') throw new Error('Proveedor no valido')
    const cid = str(clientId, 'clientId', 300).trim()
    if (!cid) throw new Error('Falta el identificador de cliente (client ID).')
    const sec = str(clientSecret, 'clientSecret', 300).trim() || undefined
    const email = str(user, 'user', 200).trim()
    const t = await runOAuth(provider, cid, sec, email)
    if (!t.refreshToken) throw new Error('El proveedor no devolvio permiso de acceso continuado (refresh token).')
    const cfg = PROVIDERS[provider]
    const acc: StoredAccount = {
      id: randomUUID(), label: email || (provider === 'google' ? 'Gmail' : 'Outlook'), user: email, provider,
      host: cfg.imapHost, port: cfg.imapPort, secure: true, clientId: cid
    }
    store.putSecret(acc, JSON.stringify({ clientId: cid, clientSecret: sec, refresh: t.refreshToken }))
    store.accounts.push(acc)
    store.saveAccounts()
    return view(acc)
  })
  handle('removeAccount', (id) => store.removeAccount(str(id, 'id', 100)))
  handle('syncAccount', async (id) => {
    const acc = store.accounts.find((a) => a.id === str(id, 'id', 100))
    if (!acc) throw new Error('Cuenta no encontrada')
    const account = await imapAccountFor(acc)
    return startJob({ type: 'sync', account })
  })
}

function buildPrintDoc(m: MessageFull): string {
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  const p = present(m)
  const fmt = (l: { name: string; email: string }[]): string => esc(l.map((x) => (x.name ? `${x.name} <${x.email}>` : x.email)).join(', '))
  const en = store.settings.language === 'en'
  const L = en ? { subj: '(no subject)', from: 'From', to: 'To', date: 'Date', att: 'Attachments', loc: 'en-US' } : { subj: '(sin asunto)', from: 'De', to: 'Para', date: 'Fecha', att: 'Adjuntos', loc: 'es-ES' }
  const body = p.html ? p.html.replace(/<\/?(?:base|meta|link|script|iframe|frame|object|embed|form|svg)\b[^>]*>/gi, '') : `<pre style="white-space:pre-wrap;font:inherit">${esc(p.text)}</pre>`
  const atts = m.attachments.filter((x) => !x.inline || !x.cid).map((x) => esc(x.name)).join(', ')
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${SCHEME}: data:; style-src 'unsafe-inline'">
<style>body{font:13px/1.45 system-ui,sans-serif;color:#111;margin:0}h1{font-size:18px;margin:0 0 8px}dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:0 0 14px;padding-bottom:10px;border-bottom:1px solid #999}dt{color:#555}dd{margin:0}</style></head>
<body><h1>${esc(p.subject || L.subj)}</h1><dl><dt>${L.from}</dt><dd>${esc(p.fromName ? `${p.fromName} <${p.fromEmail}>` : p.fromEmail)}</dd><dt>${L.to}</dt><dd>${fmt(p.to)}</dd>${p.cc.length ? `<dt>Cc</dt><dd>${fmt(p.cc)}</dd>` : ''}<dt>${L.date}</dt><dd>${p.date ? esc(new Date(p.date).toLocaleString(L.loc)) : ''}</dd>${atts ? `<dt>${L.att}</dt><dd>${atts}</dd>` : ''}</dl>${body}</body></html>`
}

// Ventana oculta sin JavaScript y sin red: el HTML del correo no puede ejecutar nada ni navegar.
let printGuard = false
async function withPrintWindow<T>(m: MessageFull, fn: (w: BrowserWindow) => Promise<T>): Promise<T> {
  if (!printGuard) {
    printGuard = true
    session.fromPartition('pdf-export').webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(data|file|wolfmail-att):/i.test(d.url) }))
  }
  const dir = mkdtempSync(join(app.getPath('temp'), 'wolfmail-doc-'))
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, partition: 'pdf-export' } })
  const first = join(dir, 'mensaje.html')
  let loaded = false
  const block = (e: { preventDefault(): void }, url: string): void => { if (loaded || url !== pathToFileURL(first).toString()) e.preventDefault() }
  w.webContents.on('will-navigate', block)
  w.webContents.on('will-redirect', block)
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    writeFileSync(first, buildPrintDoc(m), { mode: 0o600 })
    await w.loadFile(first)
    loaded = true
    return await fn(w)
  } finally {
    w.destroy()
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* nada */ }
  }
}

async function exportPdf(id: number): Promise<string | null> {
  const m = lib.getMessage(id)
  if (!m) return null
  const r = await dialog.showSaveDialog(win!, { title: 'Exportar a PDF', defaultPath: safeName(m.subject || 'mensaje') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  if (r.canceled || !r.filePath) return null
  const file = r.filePath
  return withPrintWindow(m, async (w) => {
    writeFileSync(file, await w.webContents.printToPDF({ pageSize: 'A4', printBackground: false }))
    return file
  })
}

/** Imprime con el dialogo del sistema. En Linux no hay dialogo fiable: se abre un PDF temporal en el visor. */
async function printMessage(id: number): Promise<'printed' | 'cancelled' | 'viewer' | 'error'> {
  const m = lib.getMessage(id)
  if (!m) return 'error'
  return withPrintWindow(m, async (w) => {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      return new Promise((resolve) => {
        w.webContents.print({ silent: false, printBackground: false }, (ok, why) => resolve(ok ? 'printed' : why === 'cancelled' || why === 'Print job canceled' ? 'cancelled' : 'error'))
      })
    }
    const dir = mkdtempSync(join(app.getPath('temp'), 'wolfmail-imprimir-'))
    trackTemp(dir)
    const file = join(dir, safeName(m.subject || 'mensaje') + '.pdf')
    writeFileSync(file, await w.webContents.printToPDF({ pageSize: 'A4', printBackground: false }), { mode: 0o600 })
    return (await shell.openPath(file)) === '' ? 'viewer' : 'error'
  })
}

/** Responde o reenvia abriendo el cliente de correo del sistema (mailto:). WolfMail no envia correo. */
/** HTML del mensaje con las imagenes incrustadas (cid:) convertidas a data: para poder pegarlo en otro programa. */
function inlineImages(m: MessageFull): string | null {
  if (!m.html) return null
  const byCid = new Map(m.attachments.filter((a) => a.cid).map((a) => [a.cid!.toLowerCase(), a.id]))
  let budget = 8 * 1024 * 1024
  return m.html.replace(/\bcid:([^"'\s)>]+)/gi, (full, cid: string) => {
    let key = cid
    try { key = decodeURIComponent(cid) } catch { /* se usa tal cual */ }
    const id = byCid.get(key.toLowerCase().replace(/^<|>$/g, ''))
    const a = id ? lib.readAttachment(id) : null
    if (!a || !/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.info.mime) || a.data.byteLength > budget) return full
    budget -= a.data.byteLength
    return `data:${a.info.mime};base64,${Buffer.from(a.data).toString('base64')}`
  })
}

let pendingMailto: string | null = null

/** Segundo paso: deja la cita en el portapapeles (antes de que el programa de correo robe el foco) y abre el borrador. */
async function openReply(html: unknown, text: unknown): Promise<boolean> {
  const url = pendingMailto
  pendingMailto = null
  if (!url) return false
  if (typeof text === 'string' && text.length > 0 && text.length < 20_000_000) {
    const items: Record<string, Blob> = { 'text/plain': new Blob([text], { type: 'text/plain' }) }
    if (typeof html === 'string' && html.length < 20_000_000) items['text/html'] = new Blob([html], { type: 'text/html' })
    try { await clipboard.write([new ClipboardItem(items)]) } catch { try { clipboard.writeText(text) } catch { /* sin portapapeles */ } }
  }
  // Pruebas automaticas: nunca se abre el programa de correo; la cita se vuelca a un fichero.
  if (process.env.WOLFMAIL_NO_OPEN && !app.isPackaged) {
    writeFileSync(process.env.WOLFMAIL_NO_OPEN, JSON.stringify({ url, html, text }))
    return true
  }
  try { await shell.openExternal(url) } catch { return false }
  return true
}

async function replyMessage(id: number, mode: 'reply' | 'all' | 'forward'): Promise<ReplyOutcome> {
  const m = lib.getMessage(id)
  if (!m) return { ok: false, truncated: false, full: '', rich: false, intro: '', html: null }
  const own = new Set(store.accounts.map((a) => (a.user ?? '').toLowerCase()).filter(Boolean))
  const seen = new Set<string>()
  const pick = (l: { name: string; email: string }[]): string[] => l.filter((x) => {
    const k = x.email.toLowerCase()
    if (!k || seen.has(k) || own.has(k)) return false
    seen.add(k)
    return true
  }).map((x) => x.email)
  let to: string[] = []
  let cc: string[] = []
  if (mode !== 'forward') {
    const mine = own.has(m.fromEmail.toLowerCase())
    // Si el mensaje es propio (carpeta Enviados), se responde a sus destinatarios.
    const rt = replyToAddresses(m.headers)
    to = mine ? pick(m.to) : pick(rt.length ? rt : m.fromEmail ? [{ name: m.fromName, email: m.fromEmail }] : [])
    if (mode === 'all') { if (!mine) to.push(...pick(m.to)); cc = pick(m.cc) }
    if (!to.length && m.fromEmail) to = [m.fromEmail]
  }
  const PFX = /^(?:\s*(?:re|rv|aw|sv|vs|antw|fwd?|reenv|wg|tr):\s*)+/i
  const subject = ((mode === 'forward' ? 'Fwd: ' : 'Re: ') + (m.subject || '').replace(PFX, '')).slice(0, 250)
  const who = m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail
  // Algunos clientes (Windows) rechazan mailto largos: el citado se recorta en un limite de linea.
  const r = replyBody({ mode: mode === 'forward' ? 'forward' : 'reply', text: m.text, who, date: m.date, subject: m.subject, to: m.to.map((x) => x.email).join(', '), lang: store.settings.language, max: process.platform === 'win32' ? 1900 : 8000 })
  const rich = store.settings.replyQuote !== 'text'
  const hd = { mode: mode === 'forward' ? 'forward' as const : 'reply' as const, who, date: m.date, subject: m.subject, to: m.to.map((x) => x.email).join(', '), lang: store.settings.language }
  const q = [`subject=${encodeURIComponent(subject)}`]
  if (!rich) q.push(`body=${encodeURIComponent(r.body).replace(/%0A/g, '%0D%0A')}`)
  if (cc.length) q.push(`cc=${encodeURIComponent(cc.join(','))}`)
  pendingMailto = `mailto:${to.map(encodeURIComponent).join(',')}?${q.join('&')}`
  return rich
    ? { ok: true, truncated: false, full: replyBody({ ...hd, text: m.text, max: 1e9 }).full, rich: true, intro: quoteHead(hd), html: inlineImages(m) }
    : { ok: true, truncated: r.truncated, full: r.full, rich: false, intro: '', html: null }
}

// ---------- Arranque ----------
const earlyDir = resolveDataDir()
if (earlyDir.portable) app.setPath('userData', join(earlyDir.dir, 'electron'))
const lock = app.requestSingleInstanceLock()
if (!lock) app.quit()
else {
  const collect = (argv: string[]): string[] => argv.slice(isDev ? 2 : 1).filter((a) => !a.startsWith('-') && existsSync(a))
  app.on('second-instance', (_e, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus() }
    const p = collect(argv)
    if (p.length) send('openPaths', p)
  })

  void app.whenReady().then(async () => {
    await Store.init()
    const d = earlyDir
    dataDir = d.dir
    portable = d.portable
    mkdirSync(dataDir, { recursive: true })
    nativePath = findNative([join(process.resourcesPath ?? '', 'native'), join(app.getAppPath(), 'native'), join(app.getAppPath(), '..', 'native')])
    const opened = openLibrary(dataDir, nativePath)
    lib = opened.lib
    engine = opened.engine
    if (engine === 'ts' && nativePath) console.warn(`[WolfMail] Motor nativo no disponible, se usa TypeScript: ${lastNativeError() ?? 'desconocido'}`)
    try { lib.purgeTemporary() } catch { /* se reintenta en el proximo arranque */ }
    store = new Store(dataDir)
    nativeTheme.themeSource = store.settings.theme
    nativeTheme.on('updated', () => send('systemTheme', nativeTheme.shouldUseDarkColors))

    // Todo permiso de navegador (camara, notificaciones, etc.) denegado: un lector no los necesita.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    session.defaultSession.setPermissionCheckHandler(() => false)

    const attHandler = (req: Request): Response => {
      const m = ATT_URL.exec(req.url)
      if (!m) return new Response('No encontrado', { status: 404 })
      const a = lib.readAttachment(Number(m[1]))
      if (!a || !/^image\/(png|jpe?g|gif|webp|bmp|svg\+xml|x-icon|avif)$/i.test(a.info.mime)) return new Response('No permitido', { status: 403 })
      return new Response(new Uint8Array(a.data), {
        headers: { 'Content-Type': a.info.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" }
      })
    }
    protocol.handle(SCHEME, attHandler)
    session.fromPartition('pdf-export').protocol.handle(SCHEME, attHandler)

    initUpdater((s) => send('updateEvent', s))
    registerIpc()
    buildMenu()
    pendingOpen.push(...collect(process.argv))
    createWindow()
    // Solo consulta la version publicada; nada se descarga ni instala sin que el usuario lo pida.
    if (store.settings.checkUpdates && app.isPackaged) setTimeout(() => { void checkForUpdate() }, 8000)
  }).catch((e: unknown) => {
    dialog.showErrorBox('WolfMail', `No se pudo iniciar: ${(e as Error).message}`)
    app.exit(1)
  })

  // Temporales de sesiones anteriores que no llegaron a borrarse (cierre forzado).
  try {
    for (const n of readdirSync(app.getPath('temp'))) if (/^wolfmail-(abrir|imprimir|doc)-/.test(n)) rmSync(join(app.getPath('temp'), n), { recursive: true, force: true })
  } catch { /* nada */ }
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    worker?.kill()
    try { if (!activeJob) lib?.purgeTemporary() } catch { /* nada */ }
    for (const d of openDirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* nada */ } }
    try { lib?.close() } catch { /* nada */ }
  })
}

