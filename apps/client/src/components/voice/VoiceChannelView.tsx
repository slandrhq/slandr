import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { backToJoin } from '../../lib/backToJoin'
import { radioKeys } from '../ui/Choice'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Permissions, type VoiceParticipant } from '@slandr/shared'
import { PhoneBar } from '../layout/PhoneBar'
import { FitText, headName } from '../ui/FitText'
import { Avatar } from '../ui/Avatar'
import { secondaryButton } from '../ui/Modal'
import { CheckboxInput } from '../ui/Checkbox'
import { useAuthStore } from '../../stores/authStore'
import { useCan, useServerStore } from '../../stores/serverStore'
import { useMembers } from '../../lib/people'
import { useCallMembers } from '../../lib/callPlace'
import { useVoiceStore, warmRoom, type EndedReason } from '../../stores/voiceStore'
import { keyName, relayOnly, useVoiceSettings } from '../../lib/voiceSettings'
import { useTitle } from '../../lib/title'
import { andList, labelList, orList, unitWords } from '../../lib/clock'
import { useDesktop, useTouch } from '../../lib/media'
import { useBoxSize } from '../../lib/boxSize'
import { setCallNotices, useFullStage } from '../../lib/fullscreen'
import { leftCallPage, useTiles, type Tile } from '../../lib/tileMotion'
import { SCROLL_ROOM, SHORT_PANE, STRIP_TILE, fit, shortFit, stageFit, tileGap, type StageFit } from '../../lib/callLayout'
import { useAppearance } from '../../lib/appearance'
import { useMenu } from '../layout/useMenu'
import type { Channel } from '../../lib/types'
import type { Track } from 'livekit-client'
import { MicLostAlert, MicQuietNote, useConnectionLabel, useSelfLock, useSpeaking, useVoicePerson, useVoiceState } from './VoiceSidebar'
import { FullLights } from './FullLights'
import { lightsSize } from '../../lib/callLights'
import { VoicePersonCard, pointRect } from './VoicePersonCard'
import {
  CameraIcon, CameraOffIcon, ChatIcon, ExitFullscreenIcon, FlipCameraIcon, FullscreenIcon, HeadphonesIcon, HeadphonesOffIcon, InviteIcon, LeaveIcon,
  ClockIcon, HandIcon, LockIcon, MicIcon, MicOffIcon, PeopleIcon, RingIcon, ScreenIcon, ShareScreenIcon, SpeakerIcon, SpeakerOffIcon, StateIcons, StopShareIcon, WarningIcon, WatchOffIcon, namePill, voiceStateWords,
} from './icons'
import { VideoView, mediaProblemText, screenLabel, useVideoControls } from './Video'
import { useInstanceStore } from '../../stores/instanceStore'
import { VoiceInviteDialog } from './VoiceInviteDialog'
import { CallBanner, deafenedByWords, mutedByWords } from './CallBanner'
import { CallMenu, ReportAfterCall } from './CallMenu'
import { Reason } from './Reason'
import { ShareMenuItems, firstItem, shareWithDevices, useShareRoute } from './ShareChoice'
import { SoundFrom } from './SoundFrom'
import { useKeptInside } from '../../lib/keepInside'
import { desktop as desktopApp } from '../../lib/desktop'
import { bindingFromEvent, sameBinding, type Binding } from '../../lib/shortcuts'
import { Soundboard, SoundboardIcon, useSoundboard } from './Soundboard'
import { HandBadge, LineChip, LinePanel, TalkNotices, WaitMark, WaitOverNotice, useNow as useNowTick, useStanding, useTalkHint, useTalkSummary, useWaitWords } from './TalkLine'
import { useSafetyStore } from '../../stores/safetyStore'
import { LockdownBanner } from '../chat/LockdownBanner'
import { blockedHelp } from '../../lib/pwa'

// What a control in the call's toolbar wears (0.9.13). Muted and deafened are a warning's tint
const resting = 'border-edge bg-surface text-ink hover:bg-hover'
const pressed = (isOn: boolean) => (isOn ? 'border-danger-line bg-danger-soft text-danger-ink' : resting)
// Camera, screen share and the soundboard: on is the accent, not a warning
const on = (isOn: boolean) => (isOn ? 'border-accent bg-accent-soft text-accent-ink' : resting)
// Every way out of a call is the one red, with its own text color
const leaving = 'border-transparent bg-leave text-on-leave hover:bg-leave/90'

/** "Mara and Jonas are here", "3 people are here", "Nobody's here yet". */
function whoIsHere(names: (string | undefined)[]) {
  const t = i18n.t.bind(i18n)
  if (names.length === 0) return t("Nobody's here yet")
  // A name not known yet: "Someone is here" alone (a pronoun isn't a name), "Someone" as a name in a list
  if (names.length === 1) return names[0] ? t('{{name}} is here', { name: names[0] }) : t('Someone is here')
  if (names.length === 2) return t('{{people}} are here', { people: andList([names[0] ?? t('Someone'), names[1] ?? t('Someone')]) })
  return t('{{count}} people are here', { count: names.length })
}

function endedText(reason: EndedReason, by?: string) {
  const t = i18n.t.bind(i18n)
  switch (reason) {
    case 'elsewhere': return t('You joined voice somewhere else, so you left here.')
    // Who did it, or a moderator when the name isn't known: a whole sentence each (an article isn't a name)
    case 'disconnected': return by ? t('{{who}} disconnected you. You can join again whenever you like.', { who: by }) : t('A moderator disconnected you. You can join again whenever you like.')
    case 'removed': return t("You can't be in this channel any more, so you left the call.")
    case 'deleted': return t('This call ended.')
    case 'lost': return t('Lost the connection to voice.')
    case 'video-limit': return t('Your app sent video past this call’s limits twice, so you were taken out of the call. You can join it again in a minute.')
    case 'sent-limit': return t('Your app sent more than this call allows twice, so you were taken out of the call. You can join it again in a minute.')
    case 'sent-hour': return t('Your app sent more than this call allows again, so you were taken out of the call. You can join it again in an hour.')
  }
}

/**
 * What the call has to say about your own microphone, in a line: under the
 * room, or in the head's one line in a short window. '' when there is nothing
 * to say, or you aren't in a call.
 */
export function useCallHint() {
  const connection = useVoiceStore((s) => s.connection)
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  const talking = useVoiceStore((s) => s.talking)
  const mode = useVoiceSettings((s) => s.mode)
  const pttKey = useVoiceSettings((s) => s.pushToTalkKey)
  const locked = useSelfLock()
  // People talking at once and the new-member wait (0.9.18, part seven)
  const talkHint = useTalkHint()
  const { t } = useTranslation()
  if (!connection) return ''
  return locked.deafen ? t('A moderator deafened you. Only a moderator can undo it.')
    : locked.mute ? t('A moderator muted you for everyone. Only a moderator can unmute you.')
    : connection.wait ? (connection.wait.until ? talkHint : '')
    : talkHint ? talkHint
    : !connection.canSpeak ? t("You can listen here. Your roles don't include Speak.")
    : !connection.hasMic ? (connection.micOffered ? t('Your wait is over: unmute when you’re ready.') : t('Listening without a microphone.'))
    : mode === 'pushToTalk' && !muted ? (talking ? t('Talking…') : t('Hold {{key}} to talk.', { key: keyName(pttKey) }))
    : ''
}

/**
 * A voice channel's page: the call when you're in it (3.8, 3.24), otherwise
 * the way in and anything in the way (3.10, 3.26).
 */
export function VoiceChannelView({ serverId, channel, onOpenChannels }: { serverId: string; channel: Channel; onOpenChannels: () => void }) {
  const { t } = useTranslation()
  const voiceOn = useVoiceState(serverId)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  useTitle(channel.name, serverName)
  const connection = useVoiceStore((s) => s.connection)
  // What a call runs on is fetched while you look at who is here, not after you press Join (0.9.13)
  useEffect(warmRoom, [])
  const here = connection?.channelId === channel.id
  const inCall = here && (connection.status === 'connected' || connection.status === 'reconnecting')
  const status = useConnectionLabel()
  const people = useVoiceStore((s) => s.participants[channel.id]) ?? []
  // You are counted at once, as your tile is drawn at once: before the server hears from LiveKit its list is without you
  const me = useAuthStore((s) => s.user?.id)
  const count = people.length + (inCall && me && !people.some((p) => p.userId === me) ? 1 : 0)

  const pill = inCall && status && (
    <span className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-pill bg-accent-soft px-2.5 text-xs font-semibold text-accent-ink" role="status">
      <span className={`h-2 w-2 rounded-full ${connection.status === 'reconnecting' ? 'bg-muted' : connection.micLost ? 'bg-danger' : connection.weak ? 'bg-warn' : 'bg-ok'}`} />
      {connection.status === 'reconnecting' ? t('Reconnecting…') : connection.micLost ? t('Microphone stopped') : connection.weak ? t('Weak connection') : t('Connected')}
    </span>
  )
  const talkText = useTalkSummary(serverId, channel.id, people)
  // People in one call (0.9.18, slice 7b): the channel's own number, or the instance's for any one call once it's reached
  const ceiling = useServerStore((s) => (channel.type === 'voice' ? s.access[serverId]?.channelPeopleCeiling : undefined))
  const shownLimit = channel.memberLimit ? Math.min(channel.memberLimit, ceiling ?? channel.memberLimit) : ceiling && count >= ceiling ? ceiling : null
  const limitText = (shownLimit ? t('{{here}} of {{limit}} here', { here: count, limit: shownLimit }) : t('{{count}} people here', { count, defaultValue_one: '{{count}} person here' })) + (talkText ? ` · ${talkText}` : '')
  // The line beside the call, for moderators (0.9.18, part seven): opened from the head's chip
  const [lineOpen, setLineOpen] = useState(false)
  // The short form (0.9.13, board 15.32): this pane is under 496 px high in the computer's layout, which is a window under 560 px high.
  // The pane itself is measured, not the window: its height never depends on what the call draws in it, and a strip above the app
  // (a new version, a transfer) takes from the call's room as a lower window does
  const desktop = useDesktop()
  const [paneRef, pane] = useBoxSize<HTMLElement>()
  const short = desktop && pane.h > 0 && pane.h < SHORT_PANE
  const hint = useCallHint()

  return (
    <>
    <main ref={paneRef} className="flex min-w-0 flex-1 flex-col" data-ground="home">
      {/* Phones (3.24): the mark, this channel (the list opens from it), connected. */}
      <PhoneBar serverName={serverName} label={t('Channels in {{server}}, current channel {{channel}}', { server: serverName, channel: channel.name })} icon={<SpeakerIcon size={13} />} sub={channel.name} onOpenChannels={onOpenChannels}>
        <span className="mr-1">{pill}</span>
        {/* The call's menu (0.9.16): Voice settings, Report a call problem */}
        {inCall && <CallMenu />}
      </PhoneBar>
      <CallBanner />
      {/* A lockdown or a raid alert, for moderators, over a voice channel too (0.9.18, part seven: the alert gains voice) */}
      <LockdownBanner serverId={serverId} serverName={serverName} />
      <div className={`chat-head hidden shrink-0 items-center border-b border-line md:flex ${short ? 'h-14 gap-2.5 px-4' : 'h-[88px] gap-4 px-6 md:pl-12'}`}>
        {short ? (
          // One line in a short window: the name, connected, how many are here. What the call has to say about your microphone takes the count's place.
          // In a narrow pane the count gives way first, then the name; a hint keeps 128 px, since it may be the only place that says why you can't speak
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex shrink-0 text-muted"><SpeakerIcon size={20} /></span>
            <h1 className="min-w-0 truncate font-display text-2xl font-semibold tracking-tight">{channel.name}</h1>
            {pill}
            {inCall && hint
              ? <p role="status" title={hint} className="min-w-32 flex-1 truncate text-sm text-muted">{hint}</p>
              : <p className="min-w-0 flex-1 truncate text-sm text-muted">{limitText}</p>}
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <span className="flex text-muted"><SpeakerIcon size={24} /></span>
              <FitText as="h1" text={channel.name} own steps={headName} className="font-display font-semibold tracking-tight" />
              {/* With the line open beside the call the head is narrower: the status is in the voice bar (board 18.68-2) */}
              {!lineOpen && pill}
            </div>
            <p className="mt-0.5 truncate text-sm text-muted">{t('Voice channel')} · {limitText}</p>
          </div>
        )}
        {inCall && <LineChip serverId={serverId} channel={channel} open={lineOpen} onToggle={() => setLineOpen(!lineOpen)} />}
        {inCall && <LayoutSwitch />}
        {inCall && <CallMenu className={short ? '' : '-mr-2'} />}
      </div>
      {inCall
        ? <Call serverId={serverId} serverName={serverName} channel={channel} people={people} short={short} hint={hint}
            phoneHead={{ talk: talkText, chip: <LineChip serverId={serverId} channel={channel} open={lineOpen} onToggle={() => setLineOpen(!lineOpen)} /> }} />
        : <JoinPanel serverId={serverId} channel={channel} people={people} voiceOn={voiceOn} />}
    </main>
    {inCall && lineOpen && <LinePanel serverId={serverId} channel={channel} people={people} sheet={!desktop} onClose={() => setLineOpen(false)} />}
    </>
  )
}

// A number for a camera, which its <video> is keyed by: the element, and the picture on it, stay while the speaker changes around it
const cameraKeys = new WeakMap<Track, number>()
let cameraKeyCount = 0
const cameraKey = (camera: Track) => {
  if (!cameraKeys.has(camera)) cameraKeys.set(camera, ++cameraKeyCount)
  return cameraKeys.get(camera)!
}

/**
 * The speaker's picture, which changes hands as the speaker does (0.9.13). A
 * camera nobody was drawing is paused, and has no frame to show for a moment
 * after it is asked for (over a second in full screen with the people hidden).
 * So the last speaker's camera stays where it is, under the new one, until
 * the new one has a frame: the stage never goes blank between two faces. The
 * name and the ring around it are the new speaker's at once. A camera that
 * has not come after two seconds gives the stage to the new speaker's avatar
 * (`face`) until it does, so an old face is never left under a new name;
 * someone with no camera is their avatar at once.
 */
function SpeakerPicture({ camera, fit, frame, face }: {
  camera: Track | undefined; fit: 'cover' | 'contain' | 'whole'
  // Where a camera goes, as a class: the box that holds it (a size container, for a camera shown whole)
  frame: string; face: React.ReactNode
}) {
  // Whether this speaker's camera has a frame on the stage, and the last speaker's camera, kept until it has
  const [drawn, setDrawn] = useState<Track>()
  const [held, setHeld] = useState<Track>()
  const [now, setNow] = useState(camera)
  if (now !== camera) {
    setNow(camera)
    // The picture on the stage as the speaker changes: the last speaker's, or what was held under a camera that never showed
    const picture = now && drawn === now ? now : held
    // Back to the camera whose picture is still there: it is the speaker's again, with nothing to wait for
    const kept = !!camera && picture === camera
    setDrawn(kept ? camera : undefined)
    setHeld(camera && !kept ? picture : undefined)
  }
  const current = useRef(camera)
  current.current = camera
  const onFrame = useCallback((of: Track) => {
    if (of !== current.current) return
    setDrawn(of)
    setHeld(undefined)
  }, [])
  useEffect(() => {
    if (!held) return
    const timer = setTimeout(() => setHeld(undefined), 2000)
    return () => clearTimeout(timer)
  }, [held])
  const layer = 'absolute inset-0 flex items-center justify-center'
  return (
    <>
      {(!camera || (drawn !== camera && !held)) && face}
      {(held || camera) && (
        <span className={frame}>
          {held && <span key={cameraKey(held)} className={layer}><VideoView track={held} fit={fit} onFrame={onFrame} /></span>}
          {camera && <span key={cameraKey(camera)} className={layer}><VideoView track={camera} fit={fit} onFrame={onFrame} /></span>}
        </span>
      )}
    </>
  )
}

// A tile opens its person's card. Where there is no card to open the tiles are told to be still, and are not buttons:
// in full screen, where the card is drawn on the page, behind
const StillTiles = createContext(false)

