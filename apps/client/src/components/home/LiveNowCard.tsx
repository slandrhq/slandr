import { useEffect, useMemo, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import type { VoiceParticipant } from '@slandr/shared'
import { useDmCallStore } from '../../stores/dmCallStore'
import { useDmStore, type DmConversation } from '../../stores/dmStore'
import { groupTitle } from '../../lib/groups'
import { andList } from '../../lib/clock'
import { GroupAvatar } from '../chat/DmList'
import { useMembers } from '../../lib/people'
import { useAuthStore } from '../../stores/authStore'
import { useFriendStore } from '../../stores/friendStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Avatar } from '../ui/Avatar'
import { LiveTag } from '../voice/StageView'
import { Card, rowAction, splitLink, splitRow } from './Card'
import { useLiveCalls, type LiveCall } from './calls'
import { useShowAll } from './arrival'

export const LIVE_ROWS = 4
const FACES = 3
// People in a call are named by their first names, as the boards have them: "Priya, Jonas and 2 more"
const firstName = (name: string) => name.trim().split(/\s+/)[0]

/** "Priya, Jonas and 2 more": the first two names, then how many more; "you" first when you're in it. */
export function whoIsIn(names: string[], more: number) {
  const shown = names.slice(0, 2), rest = names.length - shown.length + more
  if (!shown.length) return i18n.t('{{count}} people', { count: rest, defaultValue_one: '{{count}} person' })
  if (rest) return shown.length === 2 ? i18n.t('{{first}}, {{second}} and {{count}} more', { first: shown[0], second: shown[1], count: rest }) : i18n.t('{{name}} and {{count}} more', { name: shown[0], count: rest })
  return andList(shown)
}

function CallRow({ call }: { call: LiveCall }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user?.id)
  const friends = useFriendStore((s) => s.data?.friends)
  const here = useVoiceStore((s) => s.connection?.channelId === call.channelId)
  const ids = call.people.map((p) => p.userId)
  const speakers = call.stage?.speakers ?? []
  const members = useMembers(call.server.id, [...new Set([...ids, ...speakers])])
  // You among the names: "you, Priya and 2 more"
  const nameOf = (id: string) => {
    if (id === me) return t('you', { context: 'list' })
    const n = members.get(id)?.name ?? friends?.find((f) => f.id === id)?.name
    return n && firstName(n)
  }
  const label = call.type === 'stage' ? call.name : `#${call.name}`
  // Friends first among the names, you before everyone
  const order = [...ids].sort((a, b) => Number(b === me) - Number(a === me) || Number(!!friends?.some((f) => f.id === b)) - Number(!!friends?.some((f) => f.id === a)))
  const known = order.map(nameOf).filter((n): n is string => !!n)
  const speaking = speakers.filter((id) => id !== me).map(nameOf).filter((n): n is string => !!n)
  const listening = call.people.filter((p) => !speakers.includes(p.userId)).length
  const sub = call.stage
    ? [call.server.name, speaking.length ? t('{{people}} speaking', { people: whoIsIn(speaking, speakers.length - speaking.length) }) : t('a stage'), t('{{count}} listening', { count: listening })].join(' · ')
    : `${call.server.name} · ${whoIsIn(known, ids.length - known.length)}`
  const go = () => {
    navigate(`/channels/${call.server.id}/${call.channelId}`)
    // 0.9.9's rule: a click opens the channel and joins; a stage's Listen joins as its audience
    if (!here) void useVoiceStore.getState().join(call.server.id, call.channelId, call.stage && !(me && speakers.includes(me)) ? { listenOnly: true } : {})
  }
  const faces = order.slice(0, FACES)
  return (
    <div className={splitRow}>
      <Link to={`/channels/${call.server.id}/${call.channelId}`} className={splitLink}>
        <ServerTile server={call.server} current={false} size={40} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{label}</span>
          <span className="block truncate text-[13px] text-muted">{sub}</span>
        </span>
      </Link>
      {!call.stage && faces.length > 0 && (
        <span role="img" aria-label={whoIsIn(known, ids.length - known.length)} className="flex shrink-0 pl-2 max-[419px]:hidden">
          {faces.map((id) => (
            <span key={id} className="-ml-2 flex rounded-avatar ring-2 ring-surface">
              <Avatar id={id} name={members.get(id)?.name ?? '?'} image={members.get(id)?.image ?? null} size={26} />
            </span>
          ))}
          {ids.length > FACES && <span className="-ml-2 flex h-[26px] min-w-[26px] items-center justify-center rounded-pill bg-selected px-1 text-[11px] font-bold text-ink-soft ring-2 ring-surface">+{ids.length - FACES}</span>}
        </span>
      )}
      {call.stage && <span className="max-[419px]:hidden"><LiveTag /></span>}
      {here
        ? <button onClick={() => void useVoiceStore.getState().leave()} aria-pressed="true" aria-label={t('You’re in {{channel}}. Leave', { channel: label })} className={rowAction('on')}>{t('You’re here')}</button>
        : <button onClick={go} aria-label={call.stage ? t('Listen to {{stage}} in {{server}}', { stage: call.name, server: call.server.name }) : t('Join {{channel}} in {{server}}', { channel: label, server: call.server.name })} className={rowAction()}>{call.stage ? t('Listen') : t('Join')}</button>}
    </div>
  )
}

