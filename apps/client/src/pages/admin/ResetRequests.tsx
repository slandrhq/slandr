import { Fragment, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import { timeAgo, useMinute } from '../../lib/time'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Avatar } from '../../components/ui/Avatar'
import { primaryButton, reachPill, reachPillEdged } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'

interface ResetRequest {
  id: string
  createdAt: string
  user: { id: string; name: string; email: string; image: string | null; role: string }
}

// What whoever runs the server types to print a link (the Creator can't ask for one here)
const RESET_COMMAND = 'pnpm --filter @slandr/server reset-link <email>' // i18n-english: a command typed as it is

/**
 * /admin/reset-requests: forgot-password requests from people on an
 * instance without email (1.4). Answer one with a one-time link to hand
 * over, or dismiss it.
 */
export default function AdminResetRequests() {
  const { t } = useTranslation('admin')
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const me = useAuthStore((s) => s.user)
  const emailEnabled = useInstanceStore((s) => s.info?.emailEnabled)
  const open = useInstanceStore((s) => s.resetRequests)
  const [requests, setRequests] = useState<ResetRequest[] | null>(null)
  const [links, setLinks] = useState<Record<string, { name: string; url: string }>>({})
  const [copied, setCopied] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api.get<{ requests: ResetRequest[] }>('/api/instance/reset-requests')
      .then((r) => setRequests(r.requests))
      .catch(() => setError(t('Could not load reset requests.')))
  }, [t])
  // Refetch whenever the count changes (a new request, or another Admin answered one).
  useEffect(load, [load, open])

  const createLink = async (r: ResetRequest) => {
    setError('')
    try {
      const { url } = await withConfirm(CONFIRM_WHY.resetLink, () => api.post<{ url: string }>(`/api/instance/reset-requests/${r.id}/link`))
      setLinks((l) => ({ ...l, [r.id]: { name: r.user.name, url } }))
      setRequests((list) => list?.filter((x) => x.id !== r.id) ?? null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not create a link.'))
      load()
    }
  }

  const dismiss = async (r: ResetRequest) => {
    setError('')
    try {
      await api.delete(`/api/instance/reset-requests/${r.id}`)
      setRequests((list) => list?.filter((x) => x.id !== r.id) ?? null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not dismiss the request.'))
      load()
    }
  }

  const copy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(id)
    } catch {
      setError(t('Copy failed. Select the link and copy it yourself.'))
    }
  }

  return (
    <AdminLayout title={t('Reset requests')} subtitle={t('People who forgot their password and asked for a way back in.')}>
      {emailEnabled && (
        <p className="mb-5 rounded-10 border border-line bg-surface p-3 text-sm text-muted">
          {t('Email is on, so reset links now go out by email. Requests made before that still show here.')}
        </p>
      )}
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      {Object.entries(links).length > 0 && (
        <section aria-label={t('Links to hand over')} className="mb-8 space-y-3">
          {Object.entries(links).map(([id, { name, url }]) => (
            <div key={id} className="rounded-14 border border-accent bg-accent-soft p-4">
              <div className="text-[15px] font-semibold">{t('Reset link for {{name}}', { name })}</div>
              <p className="mb-3 mt-0.5 text-[13px] text-muted">
                {t("Works once, for an hour. Hand it over in person or somewhere only they read. It won't be shown again.")}
              </p>
              <div className="flex gap-2">
                <input readOnly value={url} aria-label={t('Reset link for {{name}}', { name })} onFocus={(e) => e.target.select()}
                  className="h-11 min-w-0 flex-1 rounded-10 border border-edge bg-surface px-3 text-sm" />
                <button className={primaryButton} onClick={() => void copy(id, url)}>{copied === id ? t('Copied') : t('Copy')}</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {requests?.length === 0 && <EmptyState title={t('No open requests')}>{t('A request waits here until an Admin answers it with a link or dismisses it.')}</EmptyState>}
      <ul>
        {requests?.map((r) => {
          const self = r.user.id === me?.id
          return (
            <li key={r.id} className="flex min-h-16 flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-line py-3">
              <Avatar id={r.user.id} name={r.user.name} image={r.user.image} size={40} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold">{r.user.name}</div>
                <div className="break-words text-[13px] text-muted">{r.user.email} <span className="inline-block">{t('· asked {{when}}', { when: timeAgo(r.createdAt) })}</span></div>
                {self && <div className="text-[13px] text-muted"><Trans t={t}>That's you. <Link to="/settings/security" className="font-semibold text-accent">Change your password</Link> instead.</Trans></div>}
              </div>
              {/* Phones: the two answers under the person, so a name and an email keep the row's width (0.9.13) */}
              <div className="flex w-full gap-2 pl-[54px] md:w-auto md:gap-3.5 md:pl-0">
                <button onClick={() => void dismiss(r)} aria-label={t("Dismiss {{name}}'s request", { name: r.user.name })}
                  className={`${reachPillEdged} h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>{t('Dismiss')}</button>
                {!self && (
                  <button onClick={() => void createLink(r)} aria-label={t('Create a reset link for {{name}}', { name: r.user.name })}
                    className={`${reachPill} h-9 shrink-0 rounded-pill bg-accent px-3.5 text-[13px] font-semibold text-on-accent hover:opacity-90`}>{t('Create link')}</button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      <p className="mt-10 text-[13px] text-muted">
        {t("Check it's really them before handing a link over. Requests can't be made for the Creator; whoever runs the server can print a link with:")}
      </p>
      {/* In a block, and each word whole: a line breaks only at a space, never inside a flag (0.9.13) */}
      <code className="mt-2 block w-fit max-w-full rounded-10 border border-line bg-hover px-3.5 py-3 font-mono text-[13px] leading-5 text-ink">
        {RESET_COMMAND.split(' ').map((word, i) => <Fragment key={i}>{i > 0 && ' '}<span className="whitespace-nowrap">{word}</span></Fragment>)}
      </code>
    </AdminLayout>
  )
}
