import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { PageBones } from '../../components/ui/Bones'
import { DEFAULT_ROLES, InstancePermissions, MINISTRATOR_PERMISSIONS, MODERATOR_PERMISSIONS, PERMISSION_GROUPS, PERMISSION_INFO, Permissions, SocketEvents, canBePicked, hasPermission, lockedBits, tk } from '@slandr/shared'
import { useServerLocks } from '../../lib/locks'
import { api, ApiError, inBackground } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import type { PublicUser, Role, ServerAccess, Transfer } from '../../lib/types'
import { TransferDialog } from '../../components/dialogs/TransferDialog'
import { useServerStore } from '../../stores/serverStore'
import { useMember } from '../../lib/people'
import { PersonSearch } from '../../components/people/PersonSearch'
import { Avatar } from '../../components/ui/Avatar'
import { BackChevron } from '../../components/ui/BackChevron'
import { Modal, dangerButton, inputClass, labelClass, reachPillEdged, secondaryButton } from '../../components/ui/Modal'
import { Switch } from '../../components/ui/Switch'
import { LockIcon } from '../../components/ui/LockedNote'
import { useStrip, useWide } from '../../lib/media'
import { Strip, stripChip, stripChipLined, stripCount, underStrip } from '../../components/layout/Strip'
import { PageHeader } from '../../components/layout/SettingsPage'
import { labelList, monthYear, shortDate } from '../../lib/clock'
import { byTitle, ownerTitle } from '../../lib/ownerTitle'
import { useInstancePermission } from '../../lib/instanceAccess'

// A swatch's name, as its button is read: "Violet color"
const SWATCHES = [
  { hex: '#5b47b0', label: tk('Violet color') },
  { hex: '#2f7d70', label: tk('Pine color') },
  { hex: '#b0573a', label: tk('Clay color') },
  { hex: '#3d6fb0', label: tk('Blue color') },
  { hex: '#a63d74', label: tk('Rose color') },
  { hex: '#8a8371', label: tk('Stone color') },
]
// What a new role is called until it's renamed: stored as the role's name, so in the language it was always made in
const NEW_ROLE_NAME = 'New role' // i18n-english: stored on the server as the role's own name

type Me = Omit<ServerAccess, 'rank'> & { rank: number | null }

/**
 * A role Slandr seeded the server with, still under the name it was given (0.9.21's marks): what it's for can be said
 * for it. One the owner renamed is theirs now, and Slandr says nothing about it.
 */
const seededAsIs = (r: Role) => !!r.seeded && DEFAULT_ROLES.some((d) => d.seeded === r.seeded && d.name === r.name)
/** The seeded role still holds exactly what it was seeded with, so the pane's sentence about what it does is true */
const seededPermissions = (r: Role) => {
  try { return BigInt(r.permissions) === (r.seeded === 'provost' ? MINISTRATOR_PERMISSIONS : MODERATOR_PERMISSIONS) } catch { return false }
}
type Selected = 'master' | string

/**
 * Roles and permissions (4.2). Highest first: the Principal (the owner, not a
 * role), the server's roles, and Members (@everyone) at the bottom. What the
 * rank rule doesn't let you change is locked, with the reason.
 */
