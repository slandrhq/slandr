import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { backToJoin } from '../../lib/backToJoin'
import { Link, useMatch } from 'react-router-dom'
import type { VoiceParticipant } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { useMember } from '../../lib/people'
import { CallPeople, useCallMembers, useCallPlace } from '../../lib/callPlace'
import { useAuthStore } from '../../stores/authStore'
import { MIC_QUIET_SHORT, MIC_QUIET_WORDS, useVoiceStore } from '../../stores/voiceStore'
import { Avatar } from '../ui/Avatar'
import { CameraIcon, CameraOffIcon, HeadphonesIcon, HeadphonesOffIcon, LeaveIcon, MediaIcons, MicIcon, MicOffIcon, ShareScreenIcon, StateIcons, StopShareIcon, WarningIcon, voiceStateWords } from './icons'
import { useVideoControls } from './Video'
import { VoicePersonCard, pointRect } from './VoicePersonCard'
import { CallStatus, deafenedByWords, micWhy, mutedByWords, useConnectionLabel, useSelfLock } from './CallBanner'
import { motionNow, useDesktop } from '../../lib/media'
import { labelList } from '../../lib/clock'
import { useKeptInside } from '../../lib/keepInside'
import { useMenu } from '../layout/useMenu'
import { Reason } from './Reason'
import { CallMenu } from './CallMenu'
import { ShareMenuItems, firstItem, shareWithDevices, useShareRoute } from './ShareChoice'
import { HandBadge, WaitMark } from './TalkLine'

// These two lived here until a phone's banner needed them without the rest of this file (0.9.13)
export { useConnectionLabel, useSelfLock } from './CallBanner'
import type { Channel } from '../../lib/types'

const NOBODY: VoiceParticipant[] = []

/** Loads who is in a server's voice and stage channels, once it has some and voice is on. */
export function useVoiceState(serverId: string) {
  const enabled = useInstanceStore((s) => !!s.info?.voiceEnabled)
  const hasVoice = useServerStore((s) => !!s.channels[serverId]?.some((c) => c.type === 'voice' || c.type === 'stage'))
  const loaded = useVoiceStore((s) => !!s.loaded[serverId])
  useEffect(() => {
    if (enabled && hasVoice && !loaded) inBackground(useVoiceStore.getState().loadServer(serverId))
  }, [enabled, hasVoice, loaded, serverId])
  // Names and avatars come from the people cache (0.9.0), fetched as needed.
  return enabled
}

/** Someone in voice, as their server knows them; in a DM or a group's call (0.9.18), as the conversation does. */
export function useVoicePerson(serverId: string, userId: string) {
  const provided = useContext(CallPeople)
  const member = useMember(provided ? '' : serverId, userId)
  return provided ? provided.get(userId) : member
}

/** Whether someone is talking now (only known in your own call). */
export function useSpeaking(channelId: string, p: VoiceParticipant) {
  return useVoiceStore((s) => s.connection?.channelId === channelId && !!s.speaking[p.userId] && !p.muted && !p.deafened && !p.serverMuted && !p.serverDeafened)
}

/** A right click (a long press on a phone) on someone in a call: their card, as the call's own screen opens it. Not your own. */
const cardOn = (mine: boolean, p: VoiceParticipant, onPerson?: (p: VoiceParticipant, rect: DOMRect) => void) => (mine || !onPerson ? undefined : (e: React.MouseEvent<HTMLElement>) => {
  e.preventDefault()
  e.stopPropagation()
  onPerson(p, pointRect(e))
})

