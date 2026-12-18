import { useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { HostHealthView, HostServiceId, JobView } from '@slandr/shared'
import { Modal, dangerButton, inputClass, labelClass, secondaryButton } from '../ui/Modal'
import { api, ApiError } from '../../lib/api'
import { serviceBare, serviceName, serviceShort } from '../../lib/hostHealth'
import { newerThanThisApp } from '../../lib/known'
import { labelList } from '../../lib/clock'

/**
 * Restarting a service from Instance admin → Health and Recent errors (0.9.18, board 18.3): what it interrupts, said
 * first, then the password again (or the 2FA code) when the last time was more than 5 minutes ago (the server asks:
 * 403 CONFIRM_FIRST), then POST /api/instance/host/restart. The server restarts itself; anything else goes through
 * the host helper as a job, which the page follows. The Creators are emailed, and it's in the Audit log.
 */

export type RestartTarget = HostServiceId | 'all'
export type Restarted = { kind: 'job'; job: JobView; service: RestartTarget } | { kind: 'server' }

const CALL = 'M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7'
const MSG = 'M4 5h16v11H9l-5 4z'
const OK = 'M5 12.5l4.5 4.5L19 7.5'
const UP = 'M12 19V7M7 12l5-5 5 5'
const PAGE = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18'
const BOX = 'M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4'

// Each thing it interrupts: its icon, and a sentence whose subject is bold ("<b>Calls</b> drop for those seconds…")
type Item = [icon: string, words: ReactNode]

/** What a restart of each interrupts: the dialog's title, its first sentence, the button, and the list. */
function what(t: TFunction, service: RestartTarget, view: HostHealthView | null): { title: string; lead: string; button: string; items: Item[] } {
  const lk = view?.services.find((s) => s.id === 'livekit')
  // The calls now: "3 calls, 7 people"
  const calls = lk?.calls ? labelList([t('{{count, number}} calls', { count: lk.calls, defaultValue_one: '{{count, number}} call' }), t('{{count, number}} people', { count: lk.people ?? 0, defaultValue_one: '{{count, number}} person' })]) : null
  const b = 'font-semibold'
  switch (service) {
    case 'server':
      return { title: t('Restart Slandr’s server?'), lead: t('Everyone’s connection drops for a few seconds and comes back by itself. This one needs no helper: the server restarts itself.'), button: t('Restart the server'), items: [
        [CALL, <Trans t={t}><strong className={b}>Calls</strong> drop for those seconds, and rejoin.</Trans>], [MSG, <Trans t={t}><strong className={b}>Messages being sent</strong> wait and go once it’s back.</Trans>], [UP, <Trans t={t}><strong className={b}>Uploads, imports and a running cleanup</strong> stop; what’s done stays done.</Trans>]] }
    case 'postgres':
      return { title: t('Restart the database (Postgres)?'), lead: t('Everyone is disconnected for about 10 seconds.'), button: t('Restart the database'), items: [
        [MSG, <Trans t={t}><strong className={b}>Messages sent in those seconds</strong> fail, and can be sent again.</Trans>], [UP, <Trans t={t}><strong className={b}>Uploads in progress</strong> fail, and can be tried again.</Trans>], [CALL, <Trans t={t}><strong className={b}>Calls</strong> carry on: voice doesn’t need the database while a call runs.</Trans>]] }
    case 'redis':
      return { title: t('Restart Redis?'), lead: t('Everyone is disconnected for about 10 seconds.'), button: t('Restart Redis'), items: [
        [MSG, <Trans t={t}><strong className={b}>Messages sent in those seconds</strong> fail, and can be sent again.</Trans>], [OK, <Trans t={t}><strong className={b}>Who’s online and in which call</strong> is counted again as apps reconnect.</Trans>], [CALL, <Trans t={t}><strong className={b}>Calls</strong> carry on, though for those seconds nobody new shows in them.</Trans>]] }
    case 'livekit':
      // (two sentences side by side: what happens, then the calls now)
      return { title: t('Restart Voice (LiveKit)?'), lead: [t('Everyone in a call drops, and their apps rejoin them in about 15 seconds.'), ...(calls ? [t('Right now: {{calls}}.', { calls })] : [])].join(' '), button: t('Restart Voice'), items: [
        [CALL, <Trans t={t}><strong className={b}>Calls and stages</strong> drop, then rejoin by themselves.</Trans>], [UP, <Trans t={t}><strong className={b}>Screen shares and cameras</strong> stop, and are started again by whoever was sharing.</Trans>], [OK, <Trans t={t}><strong className={b}>Messages, uploads, everything else</strong> carry on.</Trans>]] }
    case 'meter':
      return { title: t('Restart the video meter?'), lead: t('It leaves every call and joins again in a few seconds; nobody in a call notices.'), button: t('Restart the video meter'), items: [
        [OK, <Trans t={t}><strong className={b}>Calls</strong> carry on; what their video really sends is checked again once it’s back.</Trans>]] }
    case 'web':
      return { title: t('Restart the web server (nginx)?'), lead: t('The site doesn’t answer for a few seconds; open apps reconnect by themselves.'), button: t('Restart the web server'), items: [
        [PAGE, <Trans t={t}><strong className={b}>Pages being opened</strong> fail, and load when tried again.</Trans>], [MSG, <Trans t={t}><strong className={b}>Everyone’s connection</strong> drops, and comes back by itself.</Trans>], [CALL, <Trans t={t}><strong className={b}>Calls</strong> carry on: they go to voice directly once joined.</Trans>]] }
    case 'caddy':
    case 'cloudflared':
      return { title: service === 'caddy' ? t('Restart HTTPS (Caddy)?') : t('Restart the tunnel (cloudflared)?'), lead: t('The site can’t be reached for a few seconds; open apps reconnect by themselves.'), button: service === 'caddy' ? t('Restart Caddy') : t('Restart the tunnel'), items: [
        [PAGE, <Trans t={t}><strong className={b}>Pages being opened</strong> fail, and load when tried again.</Trans>], [MSG, <Trans t={t}><strong className={b}>Everyone’s connection</strong> drops, and comes back by itself.</Trans>],
        [CALL, service === 'caddy' ? <Trans t={t}><strong className={b}>Calls through TURN</strong> drop, and rejoin.</Trans> : <Trans t={t}><strong className={b}>Calls through TURN</strong> carry on.</Trans>]] }
    case 'backup':
      return { title: t('Restart the backup service?'), lead: t('Nothing is lost: it can’t be restarted while a backup runs.'), button: t('Restart the backup service'), items: [
        [BOX, <Trans t={t}><strong className={b}>The nightly backup</strong> runs at its time as usual.</Trans>], [OK, <Trans t={t}><strong className={b}>Everything else</strong> carries on.</Trans>]] }
    case 'all':
      return { title: t('Restart all of Slandr?'), lead: t('Each service starts again in turn. Everyone is disconnected and every call drops for about a minute.'), button: t('Restart everything'), items: [
        [CALL, calls ? <Trans t={t}><strong className={b}>{{ calls }}</strong> drop, and rejoin once voice is back.</Trans> : <Trans t={t}><strong className={b}>Calls</strong> drop, and rejoin once voice is back.</Trans>],
        [MSG, <Trans t={t}><strong className={b}>Everyone’s connection</strong> drops; apps reconnect by themselves.</Trans>], [UP, <Trans t={t}><strong className={b}>Uploads and imports in progress</strong> fail. A running cleanup stops; what’s done stays done.</Trans>]] }
    default:
      // A service newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20): plainly
      newerThanThisApp(service)
      return { title: t('Restart {{service}}?', { service: serviceName(service) }), lead: t('It stops for a few seconds and starts again; what needs it waits until it’s back.'), button: t('Restart {{service}}', { service: serviceBare(service) }), items: [] }
  }
}

const icon = (d: string): ReactNode => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-muted"><path d={d} /></svg>
)

