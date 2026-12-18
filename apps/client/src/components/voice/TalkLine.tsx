import { useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Permissions, TALK_KEEP_SECONDS, type VoiceParticipant, type VoiceTalkState } from '@slandr/shared'
import { unitWords } from '../../lib/clock'
import { useAuthStore } from '../../stores/authStore'
import { standingIn, useVoiceStore } from '../../stores/voiceStore'
import { useChannelCan, useServerStore } from '../../stores/serverStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useCallMembers } from '../../lib/callPlace'
import { authClient } from '../../lib/auth-client'
import { Avatar } from '../ui/Avatar'
import { say } from '../../lib/spoken'
import { Sheet } from '../ui/Sheet'
import { PanelClose } from '../layout/SidePanel'
import { ClockIcon, HandIcon } from './icons'
import type { Channel } from '../../lib/types'

/**
 * People talking at once, and the new-member wait in a call (0.9.18, part seven; boards 18.61–18.68): the line above
 * the toolbar (the held unmute, your place in the line, your turn), the raised hands on tiles and rows, the wait's
 * clock (to the person and to moderators), the head's chip and the moderators' panel. What holds anyone is the
 * server's: it gives a microphone no place, and LiveKit keeps it out; this only says so.
 */

/** A count that redraws now and then while something runs out: a kept place's seconds, a wait's minutes. */
export function useNow(every: number, active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every, active])
  return now
}

export const useTalk = (channelId: string | undefined): VoiceTalkState | undefined => useVoiceStore((s) => (channelId ? s.talk[channelId] : undefined))

/** Where you stand in your call's places, redrawn each second while a place is kept. */
export function useStanding(channelId: string | undefined) {
  const talk = useTalk(channelId)
  const me = useAuthStore((s) => s.user?.id)
  useNow(1000, !!talk?.kept)
  return standingIn(talk, me)
}

// A place in the line, "2nd in line to talk": English's ordinals (1st, 2nd, 3rd, 4th, 11th, 21st) are i18next's ordinal
// plural forms (Intl.PluralRules' one, two, few, other); each language gives its own
const placeInLine = (n: number) => i18n.t('{{count}}th in line to talk', { count: n, ordinal: true, defaultValue_ordinal_one: '{{count}}st in line to talk', defaultValue_ordinal_two: '{{count}}nd in line to talk', defaultValue_ordinal_few: '{{count}}rd in line to talk' })
const minutesLeft = (until: string, now: number) => Math.max(1, Math.ceil((new Date(until).getTime() - now) / 60_000))
/** "Waiting 2 min", "Waiting 40 s" */
const waitedWords = (since: string, now: number) => {
  const t = i18n.t.bind(i18n)
  const s = Math.max(0, Math.round((now - new Date(since).getTime()) / 1000))
  return s < 60 ? t('Waiting {{count}} s', { count: s }) : t('Waiting {{count}} min', { count: Math.floor(s / 60) })
}

/** How long your new-member wait has left, counting down ("7 minutes"); null without one, or one with no end. */
function useWaitLeft() {
  const wait = useVoiceStore((s) => s.connection?.wait ?? null)
  const now = useNow(15_000, !!wait?.until)
  return wait?.until ? unitWords(minutesLeft(wait.until, now), 'minute') : null
}

/** What your new-member wait says, counting down: "You can talk in 7 minutes"; null without one. */
export function useWaitWords() {
  const { t } = useTranslation()
  const wait = useVoiceStore((s) => s.connection?.wait ?? null)
  const left = useWaitLeft()
  if (!wait) return null
  return left ? t('You can talk in {{length}}', { length: left }) : wait.held ? t('You can talk once a moderator lets you in') : t('You can talk once you’ve confirmed your email')
}

/**
 * What the call says above the toolbar about your place to talk, when it's only a line: a moderator in a full
 * channel, someone talking while others wait, the new-member wait. '' when there is nothing to say.
 */
