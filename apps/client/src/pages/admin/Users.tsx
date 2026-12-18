import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { DEMO_AVATAR, InstancePermissions, canGrantRole, canManageAccount, hasInstanceAccess, tk, type Badge, type InstanceAccess } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import { timeAgo, useMinute } from '../../lib/time'
import { andList, shortDate } from '../../lib/clock'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Avatar } from '../../components/ui/Avatar'
import { fitBelow, menuKeys, takeMenu } from '../../components/layout/useMenu'
import { Modal, dangerButton, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { DeactivateDialog } from '../../components/dialogs/DeactivateDialog'
import { GiveRoleDialog, canTakeBack, roleWarning } from '../../components/dialogs/GiveRoleDialog'
import type { InstanceRole } from './Roles'
import { Sheet } from '../../components/ui/Sheet'
import { DotsIcon, SheetAction, SheetTitle } from '../../components/layout/PhoneSettings'
import { useDesktop, useStrip, useWide } from '../../lib/media'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { BotTag } from '../../components/ui/BotTag'
import { Bone, BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { BadgeCoin } from '../../components/badges/BadgeCoin'
import { GiveBadgeMenu } from '../../components/badges/GiveBadgeMenu'
import { onBadgesChanged } from '../../lib/badges'
import { showUndo } from '../../components/badges/UndoToast'
import { HostLine, TakeHostDialog } from '../../components/hosting/UsersHosting'
import { AcceptanceLine, type Accepted } from '../../components/ui/AcceptanceLine'
import type { HostMadeView } from '@slandr/shared'

/*
 * The filter row as this browser last saw it (0.9.13): each chip's name and how many digits its count had. The roles
 * and the counts come with the list, and a row drawn without them was shorter: at 1080 px the search then dropped to
 * a line of its own and the table moved 46 px down (52 on a phone) as they landed. While the list waits the row is
 * drawn from here at its full size, the counts unseen; a browser that has never seen it draws the three roles an
 * instance starts with as bones.
 */
const KEPT_FILTERS = 'slandr.adminPeopleFilters'
interface KeptChip { id: string; label: string; digits: number }
function keptFilters(): KeptChip[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEPT_FILTERS) ?? 'null')
    return Array.isArray(kept) && kept.length > 0 && kept.every((c) => typeof c?.id === 'string' && typeof c.label === 'string' && Number.isInteger(c.digits)) ? kept as KeptChip[] : null
  } catch { return null }
}

/** A server someone owns, as the list of them shows it (0.9.13). */
interface OwnedServer { id: string; name: string; memberCount: number; iconUrl: string | null; iconColor?: string | null; iconLabel?: string | null; iconStyle?: 'made' | 'upload' | null }

interface Account {
  id: string
  name: string
  // null: no email (a bot's or a demo account's made-up address, 0.9.19)
  email: string | null
  noEmail?: boolean
  // Left out for a role that doesn't see emails (0.10.0 F9, S68: the Creator, Manage users, Reset passwords and Handle
  // reports do): not "no email"
  emailHidden?: boolean
  image: string | null
  // Whether that avatar is an uploaded photo (only photos can be removed)
  hasPhoto?: boolean
  isCreator: boolean
  role: { id: string; name: string; position: number } | null
  // A bot (0.8.0): tagged; its rank can't change
  bot?: boolean
  // A demo account (0.9.19): the showcase's cast. No rank, left out of every count, never signed in to
  demo?: boolean
  serverSlots: number | null
  serverLimit: number | null
  owns: string[]
  // The same servers, oldest first, with their members and icons (0.9.13)
  ownedServers?: OwnedServer[]
  deactivatedAt: string | null
  // An Admin deactivated them: only an Admin brings them back
  deactivatedByAdmin?: boolean
  emailVerified?: boolean
  // Signs in with a code after the password (5.13)
  twoFactorEnabled?: boolean
  // 0.9.13: a role that runs the instance needs a password to hold
  hasPassword?: boolean
  // Their answer to "are you 18 or older?" (0.9.12); null: not asked
  adult?: boolean | null
  // Ban evasion (0.9.18, part four): deactivated for abuse, and flagged (signed in on a device of an account that was)
  forAbuse?: boolean
  flagged?: boolean
  // The instance's badges they hold (0.9.19, part nine), in the card's order; one they keep off their card marked
  badges?: { id: string; hidden: boolean; years?: number }[]
  // How they became a Host, and how many Hosts their invites made (0.9.20)
  hosting?: HostMadeView | null
  createdAt: string
  // The front page they accepted (1.0.0): its version, when and which revision
  accepted?: Accepted
}

type Dialog =
  | { kind: 'reset' | 'avatar' | 'restore' | 'creator' | 'deactivate' | 'twoFactor' | 'adult' | 'demo' | 'undemo'; account: Account }
  // A higher role that holds administrative power is given only after its warning (0.9.13)
  | { kind: 'role'; account: Account; role: InstanceRole }
  // Taking Host away from someone whose invites made Hosts (0.9.20): do they keep it?
  | { kind: 'take'; account: Account; role: InstanceRole }
  | null

const icon = (d: string) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
// A row's actions, by what they do (their words are translated, so never the key)
type ActionId = 'badge' | 'demo' | 'undemo' | 'avatar' | 'restore' | 'deactivate' | 'reset' | 'twoFactor' | 'adult'
interface RowAction { id: ActionId; label: string; open: () => void }
const ACTION_ICONS: Partial<Record<ActionId, JSX.Element>> = {
  avatar: icon('M4 4l16 16M12 4a4 4 0 0 1 4 4M4 21c0-4 3.6-7 8-7'),
  restore: icon('M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4'),
  deactivate: icon('M9 4H5v16h4M16 8l4 4-4 4M20 12H9'),
  reset: icon('M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4'),
  twoFactor: icon('M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3'),
  // The demo picture's mask (0.9.19), and an arrow back from it
  demo: icon('M5.5 5h13v6.5a6.5 6.5 0 0 1-13 0zM8.6 9.2c.6-.5 1.4-.5 2 0M13.4 9.2c.6-.5 1.4-.5 2 0M9.3 13.3a3.3 3.3 0 0 0 5.4 0'),
  undemo: icon('M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11'),
  // The rosette (0.9.19, part nine)
  badge: icon('M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1'),
}

// The filters that aren't a role, by id: drawn translated, so a row kept from another visit (KEPT_FILTERS) says them in today's language
const USER_FILTER_WORDS: Record<string, string> = { all: tk('All'), creator: tk('Creator'), demo: tk('Demo'), deactivated: tk('Deactivated') }
// English's article for a rank, as lib/hosting's withArticle chooses it: each case a whole message
const takesAn = (word: string) => /^(?:[aeio]|u(?!s))/i.test(word)

