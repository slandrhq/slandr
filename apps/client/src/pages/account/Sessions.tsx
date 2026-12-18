import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import type { SessionInfo } from '@slandr/shared'
import { api } from '../../lib/api'
import { describeDevice } from '../../lib/device'
import { timeAgo, useMinute } from '../../lib/time'
import { secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'
import { shortDateYear } from '../../lib/clock'

const signedIn = shortDateYear

/** Sessions (5.7): where you're signed in, and signing devices out. */
export function SessionsSettings() {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    api.get<{ sessions: SessionInfo[] }>('/api/users/me/sessions').then((r) => setSessions(r.sessions)).catch(() => setError(i18n.t('Could not load your sessions.')))
  }, [])
  useEffect(load, [load])

  const signOut = async (id?: string) => {
    setError('')
    try {
      await api.delete(id ? `/api/users/me/sessions/${id}` : '/api/users/me/sessions')
      load()
    } catch {
      setError(t('Could not sign that out.'))
    }
  }

  const current = sessions?.find((s) => s.current)
  const others = sessions?.filter((s) => !s.current) ?? []
  return (
    <>
      <PageHeader title={t('Sessions')} sub={t("Where you're signed in. Sessions end after 30 days without use.")} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      {current && (
        <section aria-labelledby="this-device" className="mb-8">
          <h2 id="this-device" className={`mb-2.5 ${sectionHeading}`}>{t('This device')}</h2>
          <div className="rounded-14 border border-line bg-surface px-4 py-3.5">
            <div className="text-[15px] font-semibold">{describeDevice(current.userAgent)}</div>
            <div className="text-[13px] text-muted">
              {current.ipAddress ? `${current.ipAddress} · ` : ''}<Trans t={t}>Signed in {{ date: signedIn(current.createdAt) }} · <span className="font-semibold text-accent">Active now</span></Trans>
            </div>
          </div>
        </section>
      )}

      <section aria-labelledby="other-sessions">
        <div className="mb-2 flex items-center justify-between gap-4">
          <h2 id="other-sessions" className={sectionHeading}>{t('Other sessions')}</h2>
          {others.length > 1 && <button className={`${secondaryButton} h-9 text-sm`} onClick={() => void signOut()}>{t('Sign out of all other sessions')}</button>}
        </div>
        {sessions && others.length === 0 && <EmptyState compact title={t("You're only signed in here")} />}
        <ul className="list-2 divide-y divide-line">
          {others.map((s) => (
            <li key={s.id} className="flex items-center gap-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">{describeDevice(s.userAgent)}</div>
                <div className="text-[13px] text-muted">
                  {s.ipAddress ? `${s.ipAddress} · ` : ''}{t('Signed in {{date}} · Last active {{when}}', { date: signedIn(s.createdAt), when: timeAgo(s.lastActiveAt) })}
                </div>
              </div>
              <button className={`${secondaryButton} h-9 text-sm`} aria-label={t('Sign out {{device}}, signed in {{date}}', { device: describeDevice(s.userAgent), date: signedIn(s.createdAt) })}
                onClick={() => void signOut(s.id)}>{t('Sign out')}</button>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