export function useTalkHint() {
  const { t } = useTranslation()
  const connection = useVoiceStore((s) => s.connection)
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  const talk = useTalk(connection?.channelId)
  const at = useStanding(connection?.channelId)
  const members = useCallMembers(connection?.serverId ?? null, talk?.line.map((l) => l.userId) ?? [])
  const waitLeft = useWaitLeft()
  if (!connection) return ''
  if (connection.wait?.until && waitLeft) return t('Welcome. New members listen for a while first: you can talk in {{length}}.', { length: waitLeft })
  if (!talk || !at) return ''
  if (at.free && at.full) return muted ? t('You can always talk here: moderators aren’t held, and don’t take one of the {{count}} places.', { count: talk.limit }) : t('You’re talking as a moderator, outside the {{count}} places.', { count: talk.limit })
  if (at.talking && talk.line.length) {
    // Who is next by name, or "whoever is next" when it isn't known: a whole sentence each (a pronoun isn't a name)
    const next = members.get(talk.line[0].userId)?.name
    return next ? t('You’re talking. When you mute, your place goes to {{name}}, who is next in line.', { name: next })
      : t('You’re talking. When you mute, your place goes to whoever is next, who is next in line.')
  }
  return ''
}

/**
 * The head's line about the places: "8 of 8 talking", ", and Theo, a moderator", "· 2 in line", "· a place kept for
 * Kofi". Said once a channel has a number of its own, or half its places are taken.
 */
export function useTalkSummary(serverId: string, channelId: string, people: VoiceParticipant[]) {
  const { t } = useTranslation()
  const talk = useTalk(channelId)
  const outside = talk ? people.filter((p) => talk.free.includes(p.userId) && !p.muted && !p.deafened && !p.serverMuted) : []
  const members = useCallMembers(serverId, [...outside.map((p) => p.userId), ...(talk?.kept ? [talk.kept.userId] : [])])
  if (!talk) return ''
  const parts: string[] = []
  if (talk.own || talk.talking.length * 2 >= talk.limit || talk.line.length || talk.kept) {
    // The moderators talking outside the places: one named, one whose name isn't known ("and a moderator"; it read
    // "and a moderator, a moderator" before 0.9.20), or how many; and
    // the kept place's person, or "the first in line": each case a whole message (an article isn't a name)
    const talking = talk.talking.length
    const limit = talk.limit
    const moderators = outside.length
    const moderator = moderators === 1 ? members.get(outside[0].userId)?.name : undefined
    // A kept place is counted with the places taken: "7 talking, 1 kept, of 8"
    if (talk.kept) {
      const kept = members.get(talk.kept.userId)?.name
      parts.push(kept
        ? moderators === 1
          ? moderator ? t('{{talking}} talking, 1 kept for {{kept}}, of {{limit}}, and {{moderator}}, a moderator', { talking, kept, limit, moderator })
            : t('{{talking}} talking, 1 kept for {{kept}}, of {{limit}}, and a moderator', { talking, kept, limit })
          : moderators > 1 ? t('{{talking}} talking, 1 kept for {{kept}}, of {{limit}}, and {{moderators}} moderators', { talking, kept, limit, moderators })
            : t('{{talking}} talking, 1 kept for {{kept}}, of {{limit}}', { talking, kept, limit })
        : moderators === 1
          ? moderator ? t('{{talking}} talking, 1 kept for the first in line, of {{limit}}, and {{moderator}}, a moderator', { talking, limit, moderator })
            : t('{{talking}} talking, 1 kept for the first in line, of {{limit}}, and a moderator', { talking, limit })
          : moderators > 1 ? t('{{talking}} talking, 1 kept for the first in line, of {{limit}}, and {{moderators}} moderators', { talking, limit, moderators })
            : t('{{talking}} talking, 1 kept for the first in line, of {{limit}}', { talking, limit }))
    } else {
      parts.push(moderators === 1
        ? moderator ? t('{{talking}} of {{limit}} talking, and {{moderator}}, a moderator', { talking, limit, moderator })
          : t('{{talking}} of {{limit}} talking, and a moderator', { talking, limit })
        : moderators > 1 ? t('{{talking}} of {{limit}} talking, and {{moderators}} moderators', { talking, limit, moderators })
          : t('{{talking}} of {{limit}} talking', { talking, limit }))
    }
  }
  // Whoever has a place kept for them is first in line still: not counted twice
  const waiting = talk.line.filter((l) => l.userId !== talk.kept?.userId).length
  if (waiting) parts.push(t('{{count}} in line', { count: waiting }))
  return parts.join(' · ')
}