export function ServerRolesEditor({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  // Members (@everyone) is shown by its own name, in your language
  const roleName = (r: Role) => (r.isEveryone ? t('Members') : r.name)
  const [roles, setRoles] = useState<Role[] | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [selected, setSelected] = useState<Selected>('')
  const [tab, setTab] = useState<'permissions' | 'members'>('permissions')
  const [holders, setHolders] = useState<PublicUser[] | null>(null)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState<Role | null>(null)
  const [adding, setAdding] = useState(false)
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const [transferring, setTransferring] = useState(false)
  // Narrower screens show the list or one role, not both side by side (4.3, 4.4).
  const wide = useWide()
  const [opened, setOpened] = useState(false)
  // From there to 1280 px the list is a strip of chips above the role, which takes the whole width (0.9.13).
  const strip = useStrip()
  // The Principal (0.9.0): one person from the people cache, not the whole list
  const ownerId = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.ownerId)
  const owner = useMember(serverId, ownerId)
  // What the server calls its owner (0.9.20): null is "Principal". The Principal names it here, on their own entry.
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const updateServer = useServerStore((s) => s.updateServer)
  const titled = server?.ownerTitle ?? null
  const title = ownerTitle(titled)
  const [titleError, setTitleError] = useState('')
  // What's typed and not saved yet (null: the field shows what the server keeps, so "Principal" typed shows empty once
  // saved); the field is never drawn anew, so it keeps the keyboard through a save
  const [typedTitle, setTypedTitle] = useState<string | null>(null)
  const [titleSaved, setTitleSaved] = useState('')
  const savingTitle = useRef(false)
  // An instance Admin (0.9.20): one holding Lock server settings, or looking in to moderate, may put it back to Principal
  const lookingIn = useServerStore((s) => s.access[serverId]?.adminView)
  const locksSettings = useInstancePermission(InstancePermissions.LOCK_SETTINGS)
  // Settings locked by an instance Admin (0.9.0): bits no role may hold
  const serverLocks = useServerLocks(serverId)

  const base = `/api/servers/${serverId}/roles`
  const load = useCallback(async () => {
    const data = await api.get<{ roles: Role[]; me: Me }>(base)
    setRoles(data.roles)
    setMe(data.me)
    return data.roles
  }, [base])

  useEffect(() => {
    load().then((list) => setSelected((cur) => cur || list[0]?.id || 'master')).catch(() => setError(t('Could not load roles.')))
  }, [load, serverId, t])

  // A pending ownership transfer (you're the Principal asking, or its recipient).
  const loadTransfer = useCallback(() => {
    api.get<{ transfer: Transfer | null }>(`/api/servers/${serverId}/transfer`).then(({ transfer }) => setTransfer(transfer)).catch(() => {})
  }, [serverId])
  useEffect(loadTransfer, [loadTransfer])
  useEffect(() => {
    const socket = getSocket()
    const onTransfer = (e: { serverId: string }) => { if (e.serverId === serverId) loadTransfer() }
    socket.on(SocketEvents.TRANSFER_UPDATED, onTransfer)
    return () => { socket.off(SocketEvents.TRANSFER_UPDATED, onTransfer) }
  }, [serverId, loadTransfer])

  // Someone else changed roles: show it.
  useEffect(() => {
    const socket = getSocket()
    const onRoles = (e: { serverId: string }) => { if (e.serverId === serverId) inBackground(load()) }
    socket.on(SocketEvents.ROLES_UPDATED, onRoles)
    return () => { socket.off(SocketEvents.ROLES_UPDATED, onRoles) }
  }, [serverId, load])

  const role = roles?.find((r) => r.id === selected) ?? null
  const loadHolders = useCallback(() => {
    if (!role || role.isEveryone) return setHolders(null)
    api.get<{ members: PublicUser[] }>(`${base}/${role.id}/members`).then(({ members }) => setHolders(members)).catch(() => setHolders([]))
  }, [base, role?.id, role?.isEveryone]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(loadHolders, [loadHolders])

  if (error && !roles) return <p role="alert" className="text-danger">{error}</p>
  if (!roles || !me) return <PageBones label={t('Loading roles')} />

  const outranks = (position: number) => me.isOwner || (me.rank !== null && position < me.rank)
  // 64-bit permissions (0.7.5) arrive as decimal strings.
  const holds = (bit: bigint) => (BigInt(me.permissions) & bit) !== 0n
  const highestOwn = roles.find((r) => !r.isEveryone && r.position === me.rank)
  const canManage = me.isOwner || holds(Permissions.MANAGE_ROLES)
  const everyone = roles.find((r) => r.isEveryone)!
  const locked = !role || !outranks(role.position) || !canManage
  const withheld = lockedBits(serverLocks)

  const run = async (fn: () => Promise<unknown>, fallback: string) => {
    setError('')
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback)
    }
  }
  const patch = (body: object) => role && run(() => api.patch(`${base}/${role.id}`, body), t('Could not save.'))
  const move = (direction: 'up' | 'down') => role && run(() => api.post(`${base}/${role.id}/move`, { direction }), t('Could not move the role.'))
  const create = () => run(async () => {
    const { role: made } = await api.post<{ role: Role }>(base, { name: NEW_ROLE_NAME })
    setSelected(made.id)
    setOpened(true)
    setTab('permissions')
  }, t('Could not create a role.'))
  const give = (userId: string) => role && run(async () => {
    await api.put(`${base}/${role.id}/members/${userId}`)
    loadHolders()
  }, t('Could not give the role.'))
  const take = (userId: string) => role && run(async () => {
    await api.delete(`${base}/${role.id}/members/${userId}`)
    loadHolders()
  }, t('Could not take the role away.'))

  // Saved on Enter (the keyboard stays in the field) or on leaving it, once; "Saved" is said when it's kept
  const saveTitle = async (typed: string) => {
    if (savingTitle.current) return
    if (typed === (titled ?? '')) { setTypedTitle(null); return }
    savingTitle.current = true
    setTitleError('')
    setTitleSaved('')
    try {
      const { ownerTitle: kept } = await api.patch<{ ownerTitle: string | null }>(`${base}/owner`, { title: typed || null })
      if (server) updateServer({ ...server, ownerTitle: kept })
      setTypedTitle(null)
      setTitleSaved(t('Saved'))
    } catch (err) {
      setTitleError(err instanceof ApiError ? err.message : t('Could not save the title.'))
    } finally {
      savingTitle.current = false
    }
  }
  const resetTitle = () => run(async () => {
    await api.delete(`${base}/owner`)
    if (server) updateServer({ ...server, ownerTitle: null })
    setTitleSaved(t('Saved'))
  }, t('Could not reset the title.'))

  const cantMoveUp = locked || !role || role.isEveryone || role.position === roles[0].position || !outranks(role.position + 1)
  const cantMoveDown = locked || !role || role.isEveryone || role.position <= 1

  // A role in the list: a row, or a chip in the strip (two lines high when it says what the role is)
  const item = (on: boolean, lined = false) => strip ? (lined ? stripChipLined(on) : stripChip(on)) : `flex min-h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] ${on ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`
  const count = strip ? stripCount : 'text-[13px] text-muted'
  // What a role is, under its name in the list, at every width (in the strip, 1024–1279 px, as a chip's second line,
  // 0103-first-hour-2; cut at 16rem there, so a long server name can't widen the owner's chip past the strip): the
  // owner, the two seeded roles while they keep their names and what they were seeded with, and Members
  const roleLine = `block truncate text-[13px] font-normal leading-snug text-muted ${strip ? 'max-w-[16rem]' : ''}`
  const lineOf = (r: Role) => r.isEveryone ? t('Everyone') : !seededAsIs(r) || !seededPermissions(r) ? null : r.seeded === 'provost' ? t('Manages the server') : t('Moderates')
  // Who bans, for the Proctor's pane: the seeded Provost, while it keeps its name and Ban members
  const provostBans = !!roles?.some((r) => r.seeded === 'provost' && seededAsIs(r) && hasPermission(r.permissions, Permissions.BAN_MEMBERS))
  // Under the list, or at the end of the strip's heading
  const newRole = canManage && (me.isOwner || (me.rank ?? 0) >= 1) && (
    <button onClick={() => void create()} className={`${strip ? 'shrink-0' : 'mt-3'} flex h-11 items-center gap-2 rounded-pill border border-dashed border-faint px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-10`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      {t('New role')}
    </button>
  )

  return (
    <>
      <PageHeader title={t('{{server}} roles', { server: serverName })} sub={t('What each role can do. People get everything from all of their roles combined.')} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <div className={strip ? '' : 'flex flex-col gap-8 xl:flex-row'}>
        {/* Role list: a column beside the role from 1280 px, a strip above it from 1024, a page of its own below that */}
        <div className={strip ? 'contents' : `xl:w-[260px] xl:shrink-0 ${!wide && opened ? 'hidden' : ''}`}>
          <div className={strip ? '-mb-1 flex min-h-10 items-center gap-2' : 'mb-2'}>
            <div className="flex-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Highest first')}</div>
            {strip && newRole}
          </div>
          <Strip on={strip}>
            <ul aria-label={t('Roles')} className={strip ? 'flex flex-wrap items-center gap-1.5' : 'space-y-0.5'}>
              <li className={strip ? 'flex min-w-0 max-w-full' : undefined}>
                <button onClick={() => { setSelected('master'); setOpened(true) }} aria-current={wide && selected === 'master'} className={item(wide && selected === 'master', true)}>
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#8a4b2d]" aria-hidden="true" />
                  <span className="min-w-0 flex-1"><span className="block truncate">{title}</span><span className={roleLine}>{t('Owns {{server}}', { server: serverName })}</span></span>
                  <span className={count}>1</span>
                </button>
              </li>
              {roles.map((r) => (
                <li key={r.id} className={strip ? 'flex min-w-0 max-w-full' : undefined}>
                  <button onClick={() => { setSelected(r.id); setAdding(false); setOpened(true) }} aria-current={wide && selected === r.id} className={item(wide && selected === r.id, !!lineOf(r))}>
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: r.color ?? 'rgb(var(--faint))' }} aria-hidden="true" />
                    {!lineOf(r)
                      ? <span className="min-w-0 flex-1 truncate">{roleName(r)}</span>
                      : <span className="min-w-0 flex-1"><span className="block truncate">{roleName(r)}</span><span className={roleLine}>{lineOf(r)}</span></span>}
                    {!outranks(r.position) && !r.isEveryone && (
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
            {t('A role outranks every role after it. You can only edit roles below your own highest role, and only hand out permissions you have yourself.')}
          </p>
        </div>

        {/* Selected role */}
        {/* A container of its own (0.9.16): the permissions take two columns when this pane, not the page, has the room */}
        <div className={`settings-col min-w-0 flex-1 ${strip ? underStrip : ''} ${!wide && !opened ? 'hidden' : ''}`}>
          {!wide && (
            <button onClick={() => setOpened(false)} className="-ml-1 mb-4 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 text-sm font-semibold text-ink hover:bg-hover md:h-10">
              <BackChevron />
              {t('All roles')}
            </button>
          )}
          {selected === 'master' ? (
            <section aria-labelledby="master-title">
              <h2 id="master-title" className="break-words font-display text-2xl font-semibold">{title}</h2>
              <p className="mt-2 max-w-[560px] text-[15px] leading-relaxed text-muted">
                {byTitle(titled,
                  () => t("The Principal owns {{server}}. They have every permission, no role can limit them, and only they can delete the server. There's always exactly one.", { server: serverName }),
                  (own) => t("The {{title}} owns {{server}}. They have every permission, no role can limit them, and only they can delete the server. There's always exactly one.", { title: own, server: serverName }))}
              </p>
              {me.isOwner && (
                <div className="mt-5 max-w-[420px]">
                  <label htmlFor="owner-title" className={labelClass}>{t('Title')}</label>
                  <input
                    id="owner-title"
                    className={inputClass}
                    value={typedTitle ?? titled ?? ''}
                    placeholder={t('Principal')}
                    maxLength={32}
                    aria-describedby="owner-title-hint"
                    aria-invalid={!!titleError}
                    onChange={(e) => { setTypedTitle(e.target.value); setTitleSaved('') }}
                    onBlur={(e) => void saveTitle(e.target.value.trim())}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveTitle(e.currentTarget.value.trim()) } }}
                  />
                  {/* (always there, so what it says is read; it takes room only while it says something) */}
                  <p role="status" className={titleSaved ? 'mt-2 text-[13px] font-semibold text-accent-ink' : 'sr-only'}>{titleSaved}</p>
                  {titleError
                    ? <p id="owner-title-hint" role="alert" className="mt-2 text-[13px] text-danger">{titleError}</p>
                    : <p id="owner-title-hint" className="mt-2 text-[13px] text-muted">{t('What {{server}} calls its owner, wherever it shows. Leave it empty for Principal.', { server: serverName })}</p>}
                </div>
              )}
              {/* An instance Admin (0.9.20): never a title of their own, only Principal again; the Principal is told */}
              {!me.isOwner && titled && (lookingIn === 'moderate' || locksSettings) && (
                <div className="mt-5">
                  <button type="button" className={secondaryButton} onClick={() => void resetTitle()}>{t('Reset to Principal')}</button>
                  <p className="mt-2 max-w-[420px] text-[13px] text-muted">{t('As an instance Admin you can put the title back to Principal; {{server}}’s Principal is told.', { server: serverName })}</p>
                </div>
              )}
              {!me.isOwner && <p role="status" className="sr-only">{titleSaved}</p>}
              {owner && (
                <div className="mt-5 flex items-center gap-3 rounded-14 border border-line bg-surface p-4">
                  <Avatar id={owner.id} name={owner.name} image={owner.image} size={44} />
                  <span>
                    <span className="block text-[15px] font-semibold">{owner.name}</span>
                    <span className="block text-[13px] text-muted">
                      {byTitle(titled, () => t('Principal since {{date}}', { date: monthYear(owner.joinedAt) }), (own) => t('{{title}} since {{date}}', { title: own, date: monthYear(owner.joinedAt) }))}
                    </span>
                  </span>
                </div>
              )}
              {me.isOwner && (transfer?.status === 'pending' ? (
                <div role="status" className="mt-5 flex flex-wrap items-center gap-3 rounded-14 border border-line bg-sidebar p-4">
                  <span className="flex-1 text-[15px]">
                    <Trans t={t}>Waiting for <strong>{{ name: transfer.to.name }}</strong> to accept. The request expires on {{ date: shortDate(transfer.expiresAt) }}.</Trans>
                    {/* The role you chose to keep (0.9.21) */}
                    <span className="mt-1 block font-semibold">{transfer.keep.kind === 'role' && transfer.keep.role
                      ? t('You keep the {{role}} role.', { role: transfer.keep.role.name })
                      : t('You keep no role there.')}</span>
                  </span>
                  <button className={secondaryButton} onClick={() => void run(async () => { await api.delete(`/api/servers/${serverId}/transfer`); loadTransfer() }, t('Could not cancel the request.'))}>
                    {t('Cancel request')}
                  </button>
                </div>
              ) : (
                <button className={`${secondaryButton} mt-5`} onClick={() => setTransferring(true)}>{t('Transfer ownership…')}</button>
              ))}
              {transferring && (
                <TransferDialog serverId={serverId} serverName={serverName} onSent={setTransfer} onClose={() => setTransferring(false)} />
              )}
            </section>
          ) : role && (
            <section aria-label={t('Role: {{role}}', { role: roleName(role) })}>
              {locked && canManage && (
                <p className="mb-4 rounded-10 bg-sidebar px-4 py-3 text-sm text-muted">
                  {highestOwn ? t('You can only edit roles below {{role}}, your own highest role.', { role: highestOwn.name }) : t('You can only edit roles below your own highest role.')}
                </p>
              )}

              {/* A wide pane (0.9.16): the name and its color on one line */}
              <div className="col-wide:flex col-wide:flex-wrap col-wide:items-end col-wide:gap-x-12">
              <div className="flex flex-wrap items-end gap-3 col-wide:max-w-[48rem] col-wide:flex-1">
                <div className="min-w-[220px] flex-1">
                  <label htmlFor="role-name" className={labelClass}>{t('Role name')}</label>
                  <input
                    id="role-name"
                    key={role.id + role.name}
                    className={`${inputClass} disabled:bg-sidebar disabled:text-muted`}
                    defaultValue={roleName(role)}
                    maxLength={32}
                    disabled={locked || role.isEveryone}
                    onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== role.name) void patch({ name: v }) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                  />
                </div>
                {!role.isEveryone && (
                  <div className="flex gap-2">
                    <button className="flex h-12 w-12 shrink-0 items-center justify-center rounded-pill border border-edge text-ink hover:bg-hover disabled:opacity-40" aria-label={t('Move role up')} disabled={cantMoveUp} onClick={() => void move('up')}>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
                    </button>
                    <button className="flex h-12 w-12 shrink-0 items-center justify-center rounded-pill border border-edge text-ink hover:bg-hover disabled:opacity-40" aria-label={t('Move role down')} disabled={cantMoveDown} onClick={() => void move('down')}>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                    </button>
                    <button className="inline-flex h-12 items-center justify-center rounded-pill border border-edge px-5 text-[15px] font-semibold text-danger-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40" disabled={locked} onClick={() => setDeleting(role)}>{t('Delete role')}</button>
                  </div>
                )}
              </div>

              {role.isEveryone ? (
                <p className="mt-3 text-sm text-muted">
                  {t("Everyone in {{server}} has this role, and it can't be removed or renamed. Its permissions are the baseline every other role adds to.", { server: serverName })}
                </p>
              ) : (
                <fieldset className="mt-5 col-wide:mt-0">
                  <legend className={labelClass}>{t('Color')}</legend>
                  <div className="flex flex-wrap items-center gap-2 md:gap-2.5">
                    {SWATCHES.map((c) => (
                      <button key={c.hex} aria-label={t(c.label)} aria-pressed={role.color === c.hex} disabled={locked}
                        onClick={() => void patch({ color: c.hex })}
                        className="h-11 w-11 rounded-pill disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:w-8"
                        style={{ background: c.hex, boxShadow: role.color === c.hex ? '0 0 0 3px rgb(var(--paper)), 0 0 0 5px rgb(var(--ink))' : 'none' }} />
                    ))}
                    <button aria-label={t('No color')} aria-pressed={role.color === null} disabled={locked} onClick={() => void patch({ color: null })}
                      className="flex h-11 w-11 items-center justify-center rounded-pill border border-edge text-muted disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:w-8"
                      style={{ boxShadow: role.color === null ? '0 0 0 3px rgb(var(--paper)), 0 0 0 5px rgb(var(--ink))' : 'none' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 19L19 5" /></svg>
                    </button>
                  </div>
                  <p className="mt-2 text-[13px] text-muted">{t("Names show in the color of someone's highest colored role.")}</p>
                </fieldset>
              )}
              </div>
              {/* A seeded role under its seeded name (the strip's only place for it, and the page's on a phone): what Slandr
                  made it for, and what it does while its permissions are still the ones it was seeded with */}
              {seededAsIs(role) && (
                <p className="mt-4 max-w-[640px] text-sm leading-relaxed text-muted">
                  {role.seeded === 'provost'
                    ? seededPermissions(role)
                      ? t('Slandr starts every server with this role, for the people who run it with you: channels, roles below it, invites, bans.')
                      : t('Slandr starts every server with this role, for the people who run it with you.')
                    : seededPermissions(role)
                      ? [t('Slandr starts every server with this role, for moderators: they delete and pin messages, time people out and remove them, and keep order in voice.'), provostBans && t('Banning is the Provosts’.')].filter(Boolean).join(' ')
                      : t('Slandr starts every server with this role, for moderators.')}
                </p>
              )}

              <div className="col-wide:grid col-wide:grid-cols-2 col-wide:items-start col-wide:gap-x-6">

              {/* Mentions (4.17, 0.7.5): anyone who can post may @mention it. */}
              {!role.isEveryone && (
                <section className="mt-6 flex items-start gap-4 rounded-14 border border-line bg-surface px-[18px] py-4">
                  <div className="min-w-0 flex-1">
                    <h3 id="role-mentionable" className="text-base font-semibold">{t('Anyone can mention this role')}</h3>
                    <p className="mt-0.5 text-sm text-muted">
                      {t('Anyone who can post can write @{{role}} to notify its {{count}} people. Off: only those with Mention @everyone, @here and all roles.', { role: role.name, count: role.memberCount, defaultValue_one: 'Anyone who can post can write @{{role}} to notify its {{count}} person. Off: only those with Mention @everyone, @here and all roles.' })}
                    </p>
                    {/* Mentions of everyone locked by an instance Admin (0.9.21): a role anyone may mention notifies nobody meanwhile */}
                    {serverLocks.mentions && role.mentionable && (
                      <p role="note" className="mt-2 flex items-start gap-1.5 text-[13px] text-muted">
                        <span className="mt-0.5 shrink-0"><LockIcon /></span>
                        <span>{t('While mentions of everyone are locked, @{{role}} reads as written and notifies nobody.', { role: role.name })}</span>
                      </p>
                    )}
                  </div>
                  <Switch labelledBy="role-mentionable" on={!!role.mentionable} disabled={locked} onChange={(mentionable) => void patch({ mentionable })} />
                </section>
              )}

              {/* Joining (4.13): people can pick this role for themselves; never one that moderates or manages. */}
              {!role.isEveryone && (
                <section className="mt-6 flex items-start gap-4 rounded-14 border border-line bg-surface px-[18px] py-4">
                  <div className="min-w-0 flex-1">
                    <h3 id="role-pickable" className={`text-base font-semibold ${canBePicked(role.permissions) ? '' : 'text-muted'}`}>{t('People can pick this role')}</h3>
                    <p className="mt-0.5 text-sm text-muted">{t('In onboarding, and later in Welcome and rules. They can drop it again.')}</p>
                    {!canBePicked(role.permissions) && (
                      <p role="note" className="mt-2.5 rounded-10 bg-sidebar px-3 py-2.5 text-[13px] leading-normal text-ink-soft">
                        {t('Roles with moderation or management permissions can’t be picked. {{role}} has {{permissions}}.', { role: roleName(role), permissions: labelList(PERMISSION_INFO.filter((p) => (BigInt(role.permissions) & Permissions[p.key]) !== 0n && !canBePicked(Permissions[p.key])).map((p) => t(p.label))) })}
                      </p>
                    )}
                  </div>
                  <Switch labelledBy="role-pickable" on={!!role.pickable && canBePicked(role.permissions)} disabled={locked || !canBePicked(role.permissions)} onChange={(pickable) => void patch({ pickable })} />
                </section>
              )}
              </div>

              <div role="tablist" aria-label={t('Role details')} className="mt-7 flex gap-6 border-b border-line">
                {(['permissions', 'members'] as const).map((one) => (
                  <button key={one} role="tab" aria-selected={tab === one} onClick={() => setTab(one)}
                    className={`-mb-px h-11 border-b-2 pb-2.5 text-[15px] md:h-auto ${tab === one ? 'border-ink font-semibold' : 'border-transparent font-medium text-muted hover:text-ink'}`}>
                    {one === 'permissions' ? t('Permissions') : t('Members · {{count}}', { count: role.memberCount })}
                  </button>
                ))}
              </div>

              {tab === 'permissions' ? (
                <div role="tabpanel" aria-label={t('Permissions')}>
                  {PERMISSION_GROUPS.map((group) => (
                    <section key={group} className="pt-5">
                      <h3 className={`mb-1 text-xs font-semibold uppercase tracking-[.08em] ${group === 'Dangerous' ? 'text-danger' : 'text-muted'}`}>{t(group)}</h3>
                      <div className="list-2">
                      {PERMISSION_INFO.filter((p) => p.group === group).map((p) => {
                        const bit = Permissions[p.key]
                        const on = (BigInt(role.permissions) & bit) !== 0n
                        const lacks = !holds(bit)
                        const fromEveryone = !role.isEveryone && !on && (BigInt(everyone.permissions) & bit) !== 0n
                        // Settings locked by an instance Admin (0.9.0): no role may hold it
                        const heldBack = !on && (withheld & bit) !== 0n
                        const hint = heldBack ? t('Locked by an instance Admin: no role here can have this.') : !locked && lacks ? t("You don't have this permission, so you can't give it.") : fromEveryone ? t('Everyone already has this from Members.') : ''
                        return (
                          <div key={p.key} className="flex items-center gap-6 border-b border-line py-3.5">
                            <div className="min-w-0 flex-1">
                              <div className={`text-[15px] font-semibold ${p.key === 'ADMINISTRATOR' ? 'text-danger-ink' : ''}`}>{t(p.label)}</div>
                              <div className="measure text-[13px] text-muted">{t(p.descriptionNamed ?? p.description, { server: serverName })}</div>
                              {hint && <div className={`mt-0.5 text-[13px] ${lacks ? 'text-danger-muted' : 'text-accent'}`}>{hint}</div>}
                            </div>
                            <Switch label={t(p.label)} on={on} disabled={locked || lacks || heldBack} danger={p.key === 'ADMINISTRATOR'}
                              onChange={() => void patch({ permissions: (BigInt(role.permissions) ^ bit).toString() })} />
                          </div>
                        )
                      })}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div role="tabpanel" aria-label={t('Members')} className="pt-4">
                  {role.isEveryone ? (
                    <p className="text-sm text-muted">{t('All {{count}} people in {{server}}. Everyone joins with this role.', { count: everyone.memberCount, server: serverName, defaultValue_one: '{{count}} person in {{server}}. Everyone joins with this role.' })}</p>
                  ) : (
                    <>
                      {holders?.length === 0 && <p className="py-2 text-sm text-muted">{t('Nobody has this role yet.')}</p>}
                      <ul>
                        {holders?.map((h) => (
                          <li key={h.id} className="flex h-14 items-center gap-3 border-b border-line">
                            <Avatar id={h.id} name={h.name} image={h.image} size={32} />
                            <span className="flex-1 text-[15px] font-medium">{h.name}</span>
                            {!locked && (
                              <button onClick={() => void take(h.id)} aria-label={t('Remove {{name}} from {{role}}', { name: h.name, role: role.name })}
                                className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>{t('Remove')}</button>
                            )}
                          </li>
                        ))}
                      </ul>
                      {!locked && (
                        <div className="relative mt-3">
                          <button onClick={() => setAdding(!adding)} aria-expanded={adding}
                            className="flex h-11 items-center gap-2 rounded-pill border border-dashed border-faint px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-10">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                            {t('Add people')}
                          </button>
                          {adding && (
                            <div className="absolute left-0 top-12 z-10 w-[320px] rounded-14 border border-edge bg-surface shadow-lift-1 animate-from-top">
                              <PersonSearch serverId={serverId} serverName={serverName} exclude={(holders ?? []).map((h) => h.id)} someListed={false}
                                onPick={(m) => { setAdding(false); void give(m.id) }} onClose={() => setAdding(false)} />
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {deleting && (
        <Modal title={t('Delete {{name}}?', { name: deleting.name })} onClose={() => setDeleting(null)}>
          <p className="text-[15px] text-muted">
            {deleting.memberCount === 0 ? t('Nobody has this role.') : t('{{count}} people lose it, and whatever it let them do.', { count: deleting.memberCount, defaultValue_one: '{{count}} person loses it, and whatever it let them do.' })}
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDeleting(null)}>{t('Cancel')}</button>
            <button className={dangerButton}
              onClick={() => {
                const target = deleting
                setDeleting(null)
                void run(async () => {
                  await api.delete(`${base}/${target.id}`)
                  setSelected(roles.find((r) => r.id !== target.id)?.id ?? 'master')
                }, t('Could not delete the role.'))
              }}>
              {t('Delete role')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
