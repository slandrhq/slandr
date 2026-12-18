import { useState } from 'react'
import { labelList } from '../../lib/clock'
import { Trans, useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { ServerTile } from './ServerSwitcher'
import { ServerMenu } from './ServerMenu'
import { useContextMenu } from '../ui/ContextMenu'
import type { ServerSummary } from '../../lib/types'
import { lastChannel } from '../../lib/lastChannel'
import { useDesktop } from '../../lib/media'
import { useBreathe } from '../../lib/moments'
import { useAuthStore } from '../../stores/authStore'
import { mutedNow, useNotifyStore } from '../../stores/notifyStore'
import { useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { ownerTitle } from '../../lib/ownerTitle'

/**
 * From Home, the way back: the channel you last had open if you're still in
 * its server, else your first server, else nowhere (you have none).
 */
export function useWayBack(): { to: string; name: string } | null {
  const servers = useServerStore((s) => s.servers)
  const last = lastChannel()
  const back = servers.find((s) => s.id === last?.serverId)
  if (back) return { to: `/channels/${back.id}/${last!.channelId}`, name: back.name }
  return servers[0] ? { to: `/channels/${servers[0].id}`, name: servers[0].name } : null
}

/**
 * Home's server rail: your servers as icons down the left edge, in your
 * order, with a mark beside one that has something unread, a count on one
 * where you've been mentioned (both as they happen), a ring on the one
 * whose call you're in, its name when pointed at, and + to add one. It
 * stands in for the server menu on Home, so it reorders the same way:
 * dragging, or Alt+↑/↓. Only from 768 px up: a phone's Home lists the
 * servers in a card instead (0.9.13), and its top bar has the way back.
 */
export function ServerRail({ onAdd, canCreate }: { onAdd: () => void; canCreate: boolean }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const breathe = useBreathe()
  const servers = useServerStore((s) => s.servers)
  const orderServers = useServerStore((s) => s.orderServers)
  const mutedServers = useNotifyStore((s) => s.servers)
  const inCall = useVoiceStore((s) => s.connection?.serverId)
  const desktop = useDesktop()
  const navigate = useNavigate()
  // The name beside an icon: placed on the page, since the rail scrolls and would clip it.
  const [tip, setTip] = useState<{ id: string; top: number; left: number } | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [announce, setAnnounce] = useState('')
  // A server's menu on a right click (0.9.18, board 18.31)
  const menu = useContextMenu<ServerSummary>()

  // Only servers you're a member of have a place in your order (not ones an Admin is looking into).
  const yours = servers.filter((s) => !s.adminView)
  const moveServer = (id: string, to: number) => {
    const ids = yours.map((s) => s.id)
    const from = ids.indexOf(id)
    if (from < 0) return
    const target = Math.max(0, Math.min(ids.length - 1, to > from ? to - 1 : to))
    if (target === from) return
    ids.splice(from, 1)
    ids.splice(target, 0, id)
    orderServers(ids, true)
    setAnnounce(t('{{server}} moved to {{position}} of {{total}}.', { server: yours[from].name, position: target + 1, total: ids.length }))
  }
  const showTip = (id: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setTip({ id, top: r.top + r.height / 2, left: r.right + 14 })
  }
  const size = desktop ? 48 : 44
  const tipped = tip && (tip.id === 'add' ? null : servers.find((s) => s.id === tip.id))

  return (
    <nav aria-labelledby="servers-heading" className="floor flex w-[60px] shrink-0 flex-col bg-sidebar md:w-[72px]">
      <h2 id="servers-heading" className="sr-only">{t('Your servers')}</h2>
      <ul className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={() => setTip(null)}
        onDragOver={(e) => { if (dragId) e.preventDefault() }}
        onDrop={(e) => { e.preventDefault(); if (dragId && dropAt !== null) moveServer(dragId, dropAt); setDragId(null); setDropAt(null) }}>
        {servers.map((s) => {
          const i = yours.findIndex((y) => y.id === s.id)
          const movable = i >= 0 && yours.length > 1
          const unread = !!s.unread && !mutedNow(mutedServers[s.id]?.mutedUntil)
          const calling = inCall === s.id
          // Mentions show even for a muted server, as the channel list's "@" does.
          const mentions = s.mentions ?? 0
          return (
            <li key={s.id} className="group/server relative flex w-full justify-center"
              onDragOver={(e) => {
                if (!dragId || !movable) return
                e.preventDefault()
                const r = e.currentTarget.getBoundingClientRect()
                setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
              }}>
              {dragId && dropAt === i && <span aria-hidden="true" className="absolute -top-[5px] left-3 right-3 h-[3px] rounded-full bg-accent" />}
              {dragId && dropAt === i + 1 && i === yours.length - 1 && <span aria-hidden="true" className="absolute -bottom-[5px] left-3 right-3 h-[3px] rounded-full bg-accent" />}
              {/* Unread: a short mark 4 px inside the edge, round at both ends, which grows when its server is pointed at. */}
              <span ref={breathe(s.id, !!s.unread, unread)} aria-hidden="true" className={`absolute left-1 top-1/2 w-1 -translate-y-1/2 rounded-full bg-accent transition-[height] duration-150 group-hover/server:h-6 group-focus-within/server:h-6 ${unread ? 'h-2.5' : 'h-0'}`} />
              {/* In a call here, the ring stands further out under the keyboard; on the 60 px rail it stays close, where the lean would push it past the rail's edge.
                  A demo server's icon gets no mark (0.9.19): its name here and its tooltip say so. */}
              <button draggable={desktop && movable} onClick={() => navigate(`/channels/${s.id}`)} {...menu.bind(s)}
                // Its name and what's so of it, each a phrase of its own, joined as the language lists them
                aria-label={labelList([s.name, s.demoAt && t('a demo server'), mentions > 0 && t('{{count}} mentions', { count: mentions, defaultValue_one: '{{count}} mention' }), unread && t('unread'), calling && t('you’re in a call here')].filter((x): x is string => !!x))}
                aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                className={`glow icon-nudge relative flex rounded-[var(--corner-avatar,32%)] ${calling ? 'outline outline-2 outline-offset-2 outline-accent md:focus-visible:outline-offset-4' : ''} ${dragId === s.id ? 'opacity-40' : ''}`}
                onMouseEnter={(e) => showTip(s.id, e.currentTarget)} onMouseLeave={() => setTip(null)}
                onFocus={(e) => showTip(s.id, e.currentTarget)} onBlur={() => setTip(null)}
                onDragStart={(e) => { setTip(null); setDragId(s.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.name) }}
                onDragEnd={() => { setDragId(null); setDropAt(null) }}
                onKeyDown={(e) => {
                  menu.bind(s).onKeyDown(e)
                  if (e.defaultPrevented) return
                  if (!movable || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                  e.preventDefault()
                  moveServer(s.id, e.key === 'ArrowUp' ? i - 1 : i + 2)
                }}>
                <ServerTile server={s} current={false} size={size} />
                {mentions > 0 && (
                  <span aria-hidden="true" className="absolute -bottom-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold leading-none text-on-accent ring-2 ring-sidebar theme-glow">
                    {mentions > 99 ? '99+' : mentions}
                  </span>
                )}
              </button>
            </li>
          )
        })}
        {servers.length > 0 && <li aria-hidden="true" className="h-px w-8 shrink-0 bg-line" />}
        <li className="flex w-full flex-col items-center">
          <button onClick={onAdd} aria-label={t('Add a server')}
            className="flex shrink-0 items-center justify-center rounded-[var(--corner-avatar,32%)] border border-dashed border-faint text-muted hover:bg-hover hover:text-ink" style={{ width: size, height: size }}
            onMouseEnter={(e) => showTip('add', e.currentTarget)} onMouseLeave={() => setTip(null)}
            onFocus={(e) => showTip('add', e.currentTarget)} onBlur={() => setTip(null)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          {/* A lone + says what it is (the button is named already) */}
          {servers.length === 0 && <span aria-hidden="true" className="mt-1.5 px-1 text-center text-[11px] font-medium leading-tight text-muted"><Trans t={t}>Add a<br />server</Trans></span>}
        </li>
      </ul>
      <p aria-live="polite" className="sr-only">{announce}</p>
      {menu.menu && <ServerMenu server={menu.menu.target} at={menu.menu.at} sheet={menu.menu.sheet} onClose={menu.close} />}
      {tip && !dragId && (
        <div aria-hidden="true" className="pointer-events-none fixed z-40 max-w-[260px] -translate-y-1/2 rounded-lg bg-ink px-3 py-2 text-paper shadow-lift-1 animate-fade" style={{ top: tip.top, left: tip.left }}>
          <span aria-hidden="true" className="absolute -left-1 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rotate-45 bg-ink" />
          {tipped ? (
            <>
              <span className="block truncate text-sm font-semibold">{tipped.name}</span>
              {tipped.demoAt && <span className="block truncate text-xs opacity-75">{t('A demo server')}</span>}
              <span className="block truncate text-xs opacity-75">
                {[
                  tipped.adminView ? (tipped.adminView === 'moderate' ? t('Moderator view') : t('Admin view')) : tipped.ownerId === me ? ownerTitle(tipped.ownerTitle) : tipped.myRole ?? t('Member'),
                  tipped.memberCount !== undefined && t('{{count}} members', { count: tipped.memberCount, defaultValue_one: '{{count}} member' }),
                  inCall === tipped.id && t('in a call'),
                  !!tipped.mentions && t('{{count}} mentions', { count: tipped.mentions, defaultValue_one: '{{count}} mention' }),
                ].filter(Boolean).join(' · ')}
              </span>
            </>
          ) : (
            <>
              <span className="block text-sm font-semibold">{t('Add a server')}</span>
              <span className="block text-xs opacity-75">{canCreate ? t('Join with an invite or create one') : t('Join with an invite')}</span>
            </>
          )}
        </div>
      )}
    </nav>
  )
}
