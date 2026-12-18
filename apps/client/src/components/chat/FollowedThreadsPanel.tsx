import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { api, inBackground } from '../../lib/api'
import { refetchSoon, retryRefused } from '../../lib/refetchSoon'
import { known } from '../../lib/known'
import { timeAgo, useMinute } from '../../lib/time'
import { useServerStore } from '../../stores/serverStore'
import { useFollowedThreadsStore } from '../../stores/followedThreadsStore'
import { ResizeHandle, usePanelColumn } from '../layout/Resizable'
import { PanelClose, PanelRow, useSidePanel } from '../layout/SidePanel'
import { EmptyState } from '../ui/EmptyState'
import { BoneCards, Bones, useSettle } from '../ui/Bones'
import { CallBanner } from '../voice/CallBanner'
import { inOpenMenu } from '../layout/useMenu'

interface FollowedThread {
  parentId: string
  channelId: string
  channelName: string
  starter: { id: string; name: string } | null
  preview: string
  replyCount: number
  lastReplyAt: string
  lastReplier: string | null
  unread: boolean
  why: 'chose' | 'started' | 'replied'
  // A page's discussion (0.7.4): opened on the page
  pageId?: string | null
}

// Why you follow it (0.9.20: each a phrase, drawn with t())
const FOLLOW_WHY = { chose: tk('Following'), started: tk('You started it'), replied: tk('You replied') }

/**
 * Threads you follow in this server (3.23), latest reply first, with the
 * ones that have something new marked. Opening one opens it in its channel.
 */
