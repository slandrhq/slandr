import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { Link } from 'react-router-dom'
import { inBackground } from '../../lib/api'
import type { UnreadMention } from '../../lib/types'
import { useMentionsStore } from '../../stores/mentionsStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Card, dot, row, when } from './Card'

export const MENTION_ROWS = 3
export const MENTIONS_EMPTY = tk('Nobody has mentioned you since you were here.')

/** How many unread messages mention you, across the servers you're in: the rail's sum (serverStore, kept right live). */
export const useMentionSum = () => useServerStore((s) => s.servers.reduce((n, x) => n + (x.adminView ? 0 : x.mentions ?? 0), 0))

/**
 * The number Home says, in its headline and beside the card: the list's own total once the list is in, the
 * servers' sum until then. The sum only changes when your servers are asked for again, so after a channel is
 * read it still counts that channel's mentions for a moment; the list drops them as the channel is read.
 */
export function useMentionCount() {
  const sum = useMentionSum()
  const list = useMentionsStore((s) => s.list)
  const total = useMentionsStore((s) => s.total)
  return list ? total : sum
}

/** One mention: the server's tile, "<server> · #<channel>", when, "<who>: <preview>", the dot; opens the message. */
export function MentionRow({ m }: { m: UnreadMention }) {
  const { t } = useTranslation()
  const server = useServerStore((s) => s.servers.find((x) => x.id === m.serverId))
  return (
    <Link to={`/channels/${m.serverId}/${m.channelId}?message=${m.messageId}`} className={row}>
      {server ? <ServerTile server={server} current={false} size={40} /> : <span className="h-10 w-10 shrink-0 rounded-[var(--corner-avatar,32%)] bg-track" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-[15px] font-bold">{m.serverName} · {`#${m.channelName}`}</span>
          <span className="shrink-0 text-xs text-muted">{when(m.createdAt)}</span>
        </span>
        <span className="block truncate text-sm font-semibold text-ink">{m.preview
          ? m.author?.name ? t('{{name}}: {{preview}}', { name: m.author.name, preview: m.preview }) : t('Someone: {{preview}}', { preview: m.preview })
          : m.author?.name ? t('{{name}} mentioned you', { name: m.author.name }) : t('Someone mentioned you')}</span>
      </span>
      {dot}
    </Link>
  )
}

/** Whether Mentions has something to show (its `useShowing`): the list's rows once it's in, the servers' sum until then. Asked for while it's wanted. */
export function useMentionsShowing(wanted: boolean) {
  const sum = useMentionSum()
  const list = useMentionsStore((s) => s.list)
  const load = useMentionsStore((s) => s.load)
  useEffect(() => { if (wanted) inBackground(load(MENTION_ROWS)) }, [wanted, load])
  return list ? list.length > 0 : sum > 0
}

/**
 * Mentions: only while there are some (the servers' sum, or a row in the
 * list); three rows, the total beside the title, "All 7 mentions" to the
 * page. Its bones show while the sum says there are some and the list is
 * not in yet.
 */
export function MentionsCard() {
  const { t } = useTranslation()
  const sum = useMentionSum()
  const count = useMentionCount()
  const list = useMentionsStore((s) => s.list)
  const total = useMentionsStore((s) => s.total)
  // Asked for by its useShowing. Its bones while the servers say there are some and the list is not in; once it is in, the list decides
  if (list ? list.length === 0 : sum === 0) return null
  return (
    <Card id="mentions" title={t('Mentions')} count={count ? String(count) : undefined}
      loading={!list} loadingLabel={t('Loading mentions')} rows={Math.min(MENTION_ROWS, Math.max(1, sum))}
      more={list && total > MENTION_ROWS ? { to: '/mentions', label: t('All {{count}} mentions', { count: total }) } : null}>
      <ul>{list?.slice(0, MENTION_ROWS).map((m) => <li key={m.messageId}><MentionRow m={m} /></li>)}</ul>
    </Card>
  )
}
