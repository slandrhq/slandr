import { tk } from '@slandr/shared'
import i18n from 'i18next'
import { create } from 'zustand'
import type { Track } from 'livekit-client'
import { SocketEvents, type StageState, type StageUpdated, type VoiceCameraRefused, type HomeVoiceServer, type VoiceCapacity, type VoiceFull, type VoiceHeld, type VoiceInviteToast, type VoiceJoinRefusal, type VoiceModerated, type VoiceVideoLimit, type VoiceParticipant, type VoiceScreenRefused, type VoiceTalkState, type VoiceTokenResponse, type VoiceWait, type VoiceWaitOver, type VoiceWatchers } from '@slandr/shared'
import { api, ApiError } from '../lib/api'
import { getSocket } from '../lib/socket'
import { useVoiceSettings } from '../lib/voiceSettings'
import { desktop } from '../lib/desktop'
import { listenForAppSound } from '../lib/shareSound'
import { voiceSounds } from '../lib/voiceSounds'
import { useServerStore } from './serverStore'
import { gate } from '../lib/e2ee/sendGate'
import { useE2eeStore } from './e2eeStore'
import { Permissions } from '@slandr/shared'
import { useAuthStore } from './authStore'
import { captureConstraints, captureName, isCallMic, pairSound } from '../lib/capture'

/**
 * Voice (0.2.0): who is in which voice channel (from the server, live), and
 * your own call. The call itself (LiveKit) is in lib/voiceRoom.ts, loaded
 * when you first join; it lives outside any page, so the call carries on
 * while you read text channels (3.9).
 */

// Why you're not in the channel you tried (3.10), shown on its page
export type JoinProblem =
  | { kind: 'refused'; reason: VoiceJoinRefusal; message: string }
  // The browser won't give Slandr the microphone
  | { kind: 'blocked' }
  // LiveKit couldn't be reached (blocked networks: "Couldn't connect")
  | { kind: 'failed' }
  // This page is older than where voice runs now: reloading fixes it (0.9.4)
  | { kind: 'outdated' }

// Why a call ended without you leaving it: joined elsewhere, a moderator
// disconnected you, you lost access, the channel went, the network did; 'video-limit' (0.10.0, K7): the server took
// down video past the call's limits a second time (or sound sent as a camera or a screen), which took you out;
// 'sent-limit' (0.10.0, K11): the same, the second time a microphone or a share's sound; 'sent-hour' (K11-D4): the third
// time within the hour, which keeps you out of that call for the rest of the hour
export type EndedReason = 'elsewhere' | 'disconnected' | 'removed' | 'deleted' | 'lost' | 'video-limit' | 'sent-limit' | 'sent-hour'

// Shown for a moment: something a moderator did to you (3.12), or that
// what you did worked ("Muted Jonas for everyone", 3.11)
/** `refused` (0.10.0 react-toast): a 'done' toast that says something didn't go (a refused reaction): drawn without the tick */
export interface VoiceNotice { id: number; kind: 'you' | 'done'; title: string; body: string; by: { id: string; name: string } | null; refused?: boolean }

export type MicLost = false | 'closed' | 'silent'

// What the call says of a microphone that hears nothing at all (micQuiet), in the bar, on a phone's banner, the call's page and aloud
// (marked for the catalog: translated where they're drawn and said, t(MIC_QUIET_WORDS))
export const MIC_QUIET_WORDS = tk('Your microphone isn’t picking anything up. It may be muted on your headset or in your system’s sound settings.')
export const MIC_QUIET_SHORT = tk('No sound from your microphone')

export interface VoiceConnection {
  // null: a call in a DM or a group (0.9.18), whose channelId is the conversation's
  serverId: string | null
  channelId: string
  status: 'asking' | 'connecting' | 'connected' | 'reconnecting'
  // LiveKit's view of your connection: weak means voice may cut out
  weak: boolean
  // Nobody hears you: your microphone closed and wouldn't open again ('closed'), or the browser says it gives no sound ('silent': muted on the headset or in the system)
  micLost: MicLost
  // Your microphone is open and live but has picked up nothing at all for about twenty seconds (0.9.15): said quietly, once
  micQuiet: boolean
  // …and you dismissed that, so it isn't said again in this call
  quietDismissed: boolean
  // Speak: without it you're listening only
  canSpeak: boolean
  // You have a microphone in this call (not when listening only)
  hasMic: boolean
  // Video (0.5.0): you may turn on a camera and share your screen
  canVideo: boolean
  // The new-member wait (0.9.18, part seven): you listen until it ends (when, or the email it waits for)
  wait: VoiceWait | null
  // Your wait ended in this call: a microphone is yours to open, though you joined without one
  micOffered: boolean
}

/**
 * Where you stand in a voice channel's places to talk (0.9.18, part seven), from its VoiceTalkState: never held
 * (a moderator), holding a place, the place kept for you, in line (your place in it), and whether every place is taken.
 */
export function standingIn(talk: VoiceTalkState | undefined, me: string | undefined) {
  if (!talk || !me) return null
  const kept = talk.kept && new Date(talk.kept.until).getTime() > Date.now() ? talk.kept : null
  const at = talk.line.findIndex((l) => l.userId === me)
  return {
    free: talk.free.includes(me), talking: talk.talking.includes(me), keptForMe: kept?.userId === me, kept,
    place: at >= 0 ? at + 1 : 0, full: talk.talking.length + (kept ? 1 : 0) >= talk.limit,
  }
}

// Why your camera or screen share didn't start (shown in the call)
// Someone's video in your call: their camera, their screen (and whether it has sound)
export interface VideoTracks { camera?: Track; screen?: Track; screenAudio?: boolean }

export type MediaProblem = { kind: 'camera-blocked' } | { kind: 'camera-failed' } | { kind: 'camera-refused'; message: string } | { kind: 'share-taken'; sharing: string[] } | { kind: 'share-refused'; message: string } | { kind: 'share-failed' }
  // Your camera or the screen you picked can't send video as small as the call's step (0.10.0, K7): `step` its label
  | { kind: 'camera-too-big'; step: string } | { kind: 'share-too-big'; step: string }
  // A capture device (0.10.2) couldn't be shared (`busy`: another app has it), or can't be sent as small as the step
  | { kind: 'capture-failed'; device: string; busy?: boolean } | { kind: 'capture-too-big'; device: string; step: string }
  // The desktop app's Windows 10 helper (0.10.2): it couldn't give a share its sound, or that sound stopped mid-share
  | { kind: 'share-no-sound' } | { kind: 'share-sound-stopped' }

/**
 * A capture device to share (0.10.2): the dialog's own tracks, which go live as they are (the device opened once;
 * `soundChoice`, what's remembered for next time: '' paired, 'none', or a deviceId), or a device to open here at the
 * call's screen step (`soundId`: undefined its paired sound, null none). `label`: its name for the others (the
 * picture's own label without one).
 */
export type CaptureAsk =
  | { video: MediaStreamTrack; sound: MediaStreamTrack | null; label?: string; soundChoice?: string }
  | { deviceId: string; soundId?: string | null; label?: string }
// 'blocked': the browser won't give Slandr the device; 'busy': another app has it; 'taken': no share place (said)
export type CaptureResult = 'ok' | 'taken' | 'failed' | 'too-big' | 'blocked' | 'busy'

