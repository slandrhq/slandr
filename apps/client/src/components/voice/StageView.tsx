import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Permissions, STAGE_TOPIC_MAX, type ServerEvent, type StageState, type VoiceParticipant } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useDesktop, useWide } from '../../lib/media'
import { useMembers } from '../../lib/people'
import { useTitle } from '../../lib/title'
import { leftCallPage, useTiles } from '../../lib/tileMotion'
import type { Channel } from '../../lib/types'
import { useChannelSubscription } from '../../hooks/useChannelSubscription'
import { useAuthStore } from '../../stores/authStore'
import { useChannelCan, useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { useEventStore } from '../../stores/eventStore'
import { PhoneBar } from '../layout/PhoneBar'
import { FitText, headName } from '../ui/FitText'
import { DotsIcon, SheetAction, SheetTitle } from '../layout/PhoneSettings'
import { Avatar } from '../ui/Avatar'
import { CheckboxInput } from '../ui/Checkbox'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { EmptyMark, emptySentence } from '../ui/EmptyState'
import { Modal, inputClass, labelClass, primaryButton, reach, reachPill, secondaryButton } from '../ui/Modal'
import { Sheet } from '../ui/Sheet'
import { Composer } from '../chat/Composer'
import { MessageList } from '../chat/MessageList'
import { useSpeaking, useVoiceState } from './VoiceSidebar'
import { CallBanner } from './CallBanner'
import { StateIcons, namePill } from './icons'
import { Soundboard, SoundboardIcon, useSoundboard } from './Soundboard'
import { clockTime, dayAheadName, dayOf, useToday } from '../../lib/clock'

/**
 * A stage room (0.9.11): a voice channel with an audience. The people on
 * stage are heard by everyone; everyone else in the call listens, and can
 * raise a hand to ask to speak. Whoever holds Manage stage starts it with
 * a topic, ends it, and brings people on and off. A text chat sits beside
 * it and stays when the stage ends.
 */
const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
export const StageIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><circle cx="12" cy="12" r="2.5" /><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.6 4.6a10.5 10.5 0 0 0 0 14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8" /></svg>
)
const HandIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M8 13V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v9a6 6 0 0 1-6 6 6 6 0 0 1-5-2.5L4 15" /></svg>
)
// The phone sheet's two rows (0.9.13): a pencil for the topic, a stop for the end
const TopicIcon = () => <svg width="20" height="20" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
const EndIcon = () => <svg width="20" height="20" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" /></svg>
export const LiveTag = () => {
  const { t } = useTranslation()
  return (
    <span className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-pill bg-danger px-2 text-[11px] font-bold uppercase tracking-[.06em] text-on-danger"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-on-danger" />{t('Live')}</span>
  )
}
// The bar at the stage's foot (0.9.13). On a phone it reads from staying to going: what's on beside the chat's button, then a
// row for what you do while you're here, then a row for the ways out. From md the rows dissolve into the bar's one row, as before.
const barStatus = 'min-w-0 flex-1 basis-0 md:basis-60'
const barRow = 'flex w-full min-w-0 flex-wrap items-center gap-3 md:contents'
const NOT_LIVE: StageState = { live: false, topic: '', startedAt: null, startedBy: null, eventId: null, speakers: [], hands: [] }

// The next event's when (0.9.19): its day and time ("Next here · Friday, Dec 18, 6:00 PM"), or since when, while its time has come
function nextWhen(next: ServerEvent) {
  const t = i18n.t.bind(i18n)
  const time = clockTime(next.startsAt)
  if (next.live) return dayOf(next.startsAt) === dayOf(Date.now()) ? t('On now · started {{time}}', { time }) : t('On now · started {{day}}, {{time}}', { day: dayAheadName(next.startsAt), time })
  return t('Next here · {{day}}, {{time}}', { day: dayAheadName(next.startsAt), time })
}