// The table's columns, from 1024 px (0.9.13): the person takes what is left; rank and slots are only as wide as
// their controls. --rank is set on the table from the longest role name: 92 px holds the built-in ones, and a long
// one of your own gets up to 132 px (200 from 1280) before it is cut in its button. From 1280 "Instance rank" fits on
// one line and two servers' names fit side by side.
const COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_min(var(--rank,92px),132px)_170px_108px_40px] lg:gap-x-3 xl:grid-cols-[minmax(0,1fr)_clamp(112px,var(--rank,92px),200px)_170px_200px_40px] xl:gap-x-4'
// "Not confirmed", "Deactivated": never cut, never shrunk
const statusChip = 'inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-pill border px-[9px] text-xs font-semibold'

const accessOf = (a: Account): InstanceAccess => ({
  isCreator: a.isCreator, permissions: 0, role: a.role, rank: a.isCreator ? null : a.role?.position ?? 0,
})

/**
 * /admin/users (6.1): everyone on the instance, their rank (instance role),
 * server slots and servers; and removing avatars, restoring accounts and
 * resetting passwords. The rank rule decides what you can change.
 */
export default function AdminUsers() {
  const { t } = useTranslation('admin')
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const me = useAuthStore((s) => s.instance)
  const myId = useAuthStore((s) => s.user?.id)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const instanceEmail = useInstanceStore((s) => !!s.info?.emailEnabled)
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [roles, setRoles] = useState<InstanceRole[]>([])
  const [filter, setFilter] = useState<string>('all')
  const [kept] = useState(keptFilters)
  // ?q= from a profile card's Open in instance admin (3.5)
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  // What is open on a row: its rank menu, the list of the servers it owns, or its actions
  const [menu, setMenu] = useState<{ kind: 'rank' | 'actions' | 'owns' | 'badges' | 'chain'; id: string } | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [error, setError] = useState('')
  const settling = useSettle(!!accounts)
  const desktop = useDesktop()
  // From 1024 px the table has its columns and the search shares the filters' row; up to 1280 that row is tight
  const wide = useWide()
  const strip = useStrip()
  // Escape closes whichever of them is open and puts the focus back on what opened it
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      document.querySelector<HTMLElement>('[data-table="people"] [aria-expanded="true"]')?.focus() // i18n-english: a selector
      setMenu(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menu])
  // The list of what someone owns is brought into view as it opens: under a row at the foot of the window it would open out of sight
  useEffect(() => {
    if (menu?.kind === 'owns') document.querySelector('[data-table="people"] [role="dialog"]')?.scrollIntoView({ block: 'nearest' }) // i18n-english: a selector
  }, [menu])

  // The instance's badges, for the coins in each row (0.9.19)
  const [badges, setBadges] = useState<Map<string, Badge>>(new Map())
  const loadBadges = useCallback(() => {
    api.get<{ badges: Badge[] }>('/api/instance/badges').then((b) => setBadges(new Map(b.badges.map((x) => [x.id, x])))).catch(() => {})
  }, [])
  const load = useCallback(() => {
    Promise.all([
      api.get<{ users: Account[] }>('/api/instance/users'),
      api.get<{ roles: InstanceRole[] }>('/api/instance/roles'),
    ])
      .then(([u, r]) => { setAccounts(u.users); setRoles(r.roles) })
      .catch(() => setError(t('Could not load people.')))
    loadBadges()
  }, [loadBadges, t])
  useEffect(load, [load])
  // A badge given or taken (badges:changed, or this page's own): only the rows named load again, one burst at a time;
  // a change to the list itself reloads the list; a server's own badges aren't on this page
  useEffect(() => {
    let rows = new Set<string>(), list = false, all = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      if (all) load()
      else {
        if (list) loadBadges()
        for (const id of rows) {
          api.get<{ user: Account }>(`/api/instance/users/${id}`)
            .then((r) => setAccounts((as) => as?.map((a) => (a.id === id ? r.user : a)) ?? as)).catch(() => {})
        }
      }
      rows = new Set(); list = false; all = false
    }
    const off = onBadgesChanged((change) => {
      if (change && change.serverId !== null) return
      if (!change) all = true
      else if (change.userIds) for (const id of change.userIds) rows.add(id)
      else list = true
      clearTimeout(timer)
      timer = setTimeout(flush, 300)
    })
    return () => { off(); clearTimeout(timer) }
  }, [load, loadBadges])
  // Give a badge… on a phone: the list as a sheet (19.50-6)
  const [badgesFor, setBadgesFor] = useState<Account | null>(null)

  const can = (permission: number) => hasInstanceAccess(me, permission as never)
  const manageable = (a: Account) => !!me && a.id !== myId && canManageAccount(me, accessOf(a))
  const roleOf = (a: Account) => roles.find((r) => r.id === a.role?.id)

  const change = async (a: Account, body: { roleId?: string; serverSlots?: number | null; madeHosts?: 'keep' | 'demote' }) => {
    setMenu(null)
    setError('')
    try {
      const res = await withConfirm(CONFIRM_WHY.giveAdminRole, () => api.patch<{ take: string; kept: { id: string; name: string }[]; demoted: { id: string; name: string }[] } | undefined>(`/api/instance/users/${a.id}`, body))
      // Host taken away (0.9.20): said, with Undo for a few seconds
      if (res?.take && body.roleId && a.role) {
        const first = (n: string) => n.trim().split(/\s+/)[0]
        const to = roles.find((r) => r.id === body.roleId)?.name ?? t('User')
        const list = (people: { name: string }[]) => andList(people.map((x) => first(x.name)))
        const now = takesAn(to) ? t('{{name}} is an {{rank}} now.', { name: first(a.name), rank: to }) : t('{{name}} is a {{rank}} now.', { name: first(a.name), rank: to })
        const after = res.demoted.length ? t('{{people}} are Users too.', { people: list(res.demoted), count: res.demoted.length, defaultValue_one: '{{people}} is a User too.' })
          : res.kept.length ? t('{{people}} kept Host.', { people: list(res.kept) }) : ''
        // Undo puts back the role written down with the take (the server's record, not this page's)
        showUndo(after ? `${now} ${after}` : now, () => api.post(`/api/instance/users/${a.id}/hosting/undo-take`, { take: res.take }).then(load))
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
    }
    load()
  }

  // Demo accounts (0.9.19) hold no rank and are left out of every count: their own chip, and the header says how many
  const counts = useMemo(() => {
    const c = new Map<string, number>()
    for (const a of accounts ?? []) {
      const key = a.demo ? 'demo' : a.isCreator ? 'creator' : a.role?.id ?? ''
      c.set(key, (c.get(key) ?? 0) + 1)
    }
    return c
  }, [accounts])
  const demoCount = counts.get('demo') ?? 0
  const people = accounts ? accounts.length - demoCount : undefined
  const demoWords = demoCount === 0 ? '' : t('The {{count}} demo accounts aren’t counted.', { count: demoCount, defaultValue_one: 'The demo account isn’t counted.' })
  const withDemo = (line: string) => (demoWords ? `${line} ${demoWords}` : line)

  // A role that doesn't see emails searches by name (the server sends no address to match)
  const emailsHidden = (accounts ?? []).some((a) => a.emailHidden)
  const q = search.trim().toLowerCase()
  const shown = (accounts ?? []).filter((a) =>
    (filter === 'all' || (filter === 'deactivated' ? !!a.deactivatedAt : filter === 'demo' ? !!a.demo : filter === 'creator' ? a.isCreator : !a.demo && a.role?.id === filter)) &&
    (!q || a.name.toLowerCase().includes(q) || (a.email ?? '').toLowerCase().includes(q)))
  const chips = [
    { id: 'all', label: USER_FILTER_WORDS.all, count: accounts?.length ?? 0 },
    { id: 'creator', label: USER_FILTER_WORDS.creator, count: counts.get('creator') ?? 0 },
    ...roles.map((r) => ({ id: r.id, label: r.name, count: counts.get(r.id) ?? 0 })),
    // Only while there are any (or it's the filter on)
    ...(demoCount > 0 || filter === 'demo' ? [{ id: 'demo', label: USER_FILTER_WORDS.demo, count: demoCount }] : []),
    { id: 'deactivated', label: USER_FILTER_WORDS.deactivated, count: (accounts ?? []).filter((a) => a.deactivatedAt).length },
  ]
  // Kept for the next visit once the list is here; while it waits the row is the kept one (KEPT_FILTERS)
  const keep = accounts ? JSON.stringify(chips.map((c) => ({ id: c.id, label: c.label, digits: String(c.count).length }))) : null
  useEffect(() => { if (keep) try { localStorage.setItem(KEPT_FILTERS, keep) } catch { /* a browser that keeps nothing draws the row as before */ } }, [keep])
  const waiting: (KeptChip | null)[] | null = accounts || error ? null : kept ?? [{ id: 'all', label: USER_FILTER_WORDS.all, digits: 2 }, { id: 'creator', label: USER_FILTER_WORDS.creator, digits: 1 }, null, null, null, { id: 'deactivated', label: USER_FILTER_WORDS.deactivated, digits: 1 }]
  const topRole = roles[0]
  // The rank column is as wide as the longest role's button (COLUMNS caps it)
  // …and (0.9.20) wide enough for "by asking · Bram said yes" under a Host's rank
  const hostLines = (accounts ?? []).some((a) => a.hosting)
  const rankColumn = Math.max(92, 46 + Math.ceil(7.5 * Math.max(0, ...roles.map((r) => r.name.length))), demoCount ? 112 : 0, hostLines ? 168 : 0)
  const searchBox = (
    <label className="ml-auto flex h-11 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 lg:w-auto lg:min-w-[168px] lg:flex-[1_1_168px] xl:max-w-[280px]">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input aria-label={t('Search people')} placeholder={emailsHidden ? t('Search by name') : strip ? t('Name or email') : t('Search by name or email')} value={search} onChange={(e) => setSearch(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none md:text-sm" />
    </label>
  )
  // When an account was deactivated, and by whom or why when it's known: each case a whole message
  const deactivatedWhen = (a: Account) => {
    const when = timeAgo(a.deactivatedAt!)
    if (a.deactivatedByAdmin) return a.forAbuse ? t('{{when}} by an Admin, for abuse', { when }) : t('{{when}} by an Admin', { when })
    return a.forAbuse ? t('{{when}}, for abuse', { when }) : when
  }
  // A badge's coin: its name, its years, and whether they keep it off their card (in a tooltip, or for a screen reader)
  const coinName = (name: string, held: { years?: number; hidden: boolean }, as: 'title' | 'label') => {
    const badge = held.years ? `${name} · ${held.years}` : name
    if (!held.hidden) return badge
    return as === 'title' ? t('{{badge}} (kept off their card)', { badge }) : t('{{badge}}, kept off their card', { badge })
  }
  // Phones: a person's actions open in a sheet (6.2).
  const [sheet, setSheet] = useState<{ account: Account; actions: RowAction[] } | null>(null)
  // And so does the list of the servers someone owns
  const owner = menu?.kind === 'owns' && !desktop ? accounts?.find((a) => a.id === menu.id) : undefined

  return (
    <AdminLayout title={t('Users')} count={people ?? (error ? null : undefined)} noun={(count) => t('{{count, number}} users', { count, defaultValue_one: '{{count, number}} user' })}
      subCounted={withDemo(t('Everyone with an account on {{instance}}.', { instance: instanceName }))}
      subtitle={withDemo(people === undefined ? t('… people on {{instance}}.', { instance: instanceName }) : t('{{count}} people on {{instance}}.', { count: people, instance: instanceName, defaultValue_one: '{{count}} person on {{instance}}.' }))} wide>
      {/* The filters wrap onto rows at every width, so none is cut at the edge; phones: the search under them (6.2). From 1024 px the search
          shares their row and takes what they leave (with more roles than fit, it fills a row of its own); up to
          1280 the chips sit closer so it fits (0.9.13). */}
      <div role="group" aria-label={t('Filter people')} className="mb-2.5 flex flex-wrap items-center gap-2 md:mb-4 lg:gap-1.5 xl:gap-2">
        {/* Tabular numerals: a count is as wide as its digits are many, whatever they are, so the kept row is the real one's size */}
        {(waiting ?? chips).map((c, i) => c ? (
          <button key={c.id} onClick={() => setFilter(c.id)} aria-pressed={filter === c.id}
            className={`flex h-11 max-w-full items-center gap-2 whitespace-nowrap rounded-pill border px-4 text-sm md:h-10 lg:px-3 xl:px-4 ${filter === c.id ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
            <span className="truncate">{USER_FILTER_WORDS[c.id] ? t(USER_FILTER_WORDS[c.id]) : c.label}</span> <span className="tabular-nums text-muted">{'count' in c ? c.count : <span className="invisible">{'0'.repeat(c.digits)}</span>}</span>
          </button>
        ) : (
          // A role this browser cannot name yet: its chip's shape, shown only when the wait is longer than a blink, as every bone is
          <span key={i} aria-hidden="true" className="bones flex"><Bone className="h-11 w-[94px] rounded-pill md:h-10 lg:w-[86px] xl:w-[94px]" /></span>
        ))}
        {wide && searchBox}
      </div>
      {!wide && <div className="mb-2 md:mb-4">{searchBox}</div>}
      {me?.isCreator && <p className="mb-3 text-[13px] text-muted">{topRole ? t('To make someone the Creator, they must first have the {{role}} role.', { role: topRole.name }) : t('To make someone the Creator, they must first have the top role.')}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      {/* A search that matches nobody leaves no rows: then it's no table at all (0.9.18, 5d), not an empty one, which a screen reader announces as a table with nothing in it */}
      <div role={accounts && shown.length === 0 ? undefined : 'table'} aria-label={accounts && shown.length === 0 ? undefined : t('People')} data-table="people" style={{ '--rank': `${rankColumn}px` } as CSSProperties}>
        {/* No headings over an empty list */}
        {(!accounts || shown.length > 0) && (
          <div role="row" className={`hidden min-h-11 items-end border-b border-line pb-2.5 text-xs font-semibold uppercase leading-tight tracking-[.08em] text-muted lg:grid ${COLUMNS}`}>
            <div role="columnheader">{t('User', { context: 'column' })}</div><div role="columnheader">{t('Instance rank')}</div><div role="columnheader">{t('Server slots')}</div><div role="columnheader">{t('Owns')}</div><div />
          </div>
        )}
        {!accounts && !error && <Bones label={t('Loading people')}><BoneRows rows={6} picture={40} row="items-center gap-3 border-b border-line py-3 lg:min-h-[66px] max-lg:min-h-[161px] max-lg:items-start" /></Bones>}
        {/* The rows are a group, so they settle one after another and the column heads above them hold still (as Server settings → Members') */}
        <div role="rowgroup" className={settling ? 'settle-rows' : undefined}>
        {shown.map((a) => {
          const you = a.id === myId
          const role = roleOf(a)
          const unlimited = a.serverLimit === null
          const hosts = !a.isCreator && !!role && (role.permissions & InstancePermissions.OWN_SERVERS) !== 0 && !unlimited
          const slotsFor = a.serverLimit ?? 0
          const canChange = manageable(a) && can(InstancePermissions.MANAGE_USERS)
          const actions = [
            // The instance's badges (0.9.19, part nine): given and taken at once, under the rank rule; never a bot's or a demo account's
            canChange && !a.bot && !a.demo && !a.deactivatedAt && { id: 'badge', label: t('Give a badge…'), open: () => (desktop ? setMenu({ kind: 'badges', id: a.id }) : setBadgesFor(a)) },
            // Demo accounts (0.9.19): only an account with no email, never a bot; and turned back the same way
            a.noEmail && !a.bot && !a.demo && canChange && { id: 'demo', label: t('Make a demo account…'), open: () => setDialog({ kind: 'demo', account: a }) },
            a.demo && canChange && { id: 'undemo', label: t('Turn back into an ordinary account…'), open: () => setDialog({ kind: 'undemo', account: a }) },
            a.hasPhoto && manageable(a) && can(InstancePermissions.REMOVE_AVATARS) && { id: 'avatar', label: t('Remove avatar…'), open: () => setDialog({ kind: 'avatar', account: a }) },
            a.deactivatedAt && canChange && { id: 'restore', label: t('Restore account…'), open: () => setDialog({ kind: 'restore', account: a }) },
            !a.deactivatedAt && canChange && { id: 'deactivate', label: t('Deactivate account…'), open: () => setDialog({ kind: 'deactivate', account: a }) },
            // A demo account is never signed in to: no reset link until it's turned back
            !a.deactivatedAt && !a.demo && manageable(a) && can(InstancePermissions.RESET_PASSWORDS) && { id: 'reset', label: t('Reset password…'), open: () => setDialog({ kind: 'reset', account: a }) },
            // Lost their phone and backup codes (6.11): the same people who may reset their password.
            a.twoFactorEnabled && manageable(a) && can(InstancePermissions.RESET_PASSWORDS) && { id: 'twoFactor', label: t('Turn off 2FA…'), open: () => setDialog({ kind: 'twoFactor', account: a }) },
            // Answered the 18-or-older question (0.9.12), maybe by a slip: cleared, they're asked again.
            a.adult != null && can(InstancePermissions.MANAGE_SAFETY) && { id: 'adult', label: t('Clear the 18-or-older answer…'), open: () => setDialog({ kind: 'adult', account: a }) },
          ].filter(Boolean) as RowAction[]
          // The address in two halves: a long one breaks before the @ instead of being cut
          // No email (0.9.19): a demo account can't be signed in to; another account with none says when it was made
          const email = a.email ?? (a.demo ? t('No email · can’t be signed in to') : t('No email · made {{date}}', { date: shortDate(a.createdAt) }))
          const at = a.email ? email.lastIndexOf('@') : -1
          const owned = a.ownedServers ?? []
          // Centred between the two targets whatever their length: longer counts are set smaller, and what is still wider runs evenly under both
          const slotWords = t('{{used}} of {{slots}} used', { used: a.owns.length, slots: slotsFor })
          const rankOpen = menu?.kind === 'rank' && menu.id === a.id
          const ownsOpen = menu?.kind === 'owns' && menu.id === a.id
          const actionsOpen = menu?.kind === 'actions' && menu.id === a.id
          const badgesOpen = menu?.kind === 'badges' && menu.id === a.id
          // Their badges' coins, in the card's order; switched-off ones aren't in the row
          const coins = (a.badges ?? []).map((h) => ({ held: h, badge: badges.get(h.id) })).filter((c) => c.badge?.enabled)
          // A deactivated account is dimmed part by part, so its chip and a menu open on its row stay at full strength: its
          // avatar faded, its words in the muted ink (never faded: what's muted already would fall under 4.5 : 1)
          const dim = a.deactivatedAt ? 'opacity-60' : ''
          const fade = a.deactivatedAt ? 'text-muted' : ''
          return (
            <div role="row" key={a.id} className={`relative grid grid-cols-1 items-center gap-y-1 border-b border-line py-3 pr-12 lg:pr-0 ${COLUMNS}`}>
              <div role="cell" className="flex min-w-0 items-center gap-3">
                <span className={`flex shrink-0 ${dim}`}><Avatar id={a.id} name={a.name} image={a.image} size={40} /></span>
                <div className="min-w-0 flex-1">
                  <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[15px] font-semibold leading-[22px] ${fade}`}>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{a.name}</span>
                    {a.bot && <BotTag />}
                    {you && <span className="text-[13px] font-medium text-muted">{t('you', { context: 'tag' })}</span>}
                    {a.twoFactorEnabled && <span title={t('Two-factor authentication is on')} className="rounded-pill bg-accent-soft px-1.5 py-px text-[11px] font-bold leading-[15px] text-accent-ink">{t('2FA')}</span>}
                  </div>
                  {!a.emailHidden && <div className="text-[13px] leading-[19px] text-muted">
                    <span className="inline-block max-w-full align-top [overflow-wrap:anywhere]">{at > 0 ? email.slice(0, at) : email}</span>
                    <span className="inline-block max-w-full align-top [overflow-wrap:anywhere]">
                      {at > 0 && email.slice(at)}
                      {a.emailVerified && a.email && (
                        <svg role="img" aria-label={t('Email confirmed')} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="ml-[5px] inline align-[-2px] text-ok"><title>{t('Email confirmed')}</title><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                      )}
                    </span>
                  </div>}
                  {/* The front page they accepted (1.0.0): the version and when, or that they haven't accepted the current one */}
                  <AcceptanceLine accepted={a.accepted} bot={a.bot} demo={a.demo} createdAt={a.createdAt} />
                  {/* "Not confirmed" only while the instance sends email: without it nobody can confirm an address, and every account would wear it */}
                  {((instanceEmail && a.emailVerified === false) || a.deactivatedAt || a.flagged) && (
                    <div className="mt-[5px] flex flex-wrap items-center gap-x-[7px] gap-y-0.5">
                      {instanceEmail && a.emailVerified === false && <span title={t('Email not confirmed')} className={`${statusChip} border-warn/30 bg-warn/10 text-warn`}>{t('Not confirmed')}</span>}
                      {a.deactivatedAt && (
                        <>
                          <span className={`${statusChip} border-danger-line bg-danger-soft text-danger-ink`}>{t('Deactivated')}</span>
                          <span className="whitespace-nowrap text-xs leading-[22px] text-muted">{deactivatedWhen(a)}</span>
                        </>
                      )}
                      {/* On a device of an account deactivated for abuse (0.9.18, part four): Reports → Flagged says whose, and answers it */}
                      {a.flagged && <Link to="/admin/reports?tab=flagged" title={t('Signed in on a device of an account deactivated for abuse')} className={`${statusChip} border-warn/30 bg-warn/10 text-warn no-underline hover:bg-warn/15`}>{t('Flagged')}</Link>}
                    </div>
                  )}
                  {/* The instance's badges at 20 px (0.9.19, 19.43-1): where the chips row goes; one they keep off their card dimmed */}
                  {coins.length > 0 && (
                    <ul aria-label={t('{{name}}’s badges', { name: a.name })} className="mt-[5px] flex flex-wrap items-center gap-1">
                      {coins.map(({ held, badge }) => (
                        <li key={held.id} title={coinName(badge!.name, held, 'title')}>
                          <span role="img" aria-label={coinName(badge!.name, held, 'label')} className={`flex ${held.hidden ? 'opacity-40' : ''}`}>
                            <BadgeCoin badge={{ ...badge!, years: held.years }} size={20} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div role="cell" className="relative flex flex-wrap items-center justify-between gap-x-3 lg:block">
                <span className="text-sm text-muted lg:hidden">{t('Rank')}</span>
                {a.demo ? (
                  // A demo account holds no rank (0.9.19): turned back into an ordinary account first
                  <span className={`inline-flex min-h-9 items-center whitespace-nowrap text-[15px] leading-tight text-ink-soft ${fade}`}>{t('Demo account')}</span>
                ) : a.isCreator ? (
                  <span className={`inline-flex h-9 items-center gap-1.5 text-[15px] font-semibold ${fade}`}>
                    {t('Creator')}
                    <svg aria-label={t('Locked')} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                  </span>
                ) : canChange || (me?.isCreator && a.role?.id === topRole?.id && !you) ? (
                  <button aria-haspopup="menu" aria-expanded={rankOpen} aria-label={t('Rank of {{name}}: {{rank}}', { name: a.name, rank: a.role?.name ?? t('User') })}
                    onClick={() => setMenu(rankOpen ? null : { kind: 'rank', id: a.id })}
                    className={`inline-flex h-11 max-w-full items-center gap-1.5 rounded-pill border px-3 text-sm font-medium hover:bg-hover md:h-9 ${rankOpen ? 'border-faint bg-hover' : 'border-edge'} ${fade}`}>
                    <span className="truncate">{a.role?.name ?? t('User')}</span>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                ) : (
                  <span className={`inline-flex min-h-9 items-center text-[15px] leading-tight ${fade}`}>{a.role?.name ?? t('User')}</span>
                )}
                {/* How they became a Host and when, and the Hosts they made (0.9.20) */}
                {a.hosting && !a.demo && (role?.builtin === 'host' || (a.hosting.ended && role?.builtin === 'user')) && (
                  <HostLine account={a} open={menu?.kind === 'chain' && menu.id === a.id} onToggle={() => setMenu(menu?.kind === 'chain' && menu.id === a.id ? null : { kind: 'chain', id: a.id })}
                    onPick={(name) => { setMenu(null); setFilter('all'); setSearch(name) }} />
                )}
                {rankOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                    <ul ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(null))} role="menu" aria-label={t('Rank of {{name}}', { name: a.name })} className="absolute right-0 top-full z-40 mt-2 w-[240px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top lg:left-0 lg:right-auto">
                      {canChange && roles.map((r) => {
                        const allowed = !!me && canGrantRole(me, r.position) && r.id !== a.role?.id
                        // A role that gives them administrative power they do not hold says what it gives and asks; the rank stays as it is until then
                        const warning = roleWarning(r, role?.permissions ?? 0)
                        return (
                          <li key={r.id} role="none">
                            <button role="menuitemradio" aria-checked={r.id === a.role?.id} disabled={!allowed}
                              onClick={() => {
                                // Host taken away from someone whose invites made Hosts asks first whether they keep it (0.9.20)
                                const takes = role?.builtin === 'host' && (r.permissions & InstancePermissions.OWN_SERVERS) === 0 && (a.hosting?.made ?? 0) > 0
                                if (takes) { setMenu(null); setDialog({ kind: 'take', account: a, role: r }) }
                                else if (warning) { setMenu(null); setDialog({ kind: 'role', account: a, role: r }) } else void change(a, { roleId: r.id })
                              }}
                              className={`flex h-11 w-full items-center gap-2 rounded-10 px-2.5 text-left text-sm disabled:cursor-not-allowed md:h-10 ${r.id === a.role?.id ? 'bg-selected font-semibold' : allowed ? 'font-medium row-bar hover:bg-hover' : 'font-medium text-muted'}`}>
                              <span className="flex-1">{r.name}</span>
                              {r.id === a.role?.id && <span aria-hidden="true">✓</span>}
                            </button>
                          </li>
                        )
                      })}
                      {me?.isCreator && a.role?.id === topRole?.id && !you && (
                        <li role="none" className="mt-1 border-t border-line pt-1">
                          <button role="menuitem" onClick={() => { setMenu(null); setDialog({ kind: 'creator', account: a }) }}
                            className="flex h-11 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover md:h-10">{t('Make Creator…')}</button>
                        </li>
                      )}
                    </ul>
                  </>
                )}
              </div>

              <div role="cell" className="flex items-center justify-between gap-3 text-sm lg:block">
                <span className="text-muted lg:hidden">{t('Server slots')}</span>
                {unlimited ? <span className="text-muted">{t('No limit')}</span> : !hosts ? <span className="text-muted">—</span> : canChange ? (
                  // One pill with a 44 px target at each end, at every width (0.9.13)
                  <div className={`flex h-11 w-[170px] items-center rounded-pill border border-edge ${fade}`}>
                    <button aria-label={t('Fewer server slots for {{name}}', { name: a.name })} disabled={slotsFor <= 0} onClick={() => void change(a, { serverSlots: slotsFor - 1 })}
                      className="flex h-[42px] w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover disabled:opacity-40">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12" /></svg>
                    </button>
                    <span className={`pointer-events-none flex min-w-0 flex-1 justify-center whitespace-nowrap ${slotWords.length > 14 ? 'text-xs' : slotWords.length > 12 ? 'text-[13px]' : ''}`}>{slotWords}</span>
                    <button aria-label={t('More server slots for {{name}}', { name: a.name })} disabled={slotsFor >= 100} onClick={() => void change(a, { serverSlots: slotsFor + 1 })}
                      className="flex h-[42px] w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover disabled:opacity-40">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12M12 6v12" /></svg>
                    </button>
                  </div>
                ) : <span className={`whitespace-nowrap ${fade}`}>{slotWords}</span>}
              </div>

              {/* One or two servers are named; three or more are a count that opens the list of them (0.9.13) */}
              <div role="cell" className="relative flex min-w-0 items-center justify-between gap-3 text-sm lg:block">
                <span className="text-muted lg:hidden">{t('Owns')}</span>
                {owned.length === 0 ? <span className="text-muted">—</span> : owned.length < 3 ? (
                  <div className={`flex min-w-0 flex-wrap justify-end gap-[5px] lg:justify-start ${fade}`}>
                    {owned.map((s) => <span key={s.id} className="max-w-full rounded-13 border border-line bg-hover px-2.5 py-1 text-[13px] font-medium leading-[1.3] [overflow-wrap:anywhere]">{s.name}</span>)}
                  </div>
                ) : (
                  <button aria-haspopup="dialog" aria-expanded={ownsOpen} onClick={() => setMenu(ownsOpen ? null : { kind: 'owns', id: a.id })}
                    className={`inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-sm font-medium hover:bg-hover md:h-9 ${ownsOpen ? 'border-faint bg-hover' : 'border-edge'} ${fade}`}>
                    {t('{{count}} servers', { count: owned.length, defaultValue_one: '{{count}} server' })}
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                )}
                {ownsOpen && desktop && (
                  <>
                    <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                    <div ref={fitBelow} role="dialog" aria-label={t('{{name}} owns {{count}} servers', { name: a.name, count: owned.length })} className="absolute right-0 top-full z-40 mt-2 w-[352px] scroll-mb-4 rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top lg:-right-[52px] xl:-right-14">
                      <div className="px-2.5 pb-2 pt-1.5 text-[13px] font-semibold text-ink-soft">{t('{{name}} owns {{count}} servers', { name: a.name, count: owned.length })}</div>
                      {/* Many servers scroll inside the list: eight and a half rows show, so the cut says there are more */}
                      <div className="max-h-[min(442px,60vh)] overflow-y-auto"><OwnedList servers={owned} canOpen={can(InstancePermissions.VIEW_SERVERS)} /></div>
                    </div>
                  </>
                )}
              </div>

              <div role="cell" className="absolute -right-0.5 top-2.5 md:right-0 md:top-3 lg:relative lg:right-auto lg:top-auto">
                {you ? (
                  <Link to="/settings/security" aria-label={t('Change your password')} className="flex h-11 w-11 items-center justify-center rounded-pill text-muted hover:bg-hover md:h-10 md:w-10" title={t('Change your password')}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3" /></svg>
                  </Link>
                ) : actions.length > 0 && (
                  <>
                    <button aria-label={t('More actions for {{name}}', { name: a.name })} data-actions-for={a.id} aria-haspopup="menu" aria-expanded={actionsOpen}
                      onClick={() => desktop ? setMenu(actionsOpen ? null : { kind: 'actions', id: a.id }) : setSheet({ account: a, actions })}
                      className={`flex h-11 w-11 items-center justify-center rounded-pill hover:bg-hover hover:text-ink md:h-10 md:w-10 ${actionsOpen ? 'bg-hover text-ink' : 'text-muted'}`}>
                      <DotsIcon />
                    </button>
                    {badgesOpen && desktop && (
                      <GiveBadgeMenu serverId={null} place={instanceName} person={a} as="popover"
                        // The keyboard goes back to the row's ⋯ it came from
                        onClose={() => { setMenu(null); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-table="people"] button[data-actions-for="${CSS.escape(a.id)}"]`)?.focus()) }} />
                    )}
                    {actionsOpen && desktop && (
                      <>
                        <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                        <ul ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(null))} role="menu" aria-label={t('Actions for {{name}}', { name: a.name })} className="absolute right-0 top-11 z-40 w-max min-w-[220px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
                          {actions.map((x) => (
                            <li key={x.id} role="none">
                              <button role="menuitem" onClick={() => { setMenu(null); x.open() }} className="flex h-10 w-full items-center whitespace-nowrap rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{x.label}</button>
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
        {accounts && shown.length === 0 && <p role="status" className="py-6 text-sm text-muted">{t('Nobody matches.')}</p>}
      </div>

      {badgesFor && <GiveBadgeMenu serverId={null} place={instanceName} person={badgesFor} as="sheet" onClose={() => setBadgesFor(null)} />}
      {sheet && (
        <Sheet label={t('Actions for {{name}}', { name: sheet.account.name })} onClose={() => setSheet(null)}>
          {/* Its email, its rank and 2FA, each said whole and set apart with a dot as the rows do */}
          <SheetTitle title={sheet.account.name} sub={[sheet.account.emailHidden ? null : sheet.account.email ?? t('No email'), sheet.account.demo ? t('Demo account') : sheet.account.isCreator ? t('Creator') : sheet.account.role?.name ?? t('User'), sheet.account.twoFactorEnabled && t('2FA on')].filter(Boolean).join(' · ')} />
          {sheet.actions.map((x) => (
            <SheetAction key={x.id} icon={ACTION_ICONS[x.id] ?? null} label={x.label} danger={x.id === 'deactivate'} onClick={() => { setSheet(null); x.open() }} />
          ))}
        </Sheet>
      )}
      {owner && (
        <Sheet label={t('{{name}} owns {{count}} servers', { name: owner.name, count: owner.ownedServers?.length ?? 0 })} onClose={() => setMenu(null)}>
          <SheetTitle title={owner.name} sub={t('Owns {{count}} servers', { count: owner.ownedServers?.length ?? 0 })} />
          <OwnedList servers={owner.ownedServers ?? []} canOpen={can(InstancePermissions.VIEW_SERVERS)} phone />
        </Sheet>
      )}
      {dialog?.kind === 'reset' && <ResetDialog account={dialog.account} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'demo' && <MakeDemoDialog account={dialog.account} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'undemo' && (
        <ConfirmDialog title={t('Turn {{name}} back into an ordinary account?', { name: dialog.account.name })} action={t('Turn back')}
          body={t('Its tokens stop working at once, so nothing posts as {{name}} any more. It wears its own picture again, counts as a member, holds the User rank and can be sent messages and friend requests. It still has no email and no password: to sign in to it, someone who may reset passwords makes it a reset link. This is recorded in the Audit log.', { name: dialog.account.name })}
          run={() => api.delete(`/api/instance/users/${dialog.account.id}/demo`)} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'avatar' && (
        <ConfirmDialog title={t("Remove {{name}}'s avatar?", { name: dialog.account.name })} action={t('Remove')}
          body={t("They'll show their initial until they upload a new one. This is recorded in the Audit log.")}
          run={() => api.delete(`/api/instance/users/${dialog.account.id}/avatar`)} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'restore' && (
        <ConfirmDialog title={t("Restore {{name}}'s account?", { name: dialog.account.name })} action={t('Restore')}
          body={dialog.account.forAbuse
            ? t("They deactivated {{when}}. They'll be able to sign in again, and they're back in their servers with the same roles. It was deactivated for abuse: what that kept to stop them signing up again goes too.", { when: timeAgo(dialog.account.deactivatedAt!) })
            : t("They deactivated {{when}}. They'll be able to sign in again, and they're back in their servers with the same roles.", { when: timeAgo(dialog.account.deactivatedAt!) })}
          run={() => api.post(`/api/instance/users/${dialog.account.id}/restore`)} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'deactivate' && <DeactivateDialog account={dialog.account} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'adult' && (
        <ConfirmDialog title={t("Clear {{name}}'s answer?", { name: dialog.account.name })} action={t('Clear the answer')}
          body={dialog.account.adult
            ? t("{{name}} told this instance they are 18 or older. Cleared, they're asked again the next time they open an age-restricted channel. This is recorded in the Audit log.", { name: dialog.account.name })
            : t("{{name}} told this instance they are under 18. Cleared, they're asked again the next time they open an age-restricted channel. This is recorded in the Audit log.", { name: dialog.account.name })}
          run={() => api.delete(`/api/instance/safety/adult/${dialog.account.id}`)} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'twoFactor' && (
        <ConfirmDialog title={t("Turn off {{name}}'s 2FA?", { name: dialog.account.name })} action={t('Turn off 2FA')} danger
          body={instanceEmail
            ? t("For when they've lost their phone and their backup codes. They'll sign in with just their password, and can turn 2FA on again from Security. Be sure it's really {{name}} asking, in person or somewhere you trust: someone who has their password could ask too. They get an email about it, and it's recorded in the Audit log.", { name: dialog.account.name })
            : t("For when they've lost their phone and their backup codes. They'll sign in with just their password, and can turn 2FA on again from Security. Be sure it's really {{name}} asking, in person or somewhere you trust: someone who has their password could ask too. It's recorded in the Audit log.", { name: dialog.account.name })}
          run={() => withConfirm(CONFIRM_WHY.twoFactorOff, () => api.post(`/api/instance/users/${dialog.account.id}/two-factor/disable`))} onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'take' && (
        <TakeHostDialog account={dialog.account} role={dialog.role} onClose={() => setDialog(null)}
          onConfirm={(madeHosts) => { const d = dialog; setDialog(null); void change(d.account, { roleId: d.role.id, madeHosts }) }} />
      )}
      {dialog?.kind === 'role' && (
        <GiveRoleDialog name={dialog.account.name} role={dialog.role} lasting={!canTakeBack(me, dialog.role)} noPassword={dialog.account.hasPassword === false}
          run={() => withConfirm(CONFIRM_WHY.giveAdminRole, () => api.patch(`/api/instance/users/${dialog.account.id}`, { roleId: dialog.role.id }))}
          onDone={() => { setDialog(null); load() }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'creator' && (
        <ConfirmDialog title={t('Make {{name}} the Creator?', { name: dialog.account.name })} action={t('Make Creator')}
          body={topRole
            ? t('The Creator holds every instance permission on {{instance}}, over every server and every account. No role limits them, and nobody can change their rank or deactivate their account from the Control panel. Only the Creator can hand it on, so after this only {{name}} can. You will get the {{role}} role. This is recorded in the Audit log.', { instance: instanceName, name: dialog.account.name, role: topRole.name })
            : t('The Creator holds every instance permission on {{instance}}, over every server and every account. No role limits them, and nobody can change their rank or deactivate their account from the Control panel. Only the Creator can hand it on, so after this only {{name}} can. You will get the top role. This is recorded in the Audit log.', { instance: instanceName, name: dialog.account.name })}
          run={() => withConfirm(CONFIRM_WHY.creator, () => api.post(`/api/instance/users/${dialog.account.id}/make-creator`))}
          onDone={() => { setDialog(null); void useAuthStore.getState().loadInstanceAccess(); load() }} onClose={() => setDialog(null)} />
      )}
    </AdminLayout>
  )
}

function ConfirmDialog({ title, body, action, run, onDone, onClose, danger }: { title: string; body: string; action: string; run: () => Promise<unknown>; onDone: () => void; onClose: () => void; danger?: boolean }) {
  const { t } = useTranslation('admin')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await run()
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  // Once the request is on its way the question stays until it is answered (0.9.18, 5d), as the role warning does:
  // closed meanwhile with Escape or Cancel, the change still happened, and a failure was silent. With no answer after
  // 30 seconds it can be closed again, saying the change may still be made.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) { setSlow(false); return }
    const timer = setTimeout(() => setSlow(true), 30_000)
    return () => clearTimeout(timer)
  }, [busy])
  const close = () => { if (!busy || slow) onClose() }
  return (
    <Modal title={title} onClose={close}>
      <p className="text-[15px] text-muted">{body}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {busy && slow && <p role="status" className="mt-3 text-sm text-muted">{t('No answer yet. You can close this, but the change may still be made: the list shows it once it is.')}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} disabled={busy && !slow} onClick={close}>{busy && slow ? t('Close') : t('Cancel')}</button>
        <button className={danger ? dangerButton : primaryButton} disabled={busy} onClick={() => void go()}>{action}</button>
      </div>
    </Modal>
  )
}

/** The servers someone owns (0.9.13): each with its members and, for those who may open Servers, the way to it there. */
function OwnedList({ servers, canOpen, phone }: { servers: OwnedServer[]; canOpen: boolean; phone?: boolean }) {
  const { t } = useTranslation('admin')
  const row = `flex items-center gap-3 rounded-10 px-2.5 py-1.5 text-ink no-underline ${phone ? 'min-h-14' : 'min-h-[52px]'}`
  return (
    <ul>
      {servers.map((s) => {
        const what = (
          <>
            <ServerTile server={s} current={false} size={32} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{s.name}</span>
              <span className="block text-[13px] text-muted">{t('{{count}} members', { count: s.memberCount, defaultValue_one: '{{count}} member' })}</span>
            </span>
          </>
        )
        return (
          <li key={s.id}>
            {canOpen ? (
              <Link to={`/admin/servers?q=${encodeURIComponent(s.name)}`} className={`${row} hover:bg-hover`}>
                {what}
                <span className="flex shrink-0 items-center gap-[5px] whitespace-nowrap text-[13px] font-semibold text-accent-ink">
                  {t('Open in Servers')}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </span>
              </Link>
            ) : <div className={row}>{what}</div>}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Make an account with no email a demo account (0.9.19): what that changes, then the change. Turned back from the
 * row's menu the same way.
 */
function MakeDemoDialog({ account, onDone, onClose }: { account: Account; onDone: () => void; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/instance/users/${account.id}/demo`)
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  const tick = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-[3px] shrink-0 text-accent-ink"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  const points = [
    <Trans t={t}>Its picture becomes the demo <span className="whitespace-nowrap">picture <span className="inline-flex align-[-4px]"><Avatar id={account.id} name={account.name} image={DEMO_AVATAR} size={18} /></span>,</span> the same for every demo account, and it can’t set its own. Its card says it’s a demo account.</Trans>,
    t('Nobody signs in to it: it has no email and no password; the seed tool posts with a token you can cut off here. Reset password isn’t offered.'),
    t('It sends and takes no direct messages or friend requests.'),
    t('In every members list it’s in the Demo accounts group, at the top. It holds no rank, and it’s left out of every count: the people on Users, member counts on servers’ cards, Find a server and the front page.'),
    t('Written in the audit log. You can turn it back into an ordinary account.'),
  ]
  const lost = t('It’s signed out everywhere and loses its password, sign-in connections and passkeys, its friends and friend requests, its group conversations and its own pictures. Turning it back gives none of them back.')
  return (
    <Modal title={t('Make {{name}} a demo account?', { name: account.name })} onClose={() => { if (!busy) onClose() }}>
      <p className="text-[15px] text-muted">{t('For a showcase server: an account whose posts are written to show what Slandr does.')}</p>
      <ul className="mt-3 border-t border-line">
        {points.map((p, i) => <li key={i} className="flex gap-2.5 border-b border-line py-2.5 text-sm leading-normal text-ink-soft">{tick}<span>{p}</span></li>)}
      </ul>
      <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2.5 text-sm leading-normal text-danger-ink">{lost}</p>
      <p className="mt-3 text-[13px] text-muted">{t('Only an account with no email can be one. {{name}} was made on {{date}}.', { name: account.name, date: shortDate(account.createdAt) })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} disabled={busy} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={busy} onClick={() => void go()}>{t('Make a demo account')}</button>
      </div>
    </Modal>
  )
}

/** Reset someone's password: an emailed link, or a one-time link to hand over (6.1). */
function ResetDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const emailOn = useInstanceStore((s) => !!s.info?.emailEnabled)
  const [sentTo, setSentTo] = useState('')
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const make = useCallback(async (method: 'email' | 'link') => {
    setBusy(true)
    setError('')
    try {
      const res = await withConfirm(CONFIRM_WHY.resetLink, () => api.post<{ url?: string; sentTo?: string }>(`/api/instance/users/${account.id}/reset-password`, { method }))
      if (res.url) setLink(res.url)
      if (res.sentTo) setSentTo(res.sentTo)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not make a link.'))
    } finally {
      setBusy(false)
    }
  }, [account.id, t])
  // Without email (or an address to send to), the link is the only way: make it straight away.
  const noEmail = !account.email
  useEffect(() => { if (!emailOn || noEmail) void make('link') }, [emailOn, noEmail, make])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError(t('Copy failed. Select the link and copy it yourself.'))
    }
  }

  return (
    <Modal title={t("Reset {{name}}'s password", { name: account.name })} onClose={onClose}>
      {emailOn && account.email && !link && (
        <>
          <p className="text-[15px] text-muted">{t('Emails a one-time link to {{email}}. It works for 1 hour.', { email: account.email })}</p>
          {sentTo ? <p role="status" className="mt-3 text-sm text-accent-ink">{t('Sent to {{email}}.', { email: sentTo })}</p> : (
            <button className={`${primaryButton} mt-4`} disabled={busy} onClick={() => void make('email')}>{busy ? t('Sending…') : t('Email reset link')}</button>
          )}
          <button className="mt-3 block text-sm font-semibold text-accent" disabled={busy} onClick={() => void make('link')}>{t('Copy a link instead')}</button>
        </>
      )}
      {link && (
        <>
          <p className="text-[15px] text-muted">
            {emailOn && account.email ? t('Give {{name}} this link yourself. It works once, for 1 hour.', { name: account.name })
              : !account.email ? t('{{name}} has no email, so give them this link yourself, in person or somewhere only they read. It works once, for 1 hour.', { name: account.name })
              : t("Email isn't set up, so give {{name}} this link yourself, in person or somewhere only they read. It works once, for 1 hour.", { name: account.name })}
          </p>
          <div className="mt-3 flex gap-2">
            <input readOnly value={link} aria-label={t('Reset link for {{name}}', { name: account.name })} onFocus={(e) => e.target.select()}
              className="h-11 min-w-0 flex-1 rounded-10 border border-edge bg-surface px-3 text-sm" />
            <button className={primaryButton} onClick={() => void copy()}>{copied ? t('Copied') : t('Copy')}</button>
          </div>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <p className="mt-4 text-[13px] text-muted">
        {t('Using the link signs {{name}} out everywhere else. You never see their new password, and the reset is recorded in the Audit log.', { name: account.name })}
      </p>
      <div className="mt-6 flex justify-end">
        <button className={secondaryButton} onClick={onClose}>{t('Done')}</button>
      </div>
    </Modal>
  )
}
