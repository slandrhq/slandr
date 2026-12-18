import { useContextMenu } from '../ui/ContextMenu'
import { Trans, useTranslation } from 'react-i18next'
import { PersonMenu } from '../people/PersonMenu'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, inBackground } from '../../lib/api'
import { useDmStore } from '../../stores/dmStore'
import { useFriendStore, type Friend, type PersonAt } from '../../stores/friendStore'
import { presenceLine, usePresence, usePresenceStore } from '../../stores/presenceStore'
import { Avatar } from '../ui/Avatar'
import { Bone, BoneRows, Bones, useSettle } from '../ui/Bones'
import { BlockDialog } from '../dialogs/BlockDialog'
import { reach, reachPillEdged } from '../ui/Modal'
import { shortDate } from '../../lib/clock'

type Tab = 'online' | 'all' | 'pending' | 'blocked'

const iconButton = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-pill border border-edge text-ink hover:bg-hover'
const smallButton = 'h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover'

/** Friends on Home (2.4): Online, All, Pending and Blocked. */
export function FriendsList() {
  const { t } = useTranslation()
  const data = useFriendStore((s) => s.data)
  const people = usePresenceStore((s) => s.people)
  const [tab, setTab] = useState<Tab>('online')
  const [error, setError] = useState('')
  // Skeletons (0.9.13): the tabs' row and the card of people; the two settle in as one when they come
  const settling = useSettle(!!data)
  if (!data) {
    return (
      <Bones label={t('Loading friends')}>
        <div className="mb-3.5 flex gap-1.5">{['w-20', 'w-14', 'w-24', 'w-24'].map((w, i) => <Bone key={i} className={`h-11 rounded-pill md:h-9 ${w}`} />)}</div>
        <div className="overflow-hidden rounded-14 border border-line bg-surface">
          <BoneRows rows={3} picture={44} row="min-h-[72px] items-center gap-3.5 border-b border-line px-4 py-2.5 last:border-b-0 md:px-5" />
        </div>
      </Bones>
    )
  }

  const pending = [...data.incoming.map((p) => ({ ...p, kind: 'incoming' as const })), ...data.outgoing.map((p) => ({ ...p, kind: 'outgoing' as const }))]
  const lists = {
    // Online or Away right now
    online: data.friends.filter((f) => (people[f.id]?.status ?? f.status) !== 'offline'),
    all: data.friends,
    pending,
    blocked: data.blocked,
  }
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'online', label: t('Online'), count: lists.online.length },
    { id: 'all', label: t('All'), count: lists.all.length },
    { id: 'pending', label: t('Pending'), count: pending.length },
    { id: 'blocked', label: t('Blocked'), count: data.blocked.length },
  ]
  const run = (work: Promise<unknown>) => { setError(''); work.catch((err) => setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))) }
  const { accept, dropRequest, unblock } = useFriendStore.getState()

  return (
    <div className={settling ? 'settle' : undefined}>
      <div role="tablist" aria-label={t('Friends')} className="mb-3.5 flex gap-1.5 overflow-x-auto">
        {tabs.map((one) => (
          <button key={one.id} role="tab" aria-selected={tab === one.id} onClick={() => setTab(one.id)}
            className={`h-11 shrink-0 rounded-pill border px-3.5 text-sm md:h-9 ${tab === one.id ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover md:border-transparent'}`}>
            {one.label} <span className="font-medium text-muted">{one.count}</span>
          </button>
        ))}
      </div>
      {tab === 'pending' && <p className="mx-1 mb-3 text-[13px] text-muted">{t('Requests come from people you share a server with, or who used your friend link.')}</p>}
      {tab === 'blocked' && <p className="mx-1 mb-3 text-[13px] text-muted">{t('Blocked people can’t message you, send requests or add you to groups. Their messages in shared servers are collapsed. They aren’t told.')}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <ul className="overflow-hidden rounded-14 border border-line bg-surface">
        {tab === 'online' || tab === 'all'
          ? lists[tab].map((f) => <FriendRow key={f.id} friend={f} onError={setError} />)
          : tab === 'pending'
            ? pending.map((p) => (
              <PersonRow key={p.id} person={p} under={p.kind === 'incoming'} line={p.kind === 'incoming' ? (p.sharedServer ? t('Wants to be friends · in {{server}} with you', { server: p.sharedServer }) : t('Wants to be friends')) : t('Request sent {{date}}', { date: shortDate(p.at) })}>
                {p.kind === 'incoming' ? (
                  <>
                    <button onClick={() => run(accept(p.id))} aria-label={t('Accept {{name}}', { name: p.name })}
                      className={`${reach} flex h-10 shrink-0 items-center gap-1.5 rounded-pill bg-accent px-3 text-sm font-semibold text-on-accent before:-inset-0.5 hover:bg-accent-dark md:px-4`}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                      <span className="hidden md:inline">{t('Accept')}</span>
                    </button>
                    <button onClick={() => run(dropRequest(p.id))} aria-label={t('Decline {{name}}', { name: p.name })} className={`${reachPillEdged} flex h-10 shrink-0 items-center gap-1.5 rounded-pill border border-edge px-3 text-sm font-semibold hover:bg-hover md:px-4`}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></svg>
                      <span className="hidden md:inline">{t('Decline')}</span>
                    </button>
                  </>
                ) : (
                  <button onClick={() => run(dropRequest(p.id))} className={`${smallButton} ${reachPillEdged}`}><Trans t={t}>Cancel<span className="hidden md:inline"> request</span></Trans></button>
                )}
              </PersonRow>
            ))
            : data.blocked.map((b: PersonAt) => (
              <PersonRow key={b.id} person={b} line={t('Blocked {{date}}', { date: shortDate(b.at) })} faded>
                <button onClick={() => run(unblock(b.id))} className={smallButton}>{t('Unblock')}</button>
              </PersonRow>
            ))}
        {lists[tab].length === 0 && (
          <li className="px-5 py-8 text-center text-sm text-muted">
            {tab === 'online' ? t('None of your friends are around.') : tab === 'all' ? t('No friends yet. Send someone your friend link, or add them from their profile card.') : t('Nothing here.')}
          </li>
        )}
      </ul>
    </div>
  )
}