interface VoiceState {
  participants: Record<string, VoiceParticipant[]>
  // Servers whose voice state has been fetched (refetched on reconnect)
  loaded: Record<string, true>
  // Call capacity (0.9.0), per server: what its calls use of its limits and
  // the instance of its own (voice:capacity keeps it current)
  capacity: Record<string, VoiceCapacity>
  connection: VoiceConnection | null
  // Stages that are live (0.9.11), by channel: the topic, who's on stage, whose hands are up
  stages: Record<string, StageState>
  // People talking at once (0.9.18, part seven), by voice channel: its places and line (voice:talk keeps it current)
  talk: Record<string, VoiceTalkState>
  // Who in each call is in the new-member wait, and until when (null: their email); told to moderators alone
  waiting: Record<string, Record<string, string | null>>
  // You unmuted in a channel at its number and stayed muted: the line's offer shows, until you join it or a place frees
  heldOffer: boolean
  // You asked for a place after being held out (an unmute, push to talk's key) and LiveKit hasn't let your microphone
  // out yet: "Opening your microphone…" (0.9.18, slice 7b), until it's out, you let go or you're held
  micOpening: boolean
  // Your new-member wait ended in this call: "You can talk now", until you unmute or put it away
  waitOver: boolean
  // Who last gave up a place in each call ("Priya stopped", when the place is kept for you)
  lastFreed: Record<string, string>
  // You're on the stage of the call you're in: a microphone is yours as soon as LiveKit allows it
  onStage: boolean
  muted: boolean
  deafened: boolean
  // Push to talk: the key is held
  talking: boolean
  // Who is talking now in your call (user ids)
  speaking: Record<string, boolean>
  // The soundboard sound playing in your call now (0.9.11): whose, which, and when it ends
  sound: { userId: string; id: string; name: string; until: number } | null
  problem: { channelId: string; problem: JoinProblem } | null
  ended: { channelId: string; reason: EndedReason; by?: string } | null
  notices: VoiceNotice[]
  // Invitations to others' calls (3.14), until joined or dismissed
  invites: VoiceInviteToast[]
  // Who last muted or deafened you for everyone (your locked buttons say so)
  moderatedBy: string | null
  // The browser didn't let audio play yet: "Turn on sound" does
  audioBlocked: boolean
  // Video (0.5.0): your camera and screen share are on, what went wrong with
  // them, and the video to show per person (LiveKit's tracks: the screens
  // attach them, so LiveKit sends each only at the size it's shown)
  camera: boolean
  sharing: boolean
  // Your own share's picture, for the stage to show you (0.9.7), and whether it's the app's own window (then it isn't shown: it would repeat itself)
  myScreen: Track | null
  shareOwnWindow: boolean
  // What the desktop app's share dialog settled: what others are told the share is, and whether its sound carries the call (Windows 10)
  sharePicked: { name: string; echo: boolean; sound?: 'app' | 'none'; soundId?: number } | null
  // Your share's sound was captured and held back (Windows 10, in a browser): "Share its sound anyway" sends it
  shareSoundHeld: boolean
  // What your share is (0.10.2): a screen or window, or a capture device; null while you're not sharing
  shareKind: 'screen' | 'capture' | null
  // The capture dialog is up (0.10.2), for this call, on this device if one was chosen in the desktop app's picker
  captureAsk: { channelId: string; deviceId: string | null } | null
  // Where your share's sound comes from (0.10.2, "Sound from"): '' the shared screen's own sound, 'none', or an input's
  // deviceId (and its label), and whether the screen's own sound is there to go back to; null while you're not sharing
  shareSound: { from: string; label: string; screen: boolean } | null
  // Whose share you chose to watch (nobody's picture or sound arrives until you do), and who is watching yours
  watching: string | null
  watchers: string[]
  mediaProblem: MediaProblem | null
  tracks: Record<string, VideoTracks>
  // How the call is laid out (3.40, 3.41); a screen share always takes the stage
  layout: 'grid' | 'speaker'
  setLayout: (layout: 'grid' | 'speaker') => void

  loadServer: (serverId: string) => Promise<void>
  // Home (0.9.14): every server's calls at once (GET /api/users/me/voice); `known`: the channels the last answer named
  seed: (servers: HomeVoiceServer[], known: string[]) => void
  stageChanged: (e: StageUpdated) => void
  setCapacity: (capacity: VoiceCapacity) => void
  // People talking at once (0.9.18, part seven)
  setTalk: (talk: VoiceTalkState) => void
  setWaiting: (e: { channelId: string; waiting: Record<string, string | null> }) => void
  held: (e: VoiceHeld) => void
  // People in one call (0.9.18, slice 7b): you reached a call already at its number and were taken out of it
  callFull: (e: VoiceFull) => void
  waitEnded: (e: VoiceWaitOver) => void
  dismissWaitOver: () => void
  // Push to talk's key goes down (0.9.18, part seven): false in a full channel with no place (the line is offered, as
  // for an unmute); otherwise true, and a place is asked for at once
  pressToTalk: () => boolean
  // Let me talk next, or leave the line; pass on a place kept for you; a moderator takes someone out
  setInLine: (inLine: boolean) => Promise<void>
  passTurn: () => Promise<void>
  takeOutOfLine: (userId: string) => Promise<void>
  joined: (p: VoiceParticipant) => void
  left: (p: VoiceParticipant) => void
  stateChanged: (p: VoiceParticipant) => void
  // watch: whose share to start watching as soon as you're in (LIVE beside their name). serverId null: a call in a DM or
  // a group (0.9.18), where `start` starts one if none runs (it rings) and `video` turns your camera on once you're in
  join: (serverId: string | null, channelId: string, options?: { muted?: boolean; listenOnly?: boolean; watch?: string; start?: boolean; video?: boolean; answerToken?: string }) => Promise<void>
  leave: () => Promise<void>
  // The call dropped and LiveKit couldn't bring it back (0.9.16): join again with a fresh token while you haven't left
  rejoin: (was: { camera: boolean; sharing: boolean; capture?: boolean; onlyIfMine?: boolean }) => Promise<void>
  // Another tab or device of yours asked to join a call (voice:tab, 0.9.16): this one lets its call go
  tabJoined: (tab: string) => void
  // After reconnecting: whether a call here is still this tab's to have
  checkTab: () => Promise<void>
  toggleMute: () => void
  toggleDeafen: () => void
  toggleCamera: () => Promise<void>
  // Phones: the front or back camera
  flipCamera: () => Promise<void>
  toggleSharing: () => Promise<void>
  // A capture device shared as a screen share (0.10.2): the same places, step and watching as a screen
  shareCapture: (ask: CaptureAsk) => Promise<CaptureResult>
  // Opens the capture dialog (Share's Capture device; a device chosen in the desktop app's picker), and closes it
  askCapture: (on?: { deviceId?: string }) => void
  closeCapture: () => void
  stopSharing: () => Promise<void>
  shareSoundAnyway: () => Promise<void>
  // Your share's sound from the screen, an input, or none (0.10.2): 'refused' for the call's own microphone
  setShareSound: (source: 'screen' | 'none' | { deviceId: string }) => Promise<'ok' | 'failed' | 'refused'>
  watch: (userId: string) => void
  stopWatching: () => void
  // The share you were watching ended
  watchEnded: () => void
  watchersChanged: (e: VoiceWatchers) => void
  clearMediaProblem: () => void
  clearProblem: () => void
  startAudio: () => Promise<void>
  // Voice settings changed (devices, sound options): apply them to the call
  applySettings: () => Promise<void>
  // The quiet microphone's note, put away for the rest of the call
  dismissQuietMic: () => void
  moderated: (e: VoiceModerated) => void
  // The server took down your camera or screen share past the call's limits, or took you out for it (0.10.0, K7)
  videoLimit: (e: VoiceVideoLimit) => void
  dismissNotice: (id: number) => void
  /** A short toast for 4 s (VoiceNotices). `refused`: it says something didn't go; the same words already up are replaced, not stacked */
  say: (title: string, opts?: { refused?: boolean }) => void
  invited: (invite: VoiceInviteToast) => void
  // Open invitations, fetched on (re)connecting; dismissed ones stay gone
  loadInvites: () => Promise<void>
  dismissInvite: (messageId: string) => void
  invitesEnded: (channelId: string) => void
}

