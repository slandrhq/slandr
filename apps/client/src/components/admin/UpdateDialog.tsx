import { useEffect, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { HostHealthView, JobView, VersionCheckView } from '@slandr/shared'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { api, ApiError, inBackground } from '../../lib/api'
import { labelList, unitWords } from '../../lib/clock'

/**
 * Update now's question (0.9.18, board 18.4, Slandr here at the top of Health): how long, a backup first, about a
 * minute away (with the calls going on now), what happens if the new version won't start; then the password again (or
 * the 2FA code) when this session hasn't proved it's you in the last 5 minutes, then POST /api/instance/host/update.
 * The update is a job of the host helper's, which Slandr here follows.
 */

const BOX = 'M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4'
const SOUND = 'M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7'
const BACK = 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3'

const icon = (d: string): ReactNode => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-muted"><path d={d} /></svg>
)
/** "3 minutes" (lib/clock's unitWords), at least one */
const minutes = (seconds: number) => unitWords(Math.max(1, Math.round(seconds / 60)), 'minute')

export const releaseNotes = (version: string) => `https://docs.slandr.dev/releases/${version}`

export function UpdateDialog({ to, view, onClose, onStarted }: {
  to: string; view: VersionCheckView; onClose: () => void; onStarted: (job: JobView) => void
}) {
  const { t } = useTranslation('admin')
  const from = view.version
  const backup = view.update.backupSeconds
  const needs = view.update.confirm ?? null
  // What to ask for: as the page was told when it opened, and again if the server refuses (403 CONFIRM_FIRST)
  const [ask, setAsk] = useState<null | { twoFactor: boolean } | 'no-password'>(needs ? (needs.hasPassword ? { twoFactor: needs.twoFactor } : 'no-password') : null)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The calls going on now, from Health's view of LiveKit (kept 15 seconds there)
  const [calls, setCalls] = useState<{ calls: number; people: number } | null>(null)
  useEffect(() => {
    inBackground(api.get<HostHealthView>('/api/instance/host/health').then((h) => {
      const lk = h.services.find((s) => s.id === 'livekit')
      if (lk?.calls) setCalls({ calls: lk.calls, people: lk.people ?? 0 })
    }))
  }, [])

  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (ask && ask !== 'no-password') {
        await api.post('/api/users/me/reauth', { password, ...(ask.twoFactor && { code: code.replace(/\s+/g, '') }) })
      }
      const { job } = await api.post<{ job: JobView }>('/api/instance/host/update', { version: to })
      onStarted(job)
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

  const notes = releaseNotes(to)
  // The calls now: "3 calls, 7 people"
  const now = calls ? labelList([t('{{count, number}} calls', { count: calls.calls, defaultValue_one: '{{count, number}} call' }), t('{{count, number}} people', { count: calls.people, defaultValue_one: '{{count, number}} person' })]) : null
  return (
    <Modal title={t('Update to Slandr {{version}}?', { version: to })} onClose={onClose} width={600}>
      <form onSubmit={go}>
        <p className="-mt-2 text-[15px] text-ink-soft">
          {backup
            ? <Trans t={t}>About {{ length: minutes(backup + 90) }}, most of it the backup. <a href={notes} target="_blank" rel="noreferrer" className="font-semibold text-accent underline">Release notes</a></Trans>
            : <Trans t={t}>A few minutes, most of it the backup. <a href={notes} target="_blank" rel="noreferrer" className="font-semibold text-accent underline">Release notes</a></Trans>}
        </p>
        <ul className="mt-4">
          <li className="flex gap-3 border-t border-line py-2.5 text-sm">{icon(BOX)}<span>{backup
            ? <Trans t={t}><strong className="font-semibold">A backup first,</strong> as on the command line: the database, every upload and the settings, about {{ length: minutes(backup) }}.</Trans>
            : <Trans t={t}><strong className="font-semibold">A backup first,</strong> as on the command line: the database, every upload and the settings.</Trans>}</span></li>
          {/* (two sentences side by side: what happens, then the calls now) */}
          <li className="flex gap-3 border-t border-line py-2.5 text-sm">{icon(SOUND)}<span><Trans t={t}><strong className="font-semibold">Then about a minute away:</strong> calls and connections drop, and apps reconnect by themselves.</Trans>{now ? ` ${t('Right now: {{calls}}.', { calls: now })}` : ''}</span></li>
          <li className="flex gap-3 border-t border-line py-2.5 text-sm">{icon(BACK)}<span><Trans t={t}><strong className="font-semibold">If {{ to }} won’t start</strong> before it has changed the database, Slandr goes back to {{ from }} by itself. After that, it tells you how to go back.</Trans></span></li>
        </ul>
        {ask === 'no-password' && (
          <p className="mt-4 text-sm leading-normal text-muted">{t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back within 5 minutes.')}</p>
        )}
        {ask && ask !== 'no-password' && (
          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="update-password" className={labelClass}>{t('Your password, to confirm it’s you')}</label>
              <input id="update-password" type="password" autoComplete="current-password" autoFocus className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {ask.twoFactor && (
              <div>
                <label htmlFor="update-code" className={labelClass}>{t('The 6-digit code from your authenticator app')}</label>
                <input id="update-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className={`${inputClass} text-center font-mono text-xl tracking-[.3em]`} value={code} onChange={(e) => setCode(e.target.value)} required />
              </div>
            )}
          </div>
        )}
        <p className="mt-4 text-[13px] leading-snug text-muted">{t('You’ll be emailed as it starts and when it’s done, and both are written in the Audit log.')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || ask === 'no-password'}>{busy ? t('Starting…') : t('Back up and update')}</button>
        </div>
      </form>
    </Modal>
  )
}
