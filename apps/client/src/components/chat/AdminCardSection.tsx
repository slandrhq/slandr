import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { AcceptanceLine, type Accepted } from '../ui/AcceptanceLine'
import { InstancePermissions, canGrantRole, canManageAccount, hasInstanceAccess, type InstanceAccess } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../account/ConfirmFirst'
import { useAuthStore } from '../../stores/authStore'
import { Select } from '../ui/Select'
import { reachPill, reachPillEdged } from '../ui/Modal'
import { GiveRoleDialog, canTakeBack, roleWarning } from '../dialogs/GiveRoleDialog'
import type { InstanceRole } from '../../pages/admin/Roles'
import { GiveBadgeMenu } from '../badges/GiveBadgeMenu'
import { useInstanceStore } from '../../stores/instanceStore'

interface Account {
  id: string
  name: string
  hasPhoto?: boolean
  isCreator: boolean
  role: { id: string; name: string; position: number } | null
  permissions: number
  serverSlots: number | null
  serverLimit: number | null
  owns: string[]
  // 0.9.13: a role that runs the instance needs a password to hold
  hasPassword?: boolean
  // A demo account (0.9.19) holds no rank
  demo?: boolean
  bot?: boolean
  createdAt?: string
  // The front page they accepted (1.0.0)
  accepted?: Accepted
}

const accessOf = (a: Account): InstanceAccess => ({ isCreator: a.isCreator, permissions: 0, role: a.role, rank: a.isCreator ? null : a.role?.position ?? 0 })

/**
 * A profile card's Instance section (3.5), for the Creator and Admins:
 * someone's instance rank and server slots (changeable under the rank
 * rule), Remove avatar…, and Open in instance admin.
 */