let noticeId = 0
// The call the server last said it was taking you out of for video past its limits, and when: LiveKit's removal that
// follows (or came first) reads as that, not as lost access
let videoOut: { channelId: string; at: number; reason: EndedReason } | null = null
/** Why the server took you out of this call for what you sent past its limits (told in the last 15 seconds), or null. */
export const removedForVideo = (channelId: string): EndedReason | null =>
  videoOut && videoOut.channelId === channelId && Date.now() - videoOut.at < 15_000 ? videoOut.reason : null
// This page, as the server knows it when it asks to join a call (0.9.16): a dropped call gets back by itself only in the
// tab or device of yours that asked last (GET /api/voice/me), so a phone coming back online can't take the call back
// from the computer it was joined from meanwhile.
export const TAB = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
const whoseCall = () => api.get<{ tab: string | null; channelId: string | null }>('/api/voice/me')
// An encrypted call, and this device can't make its key: not in the conversation's group yet
/** (0.10.0 E3-4 fix round 5) The send gate said encrypted, and the instance's grant was for a call that isn't */
const PLAIN_OFFERED = tk('This conversation is encrypted, and the instance offered a call that isn’t. Nothing was sent.')
// Joining again after a dropped call (rejoin): how long to wait before each try, about two minutes in all
const REJOIN_AFTER = [500, 1500, 3000, 5000, 10000, 15000, 30000, 30000]
// Invitations you dismissed or joined, so a refetch doesn't bring them back
const doneInvites = new Set<string>()
function noticeFor(e: VoiceModerated, serverName: string): Pick<VoiceNotice, 'title' | 'body'> | null {
  // Who did it, or "A moderator" in its place: the same value in the sentence ("{{who}} muted you for everyone")
  const t = i18n.t.bind(i18n)
  const who = e.by?.name ?? t('A moderator')
  const channel = e.channelName
  switch (e.action) {
    case 'mute': return { title: t('{{who}} muted you for everyone', { who }), body: t('In {{channel}}. You can still hear everyone.', { channel }) }
    case 'unmute': return { title: t('{{who}} unmuted you', { who }), body: t('You can talk in {{channel}} again.', { channel }) }
    case 'deafen': return { title: t('{{who}} deafened you for everyone', { who }), body: t("In {{channel}}. You can't hear or be heard until a moderator undoes it.", { channel }) }
    case 'undeafen': return { title: t('{{who}} undeafened you', { who }), body: t('You can hear and talk in {{channel}} again.', { channel }) }
    case 'stop-video': return { title: t('{{who}} turned off your camera', { who }), body: t('In {{channel}}. You can still talk and listen. Your camera stays off until a moderator allows it again.', { channel }) }
    case 'allow-video': return { title: t('{{who}} allowed your camera again', { who }), body: t('You can turn it on in {{channel}}.', { channel }) }
    case 'stop-screen': return { title: t('{{who}} stopped your screen share', { who }), body: t("In {{channel}}. You can't share again until a moderator allows it.", { channel }) }
    case 'allow-screen': return { title: t('{{who}} allowed screen sharing again', { who }), body: t('You can share your screen in {{channel}}.', { channel }) }
    case 'stop-screen-sound': return { title: t('{{who}} turned off your share’s sound', { who }), body: t('In {{channel}}. Your screen is still shared. The sound stays off until a moderator allows it again.', { channel }) }
    case 'allow-screen-sound': return { title: t('{{who}} allowed your share’s sound again', { who }), body: t('In {{channel}}. A share you start now can carry its sound.', { channel }) }
    case 'move': return { title: t('{{who}} moved you to {{to}}', { who, to: e.toChannelName }), body: t('You were in {{channel}}. Your microphone stays as it was.', { channel }) }
    case 'disconnect': return { title: t('{{who}} disconnected you from {{channel}}', { who, channel }), body: serverName ? t("You're still in {{server}}, and can join again.", { server: serverName }) : t("You're still in the server, and can join again.") }
    case 'removed': return { title: t('You left {{channel}}', { channel }), body: t("You can't be in {{channel}} any more.", { channel }) }
  }
}

// The LiveKit side, once loaded
let room: typeof import('../lib/voiceRoom') | null = null
// A screen share asked for and not yet answered (the picker is up).
let shareAsked = false
// What the channel was told your share is called, and whether its sound has the call in it (Windows 10)
let shareSaid = ''
let echoSaid = false

/**
 * One of the channel's share places for a screen or a capture device (0.5.0; one helper for both, 0.10.2): told what
 * it is, or the reason it isn't yours (someone else has the place, or you may not share), said in the call.
 */
const askSharePlace = (c: VoiceConnection, set: (s: Partial<VoiceState>) => void) => async (share: { name: string; echo: boolean }) => {
  shareSaid = share.name
  echoSaid = share.echo
  try {
    await api.post(`${callBase(c)}/screen`, share)
    return true
  } catch (err) {
    const body = err instanceof ApiError ? (err.body as Partial<VoiceScreenRefused>) : {}
    set({ mediaProblem: body.reason === 'taken' ? { kind: 'share-taken', sharing: body.sharing ?? [] } : { kind: 'share-refused', message: body.message ?? (err as Error).message } })
    return false
  }
}

// What a capture device's getUserMedia refusal means
const captureRefusal = (err: unknown): 'blocked' | 'busy' | 'failed' => {
  const name = (err as Error | null)?.name
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : name === 'NotReadableError' || name === 'AbortError' ? 'busy' : 'failed'
}
const loadRoom = async () => (room ??= await import('../lib/voiceRoom'))
/** Fetch the LiveKit side ahead of joining (0.9.13): a voice channel's page asks as it opens, so that Join doesn't wait for half a megabyte. */
export const warmRoom = () => { void loadRoom().catch(() => {}) }

const without = (list: VoiceParticipant[] | undefined, userId: string) => (list ?? []).filter((p) => p.userId !== userId)

// What was last heard of each person in each call, and when (null: they left). A load's answer can arrive after
// something newer was heard (asked as the server restarted, someone's mute said again a moment later): what was heard
// since the load was asked for wins over it. "When" is a count, not the clock (0.9.18, 5d): a load asked for and a
// join heard in the same millisecond were in no order.
let tick = 0
/** A load of who is in calls is asked for now: what to give newerThan when it's answered. */
export const voiceAsked = () => ++tick
const heard = new Map<string, { at: number; p: VoiceParticipant | null }>()
const hear = (channelId: string, userId: string, p: VoiceParticipant | null) => {
  heard.set(`${channelId}:${userId}`, { at: ++tick, p })
  if (heard.size > 2000) heard.delete(heard.keys().next().value!)
}
// Each server's loads, numbered: an answer older than one drawn is dropped (0.9.18, 5d)
const serverLoads = new Map<string, { asked: number; shown: number }>()
// When each stage was last heard of: a load asked for before keeps it as heard
const stageHeard = new Map<string, number>()
// …and each call's places to talk (0.9.18, part seven)
const talkHeard = new Map<string, number>()
/** A call's people as a load answered, with anything heard of them since it was asked for (at `asked`) on top. */
export function newerThan(asked: number, channelId: string, loaded: VoiceParticipant[] | undefined) {
  let list = loaded ?? []
  for (const [key, h] of heard) {
    if (h.at <= asked || !key.startsWith(`${channelId}:`)) continue
    const userId = key.slice(channelId.length + 1)
    const was = list.find((x) => x.userId === userId)
    list = without(list, userId)
    if (h.p) list = [...list, { ...h.p, joinedAt: was?.joinedAt ?? h.p.joinedAt }]
  }
  return list.sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
}

