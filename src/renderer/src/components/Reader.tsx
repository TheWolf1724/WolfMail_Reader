import { useCallback, useEffect, useState } from 'react'
import type { AttachmentInfo, MessageFull, MessageRow } from '../../../core/types'
import { avatarColor, formatDate, formatSize, initials, senderLabel } from '../format'
import { HtmlBody } from './HtmlBody'
import { IconBack, IconClip, IconClose, IconCode, IconPrint, IconReply, IconSave, IconTag } from './Icons'
import { printMsg, replyMsg } from '../actions'
import { useT } from '../i18n'

interface Props {
  row: MessageRow | null
  lang: string
  fontScale: number
  allowRemoteAlways: boolean
  neverRemote?: boolean
  narrow: boolean
  onBack: () => void
  onRead: (id: number) => void
  onLink: (url: string) => void
  onHeaders: (m: MessageFull) => void
  onNotify: (msg: string) => void
  onAskOpen: (a: AttachmentInfo) => void
  onLabelsChanged: () => void
}

/** Etiquetas locales del usuario: chips con boton para quitar y un campo para anadir (maximo 20 por mensaje). */
function LabelsBar({ m, onChange }: { m: MessageFull; onChange: (id: number, labels: string[]) => void }): JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState('')
  const add = async (): Promise<void> => {
    const l = draft.trim()
    if (!l) return
    setDraft('')
    try { onChange(m.id, await window.wolf.addLabel(m.id, l)) } catch { /* se mantiene lo mostrado */ }
  }
  const remove = async (l: string): Promise<void> => { try { onChange(m.id, await window.wolf.removeLabel(m.id, l)) } catch { /* nada */ } }
  return (
    <div className="labels-bar" role="group" aria-label={t('Etiquetas del mensaje')}>
      <IconTag width={16} height={16} aria-hidden="true" />
      <ul className="chips">
        {m.userLabels.map((l) => (
          <li className="chip" key={l}>
            <span>{l}</span>
            <button className="chip-x" aria-label={`${t('Quitar etiqueta')}: ${l}`} title={t('Quitar etiqueta')} onClick={() => void remove(l)}><IconClose width={12} height={12} aria-hidden="true" /></button>
          </li>
        ))}
      </ul>
      {m.userLabels.length < 20 && (
        <form className="label-add" onSubmit={(e) => { e.preventDefault(); void add() }}>
          <input value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)} aria-label={t('Añadir etiqueta')} placeholder={t('Añadir etiqueta')} />
          <button className="btn" type="submit" disabled={!draft.trim()}>{t('Añadir')}</button>
        </form>
      )}
    </div>
  )
}

const fmtAddr = (a: { name: string; email: string }): string => (a.name ? `${a.name} <${a.email}>` : a.email)

