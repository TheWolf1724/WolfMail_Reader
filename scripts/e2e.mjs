// Prueba de humo de la aplicacion real. Uso: xvfb-run -a node scripts/e2e.mjs [carpeta-capturas]
import { launch } from './cdp.mjs'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2] ?? join(process.cwd(), 'tests', '.tmp')
mkdirSync(out, { recursive: true })
const fixtures = join(process.cwd(), 'tests', 'fixtures')
const eml = join(out, 'html.eml')
writeFileSync(eml, [
  'Message-ID: <e2e1@x>', 'From: "Ana Garcia" <ana@example.com>', 'To: luis@example.com', 'Subject: Prueba HTML con acentos y imagen remota',
  'Date: Mon, 02 Mar 2020 10:00:00 +0000', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '',
  '<h2>Hola</h2><p>Esto es <b>negrita</b>. <a href="https://example.com/x">enlace</a></p><img src="https://tracker.example.com/p.gif" width="10" height="10">',
  '<script>document.title="HACKEADO"</script><form action="https://evil.example"><input name=a></form>', ''
].join('\r\n'))

const inner = ['Message-ID: <inner@x>', 'From: Luis <luis@example.com>', 'To: ana@example.com', 'Subject: Mensaje interior', 'Date: Tue, 03 Mar 2020 10:00:00 +0000', 'Content-Type: text/plain', '', 'Texto del mensaje adjunto.', ''].join('\r\n')
writeFileSync(join(out, 'outer.eml'), ['Message-ID: <outer@x>', 'From: Ana <ana@example.com>', 'To: luis@example.com', 'Subject: Mensaje con adjunto eml', 'Date: Tue, 03 Mar 2020 09:00:00 +0000', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=B', '', '--B', 'Content-Type: text/plain', '', 'Mira el adjunto', '--B', 'Content-Type: message/rfc822; name="interior.eml"', 'Content-Disposition: attachment; filename="interior.eml"', '', inner, '--B', 'Content-Type: text/plain; name="nota.txt"', 'Content-Disposition: attachment; filename="nota.txt"', '', 'nota', '--B--', ''].join('\r\n'))
const exportDir = join(out, 'exportados')
const app = await launch({ env: { WOLFMAIL_NO_OPEN: join(out, 'nunca-abrir.json'), WOLFMAIL_EXPORT_DIR: exportDir } })
const results = []
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(ok ? 'OK   ' : 'FALLO', name, extra) }
const call = (expr) => app.evaluate(`(async()=>{${expr}})()`)
const key = async (k, code = k, mods = 0) => {
  await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers: mods, windowsVirtualKeyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : ({ ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Home: 36, End: 35, F6: 117 })[k] })
  await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code })
}
try {
  await app.sleep(1500)
  check('pantalla de bienvenida vacia', await call(`return document.body.innerText.includes('Bienvenido')`))
  const wantEngine = process.env.WOLFMAIL_ENGINE === 'ts' ? 'ts' : existsSync(join(process.cwd(), 'native')) && readdirSync(join(process.cwd(), 'native')).some((f) => f.endsWith('.node')) ? 'rust' : 'ts'
  check(`motor de la biblioteca: ${wantEngine}`, (await call(`return (await window.wolf.appInfo()).engine`)) === wantEngine)
  await app.shot(join(out, '01-bienvenida.png'))

  // Arrastrar y soltar un fichero real sobre la ventana.
  const drag = { items: [], files: [eml], dragOperationsMask: 1 }
  await app.send('Input.dispatchDragEvent', { type: 'dragEnter', x: 400, y: 300, data: drag })
  await app.sleep(200)
  check('overlay de arrastre visible', await call(`return !!document.querySelector('.dropzone-overlay')`))
  await app.send('Input.dispatchDragEvent', { type: 'dragOver', x: 400, y: 300, data: drag })
  await app.send('Input.dispatchDragEvent', { type: 'drop', x: 400, y: 300, data: drag })
  for (let i = 0; i < 20; i++) { await app.sleep(300); if (await call(`return (await window.wolf.stats()).messages >= 1`)) break }
  check('soltar un fichero lo importa', await call(`return (await window.wolf.stats()).messages`) === 1)
  await app.sleep(1200)
  check('al soltar un unico fichero se muestra su mensaje', await call(`return (document.querySelector('.reader-top h2')?.textContent ?? '').includes('Prueba HTML')`))
  check('overlay desaparece al soltar', await call(`return !document.querySelector('.dropzone-overlay')`))
  await call(`return window.wolf.startImport(['${fixtures}/test.msg','${eml}','${process.cwd()}/node_modules/pst-extractor/example/testdata/enron.pst'])`)
  for (let i = 0; i < 40; i++) { await app.sleep(500); if (await call(`return (await window.wolf.stats()).messages >= 73`)) break }
  await app.sleep(800)
  check('importacion de msg + eml + pst', await call(`return (await window.wolf.stats()).messages`) === 73)
  await app.shot(join(out, '02-lista.png'))

  // Abrir un mensaje adjunto (.eml) dentro de la propia aplicacion.
  await call(`return window.wolf.startImport(['${join(out, 'outer.eml')}'])`)
  for (let i = 0; i < 20; i++) { await app.sleep(300); if (await call(`return (await window.wolf.stats()).messages >= 74`)) break }
  const attId = await call(`const l = await window.wolf.list({ query: 'asunto:"adjunto eml"' }, 0, 5); const m = await window.wolf.getMessage(l[0].id); return m.attachments.find(a => /interior/.test(a.name))?.id ?? null`)
  check('el adjunto .eml aparece', attId !== null)
  check('abrir el adjunto .eml lo importa', await call(`return await window.wolf.openAttachment(${attId})`) === 'imported')
  for (let i = 0; i < 20; i++) { await app.sleep(300); if (await call(`return (await window.wolf.stats()).messages >= 75`)) break }
  await call(`document.querySelector('.sidebar [role=treeitem]')?.click()`); await app.sleep(500)
  await call(`document.querySelector('input[placeholder^="Buscar"]') && (()=>{const i=document.querySelector('input[placeholder^="Buscar"]'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,'adjunto eml'); i.dispatchEvent(new Event('input',{bubbles:true}))})()`); await app.sleep(2000)
  await call(`document.querySelector('[role=option]')?.click()`); await app.sleep(1500)
  check('boton guardar todos los adjuntos', await call(`return [...document.querySelectorAll('button')].some(b => b.textContent.includes('Guardar todos los adjuntos'))`))
  await call(`const i=document.querySelector('input[placeholder^="Buscar"]'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true}))`); await app.sleep(500)
  check('el mensaje adjunto es legible', await call(`return (await window.wolf.list({ query: 'interior' }, 0, 5)).length`) >= 1)

  // Teclado: foco a la lista y navegacion.
  await call(`document.querySelector('[role=listbox]').focus()`)
  await key('ArrowDown'); await key('ArrowDown'); await app.sleep(500)
  check('flecha abajo mueve la seleccion', await call(`return document.querySelector('[role=option][aria-selected=true]')?.id`) !== null)

  // Buscar mensaje HTML.
  await call(`const i=document.getElementById('q'); i.focus(); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,'imagen remota'); i.dispatchEvent(new Event('input',{bubbles:true}))`)
  await app.sleep(900)
  const n = await call(`return document.querySelectorAll('[role=option]').length`)
  check('busqueda encuentra 1 mensaje', n === 1, `(${n})`)
  await call(`document.querySelector('[role=option]').click()`)
  await app.sleep(1200)
  const fr = await call(`const f=document.querySelector('iframe'); return JSON.stringify({sandbox:f?.getAttribute('sandbox'), hasScript: !!f?.contentDocument?.querySelector('script'), hasForm: !!f?.contentDocument?.querySelector('form'), title: document.title, csp: f?.srcdoc.match(/Content-Security-Policy" content="([^"]*)/)?.[1], banner: document.body.innerText.includes('bloqueado')})`)
  console.log(fr)
  const o = JSON.parse(fr)
  check('iframe aislado (sandbox sin scripts)', o.sandbox === 'allow-same-origin')
  check('script y formulario eliminados', !o.hasScript && !o.hasForm && o.title === 'WolfMail')
  check('imagenes remotas bloqueadas por CSP y aviso visible', !o.csp.includes('https:') && o.banner)
  await app.shot(join(out, '03-lector-claro.png'))

  // Tema oscuro y limpieza de busqueda.
  await call(`await window.wolf.setSettings({theme:'dark'})`)
  await app.send('Page.reload')
  await app.sleep(2500)
  check('tema oscuro aplicado', await call(`return document.documentElement.dataset.theme`) === 'dark')
  await app.shot(join(out, '04-oscuro.png'))
  // Mensaje .msg con adjunto, en tema oscuro (el cuerpo se muestra siempre sobre fondo claro).
  await call(`const i=document.getElementById('q'); i.focus(); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,'asdf'); i.dispatchEvent(new Event('input',{bubbles:true}))`)
  await app.sleep(900)
  await call(`document.querySelector('[role=option]').click()`)
  await app.sleep(1000)
  check('adjunto del .msg visible', await call(`return document.body.innerText.includes('.jpg')`))
  check('barra de acciones visible', await call(`return !!document.querySelector('.reader-top [role=toolbar] button')`))
  check('botones imprimir y responder visibles', await call(`const t=document.body.innerText; return ['Responder','Responder a todos','Reenviar','Imprimir','Exportar a PDF'].every(x=>t.includes(x))`))
  await app.shot(join(out, '05-msg-oscuro.png'))

  // Exportar resultados: la busqueda 'asdf' (1 mensaje .msg con adjunto) se guarda como .eml legible.
  const ex = JSON.parse(await call(`const r = await window.wolf.exportResults({ query: 'asdf' }); return JSON.stringify(r)`))
  const files = existsSync(exportDir) ? readdirSync(exportDir) : []
  check('exportar resultados crea un .eml por mensaje', ex?.count === 1 && files.length === 1 && files[0].endsWith('.eml'), JSON.stringify(ex))
  const eml0 = files[0] ? readFileSync(join(exportDir, files[0]), 'latin1') : ''
  check('el .eml exportado conserva asunto y adjunto', /^Subject: asdf/m.test(eml0) && /filename=/i.test(eml0))

  // Etiquetas locales: anadir, aparecer en la barra lateral, filtrar y quitar.
  await call(`const i=document.querySelector('.label-add input'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,'Urgente'); i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('.label-add button[type=submit]').click()`)
  await app.sleep(800)
  check('etiqueta anadida: chip y entrada en la barra lateral', await call(`return (document.querySelector('.chip')?.innerText ?? '').includes('Urgente') && !!document.querySelector('.label-item')`))
  await call(`document.querySelector('.label-item').click()`)
  await app.sleep(1000)
  check('pulsar la etiqueta filtra por ella', await call(`return document.getElementById('q').value.startsWith('etiqueta:') && document.querySelectorAll('[role=option]').length === 1`))
  await call(`document.querySelector('[role=option]').click()`)
  await app.sleep(900)
  await call(`document.querySelector('.chip-x').click()`)
  await app.sleep(800)
  check('quitar la etiqueta limpia chip y barra lateral', await call(`return !document.querySelector('.chip') && !document.querySelector('.label-item')`))
  await call(`const i=document.getElementById('q'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true}))`)
  await app.sleep(600)

  // Ayuda con ?, cierre con Esc y foco devuelto.
  await call(`document.getElementById('q').blur(); document.body.focus()`)
  await key('?')
  await app.sleep(500)
  check('dialogo de ayuda modal abierto', await call(`return !!document.querySelector('dialog[open]')`))
  await app.shot(join(out, '06-ayuda.png'))
  await key('Escape')
  await app.sleep(400)
  check('Esc cierra el dialogo', await call(`return !document.querySelector('dialog[open]')`))

  // Pantalla estrecha y tema claro.
  await call(`await window.wolf.setSettings({theme:'light'})`)
  await app.send('Page.reload')
  await app.send('Emulation.setDeviceMetricsOverride', { width: 560, height: 800, deviceScaleFactor: 1, mobile: false })
  await app.sleep(2500)
  check('diseno adaptable sin desbordamiento horizontal', await call(`return document.documentElement.scrollWidth <= innerWidth + 1`))
  await app.shot(join(out, '07-estrecho.png'))
  // Sesion larga de interacciones: ningun error en consola.
  const clickText = (t, sel = 'button') => call(`const b=[...document.querySelectorAll('${sel}')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)})); if(!b) return false; b.click(); return true`)
  for (const t of ['No leídos', 'No leídos', 'Con adjuntos', 'Con adjuntos', 'Conversaciones', 'Conversaciones']) { await clickText(t); await app.sleep(250) }
  await call(`const s=document.querySelector('select'); if(s){ for(const o of [...s.options]){ s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})) } }`); await app.sleep(500)
  for (const q of ['de:ana', 'asunto:"prueba html"', '-ana', 'tiene:adjunto', '"', 'zzzzqqq', '']) {
    await call(`const i=document.querySelector('input[type=search], input[placeholder^="Buscar"]'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(q)}); i.dispatchEvent(new Event('input',{bubbles:true}))`); await app.sleep(500)
  }
  await call(`document.querySelector('[aria-label="Ajustes"], button[title="Ajustes"]')?.click()`); await app.sleep(400)
  await call(`for (const r of document.querySelectorAll('dialog[open] input[type=radio]')) { r.click() }`); await app.sleep(500)
  await call(`const f=document.querySelector('dialog[open] input[type=range]'); if(f){ const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(f,'1.4'); f.dispatchEvent(new Event('input',{bubbles:true})) }`); await app.sleep(300)
  await key('Escape'); await app.sleep(300)
  await call(`window.wolf.setSettings({ theme: 'light', language: 'es', fontScale: 1, density: 'comfortable', grouped: true, loadRemoteImages: 'ask', readingPane: 'right', replyQuote: 'rich' })`); await app.sleep(300)
  await clickText('Cuentas'); await app.sleep(400); await key('Escape'); await app.sleep(300)
  await call(`document.querySelector('[role=listbox]')?.focus()`)
  for (const k of ['Home', 'End', 'ArrowDown', 'ArrowUp', 'Enter', 'F6', 'F6', 'F6']) { await key(k); await app.sleep(120) }
  const a11y = await call(`const bad=[]; for (const b of document.querySelectorAll('button:not([aria-hidden=true])')) { const n=(b.getAttribute('aria-label')||b.textContent||b.getAttribute('title')||'').trim(); if(!n) bad.push('boton sin nombre: '+b.outerHTML.slice(0,80)) }
    for (const i of document.querySelectorAll('input,select,textarea')) { if(i.type==='hidden') continue; const has=i.getAttribute('aria-label')||i.getAttribute('aria-labelledby')||(i.id&&document.querySelector('label[for="'+i.id+'"]'))||i.closest('label'); if(!has) bad.push('control sin etiqueta: '+i.outerHTML.slice(0,80)) }
    for (const im of document.querySelectorAll('img:not([alt])')) bad.push('img sin alt')
    if(!document.documentElement.lang) bad.push('html sin lang'); if(!document.title) bad.push('sin titulo')
    return JSON.stringify(bad)`)
  check('accesibilidad basica: nombres, etiquetas, alt, lang y titulo', a11y === '[]', a11y)
  check('sin errores en la consola tras interactuar', app.errors.length === 0, app.errors.slice(0, 3).join(' | '))

} catch (e) { console.log('ERROR', e.message); results.push({ name: 'excepcion', ok: false }) }
finally {
  const log = app.getLog().split('\n').filter((l) => !l.includes('VMware') && l.trim())
  if (log.length) console.log('--- registro ---\n' + log.slice(-10).join('\n'))
  app.close()
  const bad = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - bad}/${results.length} comprobaciones correctas`)
  setTimeout(() => process.exit(bad ? 1 : 0), 500)
}