/** Where a call's token and places are asked for: a voice channel's, or a conversation's (0.9.18, part two). */
export const callBase = (c: { serverId: string | null; channelId: string }) =>
  c.serverId ? `/api/servers/${c.serverId}/channels/${c.channelId}/voice` : `/api/dms/${c.channelId}/call`
// What this device is, for the note where a call was ringing ("Answered on your phone")
const deviceKind = () => (/Android|iPhone|iPad|iPod/.test(navigator.userAgent) ? 'phone' : 'computer')

/** Your mute and deafen, to the server (on changes, and after reconnecting). */
export function tellServer() {
  const { muted, deafened, connection } = useVoiceStore.getState()
  if (connection?.status !== 'connected') return
  const s = getSocket()
  if (s.connected) s.emit(SocketEvents.VOICE_STATE, { muted: muted || deafened || !connection.hasMic, deafened })
}

// "Opening your microphone…" for as long as LiveKit takes, and never stuck if it doesn't (a place refused quietly)
let openingTimer: ReturnType<typeof setTimeout> | undefined
function opening(set: (s: { micOpening: boolean }) => void) {
  set({ micOpening: true })
  clearTimeout(openingTimer)
  openingTimer = setTimeout(() => set({ micOpening: false }), 8000)
}

function afterToggle() {
  const { muted, deafened } = useVoiceStore.getState()
  if (muted || deafened) voiceSounds.mute()
  else voiceSounds.unmute()
  if (room) {
    void room.syncMic()
    room.applyVolumes()
  }
  tellServer()
}

/**
 * Tells the server whose share you're watching, so the person sharing sees it.
 * Straight after joining, the server may not have heard from LiveKit that
 * you're in the call yet: asked again a few times while you're still watching.
 */
function tellWatching(userId: string, tries = 5) {
  const s = getSocket()
  if (!s.connected) return
  s.emit(SocketEvents.VOICE_WATCH, { userId }, (r?: { success?: boolean; error?: string; code?: string }) => {
    // (by its code: the words are in the app's language since 0.9.20; an older server's by its English)
    if (r?.success || tries <= 1 || !(r?.code === 'NOT_IN_CALL' || /not in a call/i.test(r?.error ?? ''))) return
    setTimeout(() => { if (useVoiceStore.getState().watching === userId) tellWatching(userId, tries - 1) }, 800)
  })
}