function PersonCard({ serverId, channelId, p, you, selected, onOpen, size = 'full', box }: {
  serverId: string; channelId: string; p: VoiceParticipant; you: boolean; selected: boolean; onOpen: (rect: DOMRect) => void
  // full: the grid (3.8, 3.40); small: the strip beside a stage (3.41, 3.42); stage: the speaker, large
  size?: 'full' | 'small' | 'stage'
  // A tile's size in px, from the call's layout (lib/callLayout). The speaker's has none: it fills its stage
  box?: { w: number; h: number }
}) {
  const { t } = useTranslation()
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const forMe = useVoiceSettings((s) => s.volumes[p.userId])
  const mirror = useVoiceSettings((s) => s.mirror)
  // Cameras cropped to fill their tile, or shown whole (0.9.13, Voice settings). A small tile beside or under a picture always fills: whole, its camera would be a stamp
  const whole = useVoiceSettings((s) => s.cameraFit === 'whole') && size !== 'small'
  const camera = useVoiceStore((s) => s.tracks[p.userId]?.camera)
  // The soundboard sound they just played (0.9.11), while it runs
  const played = useVoiceStore((s) => (s.sound?.userId === p.userId ? s.sound.name : null))
  const mutedForMe = !!forMe?.muted
  // Only for you (3.11): "Muted for you", "140% for you"; and as a screen reader hears it, after the name ("muted for you")
  const volumeNote = forMe && forMe.volume !== 100 ? t('{{volume}}% for you', { volume: forMe.volume }) : ''
  const note = mutedForMe ? t('Muted for you') : volumeNote
  const spokenNote = mutedForMe ? t('muted for you') : volumeNote
  const name = member?.name ?? t('Someone')
  // The name and its states, for a screen reader: "Mara, speaking, camera on, played Airhorn, 140% for you"
  const state = [voiceStateWords(p, speaking), ...(camera ? [t('camera on')] : []), ...(p.screen ? [t('sharing their screen')] : []), ...(p.serverVideoOff ? [t('video off by a moderator')] : [])]
  // Your own tile opens nothing either
  const plain = useContext(StillTiles) || you
  const Tag = plain ? 'div' : 'button'
  const sized = size === 'stage' ? 'h-full w-full' : 'shrink-0'
  // One tile at every size (0.9.13): the card's surface and a hairline, a step from the page in every theme. Whoever talks gets the accent's edge and a glow.
  // A small tile sits in a list that scrolls, and so clips: there the glow would be cut to a pale square, and the edge alone marks it
  const frame = speaking ? (size === 'small' ? 'border-accent shadow-[0_0_0_1px_rgb(var(--accent))]' : 'border-accent shadow-[0_0_0_1px_rgb(var(--accent)),0_0_24px_rgb(var(--accent)/0.3)]')
    : plain ? 'border-line' : 'border-line [@media(hover:hover)]:hover:border-edge'
  // Over a camera that fills the tile, the pill blurs what is behind it
  const pill = `${namePill} ${camera && !whole ? 'backdrop-blur-[6px]' : ''}`
  // A camera is cropped to fill the tile, the pill over it; or whole, at its own shape, in the room above the pill
  const cameraBox = whole ? 'absolute inset-x-2 bottom-[46px] top-2 flex items-center justify-center [container-type:size]' : 'absolute inset-0'
  // The avatar takes its size from the tile: a third of its width, or what the height above the pill allows, so the two never meet
  const face = (
    <span className={`flex h-[min(32cqw,72cqh,240px)] w-[min(32cqw,72cqh,240px)] shrink-0 rounded-avatar text-[min(12.8cqw,28.8cqh,96px)] ${speaking ? 'voice-speaking' : ''} ${p.deafened || p.serverDeafened ? 'opacity-[.55]' : ''}`}>
      <Avatar id={p.userId} name={name} image={member?.image} fill speaking={speaking} />
    </span>
  )
  return (
    <Tag role="listitem" aria-label={labelList([you ? t('{{name}} (you)', { name }) : name, ...state, ...(played ? [t('played {{sound}}', { sound: played })] : []), ...(spokenNote ? [spokenNote] : [])])}
      {...(!plain && { onClick: (e: React.MouseEvent<HTMLElement>) => onOpen(pointRect(e)) })}
      {...(!plain && { onContextMenu: (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); onOpen(pointRect(e)) } })}
      style={box && { width: box.w, height: box.h }}
      className={`call-tile relative flex ${sized} items-center justify-center overflow-hidden rounded-2xl border bg-surface pb-[38px] ${frame} ${selected ? 'outline outline-2 outline-accent' : ''} ${plain ? '' : 'cursor-pointer'}`}>
      {size === 'stage'
        // The speaker's stage changes hands: the last picture stays until the new one has a frame
        ? <SpeakerPicture camera={camera} fit={whole ? 'whole' : 'cover'} frame={cameraBox} face={face} />
        : camera ? <span className={cameraBox}><VideoView track={camera} mirror={you && mirror} fit={whole ? 'whole' : 'cover'} /></span> : face}
      <span className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-2">
        <span className={`flex min-w-0 font-semibold ${pill}`}>
          {/* "(you)" is cut before the name is: on a narrow tile with a note beside it, the name is what stays */}
          <span className="truncate">{name}{you && <span className="ml-1.5 font-normal text-on-pill/80">{t('(you)')}</span>}</span>
          <StateIcons p={p} size={14} onPill />
          <WaitMark channelId={channelId} userId={p.userId} size={14} onPill />
          {p.serverVideoOff && <span title={t('Video off by a moderator')} className="flex shrink-0 text-pill-danger"><CameraOffIcon size={14} /><span className="sr-only">{t('video off by a moderator')}</span></span>}
        </span>
        {/* A note beside the name where the tile has room: the sound they just played, or what you set for them. A narrow tile keeps the sound's mark alone. */}
        {played
          ? <span title={t('played {{sound}}', { sound: played })} className={`flex max-w-[55%] shrink-0 font-medium ${pill}`}><span className="flex shrink-0"><SoundboardIcon size={14} /></span><span className="hidden truncate tile-wide:inline">{t('played {{sound}}', { sound: played })}</span></span>
          : note && <span className={`hidden max-w-[55%] shrink-0 font-medium tile-wide:flex ${pill}`}><span className="truncate">{note}</span></span>}
      </span>
      {/* In line to talk (0.9.18, part seven): the raised hand and their place, for everyone */}
      <HandBadge channelId={channelId} userId={p.userId} tile />
    </Tag>
  )
}

/**
 * The people in a call, as tiles (0.9.13). As a grid they take the room this
 * is given at the largest size that fits everyone (lib/callLayout), with
 * `lead` (a share on offer) kept just above them; past the smallest tile the
 * grid scrolls. Under a picture they are one row of small tiles, beside it
 * one column.
 */
function Tiles({ serverId, channel, people, me, selected, onOpen, as = 'grid', lead, column, small }: {
  serverId: string; channel: Channel; people: VoiceParticipant[]; me: string | undefined
  // Whose card is open
  selected: string | undefined; onOpen: (p: VoiceParticipant) => (rect: DOMRect) => void
  as?: 'grid' | 'under' | 'beside'; lead?: React.ReactNode
  // Beside a picture: a tile's size there, and how tall the column is (as tall as the picture)
  column?: { w: number; h: number; height: number }
  // The short form's grid: its own smallest tile, and a room 16 px in at the sides
  small?: boolean
}) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const [roomRef, room] = useBoxSize<HTMLDivElement>()
  const [leadRef, leadSize] = useBoxSize<HTMLDivElement>()
  const label = t('People in {{channel}}', { channel: channel.name })
  // Everyone in the call, whoever this list leaves out (the speaker on the stage): gone from the list but still in the call is not someone leaving
  const everyone = useVoiceStore((s) => s.participants[channel.id])
  const seats = useTiles(channel.id, people, [...(everyone ?? []).map((p) => p.userId), ...(me ? [me] : [])])
  // Someone on their way out keeps their place until they have gone, so the layout counts them
  const count = seats.tiles.length
  const tile = (one: Tile, box: { w: number; h: number }, size: 'full' | 'small') => (
    // What slides in and out and glides to a new place is the element around the tile (lib/tileMotion)
    <div key={one.p.userId} {...seats.wrap(one)}>
      <PersonCard serverId={serverId} channelId={channel.id} p={one.p} you={one.p.userId === me} selected={selected === one.p.userId}
        onOpen={onOpen(one.p)} size={size} box={box} />
    </div>
  )
  // The column beside a picture, scrolled to its end
  const [end, setEnd] = useState(false)
  if (as === 'beside' && column) {
    const more = count * (column.h + 10) - 10 > column.height
    return (
      // One column as tall as the picture. It scrolls when there are more people than fit, with no bar of its own
      // (the picture's width is counted to the pixel), and its foot fades while there is more below. 4 px all round, as for the row
      <div ref={seats.list} role="list" aria-label={label} style={{ height: column.height + 8 }}
        onScroll={(e) => { const el = e.currentTarget; setEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 2) }}
        className={`isolate -m-1 flex shrink-0 flex-col gap-2.5 overflow-y-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${more && !end ? '[mask-image:linear-gradient(black_86%,transparent)]' : ''}`}>
        {seats.tiles.map((one) => tile(one, column, 'small'))}
      </div>
    )
  }
  if (as === 'under') {
    // One row. With more people than its room holds it scrolls sideways, and a wheel turns it. A row that scrolls
    // also clips, and a speaking tile's glow lies outside the tile: so it is a scroller only while it has to be,
    // and keeps 4 px all round then for the tile's edge and the selected outline
    const scrolls = count * (STRIP_TILE.w + 10) - 10 > room.w
    return (
      <div ref={roomRef} className="flex w-full shrink-0 justify-center">
        <div ref={seats.list} role="list" aria-label={label} onWheel={(e) => { const el = e.currentTarget; if (!e.deltaX && el.scrollWidth > el.clientWidth) el.scrollLeft += e.deltaY }}
          className={`isolate flex gap-2.5 ${scrolls ? '-m-1 max-w-[calc(100%+8px)] overflow-x-auto p-1' : ''}`}>
          {seats.tiles.map((one) => tile(one, STRIP_TILE, 'small'))}
        </div>
      </div>
    )
  }
  const gap = tileGap(desktop)
  const height = room.h - (lead ? leadSize.h + 12 : 0)
  let box = fit(count, room.w, height, gap, small)
  if (box.scroll) box = fit(count, room.w - SCROLL_ROOM, height, gap, small)
  const width = box.cols * box.w + gap * (box.cols - 1)
  return (
    // The room: its size never depends on the tiles, so measuring it can't feed back
    <div ref={roomRef} className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3">
      {lead && <div ref={leadRef} className="flex w-full shrink-0 justify-center [&>*]:max-w-full">{lead}</div>}
      {/* A grid that scrolls also clips, and a speaking tile's glow lies outside the tile: it keeps room for the glow round
          the tiles (16 px at the sides on a phone, 24 otherwise), which at the sides lies over the padding of the room around it */}
      <div ref={seats.list} role="list" aria-label={label}
        style={box.scroll ? { width: width + SCROLL_ROOM } : { width, height: box.rows * box.h + gap * (box.rows - 1) }}
        className={`isolate flex flex-wrap content-start justify-center gap-3 md:gap-4 ${box.scroll ? `min-h-0 max-w-full flex-1 overflow-y-auto box-content px-4 py-6 ${small ? '' : 'md:px-6'}` : 'shrink-0'}`}>
        {room.w > 0 && seats.tiles.map((one) => tile(one, box, 'full'))}
      </div>
    </div>
  )
}

// What sits in the bar under a picture (0.9.13): one outlined button, and a square one for an icon. 44 px on a phone.
const barButton = 'flex h-11 shrink-0 items-center rounded-pill border border-edge bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-hover md:h-9'
const barIcon = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-10 text-ink-soft hover:bg-hover hover:text-ink md:h-9 md:w-9'
// The same two in full screen, where the size follows the finger and not the window's width (a phone on its side is 844 px wide): 44 px under a finger, 36 under a mouse
const fullBarButton = (touch: boolean) => `flex ${touch ? 'h-11 px-4' : 'h-9 px-3.5'} shrink-0 items-center rounded-pill border border-edge bg-surface text-sm font-semibold text-ink hover:bg-hover`
const fullBarIcon = (touch: boolean) => `flex ${touch ? 'h-11 w-11' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-10 text-ink-soft hover:bg-hover hover:text-ink`
// …and pressed, as the channel header's Members button is while its list shows
const fullBarIconOn = (touch: boolean) => `flex ${touch ? 'h-11 w-11' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-10 bg-selected text-ink`
// Whether the people were last shown in full screen: the next full screen opens the same way, until the page is loaded again
let peopleInFull = false
// What had the keyboard's focus when full screen was asked for: where it returns if the picture goes away under the full screen
let focusBeforeFull: Element | null = null
// What may stay over a picture in full screen while the controls rest, in the name pill's colors: a round mark for your own
// microphone or sound (its color is written beside it), and the name of whoever talks, edged in the color that says so
const fullMark = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-pill border border-pill-line bg-pill/80 backdrop-blur-[6px] animate-pop'
const talkerPill = 'flex h-7 min-w-0 items-center gap-1.5 rounded-pill border border-say bg-pill/80 pl-1 pr-2.5 text-[13px] font-semibold text-on-pill shadow-[0_0_0_1px_var(--say)] backdrop-blur-[6px] animate-pop'

/**
 * A share's own volume, for you alone: a game can be turned down without the
 * person. In the bar under the picture: a slider where the bar has room, a
 * button that opens one where it hasn't (`compact`).
 */