/** The raised hand and a place in the line, on a tile (over its corner) or a row. Everyone sees the line. */
export function HandBadge({ channelId, userId, tile = false }: { channelId: string; userId: string; tile?: boolean }) {
  const { t } = useTranslation()
  const place = useVoiceStore((s) => {
    const line = s.talk[channelId]?.line
    const at = line?.findIndex((l) => l.userId === userId) ?? -1
    return at + 1
  })
  if (!place) return null
  return tile
    ? <span title={placeInLine(place)} className="absolute right-2.5 top-2.5 flex h-7 items-center gap-1 rounded-pill border border-warn/40 bg-warn/10 px-2 text-[13px] font-semibold text-warn"><HandIcon size={14} /><span>{place}</span><span className="sr-only">{' '}{t('in line to talk')}</span></span>
    : <span title={placeInLine(place)} className="flex shrink-0 items-center gap-1 text-[12px] font-semibold text-warn"><HandIcon size={13} /><span>{place}</span><span className="sr-only">{' '}{t('in line to talk')}</span></span>
}

/** The new-member wait's clock: shown to the person themselves, and to moderators (the server tells only them). */
export function WaitMark({ channelId, userId, size = 13, onPill = false }: { channelId: string; userId: string; size?: number; onPill?: boolean }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const mine = useVoiceStore((s) => userId === me && s.connection?.channelId === channelId && !!s.connection.wait)
  const theirs = useVoiceStore((s) => !!s.waiting[channelId] && userId in s.waiting[channelId])
  if (!mine && !theirs) return null
  return <span title={t('In the new-member wait')} className={`flex shrink-0 ${onPill ? 'text-on-pill' : 'text-muted'}`}><ClockIcon size={size} /><span className="sr-only">{t('in the new-member wait')}</span></span>
}

/** Whether you're never held in this channel: Mute members here, or its moderator. */
export function useNeverHeld(serverId: string, channel: Channel) {
  return useChannelCan(serverId, channel.id, Permissions.MUTE_MEMBERS) || !!channel.moderator
}

/** The head's chip for moderators: the line's length; it opens the line beside the call. */
export function LineChip({ serverId, channel, open, onToggle }: { serverId: string; channel: Channel; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation()
  const talk = useTalk(channel.id)
  const mod = useNeverHeld(serverId, channel)
  if (!mod || !talk || (!talk.line.length && !open)) return null
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} aria-haspopup="dialog"
      className={`flex h-9 shrink-0 items-center gap-1.5 rounded-pill border px-3.5 text-sm font-semibold ${open ? 'border-warn bg-warn/10 text-warn shadow-[inset_0_0_0_1px_rgb(var(--warn))]' : 'border-warn/40 bg-warn/10 text-warn hover:bg-warn/15'}`}>
      <HandIcon size={16} />{t('{{count}} in line', { count: talk.line.length })}
    </button>
  )
}

// On a phone the words and the buttons take the full width, the buttons under the words (board 18.67)
const card = 'mx-auto mb-2.5 flex w-[calc(100%-2rem)] max-w-[560px] flex-wrap items-center gap-x-3.5 gap-y-2.5 rounded-2xl border px-4 py-3 shadow-lift-1'
const actions = 'ml-auto flex shrink-0 gap-2 max-sm:w-full max-sm:justify-end'
const primary = 'flex h-11 shrink-0 items-center rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-dark md:h-10'
const secondary = 'flex h-11 shrink-0 items-center rounded-pill border border-edge bg-surface px-4 text-sm font-semibold text-ink hover:bg-hover md:h-10'

/** Said aloud once, as a kept place has 5 seconds left: the count itself is in no live region. */
function FiveSecondsLeft({ until }: { until: string }) {
  const { t } = useTranslation()
  useEffect(() => {
    const left = new Date(until).getTime() - Date.now() - 5000
    if (left <= 0) return
    const timer = setTimeout(() => say(t('5 seconds left to take your place to talk.')), left)
    return () => clearTimeout(timer)
  }, [until, t])
  return null
}

/** The kept place's count, as a ring with its seconds. */
function KeptRing({ until }: { until: string }) {
  const now = useNow(250, true)
  const left = Math.max(0, (new Date(until).getTime() - now) / 1000)
  const r = 15, c = 2 * Math.PI * r
  return (
    <span className="relative flex h-10 w-10 shrink-0 items-center justify-center" aria-hidden="true">
      <svg width="40" height="40" viewBox="0 0 40 40" className="-rotate-90"><circle cx="20" cy="20" r={r} fill="none" stroke="rgb(var(--accent) / 0.2)" strokeWidth="3" /><circle cx="20" cy="20" r={r} fill="none" stroke="rgb(var(--accent))" strokeWidth="3" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - left / TALK_KEEP_SECONDS)} /></svg>
      <span className="absolute text-[13px] font-semibold text-accent-ink">{Math.ceil(left)}</span>
    </span>
  )
}