export const useVoiceStore = create<VoiceState>((set, get) => ({
  participants: {},
  stages: {},
  talk: {},
  waiting: {},
  heldOffer: false,
  micOpening: false,
  waitOver: false,
  lastFreed: {},
  onStage: false,
  loaded: {},
  connection: null,
  capacity: {},
  muted: false,
  deafened: false,
  talking: false,
  speaking: {},
  sound: null,
  problem: null,
  ended: null,
  notices: [],
  invites: [],
  moderatedBy: null,
  audioBlocked: false,
  camera: false,
  sharing: false,
  myScreen: null,
  shareOwnWindow: false,
  sharePicked: null,
  shareSoundHeld: false,
  shareKind: null,
  captureAsk: null,
  shareSound: null,
  watching: null,
  watchers: [],
  mediaProblem: null,
  tracks: {},
  layout: 'grid',
  setLayout: (layout) => set({ layout }),

  loadServer: async (serverId) => {
    const asked = voiceAsked()
    const loads = serverLoads.get(serverId) ?? { asked: 0, shown: 0 }
    serverLoads.set(serverId, { ...loads, asked })
    const state = await api.get<{ enabled: boolean; channels: Record<string, VoiceParticipant[]>; capacity?: VoiceCapacity; stages?: Record<string, StageState>; talk?: Record<string, VoiceTalkState>; waiting?: Record<string, Record<string, string | null>> }>(`/api/servers/${serverId}/voice`)
    const now = serverLoads.get(serverId)
    if (!now || asked < now.shown) return
    serverLoads.set(serverId, { ...now, shown: asked })
    const voiceIds = (useServerStore.getState().channels[serverId] ?? []).filter((c) => c.type === 'voice' || c.type === 'stage').map((c) => c.id)
    set((s) => {
      const participants = { ...s.participants }, stages = { ...s.stages }
      // A stage heard of since this was asked for stays as heard
      const stageSince = (id: string) => (stageHeard.get(id) ?? 0) > asked
      for (const id of voiceIds) { delete participants[id]; if (!stageSince(id)) delete stages[id] }
      const answered = Object.fromEntries(Object.entries(state.stages ?? {}).filter(([id]) => !stageSince(id)))
      const channels = Object.fromEntries([...new Set([...voiceIds, ...Object.keys(state.channels)])].map((id) => [id, newerThan(asked, id, state.channels[id])]).filter(([, list]) => list.length))
      // Each call's places to talk, and (for a moderator) who in it waits (0.9.18, part seven)
      // A call's places heard of since this was asked for stay as heard
      const talkSince = (id: string) => (talkHeard.get(id) ?? 0) > asked
      const talk = { ...s.talk }, waiting = { ...s.waiting }
      for (const id of voiceIds) { if (!talkSince(id)) delete talk[id]; delete waiting[id] }
      const talkAnswered = Object.fromEntries(Object.entries(state.talk ?? {}).filter(([id]) => !talkSince(id)))
      return {
        stages: { ...stages, ...answered },
        participants: { ...participants, ...channels }, loaded: { ...s.loaded, [serverId]: true },
        capacity: state.capacity ? { ...s.capacity, [serverId]: state.capacity } : s.capacity,
        talk: { ...talk, ...talkAnswered }, waiting: { ...waiting, ...(state.waiting ?? {}) },
      }
    })
  },

  // What the answer names is as it says; a channel the last one named and this one doesn't has nobody in it now.
  seed: (servers, known) => set((s) => {
    const participants = { ...s.participants }, stages = { ...s.stages }
    for (const id of known) { delete participants[id]; delete stages[id] }
    for (const server of servers) {
      for (const id of Object.keys(server.names)) {
        if (server.channels[id]) participants[id] = server.channels[id]
        else delete participants[id]
        if (server.stages[id]) stages[id] = server.stages[id]
        else delete stages[id]
      }
    }
    return { participants, stages }
  }),

  setCapacity: (capacity) => set((s) => ({ capacity: { ...s.capacity, [capacity.serverId]: capacity } })),

  setTalk: (talk) => {
    const me = useAuthStore.getState().user?.id
    talkHeard.set(talk.channelId, ++tick)
    const prev = get().talk[talk.channelId]
    const before = standingIn(prev, me)
    const freed = prev?.talking.find((id) => !talk.talking.includes(id))
    set((s) => ({ talk: { ...s.talk, [talk.channelId]: talk }, ...(freed && { lastFreed: { ...s.lastFreed, [talk.channelId]: freed } }) }))
    if (get().connection?.channelId !== talk.channelId) return
    const now = standingIn(talk, me)
    // A place is yours, or a free one is there again: the line's offer goes. A place kept for you comes with a sound
    if (now && (now.talking || now.free || !now.full || now.place)) set({ heldOffer: false })
    if (now?.keptForMe && !before?.keptForMe) voiceSounds.turn()
  },

  setWaiting: ({ channelId, waiting }) => set((s) => ({ waiting: { ...s.waiting, [channelId]: waiting } })),

  // Unmuting found every place taken: you stay muted, and the line is offered
  held: (e) => {
    if (get().connection?.channelId !== e.channelId) return
    set({ muted: true, heldOffer: true, micOpening: false })
    afterToggle()
  },

  // The call was full when you reached it (a token from before, or its number lowered meanwhile): out of it, and the
  // way in says why, as a refusal at the token would. Not "you can't be in this channel any more"
  callFull: (e) => {
    const name = useServerStore.getState().channels[get().connection?.serverId ?? '']?.find((x) => x.id === e.channelId)?.name ?? i18n.t('This call')
    const refused = { channelId: e.channelId, problem: { kind: 'refused' as const, reason: 'call-full' as const, message: i18n.t('{{channel}} is full: one call here takes {{count}} people at most. Try again when someone leaves.', { channel: name, count: e.limit }) } }
    const done = () => set((s) => ({ problem: refused, ended: s.ended?.channelId === e.channelId ? null : s.ended }))
    if (get().connection?.channelId === e.channelId) void get().leave().then(done)
    else done()
  },

  // The new-member wait ended in your call: the server allowed your microphone; you open it yourself
  waitEnded: (e) => {
    const c = get().connection
    if (c?.channelId !== e.channelId) return
    const access = useServerStore.getState().access[e.serverId]
    const perms = useServerStore.getState().channels[e.serverId]?.find((x) => x.id === e.channelId)?.permissions
    const canVideo = perms !== undefined ? (BigInt(perms) & Permissions.VIDEO) !== 0n : !!access && (access.isOwner || (BigInt(access.permissions) & Permissions.VIDEO) !== 0n)
    set({ connection: { ...c, wait: null, canSpeak: true, canVideo, micOffered: !c.hasMic }, waitOver: true, muted: true })
    voiceSounds.turn()
  },

  dismissWaitOver: () => set({ waitOver: false }),

  pressToTalk: () => {
    const c = get().connection
    if (!c?.serverId) return true
    const at = standingIn(get().talk[c.channelId], useAuthStore.getState().user?.id)
    if (at && at.full && !at.free && !at.talking && !at.keptForMe) {
      set({ heldOffer: !at.place })
      return false
    }
    if (at && !at.free && !at.talking) {
      // Held out before: LiveKit lets the microphone out a moment after the place is given (slice 7b)
      if (room && !room.micAllowed()) opening(set)
      void api.post(`${callBase(c)}/talk`).catch((err) => {
        // Taken at the same moment by someone else: the key opens nothing, and the line is offered
        if (err instanceof ApiError && err.body.reason === 'held') {
          set({ talking: false, heldOffer: true, micOpening: false })
          void room?.syncMic()
        }
      })
    }
    return true
  },

  setInLine: async (inLine) => {
    const c = get().connection
    if (!c?.serverId) return
    try {
      const { talk } = await api.put<{ talk: VoiceTalkState }>(`${callBase(c)}/line`, { in: inLine })
      if (talk) get().setTalk(talk)
      set({ heldOffer: false })
    } catch (err) {
      // A place is free after all: just unmute
      if (err instanceof ApiError && err.body.reason === 'open') { set({ heldOffer: false }); get().toggleMute() }
      else get().say(err instanceof Error ? err.message : i18n.t('That didn’t work.'))
    }
  },

  passTurn: async () => {
    const c = get().connection
    if (!c?.serverId) return
    const { talk } = await api.post<{ talk: VoiceTalkState }>(`${callBase(c)}/line/pass`).catch(() => ({ talk: null }))
    if (talk) get().setTalk(talk)
  },

  takeOutOfLine: async (userId) => {
    const c = get().connection
    if (!c?.serverId) return
    const { talk } = await api.delete<{ talk: VoiceTalkState }>(`${callBase(c)}/line/${userId}`).catch(() => ({ talk: null }))
    if (talk) get().setTalk(talk)
  },

  joined: (p) => set((s) => {
    hear(p.channelId, p.userId, p)
    const participants: Record<string, VoiceParticipant[]> = {}
    // One call at a time: they're nowhere else now.
    for (const [id, list] of Object.entries(s.participants)) participants[id] = without(list, p.userId)
    participants[p.channelId] = [...(participants[p.channelId] ?? []), p].sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
    return { participants }
  }),

  left: (p) => {
    hear(p.channelId, p.userId, null)
    set((s) => ({ participants: { ...s.participants, [p.channelId]: without(s.participants[p.channelId], p.userId) } }))
    if (p.userId === get().watching) get().watchEnded()
  },

  stateChanged: (p) => {
    set((s) => {
      const list = s.participants[p.channelId]
      const was = list?.find((x) => x.userId === p.userId)
      if (!was) return {}
      hear(p.channelId, p.userId, { ...was, ...p, joinedAt: was.joinedAt })
      return { participants: { ...s.participants, [p.channelId]: list!.map((x) => (x.userId === p.userId ? { ...x, ...p, joinedAt: x.joinedAt } : x)) } }
    })
    // They stopped sharing (or a moderator stopped it): you're watching nobody's.
    if (p.userId === get().watching && !p.screen) get().watchEnded()
  },

  // A stage went live or ended, or its topic, speakers or hands changed (0.9.11). In its call: on stage, a
  // microphone is yours (LiveKit's permission may arrive a moment after this); back in the audience, it's gone.
  stageChanged: ({ channelId, stage }) => {
    stageHeard.set(channelId, ++tick)
    const me = useAuthStore.getState().user?.id
    const mine = get().connection?.channelId === channelId
    const on = mine && stage.live && !!me && stage.speakers.includes(me)
    set((s) => {
      const stages = { ...s.stages }
      if (stage.live) stages[channelId] = stage
      else delete stages[channelId]
      return {
        stages,
        ...(mine && { onStage: on, connection: s.connection && { ...s.connection, canSpeak: on, ...(!on && { hasMic: false }) } }),
      }
    })
    if (on) void room?.takeMic()
  },

  join: async (serverId, channelId, options = {}) => {
    if (get().connection) await get().leave()
    const self = useAuthStore.getState().user?.id
    set({
      onStage: !!self && !!get().stages[channelId]?.speakers.includes(self),
      problem: null, ended: null, talking: false, speaking: {},
      muted: !!options.muted || get().muted,
      connection: { serverId, channelId, status: 'connecting', weak: false, micLost: false, micQuiet: false, quietDismissed: false, canSpeak: true, hasMic: false, canVideo: false, wait: null, micOffered: false },
      mediaProblem: null, heldOffer: false, waitOver: false,
    })
    const stillWanted = () => get().connection?.channelId === channelId

    // (0.10.0 E3-4 fix round 5: a direct conversation's call through the send gate, lib/e2ee/sendGate.ts, before a grant is
    // asked for: held until this tab has checked the conversation, or while this device can't send there; encrypted, the
    // grant must be too)
    const gated = serverId ? null : await gate(channelId, 'call')
    if (gated?.go === 'hold') {
      if (stillWanted()) set({ connection: null, problem: { channelId, problem: { kind: 'refused', reason: 'encrypted', message: gated.words } } })
      return
    }
    if (!stillWanted()) return
    const mustSeal = gated?.go === 'sealed'
    let grant: VoiceTokenResponse
    // A call in a DM or a group joins the one running there, or starts one (which rings) only when asked to
    const body = serverId ? { tab: TAB } : { tab: TAB, video: !!options.video, join: !options.start, device: deviceKind(), ...(options.answerToken && { answerToken: options.answerToken }) }
    try {
      ;[grant] = await Promise.all([api.post<VoiceTokenResponse>(callBase({ serverId, channelId }), body), loadRoom()])
    } catch (err) {
      if (!stillWanted()) return
      const reason = err instanceof ApiError && typeof err.body.reason === 'string' ? (err.body.reason as VoiceJoinRefusal) : null
      set({ connection: null, problem: { channelId, problem: reason ? { kind: 'refused', reason, message: (err as Error).message } : { kind: 'failed' } } })
      return
    }
    if (!stillWanted()) return
    // In the new-member wait (0.9.18, part seven) you join to listen, and stay muted when it ends
    set((s) => ({ connection: s.connection && { ...s.connection, canSpeak: grant.canSpeak, canVideo: grant.canVideo, wait: grant.wait ?? null }, ...(grant.wait && { muted: true }) }))

    // (fix round 8, R9-S2: and while the lock holds the conversation, only an encrypted grant, should it come to hold it
    // between the gate and the grant)
    const result = await room!.connect(channelId, grant, { ...options, mustSeal: mustSeal || (!serverId && useE2eeStore.getState().lockHeld(channelId)) })
    if (result === 'cancelled') return
    if (result !== 'connected') {
      await room!.disconnect()
      const problem: JoinProblem = result === 'plain-offered' ? { kind: 'refused', reason: 'encrypted', message: i18n.t(PLAIN_OFFERED) } : { kind: result }
      set({ connection: null, problem: { channelId, problem } })
      return
    }
    tellServer()
    voiceSounds.join()
    if (options.watch && stillWanted()) get().watch(options.watch)
    // Answered or started with the camera on
    if (options.video && stillWanted()) void get().toggleCamera()
  },

  rejoin: async ({ camera, sharing, capture = false, onlyIfMine = false }) => {
    const was = get().connection
    if (!was || !room) return
    set({ connection: { ...was, status: 'reconnecting', weak: false }, speaking: {}, talking: false, mediaProblem: null, watching: null, watchers: [] })
    const still = () => get().connection?.channelId === was.channelId && get().connection?.status === 'reconnecting'
    for (const wait of REJOIN_AFTER) {
      await new Promise((r) => setTimeout(r, wait))
      if (!still()) return
      // Another tab or device of yours asked to join since: the call is there now, and this one ends quietly. Not knowing
      // (no answer) after "joined somewhere else" ends it too, as it always did; after a drop, it tries again.
      const holder = await whoseCall().catch(() => null)
      if (!still()) return
      if ((holder?.tab && holder.tab !== TAB) || (!holder && onlyIfMine)) {
        set({ connection: null, speaking: {}, ended: { channelId: was.channelId, reason: 'elsewhere' } })
        return
      }
      if (!holder) continue
      // (fix round 5: back into a direct conversation's call through the send gate too)
      const gated = was.serverId ? null : await gate(was.channelId, 'call')
      if (gated?.go === 'hold') {
        if (still()) set({ connection: null, problem: { channelId: was.channelId, problem: { kind: 'refused', reason: 'encrypted', message: gated.words } } })
        return
      }
      if (!still()) return
      let grant: VoiceTokenResponse
      try {
        // Back into a conversation's call only while it runs: never a new one, which would ring
        grant = await api.post<VoiceTokenResponse>(callBase(was), was.serverId ? { tab: TAB } : { tab: TAB, join: true, device: deviceKind() })
      } catch (err) {
        // Refused (no longer allowed in, or it's full): that's the answer, said on the channel's page as a join's would be.
        // Anything else (the API restarting, no network yet): try again.
        if (err instanceof ApiError && typeof err.body.reason === 'string') {
          if (still()) set({ connection: null, problem: { channelId: was.channelId, problem: { kind: 'refused', reason: err.body.reason as VoiceJoinRefusal, message: err.message } } })
          return
        }
        continue
      }
      if (!still()) return
      const result = await room.connect(was.channelId, grant, { listenOnly: !was.hasMic, again: true, mustSeal: gated?.go === 'sealed' || (!was.serverId && useE2eeStore.getState().lockHeld(was.channelId)) }).catch(() => 'failed' as const)
      if (result === 'cancelled') return
      if (result === 'connected') {
        tellServer()
        // A camera that was on comes back on; a screen share can't by itself (the browser asks which screen again)
        if (camera) void get().toggleCamera()
        // (a capture device isn't shared again by itself either: the person may have moved on, and it goes live only when they say)
        if (capture) get().say(i18n.t('Sharing your capture device stopped when the call reconnected. Share it again from the call.'))
        else if (sharing) get().say(i18n.t('Your screen share stopped when the call reconnected. Share it again from the call.'))
        return
      }
      await room.disconnect()
      if (result === 'blocked') {
        if (still()) set({ connection: null, problem: { channelId: was.channelId, problem: { kind: 'blocked' } } })
        return
      }
      if (result === 'plain-offered') {
        if (still()) set({ connection: null, problem: { channelId: was.channelId, problem: { kind: 'refused', reason: 'encrypted', message: i18n.t(PLAIN_OFFERED) } } })
        return
      }
    }
    if (still()) set({ connection: null, speaking: {}, ended: { channelId: was.channelId, reason: 'lost' } })
  },

  tabJoined: (tab) => {
    const was = get().connection
    if (tab === TAB || !was) return
    set({ connection: null, speaking: {}, talking: false, mediaProblem: null, watching: null, watchers: [], ended: { channelId: was.channelId, reason: 'elsewhere' } })
    void room?.disconnect()
  },

  checkTab: async () => {
    if (!get().connection) return
    const holder = await whoseCall().catch(() => null)
    if (holder?.tab) get().tabJoined(holder.tab)
  },

  leave: async () => {
    const was = get().connection
    if (get().sharing && was) void api.delete(`${callBase(was)}/screen`).catch(() => {})
    // A conversation's call (0.9.18): the server hears you left even if LiveKit never had you (Leave while still
    // connecting), so a call nobody is in ends at once and the next Start there rings
    if (was && !was.serverId) void api.post(`${callBase(was)}/leave`).catch(() => {})
    set({ connection: null, speaking: {}, talking: false, mediaProblem: null, watching: null, watchers: [], heldOffer: false, waitOver: false })
    if (room) await room.disconnect()
    if (was?.status === 'connected') voiceSounds.leave()
  },

  toggleMute: () => {
    const { muted, deafened, connection } = get()
    const unmuting = muted || deafened
    if (unmuting && connection) {
      // People talking at once (0.9.18, part seven): with every place taken (one kept for someone else counts), you stay
      // muted and the line is offered. The server decides in the end: it gives your microphone no place otherwise.
      const at = standingIn(get().talk[connection.channelId], useAuthStore.getState().user?.id)
      if (at && at.full && !at.free && !at.talking && !at.keptForMe) {
        set({ heldOffer: !at.place })
        return
      }
      // Your wait ended: the microphone you joined without is opened now, by you
      if (!connection.hasMic && connection.micOffered) {
        set({ muted: false, deafened: false, waitOver: false, connection: { ...connection, micOffered: false } })
        void room?.takeMic({ ask: true })
        return
      }
    }
    // Unmuting after being held out: LiveKit lets the microphone out a moment after the place is given (slice 7b)
    if (unmuting && connection?.hasMic && room && !room.micAllowed()) opening(set)
    else if (!unmuting) set({ micOpening: false })
    // Unmuting while deafened undeafens too (you'd hear nothing otherwise).
    set(deafened ? { deafened: false, muted: false } : { muted: !muted })
    if (unmuting) set({ waitOver: false })
    afterToggle()
  },

  toggleDeafen: () => {
    set({ deafened: !get().deafened })
    afterToggle()
  },

  toggleCamera: async () => {
    const c = get().connection
    if (!room || !c || c.status !== 'connected') return
    set({ mediaProblem: null })
    const on = !get().camera
    const place = `${callBase(c)}/camera`
    // Turning it on takes one of the server's camera places first (0.9.0);
    // LiveKit lets the camera through once the server has given it.
    if (on) {
      try {
        await api.post(place)
      } catch (err) {
        const body = err instanceof ApiError ? (err.body as Partial<VoiceCameraRefused>) : {}
        set({ mediaProblem: { kind: 'camera-refused', message: body.message ?? (err as Error).message } })
        return
      }
    }
    const result = await room.setCamera(on)
    if (result === 'too-big') set({ mediaProblem: { kind: 'camera-too-big', step: room.videoSteps().camera.label } })
    else if (result !== 'ok') set({ mediaProblem: { kind: result === 'blocked' ? 'camera-blocked' : 'camera-failed' } })
    // Off, or on but failed: the place goes back (LiveKit's track event does it too).
    if (!on || result !== 'ok') void api.delete(place).catch(() => {})
  },

  flipCamera: async () => {
    useVoiceSettings.getState().set({ frontCamera: !useVoiceSettings.getState().frontCamera })
    await room?.switchCamera()
  },

  toggleSharing: async () => {
    const c = get().connection
    if (!room || !c || c.status !== 'connected') return
    if (get().sharing) return get().stopSharing()
    // One ask at a time: the picker may take a moment to appear, and a second click must not open another.
    if (shareAsked) return
    shareAsked = true
    set({ mediaProblem: null, sharePicked: null })
    const result = await room.shareScreen(askSharePlace(c, set))
    shareAsked = false
    if (result === 'too-big') set({ mediaProblem: { kind: 'share-too-big', step: room.videoSteps().screen.label } })
    if (result === 'failed' || result === 'too-big') {
      if (result === 'failed') set({ mediaProblem: { kind: 'share-failed' } })
      void api.delete(`${callBase(c)}/screen`).catch(() => {})
    }
  },

  shareCapture: async (ask) => {
    const given = 'video' in ask ? ask : null
    const giveBack = () => { given?.video.stop(); given?.sound?.stop() }
    const c = get().connection
    // One ask at a time, a screen's or a capture device's, and one share at a time
    if (!room || !c || c.status !== 'connected' || get().sharing || shareAsked) { giveBack(); return 'failed' }
    shareAsked = true
    try {
      set({ mediaProblem: null, sharePicked: null, shareOwnWindow: false })
      let video: MediaStreamTrack
      let sound: MediaStreamTrack | null
      let soundChoice: string
      // A sound refused below (your microphone in this call) wasn't the person's choice: not remembered as "none"
      let refused = false
      // What the others are told it is: its name as given, else its label (without Chromium's USB id)
      let device = captureName(ask.label ?? given?.video.label ?? '')
      // Your microphone in this call is never a share's sound (the voice would go out twice, once raw): asked for anyway
      // (a remembered choice, a page's own call), the share goes out with its picture alone
      const callMic = room.micDevice() || useVoiceSettings.getState().microphone
      if (given) {
        ;({ video, sound } = given)
        soundChoice = given.soundChoice ?? (sound ? sound.getSettings().deviceId ?? '' : 'none')
        if (sound) {
          const inputs = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audioinput')
          if (isCallMic(sound.getSettings().deviceId, inputs, callMic)) { sound.stop(); sound = null; soundChoice = 'none'; refused = true }
        }
      } else {
        const open = ask as { deviceId: string; soundId?: string | null }
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
        const picture = devices.find((d) => d.kind === 'videoinput' && d.deviceId === open.deviceId)
        if (!ask.label) device = captureName(picture?.label ?? '')
        // Its sound: the one asked for, or the one from the same device (never the call's microphone)
        const inputs = devices.filter((d) => d.kind === 'audioinput')
        refused = isCallMic(open.soundId, inputs, callMic)
        let soundId = refused ? null : open.soundId ?? null
        if (open.soundId === undefined) soundId = pairSound(picture ?? { deviceId: open.deviceId, label: '' }, inputs, callMic)
        soundChoice = open.soundId === undefined ? '' : soundId ?? 'none'
        let stream: MediaStream
        try {
          stream = await navigator.mediaDevices.getUserMedia(captureConstraints(room.screenStepNow(), open.deviceId, soundId))
        } catch (err) {
          const why = captureRefusal(err)
          set({ mediaProblem: why === 'blocked' ? { kind: 'camera-blocked' } : { kind: 'capture-failed', device, busy: why === 'busy' } })
          return why
        }
        video = stream.getVideoTracks()[0]
        sound = stream.getAudioTracks()[0] ?? null
        if (!device && video) device = captureName(video.label)
        // The call ended (or is another one now) or another share started while the device opened
        const now = get().connection
        if (!video || now?.channelId !== c.channelId || now.status !== 'connected' || get().sharing) { stream.getTracks().forEach((t) => t.stop()); return 'failed' }
      }
      const deviceId = video.getSettings().deviceId ?? ''
      const claim = askSharePlace(c, set)
      const result = await room.shareCapture(video, sound, device, async (share) => {
        if (!(await claim(share))) return false
        // Your camera in this call is the same device: it goes off as the share goes out (one picture of it is enough)
        if (deviceId && get().camera && room?.cameraDevice() === deviceId) {
          await get().toggleCamera()
          // ...and the device is asked again at the share's step: while the camera held it, the share had the camera's size
          await room?.askAtStep(video)
        }
        return true
      })
      if (result === 'ok') {
        // Remembered for the next one on this device: the sound chosen; after a refusal, what was remembered with this
        // device before (or nothing: its own sound, paired, next time)
        const saved = useVoiceSettings.getState()
        saved.set({ captureVideo: deviceId, captureSound: !refused ? soundChoice : saved.captureVideo === deviceId ? saved.captureSound : '' })
      }
      if (result === 'too-big') set({ mediaProblem: { kind: 'capture-too-big', device, step: room.videoSteps().screen.label } })
      if (result === 'failed' || result === 'too-big') {
        if (result === 'failed') set({ mediaProblem: { kind: 'capture-failed', device } })
        void api.delete(`${callBase(c)}/screen`).catch(() => {})
      }
      return result
    } finally {
      shareAsked = false
    }
  },

  askCapture: (on) => {
    const c = get().connection
    if (!c || c.status !== 'connected' || get().sharing) return
    set({ captureAsk: { channelId: c.channelId, deviceId: on?.deviceId || null }, mediaProblem: null })
  },
  closeCapture: () => set({ captureAsk: null }),

  stopSharing: async () => {
    const c = get().connection
    await room?.stopScreen()
    if (c) void api.delete(`${callBase(c)}/screen`).catch(() => {})
  },

  shareSoundAnyway: async () => {
    const c = get().connection
    if (!room || !c || !(await room.shareHeldSound())) return
    // The people watching are told why they hear themselves.
    echoSaid = true
    void api.post(`${callBase(c)}/screen`, { name: shareSaid, echo: true }).catch(() => {})
  },

  setShareSound: async (source) => {
    const c = get().connection
    if (!room || !c || !get().sharing) return 'failed'
    const kind = get().shareKind
    const result = await room.setShareSound(source)
    if (result !== 'ok') return result
    // The people watching are told again whether it has the call in it: an input never has (Windows 10's own sound has)
    const echo = room.shareEchoNow()
    if (echo !== echoSaid && get().sharing && get().connection?.channelId === c.channelId) {
      echoSaid = echo
      void api.post(`${callBase(c)}/screen`, { name: shareSaid, echo }).catch(() => {})
    }
    // Remembered for the next one: a screen's sound from an input, or from the screen again; a capture device's with it
    const settings = useVoiceSettings.getState()
    if (kind === 'screen' && source !== 'none') settings.set({ shareSoundFrom: source === 'screen' ? '' : source.deviceId })
    if (kind === 'capture' && source !== 'screen') settings.set({ captureSound: source === 'none' ? 'none' : source.deviceId })
    return result
  },

  watch: (userId) => {
    const c = get().connection
    if (c?.status !== 'connected') return
    // Only a share that's running.
    if (!get().participants[c.channelId]?.some((p) => p.userId === userId && p.screen)) return
    set({ watching: userId })
    room?.watchShare(userId)
    tellWatching(userId)
  },

  stopWatching: () => {
    if (!get().watching) return
    set({ watching: null })
    room?.watchShare(null)
    const s = getSocket()
    if (s.connected) s.emit(SocketEvents.VOICE_WATCH, { userId: null })
  },

  watchEnded: () => {
    if (!get().watching) return
    set({ watching: null })
    room?.watchShare(null)
  },

  watchersChanged: (e) => {
    if (get().connection?.channelId === e.channelId && get().sharing) set({ watchers: e.watchers })
  },

  clearMediaProblem: () => set({ mediaProblem: null }),

  clearProblem: () => set({ problem: null, ended: null }),

  startAudio: async () => { await room?.startAudio() },

  applySettings: async () => { await room?.applySettings() },

  dismissQuietMic: () => set((s) => ({ connection: s.connection && { ...s.connection, micQuiet: false, quietDismissed: true } })),

  moderated: (e) => {
    const serverName = useServerStore.getState().servers.find((x) => x.id === e.serverId)?.name ?? ''
    const text = noticeFor(e, serverName)
    const id = ++noticeId
    set((s) => ({
      notices: text ? [...s.notices, { id, kind: 'you' as const, ...text, by: e.by }] : s.notices,
      ...(e.action === 'mute' || e.action === 'deafen' ? { moderatedBy: e.by?.name ?? null } : {}),
      ...(e.action === 'disconnect' || e.action === 'removed'
        ? { ended: { channelId: e.channelId, reason: e.action === 'disconnect' ? 'disconnected' : 'removed', by: e.by?.name } }
        : {}),
    }))
    // Moved (3.11): switch to the other channel, mute and all.
    if (e.action === 'move' && e.toChannelId && get().connection?.channelId === e.channelId) void get().join(e.serverId, e.toChannelId)
    if (e.action === 'disconnect' || e.action === 'removed') {
      // The server has already taken you out; make sure this end knows.
      if (get().connection?.channelId === e.channelId) void get().leave().then(() => set({ ended: { channelId: e.channelId, reason: e.action === 'disconnect' ? 'disconnected' : 'removed', by: e.by?.name } }))
    }
    setTimeout(() => get().dismissNotice(id), 8000)
  },
  videoLimit: (e) => {
    const t = i18n.t.bind(i18n)
    if (e.out) {
      const reason: EndedReason = e.hour ? 'sent-hour' : e.source === 'microphone' || e.source === 'screen-sound' ? 'sent-limit' : 'video-limit'
      videoOut = { channelId: e.channelId, at: Date.now(), reason }
      // LiveKit's removal came first and was read as lost access: it was this
      if (get().ended?.channelId === e.channelId && get().ended?.reason === 'removed') set({ ended: { channelId: e.channelId, reason } })
      return
    }
    const id = ++noticeId
    const text = e.source === 'screen'
      ? { title: t('Your screen share was stopped'), body: t('It was sending more than calls here allow ({{step}}). Sharing again sends at {{step}}.', { step: e.step.label }) }
      : e.source === 'screen-sound'
        ? { title: t('Your screen share’s sound was turned off'), body: t('It was sending more than calls here allow ({{step}}). Sharing again sends at {{step}}.', { step: e.step.label }) }
        : e.source === 'microphone'
          ? { title: t('Your microphone was turned off'), body: t('It was sending more than calls here allow ({{step}}). Turning it on again sends at {{step}}.', { step: e.step.label }) }
          : { title: t('Your camera was turned off'), body: t('It was sending more than calls here allow ({{step}}). Turning it on again sends at {{step}}.', { step: e.step.label }) }
    set((s) => ({ notices: [...s.notices, { id, kind: 'you' as const, ...text, by: null }] }))
    setTimeout(() => get().dismissNotice(id), 8000)
  },
  dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
  say: (title, { refused = false } = {}) => {
    const id = ++noticeId
    set((s) => ({ notices: [...(refused ? s.notices.filter((n) => !(n.refused && n.title === title)) : s.notices), { id, kind: 'done', title, body: '', by: null, ...(refused && { refused }) }] }))
    setTimeout(() => get().dismissNotice(id), 4000)
  },
  invited: (invite) => {
    if (doneInvites.has(invite.messageId) || get().connection?.channelId === invite.channelId) return
    set((s) => ({ invites: [...s.invites.filter((i) => i.channelId !== invite.channelId), invite] }))
  },
  loadInvites: async () => {
    const { invites } = await api.get<{ invites: VoiceInviteToast[] }>('/api/voice/invites')
    for (const invite of invites) get().invited(invite)
  },
  dismissInvite: (messageId) => {
    doneInvites.add(messageId)
    set((s) => ({ invites: s.invites.filter((i) => i.messageId !== messageId) }))
  },
  invitesEnded: (channelId) => set((s) => ({ invites: s.invites.filter((i) => i.channelId !== channelId) })),
}))