/** A call in one of your conversations (0.9.18): on Live now for its people only, which are the only ones who know of it. */
interface ConversationCall { channelId: string; conversation: DmConversation; people: VoiceParticipant[]; startedAt: string; mine: boolean }

/** The calls running in your conversations, the ones you're in first, then the most people. */
export function useConversationCalls(): ConversationCall[] {
  const calls = useDmCallStore((s) => s.calls)
  const conversations = useDmStore((s) => s.conversations)
  const participants = useVoiceStore((s) => s.participants)
  const here = useVoiceStore((s) => s.connection?.channelId)
  return useMemo(() => Object.values(calls).flatMap((call) => {
    const conversation = conversations?.find((c) => c.channelId === call.channelId)
    if (!conversation) return []
    return [{ channelId: call.channelId, conversation, people: participants[call.channelId] ?? [], startedAt: call.startedAt, mine: here === call.channelId }]
  }).sort((a, b) => Number(b.mine) - Number(a.mine) || b.people.length - a.people.length), [calls, conversations, participants, here])
}

function ConversationCallRow({ call }: { call: ConversationCall }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user?.id)
  const c = call.conversation
  const title = c.group ? groupTitle(c.group) : c.person?.name ?? ''
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer) }, [])
  const mins = Math.max(0, Math.floor((now - new Date(call.startedAt).getTime()) / 60_000))
  const length = mins < 1 ? t('just now') : t('{{count}} min', { count: mins })
  // The first name of the person's own name; the stand-in whole
  const nameOf = (id: string) => {
    if (id === me) return t('you', { context: 'list' })
    const n = c.group?.people.find((p) => p.id === id)?.name ?? c.person?.name
    return n ? firstName(n) : t('Someone')
  }
  const ids = call.people.map((p) => p.userId)
  const sub = c.group ? `${whoIsIn(ids.map(nameOf), 0) || t('Starting')} · ${length}` : t('A call in your DM · {{length}}', { length })
  const go = () => { navigate(`/dms/${call.channelId}/call`); if (!call.mine) void useDmCallStore.getState().answer(call.channelId) }
  return (
    <div className={splitRow}>
      <Link to={`/dms/${call.channelId}`} className={splitLink}>
        {c.group ? <GroupAvatar group={c.group} size={40} /> : c.person && <Avatar id={c.person.id} name={c.person.name} image={c.person.image} size={40} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{title}</span>
          <span className="block truncate text-[13px] text-muted">{sub}</span>
        </span>
      </Link>
      {c.group && ids.length > 0 && (
        <span role="img" aria-label={whoIsIn(ids.map(nameOf), 0)} className="flex shrink-0 pl-2 max-[419px]:hidden">
          {ids.slice(0, FACES).map((id) => {
            const p = c.group?.people.find((x) => x.id === id)
            return <span key={id} className="-ml-2 flex rounded-avatar ring-2 ring-surface"><Avatar id={id} name={p?.name ?? '?'} image={p?.image ?? null} size={26} /></span>
          })}
        </span>
      )}
      {call.mine
        ? <button onClick={() => void useVoiceStore.getState().leave()} aria-pressed="true" aria-label={t('You’re in the call with {{name}}. Leave', { name: title })} className={rowAction('on')}>{t('You’re here')}</button>
        : <button onClick={go} aria-label={t('Join the call with {{name}}', { name: title })} className={rowAction()}>{t('Join')}</button>}
    </div>
  )
}

