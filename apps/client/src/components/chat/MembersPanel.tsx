import { StatusLine } from '../people/CustomStatus'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useServerStore } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import type { Member } from '../../lib/types'
import { roleTextColor } from '../../lib/roleColor'
import { useResolvedTheme } from '../../lib/appearance'
import { MemberCard } from './MemberCard'
import { useContextMenu } from '../ui/ContextMenu'
import { PersonMenu } from '../people/PersonMenu'
import { ResizeHandle, usePanelColumn } from '../layout/Resizable'
import { PanelClose, PanelRow, useSidePanel } from '../layout/SidePanel'
import { useMemberPanel, useOnlineNow } from '../../lib/people'
import { Sheet } from '../ui/Sheet'
import { BotTag } from '../ui/BotTag'
import { BoneRows, Bones, Bone, useSettle } from '../ui/Bones'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'
import { labelList } from '../../lib/clock'

interface Group { title: string; position?: number; people: Member[]; offline?: boolean; demo?: boolean; master?: boolean }

/**
 * Right-hand member list (on phones and tablets, a sheet), grouped by role
 * with live presence. From the people cache (0.9.0): a small server whole,
 * with offline people dimmed in their roles; a large one as those online in
 * their roles, then an Offline group that loads as you scroll.
 */
export function MembersPanel({ serverId, channelId, onClose, sheet }: { serverId: string; channelId: string; onClose: () => void; sheet?: boolean }) {
  const { t } = useTranslation()
  const column = usePanelColumn('members', 300, 240, 440)
  const side = useSidePanel(column.width)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? t('this server')
  // The Principal's group, under the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const isPrivate = useServerStore((s) => !!s.channels[serverId]?.find((c) => c.id === channelId)?.isPrivate)
  const [opened, setOpened] = useState<{ member: Member; anchor: DOMRect } | null>(null)
  // Someone's menu on a right click, or a long press on a phone (0.9.18, board 18.30)
  const menu = useContextMenu<Member>()
  useResolvedTheme() // role colors are lightened on the dark theme
  const panel = useMemberPanel(serverId, channelId)
  const isOnline = useOnlineNow()
  // Nothing to show yet: the bones (0.9.13); the first people settle in when they come
  const waiting = !panel.all && !panel.online.length && !panel.offline.length && panel.loading
  const settling = useSettle(!waiting)

  // Grouped by highest role (3.2): the Principal, then each role from the top,
  // then everyone else. Online first within a group, then by name.
  const byPresenceThenName = (a: Member, b: Member) => Number(isOnline(b)) - Number(isOnline(a)) || a.name.localeCompare(b.name)
  const grouped = (list: Member[]) => groupedByRole(list, t('Members'), byPresenceThenName)
  // Demo accounts (0.9.19) first, in their own group: never online, and not counted as members
  const demoGroup: Group[] = panel.demo.length ? [{ title: t('Demo accounts'), people: [...panel.demo].sort((a, b) => a.name.localeCompare(b.name)), demo: true }] : []
  const groups: Group[] = [...demoGroup, ...(panel.all
    ? grouped(panel.all)
    : [...grouped(panel.online), ...(panel.offline.length ? [{ title: t('Offline'), people: panel.offline, offline: true }] : [])])]
  const offlineTotal = panel.all || panel.total === null ? null : panel.total - panel.online.length
  const count = panel.all ? panel.all.length : panel.total

  // More offline people as the list scrolls to its end.
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el || !panel.hasMore) return
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) panel.loadMore() }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [panel.hasMore, panel.loadMore]) // eslint-disable-line react-hooks/exhaustive-deps

  const content = (
    <>
      <div className={`side-head flex h-16 shrink-0 items-center gap-2 border-b border-line pl-6 pr-2 ${sheet ? '' : 'lg:h-[88px]'}`}>
        <div className="flex-1">
          <h2 className="font-display text-2xl font-semibold">{t('Members')}</h2>
          {isPrivate && count !== null && <p className="text-[13px] text-muted">{t('Private. {{count}} people can see it.', { count, defaultValue_one: 'Private. {{count}} person can see it.' })}</p>}
        </div>
        <PanelClose label={t('Close members')} floating={!sheet} onClick={onClose} />
      </div>
      {!sheet && <PanelRow />}
      <div className={sheet ? 'px-6 py-3' : 'min-h-0 flex-1 overflow-y-auto px-6 py-3'}>
        {groups.map((g, i) => (
          <section key={`${i}-${g.title}`}>
            <h3 className="pb-1 pt-3 text-xs font-semibold uppercase tracking-[.08em] text-muted">{g.master ? masterTitle : g.title} — {g.offline && offlineTotal !== null ? offlineTotal : g.people.length}</h3>
            {g.demo && <p className="-mt-0.5 pb-1 text-[12px] leading-snug text-muted">{t('Written to show the features. Not counted as members.')}</p>}
            <ul className={settling ? 'settle-rows' : undefined}>
              {g.people.map((m) => {
                const online = !g.offline && !g.demo && isOnline(m)
                return (
                  <li key={m.id}>
                    <button aria-label={labelList([m.name, g.demo ? t('demo account') : online ? t('online') : t('offline')])} aria-haspopup="dialog" aria-expanded={opened?.member.id === m.id}
                      onClick={(e) => setOpened({ member: m, anchor: e.currentTarget.getBoundingClientRect() })} {...menu.bind(m)}
                      className={`-mx-2 flex min-h-12 w-[calc(100%+16px)] items-center gap-3 py-1 rounded-10 px-2 text-left ${opened?.member.id === m.id ? 'bg-selected' : 'row-bar hover:bg-hover'} ${online || g.demo ? '' : '[&>*]:opacity-70'}`}>
                      {/* A demo account: the demo picture, and no presence dot (it's never online) */}
                      <Avatar id={m.id} name={m.name} image={m.image} size={36} online={g.demo ? undefined : online} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-[15px] font-medium"><span data-own="" className="truncate" style={{ color: roleTextColor(m.color) }}>{m.name}</span>{m.bot && <BotTag />}</span>
                        {online && <StatusLine status={m.customStatus} className="text-[12px] text-muted" />}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
        {panel.hasMore && (
          <div ref={sentinel} className="py-3">
            <button onClick={panel.loadMore} disabled={panel.loading} className="h-9 w-full rounded-pill border border-edge text-[13px] font-semibold text-ink-soft hover:bg-hover disabled:opacity-60">
              {panel.loading ? t('Loading…') : t('Show more')}
            </button>
          </div>
        )}
        {waiting && (
          <Bones label={t('Loading members')}>
            <div className="flex h-8 items-end pb-1"><Bone className="h-2.5 w-24" /></div>
            <BoneRows rows={6} row="-mx-2 h-12 items-center gap-3 px-2 py-1" />
          </Bones>
        )}
      </div>
      {menu.menu && (
        <PersonMenu person={{ id: menu.menu.target.id, name: menu.menu.target.name, image: menu.menu.target.image }} serverId={serverId} member={menu.menu.target}
          at={menu.menu.at} sheet={menu.menu.sheet} mentionIn={channelId} onClose={menu.close} />
      )}
      {opened && (
        <MemberCard serverId={serverId} serverName={serverName} member={opened.member} anchor={opened.anchor} sheet={sheet} onClose={() => setOpened(null)} />
      )}
    </>
  )
  if (sheet) return <Sheet label={t('Members')} onClose={onClose}>{content}</Sheet>
  return (
    <aside ref={side.ref} tabIndex={-1} aria-label={t('Members')} style={column.style} className="texture-column side-float animate-side hidden shrink-0 flex-col border-l border-line bg-aside outline-none lg:absolute lg:inset-y-0 lg:right-0 lg:flex lg:w-[var(--column-w)] lg:max-w-full">
      <ResizeHandle column={column} edge="left" label={t('Resize the members panel')} from="lg" />
      {content}
    </aside>
  )
}

/**
 * Grouped by highest role (3.2): the Principal, then each role from the top, then everyone else (`members`, the last
 * group's heading), each sorted by `order`. (A module function: given the words, it keeps no hook's values.)
 */
function groupedByRole(list: Member[], members: string, order: (a: Member, b: Member) => number): Group[] {
  const roleGroups = new Map<string, Group>()
  for (const m of list) {
    if (m.isOwner || !m.role) continue
    const group = roleGroups.get(m.role.id) ?? { title: m.role.name, position: m.role.position, people: [] }
    group.people.push(m)
    roleGroups.set(m.role.id, group)
  }
  return [
    // (its heading is the server's own title for them, masterTitle, drawn in the panel)
    { title: '', people: list.filter((m) => m.isOwner), master: true },
    ...[...roleGroups.values()].sort((a, b) => (b.position ?? 0) - (a.position ?? 0)),
    { title: members, people: list.filter((m) => !m.isOwner && !m.role) },
  ]
    .filter((g) => g.people.length > 0)
    .map((g) => ({ ...g, people: [...g.people].sort(order) }))
}