/**
 * The line above the toolbar (board 18.62): unmuting in a full channel ("8 people are talking"), with Let me talk
 * next; your place in the line, with Leave the line; your turn, with its count, Unmute and Pass. Also the email wait's
 * line, with Send it again (18.61-4), and "You can talk now" when the wait ends (18.61-3).
 */
export function TalkNotices({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const connection = useVoiceStore((s) => s.connection)
  const heldOffer = useVoiceStore((s) => s.heldOffer)
  const micOpening = useVoiceStore((s) => s.micOpening)
  const talk = useTalk(channel.id)
  const at = useStanding(channel.id)
  const [first] = talk?.line ?? []
  const members = useCallMembers(serverId, first ? [first.userId] : [])
  const lastOut = useVoiceStore((s) => s.lastFreed[channel.id])
  const freedBy = useCallMembers(serverId, lastOut ? [lastOut] : []).get(lastOut ?? '')?.name
  const { toggleMute, setInLine, passTurn } = useVoiceStore.getState()
  if (!connection || connection.channelId !== channel.id) return null
  if (connection.wait?.email) return <EmailWait serverName={useServerStore.getState().servers.find((x) => x.id === serverId)?.name ?? t('This server')} />
  if (!talk || !at || at.free) return null
  // A place asked for after being held out: the microphone goes out once LiveKit lets it (slice 7b)
  if (micOpening && !at.full) {
    return (
      <div role="status" className={`${card} border-line bg-surface`}>
        <div className="min-w-0 flex-1 text-[15px] font-semibold">{t('Opening your microphone…')}</div>
      </div>
    )
  }
  if (at.keptForMe && at.kept) {
    const count = Math.max(1, Math.ceil((new Date(at.kept.until).getTime() - Date.now()) / 1000))
    return (
      // Only the heading is said aloud (once); the seconds count down outside any live region, said again only at 5
      <div role="group" aria-label={t('Your turn to talk')} className={`${card} border-accent bg-accent-soft`}>
        <KeptRing until={at.kept.until} />
        <FiveSecondsLeft until={at.kept.until} />
        <div className="min-w-0 flex-1">
          <div role="alert" className="text-[15px] font-semibold">{t('It’s your turn to talk')}</div>
          <p className="hidden text-sm leading-snug text-ink-soft sm:block">{freedBy ? t('{{name}} stopped.', { name: freedBy }) : t('A place is free.')} {t('Unmute in the next {{count}} seconds and the place is yours; after that it goes to whoever is next.', { count })}</p>
          <p className="text-sm leading-snug text-ink-soft sm:hidden">{t('Unmute in the next {{count}} seconds and the place is yours.', { count })}</p>
        </div>
        <div className={actions}>
          <button type="button" onClick={() => void passTurn()} className={`${secondary} sm:order-last`}>{t('Pass')}</button>
          <button type="button" onClick={toggleMute} className={primary}>{t('Unmute')}</button>
        </div>
      </div>
    )
  }
  if (at.place) {
    // Who is first by name, or "Someone is first." when the name isn't known: a sentence each (a pronoun isn't a name)
    const firstKnown = first && first.userId !== me ? members.get(first.userId)?.name : null
    const ahead = first && first.userId !== me ? (firstKnown ? t('{{name}} is first.', { name: firstKnown }) : t('Someone is first.')) : null
    return (
      <div role="group" aria-label={t('Your place in line')} className={`${card} border-line bg-surface`}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-warn/10 text-warn"><HandIcon /></span>
        <div className="min-w-0 flex-1">
          <div role="status" className="text-[15px] font-semibold">{at.place === 1 ? t('You’re first in line to talk') : t('You’re {{count}}th in line to talk', { count: at.place, ordinal: true, defaultValue_ordinal_one: 'You’re {{count}}st in line to talk', defaultValue_ordinal_two: 'You’re {{count}}nd in line to talk', defaultValue_ordinal_few: 'You’re {{count}}rd in line to talk' })}</div>
          <p className="hidden text-sm leading-snug text-muted sm:block">{ahead ? `${ahead} ` : ''}{t('When someone stops, the place is kept a moment for whoever is first, with a sound.')}</p>
        </div>
        <div className={actions}><button type="button" onClick={() => void setInLine(false)} className={secondary}>{t('Leave the line')}</button></div>
      </div>
    )
  }
  if (heldOffer && at.full && !at.talking) {
    return (
      <div role="group" aria-label={t('Every place to talk is taken')} className={`${card} border-line bg-surface`}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-warn/10 text-warn"><HandIcon /></span>
        <div className="min-w-0 flex-1">
          <div role="alert" className="text-[15px] font-semibold">{t('{{count}} people are talking: you can talk when someone stops', { count: talk.talking.length, defaultValue_one: '{{count}} person is talking: you can talk when someone stops' })}</div>
          <p className="hidden text-sm leading-snug text-muted sm:block">{t('{{channel}} lets {{count}} talk at once. Your microphone stays off until there’s a place.', { channel: channel.name, count: talk.limit })}</p>
        </div>
        <div className={actions}><button type="button" onClick={() => void setInLine(true)} className={primary}>{t('Let me talk next')}</button></div>
      </div>
    )
  }
  return null
}

/** The email wait's line above the toolbar, with Send it again. */
function EmailWait({ serverName }: { serverName: string }) {
  const { t } = useTranslation()
  const email = useAuthStore((s) => s.user?.email ?? '')
  const [sent, setSent] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  const send = async () => {
    setSent('sending')
    const res = await authClient.sendVerificationEmail({ email, callbackURL: `${window.location.origin}/verified` }).catch(() => ({ error: true }))
    setSent(res && 'error' in res && res.error ? 'failed' : 'sent')
  }
  return (
    <p role="status" className="mx-4 mb-2 text-center text-[13px] text-muted">
      {t('{{server}} asks new members to confirm their email before they talk. We sent a link to {{email}}', { server: serverName, email })} ·{' '}
      <button type="button" onClick={() => void send()} disabled={sent === 'sending'} className="font-semibold text-accent disabled:opacity-60">
        {sent === 'sending' ? t('Sending…') : sent === 'sent' ? t('Sent') : sent === 'failed' ? t('Couldn’t send it: try again') : t('Send it again')}
      </button>
    </p>
  )
}

/** "You can talk now" when the wait ends in the call (18.61-3): Unmute opens the microphone, or Not now. */
export function WaitOverNotice({ serverId }: { serverId: string }) {
  const { t } = useTranslation()
  const show = useVoiceStore((s) => s.waitOver && !!s.connection)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? t('this server')
  if (!show) return null
  const { toggleMute, dismissWaitOver } = useVoiceStore.getState()
  return (
    <div role="group" aria-label={t('You can talk now')} className="mx-auto mb-2.5 mt-1 w-[calc(100%-2rem)] max-w-[460px] rounded-2xl border border-line bg-surface px-5 py-4 shadow-lift-1">
      <div role="alert" className="text-[15px] font-semibold">{t('You can talk now')}</div>
      <p className="mt-1 text-sm leading-relaxed text-muted">{t('Your wait in {{server}} is over. Unmute when you’re ready: your browser asks for the microphone the first time.', { server: serverName })}</p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={toggleMute} className={primary}>{t('Unmute')}</button>
        <button type="button" onClick={dismissWaitOver} className={secondary}>{t('Not now')}</button>
      </div>
    </div>
  )
}

/**
 * The line beside the call, for moderators (board 18.63-2): who waits, in order and for how long, each with Take
 * out; who has the places, each with Mute (a moderator's, for everyone, undone the same way), which frees a place for
 * the first in line. Nobody can be put past the number from here. A sheet on a phone.
 */
export function LinePanel({ serverId, channel, people, sheet, onClose }: { serverId: string; channel: Channel; people: VoiceParticipant[]; sheet: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const talk = useTalk(channel.id)
  const now = useNow(5000, true)
  const speaking = useVoiceStore((s) => s.speaking)
  const tracks = useVoiceStore((s) => s.tracks)
  const ids = [...(talk?.line.map((l) => l.userId) ?? []), ...(talk?.talking ?? [])]
  const members = useCallMembers(serverId, ids)
  const [busy, setBusy] = useState<string | null>(null)
  // The instance's name, or a sentence of its own that starts "This instance" while it isn't known
  const instanceName = useInstanceStore((s) => s.info?.name)
  const { takeOutOfLine, say } = useVoiceStore.getState()
  const mute = async (userId: string) => {
    setBusy(userId)
    const { api } = await import('../../lib/api')
    try {
      await api.post(`/api/servers/${serverId}/voice/members/${userId}`, { action: 'mute' })
      const name = members.get(userId)?.name
      say(name ? t('Muted {{name}} for everyone', { name }) : t('Muted them for everyone'))
    } catch (err) {
      say(err instanceof Error ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(null)
    }
  }
  const row = 'flex min-h-12 items-center gap-2.5 py-1'
  const small = 'flex h-11 shrink-0 items-center rounded-pill border border-edge bg-surface px-3.5 text-[13px] font-semibold text-ink hover:bg-hover disabled:opacity-60 md:h-9'
  const content = (
    <>
      <div className={`flex h-14 shrink-0 items-center gap-2 border-b border-line pl-5 pr-2 ${sheet ? '' : 'md:h-[60px]'}`}>
        <span className="flex text-warn"><HandIcon /></span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{t('Talking in {{channel}}', { channel: channel.name })}</h2>
        <PanelClose label={t('Close the line')} floating={false} onClick={onClose} />
      </div>
      <div className={sheet ? 'px-5 py-2' : 'min-h-0 flex-1 overflow-y-auto px-5 py-2'}>
        <h3 className="flex items-center justify-between pb-1 pt-3 text-xs font-semibold uppercase tracking-[.08em] text-muted"><span>{t('In line')}</span><span>{talk?.line.length ?? 0}</span></h3>
        {talk?.line.length ? (
          <ol aria-label={t('In line')}>
            {talk.line.map((l, i) => {
              const m = members.get(l.userId)
              const kept = talk.kept?.userId === l.userId
              return (
                <li key={l.userId} className={row}>
                  <span className="w-4 shrink-0 text-center text-[13px] font-semibold text-warn">{i + 1}</span>
                  <Avatar id={l.userId} name={m?.name} image={m?.image} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{m?.name ?? t('Someone')}</span>
                    <span className="block text-[12px] text-muted">{kept ? t('A place is kept for them') : waitedWords(l.since, now)}</span>
                  </span>
                  <button type="button" onClick={() => void takeOutOfLine(l.userId)} className={small}>{t('Take out')}</button>
                </li>
              )
            })}
          </ol>
        ) : <p className="py-2 text-[13px] text-muted">{t('Nobody is waiting.')}</p>}
        <h3 className="flex items-center justify-between pb-1 pt-4 text-xs font-semibold uppercase tracking-[.08em] text-muted"><span>{t('Talking now')}</span><span>{talk ? t('{{talking}} of {{limit}}', { talking: talk.talking.length, limit: talk.limit }) : ''}</span></h3>
        <ul aria-label={t('Talking now')}>
          {(talk?.talking ?? []).map((id) => {
            const m = members.get(id)
            const p = people.find((x) => x.userId === id)
            const state = speaking[id] ? t('Talking now') : tracks[id]?.camera ? t('Camera on') : p?.screen ? t('Sharing their screen') : ''
            return (
              <li key={id} className={row}>
                <Avatar id={id} name={m?.name} image={m?.image} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{m?.name ?? t('Someone')}</span>
                  {state && <span className="block text-[12px] text-muted">{state}</span>}
                </span>
                <button type="button" disabled={busy === id} onClick={() => void mute(id)} className={small}>{t('Mute')}</button>
              </li>
            )
          })}
        </ul>
      </div>
      <p className="shrink-0 border-t border-line px-5 py-3.5 text-[13px] leading-snug text-muted">
        {talk?.own ? t('{{channel}} lets {{count}} talk at once (Channel settings).', { channel: channel.name, count: talk.limit }) : instanceName ? t('{{instance}} lets {{count}} talk at once in any one channel.', { instance: instanceName, count: talk?.limit ?? 0 }) : t('This instance lets {{count}} talk at once in any one channel.', { count: talk?.limit ?? 0 })} {t('Moderators aren’t held and don’t take a place.')}
      </p>
    </>
  )
  if (sheet) return <Sheet label={t('Talking in {{channel}}', { channel: channel.name })} onClose={onClose}>{content}</Sheet>
  return <aside aria-label={t('Talking in {{channel}}', { channel: channel.name })} className="texture-column hidden w-[340px] max-w-[45%] shrink-0 flex-col border-l border-line bg-aside md:flex">{content}</aside>
}
