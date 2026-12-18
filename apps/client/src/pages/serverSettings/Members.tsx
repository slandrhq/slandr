import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { MEMBER_SEARCH_MAX, Permissions, SocketEvents } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import { roleTextColor } from '../../lib/roleColor'
import type { Member, Role } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useCan, useServerStore } from '../../stores/serverStore'
import { usePeopleStore } from '../../stores/peopleStore'
import { useDebounced, useMemberList } from '../../lib/people'
import { Avatar } from '../../components/ui/Avatar'
import { BotTag } from '../../components/ui/BotTag'
import { BanDialog, RemoveDialog } from '../../components/chat/MemberCard'
import { TimeoutDialog } from '../../components/dialogs/ReportDialog'
import { DeleteRecentDialog } from '../../components/dialogs/ModerationDialogs'
import { Sheet } from '../../components/ui/Sheet'
import { menuKeys, takeMenu } from '../../components/layout/useMenu'
import { DotsIcon, SheetAction, SheetTitle } from '../../components/layout/PhoneSettings'
import { useDesktop } from '../../lib/media'
import { PageHeader } from '../../components/layout/SettingsPage'
import { shortDateYear } from '../../lib/clock'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'

const CLOCK = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
const LEAVE = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" /></svg>
const TRASH = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
const BAN = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 6.5l11 11" /></svg>

const date = shortDateYear
// On a phone a role's × and "+ Role" take a tap in 44 px (0.9.13): nothing is drawn, and a person's rows of roles sit 12 px apart so two areas never meet.
const reach = "relative before:absolute before:content-[''] md:before:hidden"

/**
 * Server settings → Members: everyone in the server, the roles each one
 * holds, and (for those who can) giving and taking roles, removing and
 * banning. The rank rule decides what you can change: only roles below your
 * highest, only people ranked below you.
 */
