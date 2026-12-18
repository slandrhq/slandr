import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { DM_RING_SECONDS, type DmEncryption, type GroupEvent } from '@slandr/shared'
import { ENCRYPTED_ONLY_CALL } from '../../lib/e2ee/sendGate'
import { CALL_PAUSED, useCallPaused } from '../../lib/e2ee/callPause'
import { useDmCallStore } from '../../stores/dmCallStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { useAuthStore } from '../../stores/authStore'
import { callWords } from '../../lib/groups'
import { andList, clockTime } from '../../lib/clock'
import { useKeptInside } from '../../lib/keepInside'
import { useMenu } from '../layout/useMenu'
import { useDesktop } from '../../lib/media'
import { Avatar } from '../ui/Avatar'
import { DayDivider } from './DayDivider'
import { Reason } from '../voice/Reason'
import { CameraIcon, LeaveIcon, MicIcon, MicOffIcon, PhoneIcon, PhoneMissedIcon, VideoCallIcon } from '../voice/icons'
import type { DmPerson } from '../../stores/dmStore'
import { blockedHelp } from '../../lib/pwa'

// ------------------------------------------------------------------
// A call in a DM or a group, in its conversation (0.9.18, part two, boards
// 18.21 and 18.23): Start a call and Start a video call in its head (off,
// with the reason, when the other person doesn't take calls from you), the
// bar under the head while a call runs, rings out or you're in it, and the
// call's line in the history.
// ------------------------------------------------------------------

const firstName = (name: string) => name.trim().split(/\s+/)[0]