function ShareVolume({ userId, name, compact, icon = barIcon, above = false }: {
  userId: string; name: string | undefined; compact: boolean
  // Its buttons' look (full screen sizes them by the finger), and whether the slider opens above its own button: in the full-screen row, where there is no bar's end to open from
  icon?: string; above?: boolean
}) {
  const { t } = useTranslation()
  const saved = useVoiceSettings((s) => s.shares[userId])
  const setShare = useVoiceSettings((s) => s.setShare)
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const volume = saved?.volume ?? 100
  const muted = !!saved?.muted
  const words = muted ? t('Muted') : `${volume}%`
  const about = name ? t('Only what you hear. {{name}}’s voice has its own volume.', { name }) : t('Only what you hear. Someone’s voice has its own volume.')
  if (!compact) {
    return (
      <span role="group" aria-label={t('This share’s volume')} title={about} className="flex shrink-0 items-center gap-1.5 text-[13px] text-ink-soft">
        <button onClick={() => setShare(userId, { muted: !muted })} aria-pressed={muted} aria-label={t('Mute this share for me')} className={icon}>
          {muted ? <SpeakerOffIcon size={18} /> : <SpeakerIcon size={18} />}
        </button>
        <input type="range" min={0} max={200} step={5} value={volume} disabled={muted} aria-label={t('This share’s volume')} aria-valuetext={`${volume}%`}
          onChange={(e) => setShare(userId, { volume: Number(e.target.value) })}
          className="w-24 accent-[rgb(var(--accent))] disabled:opacity-50" />
        <span className="w-11 tabular-nums">{words}</span>
      </span>
    )
  }
  return (
    <span ref={ref} className={`flex shrink-0 ${above ? 'relative' : ''}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={muted ? t('This share’s volume: muted') : t('This share’s volume: {{volume}}%', { volume })} title={t('This share’s volume')} className={icon}>
        {muted ? <SpeakerOffIcon size={18} /> : <SpeakerIcon size={18} />}
      </button>
      {open && (
        // Over the picture's foot while it is open, from the bar's right end (the bar is what it is placed against); in the full-screen row, above its own button
        <div role="group" aria-label={t('This share’s volume')} className={`absolute z-10 w-[250px] rounded-xl border border-edge bg-surface p-3 text-left text-ink shadow-lift-1 ${above ? 'bottom-full left-0 mb-5' : 'bottom-12 right-0 max-w-full'}`}>
          <div className="flex items-center justify-between text-sm font-semibold">
            <label htmlFor="share-volume">{t('Share’s volume')}</label>
            <span className="text-ink-soft">{words}</span>
          </div>
          <input id="share-volume" type="range" min={0} max={200} step={5} value={volume} disabled={muted}
            onChange={(e) => setShare(userId, { volume: Number(e.target.value) })}
            className="my-2 w-full accent-[rgb(var(--accent))] disabled:opacity-50" aria-valuetext={`${volume}%`} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <CheckboxInput checked={muted} onChange={(e) => setShare(userId, { muted: e.target.checked })} />
            {t('Mute this share for me')}
          </label>
          <p className="mt-1.5 text-xs text-muted">{about}</p>
        </div>
      )}
    </span>
  )
}

// Whether this browser stands a range input upright when its writing mode is vertical (Chrome 124, Firefox 120, Safari 17.4, all of
// 2024). An older one draws it level whatever it is told: there the slider is left level in its column, 44 px wide and the right way
// round, and is not turned. Asked of the browser once, by the shape it gives such a slider
let uprightRange: boolean | undefined
function standsUpright() {
  if (uprightRange === undefined) {
    const probe = document.createElement('input')
    probe.type = 'range'
    probe.style.cssText = 'position:absolute;visibility:hidden;writing-mode:vertical-lr'
    document.body.appendChild(probe)
    uprightRange = probe.offsetHeight > probe.offsetWidth
    probe.remove()
  }
  return uprightRange
}

/**
 * A share's volume in the call's short form (0.9.13, board 15.32): a column
 * beside the picture and as high as it, with nothing to open. The slider
 * stands upright with 100% marked at its middle (it runs to 200%), and the
 * speaker under it mutes the share for you. The number shows while the volume
 * is being changed and goes a moment after; a screen reader always has it.
 */
function SideVolume({ userId, name }: { userId: string; name: string | undefined }) {
  const { t } = useTranslation()
  const upright = standsUpright()
  const saved = useVoiceSettings((s) => s.shares[userId])
  const setShare = useVoiceSettings((s) => s.setShare)
  const volume = saved?.volume ?? 100
  const muted = !!saved?.muted
  // The number is up from a change (a drag, an arrow key, the speaker's button) until 1.2 s after the last one, and for as long as the slider is held
  const [told, setTold] = useState(false)
  const [changes, setChanges] = useState(0)
  const [held, setHeld] = useState(false)
  const tell = () => { setTold(true); setChanges((n) => n + 1) }
  // The keys are answered here, so every browser agrees: left to itself an upright slider takes Right as quieter and Left as louder
  // in Firefox and Safari, and Home as the loud end in Safari. Up and Right are louder, Down and Left quieter, by 5; Page Up and
  // Page Down by 20; Home is silence and End is 200%
  const onKey = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const to = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? volume + 5 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? volume - 5
      : e.key === 'PageUp' ? volume + 20 : e.key === 'PageDown' ? volume - 20 : e.key === 'Home' ? 0 : e.key === 'End' ? 200 : null
    if (to === null) return
    e.preventDefault()
    setShare(userId, { volume: Math.max(0, Math.min(200, to)) })
    tell()
  }
  useEffect(() => {
    if (!changes || held) return
    const timer = setTimeout(() => setTold(false), 1200)
    return () => clearTimeout(timer)
  }, [changes, held])
  // Let go anywhere: the pointer may have left the slider by then
  useEffect(() => {
    if (!held) return
    const up = () => setHeld(false)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up) }
  }, [held])
  return (
    <span role="group" aria-label={t('This share’s volume')} title={name ? t('Only what you hear. {{name}}’s voice has its own volume.', { name }) : t('Only what you hear. Someone’s voice has its own volume.')} className="group/volume flex h-full w-11 shrink-0 flex-col items-center">
      {/* Its room is kept, so nothing moves as it comes and goes: there at once at a change, and it fades over 200 ms. A mouse over the column
          or the keyboard on the slider shows it too, so the value can be read without changing it */}
      <span aria-hidden="true" className={`mb-1 h-4 whitespace-nowrap text-xs font-medium leading-4 tabular-nums text-ink-soft still:transition-none group-has-[input:focus-visible]/volume:opacity-100 [@media(hover:hover)]:group-hover/volume:opacity-100 ${
        told ? 'opacity-100' : 'opacity-0 transition-opacity duration-200'}`}>{muted ? t('Muted') : `${volume}%`}</span>
      <span className="relative mb-0.5 min-h-0 w-11 flex-1">
        {/* 100%, at the middle */}
        <span aria-hidden="true" className="absolute inset-x-[9px] top-1/2 h-px bg-faint" />
        {/* Upright by its writing mode, which puts the quiet end at the top, and turned half round so that it is at the foot. (`direction: rtl`
            would do the same without the turn, but WebKit then draws the filled part from the top while the knob runs from the foot.)
            The whole 44 px takes a finger */}
        <input type="range" min={0} max={200} step={5} value={volume} disabled={muted} aria-label={t('This share’s volume')} aria-orientation={upright ? 'vertical' : undefined} aria-valuetext={muted ? t('Muted') : `${volume}%`}
          onPointerDown={() => { setHeld(true); tell() }} onKeyDown={onKey} onChange={(e) => { setShare(userId, { volume: Number(e.target.value) }); tell() }}
          className={`absolute inset-0 h-full w-full cursor-pointer accent-[rgb(var(--accent))] disabled:cursor-default disabled:opacity-[.45] ${upright ? 'rotate-180 [writing-mode:vertical-lr]' : ''}`} />
      </span>
      <button type="button" onClick={() => { setShare(userId, { muted: !muted }); tell() }} aria-pressed={muted} aria-label={t('Mute this share for me')}
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill ${muted ? 'bg-danger-soft text-danger-ink' : 'text-ink-soft hover:bg-hover hover:text-ink'}`}>
        {muted ? <SpeakerOffIcon size={18} /> : <SpeakerIcon size={18} />}
      </button>
    </span>
  )
}

/** A symbol beside the picture in the short form: 44 px and round, and it says its name on hover, on focus and to a screen reader. */
function SideButton({ label, onClick, outlined, at, children }: {
  label: string; onClick: () => void; children: React.ReactNode
  // The way back from the picture is the one that stands out
  outlined?: boolean
  // Full screen: where the focus returns on leaving it
  at?: React.Ref<HTMLButtonElement>
}) {
  return (
    <button type="button" ref={at} onClick={onClick} aria-label={label}
      className={`group/side relative flex h-11 w-11 shrink-0 items-center justify-center rounded-pill ${outlined ? 'border border-edge bg-surface text-ink hover:bg-hover' : 'text-ink-soft hover:bg-hover hover:text-ink'}`}>
      {children}
      {/* Its name opens toward the picture, where there is room for it */}
      <span aria-hidden="true" className="pointer-events-none absolute right-full top-1/2 z-10 mr-2.5 hidden -translate-y-1/2 whitespace-nowrap rounded-10 bg-ink px-3 py-2 text-[13px] font-medium leading-snug text-paper shadow-lift-1 group-focus-visible/side:block [@media(hover:hover)]:group-hover/side:block">{label}</span>
    </button>
  )
}

/** One of the people beside a picture in the short form: their avatar, ringed while they talk, with a mark when they can't be heard; or a line with their name. It opens their card, as a tile does. */
function Face({ serverId, channelId, p, you, selected, onOpen, line }: {
  serverId: string; channelId: string; p: VoiceParticipant; you: boolean; selected: boolean; onOpen: (rect: DOMRect) => void; line: boolean
}) {
  const { t } = useTranslation()
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const name = member?.name ?? t('Someone')
  const deaf = p.deafened || p.serverDeafened
  // The name and its states, for a screen reader
  const state = [voiceStateWords(p, speaking), ...(p.camera ? [t('camera on')] : []), ...(p.screen ? [t('sharing their screen')] : [])]
  const Tag = you ? 'div' : 'button'
  return (
    <Tag role="listitem" title={line ? undefined : name} aria-label={labelList([you ? t('{{name}} (you)', { name }) : name, ...state])}
      {...(!you && { onClick: (e: React.MouseEvent<HTMLElement>) => onOpen(pointRect(e)) })}
      {...(!you && { onContextMenu: (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); onOpen(pointRect(e)) } })}
      className={`${line ? `flex h-9 shrink-0 items-center gap-2.5 rounded-10 px-2 text-left text-sm text-ink ${you ? '' : 'hover:bg-hover'}` : 'relative flex h-8 w-8 shrink-0 rounded-avatar'} ${
        selected ? `outline outline-2 outline-accent ${line ? '-outline-offset-2' : 'outline-offset-2'}` : ''} ${you ? '' : 'cursor-pointer'}`}>
      {/* The ring is clear of the avatar by the page's own color */}
      <span className={`flex shrink-0 rounded-avatar ${speaking ? 'shadow-[0_0_0_2px_rgb(var(--paper)),0_0_0_4px_rgb(var(--accent))]' : ''} ${deaf ? 'opacity-[.55]' : ''}`}>
        <Avatar id={p.userId} name={name} image={member?.image} size={line ? 28 : 32} speaking={speaking} />
      </span>
      {line ? (
        <>
          <span className={`min-w-0 truncate ${speaking ? 'font-semibold' : ''}`}>{name}{you && <span className="ml-1 font-normal text-muted">{t('(you)')}</span>}</span>
          <StateIcons p={p} size={14} />
        </>
      ) : (deaf || p.muted || p.serverMuted) && (
        <span className={`absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full border border-edge bg-surface ${p.serverMuted || p.serverDeafened ? 'text-danger' : 'text-ink-soft'}`}>
          {deaf ? <HeadphonesOffIcon size={10} /> : <MicOffIcon size={10} />}
        </span>
      )}
    </Tag>
  )
}

/**
 * The people beside a picture in the short form (board 15.32): avatars three
 * to a row, or a line each with their name in a wide window that has a line
 * for everyone. More than fit scroll under the share's name, with no bar of
 * their own, and the foot fades while there is more below.
 */
function Faces({ serverId, channel, people, me, selected, onOpen, names }: {
  serverId: string; channel: Channel; people: VoiceParticipant[]; me: string | undefined
  selected: string | undefined; onOpen: (p: VoiceParticipant) => (rect: DOMRect) => void; names: boolean
}) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  const read = () => { const el = list.current; if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 2) }
  // After every draw: the room, the people and the name over them all change what fits
  useEffect(read)
  return (
    // 4 px all round for the talker's ring and the mark at an avatar's corner, which a list that scrolls would cut
    <div ref={list} role="list" aria-label={t('People in {{channel}}', { channel: channel.name })} onScroll={read}
      className={`-m-1 flex min-h-0 max-w-[calc(100%+8px)] overflow-y-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
        names ? 'flex-col gap-0.5' : 'w-[116px] flex-wrap content-start justify-center gap-1.5'} ${more ? '[mask-image:linear-gradient(black_80%,transparent)]' : ''}`}>
      {people.map((p) => (
        <Face key={p.userId} serverId={serverId} channelId={channel.id} p={p} you={p.userId === me} selected={selected === p.userId} onOpen={onOpen(p)} line={names} />
      ))}
    </div>
  )
}

/** Who is watching your share: up to five by name, then just how many. Only you are told. */
function Watchers({ watchers, nameOf }: { watchers: string[]; nameOf: (id: string) => string }) {
  const { t } = useTranslation()
  // The names as a list with no "and" ("Ana, Ben, Cy"), as it always was
  const words = watchers.length === 0 ? t('Nobody is watching yet')
    : watchers.length > 5 ? t('{{count}} watching', { count: watchers.length })
    : t('Watching: {{people}}', { people: labelList(watchers.map(nameOf)) })
  return <span role="status" aria-label={t('Who is watching your share')} className="truncate">{words}</span>
}

/**
 * The shares on offer in a call, each a line: who is sharing and what they
 * call it, with Watch. Nothing of a share arrives until it's watched: its
 * picture is the heaviest thing in a call, and its sound shouldn't start on
 * its own. The share you watch is on the stage, not here (0.9.13). Your own
 * has a line too while it has no preview on the stage.
 */
function ShareTiles({ sharers, mine, nameOf, knownName }: {
  sharers: VoiceParticipant[]; nameOf: (id: string) => string; knownName: (id: string) => string | undefined
  // You're sharing with no preview on the stage: who watches, and whether there is a preview to bring back (the Slandr window itself has none)
  mine?: { watchers: string[]; canShow: boolean; ownWindow: boolean
    // A capture device (0.10.2): what the others are told it is ('' not known yet); null for a screen
    capture: string | null }
}) {
  const { t } = useTranslation()
  const { watch } = useVoiceStore.getState()
  if (!sharers.length && !mine) return null
  const line = 'flex min-h-11 max-w-full items-center gap-2.5 rounded-pill border border-edge bg-surface py-1 pl-4 pr-[5px] text-sm'
  return (
    <div role="list" aria-label={t('Screen shares')} className="flex max-w-full shrink-0 flex-wrap justify-center gap-2">
      {mine && (
        <div role="listitem" className={line}>
          <span className="flex shrink-0 text-muted"><ScreenIcon size={16} /></span>
          <span className="min-w-0 truncate">
            <span className="font-semibold">{mine.capture === null ? t('You’re sharing your screen') : mine.capture ? t('You’re sharing {{name}}', { name: mine.capture }) : t('You’re sharing a capture device')}</span>
            {mine.ownWindow && <span className="text-muted"> · {t('the Slandr window isn’t shown here')}</span>}
          </span>
          <span className="flex min-w-0 shrink-[3] text-[13px] text-muted"><Watchers watchers={mine.watchers} nameOf={nameOf} /></span>
          <SoundFrom variant="line" />
          {mine.canShow && (
            <button onClick={() => useVoiceSettings.getState().set({ showMyShare: true })}
              className="flex h-11 shrink-0 items-center rounded-pill border border-edge bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-hover md:h-[34px]">{t('Show the preview')}</button>
          )}
        </div>
      )}
      {sharers.map((p) => (
        <div key={p.userId} role="listitem" className={line}>
          <span className="flex shrink-0 text-muted"><ScreenIcon size={16} /></span>
          {/* What they call it is their own words; with none, "their screen"; a name not known yet, "Someone": each a
              sentence of its own (a pronoun isn't a name) */}
          <span className="min-w-0 truncate">{knownName(p.userId)
            ? p.screenName
              ? <Trans t={t}><span className="font-semibold">{{ name: knownName(p.userId) }}</span> is sharing {{ screen: p.screenName }}</Trans>
              : <Trans t={t}><span className="font-semibold">{{ name: knownName(p.userId) }}</span> is sharing their screen</Trans>
            : p.screenName
              ? <Trans t={t}><span className="font-semibold">Someone</span> is sharing {{ screen: p.screenName }}</Trans>
              : <Trans t={t}><span className="font-semibold">Someone</span> is sharing their screen</Trans>}</span>
          <button onClick={() => watch(p.userId)} className="h-11 shrink-0 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:opacity-90 md:h-[34px]">{t('Watch')}</button>
        </div>
      ))}
    </div>
  )
}

/** Who is talking, over a picture in full screen: their name in the pill, for as long as they talk and a second more. */
function Talker({ serverId, userId }: { serverId: string; userId: string }) {
  const { t } = useTranslation()
  const member = useVoicePerson(serverId, userId)
  const name = member?.name ?? t('Someone')
  return (
    <span className={talkerPill}>
      <Avatar id={userId} name={name} image={member?.image} size={20} />
      <span className="truncate">{name}</span>
    </span>
  )
}

/**
 * The speaker in full screen: their camera, or their avatar on the stage's
 * color, ringed while they talk, with their name where a tile has it. In a
 * box of 16:9 in the middle of the screen, as the speaker's stage is.
 */
function FullSpeaker({ serverId, channelId, p, box }: { serverId: string; channelId: string; p: VoiceParticipant; box: { w: number; h: number } }) {
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const camera = useVoiceStore((s) => s.tracks[p.userId]?.camera)
  const whole = useVoiceSettings((s) => s.cameraFit === 'whole')
  const { t } = useTranslation()
  const name = member?.name ?? t('Someone')
  return (
    <div role="listitem" aria-label={labelList([name, voiceStateWords(p, speaking), ...(camera ? [t('camera on')] : [])])} style={{ width: box.w, height: box.h }}
      className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center">
      {/* The last speaker's camera stays until this one's has a frame; with no camera, or none after two seconds, their avatar:
          240 px, less on a screen too short for it and the controls under it. The ring is clear of the avatar by the stage's own color */}
      <SpeakerPicture camera={camera} fit={whole ? 'contain' : 'cover'} frame="absolute inset-0" face={(
        <span className={`flex h-[min(240px,40vh)] w-[min(240px,40vh)] shrink-0 rounded-avatar text-[min(96px,16vh)] transition-shadow duration-quick still:transition-none ${
          speaking ? 'shadow-[0_0_0_4px_rgb(var(--stage)),0_0_0_7px_var(--say),0_0_36px_rgb(var(--accent)/0.4)]' : ''} ${p.deafened || p.serverDeafened ? 'opacity-[.55]' : ''}`}>
          <Avatar id={p.userId} name={name} image={member?.image} fill speaking={speaking} />
        </span>
      )} />
      {/* Over a camera there is no avatar to ring: the name's own edge says who talks */}
      <span className={`absolute bottom-4 left-4 flex max-w-[calc(100%-2rem)] font-semibold ${namePill} ${camera ? 'backdrop-blur-[6px]' : ''} ${camera && speaking ? 'shadow-[0_0_0_2px_var(--say)]' : ''}`}>
        <span className="truncate">{name}</span>
        <StateIcons p={p} size={14} onPill />
      </span>
    </div>
  )
}