function PersonRow({ serverId, channelId, p, onLive, onPerson }: { serverId: string; channelId: string; p: VoiceParticipant; onLive?: (userId: string) => void; onPerson?: (p: VoiceParticipant, rect: DOMRect) => void }) {
  const { t } = useTranslation()
  const mine = useAuthStore((s) => s.user?.id) === p.userId
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const name = member?.name ?? t('Someone')
  return (
    <li className="flex h-[30px] items-center gap-2" aria-label={labelList([name, voiceStateWords(p, speaking)])} onContextMenu={cardOn(mine, p, onPerson)}>
      <span className={`flex shrink-0 rounded-avatar border-2 ${speaking ? 'speaking-ring border-accent' : 'border-transparent'}`}>
        <Avatar id={p.userId} name={name} image={member?.image} size={18} speaking={speaking} />
      </span>
      <span className={`min-w-0 flex-1 truncate text-[13px] ${speaking ? 'font-semibold' : 'font-medium'}`}>{name}</span>
      <MediaIcons p={p} onLive={onLive && (() => onLive(p.userId))} liveLabel={mine ? t('Open your screen share') : t('Watch {{name}}’s screen share', { name })} />
      <StateIcons p={p} />
      {/* In line to talk, for everyone; in the new-member wait, for them and for moderators (0.9.18, part seven) */}
      <HandBadge channelId={channelId} userId={p.userId} />
      <WaitMark channelId={channelId} userId={p.userId} />
    </li>
  )
}

/** Someone in voice as an avatar only (0.7.7): their name on hover, in words for screen readers. */
function PersonAvatar({ serverId, channelId, p, size, onPerson }: { serverId: string; channelId: string; p: VoiceParticipant; size: number; onPerson?: (p: VoiceParticipant, rect: DOMRect) => void }) {
  const { t } = useTranslation()
  const mine = useAuthStore((s) => s.user?.id) === p.userId
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const name = member?.name ?? t('Someone')
  const words = voiceStateWords(p, speaking)
  const state = p.serverDeafened || p.deafened ? 'deaf' : p.serverMuted || p.muted ? 'mute' : null
  return (
    <li className="group/person relative" aria-label={labelList([name, words])} onContextMenu={cardOn(mine, p, onPerson)}>
      <span className={`flex rounded-avatar border-2 ${speaking ? 'speaking-ring border-accent' : 'border-transparent'}`}>
        <Avatar id={p.userId} name={name} image={member?.image} size={size} speaking={speaking} />
      </span>
      {state && (
        <span aria-hidden="true" className={`absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-sidebar ${p.serverMuted || p.serverDeafened ? 'text-danger' : 'text-muted'}`}>
          {state === 'deaf' ? <HeadphonesOffIcon size={11} /> : <MicOffIcon size={11} />}
        </span>
      )}
      <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-[13px] font-semibold text-paper group-hover/person:block">{name}</span>
    </li>
  )
}

/** The people in a voice channel, under its name in the channel list: a list, or avatars only (0.7.7). */
export function VoiceChannelPeople({ serverId, channelId, compact = false, large = false, onLive, onPerson }: { serverId: string; channelId: string; compact?: boolean; large?: boolean; onLive?: (userId: string) => void; onPerson?: (p: VoiceParticipant, rect: DOMRect) => void }) {
  const { t } = useTranslation()
  const people = useVoiceStore((s) => s.participants[channelId])
  if (!people?.length) return null
  if (compact) return (
    <ul className={`flex flex-wrap pb-2 pl-[34px] pr-2 pt-0.5 ${large ? 'gap-2.5' : 'gap-1.5'}`} aria-label={t('In this channel: {{count}} people', { count: people.length, defaultValue_one: 'In this channel: {{count}} person' })}>
      {people.map((p) => <PersonAvatar key={p.userId} serverId={serverId} channelId={channelId} p={p} size={large ? 36 : 26} onPerson={onPerson} />)}
    </ul>
  )
  return (
    <ul className="pb-1.5 pl-[34px] pr-2" aria-label={t('In this channel')}>
      {people.map((p) => <PersonRow key={p.userId} serverId={serverId} channelId={channelId} p={p} onLive={onLive} onPerson={onPerson} />)}
    </ul>
  )
}

