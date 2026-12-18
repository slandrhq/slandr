import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { Link } from 'react-router-dom'
import { inBackground } from '../../lib/api'
import type { FollowedThread } from '../../lib/types'
import { useFollowedThreadsStore } from '../../stores/followedThreadsStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Card, dot, row, when } from './Card'

export const THREAD_ROWS = 3
export const THREADS_EMPTY = tk('Threads you start, reply in or follow show here when they have new replies.')

/** One thread: the server's tile, the first message's words, "<server> · #<channel> · 2 new replies | Ines replied · when", the dot when unread. */
// (0.9.20: its prop was `t`, the translate function's name)
export function ThreadRow({ thread }: { thread: FollowedThread }) {
  const { t } = useTranslation()
  const server = useServerStore((s) => s.servers.find((x) => x.id === thread.serverId))
  const replies = thread.unread && thread.newReplies > 0 ? t('{{count}} new replies', { count: thread.newReplies, defaultValue_one: '{{count}} new reply' })
    : thread.lastReplier ? t('{{name}} replied', { name: thread.lastReplier.split(' ')[0] }) : t('{{count}} replies', { count: thread.replyCount, defaultValue_one: '{{count}} reply' })
  return (
    <Link to={`/channels/${thread.serverId}/${thread.channelId}?${thread.pageId ? `page=${thread.pageId}&` : ''}thread=${thread.parentId}`} className={row}>
      {server ? <ServerTile server={server} current={false} size={40} /> : <span className="h-10 w-10 shrink-0 rounded-[var(--corner-avatar,32%)] bg-track" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[15px] ${thread.unread ? 'font-bold' : 'font-semibold'}`}>{thread.preview || t('A deleted message')}</span>
        <span className={`block truncate text-[13px] ${thread.unread ? 'font-semibold text-ink' : 'text-muted'}`}>{thread.serverName} · {`#${thread.channelName}`} · {replies} · {when(thread.lastReplyAt)}</span>
      </span>
      {thread.unread && dot}
    </Link>
  )
}

/** Whether Threads you follow has something to show (its `useShowing`): a thread with news. Asked for while it's wanted. */
export function useThreadsShowing(wanted: boolean) {
  const home = useFollowedThreadsStore((s) => s.home)
  const loadHome = useFollowedThreadsStore((s) => s.loadHome)
  useEffect(() => { if (wanted) inBackground(loadHome(THREAD_ROWS)) }, [wanted, loadHome])
  return !!home && home.unread > 0
}

/**
 * Threads you follow: only while one has news; three rows, those with news
 * first (read ones fill the three), "2 with news" beside the title, "All 9
 * threads you follow" to the page. It appears with its answer: no bones.
 */
export function ThreadsCard() {
  const { t } = useTranslation()
  // Asked for by its useShowing
  const home = useFollowedThreadsStore((s) => s.home)
  if (!home || home.unread === 0) return null
  return (
    <Card id="threads" title={t('Threads you follow')} count={t('{{count}} with news', { count: home.unread })}
      more={home.total > THREAD_ROWS ? { to: '/threads', label: t('All {{count}} threads you follow', { count: home.total }) } : null}>
      <ul>{home.threads.slice(0, THREAD_ROWS).map((one) => <li key={one.parentId}><ThreadRow thread={one} /></li>)}</ul>
    </Card>
  )
}
