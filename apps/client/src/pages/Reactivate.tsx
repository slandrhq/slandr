import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { reactivateUntil } from '@slandr/shared'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { AuthCard } from '../components/ui/AuthCard'
import { Avatar } from '../components/ui/Avatar'
import { primaryButton, secondaryButton } from '../components/ui/Modal'
import { shortDateYear } from '../lib/clock'

const day = shortDateYear

/**
 * /reactivate: signed in to a deactivated account (1.5). Within 30 days you
 * bring it back yourself; after that an Admin, or a new invite, does.
 */
export default function Reactivate() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const updateUser = useAuthStore((s) => s.updateUser)
  const logout = useAuthStore((s) => s.logout)
  const instance = useInstanceStore((s) => s.info)
  const navigate = useNavigate()
  const [admins, setAdmins] = useState<{ id: string; name: string; image: string | null; roleName: string | null }[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const until = user?.deactivatedAt ? reactivateUntil(user.deactivatedAt) : null
  const inWindow = !!until && until > new Date()
  useEffect(() => {
    if (user?.deactivatedAt && !inWindow) api.get<{ admins: typeof admins }>('/api/instance/admins').then((r) => setAdmins(r.admins)).catch(() => setAdmins([]))
  }, [user?.deactivatedAt, inWindow])

  if (!user) return <Navigate to="/login" replace />
  if (!user.deactivatedAt) return <Navigate to="/" replace />

  const signOut = async () => { await logout(); navigate('/login', { replace: true }) }
  const comeBack = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post('/api/users/me/reactivate')
      updateUser({ deactivatedAt: null })
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not reactivate. Try again.'))
      setBusy(false)
    }
  }

  const days = Math.max(0, Math.round((Date.now() - new Date(user.deactivatedAt).getTime()) / 86_400_000))
  if (inWindow) {
    return (
      <AuthCard title={t('Welcome back, {{name}}', { name: user.name })}
        subtitle={days === 0 ? t('You deactivated your account today.') : days === 1 ? t('You deactivated your account yesterday.') : t('You deactivated your account {{count}} days ago.', { count: days })}>
        <p className="mb-5 text-center text-sm text-muted">
          {t('Reactivating brings back your servers, roles and messages as they were. You can do it yourself until {{date}}.', { date: day(until!) })}
        </p>
        {error && <p role="alert" className="mb-3 text-center text-sm text-danger">{error}</p>}
        <div className="space-y-3">
          <button className={`${primaryButton} w-full rounded-10`} disabled={busy} onClick={() => void comeBack()}>{t('Reactivate my account')}</button>
          <button className={`${secondaryButton} w-full rounded-10`} onClick={() => void signOut()}>{t('Not now, sign out')}</button>
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard title={t('Your account is deactivated')} subtitle={t("It's been more than 30 days, so it can't be reactivated from here.")}>
      <p className="mb-3 text-sm font-semibold">{t('Two ways back:')}</p>
      <ol className="mb-5 list-decimal space-y-3 pl-5 text-sm text-muted">
        <li>
          {t('Ask an Admin of {{instance}} to restore it.', { instance: instance?.name ?? t('this instance') })}
          {admins && admins.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {admins.map((a) => (
                <li key={a.id} className="flex items-center gap-2 text-ink">
                  <Avatar id={a.id} name={a.name} image={a.image} size={24} />
                  <span>{a.name}</span>
                  <span className="text-xs text-muted">{a.roleName}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
        <li>{t('Open a new invite from anyone in one of your servers. Accepting it brings back your whole account.')}</li>
      </ol>
      <button className={`${secondaryButton} w-full rounded-10`} onClick={() => void signOut()}>{t('Sign out')}</button>
    </AuthCard>
  )
}

/**
 * /deactivated: right after deactivating (5.8), or deleting your account
 * (?deleted=1). Every session is gone by now, so this tab signs out here,
 * once the signed-in page is no longer showing.
 */
export function Deactivated() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const until = params.get('until')
  const deleted = params.has('deleted')
  // As signing out leaves it (authStore's leftHere): the live connection, what the app held of the account, and
  // what was typed and not sent, on this device too
  useEffect(() => { useAuthStore.getState().leftHere() }, [])
  // Deleted with everything it posted (0.9.21, board 21.3): the account goes once a job has deleted what it posted
  const erasing = params.get('erasing')
  if (deleted && erasing) return <BeingDeleted ticket={erasing} email={params.has('email')} waiting={params.has('waiting')} />
  if (deleted) {
    return (
      <AuthCard title={t('Your account is deleted')} subtitle={t('Your profile and sign-in are gone.')}>
        <p className="mb-5 text-center text-sm text-muted">{t('Your past messages stay, shown as a deleted user.')}</p>
        <Link to="/login" className={`${secondaryButton} w-full rounded-10`}>{t('Go to sign in')}</Link>
      </AuthCard>
    )
  }
  return (
    <AuthCard title={t('Your account is deactivated')} subtitle={t("You've been signed out everywhere.")}>
      <p className="mb-5 text-center text-sm text-muted">
        {until ? t('Sign in before {{date}} to reactivate it yourself.', { date: day(new Date(until)) }) : t('Sign in within 30 days to reactivate it yourself.')} {t('After that, an Admin or a new invite brings it back.')}
      </p>
      <Link to="/login" className={`${secondaryButton} w-full rounded-10`}>{t('Go to sign in')}</Link>
    </AuthCard>
  )
}

/**
 * The page someone lands on having deleted their account with everything they posted (0.9.21): signed out everywhere,
 * what happens next, and the job's progress while this page stays open (read by its ticket, with no session), then
 * nothing: the email is the record.
 */
function BeingDeleted({ ticket, email, waiting }: { ticket: string; email: boolean; waiting: boolean }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<{ state: 'waiting' | 'running' | 'done'; done: number; total: number; held: number } | null>(null)
  useEffect(() => {
    let live = true
    const ask = () => api.get<NonNullable<typeof status>>(`/api/users/erasure/${encodeURIComponent(ticket)}`).then((s) => { if (live) setStatus(s) }).catch(() => {})
    void ask()
    const timer = setInterval(() => { if (status?.state !== 'done') void ask() }, 3000)
    return () => { live = false; clearInterval(timer) }
  }, [ticket, status?.state])
  const done = status?.state === 'done'
  const percent = status && status.total ? Math.min(100, Math.round((status.done / status.total) * 100)) : done ? 100 : 0
  return (
    <AuthCard title={done ? t('Your account is deleted') : t('Your account is being deleted')} subtitle={t("You've been signed out everywhere.")}>
      <p className="mb-4 text-center text-sm leading-normal text-ink-soft">
        {done
          ? (email ? t('Everything you posted was deleted, then your account. An email says so.') : t('Everything you posted was deleted, then your account.'))
          : (email ? t('Everything you posted is being deleted, then your account goes. We’ll email you when it’s finished.') : t('Everything you posted is being deleted, then your account goes. It finishes by itself.'))}
      </p>
      {!done && (status?.state === 'waiting' || (!status && waiting)) && <p className="mb-4 text-center text-[13px] text-muted">{t('Waiting for another deletion to finish.')}</p>}
      {status && status.state !== 'waiting' && (
        <div className="mb-4">
          <div className="mb-1.5 flex justify-between text-[13px] font-semibold">
            <span>{t('{{done}} of {{total}} deleted', { done: status.done, total: status.total })}</span>
          </div>
          <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t('Deleted so far')} className="h-2 overflow-hidden rounded-pill bg-hover">
            <div className="h-full rounded-pill bg-danger transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          {status.held > 0 && <p className="mt-2 text-[12px] leading-normal text-muted">{t('{{count}} of them are held by the instance’s Admins, and are deleted when the hold ends.', { count: status.held, defaultValue_one: 'One of them is held by the instance’s Admins, and is deleted when the hold ends.' })}</p>}
          {!done && <p className="mt-2 text-[12px] leading-normal text-muted">{t('Shown while this page stays open. You can close it: it finishes by itself.')}</p>}
        </div>
      )}
      <Link to="/login" className={`${secondaryButton} w-full rounded-10`}>{t('Close')}</Link>
    </AuthCard>
  )
}
