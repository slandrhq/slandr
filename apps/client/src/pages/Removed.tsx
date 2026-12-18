import { useEffect, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, type ServerRemoval } from '@slandr/shared'
import { api } from '../lib/api'
import { JoinInviteDialog } from '../components/dialogs/JoinInviteDialog'
import { primaryButton, secondaryButton } from '../components/ui/Modal'
import { dateTimeLong } from '../lib/clock'
import { reasonWords } from '../lib/storedWords'

/**
 * Removed or banned from a server (3.7). Banned: the reason, and no way
 * back until the ban is lifted. Removed: a new invite brings you back.
 */
export function RemovedCard({ serverName, banned, reason, expiresAt, byAdmin, onInvite }: {
  serverName: string
  banned: boolean
  reason: string | null
  // A ban with a length (0.9.12): when it ends by itself
  expiresAt?: string | null
  byAdmin?: boolean
  onInvite?: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-screen items-center justify-center bg-sidebar p-4">
      <div className="w-full max-w-[420px] rounded-20 border border-line bg-surface p-9 text-center shadow-[0_20px_48px_rgba(35,33,29,.10)]">
        <div className={`mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full ${banned ? 'bg-danger-soft text-danger' : 'bg-sidebar text-muted'}`}>
          {banned
            ? <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M5.5 5.5l13 13" /></svg>
            : <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /><path d="M9 9l6 4M15 9l-6 4" /></svg>}
        </div>
        <h1 className="mb-2 text-balance font-display text-[26px] font-semibold tracking-tight">
          {banned ? t("You're banned from {{server}}", { server: serverName }) : t("You're no longer in {{server}}", { server: serverName })}
        </h1>
        <p className="mb-6 text-balance text-sm leading-relaxed text-muted">
          {banned
            ? expiresAt
              ? byAdmin
                ? t('An instance Admin banned you from this server until {{date}}. After that, an invite brings you back.', { date: dateTimeLong(expiresAt) })
                : t('A Provost or the Principal banned you from this server until {{date}}. After that, an invite brings you back.', { date: dateTimeLong(expiresAt) })
              : byAdmin
                ? t("An instance Admin banned you from this server. You can't rejoin unless the ban is lifted.")
                : t("A Provost or the Principal banned you from this server. You can't rejoin unless the ban is lifted.")
            : byAdmin ? t('An instance Admin removed you. You can rejoin with a new invite.') : t('You left, or a Provost removed you. You can rejoin with a new invite.')}
        </p>
        {banned && reason && (
          <div className="mb-6 rounded-xl bg-danger-soft px-4 py-3.5 text-left">
            <div className="mb-1 text-xs font-semibold uppercase tracking-[.06em] text-danger-muted">{t('Reason given')}</div>
            <div className="text-sm text-danger-ink">{reasonWords(reason)}</div>
          </div>
        )}
        <Link to="/home" className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{t('Go to {{page}}', { page: t(DASHBOARD) })}</Link>
        {!banned && onInvite && (
          <button onClick={onInvite} className={`${secondaryButton} mt-2.5 w-full justify-center rounded-10`}>{t('I have a new invite')}</button>
        )}
        {banned && <p className="mt-4 text-balance text-[13px] text-muted">{t('Think this was a mistake? Reach out to the {{server}} Principal or an instance Admin.', { server: serverName })}</p>}
      </div>
    </div>
  )
}

/** /removed/:serverId, where the live `server:removed` event sends you. */
export default function Removed() {
  const { t } = useTranslation()
  const { serverId = '' } = useParams()
  const told = useLocation().state as ServerRemoval | null
  const [removal, setRemoval] = useState<{ serverName: string; banned: boolean; reason: string | null; expiresAt?: string | null; byAdmin?: boolean } | null>(told)
  const [joining, setJoining] = useState(false)

  // Opened some other way (a reload): ask what's on record.
  useEffect(() => {
    if (told) return
    api.get<{ removal: ServerRemoval | null }>(`/api/servers/${serverId}/my-removal`)
      .then(({ removal }) => setRemoval(removal ?? { serverName: t('this server'), banned: false, reason: null }))
      .catch(() => setRemoval({ serverName: t('this server'), banned: false, reason: null }))
  }, [serverId, told, t])

  if (!removal) return <PageBones />
  return (
    <>
      <RemovedCard {...removal} onInvite={() => setJoining(true)} />
      {joining && <JoinInviteDialog onClose={() => setJoining(false)} />}
    </>
  )
}
