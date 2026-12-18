import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CALL_LIMIT_MAX, CAMERA_STEPS, InstancePermissions, LOCK_INFO, ONE_SERVER_LOCKS, SCREEN_STEPS, SLOW_MODE_SECONDS, VOICE_STEPS, type InstanceInfo, type LockContext, type LockKey, type LockValues, type ServerCallLimits, type ServerLocks, type SettingLock } from '@slandr/shared'
import { LockIcon } from '../../components/ui/LockedNote'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../../components/ui/Choice'
import { minutesWords, waitWords } from '../../lib/locks'
import { Switch } from '../../components/ui/Switch'
import { EmptyState } from '../../components/ui/EmptyState'
import { BoneLines, BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { api, ApiError } from '../../lib/api'
import { useInstancePermission } from '../../lib/instanceAccess'
import type { ServerSummary } from '../../lib/types'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { timeAgo, useMinute } from '../../lib/time'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { Avatar } from '../../components/ui/Avatar'
import { menuKeys, takeMenu } from '../../components/layout/useMenu'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, reachPill, reachPillEdged, secondaryButton } from '../../components/ui/Modal'
import { Select } from '../../components/ui/Select'
import { dateMedium, labelList, monthYear, unitWords } from '../../lib/clock'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { DemoTag } from '../../components/ui/DemoTag'

interface AdminServer {
  id: string
  name: string
  iconUrl: string | null
  iconColor?: string | null
  iconLabel?: string | null
  iconStyle?: 'made' | 'upload' | null
  createdAt: string
  owner: { id: string; name: string; image: string | null }
  memberCount: number
  member: boolean
  viewing: 'view' | 'moderate' | null
  // Call capacity (0.9.0): its own limits (null: the instance's default)
  callLimits: ServerCallLimits
  // Listed on Find a server (0.9.10)
  public: boolean
  // A demo server (0.9.19): when it was marked, its help channel, and how many demo accounts it holds
  demoAt: string | null
  demoHelpChannelId: string | null
  demoAccounts: number
  // Posting paused by an instance Admin (0.9.21): tagged in the list, so a pause meant to end isn't forgotten
  postingPaused?: boolean
}
/** A server asking to be public, or listed (0.9.10). */
interface PublicRow { id: string; name: string; description: string | null; iconUrl: string | null; iconColor?: string | null; iconLabel?: string | null; iconStyle?: 'made' | 'upload' | null; owner: { id: string; name: string }; askedAt: string | null; publicSince: string | null; ageRestricted: boolean; memberCount: number }

/**
 * The Public servers card's two lists arrive after the page is drawn, and used to push the search and the table
 * down as they did (131 px with both lists empty). While they load, the card draws their shape (0.9.13): its two
 * headings, and under each the rows this browser last saw there (a row's buttons go under its words on a phone, so
 * a bone is twice as tall there), or the one line an empty list says. How many
 * rows each list had is kept in this browser for that (two numbers, nothing else); one that has never seen the
 * card draws both lists empty, as an instance starts.
 */
const KEPT_PUBLIC = 'slandr.adminPublicServers'
function keptPublic(): { asking: number; listed: number } {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT_PUBLIC) ?? 'null') as { asking?: unknown; listed?: unknown } | null
    const rows = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 ? Math.min(n, 12) : 0)
    return { asking: rows(kept?.asking), listed: rows(kept?.listed) }
  } catch { return { asking: 0, listed: 0 } }
}
/** One of the card's lists on its way: its rows, or the line an empty one says. */
function PublicBones({ label, rows }: { label: string; rows: number }) {
  return (
    <Bones label={label}>
      {rows > 0
        ? <BoneRows rows={rows} picture={40} tile row="min-h-[67px] items-center gap-3 border-t border-edge py-3 first:min-h-[66px] first:border-t-0 max-md:min-h-[135px] max-md:items-start max-md:first:min-h-[134px]" />
        : <BoneLines lines={1} className="mt-2 flex h-5 items-center [&>*]:flex-none" />}
    </Bones>
  )
}

/**
 * /admin/servers (6.2): every server on the instance. More actions: look
 * in read-only (6.3), look in as a moderator (what you post shows in red),
 * or delete it. All of it is audited.
 */