export function StageView({ serverId, channel, onOpenChannels }: { serverId: string; channel: Channel; onOpenChannels: () => void }) {
  const { t } = useTranslation()
  const voiceOn = useVoiceState(serverId)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  useTitle(channel.name, serverName)
  const me = useAuthStore((s) => s.user?.id) ?? ''
  const stage = useVoiceStore((s) => s.stages[channel.id]) ?? NOT_LIVE
  const people = useVoiceStore((s) => s.participants[channel.id]) ?? []
  const connection = useVoiceStore((s) => s.connection)
  const problem = useVoiceStore((s) => (s.problem?.channelId === channel.id ? s.problem.problem : null))
  const muted = useVoiceStore((s) => s.muted)
  // A moderator's mute on you (a deafen is one too): the bar's Unmute is dashed and the line beside it says why, as the call's toolbar does
  const locked = people.some((p) => p.userId === me && (p.serverMuted || p.serverDeafened))
  const deafLocked = people.some((p) => p.userId === me && p.serverDeafened)
  const moderatedBy = useVoiceStore((s) => s.moderatedBy)
  const { join, leave, toggleMute } = useVoiceStore.getState()
  const here = connection?.channelId === channel.id
  const inCall = here && (connection.status === 'connected' || connection.status === 'reconnecting')
  const joining = here && !inCall
  const manages = useChannelCan(serverId, channel.id, Permissions.MANAGE_STAGE)
  const canAsk = useChannelCan(serverId, channel.id, Permissions.REQUEST_TO_SPEAK)
  const canJoin = useChannelCan(serverId, channel.id, Permissions.CONNECT_VOICE)
  const canChat = useChannelCan(serverId, channel.id, Permissions.SEND_MESSAGES)
  const status = useChannelSubscription(serverId, channel.id)
  const [starting, setStarting] = useState(false)
  const [side, setSide] = useState<'chat' | 'hands'>('chat')
  const [chatOpen, setChatOpen] = useState(false)
  // Running the stage (0.9.13): a phone's header has a ⋯ that opens a sheet, and ending asks first at every width
  const [control, setControl] = useState<'sheet' | 'ending' | null>(null)
  const [error, setError] = useState('')
  // The soundboard (0.9.11) is for the people on stage: the audience hears it
  const hasSoundboard = useSoundboard(serverId)
  const [soundboard, setSoundboard] = useState(false)
  const base = `/api/servers/${serverId}/channels/${channel.id}/stage`
  const speakers = people.filter((p) => stage.speakers.includes(p.userId))
  // The speakers' tiles move as a call's do (lib/tileMotion). Here the stage is the room: coming up is arriving, going back to the audience is leaving
  const seats = useTiles(channel.id, speakers, [])
  useEffect(() => leftCallPage, [])
  // A speaker who left the call is still drawn while their tile slides out, so their name is still asked for
  const members = useMembers(serverId, [...people.map((p) => p.userId), ...stage.speakers, ...stage.hands, ...seats.tiles.filter((tile) => tile.phase === 'out').map((tile) => tile.p.userId)])
  // The next event here (0.9.11): shown while nothing is on, and what a start can be
  // Its day named again at midnight (Tomorrow becomes Today) and when the time zone moves (lib/clock)
  useToday()
  const loadEvents = useEventStore((s) => s.load)
  useEffect(() => { void loadEvents(serverId).catch(() => {}) }, [serverId, loadEvents])
  const next = useEventStore((s) => s.events[serverId]?.find((e) => e.channel?.id === channel.id && (e.live || new Date(e.startsAt).getTime() > Date.now()))) ?? null
  const nameOf = (id: string) => members.get(id)?.name ?? t('Someone')

  const onStage = stage.speakers.includes(me)
  const handUp = stage.hands.includes(me)
  const audience = people.filter((p) => !stage.speakers.includes(p.userId))
  // Everyone in the call, for the question before the stage ends
  const endsFor = people.length > 2 ? t('This ends it for all {{count}} people in {{channel}}: nobody is on stage, and the channel goes quiet. Everyone stays connected until they leave.', { count: people.length, channel: channel.name })
    : people.length === 2 ? t('This ends it for both people in {{channel}}: nobody is on stage, and the channel goes quiet. Everyone stays connected until they leave.', { channel: channel.name })
      : t('This ends it for the one person in {{channel}}: nobody is on stage, and the channel goes quiet. Everyone stays connected until they leave.', { channel: channel.name })
  useEffect(() => { if (!manages) setSide('chat') }, [manages])
  // The stage ended, or started again, while you're in its call: the view under you is swapped. A screen reader is told,
  // and if the control the keyboard was on went with the old view, its place stays in the stage (never on a button)
  const room = useRef<HTMLElement>(null)
  const wasLive = useRef(stage.live)
  const [said, setSaid] = useState('')
  useEffect(() => {
    // Out of the call nothing is said, and nothing said earlier is kept for the next time you join
    if (!inCall) { wasLive.current = stage.live; setSaid(''); return }
    if (wasLive.current === stage.live) return
    wasLive.current = stage.live
    setSaid(stage.live ? t('The stage is live again: {{topic}}', { topic: stage.topic }) : t('The stage has ended. You’re still connected.'))
    if (document.activeElement === document.body) room.current?.focus({ preventScroll: true })
  }, [stage.live, stage.topic, inCall, t])
  // The stage ended under you, or you no longer run it: the sheet, the question and the topic's dialog close
  useEffect(() => { if (!stage.live || !manages) { setControl(null); setStarting(false) } }, [stage.live, manages])

  const run = async (what: () => Promise<unknown>) => {
    setError('')
    try { await what() } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')) }
  }
  // On stage you join with a microphone; in the audience, to listen (no microphone is asked for).
  const enter = () => void join(serverId, channel.id, onStage ? {} : { listenOnly: true })
  const refused = problem?.kind === 'refused' ? problem.message : problem ? t('Couldn’t connect to voice. Try again.') : ''

  // The chat's button (below lg, where the chat isn't beside the stage): first in a phone's bar, last in a computer's
  const desktop = useDesktop()
  // The chat is beside the stage from 1024 px and behind a button below: drawn in one of the two only, so the stage
  // has one message box (two would each hold the draft they were made with)
  const wide = useWide()
  const chatButton = <button onClick={() => setChatOpen(true)} className={`${secondaryButton} lg:hidden`}>{t('Chat')}</button>
  const head = (
    <>
      <span className="flex shrink-0 text-muted"><StageIcon size={24} /></span>
      <FitText as="h1" text={channel.name} own steps={headName} className="font-display font-semibold tracking-tight" />
      {stage.live && <LiveTag />}
    </>
  )
  const chat = (
    <>
      {/* readHere: a stage is not the channel on screen, so its chat says it is being read, and a screen reader is told its new messages */}
      <MessageList serverId={serverId} channelId={channel.id} channelName={channel.name} readHere />
      {canChat
        ? <Composer serverId={serverId} channelId={channel.id} channelName={channel.name} disabled={status !== 'ready'} placeholder={t('Write…')} textOnly />
        : <p className="mx-4 mb-5 mt-2 rounded-14 border border-line bg-surface px-4 py-3 text-sm text-muted">{t('Your roles here don’t include Send messages.')}</p>}
    </>
  )
  const hands = (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
      {stage.hands.length === 0 && <p className="py-4 text-sm text-muted">{t('No hands up.')}</p>}
      {stage.hands.map((id) => (
        <div key={id} className="flex min-h-[60px] items-center gap-3 border-b border-line py-2">
          <Avatar id={id} name={nameOf(id)} image={members.get(id)?.image ?? null} size={36} />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{nameOf(id)}</span>
          <button onClick={() => void run(() => api.put(`${base}/speakers/${id}`))} className={`${primaryButton} h-9 px-3.5 text-sm ${reachPill}`}>{t('Bring up')}</button>
          <button aria-label={members.get(id)?.name ? t('Lower {{name}}’s hand', { name: members.get(id)?.name }) : t('Lower Someone’s hand')} onClick={() => void run(() => api.delete(`${base}/hands/${id}`))} className={`flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink ${reach} before:-inset-1`}>
            <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      ))}
      <p className="mt-3 text-[13px] leading-relaxed text-muted"><Trans t={t}>You hold <strong className="text-ink">Manage stage</strong>: you start and end it, set the topic, and bring people up and down.</Trans></p>
    </div>
  )

  return (
    <main className="flex min-w-0 flex-1 flex-col" data-ground="home">
      <PhoneBar serverName={serverName} label={t('Channels in {{server}}, current channel {{channel}}', { server: serverName, channel: channel.name })} icon={<StageIcon size={13} />} sub={channel.name} onOpenChannels={onOpenChannels}>
        {stage.live && <span className="mr-1"><LiveTag /></span>}
        {stage.live && manages && (
          <button type="button" aria-label={t('Stage controls')} aria-haspopup="menu" aria-expanded={control === 'sheet'} onClick={() => setControl('sheet')}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill compact:w-10 ${control === 'sheet' ? 'bg-selected' : 'hover:bg-hover'}`}>
            <DotsIcon />
          </button>
        )}
      </PhoneBar>
      <CallBanner />
      <div className="chat-head hidden min-h-[88px] shrink-0 items-center gap-4 border-b border-line px-6 py-3 md:flex md:pl-12">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">{head}</div>
          <p className="mt-0.5 truncate text-sm text-muted">
            {stage.live ? <><span className="font-semibold text-ink">{stage.topic}</span> · {t('{{speakers}} on stage, {{listeners}} listening', { speakers: speakers.length, listeners: audience.length })}</> : t('A stage: a few speakers, and an audience that listens.')}
          </p>
        </div>
        {stage.live && manages && <button onClick={() => setStarting(true)} className={`${secondaryButton} h-10 text-sm`}>{t('Edit topic')}</button>}
        {stage.live && manages && <button onClick={() => setControl('ending')} className="inline-flex h-10 items-center rounded-pill bg-danger px-4 text-sm font-semibold text-on-danger hover:opacity-90">{t('End the stage')}</button>}
      </div>
      {stage.live && <p className="shrink-0 border-b border-line px-4 py-2 text-sm md:hidden"><span className="font-semibold">{stage.topic}</span><span className="text-muted"> · {t('{{speakers}} on stage, {{listeners}} listening', { speakers: speakers.length, listeners: audience.length })}</span></p>}
      {error && <p role="alert" className="shrink-0 bg-danger-soft px-6 py-2 text-sm text-danger-ink">{error}</p>}

      <div className="flex min-h-0 flex-1">
        <section ref={room} tabIndex={-1} aria-label={t('The stage')} className="flex min-w-0 flex-1 flex-col outline-none">
          <p role="status" className="sr-only">{inCall ? said : ''}</p>
          {!stage.live ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-12 pt-8 text-center">
              <EmptyMark size={56} />
              <h2 className={`mt-4 max-w-full ${emptySentence('page')}`}>{inCall ? t('The stage has ended') : <Trans t={t}>Nothing is on in <span className="inline-block max-w-full break-words">{{ channel: channel.name }}</span></Trans>}</h2>
              <p className="mt-2.5 max-w-[520px] text-[15px] leading-relaxed text-ink-soft">
                {inCall ? `${connection?.status === 'reconnecting' ? t('Reconnecting to {{channel}}…', { channel: channel.name }) : t('You’re still connected to {{channel}}.', { channel: channel.name })} ${t('Leave the call, or wait here: if the stage starts again, you’re in its audience.')}`
                  : !voiceOn ? t('Voice isn’t set up on this Slandr, so a stage can’t start here.')
                  : manages ? t('Start it and you’re on stage with a topic everyone sees. People who join listen until you bring them up.')
                    : t('When someone starts the stage you can join to listen, and raise a hand to speak. The chat from earlier stages is here to read.')}
              </p>
              {inCall && <button onClick={() => void leave()} className="mt-5 inline-flex h-11 items-center rounded-pill bg-leave px-5 text-[15px] font-semibold text-on-leave hover:bg-leave/90">{t('Leave call')}</button>}
              {manages && voiceOn && <button onClick={() => setStarting(true)} className={inCall ? `${secondaryButton} mt-3` : `${primaryButton} mt-5`}>{t('Start the stage')}</button>}
              <button onClick={() => setChatOpen(true)} className={`${secondaryButton} mt-3 lg:hidden`}>{t('Read the stage chat')}</button>
              {next && (
                <Link to={`/servers/${serverId}/events`} className="glow mt-8 flex w-full max-w-[560px] items-center gap-4 rounded-14 border border-line bg-surface px-[18px] py-4 text-left text-ink no-underline hover:border-edge">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] text-muted">{nextWhen(next)}</span>
                    <span className="block truncate text-[17px] font-semibold">{next.name}</span>
                    <span className="block text-[13px] text-muted">{t('{{count}} interested', { count: next.interested })}</span>
                  </span>
                  <span className="text-sm font-semibold text-accent-ink">{t('Events')}</span>
                </Link>
              )}
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 md:px-6">
                <h2 className="mb-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('On stage')}</h2>
                {seats.tiles.length === 0 && <p className="text-sm text-muted">{t('Nobody is on stage in the call yet.')}</p>}
                <div ref={seats.list} className="isolate grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {seats.tiles.map((tile) => (
                    <div key={tile.p.userId} {...seats.wrap(tile, 'min-w-0')}>
                      <SpeakerTile channelId={channel.id} p={tile.p} name={nameOf(tile.p.userId)} image={members.get(tile.p.userId)?.image ?? null} you={tile.p.userId === me}
                        note={tile.p.userId === stage.startedBy ? t('Started the stage') : ''} onLower={manages && tile.p.userId !== me ? () => void run(() => api.delete(`${base}/speakers/${tile.p.userId}`)) : undefined} />
                    </div>
                  ))}
                </div>
                <h2 className="mb-3 mt-6 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Audience · {{count}}', { count: audience.length })}</h2>
                <div className="flex flex-wrap gap-x-2.5 gap-y-3.5">
                  {audience.map((p) => (
                    <div key={p.userId} className="flex w-[76px] flex-col items-center gap-1.5 text-center text-xs text-ink-soft">
                      <span className="relative">
                        <Avatar id={p.userId} name={nameOf(p.userId)} image={members.get(p.userId)?.image ?? null} size={44} />
                        {stage.hands.includes(p.userId) && <span role="img" aria-label={t('Hand up')} className="absolute -bottom-1 -right-1.5 flex h-[22px] w-[22px] items-center justify-center rounded-full bg-accent text-on-accent"><HandIcon size={13} /></span>}
                      </span>
                      <span className="w-full truncate">{p.userId === me ? t('You') : nameOf(p.userId)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="relative flex min-h-[76px] shrink-0 flex-wrap items-center gap-3 border-t border-line px-4 py-3 md:px-6">
                {soundboard && inCall && onStage && <Soundboard serverId={serverId} serverName={serverName} channel={channel} onStage onClose={() => setSoundboard(false)} />}
                {!inCall ? (
                  <>
                    <span className={barStatus}>
                      <span className="block text-[15px] font-semibold">{onStage ? t('You’re on stage') : t('Join to listen')}</span>
                      <span className="block text-[13px] text-muted">{refused || (onStage ? t('Join with your microphone: everyone hears you.') : t('Your microphone stays off. Raise a hand to ask to speak.'))}</span>
                    </span>
                    {!desktop && chatButton}
                    <div className={barRow}>
                      {canJoin
                        ? <button onClick={enter} disabled={joining} className={`${primaryButton} flex-1 md:flex-initial`}>{joining ? t('Joining…') : onStage ? t('Go on stage') : t('Join to listen')}</button>
                        : <span className="text-sm text-muted">{t('Your roles here don’t include Join voice.')}</span>}
                    </div>
                  </>
                ) : onStage ? (
                  <>
                    <span className={barStatus}><span className="block text-[15px] font-semibold">{t('You’re on stage')}</span><span id="stage-mute-why" className="block text-[13px] text-muted">{locked ? (moderatedBy
                      // Who did it, by name, or a moderator when it isn't known: a whole message each
                      ? (deafLocked ? t('Deafened by {{who}}. Only a moderator can undo it.', { who: moderatedBy }) : t('Muted by {{who}}. Only a moderator can undo it.', { who: moderatedBy }))
                      : (deafLocked ? t('Deafened by a moderator. Only a moderator can undo it.') : t('Muted by a moderator. Only a moderator can undo it.'))) : muted ? t('Everyone hears you when you unmute.') : t('Everyone hears you.')}</span></span>
                    {!desktop && chatButton}
                    <div className={barRow}>
                      {locked
                        ? <button type="button" aria-disabled="true" aria-describedby="stage-mute-why" className="inline-flex h-11 flex-1 cursor-not-allowed items-center justify-center rounded-pill border border-dashed border-edge px-5 text-[15px] font-semibold text-muted md:flex-initial">{t('Unmute')}</button>
                        : <button onClick={toggleMute} aria-pressed={muted} className={`${secondaryButton} flex-1 md:flex-initial`}>{muted ? t('Unmute') : t('Mute')}</button>}
                      {hasSoundboard && (
                        <button onClick={() => setSoundboard(!soundboard)} aria-expanded={soundboard} aria-haspopup="dialog" data-soundboard-button="" aria-label={t('Sounds')} title={t('Sounds')}
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border ${soundboard ? 'border-accent bg-accent-soft text-accent-ink' : 'border-edge bg-surface hover:bg-hover'}`}><SoundboardIcon size={20} /></button>
                      )}
                    </div>
                    {/* The ways out, Leave last. On a phone the long one takes what Leave leaves of the row: one row down to 320 px; narrower (a zoomed page), Leave goes under it */}
                    <div className={barRow}>
                      <button onClick={() => void run(() => api.delete(`${base}/speakers/${me}`))} className="inline-flex h-11 flex-1 items-center justify-center whitespace-nowrap rounded-pill border border-edge px-3 text-[15px] font-semibold text-ink hover:bg-hover md:flex-initial md:px-5">{t('Move to the audience')}</button>
                      <button onClick={() => void leave()} className="inline-flex h-11 shrink-0 items-center rounded-pill bg-leave px-5 text-[15px] font-semibold text-on-leave hover:bg-leave/90">{t('Leave')}</button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className={barStatus}>
                      <span className="block text-[15px] font-semibold">{handUp ? t('Your hand is up') : t('You’re in the audience')}</span>
                      <span className="block text-[13px] text-muted">{handUp ? inLine(stage.hands.indexOf(me) + 1) : canAsk ? t('Your microphone is off and stays off. Raise a hand to ask to speak.') : t('Your microphone is off and stays off.')}</span>
                    </span>
                    {!desktop && chatButton}
                    {canAsk && <div className={barRow}><button onClick={() => void run(() => api.put(`${base}/hand`, { up: !handUp }))} aria-pressed={handUp} className={`${handUp ? secondaryButton : primaryButton} flex-1 gap-2 md:flex-initial`}><HandIcon />{handUp ? t('Lower hand') : t('Raise hand')}</button></div>}
                    <div className={barRow}><button onClick={() => void leave()} className={`${secondaryButton} flex-1 md:flex-initial`}>{t('Leave quietly')}</button></div>
                  </>
                )}
                {desktop && chatButton}
              </div>
            </>
          )}
        </section>
        <aside aria-label={side === 'hands' ? t('Hands up') : t('Stage chat')} className="texture-column hidden w-[360px] shrink-0 flex-col border-l border-line bg-aside lg:flex">
          <div className="flex h-14 shrink-0 items-center border-b border-line px-4">
            {manages && stage.live ? (
              <div role="tablist" aria-label={t('Beside the stage')} className="flex rounded-12 bg-selected p-[3px]">
                {(['chat', 'hands'] as const).map((one) => (
                  <button key={one} role="tab" aria-selected={side === one} onClick={() => setSide(one)} className={`h-9 rounded-9 px-4 text-sm ${side === one ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`}>
                    {one === 'chat' ? t('Chat') : t('Hands {{count}}', { count: stage.hands.length })}
                  </button>
                ))}
              </div>
            ) : <h2 className="text-base font-semibold">{t('Stage chat')}</h2>}
          </div>
          {side === 'hands' && manages && stage.live ? hands : wide && chat}
        </aside>
      </div>

      {chatOpen && !wide && (
        <div className="fixed inset-0 z-40 flex flex-col bg-paper lg:hidden" role="dialog" aria-label={t('Stage chat')}>
          <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
            <h2 className="flex-1 px-2 text-base font-semibold">{manages && stage.live && side === 'hands' ? t('Hands {{count}}', { count: stage.hands.length }) : t('Stage chat')}</h2>
            {manages && stage.live && <button onClick={() => setSide(side === 'chat' ? 'hands' : 'chat')} className={`${secondaryButton} h-10 text-sm`}>{side === 'chat' ? t('Hands {{count}}', { count: stage.hands.length }) : t('Chat')}</button>}
            <button aria-label={t('Close')} onClick={() => setChatOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-pill hover:bg-hover"><svg width="18" height="18" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
          </div>
          {side === 'hands' && manages && stage.live ? hands : chat}
        </div>
      )}
      {control === 'sheet' && (
        <Sheet role="menu" label={t('Stage controls')} onClose={() => setControl(null)}>
          <SheetTitle title={channel.name} sub={t('Live · {{topic}}', { topic: stage.topic })} />
          <SheetAction role="menuitem" icon={<TopicIcon />} label={t('Edit topic…')} sub={t('What the stage is about, as everyone sees it')} onClick={() => { setControl(null); setStarting(true) }} />
          <SheetAction role="menuitem" icon={<EndIcon />} label={t('End the stage…')} sub={t('Ends it for everyone. The stage chat stays.')} danger onClick={() => setControl('ending')} />
        </Sheet>
      )}
      {control === 'ending' && (
        <ConfirmDialog title={t('End the stage?')} action={t('End the stage')} danger run={() => api.delete(base)} onClose={() => setControl(null)}
          body={<>{people.length ? endsFor : t('Nobody is in {{channel}} now. This ends the stage, and the channel goes quiet.', { channel: channel.name })} {t('The stage chat stays.')}</>} />
      )}
      {/* Started from outside the call, you join it. Still connected from the stage before (0.9.13), you stay: the server opens your microphone,
          and leaving to join again would take you off the stage you just started */}
      {starting && <StartDialog base={base} channel={channel} stage={stage} event={next} onClose={() => setStarting(false)} onStarted={() => { setStarting(false); if (!stage.live && !inCall) void join(serverId, channel.id) }} />}
      {!voiceOn && stage.live && <p className="px-6 pb-3 text-sm text-muted">{t('Voice isn’t set up here.')} <Link to="/settings/voice" className="font-semibold text-accent">{t('Voice settings')}</Link></p>}
    </main>
  )
}

