import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { tk, type FriendRequestSetting, type RingSetting } from '@slandr/shared'
import { Link } from 'react-router-dom'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { soundSetOf } from '../../lib/soundSets'
import { ApiError, inBackground } from '../../lib/api'
import { useFriendStore } from '../../stores/friendStore'
import { FriendLinkField } from '../../components/dialogs/AddFriendDialog'
import { Avatar } from '../../components/ui/Avatar'
import { YourData } from '../../components/account/YourData'
import { EmptyState } from '../../components/ui/EmptyState'
import { PageHeader } from '../../components/layout/SettingsPage'
import { shortDate } from '../../lib/clock'

const REQUESTS_FROM: { id: FriendRequestSetting; label: string; detail: string }[] = [
  { id: 'everyone', label: tk('Everyone'), detail: tk('Anyone who can open your profile card: people you share a server, a DM or a group with.') },
  { id: 'servers', label: tk('People in my servers'), detail: tk('Only people you share a server with right now.') },
  { id: 'nobody', label: tk('Nobody'), detail: tk('No requests. Your friend link still works for people you give it to.') },
]

// Who can ring you (0.9.18, part two, board 18.23): calls in DMs and groups
const RING_FROM: { id: RingSetting; label: string; detail: string }[] = [
  { id: 'everyone', label: tk('Everyone you share a server with'), detail: tk('Anyone who may message you in a conversation: people you share a server or a group with. A block either way stops it.') },
  { id: 'friends', label: tk('Friends'), detail: tk('Only your friends ring you. Anyone else can’t call you in your DM with them; in a group their call starts and shows with Join, without ringing you.') },
  { id: 'nobody', label: tk('Nobody'), detail: tk('Nothing rings. Nobody can call you in a DM; in a group, calls still show with Join. You can always call out.') },
]

/** Privacy (5.12): who can send you friend requests, who can ring you (0.9.18), your friend link, the people you've blocked. */
export function PrivacySettings() {
  const { t } = useTranslation()
  const data = useFriendStore((s) => s.data)
  const load = useFriendStore((s) => s.load)
  const setRequestsFrom = useFriendStore((s) => s.setRequestsFrom)
  const setRingFrom = useFriendStore((s) => s.setRingFrom)
  const soundSet = soundSetOf(useVoiceSettings((s) => s.soundSet)).name
  const unblock = useFriendStore((s) => s.unblock)
  const [error, setError] = useState('')
  useEffect(() => { inBackground(load()) }, [load])
  const run = (work: Promise<unknown>) => { setError(''); work.catch((err) => setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))) }

  return (
    <div className="flow-2">
      <PageHeader title={t('Privacy')} sub={t('Who can reach you outside your servers, and your data.')} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <fieldset className="mb-9">
        <legend className="mb-1 font-display text-[22px] font-semibold">{t('Who can send you friend requests')}</legend>
        <p className="mb-3 text-sm text-muted">{t('Nobody can search for you. Requests come from profile cards.')}</p>
        {REQUESTS_FROM.map((o) => {
          const on = data?.requestsFrom === o.id
          return (
            <label key={o.id} className={`mb-2 flex cursor-pointer items-start gap-3.5 rounded-14 border px-4 py-3.5 ${on ? 'border-accent bg-surface' : 'border-line hover:bg-hover'}`}>
              <input type="radio" name="requests-from" checked={on} disabled={!data} onChange={() => run(setRequestsFrom(o.id))} className="mt-0.5 h-5 w-5 accent-[rgb(var(--accent))]" />
              <span>
                <span className="block text-[15px] font-semibold">{t(o.label)}</span>
                <span className="mt-0.5 block text-[13px] leading-snug text-muted">{t(o.detail)}</span>
              </span>
            </label>
          )
        })}
      </fieldset>

      <fieldset className="mb-9">
        <legend className="mb-1 flex items-center gap-2 font-display text-[22px] font-semibold">{t('Who can ring you')} <span className="inline-flex h-5 items-center rounded-pill bg-accent px-2 font-sans text-[11px] font-bold uppercase tracking-[.06em] text-on-accent">{t('New')}</span></legend>
        <p className="mb-3 text-sm text-muted">{t('A call in a DM or a group rings your devices. In a conversation with just the two of you, someone who can’t ring you can’t start a call. In a group they can start one, and it won’t ring you: you see it there with Join.')}</p>
        {RING_FROM.map((o) => {
          const on = (data?.ringFrom ?? 'everyone') === o.id
          return (
            <label key={o.id} className={`mb-2 flex cursor-pointer items-start gap-3.5 rounded-14 border px-4 py-3.5 ${on ? 'border-accent bg-surface' : 'border-line hover:bg-hover'}`}>
              <input type="radio" name="ring-from" checked={on} disabled={!data} onChange={() => run(setRingFrom(o.id))} className="mt-0.5 h-5 w-5 accent-[rgb(var(--accent))]" />
              <span>
                <span className="block text-[15px] font-semibold">{t(o.label)}</span>
                <span className="mt-0.5 block text-[13px] leading-snug text-muted">{t(o.detail)}</span>
              </span>
            </label>
          )
        })}
        {/* What else decides a ring, said where someone wonders (board 18.23) */}
        <ul className="mt-3 rounded-14 border border-line bg-surface px-4">
          <RingNote title={t('While you’re Invisible')} icon={<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12h8" />}>
            {t('Calls still ring you. Whoever calls sees “Calling…” the same way whether any device of yours rang or not, so a call never shows that you’re online.')}
          </RingNote>
          <RingNote title={t('A conversation you’ve muted')} icon={<path d="M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l2 2H8M10 21h4M3 3l18 18" />}>
            {t('Its calls ring without a sound: the card shows, quietly, and a missed call doesn’t notify you.')}
          </RingNote>
          <RingNote title={t('The ring’s sound')} icon={<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6" />}>
            <Trans t={t}>Your sound set’s ring: <span data-own="">{{ soundSet }}</span>. Change it in <Link to="/settings/voice" className="font-semibold text-accent-ink underline">Voice settings → Sound set</Link>.</Trans>
          </RingNote>
        </ul>
      </fieldset>

      <section className="mb-9">
        <h2 className="mb-1 font-display text-[22px] font-semibold">{t('Your friend link')}</h2>
        <p className="mb-3 text-sm text-muted">{t('Anyone who opens it becomes your friend.')}</p>
        <FriendLinkField compact />
      </section>

      <section>
        <h2 className="mb-1 font-display text-[22px] font-semibold">{t('Blocked')}</h2>
        <p className="mb-3 text-sm text-muted">{t('They can’t message you, ring you, send requests or add you to groups, and their messages in shared servers are collapsed. They aren’t told.')}</p>
        {data?.blocked.length === 0 ? <EmptyState compact title={t('You haven’t blocked anyone')} /> : (
          <ul className="border-t border-line">
            {data?.blocked.map((b) => (
              <li key={b.id} className="flex h-16 items-center gap-3.5 border-b border-line">
                <span className="opacity-55"><Avatar id={b.id} name={b.name} image={b.image} size={36} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{b.name}</span>
                  <span className="block text-xs text-muted">{t('Blocked {{date}}', { date: shortDate(b.at) })}</span>
                </span>
                <button onClick={() => run(unblock(b.id))} className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{t('Unblock')}</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <YourData />
    </div>
  )
}

function RingNote({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-b border-line py-3.5 last:border-b-0">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-muted">{icon}</svg>
      <span>
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-muted">{children}</span>
      </span>
    </li>
  )
}