export function Reader({ row, lang, fontScale, allowRemoteAlways, neverRemote, narrow, onBack, onRead, onLink, onHeaders, onNotify, onAskOpen, onLabelsChanged }: Props): JSX.Element {
  const t = useT()
  const [thread, setThread] = useState<MessageFull[]>([])
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false) // generando PDF/impresion: evita pulsaciones repetidas
  const run = async (job: () => Promise<void>): Promise<void> => { if (busy) return; setBusy(true); try { await job() } finally { setBusy(false) } }
  const [remoteOk, setRemoteOk] = useState<Set<number>>(new Set())
  const [blocked, setBlocked] = useState<Set<number>>(new Set())

  useEffect(() => {
    let cancelled = false
    setThread([])
    if (!row) return
    void window.wolf.getThread(row.threadId).then((msgs) => {
      if (cancelled) return
      setThread(msgs)
      // Se abre el mensaje elegido y el ultimo de la conversacion.
      const open = new Set<number>([row.id])
      if (msgs.length) open.add(msgs[msgs.length - 1].id)
      setExpanded(open)
      setRemoteOk(new Set())
      setBlocked(new Set())
      for (const m of msgs) {
        if (open.has(m.id) && m.unread) { void window.wolf.markRead(m.id, true); onRead(m.id) }
      }
      if (row.unread && !open.has(row.id)) { void window.wolf.markRead(row.id, true); onRead(row.id) }
    })
    return () => { cancelled = true }
  }, [row?.id, row?.threadId]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: number): void => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  if (!row) {
    return <div className="empty" role="status"><h2>{t('Seleccione un mensaje')}</h2></div>
  }
  const current = thread.find((m) => m.id === row.id)

  return (
    <>
      <div className="reader-top">
        {narrow && <button className="btn ghost" onClick={onBack}><IconBack />{t('Cerrar')}</button>}
        <h2>{row.subject || t('Sin asunto')}</h2>
        <div className="toolbar" role="toolbar" aria-label={t('Acciones del mensaje')}>
          <button className="btn" onClick={() => replyMsg(row.id, 'reply', t, onNotify)} title="Ctrl+R"><IconReply />{t('Responder')}</button>
          <button className="btn" onClick={() => replyMsg(row.id, 'all', t, onNotify)} title="Ctrl+Mayús+R"><IconReply />{t('Responder a todos')}</button>
          <button className="btn" onClick={() => replyMsg(row.id, 'forward', t, onNotify)} title="Ctrl+Mayús+F"><IconReply />{t('Reenviar')}</button>
          <button className="btn" disabled={busy} aria-busy={busy} onClick={() => void run(() => printMsg(row.id, t, onNotify))} title="Ctrl+P"><IconPrint />{t('Imprimir')}</button>
        </div>
        <div className="meta">{thread.length > 1 ? `${t('Conversación')}: ${thread.length} ${t('mensajes')}` : current?.folderPath ?? ''}</div>
      </div>
      <div className="reader-scroll" role="region" aria-label={t('Lectura del mensaje')} tabIndex={-1} id="reader">
        {thread.map((m) => {
          const open = expanded.has(m.id)
          const who = senderLabel(m.fromName, m.fromEmail, t('Sin remitente'))
          const bodyId = 'body-' + m.id
          return (
            <article key={m.id} className={'msg-card' + (m.id === row.id ? ' current' : '')} aria-label={`${who}, ${formatDate(m.date, lang, true)}`}>
              <button className="head" aria-expanded={open} aria-controls={bodyId} onClick={() => toggle(m.id)}>
                <span className="avatar" style={{ background: avatarColor(m.fromEmail || m.fromName) }} aria-hidden="true">{initials(m.fromName, m.fromEmail)}</span>
                <span className="who">
                  <span className="name" title={who}>{who}</span>
                  <span className="sub" title={open ? m.fromEmail : undefined}>{open ? m.fromEmail : m.snippet}</span>
                </span>
                {m.hasAttachments && <IconClip width={16} height={16} aria-hidden="true" />}
                <span className="when">{formatDate(m.date, lang)}</span>
              </button>
              {open && (
                <div className="msg-body" id={bodyId}>
                  <LabelsBar m={m} onChange={(id, labels) => { setThread((th) => th.map((x) => (x.id === id ? { ...x, userLabels: labels } : x))); onLabelsChanged() }} />
                  <dl className="hdr-table">
                    <dt>{t('De')}</dt><dd>{fmtAddr({ name: m.fromName, email: m.fromEmail })}</dd>
                    {m.to.length > 0 && <><dt>{t('Para')}</dt><dd>{m.to.map(fmtAddr).join(', ')}</dd></>}
                    {m.cc.length > 0 && <><dt>{t('Cc')}</dt><dd>{m.cc.map(fmtAddr).join(', ')}</dd></>}
                    <dt>{t('Fecha')}</dt><dd>{formatDate(m.date, lang, true)}</dd>
                    {m.labels.length > 0 && <><dt>{t('Etiquetas')}</dt><dd>{m.labels.join(', ')}</dd></>}
                  </dl>
                  <div className="actions">
                    <button className="btn" onClick={() => onHeaders(m)}><IconCode />{t('Ver cabeceras')}</button>
                    <button className="btn" onClick={() => replyMsg(m.id, 'reply', t, onNotify)}><IconReply />{t('Responder')}</button>
                    <button className="btn" onClick={() => replyMsg(m.id, 'all', t, onNotify)}>{t('Responder a todos')}</button>
                    <button className="btn" onClick={() => replyMsg(m.id, 'forward', t, onNotify)}>{t('Reenviar')}</button>
                    <button className="btn" disabled={busy} aria-busy={busy} onClick={() => void run(() => printMsg(m.id, t, onNotify))}><IconPrint />{t('Imprimir')}</button>
                    <button className="btn" disabled={busy} aria-busy={busy} onClick={() => void run(async () => { try { const p = await window.wolf.exportPdf(m.id); if (p) onNotify(`${t('Guardado')}: ${p}`) } catch { onNotify(t('No se pudo guardar')) } })}><IconSave />{t('Exportar a PDF')}</button>
                    <button className="btn" onClick={async () => { try { const p = await window.wolf.saveSource(m.id); if (p) onNotify(`${t('Guardado')}: ${p}`) } catch { onNotify(t('No se pudo guardar')) } }}><IconSave />{t('Guardar como .eml')}</button>
                  </div>
                  {blocked.has(m.id) && !remoteOk.has(m.id) && !allowRemoteAlways && !neverRemote && (
                    <div className="banner" role="status">
                      <span>{t('Se han bloqueado las imágenes remotas para proteger su privacidad.')}</span>
                      <button className="btn" onClick={() => setRemoteOk((s) => new Set(s).add(m.id))}>{t('Mostrar en este mensaje')}</button>
                    </div>
                  )}
                  <MessageBody m={m} fontScale={fontScale} allowRemote={allowRemoteAlways || remoteOk.has(m.id)} setBlocked={setBlocked} onLink={onLink} />
                  {m.attachments.filter((a) => !a.inline || !a.cid).length > 0 && (
                    <section aria-label={t('Adjuntos')}>
                      {m.attachments.filter((a) => !a.inline || !a.cid).length > 1 && (
                        <div className="actions"><button className="btn" onClick={async () => { try { const r = await window.wolf.saveAllAttachments(m.id); if (r) onNotify(`${t('Guardados')} ${r.count} ${t('adjuntos en')} ${r.dir}`) } catch { onNotify(t('No se pudo guardar')) } }}><IconSave />{t('Guardar todos los adjuntos')}</button></div>
                      )}
                      <div className="atts">
                        {m.attachments.filter((a) => !a.inline || !a.cid).map((a) => (
                          <div className="att" key={a.id}>
                            <IconClip />
                            <button className="btn ghost" style={{ minHeight: 32, padding: '0 6px' }} onClick={() => onAskOpen(a)} title={t('Abrir adjunto')}>
                              <span className="nm" title={a.name}>{a.name}</span>
                            </button>
                            <span className="sz">{formatSize(a.size)}</span>
                            <button className="btn icon ghost" style={{ minHeight: 32, width: 32 }} aria-label={`${t('Guardar adjunto')}: ${a.name}`} title={t('Guardar adjunto')}
                              onClick={async () => { try { const p = await window.wolf.saveAttachment(a.id); if (p) onNotify(`${t('Guardado')}: ${p}`) } catch { onNotify(t('No se pudo guardar')) } }}><IconSave /></button>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>
    </>
  )
}

function MessageBody({ m, fontScale, allowRemote, setBlocked, onLink }: {
  m: MessageFull; fontScale: number; allowRemote: boolean
  setBlocked: React.Dispatch<React.SetStateAction<Set<number>>>; onLink: (u: string) => void
}): JSX.Element {
  const onBlocked = useCallback((b: boolean) => {
    setBlocked((s) => {
      if (s.has(m.id) === b) return s
      const n = new Set(s)
      if (b) n.add(m.id); else n.delete(m.id)
      return n
    })
  }, [m.id, setBlocked])
  return <HtmlBody html={m.html} text={m.text} fontScale={fontScale} allowRemote={allowRemote} onRemoteBlocked={onBlocked} onLink={onLink} />
}