// Your place among the hands up, as a whole sentence for each of the first three and one for the rest
function inLine(n: number) {
  const t = i18n.t.bind(i18n)
  if (n === 1) return t('First in line. Whoever is running the stage brings people up.')
  if (n === 2) return t('Second in line. Whoever is running the stage brings people up.')
  if (n === 3) return t('Third in line. Whoever is running the stage brings people up.')
  return t('Number {{position}} in line. Whoever is running the stage brings people up.', { position: n })
}

function SpeakerTile({ channelId, p, name, image, you, note, onLower }: { channelId: string; p: VoiceParticipant; name: string; image: string | null; you: boolean; note: string; onLower?: () => void }) {
  const { t } = useTranslation()
  const speaking = useSpeaking(channelId, p)
  // The soundboard sound they just played, while it runs
  const played = useVoiceStore((s) => (s.sound?.userId === p.userId ? s.sound.name : null))
  return (
    // The call's tile (0.9.13): the avatar above one name pill with the state in it, and the accent's edge on whoever talks
    <div className={`call-tile relative flex h-[180px] w-full items-center justify-center overflow-hidden rounded-2xl border bg-surface pb-[38px] ${speaking ? 'border-accent shadow-[0_0_0_1px_rgb(var(--accent)),0_0_24px_rgb(var(--accent)/0.3)]' : 'border-line'}`}>
      <span className={`flex h-[min(32cqw,72cqh,240px)] w-[min(32cqw,72cqh,240px)] shrink-0 rounded-avatar text-[min(12.8cqw,28.8cqh,96px)] ${speaking ? 'voice-speaking' : ''} ${p.deafened || p.serverDeafened ? 'opacity-[.55]' : ''}`}>
        <Avatar id={p.userId} name={name} image={image} fill speaking={speaking} />
      </span>
      <span className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-2">
        <span className={`flex min-w-0 font-semibold ${namePill}`}>
          {/* "(you)" is cut before the name is, as on a call's tile */}
          <span className="truncate">{name}{you && <span className="ml-1.5 font-normal text-on-pill/80">{t('(you)')}</span>}</span>
          {speaking && <span className="sr-only">{t('speaking')}</span>}
          <StateIcons p={p} size={14} onPill />
        </span>
        {/* Beside the name: the sound they just played (its mark alone on a narrow tile), or that they started the stage where the tile has room */}
        {played
          ? <span title={t('played {{sound}}', { sound: played })} className={`flex max-w-[55%] shrink-0 font-medium ${namePill}`}><span className="flex shrink-0"><SoundboardIcon size={14} /></span><span className="hidden truncate tile-wide:inline">{t('played {{sound}}', { sound: played })}</span></span>
          : note && <span className={`hidden max-w-[55%] shrink-0 font-medium tile-wide:flex ${namePill}`}><span className="truncate">{note}</span></span>}
      </span>
      {onLower && <button onClick={onLower} className="absolute right-2.5 top-2.5 h-8 rounded-pill border border-edge bg-surface px-3 text-[13px] font-semibold hover:bg-hover before:absolute before:-inset-x-px before:-inset-y-[7px] before:content-[''] md:before:hidden">{t('To the audience')}</button>}
    </div>
  )
}

