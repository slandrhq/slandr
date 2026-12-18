import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Permissions, markdownToPlain } from '@slandr/shared'
import { api } from '../../lib/api'
import { plainText } from '../../lib/mentions'
import type { PinnedMessage } from '../../lib/types'
import { useMessageStore } from '../../stores/messageStore'

import { useCan, useServerStore } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import { peopleIn, setPinned } from './MessageList'
import { useMembers } from '../../lib/people'
import { ResizeHandle, usePanelColumn } from '../layout/Resizable'
import { PanelClose, PanelRow, useSidePanel } from '../layout/SidePanel'
import { Switch } from '../ui/Switch'
import { reachSmallEdged } from '../ui/Modal'
import { EmptyState } from '../ui/EmptyState'
import { BoneRows, Bones, useSettle } from '../ui/Bones'
import { CallBanner } from '../voice/CallBanner'
import { shortDateTime, useTimeZone } from '../../lib/clock'
import { inOpenMenu } from '../layout/useMenu'

const when = shortDateTime

/**
 * The Pinned panel (3.1): a channel's pinned messages, most recently pinned
 * first. Opening one brings it into view in the channel; those who can pin
 * turn its replies on or off, or unpin it.
 */
export function PinnedPanel({ serverId, channelId, channelName, onClose, onCloseColumn, onOpen }: {
  serverId: string
  channelId: string
  channelName: string
  onClose: () => void
  // The ›, where it does more than put this panel away: in a channel it closes the column, Members with it (Channel.tsx). Escape is still onClose.
  onCloseColumn?: () => void
  onOpen: (messageId: string) => void
}) {
  const { t } = useTranslation()
  // Its times follow the time zone when it moves while the panel is open (0.9.18)
  useTimeZone()
  // Threads and pins share a width.
  const column = usePanelColumn('detail', 400, 320, 640)
  const side = useSidePanel(column.width)
  const [pins, setPins] = useState<PinnedMessage[] | null>(null)
  const [error, setError] = useState('')
  const settling = useSettle(pins !== null)
  // Reloads whenever a pin (or a pinned message) changes.
  const version = useMessageStore((s) => s.pinsVersion[channelId] ?? 0)
  // The authors and people mentioned, from the people cache (0.9.0)
  const peopleIds = useMemo(() => peopleIn(pins ?? []), [pins])
  const memberById = useMembers(serverId, peopleIds)
  const moderatesHere = useServerStore((s) => !!s.channels[serverId]?.find((c) => c.id === channelId)?.moderator)
  const canPin = useCan(serverId, Permissions.PIN_MESSAGES) || moderatesHere

  useEffect(() => {
    let current = true
    api.get<{ pins: PinnedMessage[] }>(`/api/servers/${serverId}/channels/${channelId}/pins`)
      .then((r) => current && setPins(r.pins))
      .catch(() => current && setPins([]))
    return () => { current = false }
  }, [serverId, channelId, version])
  useEffect(() => {
    // (not an Escape that closes a menu open over it, its row's More: that one closes the menu alone)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !inOpenMenu(e) && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const change = (p: PinnedMessage, pin: boolean, allowReplies?: boolean) => {
    setError('')
    setPinned(serverId, channelId, p.id, pin, allowReplies).catch(() => setError(t('Could not change the pin.')))
  }

  return (
    <aside ref={side.ref} tabIndex={-1} aria-label={t('Pinned messages')} style={column.style} className={`texture-column flex w-full shrink-0 flex-col border-l border-line bg-aside max-lg:fixed max-lg:inset-0 max-lg:z-40 lg:absolute lg:inset-y-0 lg:right-0 lg:w-[var(--column-w)] lg:max-w-full lg:outline-none ${side.floating ? 'side-float animate-side' : 'animate-panel'}`}>
      <ResizeHandle column={column} edge="left" label={t('Resize the pinned messages panel')} from="lg" />
      <div className="side-head flex h-[88px] shrink-0 items-center gap-2 border-b border-line pl-6 pr-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-semibold">{t('Pinned', { context: 'panel' })}</h2>
          <p className="truncate text-[13px] text-muted">#{channelName}</p>
        </div>
        <PanelClose label={t('Close pinned messages')} floating={side.floating} onClick={onCloseColumn ?? onClose} />
      </div>
      {side.floating && <PanelRow />}
      <CallBanner />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
        {pins === null ? (
          <Bones label={t('Loading pinned messages')}>
            <div className="space-y-2.5"><BoneRows rows={3} row={`${canPin ? 'h-[144px]' : 'h-[95px]'} items-start gap-3 rounded-14 border border-line bg-surface p-3.5`} /></div>
          </Bones>
        ) : pins.length === 0 ? (
          <EmptyState compact title={t('Nothing pinned yet')}>{canPin ? t('Pin a message from its tools to keep it here.') : t('Pinned messages will show up here.')}</EmptyState>
        ) : (
          <ul className={`space-y-2.5 ${settling ? 'settle-rows' : ''}`}>
            {pins.map((p) => {
              const name = p.author?.name ?? t('Deleted User')
              // A pinned forward (0.9.11) reads as its line, then what it carries
              const carried = p.forward ? t('Forwarded from {{name}}: {{text}}', { name: p.forward.author?.name ?? (p.forward.authorName || t('Deleted User')), text: markdownToPlain(p.forward.content) }) : ''
              const text = [plainText(p.content, p.mentions, memberById), carried].filter(Boolean).join('\n')
              return (
                <li key={p.id} className="rounded-14 border border-line bg-surface">
                  <button onClick={() => onOpen(p.id)} aria-label={t('Pinned message from {{name}}: {{text}}', { name, text: text.slice(0, 80) })}
                    className="flex w-full items-start gap-3 rounded-14 p-3.5 text-left hover:bg-hover/60">
                    <Avatar id={p.authorId} name={p.author ? name : '?'} image={p.author?.image} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate text-[15px] font-semibold">{name}</span>
                        <span className="shrink-0 text-[13px] text-muted">{when(p.createdAt)}</span>
                      </span>
                      <span className="line-clamp-4 block whitespace-pre-wrap break-words text-[15px] leading-normal">{text}</span>
                      <span className="mt-1 block text-xs text-muted">
                        {p.pinnedBy ? t('Pinned by {{name}}', { name: p.pinnedBy.name }) : t('Pinned')}
                        {p.replyCount > 0 && ` · ${t('{{count}} replies', { count: p.replyCount, defaultValue_one: '{{count}} reply' })}`}
                        {p.repliesLocked && ` · ${t('Replies off')}`}
                      </span>
                    </span>
                  </button>
                  {canPin && (
                    <div className="flex items-center gap-3 border-t border-line px-3.5 py-2">
                      <span className="flex-1 text-[13px] font-medium" id={`replies-${p.id}`}>{t('Allow replies')}</span>
                      <Switch small labelledBy={`replies-${p.id}`} on={!p.repliesLocked} onChange={(allow) => change(p, true, allow)} />
                      <button onClick={() => change(p, false)} aria-label={t('Unpin message from {{name}}', { name })}
                        className={`${reachSmallEdged} h-8 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Unpin')}</button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </aside>
  )
}