// `onCloseColumn`: the ›, where it does more than put this panel away (in a channel it closes the column, Members with it). Escape is still onClose.
export function FollowedThreadsPanel({ serverId, onClose, onCloseColumn }: { serverId: string; onClose: () => void; onCloseColumn?: () => void }) {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const column = usePanelColumn('detail', 400, 320, 640)
  const side = useSidePanel(column.width)
  const navigate = useNavigate()
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const [threads, setThreads] = useState<FollowedThread[] | null>(null)
  const [error, setError] = useState(false)
  const settling = useSettle(!!threads || error)
  // Read again whenever something changes among them (0.9.18, 5d): a reply in one, one read, the connection back. Until
  // then a thread answered while the panel was open added, moved and marked nothing in it. Of two reads on their way,
  // only the later one is drawn.
  // A change read again at once, then once every three seconds at most (0.10.0, lib/refetchSoon.ts): a busy thread asked
  // for the list 300 ms after each reply, about once a second, which Home's limit refused with two tabs open; refused for
  // asking too often, it asks once more after the wait
  const changed = useFollowedThreadsStore((s) => s.seen[serverId] ?? 0)
  const asked = useRef(0)
  const shown = useRef(true)
  const read = useRef<() => Promise<void>>(() => Promise.resolve())
  read.current = () => {
    if (!shown.current) return Promise.resolve()
    const mine = ++asked.current
    return api.get<{ threads: FollowedThread[] }>(`/api/servers/${serverId}/threads`)
      .then((r) => { if (mine === asked.current && shown.current) { setThreads(r.threads); setError(false) } })
      .catch((err: unknown) => {
        if (mine === asked.current && shown.current) setError((was) => was || !threads)
        if ((err as { status?: number })?.status === 429) throw err
      })
  }
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  // (the panel's first read is at once, whatever changed before it opened: a wait another panel left behind would read
  // for that one, which is gone)
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (opened.current !== serverId) { opened.current = serverId; inBackground(read.current()); return }
    refetchSoon(`followed-panel:${serverId}`, () => inBackground(retryRefused(() => read.current())))
  }, [serverId, changed])
  useEffect(() => {
    // (not an Escape that closes a menu open over it, its row's More: that one closes the menu alone)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !inOpenMenu(e) && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <aside ref={side.ref} tabIndex={-1} aria-label={t('Threads you follow')} style={column.style} className={`texture-column flex w-full shrink-0 flex-col border-l border-line bg-aside max-lg:fixed max-lg:inset-0 max-lg:z-40 lg:absolute lg:inset-y-0 lg:right-0 lg:w-[var(--column-w)] lg:max-w-full lg:outline-none ${side.floating ? 'side-float animate-side' : 'animate-panel'}`}>
      <ResizeHandle column={column} edge="left" label={t('Resize the threads panel')} from="lg" />
      <div className={`side-head flex shrink-0 items-center gap-2 border-b border-line pl-6 pr-2 ${side.floating ? 'h-[88px]' : 'h-16 md:h-[88px]'}`}>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-semibold">{t('Threads you follow')}</h2>
          <p className="truncate text-[13px] text-muted">{t('in {{server}}', { server: serverName ?? '' })}</p>
        </div>
        <PanelClose label={t('Close panel')} floating={side.floating} onClick={onCloseColumn ?? onClose} />
      </div>
      {side.floating && <PanelRow />}
      <CallBanner />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {error && <p role="alert" className="px-2 text-sm text-danger">{t('Could not load your threads.')}</p>}
        {!threads && !error && (
          <Bones label={t('Loading your threads')}>
            <BoneCards rows={3} card="mb-2 h-[124.5px] rounded-14 border border-line bg-surface p-3.5" />
          </Bones>
        )}
        <ul className={settling ? 'settle-rows' : undefined}>
          {threads?.map((one) => (
            <li key={one.parentId}>
              <button onClick={() => navigate(`/channels/${serverId}/${one.channelId}?${one.pageId ? `page=${one.pageId}&` : ''}thread=${one.parentId}`)}
                aria-label={one.pageId
                  ? (one.unread ? t('Discussion of {{title}} in {{channel}}, new replies', { title: one.preview, channel: one.channelName }) : t('Discussion of {{title}} in {{channel}}', { title: one.preview, channel: one.channelName }))
                  : one.unread ? t('Thread in {{channel}} started by {{name}}, new replies', { channel: `#${one.channelName}`, name: one.starter?.name ?? t('Deleted User') })
                    : t('Thread in {{channel}} started by {{name}}', { channel: `#${one.channelName}`, name: one.starter?.name ?? t('Deleted User') })}
                className="glow mb-2 block w-full rounded-14 border border-line bg-surface p-3.5 text-left hover:bg-hover">
                <span className="flex items-center gap-2 text-xs text-muted">
                  <span className="font-semibold">{one.pageId ? one.channelName : `#${one.channelName}`}</span>·<span>{t(known(FOLLOW_WHY, one.why, FOLLOW_WHY.chose))}</span>
                  <span className="flex-1" />
                  {one.unread && <span className="rounded-pill bg-accent px-2 py-0.5 text-[11px] font-semibold text-on-accent">{t('New')}</span>}
                </span>
                {one.pageId ? (
                  <span className="mt-2 block text-sm"><span className="font-semibold">{one.preview}</span><span className="text-muted"> · {t('a page’s discussion')}</span></span>
                ) : (
                  <>
                    <span className="mt-2 block text-sm font-semibold">{one.starter?.name ?? t('Deleted User')}</span>
                    <span className="mt-0.5 line-clamp-2 block text-sm leading-normal">{one.preview || t('This message was deleted.')}</span>
                  </>
                )}
                <span className={`mt-2 block text-[13px] ${one.unread ? 'font-semibold text-ink' : 'text-muted'}`}>
                  {t('{{count}} replies', { count: one.replyCount, defaultValue_one: '{{count}} reply' })}{one.lastReplier && ` · ${t('{{name}} {{time}}', { context: 'lastReply', name: one.lastReplier, time: timeAgo(one.lastReplyAt) })}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {threads?.length === 0 && <EmptyState compact className="mx-1 mt-1" title={t('No threads yet')}>{t('Start one, or reply in one, and it shows up here.')}</EmptyState>}
        {!!threads?.length && <p className="mx-1 mt-3 text-[13px] leading-normal text-muted">{t('You follow threads you start or reply in, and any you follow by hand. Unfollow one to stop its notifications.')}</p>}
      </div>
    </aside>
  )
}
