// Batería de HTML malicioso mostrada en la app real. Uso: xvfb-run -a node scripts/xss.mjs
import { launch } from './cdp.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
const S = mkdtempSync(tmpdir() + '/wolfmail-xss-')
const payload = [
  '<img src=x onerror="document.title=\'XSS1\'">', '<svg onload="document.title=\'XSS2\'"><circle r=5></circle></svg>',
  '<a href="javascript:document.title=\'XSS3\'" id=j>js</a>', '<a href="JaVaScRiPt:alert(1)" id=j2>js2</a>', '<a href="data:text/html,<script>1</script>" id=d>data</a>',
  '<meta http-equiv="refresh" content="0;url=http://evil.example/">', '<iframe srcdoc="<script>parent.document.title=1</script>"></iframe>',
  '<style>@import url(http://evil.example/a.css); body{background:url(http://evil.example/b.png)} </style>',
  '<div style="background:url(http://evil.example/c.png);width:expression(alert(1))">estilo</div>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=x onerror=alert(1)&gt;">',
  '<form action="http://evil.example"><button>enviar</button></form>', '<object data="http://evil.example/x.swf"></object>', '<embed src="http://evil.example/x">',
  '<link rel=stylesheet href="http://evil.example/l.css">', '<base href="http://evil.example/">', '<input autofocus onfocus="document.title=\'XSS4\'">',
  '<details open ontoggle="document.title=\'XSS5\'">d</details>', '<video><source onerror="document.title=\'XSS6\'"></video>', '<a href="http://ok.example/x" target="_blank" id=ok>ok</a>'
].join('\n')
writeFileSync(S + '/xss.eml', ['Message-ID: <xss@x>', 'From: Mal <mal@evil.example>', 'To: yo@x.com', 'Subject: Carga XSS', 'Date: Mon, 02 Mar 2020 10:00:00 +0000', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '', '<p>texto visible</p>' + payload, ''].join('\r\n'))
const app = await launch()
const call = (e) => app.evaluate(`(async()=>{${e}})()`)
await app.sleep(1500)
await call(`return window.wolf.startImport(['${S}/xss.eml'])`)
for (let i=0;i<30;i++){ await app.sleep(400); if (await call(`return (await window.wolf.stats()).messages>=1`)) break }
await app.sleep(800)
await call(`document.querySelector('[role=option]')?.click()`); await app.sleep(2500)
const r = await call(`const f=document.querySelector('iframe'); const d=f.contentDocument; const html=d.documentElement.outerHTML; const els=[...d.querySelectorAll('script,iframe,object,embed,form,input,button,meta[http-equiv],link,base')].map(e=>e.outerHTML.slice(0,90)); return JSON.stringify({els, sandbox:f.getAttribute('sandbox'), title:document.title, innerTitle:d.title, texto:d.body.innerText.includes('texto visible'),
 scripts:d.querySelectorAll('script,iframe,object,embed,form,input,button,meta[http-equiv],link,base').length,
 handlers:(html.match(/\\son\\w+\\s*=/gi)||[]).length, js:(html.match(/javascript:/gi)||[]).length, datahref:(html.match(/href="data:/gi)||[]).length, expression:/expression\\(/i.test(html),
 remoteUrls:(html.match(/https?:\\/\\/evil\\.example/g)||[]).length, okLink: !!d.getElementById('ok'), csp: html.match(/Content-Security-Policy[^>]*/)?.[0]?.slice(0,160)})`)
const o = JSON.parse(r)
const ok = o.texto && o.handlers === 0 && o.js === 0 && o.datahref === 0 && !o.expression && o.els.length === 2 && o.title !== undefined && (await call(`return document.title`)) === 'WolfMail' && app.errors.length === 0
console.log(ok ? 'OK    todos los ataques neutralizados' : 'FALLO ' + r)
await app.close()
process.exit(ok ? 0 : 1)