/** "Priya and 3 others are in a call": the headline's phrase (friends named first; you're not counted). */
export function useLiveNews(): string | null {
  const { t } = useTranslation()
  const calls = useLiveCalls()
  const me = useAuthStore((s) => s.user?.id)
  const friends = useFriendStore((s) => s.data?.friends)
  if (!calls) return null
  const people = [...new Set(calls.flatMap((c) => c.people.map((p) => p.userId)))].filter((id) => id !== me)
  if (!people.length) return null
  const friend = friends?.find((f) => people.includes(f.id))
  const others = people.length - (friend ? 1 : 0)
  if (!friend) return t('{{count}} people are in a call', { count: people.length, defaultValue_one: '{{count}} person is in a call' })
  return others ? t('{{name}} and {{count}} others are in a call', { name: firstName(friend.name), count: others, defaultValue_one: '{{name}} and {{count}} other are in a call' })
    : t('{{name}} is in a call', { name: firstName(friend.name) })
}

/** Whether Live now has something to show (its `useShowing`): a call, a conversation's too (0.9.18). Home asks for the calls whatever the card's state (the Friends card shows them too). */
export function useLiveShowing() {
  const servers = !!useLiveCalls()?.length
  const conversations = useConversationCalls().length > 0
  return servers || conversations
}

/**
 * Live now (0.9.14, board 16.3): the voice channels with someone in them and the stages that are live, in your
 * servers, in channels you can see; friends' calls first, then the most people. Join opens the channel and joins;
 * a stage's Listen joins as audience; your own call says "You're here". Four rows, then the rest in place. Only
 * while there is one.
 */
export function LiveNowCard() {
  const { t } = useTranslation()
  // Home asks for the calls (pages/Home.tsx), whether or not this card is drawn: the Friends card shows them too
  const serverCalls = useLiveCalls()
  // Calls in your conversations first (0.9.18, board 18.21's sixth state): only their people see them
  const conversationCalls = useConversationCalls()
  const [all, setAll] = useShowAll('live')
  if (!serverCalls?.length && !conversationCalls.length) return null
  const calls = serverCalls ?? []
  const rows = [...conversationCalls.map((c) => ({ key: c.channelId, row: <ConversationCallRow call={c} /> })), ...calls.map((c) => ({ key: c.channelId, row: <CallRow call={c} /> }))]
  const voices = calls.filter((c) => !c.stage).length + conversationCalls.length, stages = calls.length + conversationCalls.length - voices
  const shown = all ? rows : rows.slice(0, LIVE_ROWS)
  return (
    <Card id="live" title={t('Live now')} count={[voices ? t('{{count}} calls', { count: voices, defaultValue_one: '{{count}} call' }) : '', stages ? t('{{count}} stages', { count: stages, defaultValue_one: '{{count}} stage' }) : ''].filter(Boolean).join(' · ')}
      more={rows.length > LIVE_ROWS ? { onClick: () => setAll(!all), expanded: all, label: all ? t('Show fewer') : t('Show {{count}} more', { count: rows.length - LIVE_ROWS }) } : null}>
      <ul>{shown.map((r) => <li key={r.key}>{r.row}</li>)}</ul>
    </Card>
  )
}