export function RestartDialog({ service, view, onClose, onRestarted }: {
  service: RestartTarget; view: HostHealthView | null; onClose: () => void; onRestarted: (r: Restarted) => void
}) {
  const { t } = useTranslation('admin')
  const w = what(t, service, view)
  // Asked for only once the server says so (403 CONFIRM_FIRST): once it's been given, 5 minutes go by without it
  const [ask, setAsk] = useState<null | { twoFactor: boolean } | 'no-password'>(null)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (ask && ask !== 'no-password') {
        await api.post('/api/users/me/reauth', { password, ...(ask.twoFactor && { code: code.replace(/\s+/g, '') }) })
      }
      const answer = await api.post<{ job?: JobView; restarting?: boolean }>('/api/instance/host/restart', { service })
      onRestarted(answer.restarting ? { kind: 'server' } : { kind: 'job', job: answer.job!, service })
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        setAsk(err.body.hasPassword === false ? 'no-password' : { twoFactor: !!err.body.twoFactor })
        if (ask) setError(t('That didn’t confirm it. Try again.'))
        return
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t go through. Try again.'))
    }
  }

  return (
    <Modal title={w.title} onClose={onClose} width={560}>
      <form onSubmit={go}>
        <p className="-mt-2 text-[15px] text-ink-soft">{w.lead}</p>
        <ul className="mt-4">
          {w.items.map(([d, words], i) => (
            <li key={i} className="flex gap-3 border-t border-line py-2.5 text-sm first:border-t-0">{icon(d)}<span>{words}</span></li>
          ))}
        </ul>
        {ask === 'no-password' && (
          <p className="mt-4 text-sm leading-normal text-muted">{t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back within 5 minutes.')}</p>
        )}
        {ask && ask !== 'no-password' && (
          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="restart-password" className={labelClass}>{t('Your password, to confirm it’s you')}</label>
              <input id="restart-password" type="password" autoComplete="current-password" autoFocus className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {ask.twoFactor && (
              <div>
                <label htmlFor="restart-code" className={labelClass}>{t('The 6-digit code from your authenticator app')}</label>
                <input id="restart-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className={`${inputClass} text-center font-mono text-xl tracking-[.3em]`} value={code} onChange={(e) => setCode(e.target.value)} required />
              </div>
            )}
          </div>
        )}
        <p className="mt-4 text-[13px] leading-snug text-muted">
          {[
            ...(ask ? [t('Asked once every 5 minutes.')] : []),
            service === 'all' ? t('You’ll be emailed that Slandr was restarted from the app, and it’s written in the Audit log.') : t('You’ll be emailed that {{service}} was restarted from the app, and it’s written in the Audit log.', { service: serviceShort(service) }),
          ].join(' ')}
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={dangerButton} disabled={busy || ask === 'no-password'} aria-label={busy ? undefined : service === 'all' ? w.button : t('{{button}}: {{service}}', { button: w.button, service: serviceName(service) })}>{busy ? t('Restarting…') : w.button}</button>
        </div>
      </form>
    </Modal>
  )
}