/**
 * The stage (3.41–3.44): the screen share you chose to watch, your own share
 * as the others see it, or in speaker view whoever talks. The picture keeps
 * its own shape and nothing is drawn on it (0.9.13): whose screen it is, its
 * volume, full screen and Stop watching are one bar under it.
 *
 * In full screen (a share you watch, or the speaker) the picture is alone.
 * The controls come when the pointer moves, at a tap or at a key, and go
 * three seconds later: one row on a screen wider than tall, a card of two
 * rows on one taller than wide; under the picture where the screen leaves a
 * band for them, over its foot where it doesn't. A mark stays while you're
 * muted, and the name of whoever talks.
 */
function Stage({ serverId, channel, stage, people, me, controls, leave, watchers, nameOf, lay, shape, side, selected, onOpen, onShape }: {
  serverId: string; channel: Channel; stage: { kind: 'screen' | 'person'; userId: string } | { kind: 'mine' }; people: VoiceParticipant[]; me: string | undefined
  // The call's controls that come along into full screen: Mute, Deafen and Camera, and Leave apart from them
  controls: React.ReactNode; leave: React.ReactNode
  watchers: string[]; nameOf: (id: string) => string
  // The picture's size and the bar's width (lib/callLayout; null until the room is measured), the picture's shape (width over height), and the column of people when they sit beside the picture
  lay: StageFit | null; shape: number; side?: React.ReactNode
  // The speaker's tile opens their card, like any other
  selected: string | undefined; onOpen: (p: VoiceParticipant) => (rect: DOMRect) => void
  // The picture's shape, once its video says
  onShape: (ratio: number) => void
}) {
  const { t } = useTranslation()
  // What goes full screen: the picture's own box. In full screen it is the screen, and `room` is its size
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ w: 0, h: 0 })
  const foot = useRef<HTMLDivElement>(null)
  const fullButton = useRef<HTMLButtonElement>(null)
  const touch = useTouch()
  // Which picture is full screen, by the box's own mark. Compared with the picture on stage now, so a picture that changes
  // under a full screen is not drawn as full for a moment in its new box, before the browser says the screen was left
  const onStage = stage.kind === 'screen' ? stage.userId : stage.kind
  const [fullOf, setFullOf] = useState<string>()
  const full = fullOf === onStage
  // In full screen the controls show while the pointer moves and go three seconds after it rests, unless the pointer is on them or the keyboard's focus is in them; a key or a touch brings them back
  const [awake, setAwake] = useState(true)
  const moved = useRef(0)
  const at = useRef('')
  // Whether they are up, for the listeners below
  const up = useRef(true)
  useEffect(() => { up.current = awake }, [awake])
  // How tall the controls are, as drawn: where they go depends on it
  const [footH, setFootH] = useState(0)
  // The people of the call under the picture in full screen, on request (the People control)
  const [showPeople, setShowPeople] = useState(peopleInFull)
  // Only a press on People moves the picture and the controls as a sheet moves, and for as long as that takes. Entering full
  // screen, a screen turning and a share's own shape arriving put them in their places at once
  const [sliding, setSliding] = useState(false)
  useEffect(() => {
    if (!sliding) return
    const timer = setTimeout(() => setSliding(false), 300)
    return () => clearTimeout(timer)
  }, [sliding, showPeople])
  const tracks = useVoiceStore((s) => (stage.kind === 'mine' ? undefined : s.tracks[stage.userId]))
  const sharer = useVoicePerson(serverId, stage.kind === 'mine' ? '' : stage.userId)
  const shareAudio = !!tracks?.screenAudio
  const { stopWatching } = useVoiceStore.getState()
  const sharing = stage.kind === 'screen' ? people.find((p) => p.userId === stage.userId) : undefined
  const myScreen = useVoiceStore((s) => s.myScreen)
  // Your own share is a capture device (0.10.2): named as the others are told it, and not called your screen
  const myCapture = useVoiceStore((s) => s.shareKind === 'capture')
  const myShareName = (myCapture && people.find((p) => p.userId === me)?.screenName) || null
  // Your own microphone and sound, for the mark that stays at rest. It reminds someone who could talk: listening with no microphone is not marked
  const lock = useSelfLock()
  const myMuted = useVoiceStore((s) => s.muted || s.deafened)
  const myDeaf = useVoiceStore((s) => s.deafened)
  // Whoever talks over a share (not you: you know): named for as long as they talk and a second more. The speaker's own picture says it
  const speakingNow = useVoiceStore((s) => s.speaking)
  const talking = full && stage.kind === 'screen'
    ? people.find((p) => p.userId !== me && speakingNow[p.userId] && !p.muted && !p.deafened && !p.serverMuted && !p.serverDeafened)?.userId
    : undefined
  const [said, setSaid] = useState<string>()
  // Who's talking, over a share you watch in full screen (0.10.2, FullLights): unless turned off in Voice settings; how wide it is drawn
  const lightsOn = useVoiceSettings((s) => s.fullLights)
  const [lightsW, setLightsW] = useState(0)
  useEffect(() => {
    if (talking) { setSaid(talking); return }
    const timer = setTimeout(() => setSaid(undefined), 1000)
    return () => clearTimeout(timer)
  }, [talking])
  useEffect(() => {
    // Read together, so the first draw in full screen already has the screen's size (and a screen that turns is read again)
    const read = () => {
      const el = box.current
      if (!el || document.fullscreenElement !== el) { setFullOf(undefined); return }
      const w = el.clientWidth, h = el.clientHeight
      setRoom((was) => (was.w === w && was.h === h ? was : { w, h }))
      setFullOf(el.dataset.picture)
    }
    document.addEventListener('fullscreenchange', read)
    window.addEventListener('resize', read)
    return () => { document.removeEventListener('fullscreenchange', read); window.removeEventListener('resize', read) }
  }, [])
  // One row (board 15.31's B) on a screen wider than tall, the card of two rows (A) on one taller than wide
  // …and on one too narrow for the row (a small phone on its side): with nothing of the name left it needs 615 px,
  // and 667 with the People control, which is offered from 268 px of height
  const row = room.w >= room.h && room.w >= (room.h >= 268 ? 700 : 648)
  const wasFull = useRef(false)
  useEffect(() => {
    // The button the focus was on is drawn again with the controls, and back by the picture on leaving: the focus goes with it.
    // Again when the controls change form (a screen turned) and the focus fell out of the stage with the button that was redrawn
    if (full ? !box.current?.contains(document.activeElement) : wasFull.current) fullButton.current?.focus({ preventScroll: true })
    wasFull.current = full
  }, [full, row])
  // Full screen is drawn in another place when the call changes form: under the picture, or at its right in a short window. A computer's
  // window is its own size again a moment AFTER the page hears that full screen was left, so the focus just put on Full screen above
  // is on a button that is redrawn at once. Where the button has the focus as the form changes (read while the old one is still on
  // the page), the focus goes with it
  const sided = !!lay?.sides
  const onFull = useRef(false)
  onFull.current = !!fullButton.current && document.activeElement === fullButton.current
  useLayoutEffect(() => {
    if (onFull.current && document.activeElement !== fullButton.current) fullButton.current?.focus({ preventScroll: true })
  }, [sided])
  useEffect(() => {
    if (!full) return
    const wake = () => { moved.current = Date.now(); setAwake(true) }
    wake()
    // The desktop app's own shortcuts (push to talk, mute, deafen) work in any window, and reach this page as keys too
    let shell: (Binding | null)[] = []
    void desktopApp?.shortcuts.get().then((s) => { shell = Object.values(s.bindings) }).catch(() => {})
    // A key wakes them as the pointer does, so the controls can be reached without a mouse. Not the key held to talk,
    // a key held down, a modifier alone, or one of the desktop app's shortcuts: none of those is a reach for the controls
    // A press that brings the controls must not also press one of them. A finger's click is aimed after the finger lifts, when the
    // controls are already up and take the pointer (a mouse's is aimed as its button goes down), so a tap on the resting picture
    // where Leave is would leave the call. What follows a press made at rest is dropped if it lands on the controls
    let blind = false
    const onDown = () => { blind = !up.current; wake() }
    const onPress = (e: MouseEvent) => {
      if (blind && foot.current?.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation() }
      if (e.type === 'click') blind = false
    }
    // Focus that reaches the controls with no key (a screen reader, a switch) brings them too: nothing holds the focus unseen
    const onFocus = (e: FocusEvent) => { if (foot.current?.contains(e.target as Node)) wake() }
    const onKey = (e: KeyboardEvent) => {
      // A key's own click (Enter on a control) is never the press that woke them
      blind = false
      // Esc is the browser's own way out and seldom gets here; where it does (a shell that leaves it to the page), it still leaves
      if (e.key === 'Escape') { if (document.fullscreenElement === box.current) void document.exitFullscreen().catch(() => {}); return }
      const v = useVoiceSettings.getState()
      if (e.repeat || (v.mode === 'pushToTalk' && e.code === v.pushToTalkKey)) return
      const pressed = bindingFromEvent(e)
      if (!pressed || shell.some((b) => sameBinding(b, pressed))) return
      wake()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onPress, true)
    document.addEventListener('click', onPress, true)
    document.addEventListener('focusin', onFocus)
    const check = setInterval(() => {
      const el = foot.current
      // They stay while a mouse is on them or the keyboard's focus is in them. A finger leaves :hover on what it last touched, so on a touch screen hover says nothing
      const held = (!touch && !!el?.matches(':hover')) || !!el?.querySelector(':focus-visible')
      if (Date.now() - moved.current <= 3000 || held) return
      // A control that was clicked still has the focus. It goes to the picture, so that a key pressed later brings the controls and presses nothing unseen
      if (el?.contains(document.activeElement)) box.current?.focus({ preventScroll: true })
      setAwake(false)
    }, 500)
    return () => {
      clearInterval(check); document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onPress, true); document.removeEventListener('click', onPress, true); document.removeEventListener('focusin', onFocus)
    }
  }, [full, touch])
  // The controls change height with their form
  useLayoutEffect(() => {
    const el = foot.current
    if (!full || !el) return
    const measure = () => setFootH(el.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [full, row])
  // Not every browser can put an element full screen (an iPhone can't): there the button isn't offered
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else { focusBeforeFull = document.activeElement; setAwake(true); void box.current?.requestFullscreen().catch(() => {}) }
  }
  // A real move of the pointer: the browser also sends one when what lies under a still pointer changes, as it does when the controls go
  const onMove = (e: React.PointerEvent) => {
    const now = `${e.clientX},${e.clientY}`
    if (now === at.current) return
    at.current = now
    moved.current = Date.now()
    setAwake(true)
  }
  const person = stage.kind === 'person' ? people.find((p) => p.userId === stage.userId) : undefined
  // Not known yet: screenLabel and the volume's words say "Someone" in sentences of their own
  const name = sharer?.name
  if (!lay) return null

  const card = Math.min(room.w - 32, 960)
  // The call's controls are pills with their words where the row has room for them (a screen 1,280 px wide) or the card has (640 px),
  // and round with their names under them otherwise (a phone on its side, a phone held upright)
  const pills = row ? room.w >= 1280 : card >= 640
  // A bar too narrow for the slider and the notes keeps the names and the buttons, and the volume is a button that opens its slider
  const compact = !full ? lay.bar < 600 : touch || (row ? room.w < 1024 : card < 640)
  // The picture in the screen: it keeps its shape, so a tall screen has a band of the stage's color above it and below it.
  // With room in that band for the controls and 12 px either side of them, they sit under the picture and the marks above it; without, over its foot and its top corner
  const ratio = stage.kind === 'person' ? 16 / 9 : shape
  const shaped = (h: number) => ({ w: Math.min(room.w, Math.round(h * ratio)), h: Math.min(h, Math.round(room.w / ratio)) })
  const alone = shaped(room.h)
  const band = Math.floor((room.h - alone.h) / 2)
  // The people, when asked for: one row of the call's small tiles, 12 px under the picture. Where the band under the picture holds them
  // (a tall screen) the picture stays as it is; where it doesn't, the picture gives up the height, keeps its shape, and the two are centred
  // together with 8 px above and below. Not offered on a screen so short that the picture would be left under 140 px high
  const ROW = STRIP_TILE.h + 12
  const roomy = band >= ROW + 12
  // …nor on a card too narrow to hold the control beside its four round ones (a phone 320 px wide: it needs 328 px of card)
  const canPeople = (roomy || room.h - ROW - 16 >= 140) && (row || card >= 328)
  const withPeople = full && showPeople && canPeople
  const others = stage.kind === 'person' ? people.filter((p) => p.userId !== stage.userId) : people
  const pic = withPeople && !roomy ? shaped(room.h - ROW - 16) : alone
  // A screen taller than wide whose band holds the people but not the card under them as well (a phone under some 770 px tall): the picture
  // moves up by what is missing, where the band above it has that to give, so the card sits under the people and not over the picture
  const missing = withPeople && roomy && !row && footH > 0 ? footH + 24 + ROW - (room.h - band - alone.h) : 0
  const lift = missing > 0 && missing <= band - 46 ? missing : 0
  const picTop = withPeople && !roomy ? Math.floor((room.h - pic.h - ROW) / 2) : band - lift
  const picFoot = picTop + pic.h
  // The controls go under the picture, and under the people when they show, where the screen has their height and 12 px either side left there
  const under = footH > 0 && room.h - picFoot - (withPeople ? ROW : 0) >= footH + 24
  // The picture moves and changes size with the people, as a sheet rises (240 ms, --normal); at once with Motion off
  const slide = sliding ? 'transition-[top,height] duration-normal ease-arrive still:transition-none' : ''
  // The card on a phone held upright has no room in its first row for one more control
  const tight = !row && card < 640
  // They rise in over 150 ms and sink away over 240; at once with reduced motion. At rest they take no pointer, but stay in the tab order
  const motion = `${sliding ? 'transition-[opacity,transform,top,bottom]' : 'transition-[opacity,transform]'} still:transition-none ${awake ? 'duration-quick ease-arrive' : 'pointer-events-none translate-y-2 opacity-0 duration-normal ease-leave'}`
  const button = full ? fullBarButton(touch) : barButton
  const icon = full ? fullBarIcon(touch) : barIcon
  const toFull = canFull && (
    <button ref={fullButton} onClick={toggleFull} aria-label={full ? t('Leave full screen') : t('Full screen')} title={full ? t('Leave full screen (Esc)') : t('Full screen')} className={icon}>
      {full ? <ExitFullscreenIcon /> : <FullscreenIcon />}
    </button>
  )
  // The people, on request: the app's members icon, pressed while they show, named and pressed as the channel header's Members button is
  const toPeople = full && canPeople && (
    <button onClick={() => { peopleInFull = !showPeople; setShowPeople(!showPeople); setSliding(true) }} aria-label={t('People')} aria-pressed={withPeople} title={t('People')}
      className={withPeople ? fullBarIconOn(touch) : icon}>
      <PeopleIcon />
    </button>
  )

  const bar = stage.kind === 'screen' ? (
    <>
      <span className="flex shrink-0 text-muted"><ScreenIcon size={18} /></span>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-semibold">{screenLabel(name)}</span>
        {shareAudio && !compact && <span className="text-[13px] text-muted"> · {t('with sound')}</span>}
        {!shareAudio && sharing?.serverScreenSoundOff && <span role="status" className="text-[13px] text-muted"> · {t('sound turned off by a moderator')}</span>}
        {full && <span className="text-[13px] text-muted"> · {channel.name}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {shareAudio && <ShareVolume userId={stage.userId} name={name} compact={compact} icon={icon} />}
        {!tight && toPeople}
        {toFull}
        <button onClick={stopWatching} className={button}>{t('Stop watching')}</button>
      </span>
    </>
  ) : stage.kind === 'mine' ? (
    <>
      <span className="flex shrink-0 text-muted"><ScreenIcon size={18} /></span>
      <span className="shrink-0 font-semibold">{myShareName ?? t('Your screen')}</span>
      {!compact && <span className="min-w-0 shrink-[3] truncate text-[13px] text-muted">· {t('only you see this preview')}</span>}
      <span className="flex-1" />
      <span className="flex min-w-0 text-[13px] text-muted"><Watchers watchers={watchers} nameOf={nameOf} /></span>
      <SoundFrom variant="bar" compact={compact} />
      <button onClick={() => useVoiceSettings.getState().set({ showMyShare: false })} className={barButton}>{t('Hide the preview')}</button>
    </>
  ) : full ? (
    // The speaker has no bar under the picture; on the card in full screen, the call's name and the way out
    <>
      <span className="flex shrink-0 text-muted"><SpeakerIcon size={18} /></span>
      <span className="min-w-0 flex-1 truncate"><span className="font-semibold">{channel.name}</span><span className="text-[13px] text-muted"> · {t('{{count}} people here', { count: people.length, defaultValue_one: '{{count}} person here' })}</span></span>
      {toPeople}
      {toFull}
    </>
  ) : null

  // Your own state, which the controls would say if they were up: headphones when deafened, red when a moderator did it
  const mine = lock.deafen ? { words: t('Deafened by a moderator'), deaf: true, theirs: true }
    : myDeaf ? { words: t('You’re deafened'), deaf: true, theirs: false }
    : lock.mute ? { words: t('Muted by a moderator'), deaf: false, theirs: true }
    : myMuted ? { words: t('You’re muted'), deaf: false, theirs: false }
    : null
  // Who talks is named unless the people's tiles say it, which they do only when all of them are in sight: a row with more
  // people than it shows at once may have the talker's tile out of sight
  const naming = said && !(withPeople && others.length * (STRIP_TILE.w + 10) - 10 <= room.w - 32)
  // The lights top right, level with the marks, which stop 12 px short of them. Not while the People row shows: its tiles say the same, larger
  const lights = full && stage.kind === 'screen' && lightsOn && !withPeople
  const marksTop = under ? picTop - 38 : 16
  const marks = full && (mine || naming) && (
    <div style={{ top: marksTop, ...(lights && lightsW > 0 && { maxWidth: `calc(100% - 2rem - ${lightsW + 12}px)` }) }} className="absolute left-4 z-10 flex max-w-[calc(100%-2rem)] items-center gap-2">
      {mine && (
        <span role="img" aria-label={mine.words} title={mine.words} className={`${fullMark} ${mine.theirs ? 'text-pill-danger' : 'text-on-pill'}`}>
          {mine.deaf ? <HeadphonesOffIcon size={14} /> : <MicOffIcon size={14} />}
        </span>
      )}
      {naming && <Talker serverId={serverId} userId={said} />}
    </div>
  )

  const line = pills ? 'flex items-center gap-2' : 'flex h-[52px] items-center gap-2'
  const sep = <span aria-hidden="true" className={`h-7 w-px shrink-0 bg-edge ${pills ? 'mx-2' : 'mx-1.5 mt-3'}`} />
  // Under the picture and the people; or over the picture's foot, which is the screen's foot until the people take it
  const place = under ? { top: picFoot + (withPeople ? ROW : 0) + 12 } : { bottom: withPeople ? room.h - picFoot + 16 : 16 }
  // What the app tells you in full screen stacks from the top (16 px down), and ends 24 px above the controls however much there is of it
  const tellRoom = Math.max(96, (under ? picFoot + (withPeople ? ROW : 0) + 12 : room.h - (withPeople ? room.h - picFoot + 16 : 16) - footH) - 40)
  const dock = full && (
    <TightBar.Provider value={{ tight: false, count: 0, form: pills ? 'pill' : 'round' }}>
      {row ? (
        // One row, as wide as what it holds, in three groups: the picture, you, the ways out
        <div ref={foot} style={place} className={`absolute inset-x-4 z-10 mx-auto flex w-fit max-w-[calc(100%-2rem)] gap-2 border border-edge bg-surface text-sm text-ink shadow-lift-1 ${
          pills ? 'h-[72px] items-center rounded-pill pl-[22px] pr-2.5' : 'items-start rounded-3xl pb-2 pl-[18px] pr-3 pt-2.5'} ${motion}`}>
          <span className={`min-w-0 ${line}`}>
            <span className="flex shrink-0 text-muted">{stage.kind === 'person' ? <SpeakerIcon size={18} /> : <ScreenIcon size={18} />}</span>
            <span className="min-w-0 truncate">
              <span className="font-semibold">{stage.kind === 'person' ? channel.name : screenLabel(name)}</span>
              {pills && (stage.kind === 'person' || room.w >= 1320) && <span className="text-[13px] text-muted"> · {stage.kind === 'person' ? t('{{count}} people here', { count: people.length, defaultValue_one: '{{count}} person here' }) : channel.name}</span>}
            </span>
            {stage.kind === 'screen' && shareAudio && <ShareVolume userId={stage.userId} name={name} compact={compact} icon={icon} above />}
            {toPeople}
          </span>
          {sep}
          <div role="toolbar" aria-label={t('Voice controls')} className={`flex shrink-0 items-start ${pills ? 'gap-2' : ''}`}>{controls}</div>
          {sep}
          <span className={`shrink-0 ${line}`}>
            {toFull}
            {stage.kind === 'screen' && <button onClick={stopWatching} className={button}>{t('Stop watching')}</button>}
          </span>
          {leave}
        </div>
      ) : (
        // A card of two rows: the picture's bar, then the call's controls
        <div ref={foot} style={place} className={`absolute inset-x-4 z-10 mx-auto flex max-w-[960px] flex-col gap-2 rounded-2xl border border-edge bg-surface px-3 py-2.5 text-sm text-ink shadow-lift-1 ${motion}`}>
          <div className="relative flex items-center gap-2">{bar}</div>
          {tight && toPeople && <span className="absolute bottom-9 left-3 flex">{toPeople}</span>}
          <div role="toolbar" aria-label={t('Voice controls')} className={`flex items-start ${tight && toPeople ? 'justify-end' : 'justify-center'} ${pills ? 'gap-2.5' : ''}`}>{controls}{leave}</div>
        </div>
      )}
    </TightBar.Provider>
  )

  // The short form (board 15.32): no bar under the picture. What it held stands at the picture's two sides, each as high as the picture and
  // centered on its height, 15 px from it. Left, against the picture: whose screen it is, over the others. Right: the share's volume against
  // the picture, then Full screen over Stop watching. Both sides are one width, so the picture is in the middle. Not drawn in full screen
  const sides = lay.sides
  const left = sides && !full && (
    <div style={{ width: sides.w, height: sides.h }} className="flex shrink-0 flex-col items-end justify-center">
      <div className="flex max-h-full min-h-0 max-w-full flex-col items-center gap-2">
        {stage.kind !== 'person' && (
          <p style={{ maxWidth: sides.names ? sides.w : 108 }} className="shrink-0 text-center">
            <span title={stage.kind === 'mine' ? (myCapture ? t('Your share, as the others see it') : t('Your screen, as the others see it. Only you see this preview.')) : screenLabel(name)}
              className="line-clamp-2 text-sm font-semibold leading-[18px] text-ink [overflow-wrap:anywhere]">{stage.kind === 'mine' ? myShareName ?? t('Your screen') : screenLabel(name)}</span>
            {stage.kind === 'mine' ? <span className="block truncate text-xs leading-4 text-muted"><Watchers watchers={watchers} nameOf={nameOf} /></span>
              : shareAudio ? <span className="block text-xs leading-4 text-muted">{t('with sound')}</span>
              : sharing?.serverScreenSoundOff && <span role="status" className="block text-xs leading-4 text-muted">{t('sound turned off by a moderator')}</span>}
          </p>
        )}
        {side}
      </div>
    </div>
  )
  const right = sides && !full && (
    <div style={{ width: sides.w, height: sides.h }} className="flex shrink-0 items-center gap-5">
      {stage.kind === 'screen' && shareAudio && <SideVolume userId={stage.userId} name={name} />}
      <div className="flex shrink-0 flex-col gap-1">
        {canFull && stage.kind !== 'mine' && <SideButton at={fullButton} label={t('Full screen')} onClick={toggleFull}><FullscreenIcon /></SideButton>}
        {stage.kind === 'screen' && <SideButton label={t('Stop watching')} outlined onClick={stopWatching}><WatchOffIcon /></SideButton>}
        {stage.kind === 'mine' && <SoundFrom variant="side" />}
        {stage.kind === 'mine' && <SideButton label={t('Hide the preview')} outlined onClick={() => useVoiceSettings.getState().set({ showMyShare: false })}><WatchOffIcon /></SideButton>}
      </div>
    </div>
  )

  return (
    <>
      <div className={`flex max-w-full shrink-0 justify-center ${sides ? 'items-center gap-[15px]' : 'items-start gap-4'}`}>
        {left}
        {/* The picture's box, and the element that goes full screen. A new picture is a new box (the key), so full screen ends with the picture it was asked for:
            a share that stops, or the speaker taking its place. The speaker's tile is the same as everyone's, large, in a box that holds 16:9 whoever talks */}
        <div ref={box} key={onStage} data-picture={onStage} onPointerMove={full ? onMove : undefined}
          {...(full && { tabIndex: -1, role: 'group', 'aria-label': labelList([stage.kind === 'person' ? channel.name : screenLabel(name), t('full screen')]) })}
          style={full ? undefined : { width: lay.w, height: lay.h }}
          className={`relative shrink-0 outline-none ${stage.kind === 'person' && !full ? 'flex' : 'overflow-hidden rounded-2xl border border-edge bg-stage [&:fullscreen]:rounded-none [&:fullscreen]:border-0'} ${full && !awake ? 'cursor-none' : ''}`}>
          {stage.kind === 'person' && (
            <div role="list" aria-label={t('Speaking now')} style={full ? { top: picTop, height: pic.h } : undefined} className={full ? `absolute inset-x-0 ${slide}` : 'flex h-full w-full'}>
              {person && (full
                ? <FullSpeaker serverId={serverId} channelId={channel.id} p={person} box={pic} />
                : <PersonCard serverId={serverId} channelId={channel.id} p={person} you={person.userId === me} selected={selected === person.userId} onOpen={onOpen(person)} size="stage" />)}
            </div>
          )}
          {stage.kind === 'person' && !full && !sides && canFull && (
            // The speaker's way in: over the tile's top corner, in the name pill's colors, since a camera may lie under it
            <button ref={fullButton} onClick={toggleFull} aria-label={t('Full screen')} title={t('Full screen')}
              className={`absolute right-2.5 top-2.5 z-10 flex ${touch ? 'h-11 w-11' : 'h-9 w-9'} items-center justify-center rounded-10 border border-pill-line bg-pill/80 text-on-pill backdrop-blur-[6px] hover:bg-pill`}>
              <FullscreenIcon />
            </button>
          )}
          {stage.kind !== 'person' && (
            // The picture's own place: the whole box, and in full screen where the picture is, which moves up and gives up height while the people show
            <div style={full ? { top: picTop, height: pic.h } : undefined} className={`absolute inset-x-0 ${full ? slide : 'inset-y-0'}`}>
              {stage.kind === 'screen' && !tracks?.screen && (
                <div role="status" className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-on-pill/80">{t('Getting {{screen}}…', { screen: screenLabel(name) })}</div>
              )}
              {stage.kind === 'screen' && tracks?.screen && <VideoView track={tracks.screen} fit="contain" label={screenLabel(name)} onShape={onShape} />}
              {stage.kind === 'mine' && myScreen && <VideoView track={myScreen} fit="contain" label={myCapture ? t('Your share, as the others see it') : t('Your screen, as the others see it')} onShape={onShape} />}
            </div>
          )}
          {full && (
            // The people rise as a sheet does and go back the same way (lib/leave.ts plays it as the row is taken out). Their holder is what
            // goes with full screen itself, so leaving full screen plays nothing. They stay while the controls rest: they are content
            <div>
              {withPeople && (
                // No scrollbar of its own here (a wheel or a finger turns the row): where the row goes is counted to the pixel, and a bar would lie past the screen's foot or under the controls
                <div style={{ top: picFoot + 12 }} className="absolute inset-x-4 z-[5] animate-sheet [&_[role=list]::-webkit-scrollbar]:hidden [&_[role=list]]:[scrollbar-width:none]">
                  <StillTiles.Provider value={true}>
                    <Tiles serverId={serverId} channel={channel} people={others} me={me} selected={undefined} onOpen={onOpen} as="under" />
                  </StillTiles.Provider>
                </div>
              )}
            </div>
          )}
          {marks}
          {lights && (
            <FullLights serverId={serverId} channelId={channel.id} people={people} me={me} width={room.w} onWidth={setLightsW}
              mine={{ muted: myMuted, deafened: myDeaf, serverMuted: lock.mute, serverDeafened: lock.deafen }}
              top={marksTop + 14 - (lightsSize(room.w).avatar + 10) / 2} />
          )}
          {dock}
          {/* What the app must still tell you in full screen is drawn in here (lib/fullscreen): the browser draws nothing outside this box then.
              One column from the top, in the middle: what the call itself says, then the app's notices under it. Nothing of the call's
              is up there to be covered, and the column scrolls before it reaches the controls */}
          <div data-call-notices="" style={full ? { maxHeight: tellRoom } : undefined}
            className={full ? 'pointer-events-none fixed inset-x-0 top-4 z-[55] flex flex-col items-center overflow-y-auto pb-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden' : undefined} />
        </div>
        {sides ? right : side}
      </div>
      {bar && !full && !sides && (
        <div style={{ width: lay.bar }} className="relative flex h-11 max-w-full shrink-0 items-center gap-2 text-sm text-ink">{bar}</div>
      )}
    </>
  )
}

/**
 * What a share has to tell you, in words under the room and never over the
 * picture (0.9.13): the share you watch has the call in its sound, a
 * moderator turned off your share's sound, or Windows 10 left it out.
 */
function ShareNotices({ people, me, watching }: { people: VoiceParticipant[]; me: string | undefined; watching: string | undefined }) {
  const { t } = useTranslation()
  const sharing = useVoiceStore((s) => s.sharing)
  const shareSoundHeld = useVoiceStore((s) => s.shareSoundHeld)
  const heard = useVoiceStore((s) => !!watching && !!s.tracks[watching]?.screenAudio)
  const { shareSoundAnyway } = useVoiceStore.getState()
  const echo = heard && !!people.find((p) => p.userId === watching)?.screenEcho
  // A moderator turned off your share's sound (the picture carries on)
  const soundOff = sharing && !!people.find((p) => p.userId === me)?.serverScreenSoundOff
  const note = 'mx-4 mb-2.5 self-center rounded-xl border border-edge bg-surface px-3.5 py-2.5 text-[13px] leading-snug text-ink md:max-w-[560px]'
  return (
    <>
      {echo && <p role="note" className={note}>{t('This share’s sound has the call in it (Windows 10 can’t keep it out), so you may hear yourself. Turn the share down with its volume, by the picture.')}</p>}
      {soundOff && <p role="status" className={note}>{t('A moderator turned off your share’s sound. Your screen is still shared, and the sound comes back when a moderator allows it.')}</p>}
      {sharing && shareSoundHeld && !soundOff && (
        <div role="alert" className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${note}`}>
          <span className="min-w-[220px] flex-1">{t('Your share’s sound was left out. On Windows 10 the call can’t be kept out of it, so people watching would hear themselves.')}</span>
          <button onClick={() => void shareSoundAnyway()} className="font-semibold text-accent">{t('Share its sound anyway')}</button>
          {/* Or from an input (0.10.2): a virtual cable carrying one program has no call in it */}
          <SoundFrom variant="note" />
        </div>
      )}
    </>
  )
}

/**
 * A call in a DM or a group (0.9.18, part two, board 18.22) on the same page a server's call has: no Sounds (a
 * soundboard is a server's) and no Invite; Chat opens the conversation beside the call, and in a group Ring rings
 * someone who isn't in it, who is listed under the tiles. Its people come from the page (lib/callPlace's CallPeople).
 */
export interface DmCallOptions {
  channelId: string
  group: boolean
  chatOpen: boolean
  onChat: () => void
  // Ring (a group): the toolbar's Ring opens the people who could be rung again
  onRing?: (anchor: DOMRect) => void
  // Under the tiles: who isn't in the call (a group)
  notIn?: React.ReactNode
  // Just above the controls: what an encrypted call is (0.9.18)
  note?: React.ReactNode
  // After Leave: back to the conversation
  onLeft: () => void
}

export function Call({ serverId, serverName, channel, people, short, hint, dm, phoneHead }: {
  serverId: string; serverName: string; channel: Channel; people: VoiceParticipant[]
  // The short form (a window under 560 px high), and what the call says about your microphone (useCallHint), which the head shows in that form
  short: boolean; hint: string
  dm?: DmCallOptions
  // A phone's line over the room (0.9.18, part seven): how many talk and wait, and a moderator's chip for the line
  phoneHead?: { talk: string; chip: React.ReactNode }
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const connection = useVoiceStore((s) => s.connection)!
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  const deafened = useVoiceStore((s) => s.deafened)
  const audioBlocked = useVoiceStore((s) => s.audioBlocked)
  const layout = useVoiceStore((s) => s.layout)
  const speakingNow = useVoiceStore((s) => s.speaking)
  const mediaProblem = useVoiceStore((s) => s.mediaProblem)
  const members = useCallMembers(dm ? null : serverId, people.map((p) => p.userId).concat(me ? [me] : []), dm?.channelId)
  const [card, setCard] = useState<{ userId: string; rect: DOMRect } | null>(null)
  const [inviting, setInviting] = useState(false)
  // The soundboard (0.9.11): its button shows when the server has sounds, or you could add some. Not in a DM's call
  const hasSoundboard = useSoundboard(dm ? '' : serverId) && !dm
  const [soundboard, setSoundboard] = useState(false)
  const watching = useVoiceStore((s) => s.watching)
  const watchers = useVoiceStore((s) => s.watchers)
  const [lastSpeaker, setLastSpeaker] = useState<string | null>(null)
  // The tiles come in one after another on arriving at this page (lib/tileMotion); leaving it, that is forgotten
  useEffect(() => leftCallPage, [])
  // A moderator's mute or deafen on you (3.12): only a moderator undoes it.
  const locked = useSelfLock()
  const lockedMute = locked.mute
  const lockedDeafen = locked.deafen
  const moderatedBy = useVoiceStore((s) => s.moderatedBy)
  const video = useVideoControls()
  const shareRoute = useShareRoute()
  // People talking at once and the new-member wait (0.9.18, part seven): where you stand, and the wait's words
  const at = useStanding(dm ? undefined : channel.id)
  const waitWords = useWaitWords()
  const frontCamera = useVoiceSettings((s) => s.frontCamera)
  const { toggleMute, toggleDeafen, leave, startAudio, flipCamera, clearMediaProblem } = useVoiceStore.getState()
  // You show at once, before the server hears from LiveKit.
  const shown = me && !people.some((p) => p.userId === me)
    ? [...people, { userId: me, channelId: channel.id, joinedAt: new Date().toISOString(), muted, deafened, serverMuted: false, serverDeafened: false, camera: false, screen: false, screenName: '', screenEcho: false, serverVideoOff: false, serverScreenOff: false, serverScreenSoundOff: false }]
    : people
  const nameOf = (id: string) => members.get(id)?.name ?? t('Someone')
  // The name alone, for a sentence that says "Someone" whole when it isn't known
  const knownName = (id: string) => members.get(id)?.name

  // Speaker view follows whoever spoke last (not you).
  useEffect(() => {
    const other = Object.entries(speakingNow).find(([id, on]) => on && id !== me)?.[0]
    if (other) setLastSpeaker(other)
  }, [speakingNow, me])
  // Shares are watched by choice: each shows as a tile, and the one you chose takes the stage.
  const sharers = shown.filter((p) => p.userId !== me && p.screen)
  const watched = sharers.find((p) => p.userId === watching)
  const others = shown.filter((p) => p.userId !== me)
  // Your own share is on the stage as the others see it, unless you watch someone else's, hid the preview, or it's the Slandr window itself
  // (it would repeat itself): then the call stays as it is, and a line above the people says you're sharing
  const myScreen = useVoiceStore((s) => s.myScreen)
  const shareOwnWindow = useVoiceStore((s) => s.shareOwnWindow)
  const showMyShare = useVoiceSettings((s) => s.showMyShare)
  const preview = !watched && video.sharing && !!myScreen && showMyShare && !shareOwnWindow
  // Speaker view is a computer's: a phone has no switch for it, so a window made narrow goes back to the grid.
  // Not while the speaker is the picture in full screen: a phone turned upright there keeps its full screen, with the card made for an upright screen
  const desktop = useDesktop()
  const fullStage = useFullStage()
  const fullSpeaker = fullStage?.parentElement?.dataset.picture === 'person'
  const stage: Parameters<typeof Stage>[0]['stage'] | null = watched ? { kind: 'screen', userId: watched.userId }
    : preview ? { kind: 'mine' }
    : layout === 'speaker' && (desktop || fullSpeaker) && shown.length > 1 ? { kind: 'person', userId: others.find((p) => p.userId === lastSpeaker)?.userId ?? others[0].userId }
    : null
  // The shares on offer: everyone's but the one on the stage, and your own while it has no preview there
  const myCapture = useVoiceStore((s) => s.shareKind === 'capture')
  const mine = video.sharing && !preview ? { watchers, canShow: !watched && !!myScreen && !shareOwnWindow, ownWindow: shareOwnWindow,
    capture: myCapture ? shown.find((p) => p.userId === me)?.screenName ?? '' : null } : undefined
  const offered = sharers.filter((p) => p.userId !== watched?.userId)
  const offers = (offered.length > 0 || !!mine) && <ShareTiles sharers={offered} mine={mine} nameOf={nameOf} knownName={knownName} />
  const strip = stage?.kind === 'person' ? shown.filter((p) => p.userId !== stage.userId) : shown

  const openCard = (p: VoiceParticipant) => (rect: DOMRect) => setCard({ userId: p.userId, rect })
  // A card on someone who then leaves the call has nobody to act on: it closes, as the one opened from the channel list does
  const cardOn = card?.userId
  useEffect(() => { if (cardOn && !people.some((p) => p.userId === cardOn)) setCard(null) }, [cardOn, people])
  // In full screen the browser draws the stage and nothing else: what you must act on is drawn inside it, at the top, over the picture
  const inFull = (alerts: React.ReactNode) => (fullStage
    ? createPortal(<div className="pointer-events-none flex w-full shrink-0 flex-col items-center [&>*]:pointer-events-auto [&>*]:shadow-lift-1">{alerts}</div>, fullStage)
    : alerts)
  // Full screen that ends because its picture went (the share stopped, the last other person left) takes the focused control with it,
  // and the keyboard is left on nothing. It goes back to what had it before full screen if that is still on the page, else to the first
  // control of the toolbar. Only when the focus is on nothing: leaving by Esc or the button puts it on Full screen (the stage does), and
  // someone typing somewhere is left alone
  const toolbar = useRef<HTMLDivElement>(null)
  const hadFull = useRef(false)
  useEffect(() => {
    const was = hadFull.current
    hadFull.current = !!fullStage
    if (fullStage || !was) return
    const timer = setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return
      const before = focusBeforeFull instanceof HTMLElement && focusBeforeFull.isConnected && focusBeforeFull.getClientRects().length ? focusBeforeFull : null
      ;(before ?? toolbar.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [fullStage])
  // The room with a picture on stage, measured: where it is taller than wide (1080 x 1920, a phone) the others are a grid in what the picture leaves
  const [stageRoomRef, stageRoom] = useBoxSize<HTMLDivElement>()
  const [offersRef, offersSize] = useBoxSize<HTMLDivElement>()
  // A share's own shape, which only its video knows (16:9 until it says). The speaker's stage holds 16:9, so it doesn't change shape as speakers change
  const [shape, setShape] = useState(16 / 9)
  // A picture new to the stage starts at 16:9 again, not at the last one's shape
  const onStage = stage?.kind === 'screen' ? stage.userId : stage?.kind
  useEffect(() => setShape(16 / 9), [onStage])
  // The others sit beside the picture or under it, whichever leaves it bigger, unless Appearance pins them
  const place = useAppearance().callPeoplePlace
  // Between the rows: the same as the room's gap-2.5 md:gap-3
  const gap = desktop ? 12 : 10
  const lay = !stage || stageRoom.w <= 0 ? null
    // The short form: the picture takes the room's height and the others stand at its left, whatever Appearance pins. A share on offer is 6 px under it
    : short ? shortFit(stageRoom.w, stageRoom.h - (offers ? offersSize.h + 6 : 0), stage.kind === 'person' ? 16 / 9 : shape, { people: strip.length, head: stage.kind === 'person' ? 0 : 42 })
    : stageFit(stageRoom.w, stageRoom.h - (offers ? offersSize.h + gap : 0), stage.kind === 'person' ? 16 / 9 : shape, { place, bar: stage.kind === 'person' ? 0 : 44 + gap, gap })

  // Why a control can't be used (0.9.13): a line in bold, then what would change it
  const why = (title: string, more?: string) => <><span className="block font-semibold">{title}</span>{more && <span className="mt-0.5 block opacity-80">{more}</span>}</>
  // Who did it, or a moderator when the name isn't known (CallBanner's: a whole message each, "Muted by a moderator")
  const mutedBy = mutedByWords(moderatedBy)
  const deafenedBy = deafenedByWords(moderatedBy)
  // While the call is coming back the camera and the share wait for it, Stop sharing too: dashed, with the reason, as in the docked bar
  const waiting = connection.status === 'reconnecting' ? why(t('Reconnecting…')) : undefined
  // The new-member wait (0.9.18, part seven): why the microphone, the camera and the share wait, counting down
  const waitWhy = connection.wait && why(waitWords ?? t('You can talk soon'), connection.wait.held ? t('A moderator looks at your account first.') : connection.wait.email ? t('Confirm your email, and they’re yours.') : t('New members listen for a while first.'))
  const muteButton = lockedMute
    ? <ToolbarButton label={mutedBy} name={t('Unmute')} icon={<MicOffIcon />} reason={why(lockedDeafen ? deafenedBy : mutedBy, t('Only a moderator can undo it.'))} />
    : waitWhy
      ? <ToolbarButton label={t('Unmute')} name={t('Unmute')} icon={<MicOffIcon />} reason={waitWhy} />
      // In line to talk: the button says your place; the line above the toolbar has Leave the line
      : at?.place && muted && !at.keptForMe
        ? <ToolbarButton label={at.place === 1 ? t('In line to talk, first') : t('In line to talk, number {{place}}', { place: at.place })} name={t('In line · {{place}}', { place: at.place })} onClick={toggleMute} look="border-warn/40 bg-warn/10 text-warn" icon={<HandIcon />} />
        : !connection.hasMic && !connection.micOffered
          ? <ToolbarButton label={t('Unmute')} name={t('Unmute')} icon={<MicOffIcon />} reason={why(connection.canSpeak ? t('You’re listening without a microphone') : t('Your roles here don’t include Speak'))} />
          : <ToolbarButton label={muted ? t('Unmute') : t('Mute')} name={muted ? t('Unmute') : t('Mute')} pressed={muted} onClick={toggleMute}
              look={at?.keptForMe && muted ? 'border-accent bg-accent text-on-accent hover:bg-accent-dark' : pressed(muted)} icon={muted ? <MicOffIcon /> : <MicIcon />} />
  const deafenButton = lockedDeafen
    ? <ToolbarButton label={deafenedBy} name={t('Undeafen')} icon={<HeadphonesOffIcon />} reason={why(deafenedBy, t('Only a moderator can undo it.'))} />
    : <ToolbarButton label={deafened ? t('Undeafen') : t('Deafen')} name={deafened ? t('Undeafen') : t('Deafen')} pressed={deafened} onClick={toggleDeafen}
        look={pressed(deafened)} icon={deafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />} />
  // The instance's name ("this instance" in a sentence while it isn't known; a sentence that starts with it has its own message)
  const instanceKnown = useInstanceStore.getState().info?.name
  const instanceName = instanceKnown ?? t('this instance')
  const cap = video.capacity
  // The places that ran out: the server's, or the instance's across all its servers
  const cameras = video.cameraFullAt === 'instance' ? cap?.instance.cameras : cap?.cameras
  const cameraButton = waitWhy ? <ToolbarButton label={t('Camera')} name={t('Camera')} icon={<CameraOffIcon />} reason={waitWhy} /> : video.canVideo && (video.cameraLocked
    ? <ToolbarButton label={t('Camera off by a moderator')} name={t('Camera')} icon={<CameraOffIcon />} reason={why(t('Camera off by a moderator'), t('It stays off until a moderator allows it again.'))} />
    : <ToolbarButton label={video.camera ? t('Camera on') : video.cameraFull ? t('All cameras are in use') : t('Turn on camera')} name={t('Camera')} pressed={video.camera}
        onClick={video.toggleCamera} look={on(video.camera)} icon={video.camera ? <CameraIcon /> : <CameraOffIcon />}
        reason={(video.cameraFull && cameras && why(cameras.limit > 1 ? t('All {{count}} cameras are in use', { count: cameras.limit }) : t('All cameras are in use'),
          video.cameraFullAt === 'instance'
            ? instanceKnown ? t('{{instance}} allows {{count}} on at once across all its servers.', { instance: instanceKnown, count: cameras.limit }) : t('This instance allows {{count}} on at once across all its servers.', { count: cameras.limit })
            : t('{{server}} allows {{count}} on at once. You can turn yours on when someone turns theirs off.', { server: serverName || t('This server'), count: cameras.limit }))) || waiting} />)
  // Your own share can be stopped whenever the call is there; starting one can be held back
  const shareReason = video.sharing ? waiting
    : video.shareLocked ? why(t('Screen share stopped by a moderator'), t('You can’t share again until a moderator allows it.'))
    : video.shareFullAt === 'channel' ? why(t('Someone is already sharing'), t('{{channel}} allows {{count}} at a time. You can share when {{people}} stops.', {
      channel: channel.name, count: useInstanceStore.getState().info?.screenSharesPerChannel ?? 1, people: orList(video.sharers.map((p) => nameOf(p.userId))) }))
    : video.shareFull ? why(t('All screen shares are in use'), video.shareFullAt === 'instance'
      ? instanceKnown ? t('{{instance}} allows {{limit}} at once across all its servers ({{used}} of {{limit}} now).', { instance: instanceKnown, limit: cap?.instance.screens.limit, used: cap?.instance.screens.used })
        : t('This instance allows {{limit}} at once across all its servers ({{used}} of {{limit}} now).', { limit: cap?.instance.screens.limit, used: cap?.instance.screens.used })
      : t('{{server}} allows {{limit}} at once ({{used}} of {{limit}} now). You can share when someone stops.', { server: serverName || t('This server'), limit: cap?.screens.limit, used: cap?.screens.used }))
    : waiting
  // Not on a phone: a phone can't share its screen
  // A capture device (0.10.2): in the desktop app's own picker (its Devices row, offered from the click), or Share's small
  // menu where the picker isn't the app's (a browser, Wayland, an older app) while any camera is listed
  const shareMenu = shareRoute === 'menu' && !video.sharing ? (close: () => void) => <ShareMenuItems onDone={close} /> : undefined
  const shareButton = waitWhy ? <ToolbarButton only="md" label={t('Share screen')} name={t('Share')} icon={<ShareScreenIcon />} reason={waitWhy} /> : video.canVideo && (
    <ToolbarButton only="md" label={video.sharing ? t('Stop sharing') : video.shareLocked ? t('Screen share stopped by a moderator') : t('Share screen')} name={video.sharing ? t('Stop sharing') : t('Share')}
      pressed={video.sharing} onClick={shareRoute === 'picker-with-devices' ? shareWithDevices : video.toggleSharing} menu={shareMenu}
      look={on(video.sharing)} icon={video.sharing ? <StopShareIcon /> : <ShareScreenIcon />} reason={shareReason} />
  )

  return (
    <>
      {/* The app's notices on this page (an event starting, a report reviewed): here, under the header and in the middle, in the call's own
          flow, so they lie over none of its controls in any form of it. The room under them gives them their height, and more than
          38% of the window's height of them scrolls (lib/fullscreen, NoticeToasts) */}
      <div ref={setCallNotices} className="flex max-h-[38vh] shrink-0 flex-col items-center overflow-y-auto px-4 empty:hidden" />
      {/* The new-member wait ended (0.9.18, part seven): you can talk now */}
      {!dm && <WaitOverNotice serverId={serverId} />}
      {stage ? (
        <StageRoom roomRef={stageRoomRef} count={shown.length} fill={lay?.people === 'grid'} short={short} scroll={!!lay?.sides?.scroll}>
          <Stage serverId={serverId} channel={channel} stage={stage} people={shown} me={me} watchers={watchers} nameOf={nameOf}
            lay={lay} shape={shape} selected={card?.userId} onOpen={openCard} onShape={setShape}
            side={lay?.people === 'beside' ? (
              <Tiles serverId={serverId} channel={channel} people={strip} me={me} selected={card?.userId} onOpen={openCard} as="beside" column={{ ...lay.tile, height: lay.h }} />
            ) : lay?.sides && (
              <Faces serverId={serverId} channel={channel} people={strip} me={me} selected={card?.userId} onOpen={openCard} names={lay.sides.names} />
            )}
            controls={<>{muteButton}{deafenButton}{cameraButton}</>}
            leave={<ToolbarButton label={t('Leave')} name={t('Leave')} onClick={() => void Promise.resolve(leave()).then(dm ? dm.onLeft : backToJoin)} look={leaving} icon={<LeaveIcon />} />} />
          {offers && <div ref={offersRef} className="flex max-w-full shrink-0 justify-center">{offers}</div>}
          {lay && (lay.people === 'row' || lay.people === 'grid') && (
            <Tiles serverId={serverId} channel={channel} people={strip} me={me} selected={card?.userId} onOpen={openCard}
              as={lay.people === 'grid' ? 'grid' : 'under'} />
          )}
        </StageRoom>
      ) : (
        <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${short ? 'px-4 pb-1 pt-3' : 'px-4 pb-2 pt-1 md:px-10 md:pt-5'}`}>
          <div className="mx-1 mb-1 flex min-h-8 shrink-0 items-center gap-2 md:hidden">
            <p className="min-w-0 flex-1 truncate text-[13px] text-muted">{shown.length === 1 ? t('Only you here') : t('{{count}} people here', { count: shown.length, defaultValue_one: '{{count}} person here' })}{phoneHead?.talk ? ` · ${phoneHead.talk}` : ''}</p>
            {phoneHead?.chip}
          </div>
          <Tiles serverId={serverId} channel={channel} people={shown} me={me} selected={card?.userId} onOpen={openCard}
            lead={offers} small={short} />
        </div>
      )}
      <ShareNotices people={shown} me={me} watching={watched?.userId} />
      {/* A window under 768 px has no Share in its toolbar (a phone can't share), so a share started in a wider window is stopped here */}
      {video.sharing && !desktop && <button onClick={video.toggleSharing} className={`mb-2.5 self-center ${barButton}`}>{t('Stop sharing')}</button>}
      {inFull(<>
      {audioBlocked && (
        <div className="mx-auto mb-3 flex items-center gap-3 rounded-pill border border-line bg-surface px-4 py-2 text-sm">
          <span>{t('Your browser is holding back the sound.')}</span>
          <button onClick={() => void startAudio()} className="font-semibold text-accent">{t('Turn on sound')}</button>
        </div>
      )}
      <MicLostAlert className="mx-4 mb-2.5 self-center md:max-w-[560px]" />
      <MicQuietNote className="mx-4 mb-2.5 self-center md:max-w-[560px]" />
      {mediaProblem && (
        <div role="alert" className="mx-4 mb-2.5 flex items-start gap-2.5 self-center rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-sm text-danger-ink md:max-w-[560px]">
          <span className="mt-px flex"><WarningIcon /></span>
          <span className="flex-1">{mediaProblemText(mediaProblem, knownName)}</span>
          <button onClick={clearMediaProblem} aria-label={t('Dismiss')} className="-mr-1 flex h-6 w-6 items-center justify-center rounded-pill text-danger-ink hover:bg-danger-line/40">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      )}
      </>)}
      {/* The foot of the call. On a phone its hairline is above the hint and the count (board 15.16) */}
      <div className={`shrink-0 border-t border-line md:border-0 ${short ? '' : 'pt-2'}`}>
      {/* People talking at once (0.9.18, part seven): the held unmute, your place in the line, your turn; the email wait */}
      {!dm && <TalkNotices serverId={serverId} channel={channel} />}
      {/* In the short form the foot is the controls alone, 64 px: the hint is in the head's one line, and the capacity line waits for a taller window */}
      {hint && !short && <p className="mb-2 text-center text-[13px] text-muted" role="status">{hint}</p>}
      {/* A group's call: who isn't in it, with Ring beside each (0.9.18) */}
      {dm?.notIn && !short && dm.notIn}
      {/* A call in a DM or a group counts in the instance's call sizes, not a server's (0.9.18) */}
      {dm && !short && (
        <p className="mb-2 text-center text-[12px] text-muted">{dm.group
          ? t('{{count}} in this call · counted in {{instance}}’s call sizes', { count: shown.length, instance: instanceName })
          : t('A call in your DM · counted in {{instance}}’s call sizes', { instance: instanceName })}</p>
      )}
      {dm?.note && !short && dm.note}
      {cap && !short && !dm && (
        // Call capacity (0.9.0): what's left, before anyone hits a limit
        <p className="mb-2 text-center text-[12px] text-muted" aria-label={t('Call capacity')}>
          {t('{{used}} of {{limit}} in calls in {{server}}', { used: cap.people.used, limit: cap.people.limit, server: serverName || t('this server') })}
          {cap.instance.people.limit - cap.instance.people.used < cap.people.limit - cap.people.used && <> · {t('{{used}} of {{limit}} on {{instance}}', { used: cap.instance.people.used, limit: cap.instance.people.limit, instance: instanceName })}</>}
        </p>
      )}
      {/* Seven names in slots of one width (Mute, Deafen, Camera, Share, Sounds, Invite, Leave), so nothing moves when a
          word or a state changes. A phone with seven buttons (your camera on, and a soundboard) draws them a little smaller. */}
      {/* A DM's call: Mute, Deafen, Camera, Share, Chat, (a group's Ring,) Leave. With the conversation open beside it, round buttons with their words under them (board 18.22) */}
      <TightBar.Provider value={{ tight: (hasSoundboard || !!dm?.group) && video.camera, count: 4 + (video.canVideo ? 2 : 0) + (hasSoundboard ? 1 : 0) + (dm?.group ? 1 : 0),
        ...(short ? { form: 'icon' as const } : dm?.chatOpen ? { form: 'round' as const } : {}) }}>
      <div ref={toolbar} role="toolbar" aria-label={t('Voice controls')} className={`call-bar relative flex justify-center ${short ? 'items-center gap-3 px-4 py-2.5' : 'items-start px-1 pb-3.5 md:px-4 md:pb-5'}`}>
        {muteButton}
        {deafenButton}
        {cameraButton}
        {/* Phones switch between the front and back camera; computers pick one in Voice settings. */}
        {video.camera && <ToolbarButton only="phone" label={t('Switch camera')} name={frontCamera ? t('Front', { context: 'camera' }) : t('Back', { context: 'camera' })} onClick={() => void flipCamera()} icon={<FlipCameraIcon />} />}
        {shareButton}
        {hasSoundboard && <ToolbarButton label={t('Sounds')} name={t('Sounds')} expanded={soundboard} onClick={() => setSoundboard(!soundboard)} look={on(soundboard)} icon={<SoundboardIcon />} />}
        {!dm && <ToolbarButton label={t('Invite')} name={t('Invite')} onClick={() => setInviting(true)} icon={<InviteIcon />} />}
        {dm && <ToolbarButton label={dm.chatOpen ? t('Close the chat') : t('Chat')} name={t('Chat')} pressed={dm.chatOpen} onClick={dm.onChat} look={on(dm.chatOpen)} icon={<ChatIcon />} />}
        {dm?.group && dm.onRing && <ToolbarButton label={t('Ring someone')} name={t('Ring')} onClick={() => dm.onRing?.(toolbar.current?.getBoundingClientRect() ?? new DOMRect())} icon={<RingIcon />} />}
        <ToolbarButton label={t('Leave')} name={t('Leave')} onClick={() => void Promise.resolve(leave()).then(dm ? dm.onLeft : backToJoin)} look={leaving} icon={<LeaveIcon />} />
        {soundboard && <Soundboard serverId={serverId} serverName={serverName} channel={channel} onClose={() => setSoundboard(false)} />}
      </div>
      </TightBar.Provider>
      </div>
      {card && (
        <VoicePersonCard serverId={serverId} serverName={serverName} channel={channel} member={members.get(card.userId)}
          person={people.find((p) => p.userId === card.userId)} userId={card.userId} anchor={card.rect} onClose={() => setCard(null)} />
      )}
      {inviting && !dm && <VoiceInviteDialog serverId={serverId} channel={channel} onClose={() => setInviting(false)} />}
    </>
  )
}

