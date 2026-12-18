import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { desktop, setKnownInstances } from '../../lib/desktop'
import { useAuthStore } from '../../stores/authStore'
import { useDmsWaiting } from '../../stores/dmStore'
import { useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { useZoomSpoken } from '../../lib/zoom'
import { useCallPlace } from '../../lib/callPlace'
import { useProblemReport } from '../ProblemReportDialog'

/**
 * The desktop app (0.9.7): what this page tells the shell for the tray (what
 * waits for you, the call you're in), what the tray asks of it (mute,
 * deafen, leave; open a page), and the question when the window is closed
 * during a call (board 10.6). Nothing in a browser.
 */
export function DesktopShell() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const signedIn = useAuthStore((s) => !!s.user)
  // Help → Report a problem… follows it (0.9.19, part twelve); signed out when this goes
  useEffect(() => {
    desktop?.state.signedIn?.(signedIn)
    return () => desktop?.state.signedIn?.(false)
  }, [signedIn])
  // Unread direct messages and channels where you were mentioned: the dots that ask for you (as the installed app's badge).
  const waiting = useServerStore((s) => Object.values(s.channels).reduce((n, list) => n + list.filter((c) => c.mentioned).length, 0))
    + useDmsWaiting()
  const connection = useVoiceStore((s) => s.connection)
  const muted = useVoiceStore((s) => s.muted)
  const deafened = useVoiceStore((s) => s.deafened)
  // Where the call is: a server's voice channel, or a DM or a group's call (0.9.18)
  const where = useCallPlace()
  // (for the tray's menu: English, as the desktop app's own words around them are, until the desktop app is translated)
  const callName = where ? (where.dm ? `a call with ${where.name}` : where.name) : null // i18n-english: the desktop app's own sentences
  const callServer = where ? (where.dm ? 'Direct message' : where.serverName ?? '') : '' // i18n-english: the desktop app's own sentences
  const [asking, setAsking] = useState(false)
  const [mode, setMode] = useState<'tray' | 'quit'>('tray')
  const [remember, setRemember] = useState(true)
  // The zoom (0.9.16): from the keys or the menu as well as Appearance, said aloud when it changes
  useZoomSpoken()
  const [link, setLink] = useState<{ host: string; path: string } | null>(null)

  useEffect(() => { desktop?.state.unread(signedIn ? waiting : 0) }, [signedIn, waiting])
  useEffect(() => {
    if (!desktop) return
    if (!connection || connection.status === 'asking' || !callName) { desktop.state.call(null); return }
    desktop.state.call({ channel: callName, server: callServer, muted, deafened })
  }, [connection, muted, deafened, callName, callServer])
  useEffect(() => {
    if (!desktop) return
    void desktop.instances.list().then((r) => setKnownInstances(r.instances.length))
    const offAction = desktop.window.onTrayAction((name) => {
      const voice = useVoiceStore.getState()
      if (!voice.connection) return
      if (name === 'mute') voice.toggleMute()
      else if (name === 'deafen') voice.toggleDeafen()
      else if (name === 'leave') void voice.leave()
    })
    const offNavigate = desktop.window.onNavigate((path) => navigate(path))
    // Help → Report a problem… (0.9.19, part eleven)
    // (never while signed out: there's nobody to send it as, and the menu item is off then, 0.9.19 part twelve)
    const offReport = desktop.window.onReportProblem?.(() => { if (useAuthStore.getState().user) useProblemReport.getState().show() }) ?? (() => {})
    const offAsk = desktop.window.onCloseAsk(() => setAsking(true))
    const offLink = desktop.links.onUnknown((l) => setLink(l))
    return () => { offAction(); offNavigate(); offReport(); offAsk(); offLink() }
  }, [navigate])
  const shell = desktop
  if (!shell) return null
  if (link) {
    const host = link.host
    const title = /^\/i\//.test(link.path) ? t('An invite on {{host}}', { host }) : /^\/channels\//.test(link.path) ? t('A message on {{host}}', { host }) : t('A link on {{host}}', { host })
    const answerLink = (a: 'add' | 'browser' | 'cancel') => { setLink(null); shell.links.answer(a) }
    return (
      <Modal title={title} onClose={() => answerLink('cancel')} width={540}>
        <p className="text-[15px] leading-relaxed text-ink-soft">{t('{{host}} isn’t on this computer yet. Add it, and the link opens there after you sign in or make an account.', { host })}</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2.5">
          <button type="button" onClick={() => answerLink('cancel')} className={secondaryButton}>{t('Cancel')}</button>
          <button type="button" onClick={() => answerLink('browser')} className={secondaryButton}>{t('Open in the browser')}</button>
          <button type="button" onClick={() => answerLink('add')} className={primaryButton}>{t('Add {{host}} and open it', { host })}</button>
        </div>
      </Modal>
    )
  }
  if (!asking) return null

  const title = !connection ? t('You’re still in a call') : where?.dm ? t('You’re still in a call with {{name}}', { name: where.name }) : where?.name != null ? t('You’re still in {{channel}}', { channel: where.name }) : t('You’re still in a call')
  const answer = (a: { mode: 'tray' | 'quit'; remember: boolean } | null) => { setAsking(false); shell.window.closeAnswer(a) }
  const option = (value: 'tray' | 'quit', title: string, hint: string) => (
    <label className={`flex cursor-pointer gap-3 rounded-14 border px-4 py-3.5 ${mode === value ? 'border-accent bg-accent-soft' : 'border-line bg-panel'}`}>
      <input type="radio" name="close" checked={mode === value} onChange={() => setMode(value)} className="mt-1 accent-accent" />
      <span><span className="block text-[15px] font-semibold">{title}</span><span className="block text-[13px] text-muted">{hint}</span></span>
    </label>
  )
  return (
    <Modal title={title} onClose={() => answer(null)} width={540}>
      <p className="text-[15px] leading-relaxed text-ink-soft">{t('Slandr can keep running in the tray with the window closed: the call goes on, and you still get notifications. Or quit, which leaves the call.')}</p>
      <fieldset className="mt-5 flex flex-col gap-2.5 border-0 p-0">
        <legend className="mb-1.5 text-[13px] font-semibold text-muted">{t('When I close the window')}</legend>
        {option('tray', t('Keep running in the tray'), t('The call continues. Quit from the tray icon when you’re done.'))}
        {option('quit', t('Quit Slandr'), t('Leaves the call and stops notifications until you open it again.'))}
      </fieldset>
      <label className="mt-4 flex items-center gap-2.5 text-[14px]"><CheckboxInput checked={remember} onChange={(e) => setRemember(e.target.checked)} />{t('Do this every time (change it under This computer)')}</label>
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={() => answer(null)} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={() => answer({ mode, remember })} className={primaryButton}>{t('Close the window')}</button>
      </div>
    </Modal>
  )
}
