import { Fragment, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { useHostingStore } from '../../stores/hostingStore'
import { useStrip, useWide } from '../../lib/media'
import {
  INSTANCE_PERMISSION_INFO, InstancePermissions, canChangeInstanceBits, canEditRole, hasInstanceAccess, tk,
} from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import { useAuthStore } from '../../stores/authStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Strip, stripChip, stripCount, underStrip } from '../../components/layout/Strip'
import { BackChevron } from '../../components/ui/BackChevron'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { Switch } from '../../components/ui/Switch'

export interface InstanceRole {
  id: string
  name: string
  permissions: number
  position: number
  builtin: 'admin' | 'host' | 'user' | null
  memberCount: number
}

// The permissions' groups, as INSTANCE_PERMISSION_INFO names them (the names compared, translated where drawn)
const INSTANCE_ROLE_GROUPS = [tk('People'), tk('Hosting'), tk('Instance'), tk('Servers')]

/**
 * A role people get without an Admin choosing them (0.9.20): Host (host invites, Ask to host, Earned automatically) and
 * User (every new account). Holding Make host invites, hosting spreads without anyone choosing: the warning says so.
 */
const givenFreely = (r: InstanceRole) => r.builtin === 'host' || r.builtin === 'user'
const spreads = (r: InstanceRole) => givenFreely(r) && (r.permissions & InstancePermissions.HOST_INVITES) !== 0
const WarnIcon = ({ size = 16, label }: { size?: number; label?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-warn" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4.5M12 17.5h.01" /></svg>
)


/**
 * /admin/roles: the instance roles (ranks), highest first, and what each
 * may do. You edit only roles below yours and hand out only permissions you
 * hold; the Creator isn't a role and holds everything.
 */
export default function AdminRoles() {
  const { t } = useTranslation('admin')
  const me = useAuthStore((s) => s.instance)
  const [roles, setRoles] = useState<InstanceRole[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState<InstanceRole | null>(null)
  // Narrower screens show the list or one role, not both side by side.
  const wide = useWide()
  const [opened, setOpened] = useState(false)
  // From there to 1280 px the list is a strip of chips above the role, which takes the whole width (0.9.13).
  const strip = useStrip()

  const load = useCallback(() => {
    api.get<{ roles: InstanceRole[] }>('/api/instance/roles')
      .then(({ roles }) => { setRoles(roles); setSelected((s) => s ?? roles[0]?.id ?? null) })
      .catch(() => setError(t('Could not load roles.')))
  }, [t])
  useEffect(load, [load])

  // Turning Make host invites on for a role people get freely asks first (0.9.20)
  const [spreadAsk, setSpreadAsk] = useState<InstanceRole | null>(null)
  const ways = useHostingStore((s) => s.admin?.settings)
  const canManage = hasInstanceAccess(me, InstancePermissions.MANAGE_ROLES)
  const role = roles?.find((r) => r.id === selected) ?? null
  const locked = !me || !canManage || !role || !canEditRole(me, role.position)

  const run = async (work: () => Promise<unknown>, failure: string) => {
    setError('')
    try {
      await work()
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
      load()
    }
  }

  const patch = (changes: { name?: string; permissions?: number }) =>
    run(() => withConfirm(CONFIRM_WHY.adminRole, () => api.patch(`/api/instance/roles/${role!.id}`, changes)), t('Could not save the role.'))

  const create = () => run(async () => {
    // The name is stored, so it stays as the server's other words do (renamed at once)
    const { role } = await api.post<{ role: InstanceRole }>('/api/instance/roles', { name: 'New role', permissions: 0 }) // i18n-english: a name the server stores
    setSelected(role.id)
    setOpened(true)
  }, t('Could not create a role.'))

  // Up or down among the roles below yours (User stays at the bottom).
  const movable = (roles ?? []).filter((r) => me && canEditRole(me, r.position) && r.builtin !== 'user')
  const moveIndex = role ? movable.findIndex((r) => r.id === role.id) : -1
  const move = (dir: -1 | 1) => {
    const order = movable.map((r) => r.id)
    const [id] = order.splice(moveIndex, 1)
    order.splice(moveIndex + dir, 0, id)
    return run(() => api.put('/api/instance/roles/order', { roleIds: order }), t('Could not reorder roles.'))
  }

  // How many hold a role: at a row's end, or in a chip
  const count = strip ? stripCount : 'text-[13px] text-muted'
  // Under the list, or at the end of the strip's heading
  const newRole = canManage && (
    <button onClick={() => void create()} className={`${strip ? 'shrink-0' : 'mt-3'} flex h-11 items-center gap-2 rounded-pill border border-dashed border-faint px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-10`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      {t('New role')}
    </button>
  )

  // How many hold it, and how people get a role nobody chooses them for (0.9.20)
  const holdersLine = (r: InstanceRole) => {
    const holders = t('{{count}} people have this role.', { count: r.memberCount, defaultValue_one: '{{count}} person has this role.' })
    const how = r.builtin === 'user' ? t('New accounts start here, and it stays at the bottom.')
      : r.builtin !== 'host' ? ''
      : !ways || !(ways.ask.on || ways.earned.on) ? t('Host invites give this role.')
      : ways.ask.on && ways.earned.on ? t('Host invites give this role; so do Ask to host and Earned automatically.')
      : ways.ask.on ? t('Host invites give this role; so does Ask to host.')
      : t('Host invites give this role; so does Earned automatically.')
    return how ? `${holders} ${how}` : holders
  }

  return (
    <AdminLayout title={t('Roles')} subtitle={t('Ranks on this instance, highest first, and what each may do.')} wide>
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      <div className={strip ? '' : 'flex flex-col gap-8 xl:flex-row'}>
        {/* The list: a column beside the role from 1280 px, a strip above it from 1024, a page of its own below that */}
        <div className={strip ? 'contents' : `xl:w-[260px] xl:shrink-0 ${!wide && opened ? 'hidden' : ''}`}>
          <div className={strip ? '-mb-1 flex min-h-10 items-center gap-2' : 'mb-2'}>
            <div className="flex-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Highest first')}</div>
            {strip && newRole}
          </div>
          <Strip on={strip}>
            <ul aria-label={t('Instance roles')} className={strip ? 'flex flex-wrap items-center gap-1.5' : 'space-y-0.5'}>
              <li className={strip ? 'flex h-11 items-center gap-2 pr-2 text-[15px] font-medium text-muted' : 'flex h-11 items-center gap-3 rounded-10 px-2.5 text-[15px] font-medium text-muted'}>
                <span className="flex-1">{t('Creator')}</span>
                <span className={strip ? stripCount : 'text-[13px]'}>1</span>
              </li>
              {roles?.map((r) => (
                <li key={r.id} className={strip ? 'flex min-w-0 max-w-full' : undefined}>
                  <button onClick={() => { setSelected(r.id); setOpened(true) }} aria-current={wide && selected === r.id}
                    className={strip ? stripChip(selected === r.id) : `flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] ${wide && selected === r.id ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`}>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    {spreads(r) && <WarnIcon label={t('Hosting spreads from this role without you')} />}
                    {me && !canEditRole(me, r.position) && (
                      <svg aria-label={t('Locked')} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                    )}
                    <span className={count}>{r.memberCount}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Strip>
          {!strip && newRole}
          <p className={`text-[13px] leading-relaxed text-muted ${strip ? 'mb-5 border-b border-line pb-4' : 'mt-4'}`}>
            {t("Everyone holds one role. The Creator isn't a role and can do everything. You can only edit roles below yours, and only give permissions you have.")}
          </p>
        </div>

        {role && (wide || opened) && (
          <section aria-label={t('Role: {{role}}', { role: role.name })} className={`settings-col min-w-0 flex-1 ${strip ? underStrip : ''}`}>
            {!wide && (
              <button onClick={() => setOpened(false)} className="-ml-1 mb-4 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 text-sm font-semibold text-ink hover:bg-hover md:h-10">
                <BackChevron />
                {t('All roles')}
              </button>
            )}
            {locked && (
              <p className="mb-4 rounded-10 bg-sidebar px-4 py-3 text-sm text-muted">
                {canManage ? t('You can only edit roles below your own.') : t("You can see roles, but your role can't change them.")}
              </p>
            )}
            {/* A wide pane (0.9.16): the name keeps its buttons beside it */}
            <div className="flex flex-wrap items-end gap-3 col-wide:max-w-[48rem]">
              <div className="min-w-[220px] flex-1">
                <label htmlFor="instance-role-name" className={labelClass}>{t('Role name')}</label>
                <input id="instance-role-name" key={role.id + role.name} className={`${inputClass} disabled:bg-sidebar disabled:text-muted`}
                  defaultValue={role.name} maxLength={32} disabled={locked}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== role.name) void patch({ name: v }) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
              </div>
              {role.builtin !== 'user' && (
                <div className="flex gap-2">
                  <button className="flex h-12 w-12 shrink-0 items-center justify-center rounded-pill border border-edge text-ink hover:bg-hover disabled:opacity-40" aria-label={t('Move role up')} disabled={locked || moveIndex <= 0} onClick={() => void move(-1)}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
                  </button>
                  <button className="flex h-12 w-12 shrink-0 items-center justify-center rounded-pill border border-edge text-ink hover:bg-hover disabled:opacity-40" aria-label={t('Move role down')} disabled={locked || moveIndex < 0 || moveIndex >= movable.length - 1} onClick={() => void move(1)}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  {!role.builtin && (
                    <button className="inline-flex h-12 items-center justify-center rounded-pill border border-edge px-5 text-[15px] font-semibold text-danger-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40" disabled={locked} onClick={() => setDeleting(role)}>{t('Delete role')}</button>
                  )}
                </div>
              )}
            </div>
            <p className="mt-2 text-[13px] text-muted">
              {holdersLine(role)}
            </p>

            {INSTANCE_ROLE_GROUPS.map((group) => (
              <section key={group} className="pt-6">
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t(group)}</h3>
                {/* Two columns when this pane has the room (0.9.16) */}
                <div className="list-2">
                {INSTANCE_PERMISSION_INFO.filter((p) => p.group === group).map((p) => {
                  const bit = InstancePermissions[p.key]
                  const on = (role.permissions & bit) !== 0
                  const lacks = !!me && !canChangeInstanceBits(me, role.permissions, role.permissions ^ bit)
                  const warn = p.key === 'HOST_INVITES' && on && givenFreely(role)
                  return (
                    <Fragment key={p.key}>
                    <div className={`flex items-center gap-6 py-3.5 ${warn ? '' : 'border-b border-line'}`}>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold">{t(p.label)}</div>
                        <div className="measure text-[13px] text-muted">{t(p.description)}</div>
                        {!locked && lacks && <div className="mt-0.5 text-[13px] text-danger-muted">{t("You don't have this permission, so you can't give it.")}</div>}
                      </div>
                      <Switch label={t(p.label)} on={on} disabled={locked || lacks}
                        onChange={() => { if (!on && p.key === 'HOST_INVITES' && givenFreely(role)) setSpreadAsk(role); else void patch({ permissions: role.permissions ^ bit }) }} />
                    </div>
                    {warn && (
                      <div role="note" className="mb-3.5 flex gap-2.5 rounded-12 border border-warn/35 bg-warn/10 px-3.5 py-3 text-sm leading-normal text-ink">
                        <span className="mt-0.5"><WarnIcon size={18} /></span>
                        <span>{role.builtin === 'host'
                          ? <Trans t={t}><strong className="font-semibold">Hosts with this can make more Hosts: hosting spreads without you.</strong> Host invites give this role, so every Host could make any number of Hosts, and each of those more, with no monthly limit. To let Hosts invite Hosts with a limit, turn this off and use <Link to="/admin/hosting" className="font-semibold text-accent-ink">Hosting → Hosts invite Hosts</Link>.</Trans>
                          : <Trans t={t}><strong className="font-semibold">Hosts with this can make more Hosts: hosting spreads without you.</strong> Every new account gets this role, so anyone who signs up could make any number of Hosts, and each of those more, with no monthly limit. To let Hosts invite Hosts with a limit, turn this off and use <Link to="/admin/hosting" className="font-semibold text-accent-ink">Hosting → Hosts invite Hosts</Link>.</Trans>}</span>
                      </div>
                    )}
                    {warn && <div className="border-b border-line" />}
                    </Fragment>
                  )
                })}
                </div>
              </section>
            ))}
          </section>
        )}
      </div>

      {spreadAsk && (
        <Modal title={spreadAsk.builtin === 'host' ? t('Let Hosts make host invites?') : t('Let Users make host invites?')} onClose={() => setSpreadAsk(null)} width={580}>
          <p className="text-[15px] leading-relaxed text-ink-soft">
            {spreadAsk.builtin === 'host'
              ? t('Host invites give the Host role, so every Host could make any number of Hosts, and each of those more. Nothing limits it but turning this off again.')
              : t('Every new account is a User, so anyone who signs up could make any number of Hosts, and each of those more. Nothing limits it but turning this off again.')}
          </p>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">{t('To let Hosts invite Hosts with a monthly number, and one generation only if you like, use Hosting instead.')}</p>
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button className={secondaryButton} onClick={() => setSpreadAsk(null)}>{t('Cancel')}</button>
            <Link to="/admin/hosting" className={`${secondaryButton} no-underline`}>{t('Open Hosting')}</Link>
            <button className={primaryButton} onClick={() => {
              const target = spreadAsk
              setSpreadAsk(null)
              void run(() => withConfirm(CONFIRM_WHY.adminRole, () => api.patch(`/api/instance/roles/${target.id}`, { permissions: target.permissions | InstancePermissions.HOST_INVITES })), t('Could not save the role.'))
            }}>{t('Turn it on')}</button>
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal title={t('Delete {{role}}?', { role: deleting.name })} onClose={() => setDeleting(null)}>
          <p className="text-[15px] text-muted">
            {deleting.memberCount > 0
              ? t('The {{count}} people with this role become Users.', { count: deleting.memberCount, defaultValue_one: 'The {{count}} person with this role becomes a User.' })
              : t('Nobody has this role.')}
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDeleting(null)}>{t('Cancel')}</button>
            <button className={primaryButton} onClick={() => {
              const target = deleting
              setDeleting(null)
              setSelected(null)
              void run(() => api.delete(`/api/instance/roles/${target.id}`), t('Could not delete the role.'))
            }}>{t('Delete role')}</button>
          </div>
        </Modal>
      )}
    </AdminLayout>
  )
}