/** Start the stage with a topic, or change the topic of one that's live. */
function StartDialog({ base, channel, stage, event, onClose, onStarted }: { base: string; channel: Channel; stage: StageState; event: ServerEvent | null; onClose: () => void; onStarted: () => void }) {
  const { t } = useTranslation()
  // An event in this stage that's due (within two hours either way): starting it is starting the event, unless you say otherwise.
  const due = !!event && Math.abs(new Date(event.startsAt).getTime() - Date.now()) < 2 * 3600_000
  const [asEvent, setAsEvent] = useState(due)
  const [topic, setTopic] = useState(stage.topic || (due ? event!.name : ''))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!topic.trim()) return
    setBusy(true)
    setError('')
    try {
      if (stage.live) await api.patch(base, { topic: topic.trim() })
      else await api.post(base, { topic: topic.trim(), ...(event && asEvent && { eventId: event.id }) })
      onStarted()
    } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')); setBusy(false) }
  }
  return (
    <Modal title={stage.live ? t('Edit the topic') : t('Start the stage')} onClose={onClose}>
      <form onSubmit={submit}>
        {!stage.live && <p className="-mt-2 mb-4 text-[15px] leading-relaxed text-ink-soft">{t('You go on stage in {{channel}}; everyone else who joins is audience until someone running the stage brings them up.', { channel: channel.name })}</p>}
        <label htmlFor="stage-topic" className={labelClass}>{t('Topic')}</label>
        <input id="stage-topic" autoFocus className={inputClass} maxLength={STAGE_TOPIC_MAX} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t('What it’s about')} required />
        {!stage.live && event && (
          <label className="mt-4 flex cursor-pointer items-start gap-3 border-t border-line pt-4">
            <CheckboxInput checked={asEvent} onChange={(e) => setAsEvent(e.target.checked)} className="mt-1" />
            <span><span className="block text-[15px] font-semibold">{t('This is the event “{{event}}”', { event: event.name })}</span>
              <span className="block text-[13px] text-muted">{t('Starting it tells the {{count}} people who are Interested.', { count: event.interested, defaultValue_one: 'Starting it tells the {{count}} person who is Interested.' })}</span></span>
          </label>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || !topic.trim()} className={primaryButton}>{stage.live ? t('Save') : t('Go live')}</button>
        </div>
      </form>
    </Modal>
  )
}