/** The time now, again every `ms`: a call's minutes, a ring's seconds. */
function useNow(ms: number, on = true) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms, on])
  return now
}
const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000))
const clockSince = (iso: string, now: number) => {
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

/**
 * Why you can't call here, in the board's words; null when you can. Calls aren't end-to-end encrypted in 1.0.0, so a
 * conversation still encrypted from an earlier version takes no call until someone continues it without encryption,
 * and a device that can't write in it yet (`locked`, the box's own words) can't start one.
 */
export function callRefusal(opts: { ring: 'friends' | 'nobody' | 'blocked' | null | undefined; name: string; bot?: boolean; encryption: DmEncryption | undefined; locked?: string }) {
  const t = i18n.t.bind(i18n)
  if (!useInstanceStore.getState().info?.voiceEnabled) return t('Voice isn’t set up on this Slandr')
  if (opts.bot) return t('Bots don’t take calls')
  // (1.0.0: encrypted calls aren't in this version. A conversation waiting to be encrypted calls as any other)
  if (opts.encryption === 'on') return t(ENCRYPTED_ONLY_CALL)
  // (0.10.0 E3-4 fix round 5: the send gate's hold, whatever the list says. A call starts only where a message could)
  if (opts.locked) return opts.locked
  if (opts.ring === 'friends') return t('{{name}} takes calls from friends only', { name: opts.name })
  if (opts.ring === 'nobody') return t('{{name}} doesn’t take calls', { name: opts.name })
  if (opts.ring === 'blocked') return t('You can’t call {{name}}', { name: opts.name })
  return null
}

/**
 * Start a call, and Start a video call, in the conversation's head: off, with the reason on hover, focus or a tap. On a
 * phone they are one Call button whose menu holds both (0.9.18, 5d): two buttons there left a short name no room (the
 * bar compacted for "Ivo T"), and a video call is still two taps.
 */
export function CallButtons({ channelId, reason }: { channelId: string; reason: string | null }) {
  const voiceOn = useInstanceStore((s) => !!s.info?.voiceEnabled)
  const desktop = useDesktop()
  if (!voiceOn && !reason) return null
  if (!desktop) return <PhoneCallButton channelId={channelId} reason={reason} />
  return (
    <>
      <CallButton channelId={channelId} video={false} reason={reason} />
      <CallButton channelId={channelId} video reason={reason} />
    </>
  )
}

/** A phone's one Call button: its menu has Start a call and Start a video call; off, it says why, as the two do. */
function PhoneCallButton({ channelId, reason }: { channelId: string; reason: string | null }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const kept = useKeptInside<HTMLSpanElement>(!!reason)
  const placed = useKeptInside<HTMLDivElement>(open && !reason)
  const id = useId()
  const inIt = useVoiceStore((s) => s.connection?.channelId === channelId)
  useEffect(() => { if (!reason) setOpen(false) }, [reason, setOpen])
  const start = (video: boolean) => { setOpen(false); if (!inIt) void useDmCallStore.getState().call(channelId, { video }) }
  const item = 'flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium text-ink row-bar hover:bg-hover'
  return (
    <span ref={ref} className="group/slot relative flex shrink-0">
      <button type="button" aria-label={t('Call')} aria-haspopup={reason ? undefined : 'menu'} aria-expanded={reason ? undefined : open}
        aria-disabled={!!reason || undefined} aria-describedby={reason ? id : undefined} onClick={() => setOpen(!open)}
        className={`flex h-11 w-11 items-center justify-center rounded-pill compact:w-10 ${reason ? 'cursor-not-allowed text-faint' : `text-ink hover:bg-hover ${open ? 'bg-selected' : ''}`}`}>
        <PhoneIcon size={20} />
      </button>
      {reason && <Reason id={id} open={open} kept={kept} under>{reason}</Reason>}
      {open && !reason && (
        <div ref={placed} role="menu" aria-label={t('Call')} className="absolute right-0 top-full z-30 mt-1.5 w-[220px] rounded-14 border border-line bg-surface p-1.5 shadow-lift-1">
          <button type="button" role="menuitem" onClick={() => start(false)} className={item}><PhoneIcon size={18} />{t('Start a call')}</button>
          <button type="button" role="menuitem" onClick={() => start(true)} className={item}><VideoCallIcon size={18} />{t('Start a video call')}</button>
        </div>
      )}
    </span>
  )
}

function CallButton({ channelId, video, reason }: { channelId: string; video: boolean; reason: string | null }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const kept = useKeptInside<HTMLSpanElement>(!!reason)
  const id = useId()
  useEffect(() => { if (!reason) setOpen(false) }, [reason, setOpen])
  const label = video ? t('Start a video call') : t('Start a call')
  const inIt = useVoiceStore((s) => s.connection?.channelId === channelId)
  return (
    <span ref={ref} className="group/slot relative flex shrink-0">
      <button type="button" aria-label={label} title={reason ? undefined : label} aria-disabled={!!reason || undefined} aria-describedby={reason ? id : undefined}
        onClick={() => (reason ? setOpen(true) : inIt ? undefined : void useDmCallStore.getState().call(channelId, { video }))}
        className={`flex h-11 w-11 items-center justify-center rounded-pill compact:w-10 ${reason ? 'cursor-not-allowed text-faint' : 'text-ink hover:bg-hover'}`}>
        {video ? <VideoCallIcon size={20} /> : <PhoneIcon size={20} />}
      </button>
      {reason && <Reason id={id} open={open} kept={kept} under>{reason}</Reason>}
    </span>
  )
}

const barButton = 'flex h-11 shrink-0 items-center gap-2 rounded-pill px-[18px] text-sm font-semibold md:h-10'
const outlined = `${barButton} border border-edge bg-surface text-ink hover:bg-hover`

/**
 * The bar under the conversation's head (board 18.21): green with Join and Join with camera while a call runs; the
 * accent while you're calling, with Mute and Cancel; amber when nobody answered, with Call again; and while you're in
 * the call but reading the chat, Open the call and Leave.
 */
export function CallBar({ channelId, title, group, people }: { channelId: string; title: string; group: boolean; people: Map<string, Pick<DmPerson, 'id' | 'name' | 'image'>> }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const call = useDmCallStore((s) => s.calls[channelId])
  const unanswered = useDmCallStore((s) => !!s.unanswered[channelId])
  const connection = useVoiceStore((s) => s.connection)
  const here = connection?.channelId === channelId
  const inIt = useVoiceStore((s) => s.participants[channelId]) ?? []
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  const problem = useVoiceStore((s) => (s.problem?.channelId === channelId ? s.problem.problem : null))
  const paused = useCallPaused(channelId) && here && !!call?.encrypted
  const now = useNow(1000, !!call || here)
  const first = firstName(title)
  const { call: start, closeUnanswered } = useDmCallStore.getState()
  const { leave, toggleMute, clearProblem } = useVoiceStore.getState()
  const faces = inIt.filter((p) => p.userId !== me || here).map((p) => p.userId)
  const face = (ids: string[]) => ids.length > 0 && (
    <span aria-hidden="true" className="flex shrink-0 pl-2">
      {ids.slice(0, 3).map((id) => { const p = people.get(id); return <span key={id} className="-ml-2 flex rounded-avatar ring-2 ring-[rgb(var(--surface))]"><Avatar id={id} name={p?.name ?? '?'} image={p?.image ?? null} size={28} /></span> })}
    </span>
  )
  // The body's minimum width is on its own div (0.10.2): on the words' span it didn't count when the bar wraps, so on a
  // phone the buttons stayed on the line beside a body with no width and were drawn over the words
  const frame = (tone: 'ok' | 'accent' | 'warn' | 'danger', lit: boolean, body: React.ReactNode, actions: React.ReactNode) => (
    <section aria-label={t('Call')} role="status"
      className={`flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line px-4 py-2.5 text-ink md:min-h-16 md:px-6 ${tone === 'ok' ? 'bg-ok/10' : tone === 'accent' ? 'bg-accent-soft' : tone === 'warn' ? 'bg-warn/10' : 'bg-danger-soft'}`}>
      {lit && <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${tone === 'accent' ? 'bg-accent shadow-[0_0_0_4px_rgb(var(--accent)/.25)]' : 'bg-ok shadow-[0_0_0_4px_rgb(var(--ok)/.25)]'}`} />}
      <div className="flex min-w-[160px] flex-1 items-center gap-3">{body}</div>
      <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>
    </section>
  )
  const words = (t1: string, t2: string) => (
    <span className="min-w-[160px] break-words">
      <span className="block text-[15px] font-semibold">{t1}</span>
      <span className="block text-[13px] text-ink-soft">{t2}</span>
    </span>
  )

  // Your app couldn't get into the call: why, and what can be done (a call you started that nobody answered can be hung up from here)
  if (problem && !here) {
    const again = (listenOnly = false) => { clearProblem(); void (call ? useDmCallStore.getState().answer(channelId, { listenOnly }) : start(channelId, { listenOnly })) }
    const yours = call?.startedBy === me && !inIt.some((p) => p.userId !== me)
    const close = yours ? <button onClick={() => void useDmCallStore.getState().cancel(channelId)} className={`${barButton} bg-leave text-on-leave hover:bg-leave/90`}><LeaveIcon />{t('Cancel')}</button>
      : <button onClick={clearProblem} className={outlined}>{t('Close')}</button>
    if (problem.kind === 'blocked') {
      const help = blockedHelp('microphone')
      return frame('danger', false, words(t('Your microphone is blocked'), help ? t('{{steps}} You can listen without it.', { steps: help }) : t('Allow it from the icon to the left of the address, then try again. You can listen without it.')), <>
        <button onClick={() => again(true)} className={outlined}>{t('Join to listen')}</button>
        <button onClick={() => again()} className={outlined}>{t('Try again')}</button>
        {close}
      </>)
    }
    if (problem.kind === 'outdated') return frame('danger', false, words(t('Reload Slandr to call'), t('Voice has moved since this page was opened.')), <button onClick={() => window.location.reload()} className={outlined}>{t('Reload')}</button>)
    if (problem.kind === 'failed') {
      return frame('danger', false, words(t('Couldn’t connect to the call'), t('Something between you and {{host}} is blocking calls. Text chat still works.', { host: window.location.hostname })), <>
        <button onClick={() => again()} className={outlined}>{t('Try again')}</button>{close}
      </>)
    }
    return frame('danger', false, words(call ? t('Couldn’t join the call') : t('Couldn’t start the call'), problem.message), close)
  }
  if (unanswered && !call) {
    return frame('warn', false, <>
      <span className="flex shrink-0 text-warn"><PhoneMissedIcon size={20} /></span>
      {words(group ? t('Nobody answered') : t('{{name}} didn’t answer', { name: first }), group ? t('They’ll see a missed call here and in their notifications.') : t('{{name}} will see a missed call here and in their notifications.', { name: first }))}
    </>, <>
      <button onClick={() => closeUnanswered(channelId)} className={outlined}>{t('Close')}</button>
      <button onClick={() => void start(channelId)} className={`${barButton} bg-accent text-on-accent hover:bg-accent-dark`}>{t('Call again')}</button>
    </>)
  }
  if (!call) return null
  // Calling, and nobody has answered yet: you're in the call alone while it rings
  if (here && call.startedBy === me && call.ringingUntil && faces.filter((id) => id !== me).length === 0) {
    const ringing = clockSince(call.startedAt, now)
    return frame('accent', true, words(t('Calling {{name}}…', { name: group ? title : first }), t('Ringing · {{time}}. After {{count}} seconds it’s a missed call.', { time: ringing, count: DM_RING_SECONDS })), <>
      <button onClick={toggleMute} aria-pressed={muted} className={outlined}>{muted ? <MicOffIcon /> : <MicIcon />}{muted ? t('Unmute') : t('Mute')}</button>
      <button onClick={() => void leave()} className={`${barButton} bg-leave text-on-leave hover:bg-leave/90`}><LeaveIcon />{t('Cancel')}</button>
    </>)
  }
  if (here) {
    const alone = faces.filter((id) => id !== me).length === 0
    // Left alone in a DM's call: it waits for them three minutes (their connection may be coming back), then ends
    const ends = call.aloneUntil ? Math.max(0, Math.ceil((new Date(call.aloneUntil).getTime() - now) / 60_000)) : null
    // "a minute" for 1 or less, as before: the count never goes under one
    // (0.10.0 E3-4 fix round 2, R2-S3: an encrypted call this device has paused says why, in place of the usual line)
    const sub = paused ? t(CALL_PAUSED) : alone && ends !== null ? t('only you here now: the call ends in {{count}} minutes', { count: Math.max(1, ends), defaultValue_one: 'only you here now: the call ends in a minute' }) : alone ? t('only you here now') : t('the call has its own page')
    return frame(paused ? 'warn' : 'ok', true, <>{face(faces)}{words(t('In a call with {{name}}', { name: title }), paused ? sub : `${clockSince(call.startedAt, now)} · ${sub}`)}</>, <>
      <Link to={`/dms/${channelId}/call`} className={`${outlined} no-underline`}>{t('Open the call')}</Link>
      <button onClick={() => void leave()} className={`${barButton} bg-leave text-on-leave hover:bg-leave/90`}><LeaveIcon />{t('Leave')}</button>
    </>)
  }
  // Joining answers it, if it was ringing you here
  const joinIt = (video: boolean) => void useDmCallStore.getState().answer(channelId, { video })
  // You're in it on another device (your phone answered): joining here moves it to this one
  if (me && inIt.some((p) => p.userId === me)) {
    return frame('ok', true, <>{face(inIt.map((p) => p.userId))}{words(t('In a call with {{name}} on another device', { name: title }), `${clockSince(call.startedAt, now)} · ${t('joining here moves it to this one')}`)}</>, <>
      <button onClick={() => joinIt(false)} className={`${barButton} bg-ok text-paper`}><PhoneIcon />{t('Join here')}</button>
    </>)
  }
  const there = faces.map((id) => { const n = people.get(id)?.name; return n ? firstName(n) : t('Someone') })
  const starter = people.get(call.startedBy)?.name
  const t1 = there.length ? t('{{names}} are in a call', { names: andList(there), count: there.length, defaultValue_one: '{{names}} is in a call' })
    : starter ? t('{{name}} started a call', { name: firstName(starter) }) : t('Someone started a call')
  const mins = minutesSince(call.startedAt, now)
  const since = mins < 1 ? t('just now') : t('{{count}} min', { count: mins })
  const t2 = group ? `${since} · ${t('anyone in {{group}} can join', { group: title })}` : since
  return frame('ok', true, <>{face(faces)}{words(t1, t2)}</>, <>
    <button onClick={() => joinIt(true)} className={outlined}><CameraIcon />{t('Join with camera')}</button>
    <button onClick={() => joinIt(false)} className={`${barButton} bg-ok text-paper`}><PhoneIcon />{t('Join')}</button>
  </>)
}

/**
 * A call's line in the history (board 18.21), centred like the other events: "Call · 12 min · You called Mara at 8:40
 * PM", "Missed call from Mara · 6:12 PM · Call back", "Mara missed your call", "Mara started a call".
 */
export function CallLineRow({ id, channelId, event, author, me, people, other, createdAt, newDay, dayClass }: {
  id: string; channelId: string; event: GroupEvent; author: { id: string; name: string } | null; me: string
  people: Map<string, Pick<DmPerson, 'name'>>; other?: string; createdAt: string; newDay: boolean; dayClass: string
}) {
  const { t } = useTranslation()
  const words = callWords(event, author, me, people, other)
  // The line's second part with the call's time in it, whole (lib/groups' callWords: "You called Mara at 8:40 PM", the time alone)
  const sub = words.subAt(clockTime(event.call?.startedAt ?? createdAt))
  return (
    <div id={`message-${id}`} data-row={id}>
      {newDay && <DayDivider when={createdAt} className={dayClass} />}
      <p className="my-2 flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 px-4 text-center text-[13px] text-muted">
        <span className={`mr-1 flex shrink-0 ${words.missed ? 'text-danger' : 'text-ok'}`}>{words.missed ? <PhoneMissedIcon size={15} /> : <PhoneIcon size={15} />}</span>
        <b className="font-semibold text-ink">{words.text}</b>
        <span>· {sub}</span>
        {words.callBack && <><span aria-hidden="true">·</span><button onClick={() => void useDmCallStore.getState().call(channelId)} className="font-semibold text-accent-ink underline">{t('Call back')}</button></>}
      </p>
    </div>
  )
}
