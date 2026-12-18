import { markdownToPlain } from '@slandr/shared'
import { useEffect, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { useListedDms, waitsForYou, type DmConversation, type DmGroup } from '../../stores/dmStore'
import { eventText, groupTitle } from '../../lib/groups'
import { Avatar } from '../ui/Avatar'
import { BotTag } from '../ui/BotTag'
import { NewMessageDialog } from '../dialogs/NewMessageDialog'
import { ResizeHandle, useListColumn } from '../layout/Resizable'
import { AccountMenu } from '../layout/ChannelSidebar'
import { VoiceBar } from '../voice/VoiceSidebar'
import { useBreathe } from '../../lib/moments'
import { mutedNow } from '../../stores/notifyStore'
import { useContextMenu } from '../ui/ContextMenu'
import { ConversationMenu } from './ConversationMenu'
import { clockTime, labelList, shortDate, useTimeZone, weekdayShort } from '../../lib/clock'
import { useDmCallStore } from '../../stores/dmCallStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { PhoneIcon } from '../voice/icons'

/**
 * A call running in the conversation (0.9.18, board 18.21), in its row's preview: "In a call · 4 min", "In a call ·
 * you're in it", a group's "In a call · 3 people". Null with no call. Its line, and the same words as its row's label
 * says them after the name ("in a call · 3 people"; 0.9.20: each its own message, never lowercased).
 */
function useCallPreview(channelId: string, group: boolean): { line: string; label: string } | null {
  const { t } = useTranslation()
  const call = useDmCallStore((s) => s.calls[channelId])
  const people = useVoiceStore((s) => s.participants[channelId]?.length ?? 0)
  const mine = useVoiceStore((s) => s.connection?.channelId === channelId)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!call) return
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(tick)
  }, [call])
  if (!call) return null
  if (mine) return { line: t('In a call · you’re in it'), label: t('in a call · you’re in it') }
  if (group) {
    return {
      line: t('In a call · {{count}} people', { count: people, defaultValue_one: 'In a call · {{count}} person' }),
      label: t('in a call · {{count}} people', { count: people, defaultValue_one: 'in a call · {{count}} person' }),
    }
  }
  const mins = Math.max(0, Math.floor((now - new Date(call.startedAt).getTime()) / 60_000))
  return mins < 1
    ? { line: t('In a call · just now'), label: t('in a call · just now') }
    : { line: t('In a call · {{count}} min', { count: mins }), label: t('in a call · {{count}} min', { count: mins }) }
}

function when(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return clockTime(d)
  if (days === 1) return i18n.t('Yesterday')
  if (days < 7) return weekdayShort(d)
  return shortDate(d)
}

/** A group's picture (2.8): its first two people, one over the other. */
export function GroupAvatar({ group, size }: { group: DmGroup; size: number }) {
  const [a, b] = group.people
  const small = Math.round(size * 0.68)
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {a && <span className="absolute left-0 top-0"><Avatar id={a.id} name={a.name} image={a.image} size={small} /></span>}
      {b && <span className="absolute bottom-0 right-0 flex rounded-avatar ring-2 ring-surface"><Avatar id={b.id} name={b.name} image={b.image} size={small} /></span>}
    </span>
  )
}