export function ServerMembersPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const access = useServerStore((s) => s.access[serverId])
  const memberCount = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.memberCount)
  // What the server calls its owner (0.9.20): the Principal's chip and their row
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const myId = useAuthStore((s) => s.user?.id)
  const canGive = useCan(serverId, Permissions.MANAGE_ROLES)
  const canKick = useCan(serverId, Permissions.KICK_MEMBERS)
  const canTimeOut = useCan(serverId, Permissions.TIMEOUT_MEMBERS)
  const canBan = useCan(serverId, Permissions.BAN_MEMBERS)
  const [roles, setRoles] = useState<Role[]>([])
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [menu, setMenu] = useState<{ kind: 'add' | 'actions'; id: string } | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'remove' | 'ban' | 'timeout' | 'recent'; member: Member } | null>(null)
  // Deleting someone's recent messages (0.9.12): for whoever deletes other people's messages somewhere here
  const moderatesSome = useServerStore((s) => !!s.channels[serverId]?.some((c) => c.moderator))
  const canClean = useCan(serverId, Permissions.MANAGE_MESSAGES) || moderatesSome
  const desktop = useDesktop()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const loadRoles = useCallback(() => {
    api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`).then((r) => setRoles(r.roles.filter((x) => !x.isEveryone))).catch(() => setError(t('Could not load roles.')))
  }, [serverId, t])
  useEffect(() => { loadRoles() }, [serverId, loadRoles])
  // The list (0.9.0): a page at a time from the server, filtered by role
  // and by name there, so a large server never loads everyone here.
  const q = search.trim().toLowerCase()
  const slowQ = useDebounced(q, 150)
  const list = useMemberList(serverId, { ...(filter !== 'all' && { roleId: filter }), ...(slowQ && { q: slowQ }), limit: 100 })
  // The same list asked for again (a role given or taken, here or by someone else) keeps its rows until the
  // answer comes: the bones and the settle are for a list's first arrival, and the table does not blink empty.
  // Another filter or another search is another list.
  const listed = `${serverId}|${filter}|${slowQ}`
  const [had, setHad] = useState<{ listed: string; rows: Member[] } | null>(null)
  if (list.loaded && (had?.listed !== listed || had.rows !== list.members)) setHad({ listed, rows: list.members })
  const members = list.loaded ? list.members : had?.listed === listed ? had.rows : undefined
  const settling = useSettle(!!members)
  // Roles renamed, added or reordered elsewhere: show it (the member list refreshes by itself).
  useEffect(() => {
    const socket = getSocket()
    const onRoles = (e: { serverId: string }) => { if (e.serverId === serverId) loadRoles() }
    socket.on(SocketEvents.ROLES_UPDATED, onRoles)
    return () => { socket.off(SocketEvents.ROLES_UPDATED, onRoles) }
  }, [serverId, loadRoles])

  const myRank = access?.isOwner ? Infinity : access?.rank ?? 0
  // The rank rule: only roles below your highest, only people ranked below you.
  const roleBelowMe = (r: Role) => r.position < myRank
  const personBelowMe = (m: Member) => !m.isOwner && m.id !== myId && (access?.isOwner || (m.role?.position ?? 0) < myRank)
  const byId = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles])

  const setRole = async (m: Member, role: Role, give: boolean) => {
    setMenu(null)
    setBusy(`${m.id}:${role.id}`)
    setError('')
    try {
      await (give ? api.put : api.delete)(`/api/servers/${serverId}/roles/${role.id}/members/${m.id}`)
      usePeopleStore.getState().invalidate(serverId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : give ? t("Couldn't give {{role}}.", { role: role.name }) : t("Couldn't take away {{role}}.", { role: role.name }))
    } finally {
      setBusy(null)
      // The keyboard, left in the list that closed, goes to the row's button once the list has been fetched again (K05)
      if (document.activeElement === document.body) backTo.current = m.id
    }
  }
  const backTo = useRef<string | null>(null)
  useEffect(() => {
    const id = backTo.current
    if (!id || !members || list.loading) return
    backTo.current = null
    // The row's first list button: "Give … a role", or More actions when there is no role left to give
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-member="${CSS.escape(id)}"] [aria-haspopup="menu"]`)?.focus({ preventScroll: true }))
  }, [members, list.loading])

  // In the server's order: the Principal, then by top role, then by name.
  const shown = members ?? []
  const total = !slowQ && list.total !== null ? list.total : null
  // How many people the page is about, for its headline: what the list itself counts with nothing narrowing it,
  // once it has said (it leaves deactivated accounts out, and follows someone removed here), and the server
  // list's count until then. A server just made has neither yet: null, so the headline is the page's name.
  const [everyone, setEveryone] = useState<{ of: string; n: number } | null>(null)
  if (filter === 'all' && total !== null && (everyone?.of !== serverId || everyone.n !== total)) setEveryone({ of: serverId, n: total })
  const headcount = (everyone?.of === serverId ? everyone.n : memberCount) ?? null
  // Counts from what's known without listing anyone: the server's count,
  // each role's; "No role" only once it's shown.
  const chips = [
    { id: 'all', label: t('All'), count: headcount ?? undefined },
    { id: 'master', label: masterTitle, count: 1 },
    ...roles.map((r) => ({ id: r.id, label: r.name, count: filter === r.id && total !== null ? total : r.memberCount })),
    { id: 'none', label: t('No role'), count: filter === 'none' && total !== null ? total : undefined },
  ]

  const search_box = (
    <label className="ml-auto flex h-11 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 md:w-[240px]">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input aria-label={t('Search members')} placeholder={t('Search by name')} value={search} onChange={(e) => setSearch(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none md:text-sm" />
    </label>
  )
  const sheetFor = menu?.kind === 'actions' && !desktop ? shown.find((m) => m.id === menu.id) : undefined

  return (
    <>
      <PageHeader title={t('Members')} count={headcount} noun={(count) => t('{{count, number}} members', { count, defaultValue_one: '{{count, number}} member' })}
        subCounted={canGive ? `${t('Everyone in {{server}}.', { server: serverName })} ${t('Give and take roles below your own highest role.')}` : t('Everyone in {{server}}.', { server: serverName })} sub={<>
        {headcount !== null ? t('{{count}} people in {{server}}.', { count: headcount, server: serverName, defaultValue_one: '{{count}} person in {{server}}.' }) : members || canGive ? '' : '\u00a0'}
        {canGive && ` ${t('Give and take roles below your own highest role.')}`}
      </>} />

      {/* The filters wrap onto rows at every width, so none is cut at the edge (0.9.13). Phones: the search under them. */}
      <div className="mb-2.5 flex flex-wrap items-center gap-2 md:mb-4">
        {chips.map((c) => (
          <button key={c.id} onClick={() => setFilter(c.id)} aria-pressed={filter === c.id}
            className={`flex h-11 max-w-full items-center gap-2 whitespace-nowrap rounded-pill border px-4 text-sm md:h-10 ${filter === c.id ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
            <span className="truncate">{c.label}</span> {c.count !== undefined && <span className="text-muted">{c.count}</span>}
          </button>
        ))}
        {desktop && search_box}
      </div>
      {!desktop && <div className="mb-2">{search_box}</div>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      {/* A search that matches nobody leaves no rows: then it's no table at all (0.9.18, 5d), not an empty one, which a screen reader announces as a table with nothing in it */}
      <div role={members && shown.length === 0 ? undefined : 'table'} aria-label={members && shown.length === 0 ? undefined : t('Members of {{server}}', { server: serverName })}>
        <div role="row" className={`${members && shown.length === 0 ? 'hidden' : 'hidden md:grid'} h-11 grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_110px_48px] items-center gap-4 border-b border-line text-xs font-semibold uppercase tracking-[.08em] text-muted`}>
          <div role="columnheader">{t('Member')}</div><div role="columnheader">{t('Roles')}</div><div role="columnheader">{t('Joined')}</div><div />
        </div>
        {/* The rows are a group, so they settle one after another and the column heads above them hold still */}
        <div role="rowgroup" className={settling ? 'settle-rows' : undefined}>
          {shown.map((m) => {
            const you = m.id === myId
            const theirs = (m.roleIds ?? []).map((id) => byId.get(id)).filter((r): r is Role => !!r)
            const editable = canGive && personBelowMe(m)
            const addable = roles.filter((r) => roleBelowMe(r) && !m.roleIds?.includes(r.id))
            const actions = [
              canTimeOut && personBelowMe(m) && { label: t('Time out…'), danger: false, open: () => setDialog({ kind: 'timeout', member: m }) },
              // Below you by the rank rule, or with no role above @everyone (someone who moderates one channel holds no role for it)
              canClean && !you && !m.isOwner && (personBelowMe(m) || !m.role) && { label: t('Delete recent messages…'), danger: false, open: () => setDialog({ kind: 'recent', member: m }) },
              canKick && personBelowMe(m) && { label: t('Remove from server…'), danger: false, open: () => setDialog({ kind: 'remove', member: m }) },
              canBan && personBelowMe(m) && { label: t('Ban…'), danger: true, open: () => setDialog({ kind: 'ban', member: m }) },
            ].filter(Boolean) as { label: string; danger: boolean; open: () => void }[]
            return (
              <div role="row" key={m.id} data-member={m.id} className="relative grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-line py-3 pr-12 md:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_110px_48px] md:pr-0">
                <div role="cell" className="flex min-w-0 items-center gap-3">
                  <Avatar id={m.id} name={m.name} image={m.image} size={40} online={m.online} />
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-semibold" style={{ color: roleTextColor(m.color) }}>
                      {m.name}{m.bot && <BotTag className="ml-1.5" />}{you && <span className="ml-1.5 text-[13px] font-medium text-muted">{t('you', { context: 'tag' })}</span>}
                    </div>
                    <div className="truncate text-[13px] text-muted md:hidden">{t('Joined {{date}}', { date: date(m.joinedAt) })}</div>
                  </div>
                </div>

                <div role="cell" className="relative flex flex-wrap items-center gap-x-1.5 gap-y-3 md:gap-y-1.5">
                  {m.isOwner ? (
                    <span className="inline-flex h-8 items-center gap-1.5 text-sm font-semibold">
                      {masterTitle}
                      <svg aria-label={t('Locked')} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                    </span>
                  ) : theirs.length === 0 && !editable ? (
                    <span className="text-sm text-muted">{t('No role')}</span>
                  ) : null}
                  {theirs.map((r) => {
                    const removable = editable && roleBelowMe(r)
                    return (
                      <span key={r.id} className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-pill border border-edge bg-surface pl-2.5 pr-1 text-[13px] font-medium">
                        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color ?? 'rgb(var(--track))' }} />
                        <span className="truncate" title={r.name}>{r.name}</span>
                        {removable ? (
                          <button aria-label={t('Take {{role}} away from {{name}}', { role: r.name, name: m.name })} title={t('Take {{role}} away', { role: r.name })} disabled={busy === `${m.id}:${r.id}`}
                            onClick={() => void setRole(m, r, false)}
                            className={`${reach} flex h-6 w-6 shrink-0 items-center justify-center rounded-pill text-muted before:-inset-[10px] hover:bg-hover hover:text-ink disabled:opacity-50`}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                          </button>
                        ) : <span className="w-1.5 shrink-0" />}
                      </span>
                    )
                  })}
                  {editable && addable.length > 0 && (
                    <>
                      <button aria-haspopup="menu" aria-expanded={menu?.kind === 'add' && menu.id === m.id} aria-label={t('Give {{name}} a role', { name: m.name })}
                        onClick={() => setMenu(menu?.kind === 'add' && menu.id === m.id ? null : { kind: 'add', id: m.id })}
                        className={`${reach} inline-flex h-8 items-center gap-1 rounded-pill border border-dashed border-faint px-3 text-[13px] font-semibold text-ink-soft before:-inset-x-px before:-inset-y-[7px] hover:bg-hover`}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                        {t('Role')}
                      </button>
                      {menu?.kind === 'add' && menu.id === m.id && (
                        <>
                          <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                          <ul ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(null))} role="menu" aria-label={t('Roles to give {{name}}', { name: m.name })} className="absolute left-0 top-full z-40 mt-2 max-h-[320px] w-[240px] overflow-y-auto rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
                            {addable.map((r) => (
                              <li key={r.id} role="none">
                                <button role="menuitem" onClick={() => void setRole(m, r, true)}
                                  className="flex h-11 w-full items-center gap-2 rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover md:h-10">
                                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: r.color ?? 'rgb(var(--track))' }} />
                                  {r.name}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </>
                  )}
                </div>

                <div role="cell" className="hidden text-sm text-muted md:block">{date(m.joinedAt)}</div>

                <div role="cell" className="absolute -right-0.5 top-2.5 md:relative md:right-auto md:top-auto">
                  {actions.length > 0 && (
                    <>
                      <button aria-label={t('More actions for {{name}}', { name: m.name })} aria-haspopup="menu" aria-expanded={menu?.kind === 'actions' && menu.id === m.id}
                        onClick={() => setMenu(menu?.kind === 'actions' && menu.id === m.id ? null : { kind: 'actions', id: m.id })}
                        className="flex h-11 w-11 items-center justify-center rounded-pill text-muted hover:bg-hover md:h-10 md:w-10">
                        <DotsIcon />
                      </button>
                      {menu?.kind === 'actions' && menu.id === m.id && desktop && (
                        <>
                          <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                          <ul ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(null))} role="menu" aria-label={t('Actions for {{name}}', { name: m.name })} className="absolute right-0 top-11 z-40 w-[220px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
                            {actions.map((x) => (
                              <li key={x.label} role="none">
                                <button role="menuitem" onClick={() => { setMenu(null); x.open() }}
                                  className={`flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium ${x.danger ? 'text-danger hover:bg-danger-soft' : 'row-bar hover:bg-hover'}`}>{x.label}</button>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        {!members && <Bones label={t('Loading members')}><BoneRows rows={6} picture={40} lines={1} row="items-center gap-3 border-b border-line py-3 max-md:min-h-[107px] max-md:items-start" /></Bones>}
        {members && shown.length === 0 && <p role="status" className="py-6 text-sm text-muted">{t('Nobody matches.')}</p>}
        {slowQ && shown.length >= MEMBER_SEARCH_MAX && <p className="py-4 text-[13px] text-muted">{t('The first {{count}} by name. Type more of it to narrow them down.', { count: MEMBER_SEARCH_MAX })}</p>}
        {list.hasMore && (
          <button onClick={list.loadMore} disabled={list.loading} className="mt-3 h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-60 md:h-10">
            {list.loading ? t('Loading…') : list.total !== null ? t('Show more ({{count}} left)', { count: list.total - shown.length }) : t('Show more')}
          </button>
        )}
      </div>
      {!canGive && <p className="mt-4 text-[13px] text-muted">{t('Giving and taking roles needs the Manage roles permission.')}</p>}

      {/* Phones: a person's actions in a sheet (4.5). */}
      {sheetFor && (
        <Sheet label={t('Actions for {{name}}', { name: sheetFor.name })} onClose={() => setMenu(null)}>
          <SheetTitle title={sheetFor.name} sub={sheetFor.role ? t('Joined {{date}} · {{role}}', { date: date(sheetFor.joinedAt), role: sheetFor.role.name }) : t('Joined {{date}}', { date: date(sheetFor.joinedAt) })} />
          {canTimeOut && <SheetAction icon={CLOCK} label={t('Time out…')} sub={t('Reads, but can’t post or join calls')} onClick={() => { setMenu(null); setDialog({ kind: 'timeout', member: sheetFor }) }} />}
          {canClean && sheetFor.id !== myId && !sheetFor.isOwner && (personBelowMe(sheetFor) || !sheetFor.role) && <SheetAction icon={TRASH} label={t('Delete recent messages…')} sub={t('What they wrote lately, where you moderate')} onClick={() => { setMenu(null); setDialog({ kind: 'recent', member: sheetFor }) }} />}
          {canKick && <SheetAction icon={LEAVE} label={t('Remove from {{server}}…', { server: serverName })} sub={t('Can rejoin with an invite')} onClick={() => { setMenu(null); setDialog({ kind: 'remove', member: sheetFor }) }} />}
          {canBan && <SheetAction icon={BAN} label={t('Ban…')} sub={t('Can’t rejoin until the ban is lifted')} danger onClick={() => { setMenu(null); setDialog({ kind: 'ban', member: sheetFor }) }} />}
        </Sheet>
      )}
      {dialog?.kind === 'timeout' && <TimeoutDialog serverId={serverId} serverName={serverName} userId={dialog.member.id} name={dialog.member.name} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && <RemoveDialog serverId={serverId} serverName={serverName} member={dialog.member} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'recent' && <DeleteRecentDialog serverId={serverId} member={dialog.member} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'ban' && <BanDialog serverId={serverId} serverName={serverName} member={dialog.member} onClose={() => setDialog(null)} />}
    </>
  )
}