export function AdminCardSection({ userId, name }: { userId: string; name: string }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.instance)
  const myId = useAuthStore((s) => s.user?.id)
  const [account, setAccount] = useState<Account | null>(null)
  const [roles, setRoles] = useState<InstanceRole[]>([])
  const [confirming, setConfirming] = useState(false)
  // A higher role that holds administrative power is given only after its warning, as on Instance admin → Users
  const [giving, setGiving] = useState<InstanceRole | null>(null)
  const [error, setError] = useState('')
  // Give a badge… (0.9.19, 19.41-8): the instance's hand-given badges with ticks, over the card
  const [badges, setBadges] = useState(false)
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)

  const load = useCallback(() => {
    Promise.all([
      api.get<{ user: Account }>(`/api/instance/users/${userId}`),
      api.get<{ roles: InstanceRole[] }>('/api/instance/roles'),
    ]).then(([u, r]) => { setAccount(u.user); setRoles(r.roles) }).catch(() => setAccount(null))
  }, [userId])
  useEffect(load, [load])
  if (!account || !me) return null

  const can = (permission: number) => hasInstanceAccess(me, permission as never)
  const manageable = account.id !== myId && canManageAccount(me, accessOf(account))
  const canChange = manageable && can(InstancePermissions.MANAGE_USERS)
  const unlimited = account.serverLimit === null
  const hosts = !account.isCreator && (account.permissions & InstancePermissions.OWN_SERVERS) !== 0 && !unlimited
  const slots = account.serverLimit ?? 0
  const change = async (body: { roleId?: string; serverSlots?: number }) => {
    setError('')
    try {
      await withConfirm(CONFIRM_WHY.giveAdminRole, () => api.patch(`/api/instance/users/${userId}`, body))
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save.'))
    }
  }
  const pick = (roleId: string) => {
    const role = roles.find((r) => r.id === roleId)
    if (role && roleWarning(role, account.permissions)) setGiving(role)
    else void change({ roleId })
  }
  const removeAvatar = async () => {
    setError('')
    try {
      await api.delete(`/api/instance/users/${userId}/avatar`)
      setConfirming(false)
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not remove it.'))
    }
  }

  return (
    <section aria-label={t('Instance')} className="mt-4 border-t border-line pt-3">
      <div className="pb-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Instance')}</div>
      <div className="flex h-[52px] items-center justify-between gap-3">
        <label htmlFor={`rank-${userId}`} className="text-sm text-muted">{t('Instance rank')}</label>
        {account.isCreator || account.demo || !canChange ? (
          <span className="flex h-10 items-center rounded-pill bg-track px-3.5 text-sm font-semibold text-ink-soft">{account.isCreator ? t('Creator') : account.demo ? t('Demo account') : account.role?.name ?? t('User')}</span>
        ) : (
          <Select id={`rank-${userId}`} label={t('Instance rank')} placeholder={t('User')} value={account.role?.id ?? ''} onChange={pick}
            options={[...roles].sort((a, b) => b.position - a.position).map((r) => ({ value: r.id, label: r.name, disabled: r.id !== account.role?.id && !canGrantRole(me, r.position) }))} />
        )}
      </div>
      {(hosts || unlimited) && (
        <div className="flex h-[52px] items-center justify-between gap-3">
          <span className="text-sm text-muted">{t('Server slots')}</span>
          {unlimited ? <span className="text-sm text-muted">{t('No limit')}</span> : (
            <span className="flex items-center gap-1.5">
              {canChange && <button aria-label={t('Fewer server slots for {{name}}', { name })} disabled={slots <= 0} onClick={() => void change({ serverSlots: slots - 1 })}
                className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">−</button>}
              <span className="min-w-[92px] text-center text-sm font-semibold">{t('{{used}} of {{total}} used', { used: account.owns.length, total: slots })}</span>
              {canChange && <button aria-label={t('More server slots for {{name}}', { name })} disabled={slots >= 100} onClick={() => void change({ serverSlots: slots + 1 })}
                className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">+</button>}
            </span>
          )}
        </div>
      )}
      {/* The front page they accepted (1.0.0), as the Users page says it */}
      <AcceptanceLine accepted={account.accepted} bot={account.bot} demo={account.demo} createdAt={account.createdAt} className="py-1.5" />
      {/* By the account's own name: the card's is the nickname they chose in this server */}
      {giving && (
        <GiveRoleDialog name={account.name} role={giving} lasting={!canTakeBack(me, giving)} noPassword={account.hasPassword === false}
          run={() => withConfirm(CONFIRM_WHY.giveAdminRole, () => api.patch(`/api/instance/users/${userId}`, { roleId: giving.id }))}
          onDone={() => { setGiving(null); load() }} onClose={() => setGiving(null)} />
      )}
      {error && <p role="alert" className="py-1 text-sm text-danger">{error}</p>}
      {account.hasPhoto && manageable && can(InstancePermissions.REMOVE_AVATARS) && (
        !confirming ? (
          <button onClick={() => setConfirming(true)} className="mt-1 flex h-11 w-full items-center rounded-10 px-1 text-left text-sm font-semibold text-danger hover:bg-danger-soft">{t('Remove avatar…')}</button>
        ) : (
          <div className="my-1.5 rounded-xl bg-danger-soft px-3 py-2.5">
            <p className="text-[13px] leading-snug text-danger-ink">{t('Remove {{name}}’s avatar? They’ll show their letter until they upload a new one. This is recorded in the Audit log.', { name })}</p>
            <div className="mt-2.5 flex justify-end gap-2">
              <button onClick={() => setConfirming(false)} className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Cancel')}</button>
              <button onClick={() => void removeAvatar()} className={`${reachPill} h-9 rounded-pill bg-danger px-3.5 text-[13px] font-semibold text-on-danger`}>{t('Remove')}</button>
            </div>
          </div>
        )
      )}
      {canChange && !account.demo && !account.bot && (
        <button type="button" onClick={() => setBadges(true)} aria-haspopup="dialog"
          className="flex h-11 w-full items-center gap-2.5 rounded-10 px-2 text-left text-sm font-semibold text-ink row-bar hover:bg-hover">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1" /></svg>
          <span className="flex-1">{t('Give a badge…')}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        </button>
      )}
      {badges && <GiveBadgeMenu serverId={null} place={instanceName} person={{ id: account.id, name: account.name }} as="dialog" onClose={() => setBadges(false)} />}
      <Link to={`/admin/users?q=${encodeURIComponent(name)}`} className="flex h-11 items-center justify-between rounded-10 px-2 text-sm font-semibold text-ink no-underline row-bar hover:bg-hover">
        {t('Open in the Control panel')}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>
      </Link>
    </section>
  )
}