/** "3" or "3/8" after a voice channel's name (red when full). */
export function VoiceCount({ channelId, limit: own, ceiling }: { channelId: string; limit?: number | null; ceiling?: number }) {
  const { t } = useTranslation()
  const count = useVoiceStore((s) => s.participants[channelId]?.length ?? 0)
  // People in one call (0.9.18, slice 7b): the instance's number for any one call shows once it's reached, or under the channel's own
  const limit = own ? Math.min(own, ceiling ?? own) : ceiling && count >= ceiling ? ceiling : null
  if (!limit && !count) return null
  const full = !!limit && count >= limit
  // A full call's count in the danger ink: the plain danger red is under 4.5:1 on a dark theme's selected row (slice 7b)
  return (
    <span className={`shrink-0 text-xs font-medium ${full ? 'text-danger-ink' : 'text-muted'}`} aria-label={limit ? (full ? t('{{people}} of {{limit}}, full', { people: count, limit }) : t('{{people}} of {{limit}}', { people: count, limit })) : t('{{count}} in voice', { count })}>
      {limit ? `${count}/${limit}` : count}
    </span>
  )
}

const pressed = (on: boolean) =>
  on ? 'border-danger-line bg-danger-soft text-danger-ink' : 'border-edge bg-surface text-ink hover:bg-hover'
const lit = (on: boolean) =>
  on ? 'border-accent bg-accent-soft text-accent-ink' : 'border-edge bg-surface text-ink hover:bg-hover'
// The voice bar's buttons sit on the column itself, so they're filled.
const IDLE = 'border-transparent bg-selected text-ink hover:bg-track'
const barPressed = (on: boolean) => (on ? pressed(true) : IDLE)
const barLit = (on: boolean) => (on ? lit(true) : IDLE)
// One that can't be used now (a moderator's lock, a limit reached, no microphone): dashed, as in the call's toolbar
const BLOCKED = 'cursor-not-allowed border-dashed border-edge bg-transparent text-muted'