// Development only: the browser tests look at what the screens are given.
if (import.meta.env.DEV) (window as unknown as { slandrVoice?: typeof useVoiceStore }).slandrVoice = useVoiceStore

// Someone's volume or "Mute for me" changed, or a share's: now, in the call.
useVoiceSettings.subscribe((s, before) => { if (s.volumes !== before.volumes || s.shares !== before.shares) room?.applyVolumes() })

// The desktop app says what its picker chose: its own window isn't shown back on the stage. A capture device chosen in
// its Devices row (0.10.2) opens the capture dialog on it; the page's getDisplayMedia is refused as on a cancel, which
// says nothing, whichever of the two arrives first.
desktop?.share.onPicked(({ ownWindow, name, echo, device, sound, soundId }) => {
  if (device) { if (typeof device.deviceId === 'string') useVoiceStore.getState().askCapture({ deviceId: device.deviceId }); return }
  // (0.10.2, Windows 10) The share's sound from the app's own helper ('app', its port for `soundId` to follow), or none
  const helper = sound === 'app' && typeof soundId === 'number' && Number.isSafeInteger(soundId) ? { sound, soundId } : sound === 'app' || sound === 'none' ? { sound: 'none' as const } : {}
  useVoiceStore.setState({ shareOwnWindow: ownWindow, sharePicked: { name: name ?? '', echo: !!echo, ...helper } })
})

// Said once, as the page starts, so the app offers its Windows 10 helper's sound to this page (0.10.2); a share's helper
// sound that ends by itself is dropped from that share (the picture carries on)
listenForAppSound((id) => room?.appSoundEnded(id))

// The capture dialog belongs to the call it was opened in: gone with it (its tracks stopped as it closes)
useVoiceStore.subscribe((s) => { if (s.captureAsk && (s.connection?.channelId !== s.captureAsk.channelId || s.sharing)) useVoiceStore.setState({ captureAsk: null }) })

/**
 * What the capture dialog and Share's offer need of the call (0.10.2): its screen step (what a capture is asked for and
 * held to) and that step's name, and the devices its camera and microphone are ('' when off or not known). Null with
 * no call.
 */
export function callDevices() {
  if (!room || !useVoiceStore.getState().connection) return null
  return { step: room.screenStepNow(), stepLabel: room.videoSteps().screen.label, camera: room.cameraDevice(), mic: room.micDevice() || useVoiceSettings.getState().microphone }
}