/**
 * The room for a picture on stage (0.9.13): padded like the grid's, with a
 * phone's count line, and measured through `roomRef`. What is in it is one
 * group in the middle, or fills it when the others are a grid under the picture.
 * In the short form it is 12 px in (4 below), and where it is lower than the
 * picture's floor it scrolls, the picture first, with no bar of its own.
 */
function StageRoom({ roomRef, count, fill, short, scroll, children }: {
  roomRef: (el: HTMLDivElement | null) => void; count: number; fill: boolean; short: boolean; scroll: boolean; children: React.ReactNode
}) {
  const { t } = useTranslation()
  // Scrolled to its end
  const [end, setEnd] = useState(false)
  return (
    <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${short ? 'px-3 pb-1 pt-3' : 'px-4 pb-2 pt-1 md:px-10 md:pt-5'}`}>
      <p className="mx-1 mb-1 flex h-8 shrink-0 items-center text-[13px] text-muted md:hidden">{count === 1 ? t('Only you here') : t('{{count}} people here', { count, defaultValue_one: '{{count}} person here' })}</p>
      {/* Its size never depends on what is in it, so measuring it can't feed back: where it scrolls it shows no bar, which would take from its width,
          and its foot fades while there is more below, as the column of tiles beside a picture does */}
      <div ref={roomRef} onScroll={scroll ? (e) => { const el = e.currentTarget; setEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 2) } : undefined}
        className={`flex min-h-0 w-full flex-1 flex-col ${scroll ? `overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${end ? '' : '[mask-image:linear-gradient(black_86%,transparent)]'}` : ''}`}>
        <div className={`flex flex-col items-center ${short ? 'gap-1.5' : 'gap-2.5 md:gap-3'} ${fill ? 'min-h-0 flex-1' : 'my-auto'}`}>{children}</div>
      </div>
    </div>
  )
}

/** Grid or speaker (3.40, 3.41): how the call is laid out. A screen share you watch takes the stage. */
export function LayoutSwitch() {
  const { t } = useTranslation()
  const layout = useVoiceStore((s) => s.layout)
  const setLayout = useVoiceStore((s) => s.setLayout)
  return (
    <div role="radiogroup" onKeyDown={radioKeys} aria-label={t('Layout')} className="inline-flex shrink-0 rounded-12 bg-selected p-[3px]">
      {(['grid', 'speaker'] as const).map((l) => (
        <button key={l} role="radio" aria-checked={layout === l} onClick={() => setLayout(l)}
          className={`h-9 rounded-9 px-4 text-sm ${layout === l ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`}>
          {l === 'grid' ? t('Grid') : t('Speaker', { context: 'layout' })}
        </button>
      ))}
    </div>
  )
}

/**
 * One control of the call's toolbar (0.9.13). A slot of one width, so nothing
 * beside it moves when its word or its state changes: a pill with its word
 * where the bar has room for every pill, a round button with the same word
 * under it where it hasn't (a narrow or portrait window, a phone). A control
 * that can't be used is dashed and says why on hover, on focus or on a tap.
 */
// The bar a button is in: how many controls it holds, which decides how wide the bar must be for pills
// (see call-bar in the Tailwind config), and crowded on a phone (seven: drawn a little smaller).
// Outside a bar the count is 0, and a control is its icon alone, unless whatever holds it says which form
// it takes: over a picture in full screen the stage does, since the row there is as wide as what it holds.
const TightBar = createContext<{ tight: boolean; count: number; form?: 'pill' | 'round' | 'icon' }>({ tight: false, count: 0 })
const SLOT = ['', '', '', '', 'bar-wide-4:mx-1 bar-wide-4:w-[140px] bar-wide-4:flex-none', 'bar-wide-5:mx-1 bar-wide-5:w-[140px] bar-wide-5:flex-none',
  'bar-wide-6:mx-1 bar-wide-6:w-[140px] bar-wide-6:flex-none', 'bar-wide-7:mx-1 bar-wide-7:w-[140px] bar-wide-7:flex-none']
const PILL = ['', '', '', '', 'bar-wide-4:w-full', 'bar-wide-5:w-full', 'bar-wide-6:w-full', 'bar-wide-7:w-full']
const WORDS = ['', '', '', '', 'bar-wide-4:inline', 'bar-wide-5:inline', 'bar-wide-6:inline', 'bar-wide-7:inline']
const CAPTION = ['hidden', '', '', '', 'bar-wide-4:hidden', 'bar-wide-5:hidden', 'bar-wide-6:hidden', 'bar-wide-7:hidden']

function ToolbarButton({ label, name, icon, onClick, look = resting, pressed: isOn, expanded, reason, only, menu }: {
  // label: what a screen reader hears. name: the word shown, the same in both forms
  label: string; name: string; icon: React.ReactNode; onClick?: () => void; look?: string; pressed?: boolean
  // It opens a panel (the soundboard): said as expanded, not pressed
  expanded?: boolean
  // Why it can't be used now. With one, the control is dashed and a press only says this
  reason?: React.ReactNode
  // md: not on a phone (sharing a screen). phone: only there (switching cameras)
  only?: 'md' | 'phone'
  // It opens a small menu above it instead (Share's Screen or window / Capture device, 0.10.2): its items, given the
  // way to close it. Never while it's held back: then a press says why, as for any control. A menu button isn't also a
  // toggle (no aria-pressed): Share has its menu only while you aren't sharing, and its name says Stop sharing when you are
  menu?: (close: () => void) => React.ReactNode
}) {
  const { tight, count, form } = useContext(TightBar)
  const n = form ? 0 : Math.min(count, 7)
  const blocked = !!reason
  // The reason shows on hover and on focus by CSS, and a tap opens it too. However it is shown it is kept inside the toolbar (the window, on a phone)
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const kept = useKeptInside<HTMLSpanElement>(blocked, () => ref.current?.closest('[role="toolbar"]'))
  // A menu is one popup or the other with the reason: never both, since a held-back control opens no menu
  const asMenu = !!menu && !blocked
  const keptMenu = useKeptInside<HTMLDivElement>(asMenu && open)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  // The reason's popup or the menu, whichever was up, goes when the control changes from one to the other (or to neither)
  useEffect(() => { setOpen(false) }, [blocked, asMenu, setOpen])
  // An item chosen: the menu goes, and the keyboard is back on the button (where a dialog the item opens returns it)
  const close = () => { setOpen(false); button.current?.focus({ preventScroll: true }) }
  return (
    <span ref={ref} className={`group/slot relative min-w-0 justify-center ${form === 'pill' ? 'w-[140px] flex-none' : form === 'round' ? 'w-16 flex-none' : form === 'icon' ? 'w-11 flex-none' : n ? 'flex-[0_1_78px]' : 'flex-none'} ${only === 'md' ? 'hidden md:flex' : only === 'phone' ? 'flex md:hidden' : 'flex'} ${SLOT[n]}`}>
      <button ref={button} type="button" onClick={() => (blocked ? setOpen(true) : asMenu ? setOpen(!open) : onClick?.())} aria-label={label} aria-pressed={asMenu ? undefined : isOn} aria-disabled={blocked || undefined}
        aria-describedby={blocked ? id : undefined} title={n || (form && form !== 'icon') || blocked || (asMenu && open) ? undefined : label}
        {...(expanded !== undefined && { 'aria-expanded': expanded, 'aria-haspopup': 'dialog' as const, 'data-soundboard-button': '' })}
        {...(asMenu && { 'aria-expanded': open, 'aria-haspopup': 'menu' as const })}
        className={`group/control flex w-full flex-col items-center gap-1.5 focus-visible:outline-none ${blocked ? 'cursor-not-allowed text-muted' : ''}`}>
        <span className={`flex ${form === 'icon' ? 'h-11 w-11' : form === 'pill' ? 'h-[52px] w-full' : 'h-[52px] w-[52px]'} shrink-0 items-center justify-center gap-2 rounded-pill border group-focus-visible/control:outline group-focus-visible/control:outline-2 group-focus-visible/control:outline-offset-2 group-focus-visible/control:outline-accent ${
          tight ? 'max-md:h-12 max-md:w-12' : ''} ${PILL[n]} ${blocked ? `border-dashed border-edge text-muted ${n ? 'bg-transparent' : 'bg-surface'}` : look}`}>
          {icon}
          <span className={`${form === 'pill' ? '' : 'hidden'} whitespace-nowrap text-[15px] font-semibold ${WORDS[n]}`}>{name}</span>
        </span>
        <span className={`whitespace-nowrap text-xs font-semibold ${tight ? 'max-md:text-[11px]' : ''} ${form === 'round' ? '' : CAPTION[n]}`}>{name}</span>
      </button>
      {blocked && <Reason id={id} open={open} kept={kept}>{reason}</Reason>}
      {asMenu && open && (
        // Above the control, centered on it, and kept inside the window in every form of the toolbar. The keyboard goes in
        // as it opens, from the keyboard as from a press (takeMenu)
        <span ref={firstItem} className="absolute bottom-full left-1/2 z-40 flex w-0 justify-center pb-2 animate-from-bottom">
          <div ref={keptMenu} role="menu" aria-label={label} className="w-max min-w-[220px] shrink-0 rounded-2xl border border-edge bg-surface p-2 text-left shadow-lift-1">
            {menu(close)}
          </div>
        </span>
      )}
    </span>
  )
}

function Notice({ tone = 'plain', title, children, actions, icon }: { tone?: 'plain' | 'alert'; title: string; children: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div role={tone === 'alert' ? 'alert' : 'status'}
      className={`w-full max-w-[460px] rounded-2xl border px-5 py-4 ${tone === 'alert' ? 'border-danger-line bg-danger-soft' : 'border-line bg-surface'}`}>
      <div className={`flex items-center gap-2 text-[15px] font-semibold ${tone === 'alert' ? 'text-danger-ink' : ''}`}>
        {tone === 'alert' && <WarningIcon />}{icon && <span className="flex shrink-0 text-ink-soft">{icon}</span>}{title}
      </div>
      <div className={`mt-1 text-sm leading-relaxed ${tone === 'alert' ? 'text-danger-muted' : 'text-muted'}`}>{children}</div>
      {actions && <div className="mt-3.5 flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}
/** After leaving from the keyboard the keyboard goes to Join voice, where the call's page starts again (K05) */
const actionPrimary = 'h-11 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent disabled:opacity-60 md:h-10'
const actionSecondary = 'h-11 rounded-pill border border-edge bg-surface px-4 text-sm font-semibold text-ink hover:bg-hover md:h-10'

function JoinPanel({ serverId, channel, people, voiceOn }: { serverId: string; channel: Channel; people: VoiceParticipant[]; voiceOn: boolean }) {
  const { t } = useTranslation()
  const members = useMembers(serverId, people.map((p) => p.userId))
  const connection = useVoiceStore((s) => s.connection)
  const problem = useVoiceStore((s) => (s.problem?.channelId === channel.id ? s.problem.problem : null))
  const ended = useVoiceStore((s) => (s.ended?.channelId === channel.id ? s.ended : null))
  // The call you're in somewhere else: its channel's name, or null for a DM's or a group's ("your call": a sentence of its own)
  const elsewhereName = useServerStore((s) => (connection && connection.channelId !== channel.id
    ? connection.serverId ? s.channels[connection.serverId]?.find((c) => c.id === connection.channelId)?.name : null : undefined))
  const elsewhere = elsewhereName === null ? t("You'll leave your call first.") : elsewhereName ? t("You'll leave {{call}} first.", { call: elsewhereName }) : null
  const canJoin = useCan(serverId, Permissions.CONNECT_VOICE)
  const canSpeak = useCan(serverId, Permissions.SPEAK)
  const canMove = useCan(serverId, Permissions.MOVE_MEMBERS)
  const accessKnown = useServerStore((s) => !!s.access[serverId])
  const { join, leave } = useVoiceStore.getState()
  const joining = connection?.channelId === channel.id ? connection.status : null

  const names = people.map((p) => members.get(p.userId)?.name)
  const atLimit = !!channel.memberLimit && people.length >= channel.memberLimit
  const full = atLimit && !canMove && !channel.moderator
  // People in one call (0.9.18, slice 7b): the instance's number for any one call, which nobody passes (moderators
  // included: it's the machine's); live, so it opens again by itself when someone leaves
  const ceiling = useServerStore((s) => (channel.type === 'voice' ? s.access[serverId]?.channelPeopleCeiling : undefined))
  const atCeiling = !!ceiling && people.length >= ceiling
  // Call capacity (0.9.0): the server's calls, or the instance's, are full
  // (live, so this opens again by itself when someone leaves)
  const capacity = useVoiceStore((s) => s.capacity[serverId])
  // The instance's name ("this instance" in a sentence while it isn't known; a sentence that starts with it has its own message)
  const instanceKnown = useInstanceStore((s) => s.info?.name)
  const instanceName = instanceKnown ?? t('this instance')
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  const serverFull = !!capacity && capacity.people.used >= capacity.people.limit
  const instanceFull = !!capacity && !serverFull && capacity.instance.people.used >= capacity.instance.people.limit
  const go = (options?: { muted?: boolean; listenOnly?: boolean }) => void join(serverId, channel.id, options)
  // The new-member wait reaches voice (0.9.18, part seven): said before you join, counting down
  const standing = useSafetyStore((s) => s.standing[serverId])
  useEffect(() => { if (!standing && accessKnown) void useSafetyStore.getState().loadStanding(serverId) }, [standing, accessKnown, serverId])
  const waitUntil = standing?.newMemberUntil ?? null
  const now = useNowTick(15_000, !!waitUntil)
  const waitLeft = waitUntil ? Math.ceil((new Date(waitUntil).getTime() - now) / 60_000) : 0
  const emailWait = !!standing?.newMemberEmail
  // A moderator looks at the account first (0.9.18, part four): listening only, with no time to say
  const heldWait = !!standing?.heldForModerators

  let body: React.ReactNode
  if (!voiceOn) {
    body = <Notice title={t("Voice isn't set up here")}>{t("Whoever runs this Slandr hasn't turned voice on yet. Text chat works as usual.")}</Notice>
  } else if (joining === 'asking') {
    body = (
      <Notice title={t('Allow your microphone')} actions={<>
        <button disabled className={actionPrimary}>{t('Waiting for your browser…')}</button>
        <button onClick={() => go({ listenOnly: true })} className={actionSecondary}>{t('Listen without a microphone')}</button>
      </>}>{t("Your browser is asking whether Slandr can use your microphone. Choose Allow to talk. You'll hear everyone either way.")}</Notice>
    )
  } else if (joining) {
    body = <button disabled className="flex h-[52px] items-center gap-2 rounded-pill bg-accent px-[26px] text-[15px] font-semibold text-on-accent opacity-70"><SpeakerIcon size={18} />{t('Joining…')}</button>
  } else if (problem?.kind === 'blocked') {
    body = (
      <Notice tone="alert" title={t('Your microphone is blocked')} actions={<>
        <button onClick={() => go()} className={actionPrimary}>{t('Try again')}</button>
        <button onClick={() => go({ listenOnly: true })} className={actionSecondary}>{t('Join to listen')}</button>
      </>}>{blockedHelp('microphone') ?? t("This browser isn't letting Slandr use your microphone. Click the icon to the left of the address, allow the microphone, then try again.")}</Notice>
    )
  } else if (problem?.kind === 'outdated') {
    body = (
      <Notice tone="alert" title={t('Reload Slandr to join')} actions={<button onClick={() => window.location.reload()} className={actionPrimary}>{t('Reload')}</button>}>
        {t('Voice on {{host}} has moved since this page was opened. Reload, then join again.', { host: window.location.hostname })}
      </Notice>
    )
  } else if (problem?.kind === 'failed') {
    body = (
      <Notice tone="alert" title={t("Couldn't connect to voice")} actions={<button onClick={() => go()} className={actionPrimary}>{t('Try again')}</button>}>
        {relayOnly()
          ? <Trans t={t}>This tab has <code className="rounded bg-hover px-1 py-px font-mono text-[13px]">slandr.relayOnly</code> on, a test setting that sends calls through TURN only, and no call got through that way. Closing the tab turns it off.</Trans>
          : t('Something between you and {{host}} is blocking voice. This happens on some work and school networks. Text chat still works.', { host: window.location.hostname })}
      </Notice>
    )
  } else if (full || (atLimit && problem?.kind === 'refused' && problem.reason === 'full')) {
    // Opens again by itself when someone leaves (the count is live).
    body = (
      <Notice title={t('{{channel}} is full', { channel: channel.name })} actions={<button disabled className={actionPrimary}>{t('Join voice')}</button>}>
        {t('It takes {{count}} people at a time. Try again when someone leaves.', { count: channel.memberLimit ?? 0, defaultValue_one: 'It takes {{count}} person at a time. Try again when someone leaves.' })}
      </Notice>
    )
  } else if (atCeiling || (problem?.kind === 'refused' && problem.reason === 'call-full')) {
    body = (
      <Notice title={t('{{channel}} is full', { channel: channel.name })} actions={<button disabled className={actionPrimary}>{t('Join voice')}</button>}>
        {atCeiling
          ? t('One call on {{instance}} takes {{count}} people at most, so every call on it stays clear. Try again when someone leaves.', { instance: instanceName, count: ceiling })
          : problem?.kind === 'refused' ? problem.message : ''}
      </Notice>
    )
  } else if (serverFull || (problem?.kind === 'refused' && problem.reason === 'server-full')) {
    body = (
      <Notice title={t("{{server}}'s calls are full right now", { server: serverName || t('This server') })} actions={<button disabled className={actionPrimary}>{t('Join voice')}</button>}>
        {capacity ? t('Its voice channels take {{count}} people at once, all together.', { count: capacity.people.limit }) : t('Its voice channels take only so many people at once, all together.')} {t('Try again when someone leaves.')}
      </Notice>
    )
  } else if (instanceFull || (problem?.kind === 'refused' && problem.reason === 'instance-full')) {
    body = (
      <Notice title={instanceKnown ? t("{{instance}}'s calls are full right now", { instance: instanceKnown }) : t("This instance's calls are full right now")} actions={<button disabled className={actionPrimary}>{t('Join voice')}</button>}>
        {capacity ? t("All its servers' calls together take {{count}} people at once.", { count: capacity.instance.people.limit }) : t("All its servers' calls together take only so many people at once.")} {t('Try again when someone leaves.')}
      </Notice>
    )
  } else if ((accessKnown && !canJoin) || (problem?.kind === 'refused' && problem.reason === 'no-permission')) {
    body = <Notice title={t("You can't join this one")}>{t("Your roles here don't include Join voice. Someone who manages roles can change that.")}</Notice>
  } else if (problem?.kind === 'refused' && problem.reason === 'timed-out') {
    body = <Notice title={t('You’re timed out here')}>{problem.message}</Notice>
  } else if (problem?.kind === 'refused' && problem.reason === 'locked') {
    // A lockdown after a burst of joins, and you joined during it (0.9.18, part seven)
    body = <Notice icon={<LockIcon size={16} />} title={t('You can’t join voice in {{server}} right now', { server: serverName || t('this server') })}>{problem.message}</Notice>
  } else if (problem?.kind === 'refused') {
    body = <Notice tone="alert" title={t("Couldn't join")} actions={<button onClick={() => go()} className={actionPrimary}>{t('Try again')}</button>}>{problem.message}</Notice>
  } else if (canSpeak && (waitLeft > 0 || emailWait || heldWait)) {
    body = (
      <Notice icon={<ClockIcon size={16} />} title={t('You can listen for now')} actions={<button onClick={() => go({ listenOnly: true })} className={`${actionPrimary} ml-auto`}>{t('Join to listen')}</button>}>
        {heldWait
          ? t('A moderator of {{server}} looks at your account before you talk. Until they let you in, you join with no microphone, camera or screen.', { server: serverName || t('this server') })
          : waitLeft > 0
          ? t('New members of {{server}} listen for a while before they talk. You can talk in {{length}}; until then you join with no microphone, camera or screen.', { server: serverName || t('this server'), length: unitWords(waitLeft, 'minute') })
          : t('{{server}} asks new members to confirm their email before they talk. Until then you join with no microphone, camera or screen.', { server: serverName || t('This server') })}
      </Notice>
    )
  } else if (accessKnown && !canSpeak) {
    body = (
      <Notice title={t('You can listen here')} actions={<button onClick={() => go({ listenOnly: true })} className={actionPrimary}>{t('Join to listen')}</button>}>
        {t("Your roles here don't include Speak, so you'll join muted. Someone who manages roles can change that.")}
      </Notice>
    )
  } else {
    body = (
      <div className="flex flex-col items-center gap-3">
        {/* Side by side at one height (board 15.12): the way in, and the way in with your microphone off */}
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button data-join onClick={() => go()} className="flex h-[52px] items-center gap-2 rounded-pill bg-accent px-[26px] text-[15px] font-semibold text-on-accent hover:bg-accent-dark">
            <SpeakerIcon size={18} />{t('Join voice')}
          </button>
          <button onClick={() => go({ muted: true })} className="flex h-[52px] items-center gap-2 rounded-pill border border-edge px-[22px] text-[15px] font-semibold text-ink hover:bg-hover">
            <MicOffIcon />{t('Join muted')}
          </button>
        </div>
        {elsewhere && <p className="text-[13px] text-muted">{elsewhere}</p>}
        <p className="mt-2 text-center text-[13px] text-muted"><Trans t={t}>Microphone and speaker are in <Link to="/settings/voice" className="font-semibold text-accent">Voice settings</Link>.</Trans></p>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-16 pt-8 md:px-12">
      {ended && (
        <div role="status" className="mb-6 max-w-[460px] rounded-2xl border border-line bg-surface px-5 py-4">
          {ended.reason === 'disconnected' && <div className="text-[15px] font-semibold">{t('You left {{channel}}', { channel: channel.name })}</div>}
          <div className={`text-sm ${ended.reason === 'disconnected' ? 'mt-1 text-muted' : 'text-muted'}`}>{endedText(ended.reason, ended.by)}</div>
          {/* For five minutes after (0.9.16): the call can be reported from here */}
          <ReportAfterCall channelId={channel.id} className="mt-1.5" />
        </div>
      )}
      <div aria-hidden="true" className="mb-[18px] flex pl-3.5">
        {people.slice(0, 5).map((p) => {
          const m = members.get(p.userId)
          return <span key={p.userId} className="-ml-3.5 rounded-avatar border-[3px] border-paper"><Avatar id={p.userId} name={m?.name ?? t('Someone')} image={m?.image} size={58} /></span>
        })}
        {people.length > 5 && <span className="-ml-3.5 flex h-16 w-16 items-center justify-center rounded-avatar border-[3px] border-paper bg-selected text-lg font-semibold text-ink-soft">+{people.length - 5}</span>}
      </div>
      <h2 className="text-center font-display text-[26px] font-semibold tracking-tight">{whoIsHere(names)}</h2>
      <p className="mb-7 mt-1 text-center text-sm text-muted">
        {full || atCeiling ? t('Nobody can join until someone leaves.') : people.length ? t('Join to hear them.') : t('Join, and others can find you here.')}
      </p>
      {body}
      {joining && <button onClick={() => void leave()} className={`${secondaryButton} mt-3`}>{t('Cancel')}</button>}
      {/* A call here that you left a moment ago, with no notice about it: reported from the page, for five minutes */}
      {!ended && !joining && <ReportAfterCall channelId={channel.id} className="mt-6 text-center" />}
    </div>
  )
}