/** Your microphone closed and wouldn't open again, or gives no sound: said in the call and in Voice settings, with a way back. */
export function MicLostAlert({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  const lost = useVoiceStore((s) => s.connection?.micLost ?? false)
  if (!lost) return null
  return (
    <div role="alert" className={`flex items-start gap-2.5 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-sm text-danger-ink ${className}`}>
      <span className="mt-px flex"><WarningIcon /></span>
      <span className="flex-1">{lost === 'silent' ? t('Your microphone isn’t giving any sound, so nobody can hear you. It may be muted on the headset or in your system.') : t('Your microphone stopped, so nobody can hear you. Another app may be using it, or it was unplugged.')}</span>
      <button onClick={() => void useVoiceStore.getState().applySettings()} className="shrink-0 font-semibold underline">{t('Try again')}</button>
    </div>
  )
}

// Puts the quiet microphone's note away for the rest of the call. 44 px below 768 px, as every touch target
function DismissQuiet() {
  const { t } = useTranslation()
  return (
    <button type="button" onClick={() => useVoiceStore.getState().dismissQuietMic()} aria-label={t('Dismiss')} title={t('Dismiss')}
      className="-my-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink md:h-6 md:w-6">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </button>
  )
}

/**
 * Your microphone is open and live but hears nothing at all (0.9.15): said
 * quietly on the call's page and in Voice settings (the voice bar and a
 * phone's banner say it too), until a sound arrives or you mute, or you
 * dismiss it. Not an alert: it was said aloud once already (lib/voiceRoom).
 */
export function MicQuietNote({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  const quiet = useVoiceStore((s) => !!s.connection?.micQuiet)
  if (!quiet) return null
  return (
    <div data-mic-quiet="" className={`flex items-start gap-2.5 rounded-xl border border-line bg-surface py-2.5 pl-3.5 pr-2 text-sm text-ink-soft ${className}`}>
      <span className="mt-px flex shrink-0 text-muted"><MicOffIcon size={16} /></span>
      <span className="flex-1">{t(MIC_QUIET_WORDS)}</span>
      <DismissQuiet />
    </div>
  )
}

/** A value while there is a call; after it, the last one it had. When a call ends the store forgets your microphone, a moderator's
 *  locks, your camera and your share at once, and the bar would redraw (Mute in the muted tint, a dashed control solid) as it slides away. */
function useKept<T>(value: T, live: boolean) {
  const kept = useRef(value)
  if (live) kept.current = value
  return kept.current
}

// How long the bar takes to slide away (index.css: voice-bar-out), and the
// call a bar has already slid in for: one drawn again for the same call (the
// channel list is redrawn from page to page) is simply there.
const SLIDE_OUT_MS = 200
let slidIn: string | null = null

/**
 * One of the voice bar's controls: an icon, named by its label. One that
 * can't be used now is dashed and says why, drawn over it as in the call's
 * toolbar: on hover, on keyboard focus and on a tap.
 */
function BarButton({ label, title = label, icon, onClick, look, on, why, ring = false }: {
  label: string; title?: string; icon: React.ReactNode; onClick: () => void; look: string; on: boolean
  // Why it can't be used now. With one, the control is dashed and a press only says this
  why?: string | null
  ring?: boolean
}) {
  const blocked = !!why
  const { open, setOpen, ref } = useMenu<HTMLButtonElement>()
  // Kept inside the row of controls, so inside the column, and no wider than the row (--bar-row)
  const kept = useKeptInside<HTMLSpanElement>(blocked, () => ref.current?.parentElement)
  const id = useId()
  useEffect(() => { if (!blocked) setOpen(false) }, [blocked, setOpen])
  return (
    // The reason is drawn from inside the button, so the row's five stay the same width. Its name often is the reason already: then it isn't read out twice
    <button ref={ref} type="button" onClick={() => (blocked ? setOpen(true) : onClick())} aria-pressed={on} aria-disabled={blocked || undefined} aria-label={label}
      aria-describedby={blocked && why !== label ? id : undefined} title={blocked ? undefined : title}
      className={`group/slot relative flex h-10 min-w-0 flex-1 items-center justify-center rounded-10 border transition-shadow duration-150 ${ring ? 'shadow-[0_0_0_2px_rgb(var(--accent))]' : ''} ${blocked ? BLOCKED : look}`}>
      {icon}
      {blocked && <Reason id={id} open={open} kept={kept} max="max-w-[var(--bar-row)]"><span className="block font-semibold">{why}</span></Reason>}
    </button>
  )
}

/**
 * The voice bar's Share where it offers a small menu (0.10.2: Screen or window / Capture device, outside the desktop
 * app's own picker): BarButton's look and size, and its menu over the bar's row (the row is what it's placed against:
 * as wide as the row, so inside the column whatever its width).
 */
function BarMenuButton({ label, icon, look, items }: { label: string; icon: React.ReactNode; look: string; items: (close: () => void) => React.ReactNode }) {
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const button = useRef<HTMLButtonElement>(null)
  // An item chosen: the keyboard back on Share (where a dialog the item opens returns it)
  const close = () => { setOpen(false); button.current?.focus({ preventScroll: true }) }
  return (
    // No box of its own: the button is one of the row's five, the same size as the others
    <span ref={ref} className="contents">
      <button ref={button} type="button" onClick={() => setOpen(!open)} aria-label={label} title={open ? undefined : label} aria-haspopup="menu" aria-expanded={open}
        className={`relative flex h-10 min-w-0 flex-1 items-center justify-center rounded-10 border transition-shadow duration-150 ${look}`}>
        {icon}
      </button>
      {open && (
        <div ref={firstItem} role="menu" aria-label={label} className="absolute inset-x-0 bottom-full z-40 mb-2 rounded-2xl border border-edge bg-surface p-2 text-left shadow-lift-1 animate-from-bottom">
          {items(close)}
        </div>
      )}
    </span>
  )
}

/**
 * In voice while reading anything else (3.9): where you are and the way
 * back, and mute, deafen, camera, share and leave. Docked at the foot of the
 * channel list in every server and of the conversation list (`dms`: that
 * column's own padding), the column's full width under a hairline, with the
 * list scrolling above it (0.9.13). On the call's own page the toolbar has
 * all of that, so the bar is its status alone; a stage's page keeps the
 * whole bar, since a stage has no Deafen of its own. It slides in from the
 * left edge when you join a call and back out when the call ends.
 */
export function VoiceBar({ dms = false }: { dms?: boolean }) {
  const { t } = useTranslation()
  const connection = useVoiceStore((s) => s.connection)
  const muted = useKept(useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic), !!connection)
  const deafened = useVoiceStore((s) => s.deafened)
  const talking = useVoiceStore((s) => s.talking)
  const audioBlocked = useKept(useVoiceStore((s) => s.audioBlocked), !!connection)
  const moderatedBy = useKept(useVoiceStore((s) => s.moderatedBy), !!connection)
  // Where the call is: a voice channel, or a DM or a group's call (0.9.18, "Call · Mara")
  const where = useCallPlace()
  const channel = where?.channel
  const status = useConnectionLabel()
  const locked = useKept(useSelfLock(), !!connection)
  const video = useKept(useVideoControls(), !!connection)
  const shareRoute = useShareRoute()
  // The channel page you're on, if you're on one: the call's own page shows less of the bar
  const page = useMatch('/channels/:serverId/:channelId')
  const dmPage = useMatch('/dms/:channelId/call')
  // What the bar says, kept from the last time there was a call, to draw while it slides away.
  const said = useRef<{ connection: NonNullable<typeof connection>; status: NonNullable<typeof status>; name: string; place: string; link: string; hasVideo: boolean; type?: Channel['type']; gated: boolean; dm: boolean } | null>(null)
  const live = !!connection && !!status && !!where
  if (live) said.current = { connection, status, name: where.name, place: where.place, link: where.link, hasVideo: video.canVideo, type: channel?.type, gated: !!channel?.gated, dm: where.dm }
  const call = connection ? `${connection.serverId}/${connection.channelId}` : null
  // Sliding in: only for a call this bar hasn't been seen for yet.
  const [entering] = useState(() => call !== null && slidIn !== call)
  const [arrived, setArrived] = useState(false)
  // Before the bar is first painted: one frame of it whole, and then gone to slide in, is a flicker
  useLayoutEffect(() => { if (call) { if (slidIn !== call) setArrived(true); slidIn = call } }, [call])
  // Sliding out: it stays drawn that long after the call ends.
  const [drawn, setDrawn] = useState(live)
  if (live && !drawn) setDrawn(true)
  useEffect(() => {
    if (live || !drawn) return
    slidIn = null
    // A moment past the slide's end, so it is never cut short; with Motion off nothing plays, so there is nothing to wait for
    const timer = setTimeout(() => setDrawn(false), motionNow() === 'off' ? 0 : SLIDE_OUT_MS + 30)
    return () => clearTimeout(timer)
  }, [live, drawn])
  if ((!live && !drawn) || !said.current) return null
  const { toggleMute, toggleDeafen, leave, startAudio, applySettings } = useVoiceStore.getState()
  const { connection: on, status: state, name, place, link, hasVideo, type, gated, dm } = said.current
  // A voice channel's own page has the toolbar, the microphone alert and Turn on sound: the bar is its status alone there
  // (not while that page is asking your age instead of showing the call). A conversation's call page too (0.9.18)
  const statusOnly = dm ? dmPage?.params.channelId === on.channelId
    : type === 'voice' && !gated && page?.params.serverId === on.serverId && page?.params.channelId === on.channelId
  const speaking = talking && live
  // Who locked your microphone or your sound, as the call's toolbar names them ("a moderator" when not known, a message of its own)
  const by = moderatedBy
  // Why the microphone can't be used, in the call's own words
  const muteWhy = micWhy(on, locked, by, type)
  // While the call is coming back, or not there yet, the camera and the share wait for it: dashed, not gone, so the row keeps its places
  const waiting = on.status === 'connected' ? null : on.status === 'reconnecting' ? t('Reconnecting…') : t('Connecting…')
  const cameraLabel = video.cameraLocked ? t('Camera off by a moderator') : video.camera ? t('Camera on') : video.cameraFull ? t('All cameras are in use') : t('Turn on camera')
  const cameraWhy = video.cameraLocked || video.cameraFull ? cameraLabel : waiting
  const shareLabel = video.sharing ? t('Stop sharing') : video.shareLocked ? t('Screen share stopped by a moderator')
    : video.shareFullAt === 'channel' ? t('Someone is already sharing') : video.shareFull ? t('All screen shares are in use') : t('Share screen')
  const shareWhy = !video.sharing && (video.shareFull || video.shareLocked) ? shareLabel : waiting
  // The column's rows start this far in; the bar's words start with them
  const inset = dms ? 'px-3' : 'pl-2.5 pr-1'
  const status_ = <CallStatus state={state} place={place} speaking={speaking} />
  return (
    // Its height opens and closes with the slide, so the list above isn't jolted.
    <div aria-hidden={!live || undefined}
      className={`voice-bar shrink-0 ${dms ? '-mx-3' : '-mx-4'} ${!live ? 'voice-bar-out pointer-events-none' : entering || arrived ? 'voice-bar-in' : ''}`}>
      {/* Cut on every side, for the slide, as it always was; but the box reaches 160 px above the bar (the margin takes back what the
          padding adds, so the row is the bar's height still), and a control's reason rises into that room, over the list. The room
          takes no pointer: the list under it is pressed and scrolled as before. The bar does, while there is a call */}
      <div className="pointer-events-none -mt-40 min-h-0 overflow-hidden pt-40">
        <section aria-label={t('Voice connection')} className={`voice-bar-card flex flex-col gap-2 border-t border-line py-2.5 ${live ? 'pointer-events-auto' : ''} ${dms ? 'px-3' : 'px-4'}`}>
          {statusOnly
            ? <div className={`flex min-h-10 items-center gap-2.5 ${inset}`}>{status_}</div>
            : (
              // The call's menu at the row's end (0.9.16): Voice settings, Report a call problem. On the call's own page its head has it
              <div className="flex items-center gap-1">
                <Link to={link} className={`flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-ink no-underline row-bar hover:bg-hover ${inset}`}>{status_}</Link>
                {live && <CallMenu up />}
              </div>
            )}
          {/* On a voice channel's own page the microphone's alert and its quiet note are the page's, by the call */}
          {state.hint && !(statusOnly && (state.micLost || state.quiet)) && (state.quiet
            ? <div className={`flex items-start gap-1 ${inset}`}><p className="flex-1 text-[13px] leading-snug text-muted">{state.hint}</p><DismissQuiet /></div>
            : <p className={`text-[13px] leading-snug text-muted ${inset}`}>{state.hint}</p>)}
          {!statusOnly && state.micLost && (
            <button onClick={() => void applySettings()} className="h-9 w-full shrink-0 rounded-10 bg-accent text-[13px] font-semibold text-on-accent">{t('Try again')}</button>
          )}
          {!statusOnly && audioBlocked && (
            <button onClick={() => void startAudio()} className="h-9 w-full shrink-0 rounded-10 bg-accent text-[13px] font-semibold text-on-accent">{t('Turn on sound')}</button>
          )}
          {/* One row that fills the column: mute, deafen, camera and share (where
              the channel has video), and leaving, in the one red. While you're
              talking, the microphone wears the accent's ring. */}
          {!statusOnly && (
            <div className={`relative flex gap-1.5 ${dms ? '[--bar-row:calc(var(--column-w)-1.5rem)]' : '[--bar-row:calc(var(--column-w)-2rem)]'}`}>
              <BarButton label={locked.mute ? mutedByWords(by) : muted ? t('Unmute') : t('Mute')} title={muted ? t('Unmute') : speaking ? t('Mute (you’re talking)') : t('Mute')}
                onClick={toggleMute} on={muted || locked.mute} why={muteWhy} ring={speaking} look={barPressed(muted || locked.mute)}
                icon={muted || locked.mute ? <MicOffIcon /> : <MicIcon />} />
              <BarButton label={locked.deafen ? deafenedByWords(by) : deafened ? t('Undeafen') : t('Deafen')}
                onClick={toggleDeafen} on={deafened || locked.deafen} why={locked.deafen ? deafenedByWords(by) : null} look={barPressed(deafened || locked.deafen)}
                icon={deafened || locked.deafen ? <HeadphonesOffIcon /> : <HeadphonesIcon />} />
              {hasVideo && (
                <>
                  <BarButton label={cameraLabel} onClick={video.toggleCamera} on={video.camera} why={cameraWhy} look={barLit(video.camera)}
                    icon={video.camera ? <CameraIcon /> : <CameraOffIcon />} />
                  {shareRoute === 'menu' && !video.sharing && !shareWhy
                    ? <BarMenuButton label={shareLabel} look={barLit(false)} icon={<ShareScreenIcon />} items={(close) => <ShareMenuItems onDone={close} />} />
                    : <BarButton label={shareLabel} onClick={shareRoute === 'picker-with-devices' ? shareWithDevices : video.toggleSharing} on={video.sharing} why={shareWhy} look={barLit(video.sharing)}
                        icon={video.sharing ? <StopShareIcon /> : <ShareScreenIcon />} />}
                </>
              )}
              <button type="button" onClick={() => void Promise.resolve(leave()).then(backToJoin)} aria-label={t('Leave {{name}}', { name })} title={t('Leave {{name}}', { name })}
                className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-10 border border-transparent bg-leave text-on-leave hover:bg-leave/90">
                <LeaveIcon />
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

/**
 * Home on a computer (3.25): Home has no channel list for the voice bar, so
 * a strip under its header while you're in voice. Clicking it goes back to
 * the call. (A phone has CallBanner, under every page's header.)
 */
export function HomeVoiceBar() {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const connection = useVoiceStore((s) => s.connection)
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  // One empty list, not a new one each time (the store would see a change).
  const people = useVoiceStore((s) => (s.connection ? s.participants[s.connection.channelId] : undefined)) ?? NOBODY
  const where = useCallPlace()
  const members = useCallMembers(connection?.serverId ?? null, people.map((p) => p.userId))
  const status = useConnectionLabel()
  const locked = useSelfLock()
  if (!desktop || !connection || !status || !where) return null
  const { toggleMute, leave } = useVoiceStore.getState()
  const name = where.name
  const label = status.quiet ? t(MIC_QUIET_SHORT) : status.count !== undefined ? t('Connected · {{count}} here', { count: status.count }) : status.label
  return (
    <div aria-label={t('Voice connection')} className="flex h-14 shrink-0 items-center gap-1.5 border-b border-accent/30 bg-accent-soft pl-1 pr-2">
      <Link to={where.link} aria-label={t('Back to {{name}}, {{count}} people', { name, count: people.length, defaultValue_one: 'Back to {{name}}, {{count}} person' })}
        className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-ink no-underline">
        <span aria-hidden="true" className="flex pl-1.5">
          {people.slice(0, 3).map((p) => {
            const m = members.get(p.userId)
            return <span key={p.userId} className="-ml-1.5 rounded-avatar border-2 border-accent-soft"><Avatar id={p.userId} name={m?.name} image={m?.image} size={22} /></span>
          })}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{where.dm ? where.place : name}</span>
          <span className={`block truncate text-xs ${status.quiet ? 'text-ink-soft' : status.tone}`}>{label}</span>
        </span>
      </Link>
      <button onClick={toggleMute} aria-pressed={muted || locked.mute} aria-label={locked.mute ? t('Muted by a moderator') : muted ? t('Unmute') : t('Mute')} disabled={!connection.hasMic || locked.mute}
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border disabled:opacity-60 ${pressed(muted || locked.mute)}`}>
        {muted || locked.mute ? <MicOffIcon size={20} /> : <MicIcon size={20} />}
      </button>
      <button onClick={() => void Promise.resolve(leave()).then(backToJoin)} aria-label={t('Leave {{name}}', { name })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill bg-leave text-on-leave hover:bg-leave/90">
        <LeaveIcon size={20} />
      </button>
    </div>
  )
}

/**
 * Someone's card opened from the channel list (a right click on them under
 * a voice channel): the same card the call's own screen opens, with their
 * volume for you and, for moderators, what can be done about them.
 */
export function VoiceListPersonCard({ serverId, channel, userId, anchor, onClose }: { serverId: string; channel: Channel; userId: string; anchor: DOMRect; onClose: () => void }) {
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  const member = useVoicePerson(serverId, userId)
  const person = useVoiceStore((s) => s.participants[channel.id]?.find((p) => p.userId === userId))
  // They left the call: nothing to act on.
  useEffect(() => { if (!person) onClose() }, [person, onClose])
  if (!person) return null
  return <VoicePersonCard serverId={serverId} serverName={serverName} channel={channel} member={member} person={person} userId={userId} anchor={anchor} onClose={onClose} />
}