function PersonRow({ person, line, faded, under, children }: {
  person: { id: string; name: string; image: string | null }; line: string; faded?: boolean
  // A phone: the buttons go under the name and the line, which get the row's width (two buttons leave a name 28 px at 360)
  under?: boolean
  children: React.ReactNode
}) {
  return (
    <li className={`flex min-h-[72px] items-center border-b border-line px-4 py-2.5 last:border-b-0 md:px-5 ${under ? 'flex-wrap gap-x-3.5 gap-y-2 md:flex-nowrap' : 'gap-3.5'}`}>
      <span className={faded ? 'opacity-55' : ''}><Avatar id={person.id} name={person.name} image={person.image} size={44} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{person.name}</span>
        <span className="block text-[13px] text-muted">{line}</span>
      </span>
      {under ? <span className="flex w-full items-center gap-3.5 pl-[3.625rem] md:contents">{children}</span> : children}
    </li>
  )
}

function FriendRow({ friend, onError }: { friend: Friend; onError: (message: string) => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const openDm = useDmStore((s) => s.open)
  const remove = useFriendStore((s) => s.remove)
  const p = usePresence(friend.id, friend)
  const [menu, setMenu] = useState(false)
  const [blocking, setBlocking] = useState(false)
  // Their menu on a right click or a long press (0.9.18, board 18.30)
  const person = useContextMenu<null>()
  const line = p.status === 'offline' && !friend.sharedServer ? t('Offline · no server in common') : presenceLine(p)
  const message = async () => {
    try {
      navigate(`/dms/${await openDm(friend.id)}`)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : t('Could not open that conversation.'))
    }
  }
  return (
    <>
      <li className="flex min-h-[72px] items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0 md:gap-3.5 md:px-5" {...person.bind(null)}>
        <Avatar id={friend.id} name={friend.name} image={friend.image} size={44} online={p.status !== 'offline'} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{friend.name}</span>
          <span className="block text-[13px] text-muted">{line}</span>
        </span>
        <button onClick={() => void message()} aria-label={t('Message {{name}}', { name: friend.name })} title={t('Message')} className={iconButton} {...person.bind(null)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
        </button>
        <button onClick={() => setMenu(!menu)} aria-label={t('More for {{name}}', { name: friend.name })} aria-expanded={menu} title={t('More')}
          className={`${iconButton} ${menu ? 'bg-selected' : ''}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </button>
      </li>
      {menu && (
        <li className="flex justify-end gap-2 border-b border-line bg-panel px-5 py-2.5">
          <button onClick={() => inBackground(remove(friend.id))} className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover`}>{t('Remove friend')}</button>
          <button onClick={() => setBlocking(true)} className="h-9 rounded-pill border border-danger-line px-3.5 text-[13px] font-semibold text-danger hover:bg-danger-soft">{t('Block…')}</button>
        </li>
      )}
      {blocking && <BlockDialog userId={friend.id} name={friend.name} onClose={() => setBlocking(false)} />}
      {person.menu && <PersonMenu person={{ id: friend.id, name: friend.name, image: friend.image }} serverId={null} at={person.menu.at} sheet={person.menu.sheet} onClose={person.close} />}
    </>
  )
}
