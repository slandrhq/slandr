import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessageBones } from '../ui/Bones'
import { threadKey, useMessageStore } from '../../stores/messageStore'
import { MessageList } from './MessageList'
import { ResizeHandle, usePanelColumn } from '../layout/Resizable'
import { PanelClose, PanelRow, useSidePanel } from '../layout/SidePanel'
import { Composer } from './Composer'
import { useDesktop } from '../../lib/media'
import { Permissions } from '@slandr/shared'
import { useChannelCan, useLooksOnly, useServerStore } from '../../stores/serverStore'
import { onReturn } from '../../lib/socket'
import { CallBanner } from '../voice/CallBanner'
import { inOpenMenu } from '../layout/useMenu'

/**
 * The Thread panel (3.2): the message a thread hangs off, its replies and a
 * reply box, on the right of the channel. While it's open its replies count
 * as seen.
 */
export function ThreadPanel({ serverId, channelId, channelName, parentId, onClose, onCloseColumn, focusId, onFocused, page }: {
  serverId: string
  channelId: string
  channelName: string
  parentId: string
  onClose: () => void
  // The ›, where it does more than put this panel away: in a channel it closes the column, Members with it (Channel.tsx). Escape is still onClose.
  onCloseColumn?: () => void
  // A page's discussion (0.7.4): titled by the page, without its hidden root message
  page?: { title: string }
  // A reply to bring into view (an opened search result)
  focusId?: string | null
  onFocused?: (found: boolean) => void
}) {
  const { t } = useTranslation()
  // Threads and pins share a width.
  const column = usePanelColumn('detail', 400, 320, 640)
  const side = useSidePanel(column.width)
  const loadThread = useMessageStore((s) => s.loadThread)
  const setOpenThread = useMessageStore((s) => s.setOpenThread)
  const markThreadSeen = useMessageStore((s) => s.markThreadSeen)
  // Not drawn while only a gallery viewer's newest replies are loaded (0.10.2): the whole thread is on its way
  const parent = useMessageStore((s) => ((s.threadEarlier[parentId] ?? 0) > 0 ? undefined : s.threadParents[parentId]))
  const replyCount = useMessageStore((s) => (s.messages[threadKey(parentId)] ?? []).length)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  // Replying in a thread is its own permission (0.9.11); a page's discussion stays under Send messages
  const canReply = useChannelCan(serverId, channelId, Permissions.SEND_IN_THREADS)

  useEffect(() => {
    setOpenThread({ serverId, channelId, parentId })
    loadThread(serverId, channelId, parentId).catch(() => onClose())
    // Replies sent while the connection was down (0.7.6: nothing replays them).
    const stop = onReturn(() => void loadThread(serverId, channelId, parentId).catch(() => {}))
    return () => {
      stop()
      setOpenThread(null)
    }
  }, [serverId, channelId, parentId, loadThread, setOpenThread, onClose])
  // Reading it as it goes.
  useEffect(() => { markThreadSeen(serverId, channelId, parentId) }, [serverId, channelId, parentId, replyCount, markThreadSeen])
  useEffect(() => {
    // (not an Escape that closes a menu open over it, its row's More: that one closes the menu alone)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !inOpenMenu(e) && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  // Opened from "Reply in thread" (or from the keyboard), the keyboard goes to the reply field once it is drawn (K08).
  // (The tool's label in the language it is drawn in: MessageTools' t('Reply in thread'))
  // Read while drawing, before the panel takes the keyboard itself. Not on a phone, where a field would raise the keyboard unasked.
  const [toReply] = useState(() => { const a = document.activeElement; return a instanceof HTMLElement && a !== document.body && (a.getAttribute('aria-label') === t('Reply in thread') || a.matches(':focus-visible')) })
  const desktop = useDesktop()
  const ready = !!parent && !parent.deleted && !parent.repliesLocked && (!!page || canReply)
  useEffect(() => {
    if (!toReply || !desktop || !ready) return
    const id = requestAnimationFrame(() => side.ref.current?.querySelector<HTMLElement>('form textarea')?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(id)
  }, [toReply, desktop, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // Where it is the whole page (below the floating width) it wears a theme's feed holes as the chat window does (index.css)
    <aside ref={side.ref} tabIndex={-1} aria-label={page ? t('Discussion of {{title}}', { title: page.title }) : t('Thread')} data-thread-panel="" data-feed-page={side.floating ? undefined : ''} style={column.style} className={`texture-column flex w-full shrink-0 flex-col border-l border-line bg-aside max-lg:fixed max-lg:inset-0 max-lg:z-40 lg:absolute lg:inset-y-0 lg:right-0 lg:w-[var(--column-w)] lg:max-w-full lg:outline-none ${side.floating ? 'side-float animate-side' : 'animate-panel'}`}>
      <ResizeHandle column={column} edge="left" label={t('Resize the thread panel')} from="lg" />
      <div className="side-head flex h-[88px] shrink-0 items-center gap-2 border-b border-line pl-6 pr-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-semibold">{page ? t('Discussion') : t('Thread')}</h2>
          <p className="truncate text-[13px] text-muted">{page ? `${page.title} · #${channelName}` : `#${channelName}`}</p>
        </div>
        <FollowButton serverId={serverId} channelId={channelId} parentId={parentId} />
        <PanelClose label={page ? t('Close the discussion') : t('Close thread')} floating={side.floating} onClick={onCloseColumn ?? onClose} />
      </div>
      {side.floating && <PanelRow />}
      <CallBanner />
      <FollowNote parentId={parentId} serverName={serverName} />
      {parent ? (
        <>
          <MessageList serverId={serverId} channelId={channelId} channelName={channelName} threadId={parentId} focusId={focusId} onFocused={onFocused} hideParent={!!page} />
          {parent.repliesLocked ? (
            <p className="mx-4 mb-5 mt-2 rounded-14 border border-line bg-surface px-4 py-3.5 text-sm text-muted md:mx-9">
              {t('Replies are turned off for this pinned message.')}
            </p>
          ) : !page && !canReply ? (
            <p className="mx-4 mb-5 mt-2 rounded-14 border border-line bg-surface px-4 py-3.5 text-sm text-muted md:mx-9">
              {t('Your roles in {{channel}} don’t include Send messages in threads.', { channel: `#${channelName}` })}
            </p>
          ) : !parent.deleted && <Composer serverId={serverId} channelId={channelId} channelName={channelName} disabled={false} parentId={parentId} />}
        </>
      ) : (
        <MessageBones label={t('Loading the thread')} top />
      )}
    </aside>
  )
}

const bell = <path d="M12 4a5 5 0 0 0-5 5v3.5c0 .8-.3 1.6-.9 2.1L4.5 16h15l-1.6-1.4c-.6-.5-.9-1.3-.9-2.1V9a5 5 0 0 0-5-5zM9.5 19a2.5 2.5 0 0 0 5 0" />

/** Follow or unfollow a thread (3.23): Following means its replies notify you. */
export function FollowButton({ serverId, channelId, parentId }: { serverId: string; channelId: string; parentId: string }) {
  const { t } = useTranslation()
  const state = useMessageStore((s) => s.threadFollow[parentId])
  const follow = useMessageStore((s) => s.follow)
  // An instance Admin looking in read-only follows nothing: a thread's followers are told of its replies
  const looksOnly = useLooksOnly(serverId)
  if (!state || looksOnly) return null
  const on = state.following
  return (
    <button aria-pressed={on} onClick={() => void follow(serverId, channelId, parentId, !on).catch(() => {})}
      title={on ? t('Unfollow: no notifications for new replies') : t('Follow: get notified of new replies')}
      className={`flex h-11 shrink-0 items-center gap-1.5 rounded-pill border px-3.5 text-sm font-semibold md:h-10 ${on ? 'border-accent-soft bg-accent-soft text-accent-ink' : 'border-edge hover:bg-hover'}`}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{bell}{!on && <path d="M4 4l16 16" />}</svg>
      {on ? t('Following') : t('Follow')}
    </button>
  )
}

/** Why you follow it, or what not following means. */
function FollowNote({ parentId, serverName }: { parentId: string; serverName?: string }) {
  const { t } = useTranslation()
  const state = useMessageStore((s) => s.threadFollow[parentId])
  if (!state) return null
  const text = !state.following
    ? t('Not following. New replies won’t notify you, unless someone mentions you.')
    : state.why === 'took part'
      ? (serverName
        ? t('You took part, so you follow this thread. New replies notify you as your {{server}} setting says.', { server: serverName })
        : t('You took part, so you follow this thread. New replies notify you as your setting for this server says.'))
      : serverName
        ? t('You follow this thread. New replies notify you as your {{server}} setting says.', { server: serverName })
        : t('You follow this thread. New replies notify you as your setting for this server says.')
  return <p role="status" className="shrink-0 border-b border-line bg-hover/60 px-6 py-2.5 text-[13px] text-muted">{text}</p>
}