/** One conversation (2.1, 2.3, 2.8): who (a person with their presence, or a group), the last message ("You: …"), when, unread. */
export function DmRow({ conversation: c, me, large }: { conversation: DmConversation; me: string; large?: boolean }) {
  // A large row (Home's) draws when the conversation was last written in: drawn again if the browser's time zone moves (lib/clock)
  useTimeZone()
  const { t } = useTranslation()
  // Unread, unless you muted it (0.9.18): a muted conversation keeps its dot off, as a muted server does
  const unread = waitsForYou(c)
  const dot = useBreathe()(c.channelId, unread)
  // Muted (0.9.18): a small crossed bell before where the dot would be (PartDM's rows)
  const muted = mutedNow(c.mutedUntil)
  // Its menu on a right click, or a long press on a phone (0.9.18, board 18.31)
  const menu = useContextMenu<null>()
  const title = c.group ? groupTitle(c.group) : c.person?.name ?? ''
  const callLine = useCallPreview(c.channelId, !!c.group)
  const people = new Map((c.group?.people ?? []).map((p) => [p.id, p]))
  // A group's person by their first name; null for someone it doesn't know (their sentences say "Someone", whole)
  const firstName = (id: string | null) => (id && people.get(id)?.name.split(' ')[0]) || null
  const text = c.lastContent === null ? null : c.lastContent === '' ? (c.lastEvent ? null : t('📎 A file')) : markdownToPlain(c.lastContent).replace(/\s+/g, ' ')
  const authorName = !c.lastAuthorId ? null : c.lastAuthorId === me ? '' : c.person && c.lastAuthorId === c.person.id ? c.person.name.split(' ')[0] : firstName(c.lastAuthorId)
  const groupAuthor = firstName(c.lastAuthorId)
  const preview = c.lastEncrypted && !c.lastEvent ? t('Encrypted message')
    : c.lastContent === null ? t('No messages yet')
    : c.lastEvent ? eventText(c.lastEvent, c.lastAuthorId && authorName !== null ? { id: c.lastAuthorId, name: authorName } : null, me, people, c.group ? undefined : c.person?.name.split(' ')[0])
    : c.group ? (c.lastAuthorId === me ? t('You: {{text}}', { text }) : groupAuthor ? t('{{name}}: {{text}}', { name: groupAuthor, text }) : t('Someone: {{text}}', { text }))
    : c.lastAuthorId === me ? t('You: {{text}}', { text }) : text
  return (
    <>
    <NavLink to={`/dms/${c.channelId}`} aria-label={labelList([
      c.group ? t('Group {{group}}', { group: title }) : t('Direct message with {{name}}', { name: title }),
      ...(callLine ? [callLine.label] : []), ...(muted ? [t('muted')] : []), ...(unread ? [t('unread')] : []),
    ])} {...menu.bind(null)}
      className={({ isActive }) => `flex items-center gap-3.5 no-underline [-webkit-touch-callout:none] ${large ? 'h-[72px] border-b border-line px-5 last:border-b-0 row-bar hover:bg-hover' : `mb-0.5 h-16 rounded-10 px-3 ${isActive ? 'bg-selected' : 'row-bar hover:bg-hover'}`}`}>
      {c.group ? <GroupAvatar group={c.group} size={large ? 44 : 40} />
        : c.person && <Avatar id={c.person.id} name={c.person.name} image={c.person.image} size={large ? 44 : 40} online={c.person.online} />}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`truncate text-[15px] text-ink ${unread ? 'font-bold' : 'font-semibold'}`}>{title}</span>
          {c.encryption === 'on' && (
            <svg role="img" aria-label={t('Encrypted')} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 self-center text-muted">
              <title>{t('Encrypted')}</title><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
          )}
          {c.person?.bot && <BotTag className="self-center" />}
          {large && <span className="shrink-0 text-xs text-muted">{when(c.lastAt ?? c.createdAt)}</span>}
        </span>
        {callLine
          ? <span className={`flex min-w-0 items-center gap-1 font-semibold text-ok ${large ? 'text-sm' : 'text-[13px]'}`}><span className="flex shrink-0"><PhoneIcon size={13} /></span><span className="truncate">{callLine.line}</span></span>
          : <span className={`block truncate ${large ? 'text-sm' : 'text-[13px]'} ${unread ? 'font-semibold text-ink' : 'text-muted'}`}>{preview}</span>}
      </span>
      {muted && (
        <svg role="img" aria-label={t('Muted')} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted">
          <title>{t('Muted')}</title><path d="M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l2 2H8M10 21h4M3 3l18 18" />
        </svg>
      )}
      {unread && <span ref={dot} className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
    </NavLink>
    {menu.menu && <ConversationMenu conversation={c} at={menu.menu.at} sheet={menu.menu.sheet} onClose={menu.close} />}
    </>
  )
}

/** The list beside a conversation (2.3). */
export function DmSidebarList({ me }: { me: string }) {
  const { t } = useTranslation()
  const conversations = useListedDms()
  return (
    <ul>
      {conversations?.map((c) => <li key={c.channelId}><DmRow conversation={c} me={me} /></li>)}
      {conversations?.length === 0 && <li className="px-3 py-2 text-sm text-muted">{t('No conversations yet.')}</li>}
    </ul>
  )
}

/** The conversation list as a column (2.3), with its New message button. */
export function DmSidebar({ me }: { me: string }) {
  const { t } = useTranslation()
  const [composing, setComposing] = useState(false)
  // The channel list's width and its remembered drag (0.9.13: it was 280 px against 236, and the page shifted 44 px)
  const head = useRef<HTMLDivElement>(null)
  const column = useListColumn(true, head)
  return (
    <>
      <aside aria-label={t('Direct messages')} style={column.style} className="texture-column seam relative hidden shrink-0 flex-col bg-sidebar px-3 pb-5 md:flex md:w-[var(--column-w)]">
        <ResizeHandle column={column} edge="right" label={t('Resize the conversation list')} />
        <div ref={head} className="flex h-[88px] items-center justify-between px-3">
          {/* One word (0.9.13): "Direct Messages" at 26 px broke in two lines in the 236 px column */}
          <h2 className="font-display text-[26px] font-semibold tracking-tight">{t('Messages')}</h2>
          <button aria-label={t('New message')} title={t('New message')} onClick={() => setComposing(true)}
            className="-mr-2 flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        </div>
        <nav aria-label={t('Conversations')} className="focus-inside fade-foot min-h-0 flex-1 overflow-y-auto"><DmSidebarList me={me} /></nav>
        <VoiceBar dms />
        <AccountMenu />
      </aside>
      {composing && <NewMessageDialog onClose={() => setComposing(false)} />}
    </>
  )
}
