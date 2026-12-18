import { useContextMenu } from '../ui/ContextMenu'
import { PersonMenu } from '../people/PersonMenu'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../../lib/api'
import { useDmStore } from '../../stores/dmStore'
import { useFriendStore, useIncomingCount, type Friend, type PersonAt } from '../../stores/friendStore'
import { presenceLine, usePresence, usePresenceStore } from '../../stores/presenceStore'
import { Avatar } from '../ui/Avatar'
import { SpeakerIcon } from '../voice/icons'
import { useFriendCall, useLiveCalls, type LiveCall } from './calls'
import { Card, action, actionWords, plus, row } from './Card'
import { useHomeDialog } from './dialogs'

export const FRIEND_ROWS = 4
export const FRIENDS_EMPTY = tk('No friends yet. Send someone your friend link, or add them from their profile card.')

function FriendLine({ friend, calls, onError }: { friend: Friend; calls: LiveCall[] | null; onError: (m: string) => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const openDm = useDmStore((s) => s.open)
  const p = usePresence(friend.id, friend)
  // In a call in a server you share (0.9.14, decision 2): the call is their line, with the green speaker; the row
  // still opens a message, and Join stays on Live now
  const call = useFriendCall(friend.id, calls)
  // Their menu on a right click or a long press (0.9.18, board 18.30)
  const person = useContextMenu<null>()
  const message = async () => {
    try { navigate(`/dms/${await openDm(friend.id)}`) } catch (err) { onError(err instanceof ApiError ? err.message : t('Could not open that conversation.')) }
  }
  return (
    <>
    <button onClick={() => void message()} aria-label={t('Message {{name}}', { name: friend.name })} className={`${row} w-full text-left`} {...person.bind(null)}>
      <Avatar id={friend.id} name={friend.name} image={friend.image} size={40} online={p.status !== 'offline'} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{friend.name}</span>
        {call
          ? <span className="flex min-w-0 items-center gap-1 text-[13px] text-ok"><SpeakerIcon size={13} /><span className="truncate">{call.line}</span></span>
          // In a call in a DM or a group (0.9.18): that they are, never with whom
          : friend.inCall && p.status !== 'offline'
            ? <span className="flex min-w-0 items-center gap-1 text-[13px] text-ok"><SpeakerIcon size={13} /><span className="truncate">{t('In a call')}</span></span>
            : <span className="block truncate text-[13px] text-muted">{presenceLine(p)}</span>}
      </span>
    </button>
    {person.menu && <PersonMenu person={{ id: friend.id, name: friend.name, image: friend.image }} serverId={null} at={person.menu.at} sheet={person.menu.sheet} onClose={person.close} />}
    </>
  )
}

function RequestLine({ p, onError }: { p: PersonAt; onError: (m: string) => void }) {
  const { t } = useTranslation()
  const accept = useFriendStore((s) => s.accept)
  const [busy, setBusy] = useState(false)
  return (
    <div className={`${row} hover:bg-transparent`}>
      <Avatar id={p.id} name={p.name} image={p.image} size={40} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-bold">{p.name}</span>
        <span className="block truncate text-[13px] text-muted">{p.sharedServer ? t('Wants to be friends · in {{server}} with you', { server: p.sharedServer }) : t('Wants to be friends')}</span>
      </span>
      <button disabled={busy} onClick={() => { setBusy(true); accept(p.id).catch((err) => onError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))).finally(() => setBusy(false)) }}
        aria-label={t('Accept {{name}}', { name: p.name })} className="flex h-11 shrink-0 items-center rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-dark md:h-9">{t('Accept')}</button>
    </div>
  )
}

/**
 * Friends: up to two requests to you first (Accept in the row), then friends
 * who are online (all of them when nobody is), four rows in all; "1 request ·
 * 3 online" beside the title, Add friend, "All 3 friends · 1 sent" to the page.
 */
export function FriendsCard() {
  const { t } = useTranslation()
  const data = useFriendStore((s) => s.data)
  const people = usePresenceStore((s) => s.people)
  const incoming = useIncomingCount()
  const open = useHomeDialog((s) => s.open)
  const calls = useLiveCalls()
  const [error, setError] = useState('')
  const online = (data?.friends ?? []).filter((f) => (people[f.id]?.status ?? f.status) !== 'offline')
  const hasPeople = !!data && (data.friends.length > 0 || data.incoming.length > 0 || data.outgoing.length > 0)
  const requests = data?.incoming.slice(0, 2) ?? []
  const friends = (online.length ? online : data?.friends ?? []).slice(0, Math.max(0, FRIEND_ROWS - requests.length))
  return (
    <Card id="friends" title={t('Friends')} count={hasPeople ? [incoming ? t('{{count}} requests', { count: incoming, defaultValue_one: '{{count}} request' }) : '', t('{{count}} online', { count: online.length })].filter(Boolean).join(' · ') : undefined}
      act={<button onClick={() => open('friend')} aria-label={t('Add a friend')} className={action}>{plus}<span className={actionWords}>{t('Add friend')}</span></button>}
      loading={!data} loadingLabel={t('Loading friends')} rows={3}
      empty={data && !hasPeople ? t(FRIENDS_EMPTY) : null}
      more={hasPeople ? { to: '/friends', label: `${t('All {{count}} friends', { count: data!.friends.length, defaultValue_one: 'All {{count}} friend' })}${data!.outgoing.length ? ` · ${t('{{count}} sent', { count: data!.outgoing.length })}` : ''}` } : null}>
      {error && <p role="alert" className="border-t border-line px-4 py-2 text-sm text-danger md:px-5">{error}</p>}
      <ul>
        {requests.map((p) => <li key={p.id}><RequestLine p={p} onError={setError} /></li>)}
        {friends.map((f) => <li key={f.id}><FriendLine friend={f} calls={calls} onError={setError} /></li>)}
        {data && data.friends.length === 0 && requests.length === 0 && <li className="border-t border-line px-4 py-4 text-sm text-muted md:px-5">{t('{{count}} requests sent, not answered yet.', { count: data.outgoing.length, defaultValue_one: '{{count}} request sent, not answered yet.' })}</li>}
      </ul>
    </Card>
  )
}