export default function AdminServers() {
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const { t } = useTranslation('admin')
  const navigate = useNavigate()
  // The instance's name, or a stand-in while it isn't known: a whole sentence of its own where the name starts one
  const knownName = useInstanceStore((s) => s.info?.name)
  const instanceName = knownName ?? t('this instance')
  const canModerate = useInstancePermission(InstancePermissions.MODERATE_SERVERS)
  const canDelete = useInstancePermission(InstancePermissions.DELETE_SERVERS)
  const canLimit = useInstancePermission(InstancePermissions.MANAGE_ACCESS)
  const [limiting, setLimiting] = useState<AdminServer | null>(null)
  // Settings locked by an instance Admin (0.9.0): for one server, or every server
  const canLock = useInstancePermission(InstancePermissions.LOCK_SETTINGS)
  const [locking, setLocking] = useState<AdminServer | 'all' | null>(null)
  const [servers, setServers] = useState<AdminServer[] | null>(null)
  const settling = useSettle(!!servers)
  // ?q= from the Users page's list of the servers someone owns (0.9.13)
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  const [menu, setMenu] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<AdminServer | null>(null)
  const [error, setError] = useState('')
  // Public servers (0.9.10): the requests and the list, for those who decide
  const canPublic = useInstancePermission(InstancePermissions.PUBLIC_SERVERS)
  const findable = useInstanceStore((s) => s.info?.publicServers !== false)
  const openRegistration = useInstanceStore((s) => !!s.info?.openRegistration)
  const setInstance = useInstanceStore((s) => s.set)
  const [pub, setPub] = useState<{ asking: PublicRow[]; listed: PublicRow[] } | null>(null)
  const [pubFailed, setPubFailed] = useState(false)
  const [kept] = useState(keptPublic)
  useEffect(() => {
    if (!pub) return
    try { localStorage.setItem(KEPT_PUBLIC, JSON.stringify({ asking: pub.asking.length, listed: pub.listed.length })) } catch { /* a browser that keeps nothing draws both lists empty next time */ }
  }, [pub])
  const [deciding, setDeciding] = useState<{ server: PublicRow; kind: 'approve' | 'decline' | 'remove' } | null>(null)
  // Demo servers (0.9.19): marked and turned off here, by those who hold Public servers
  const [demoing, setDemoing] = useState<{ server: AdminServer; kind: 'mark' | 'off' } | null>(null)
  const [switching, setSwitching] = useState(false)
  const loadPublic = useCallback(() => {
    if (!canPublic) return
    api.get<{ asking: PublicRow[]; listed: PublicRow[] }>('/api/instance/public-servers').then(setPub).catch(() => { setPubFailed(true); setError(t('Could not load the public servers.')) })
  }, [canPublic, t])
  useEffect(loadPublic, [loadPublic])
  const setFindable = async (on: boolean) => {
    setSwitching(true)
    try {
      const { instance } = await api.patch<{ instance: InstanceInfo }>('/api/instance', { publicServers: on })
      setInstance(instance)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not change that.'))
    } finally {
      setSwitching(false)
    }
  }
  const mark = async (s: PublicRow, ageRestricted: boolean) => {
    try { setPub(await api.put<{ asking: PublicRow[]; listed: PublicRow[] }>(`/api/instance/public-servers/${s.id}`, { ageRestricted })) } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not change that.')) }
  }

  const load = useCallback(() => {
    api.get<{ servers: AdminServer[] }>('/api/instance/servers')
      .then(({ servers }) => setServers(servers))
      .catch(() => setError(t('Could not load servers.')))
  }, [t])
  useEffect(load, [load])

  const look = async (s: { id: string; name: string }, mode: 'view' | 'moderate') => {
    setMenu(null)
    setError('')
    try {
      const { server } = await api.post<{ server: ServerSummary }>(`/api/instance/servers/${s.id}/view`, { mode })
      // Among your servers while you look, marked.
      const store = useServerStore.getState()
      if (store.servers.some((x) => x.id === s.id)) store.updateServer(server)
      else store.addServer(server)
      navigate(`/channels/${s.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not open it.'))
    }
  }

  const q = search.trim().toLowerCase()
  const shown = (servers ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.owner.name.toLowerCase().includes(q))

  return (
    <AdminLayout title={t('Servers')} count={servers ? servers.length : error ? null : undefined} wide
      noun={(count) => t('{{count, number}} servers', { count, defaultValue_one: '{{count, number}} server' })}
      subCounted={t('Every server on {{instance}}.', { instance: instanceName })}
      subtitle={servers ? t('{{count}} servers on {{instance}}', { count: servers.length, instance: instanceName, defaultValue_one: '{{count}} server on {{instance}}' }) : t('… servers on {{instance}}', { instance: instanceName })}>
      {canPublic && (
        <section aria-labelledby="public-servers" className="mb-6 rounded-14 border border-line bg-surface px-5 pb-[18px] pt-5">
          <h2 id="public-servers" className="mb-3.5 text-[17px] font-semibold">{t('Public servers')}</h2>
          {/* A row for each switch, with its own name and what it does, the same at every width (0.9.13).
              Lines inside a card are the edge colour: in Dark the line colour is the card's own. */}
          <div className="flex items-start gap-6 border-t border-edge py-4">
            <div className="min-w-0 flex-1">
              <div id="public-find" className="text-[15px] font-semibold">{t('People can find public servers')}</div>
              <p className="mt-[3px] max-w-[640px] text-[13px] leading-normal text-muted">{openRegistration ? t('Listed on Find a server.')
                : knownName ? t('Listed on Find a server. {{instance}} is invite-only: Join on a public server lets a stranger create an account and land there, so approving one opens that door.', { instance: knownName })
                : t('Listed on Find a server. This instance is invite-only: Join on a public server lets a stranger create an account and land there, so approving one opens that door.')}</p>
            </div>
            <Switch labelledBy="public-find" on={findable} disabled={switching || !canLimit} onChange={(on) => void setFindable(on)} />
          </div>
          {/* The front page's switch moved to Instance admin → Front page (0.9.18), so the name means one thing */}
          {findable && (
            <p className="mb-1 flex items-start gap-2.5 rounded-12 border border-line px-3.5 py-2.5 text-[13px] leading-normal text-ink-soft">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-muted" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 13h6M7 16.5h10" /></svg>
              <span><Trans t={t}>Whether visitors see them on the front page, and how it shows in search, are in <Link to="/admin/about" className="font-semibold text-accent-ink underline">Front page</Link>.</Trans></span>
            </p>
          )}
          {/* While the lists load, their shape (the headings are known; the rows are bones), so nothing under the card moves when they land */}
          {!pub && !pubFailed && (
            <>
              <h3 className="mt-2.5 border-t border-edge pt-[18px] text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Asking to go public')}</h3>
              <PublicBones label={t('Loading who is asking')} rows={kept.asking} />
              <h3 className="mt-3.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Listed')}</h3>
              <PublicBones label={t('Loading the public servers')} rows={kept.listed} />
            </>
          )}
          {pub && (
            <>
              <h3 className="mt-2.5 border-t border-edge pt-[18px] text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Asking to go public')}</h3>
              {pub.asking.length === 0 && <p className="mt-2 text-sm text-muted">{t('Nobody is asking.')}</p>}
              <ul className="divide-y divide-edge">
                {pub.asking.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
                    <ServerTile server={s} current={false} />
                    {/* The words keep 200 px: on a phone the buttons go under them instead of squeezing them */}
                    <div className="min-w-0 flex-1 basis-[200px]">
                      <div className="text-[15px] font-semibold [overflow-wrap:anywhere]">{s.name}</div>
                      <div className="text-[13px] text-muted">{`${askingLine(t, s)} · `}<button type="button" onClick={() => void look(s, 'view')} className="font-semibold text-accent underline">{t('Look at it')}</button></div>
                    </div>
                    <button type="button" onClick={() => setDeciding({ server: s, kind: 'decline' })} className={`${secondaryButton} h-9 text-sm`}>{t('Decline…')}</button>
                    <button type="button" onClick={() => setDeciding({ server: s, kind: 'approve' })} className={`${primaryButton} h-9 text-sm`}>{openRegistration ? t('Approve') : t('Approve…')}</button>
                  </li>
                ))}
              </ul>
              <h3 className="mt-3.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Listed')}</h3>
              {pub.listed.length === 0 && <p className="mt-2 text-sm text-muted">{t('No public servers yet.')}</p>}
              <ul className="divide-y divide-edge">
                {pub.listed.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
                    <ServerTile server={s} current={false} />
                    <div className="min-w-0 flex-1 basis-[200px]">
                      <div className="text-[15px] font-semibold [overflow-wrap:anywhere]">{s.name}</div>
                      <div className="text-[13px] text-muted">{listedLine(t, s)}</div>
                    </div>
                    <label className="flex items-center gap-2 text-[13px] text-muted"><Switch label={t('{{server}} is age-restricted', { server: s.name })} small on={s.ageRestricted} onChange={(on) => void mark(s, on)} />{t('Age-restricted')}</label>
                    <button type="button" onClick={() => setDeciding({ server: s, kind: 'remove' })} className={`${secondaryButton} h-9 text-sm`}>{t('Take off the list…')}</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="mt-2.5 text-[13px] text-muted">{t('Every change here is in the audit log.')}</p>
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {canLock && (
          <button onClick={() => setLocking('all')} className="flex h-11 items-center gap-2 rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover md:h-10">
            <LockIcon size={15} />{t('Locks for every server')}
          </button>
        )}
        <label className="ml-auto flex h-11 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 md:w-[280px]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input aria-label={t('Search servers')} placeholder={t('Search servers')} value={search} onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
        </label>
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      {/* A search that matches nobody leaves no rows: then it's no table at all (0.9.18, 5d), not an empty one, which a screen reader announces as a table with nothing in it */}
      <div role={servers && shown.length === 0 ? undefined : 'table'} aria-label={servers && shown.length === 0 ? undefined : t('Servers')}>
        {/* No headings over an empty list. From 1024 px the name gets the room; from 1280 the other columns have theirs back (0.9.13). */}
        {(!servers || shown.length > 0) && (
          <div role="row" className="hidden h-11 items-center gap-4 border-b border-line text-xs font-semibold uppercase tracking-[.08em] text-muted lg:grid lg:grid-cols-[minmax(0,1fr)_150px_84px_92px_40px] xl:grid-cols-[minmax(0,1fr)_200px_110px_140px_48px]">
            <div role="columnheader">{t('Server')}</div><div role="columnheader">{t('Owner')}</div><div role="columnheader">{t('Members')}</div><div role="columnheader">{t('Created')}</div><div />
          </div>
        )}
        {!servers && !error && <Bones label={t('Loading servers')}><BoneRows rows={6} picture={40} lines={1} tile row="items-center gap-3.5 border-b border-line py-3 max-lg:min-h-[149px] max-lg:items-start" /></Bones>}
        {/* The rows are a group, so they settle one after another and the column heads above them hold still (as Server settings → Members') */}
        <div role="rowgroup" className={settling ? 'settle-rows' : undefined}>
        {shown.map((s) => (
          <div role="row" key={s.id} className={`relative grid grid-cols-1 items-center gap-x-4 gap-y-1 border-b border-line py-3 pr-12 lg:grid-cols-[minmax(0,1fr)_150px_84px_92px_40px] lg:pr-0 xl:grid-cols-[minmax(0,1fr)_200px_110px_140px_48px]`}>
            <div role="cell" className="flex min-w-0 items-center gap-3.5">
              <ServerTile server={s} current={false} />
              {/* The name is never cut: its marks go under it when they don't fit beside it */}
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 text-[15px] font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                {s.member && <span className="shrink-0 whitespace-nowrap rounded-pill bg-sidebar px-2 text-[12px] text-muted">{t("You're in it")}</span>}
                {s.public && <span className="shrink-0 whitespace-nowrap rounded-pill bg-accent-soft px-2 text-[12px] text-accent-ink">{t('Public')}</span>}
                {s.demoAt && <DemoTag />}
                {s.postingPaused && <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-pill bg-danger-soft px-2 text-[12px] text-danger-ink"><LockIcon size={11} />{t('Posting paused')}</span>}
                {s.viewing && <span className="shrink-0 whitespace-nowrap rounded-pill bg-danger-soft px-2 text-[12px] text-danger-ink">{s.viewing === 'moderate' ? t('Moderating') : t('Viewing')}</span>}
              </div>
            </div>
            <div role="cell" className="mt-1 flex min-w-0 items-center gap-2.5 lg:mt-0">
              <span className="flex-1 text-sm text-muted lg:hidden">{t('Owner')}</span>
              <Avatar id={s.owner.id} name={s.owner.name} image={s.owner.image} size={28} />
              <span className="min-w-0 text-sm leading-snug [overflow-wrap:anywhere]">{s.owner.name}</span>
            </div>
            <div role="cell" className="flex justify-between text-sm lg:block"><span className="text-muted lg:hidden">{t('Members')}</span>{s.memberCount}</div>
            <div role="cell" className="flex justify-between text-sm lg:block lg:text-muted"><span className="text-muted lg:hidden">{t('Created')}</span>{monthYear(s.createdAt)}</div>
            <div role="cell" className="absolute -right-0.5 top-2.5 md:right-0 md:top-3 lg:relative lg:right-auto lg:top-auto">
              <button aria-label={t('More actions for {{server}}', { server: s.name })} aria-haspopup="menu" aria-expanded={menu === s.id} onClick={() => setMenu(menu === s.id ? null : s.id)}
                className="flex h-11 w-11 items-center justify-center rounded-pill text-muted hover:bg-hover md:h-10 md:w-10">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
              </button>
              {menu === s.id && (
                <>
                  <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} aria-hidden="true" />
                  <ul ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(null))} role="menu" aria-label={t('Actions for {{server}}', { server: s.name })} className="absolute right-0 top-11 z-40 w-[240px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
                    {s.member ? (
                      <li role="none"><button role="menuitem" onClick={() => navigate(`/channels/${s.id}`)} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Open')}</button></li>
                    ) : (
                      <>
                        <li role="none"><button role="menuitem" onClick={() => void look(s, 'view')} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('View as Admin')}</button></li>
                        {canModerate && (
                          <li role="none"><button role="menuitem" onClick={() => void look(s, 'moderate')} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('View as Moderator')}</button></li>
                        )}
                      </>
                    )}
                    {canLimit && (
                      <li role="none"><button role="menuitem" onClick={() => { setMenu(null); setLimiting(s) }} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Call limits…')}</button></li>
                    )}
                    {canLock && (
                      <li role="none"><button role="menuitem" onClick={() => { setMenu(null); setLocking(s) }} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Lock settings…')}</button></li>
                    )}
                    {/* A demo server (0.9.19): marked, its help channel changed, or turned off, by those who hold Public servers */}
                    {canPublic && s.demoAt && (
                      <li role="none"><button role="menuitem" onClick={() => { setMenu(null); setDemoing({ server: s, kind: 'mark' }) }} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Help channel…')}</button></li>
                    )}
                    {canPublic && (
                      <li role="none"><button role="menuitem" onClick={() => { setMenu(null); setDemoing({ server: s, kind: s.demoAt ? 'off' : 'mark' }) }} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{s.demoAt ? t('Turn off demo…') : t('Mark as a demo server…')}</button></li>
                    )}
                    {canDelete && (
                      <li role="none" className="mt-1 border-t border-line pt-1">
                        <button role="menuitem" onClick={() => { setMenu(null); setDeleting(s) }} className="flex h-10 w-full items-center rounded-10 px-2.5 text-left text-sm font-medium text-danger hover:bg-danger-soft">{t('Delete server…')}</button>
                      </li>
                    )}
                  </ul>
                </>
              )}
            </div>
          </div>
        ))}
        </div>
        {servers && shown.length === 0 && (servers.length
          ? <p role="status" className="py-6 text-sm text-muted">{t('No servers match.')}</p>
          : <EmptyState className="mt-4" title={t('No servers yet')}>{t('The first one someone makes shows up here.')}</EmptyState>)}
      </div>

      {deleting && <DeleteServerDialog server={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); useServerStore.getState().removeServer(deleting.id); load() }} />}
      {limiting && <CallLimitsDialog server={limiting} onClose={() => setLimiting(null)} onSaved={() => { setLimiting(null); load() }} />}
      {locking && <LocksDialog server={locking === 'all' ? null : locking} onClose={() => { setLocking(null); load() }} />}
      {demoing?.kind === 'mark' && <MarkDemoDialog server={demoing.server} onClose={() => setDemoing(null)} onDone={() => { setDemoing(null); load() }} />}
      {demoing?.kind === 'off' && (
        <ConfirmDialog title={t('Turn off demo for {{server}}?', { server: demoing.server.name })} action={t('Turn off demo')} onClose={() => setDemoing(null)}
          body={demoing.server.demoAccounts
            ? t('The Demo tag goes from its name, its page and its cards, and its help channel is forgotten. Its {{count}} demo accounts stay demo accounts. Written in the audit log.', { count: demoing.server.demoAccounts, defaultValue_one: 'The Demo tag goes from its name, its page and its cards, and its help channel is forgotten. Its demo account stays one. Written in the audit log.' })
            : t('The Demo tag goes from its name, its page and its cards, and its help channel is forgotten. Written in the audit log.')}
          run={async () => { await api.delete(`/api/instance/servers/${demoing.server.id}/demo`); load() }} />
      )}
      {deciding && <PublicDecisionDialog server={deciding.server} kind={deciding.kind} inviteOnly={!openRegistration} onClose={() => setDeciding(null)} onDone={(list) => { setDeciding(null); setPub(list); load() }} />}
    </AdminLayout>
  )
}

/** A request's line: who asked and when, its members, its description; each a phrase, listed as Health's lines are */
function askingLine(t: TFunction, s: PublicRow) {
  return [
    t('{{name}} asked {{ago}}', { name: s.owner.name, ago: timeAgo(s.askedAt ?? s.publicSince ?? new Date().toISOString()) }),
    t('{{count}} members', { count: s.memberCount, defaultValue_one: '{{count}} member' }),
    s.description ? t('“{{description}}”', { description: s.description }) : null,
  ].filter(Boolean).join(' · ')
}
/** A listed server's line: since when, its owner, its members, and whether it's kept off the signed-out front page */
function listedLine(t: TFunction, s: PublicRow) {
  return [
    s.publicSince ? t('Public since {{date}}', { date: dateMedium(s.publicSince) }) : t('Public since now'),
    s.owner.name,
    t('{{count}} members', { count: s.memberCount, defaultValue_one: '{{count}} member' }),
    s.ageRestricted ? t('age-restricted: off the signed-out front page') : null,
  ].filter(Boolean).join(' · ')
}

/**
 * Call capacity (0.9.0): this server's own limits on people in calls at
 * once, cameras on at once and screen shares at once. Blank takes the
 * instance's default (Voice and video).
 */
function CallLimitsDialog({ server, onClose, onSaved }: { server: AdminServer; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation('admin')
  const defaults = useInstanceStore((s) => s.info?.callLimits?.perServer)
  const quality = useInstanceStore((s) => s.info?.videoQuality)
  const voiceDefault = useInstanceStore((s) => s.info?.voiceQuality)
  const [draft, setDraft] = useState({ people: own(server.callLimits.people), cameras: own(server.callLimits.cameras), screens: own(server.callLimits.screens) })
  const [video, setVideo] = useState({ camera: server.callLimits.cameraQuality ?? '', screen: server.callLimits.screenQuality ?? '', voice: server.callLimits.voiceQuality ?? '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const parsed = (v: string) => { if (v.trim() === '') return null; const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= CALL_LIMIT_MAX ? n : undefined }
  const values = { people: parsed(draft.people), cameras: parsed(draft.cameras), screens: parsed(draft.screens) }
  const valid = values.people !== undefined && values.cameras !== undefined && values.screens !== undefined
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await api.put(`/api/instance/servers/${server.id}/call-limits`, { ...values, cameraQuality: video.camera || null, screenQuality: video.screen || null, voiceQuality: video.voice || null })
      onSaved()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
    }
  }
  const qualityField = (k: 'camera' | 'screen' | 'voice', label: string, steps: readonly { id: string; label: string; fps?: number }[], fallback?: string) => (
    <div>
      <label htmlFor={`call-quality-${k}`} className={labelClass}>{label}</label>
      <Select id={`call-quality-${k}`} variant="field" label={label} value={video[k]} onChange={(q) => setVideo({ ...video, [k]: q })}
        options={[{ value: '', label: fallback ? t('Instance default ({{quality}})', { quality: stepName(t, steps, fallback) }) : t('Instance default') }, ...steps.map((s) => ({ value: s.id, label: stepName(t, steps, s.id) }))]} />
    </div>
  )
  const field = (k: keyof typeof draft, label: string) => (
    <div>
      <label htmlFor={`call-limit-${k}`} className={labelClass}>{label}</label>
      <input id={`call-limit-${k}`} type="number" inputMode="numeric" min={0} max={CALL_LIMIT_MAX} value={draft[k]} placeholder={defaults ? String(defaults[k]) : ''}
        onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className={inputClass} />
    </div>
  )
  return (
    <Modal title={t('Call limits for {{server}}', { server: server.name })} onClose={onClose}>
      <p className="text-[15px] text-muted">
        {defaults
          // (three numbers in one sentence: named values, no count)
          ? t("What this server's calls may take, across all its voice channels. Leave one blank for the instance's default ({{people}} people, {{cameras}} cameras, {{screens}} screen shares).", { people: defaults.people, cameras: defaults.cameras, screens: defaults.screens })
          : t("What this server's calls may take, across all its voice channels. Leave one blank for the instance's default.")}
      </p>
      <div className="mt-4 grid grid-cols-3 gap-3">
        {field('people', t('People in calls'))}{field('cameras', t('Cameras on'))}{field('screens', t('Screen shares'))}
      </div>
      <p className="mt-5 text-[15px] text-muted">{t("Video and voice quality of its own, or the instance's (Voice and video).")}</p>
      <div className="mt-3 grid grid-cols-3 gap-3">
        {qualityField('camera', t('Cameras'), CAMERA_STEPS, quality?.camera)}{qualityField('screen', t('Screen shares'), SCREEN_STEPS, quality?.screen)}{qualityField('voice', t('Voices'), VOICE_STEPS, voiceDefault)}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={busy || !valid} onClick={() => void save()}>{t('Save')}</button>
      </div>
    </Modal>
  )
}
const own = (n: number | null) => (n === null ? '' : String(n))
// "1080p at 30 fps" when steps share a label (screen shares), else "720p"
const stepName = (t: TFunction, steps: readonly { id: string; label: string; fps?: number }[], id: string) => {
  const s = steps.find((x) => x.id === id)
  if (!s) return id
  return steps.some((x) => x.label === s.label && x.id !== s.id) ? t('{{quality}} at {{fps}} fps', { quality: s.label, fps: s.fps }) : s.label
}

function DeleteServerDialog({ server, onClose, onDeleted }: { server: AdminServer; onClose: () => void; onDeleted: () => void }) {
  const { t } = useTranslation('admin')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const remove = async () => {
    setBusy(true)
    setError('')
    try {
      await api.delete(`/api/instance/servers/${server.id}`)
      onDeleted()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Could not delete it.'))
    }
  }
  return (
    <Modal title={t('Delete {{server}}?', { server: server.name })} onClose={onClose}>
      <p className="text-[15px] text-muted">
        {t("Every channel and message goes, for all {{count}} members. {{owner}} owns it; it's recorded in the Audit log that an Admin deleted it. Type the server's name to confirm.", { count: server.memberCount, owner: server.owner.name, defaultValue_one: "Every channel and message goes, for its {{count}} member. {{owner}} owns it; it's recorded in the Audit log that an Admin deleted it. Type the server's name to confirm." })}
      </p>
      <label htmlFor="admin-delete-server" className={`${labelClass} mt-4`}>{t('Server name')}</label>
      <input id="admin-delete-server" className={inputClass} autoComplete="off" placeholder={server.name} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={dangerButton}
          disabled={busy || confirm.trim() !== server.name} onClick={() => void remove()}>{t('Delete server')}</button>
      </div>
    </Modal>
  )
}

// The values a lock starts with when switched on
const LOCK_DEFAULTS: LockValues = {
  name: { name: '' },
  icon: {},
  invites: { who: 'managers', maxHours: 168 },
  video: { cameras: true, memberLimitMax: null },
  files: { attachments: true, linkPreviews: true },
  onboarding: { rulesRequired: false },
  theme: {},
  posting: { paused: true },
  slowMode: { seconds: 30 },
  mentions: { everyone: false },
  safety: { filters: [], links: true, newMemberWaitMinutes: 0, raid: true },
}

/**
 * Settings locked by an instance Admin (0.9.0): each of the six locks, for
 * one server (its own lock, over the instance's default) or for every
 * server. A lock takes effect at once; the server's Principal is told.
 */
/** GET, PUT and DELETE /api/instance/locks answer with the locks, and for one server what its chat locks' forms say of it (0.9.21) */
interface LocksAnswer { instance: ServerLocks; server: ServerLocks | null; context?: LockContext | null }

function LocksDialog({ server, onClose }: { server: AdminServer | null; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [locks, setLocks] = useState<LocksAnswer | null>(null)
  const [error, setError] = useState('')
  const query = server ? `?serverId=${server.id}` : ''
  const load = useCallback(() => { api.get<LocksAnswer>(`/api/instance/locks${query}`).then(setLocks).catch(() => setError(t('Could not load the locks.'))) }, [query, t])
  useEffect(load, [load])
  const own = server ? locks?.server ?? {} : locks?.instance ?? {}
  return (
    <Modal title={server ? t('Lock settings of {{server}}', { server: server.name }) : t('Locks for every server')} onClose={onClose} width={620}>
      <p className="text-[15px] text-muted">
        {server
          ? t("A lock sets the setting and keeps Server settings from changing it. {{server}}'s own lock wins over the instance's default for every server.", { server: server.name })
          : t('A lock here sets the setting on every server and keeps their Server settings from changing it. A server given its own lock from Servers keeps that instead.')}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {locks && ([[true, t('Chat')], [false, t("The server's settings")]] as const).map(([chat, heading]) => (
        // The chat locks first, under their own heading (0.9.21, board 21.0): the strongest, reached for in a hurry
        <section key={heading} aria-label={heading}>
          <h3 className="mt-5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{heading}</h3>
          <ul className="mt-1 divide-y divide-line">
            {LOCK_INFO.filter((info) => !!info.chat === chat).map((info) => (
              <LockRow key={info.key} info={info} lock={own[info.key]} fallback={server ? locks.instance[info.key] : undefined} server={server} context={locks.context}
                onSave={async (value, reason) => {
                  setError('')
                  try {
                    setLocks(await api.put(`/api/instance/locks`, { serverId: server?.id ?? null, key: info.key, value, reason: reason || null }))
                  } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not set the lock.')) }
                }}
                onClear={async () => {
                  setError('')
                  try { setLocks(await api.delete(`/api/instance/locks/${info.key}${query}`)) } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not remove the lock.')) }
                }} />
            ))}
          </ul>
        </section>
      ))}
      <div className="mt-6 flex justify-end"><button className={secondaryButton} onClick={onClose}>{t('Close')}</button></div>
    </Modal>
  )
}

function LockRow({ info, lock, fallback, server, context, onSave, onClear }: {
  info: (typeof LOCK_INFO)[number]; lock: SettingLock | undefined; fallback?: SettingLock; server: AdminServer | null; context?: LockContext | null
  onSave: (value: LockValues[LockKey], reason: string) => Promise<void>; onClear: () => Promise<void>
}) {
  const { t } = useTranslation('admin')
  const serverName = server?.name
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState<LockValues[LockKey]>((lock?.value ?? fallback?.value ?? LOCK_DEFAULTS[info.key]) as LockValues[LockKey])
  const [reason, setReason] = useState(lock?.reason ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setValue((lock?.value ?? fallback?.value ?? LOCK_DEFAULTS[info.key]) as LockValues[LockKey]); setReason(lock?.reason ?? '') }, [lock, fallback, info.key])
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); setOpen(false) } finally { setBusy(false) } }
  const v = value as Record<string, unknown>
  const set = (change: Record<string, unknown>) => setValue({ ...v, ...change } as LockValues[LockKey])
  const summary = (l: SettingLock) => {
    const x = l.value as Record<string, unknown>
    switch (l.key) {
      case 'name': return t('"{{name}}"', { name: x.name })
      case 'icon': return t('the icon stays')
      case 'theme': return t('the theme stays')
      case 'invites': {
        // Each case a whole phrase: who, and how long an invite may last when that's limited
        const length = x.maxHours ? hoursWords(x.maxHours as number) : null
        if (x.who === 'anyone') return length ? t('anyone with Create invites, up to {{length}}', { length }) : t('anyone with Create invites')
        if (x.who === 'managers') return length ? t('only Manage server, up to {{length}}', { length }) : t('only Manage server')
        return length ? t('nobody, up to {{length}}', { length }) : t('nobody')
      }
      case 'video': {
        const max = x.memberLimitMax
        if (x.cameras) return max ? t('cameras allowed, voice channels up to {{max}}', { max }) : t('cameras allowed')
        return max ? t('no cameras or screen shares, voice channels up to {{max}}', { max }) : t('no cameras or screen shares')
      }
      case 'files':
        if (x.attachments) return x.linkPreviews ? t('files allowed, previews on') : t('files allowed, no previews')
        return x.linkPreviews ? t('no files, previews on') : t('no files, no previews')
      case 'onboarding': return x.rulesRequired ? t('onboarding on, rules must be accepted') : t('onboarding on')
      case 'posting': return t('paused')
      case 'slowMode': return t('at least {{length}}', { length: waitWords(x.seconds as number) })
      case 'mentions': return t('nobody mentions everyone, @here or roles')
      case 'safety': {
        const wait = x.newMemberWaitMinutes as number
        if (x.raid) return wait ? t('kept on, new members wait at least {{length}}, raid protection on', { length: minutesWords(wait) }) : t('kept on, raid protection on')
        return wait ? t('kept on, new members wait at least {{length}}', { length: minutesWords(wait) }) : t('kept on')
      }
    }
  }
  // Pausing posting is for one server at a time (0.9.21): in Locks for every server its row says so, with nothing to press
  if (!server && ONE_SERVER_LOCKS.includes(info.key)) {
    return (
      <li className="py-3.5 opacity-60" aria-disabled="true">
        <div className="flex items-start gap-3">
          <span className="mt-1 text-muted"><LockIcon size={16} /></span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold">{t(info.label)}</div>
            <div className="text-[13px] text-muted">{t(info.description)}</div>
            <div className="mt-1 text-[13px] text-muted">{t('Only for one server at a time, from its ⋯ in Servers. Pausing every server at once isn’t a lock.')}</div>
          </div>
        </div>
      </li>
    )
  }
  const pausing = info.key === 'posting'
  return (
    <li className="py-3.5">
      <div className="flex items-start gap-3">
        <span className={`mt-1 ${lock ? 'text-accent' : 'text-muted'}`}><LockIcon size={16} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">{t(info.label)}</div>
          <div className="text-[13px] text-muted">{t(info.description)}</div>
          {lock
            ? <div className="mt-1 text-[13px]">{lock.reason
              ? <Trans t={t}><span className="font-semibold">Locked:</span> {{ summary: summary(lock) }} · {{ reason: lock.reason }}</Trans>
              : <Trans t={t}><span className="font-semibold">Locked:</span> {{ summary: summary(lock) }}</Trans>}</div>
            : fallback
              ? <div className="mt-1 text-[13px] text-muted">{fallback.reason
                ? t("Every server's default applies: {{summary}} · {{reason}}", { summary: summary(fallback), reason: fallback.reason })
                : t("Every server's default applies: {{summary}}", { summary: summary(fallback) })}</div>
              : <div className="mt-1 text-[13px] text-muted">{t('Not locked.')}</div>}
        </div>
        <div className="flex shrink-0 gap-2">
          <button onClick={() => setOpen(!open)} className={`${secondaryButton} h-9 px-3.5 text-[13px]`}>{lock ? t('Change') : t('Lock')}</button>
          {lock && <button disabled={busy} onClick={() => void run(onClear)} className={`${reachPill} h-9 rounded-pill px-3.5 text-[13px] font-semibold text-danger hover:bg-danger-soft disabled:opacity-50`}>{t('Unlock')}</button>}
        </div>
      </div>
      {open && (
        <form className="mt-3 ml-7 rounded-12 border border-line bg-surface p-4" onSubmit={(e) => { e.preventDefault(); void run(() => onSave(value, reason)) }}>
          {info.key === 'name' && (
            <div><label htmlFor="lock-name" className={labelClass}>{t('Server name')}</label><input id="lock-name" className={inputClass} maxLength={100} required value={String(v.name ?? '')} onChange={(e) => set({ name: e.target.value })} placeholder={serverName} /></div>
          )}
          {info.key === 'invites' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="lock-who" className={labelClass}>{t('Who may make invites')}</label>
                <Select id="lock-who" variant="field" label={t('Who may make invites')} value={String(v.who)} onChange={(who) => set({ who })}
                  options={[{ value: 'anyone', label: t('Anyone with Create invites') }, { value: 'managers', label: t('Only Manage server and the Principal') }, { value: 'nobody', label: t('Nobody') }]} />
              </div>
              <div>
                <label htmlFor="lock-hours" className={labelClass}>{t('An invite lasts at most')}</label>
                <Select id="lock-hours" variant="field" label={t('An invite lasts at most')} value={String(v.maxHours ?? '')} onChange={(h) => set({ maxHours: h ? Number(h) : null })}
                  options={[{ value: '', label: t('No limit') }, ...[1, 6, 24, 168].map((h) => ({ value: String(h), label: hoursWords(h) }))]} />
              </div>
            </div>
          )}
          {info.key === 'video' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-10 border border-line px-3.5 py-2.5"><span className="text-sm font-medium">{t('Cameras and screen shares')}</span><Switch label={t('Cameras and screen shares')} on={!!v.cameras} onChange={(cameras) => set({ cameras })} /></div>
              <div>
                <label htmlFor="lock-limit" className={labelClass}>{t('A voice channel takes at most')}</label>
                <input id="lock-limit" type="number" inputMode="numeric" min={1} max={99} placeholder={t('No limit')} value={v.memberLimitMax === null || v.memberLimitMax === undefined ? '' : String(v.memberLimitMax)}
                  onChange={(e) => set({ memberLimitMax: e.target.value ? Number(e.target.value) : null })} className={inputClass} />
              </div>
            </div>
          )}
          {info.key === 'files' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-10 border border-line px-3.5 py-2.5"><span className="text-sm font-medium">{t('Files can be attached')}</span><Switch label={t('Files can be attached')} on={!!v.attachments} onChange={(attachments) => set({ attachments })} /></div>
              <div className="flex items-center justify-between gap-3 rounded-10 border border-line px-3.5 py-2.5"><span className="text-sm font-medium">{t('Links get previews')}</span><Switch label={t('Links get previews')} on={!!v.linkPreviews} onChange={(linkPreviews) => set({ linkPreviews })} /></div>
            </div>
          )}
          {pausing && (
            <div>
              <div className="text-sm font-semibold">{t('Stops in {{server}}, for everyone', { server: serverName })}</div>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm">
                <li>{t('Messages, replies, threads, and forum and gallery posts')}</li>
                <li>{t('Reactions, poll votes, polls and events')}</li>
                <li>{t('Edits, forwards and pages')}</li>
                <li>{t('Webhooks and bots posting')}</li>
              </ul>
              <p className="mt-1.5 text-[13px] leading-normal text-muted">{t('Stays: reading, voice channels and stages (the Voice and video lock covers those), and DMs. A lockdown, or its end, doesn’t lift it.')}</p>
            </div>
          )}
          {info.key === 'slowMode' && (() => {
            // The slow mode steps from 5 seconds to an hour; what the floor reaches, counted where the server is known
            const seconds = Number(v.seconds)
            const slowed = context?.slowModes ?? []
            const shorter = slowed.filter((own) => own < seconds).length
            return (
              <div>
                <div id="lock-slow" className="mb-2 text-sm font-semibold">{t('Every text channel and forum waits at least')}</div>
                <div role="radiogroup" aria-labelledby="lock-slow" onKeyDown={radioKeys} className={`${choiceGroup} md:inline-flex md:flex-wrap`}>
                  {SLOW_MODE_SECONDS.filter((sec) => sec > 0).map((sec) => (
                    <button key={sec} type="button" role="radio" aria-checked={seconds === sec} onClick={() => set({ seconds: sec })} className={`${choiceOption(seconds === sec)} md:px-3`}>
                      <ChoiceDot on={seconds === sec} />{sec < 60 ? t('{{count}}s', { count: sec }) : sec < 3600 ? t('{{count}} min', { count: sec / 60 }) : t('1 hour')}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[13px] leading-normal text-muted">
                  {server && context
                    ? t('Channels set longer keep theirs. {{count}} of {{server}}’s {{total}} text channels and forums are set shorter now, and wait {{length}} while it’s locked. The same people are exempt as from a channel’s own slow mode. Where every server’s default is longer, the longer one holds.', { count: shorter, total: slowed.length, server: server.name, length: waitWords(seconds), defaultValue_one: 'Channels set longer keep theirs. {{count}} of {{server}}’s {{total}} text channels and forums is set shorter now, and waits {{length}} while it’s locked. The same people are exempt as from a channel’s own slow mode. Where every server’s default is longer, the longer one holds.' })
                    : t('Channels set longer keep theirs. The same people are exempt as from a channel’s own slow mode. A server given a shorter floor of its own still waits this long.')}
                </p>
              </div>
            )
          })()}
          {info.key === 'safety' && <SafetyKeptForm server={server} context={context} value={v as LockValues['safety']} set={set} />}
          {info.key === 'mentions' && (
            <p className="text-[13px] leading-normal text-muted">{t('Mention @everyone, @here and all roles is withheld from every role, as Files is. Roles anyone may mention stay so, but notify nobody while it’s on.')}</p>
          )}
          {info.key === 'onboarding' && (
            <div className="flex items-center justify-between gap-3 rounded-10 border border-line px-3.5 py-2.5"><span className="text-sm font-medium">{t('New members must accept the rules')}</span><Switch label={t('New members must accept the rules')} on={!!v.rulesRequired} onChange={(rulesRequired) => set({ rulesRequired })} /></div>
          )}
          {/* Pause's reason is asked for and every member reads it (0.9.21); the others' are the staff's, and optional */}
          <div className="mt-3">
            <label htmlFor={`lock-reason-${info.key}`} className={labelClass}>{pausing ? t('Why (shown to everyone in {{server}})', { server: serverName }) : t("Why (shown to the server's staff, optional)")}</label>
            <input id={`lock-reason-${info.key}`} className={inputClass} maxLength={200} required={pausing} value={reason} onChange={(e) => setReason(e.target.value)} />
            {pausing && <p className="mt-1.5 text-[13px] text-muted">{t('Members see it in every channel’s message box. {{owner}}, its Principal, is told.', { owner: server?.owner.name })}</p>}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={`${secondaryButton} ${reachPillEdged} h-9 px-3.5 text-[13px]`} onClick={() => setOpen(false)}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || (info.key === 'name' && !String(v.name ?? '').trim()) || (pausing && !reason.trim())} className={`${primaryButton} ${reachPill} h-9 px-4 text-[13px]`}>{pausing && !lock ? t('Pause posting') : lock ? t('Save') : t('Lock it')}</button>
          </div>
        </form>
      )}
    </li>
  )
}
/** One thing Safety settings kept on keeps, ticked, with what it means under it */
const Kept = ({ children, sub }: { children: React.ReactNode; sub: string }) => (
  <li className="flex items-start gap-2.5 py-2">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-ok" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
    <span className="min-w-0 flex-1 text-sm">{children}<span className="block text-[13px] text-muted">{sub}</span></span>
  </li>
)

/**
 * Safety settings kept on (0.9.21): what a server's own lock keeps as the server has it now, and
 * the two an Admin may raise here (the new-member wait, raid protection). For every server, those two alone, as
 * minimums. Ready-made lists can only be kept from here, never added: the instance's own filters apply everywhere.
 */
function SafetyKeptForm({ server, context, value, set }: { server: AdminServer | null; context?: LockContext | null; value: LockValues['safety']; set: (change: Record<string, unknown>) => void }) {
  const { t } = useTranslation('admin')
  const safety = server ? context?.safety : undefined
  const own = safety?.newMemberWaitMinutes ?? 0
  const waits = [0, 10, 60, 1440].filter((w) => w >= own)
  const wait = Math.max(value.newMemberWaitMinutes, own)
  const linkWords = safety ? safety.links.map((l) => l === 'invites' ? t('invites to other servers not posted') : l === 'scam' ? t('known scam sites refused') : l === 'sites' ? t('only some sites linked to') : t('some channels take no links')) : []
  return (
    <div>
      {safety && server && <div className="text-sm font-semibold">{t('Kept as {{server}} has them now, no looser', { server: server.name })}</div>}
      <ul className="mt-1">
        {safety && (
          <>
            <Kept sub={t('Stay on.')}>{safety.lists.length ? t('Ready-made lists switched on: {{lists}}', { lists: labelList(safety.lists) }) : t('No ready-made lists are switched on')}</Kept>
            <Kept sub={t('Words can be added, not removed. A filter can’t be deleted or set to let through.')}>{safety.filters
              ? t('Its own filters: {{count}}, with {{words}} words', { count: safety.filters, words: safety.words, defaultValue_one: 'Its own filters: {{count}}, with {{words}} words' })
              : t('No filters of its own yet')}</Kept>
            <Kept sub={t('No looser.')}>{linkWords.length ? t('Links: {{rules}}', { rules: labelList(linkWords) }) : t('Links: any link can be posted')}</Kept>
          </>
        )}
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
          <span className="min-w-[180px] flex-1 text-sm">
            <span id="lock-wait">{t('New members wait at least')}</span>
            <span className="block text-[13px] text-muted">{server && safety
              ? (own ? t('{{server}} has {{length}}. You can ask for more.', { server: server.name, length: minutesWords(own) }) : t('{{server}} has no wait. You can ask for one.', { server: server.name }))
              : t('Each server keeps at least this.')}</span>
          </span>
          <Select id="lock-wait-select" variant="field" label={t('New members wait at least')} value={String(wait)} onChange={(m) => set({ newMemberWaitMinutes: Number(m) })}
            options={waits.map((w) => ({ value: String(w), label: w ? minutesWords(w) : t('No wait') }))} />
        </li>
        <li className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 text-sm">
            <span id="lock-raid">{t('Raid protection on')}</span>
            <span className="block text-[13px] text-muted">{t('Moderators are told of a burst of joins, and it locks down by itself.')}</span>
          </span>
          <Switch labelledBy="lock-raid" on={value.raid || !!safety?.raid} disabled={!!safety?.raid} onChange={(raid) => set({ raid })} />
        </li>
      </ul>
      <p className="mt-1 text-[13px] leading-normal text-muted">{server
        ? t('{{server}} can make any of them stricter. Its staff see a lock beside each in Safety. Where every server’s default asks for more, the stricter holds.', { server: server.name })
        : t('Every server keeps at least these, ones made later too, and can make them stricter. Where a server also has its own lock, the stricter of the two holds.')}</p>
    </div>
  )
}

// A week and a day said in days, the rest in hours ("7 days", "1 day", "6 hours"), in the app's language
const hoursWords = (h: number) => (h === 168 ? unitWords(7, 'day') : h === 24 ? unitWords(1, 'day') : unitWords(h, 'hour'))

/** Approving a request, declining it, or taking a listed server off (0.9.10): a reason the Principal reads. */
function PublicDecisionDialog({ server, kind, inviteOnly, onClose, onDone }: { server: PublicRow; kind: 'approve' | 'decline' | 'remove'; inviteOnly: boolean; onClose: () => void; onDone: (list: { asking: PublicRow[]; listed: PublicRow[] }) => void }) {
  const { t } = useTranslation('admin')
  // The name, or a whole sentence of its own while it isn't known (it starts one, or owns a front page)
  const instanceName = useInstanceStore((s) => s.info?.name)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      onDone(await api.post<{ asking: PublicRow[]; listed: PublicRow[] }>(`/api/instance/public-servers/${server.id}/${kind}`, { note: note.trim() || undefined }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not do that.'))
      setBusy(false)
    }
  }
  const title = kind === 'approve' ? t('Make {{server}} public?', { server: server.name }) : kind === 'decline' ? t('Decline {{server}}?', { server: server.name }) : t('Take {{server}} off the list?', { server: server.name })
  return (
    <Modal title={title} onClose={onClose}>
      {kind === 'approve' && (
        <>
          <p className="text-[15px] leading-relaxed text-ink-soft">{instanceName
            ? t('It’s listed on Find a server and on {{instance}}’s front page, where anyone can read its page.', { instance: instanceName })
            : t('It’s listed on Find a server and on this instance’s front page, where anyone can read its page.')}</p>
          {inviteOnly && <p role="note" className="mt-3 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">{instanceName
            ? t('{{instance}} is invite-only. Join on {{server}} will let a stranger create an account here and land in it. Bans, the verification level and the server’s onboarding still apply.', { instance: instanceName, server: server.name })
            : t('This instance is invite-only. Join on {{server}} will let a stranger create an account here and land in it. Bans, the verification level and the server’s onboarding still apply.', { server: server.name })}</p>}
        </>
      )}
      {kind !== 'approve' && (
        <>
          <p className="text-[15px] leading-relaxed text-ink-soft">{kind === 'decline' ? t('{{owner}} sees your reason in Server settings and can ask again.', { owner: server.owner.name })
            : t('Nobody new finds it; its {{count}} members keep their place. {{owner}} sees your reason and can ask again.', { count: server.memberCount, owner: server.owner.name, defaultValue_one: 'Nobody new finds it; its {{count}} member keeps their place. {{owner}} sees your reason and can ask again.' })}</p>
          <label htmlFor="public-note" className={`${labelClass} mt-4`}>{t('Reason')}</label>
          <textarea id="public-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="box-border w-full resize-none rounded-10 border border-edge bg-surface px-3 py-2.5 text-sm text-ink outline-none focus:border-accent" />
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={() => void go()} disabled={busy} className={kind === 'approve' ? primaryButton : dangerButton}>{kind === 'approve' ? t('Approve') : kind === 'decline' ? t('Decline') : t('Take it off the list')}</button>
      </div>
    </Modal>
  )
}

/**
 * Mark as a demo server… (0.9.19, board 19.21-6): what the mark does, how many demo accounts the server holds, and the
 * help channel its demo accounts' cards point to (optional). Opened again on a marked server (Help channel…) it changes
 * only the help channel.
 */
function MarkDemoDialog({ server, onClose, onDone }: { server: AdminServer; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('admin')
  const [facts, setFacts] = useState<{ demoAt: string | null; helpChannelId: string | null; demoAccounts: number; channels: { id: string; name: string; type: string }[] } | null>(null)
  const [help, setHelp] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    api.get<NonNullable<typeof facts>>(`/api/instance/servers/${server.id}/demo`)
      .then((f) => { setFacts(f); setHelp(f.helpChannelId ?? (f.demoAt ? '' : f.channels.find((c) => /^(say-hi|help|questions?)$/i.test(c.name))?.id ?? '')) })
      .catch(() => setError(t('Could not load its channels.')))
  }, [server.id, t])
  const marked = !!server.demoAt
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/instance/servers/${server.id}/demo`, { helpChannelId: help || null })
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  const tick = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-[3px] shrink-0 text-accent-ink"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  const points = [
    <Trans t={t}>A <DemoTag className="mx-0.5 align-[1px]" /> tag beside its name at the top of every page in it, in the server list, on its public page and on its card in Find a server and the front page.</Trans>,
    t('Its Principal and moderators can’t remove the tag; only an instance Admin can, here.'),
    t('Written in the audit log.'),
  ]
  const n = facts?.demoAccounts ?? server.demoAccounts
  return (
    <Modal title={marked ? t('The help channel of {{server}}', { server: server.name }) : t('Mark {{server}} as a demo server?', { server: server.name })} onClose={() => { if (!busy) onClose() }}>
      {!marked && (
        <>
          <p className="text-[15px] text-muted">{t('For a server that shows what Slandr does with written conversations, like the tour.')}</p>
          <ul className="mt-3 border-t border-line">
            {points.map((p, i) => <li key={i} className="flex gap-2.5 border-b border-line py-2.5 text-sm leading-normal text-ink-soft">{tick}<span>{p}</span></li>)}
          </ul>
        </>
      )}
      <label htmlFor="demo-help" className={`${labelClass} ${marked ? '' : 'mt-4'}`}>{t('Help channel (optional)')}</label>
      <Select id="demo-help" variant="field" label={t('Help channel')} value={help} onChange={setHelp} disabled={!facts}
        options={[{ value: '', label: t('None') }, ...(facts?.channels ?? []).map((c) => ({ value: c.id, label: `#${c.name}` }))]} />
      <p className="mt-1.5 text-[13px] leading-normal text-muted">{t('Where a real person answers. Its demo accounts’ cards say “A real person answers in #channel”; with none, “in this server’s help channel”.')}</p>
      <p className="mt-3 text-[13px] leading-normal text-muted">
        {n === 0
          ? t('{{server}} holds no demo accounts yet. A server with demo accounts that isn’t marked shows them all the same, with the demo picture, at the top of its members list.', { server: server.name })
          : t('{{server}} holds {{count}} demo accounts. A server with demo accounts that isn’t marked shows them all the same, with the demo picture, at the top of its members list.', { server: server.name, count: n, defaultValue_one: '{{server}} holds {{count}} demo account. A server with demo accounts that isn’t marked shows them all the same, with the demo picture, at the top of its members list.' })}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} disabled={busy} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={busy || !facts} onClick={() => void go()}>{marked ? t('Save') : t('Mark as a demo server')}</button>
      </div>
    </Modal>
  )
}
