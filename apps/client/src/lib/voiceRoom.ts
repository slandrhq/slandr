import i18n from 'i18next'
import { desktop } from './desktop'
import { type AudioCaptureOptions,
  ConnectionQuality, DisconnectReason, LocalAudioTrack, LocalVideoTrack, Room, RoomEvent, Track, TrackEvent, createLocalAudioTrack,
  type AudioProcessorOptions, type LocalTrack, type TrackPublishOptions, type Participant, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication, type TrackProcessor,
} from 'livekit-client'
import { DEFAULT_CAMERA_QUALITY, DEFAULT_SCREEN_QUALITY, DEFAULT_VOICE_QUALITY, cameraStep, screenStep, voiceStep, type VideoStep, type VoiceTokenResponse } from '@slandr/shared'
import { relayOnly, useVoiceSettings } from './voiceSettings'
import { captureSound, fitWithin, refusedSound, retakeAtStep } from './capture'
import { dropUnclaimed, openAppSound, type AppSound } from './shareSound'
import { voiceSounds } from './voiceSounds'
import { QUIET, dbfsOf, levelOf, roomNoise } from './audioLevel'
import { say } from './spoken'
import { MIC_QUIET_WORDS, removedForVideo, tellServer, useVoiceStore, type EndedReason, type MicLost, type VideoTracks } from '../stores/voiceStore'
import { callSample, callStartingOver } from './callDiagnostic'

/**
 * The LiveKit side of your call: the room, your microphone and camera, your
 * screen share, the others' audio and video. Loaded only once you join
 * voice (the SDK is large); the voice store holds what the screens show.
 */

let room: Room | null = null
let micTrack: LocalAudioTrack | null = null
// Your screen share's tracks (the picture, and its sound if the browser gave it)
let screenTracks: LocalTrack[] = []
// What they are: a screen or window from the picker, or a capture device (0.10.2)
let screenKind: 'screen' | 'capture' = 'screen'
// A capture share asked for and not yet out (its claim and publish take a moment): one share at a time
let capturing = false
// How the share's sound is published (again, when a moderator allows it back): a capture device's stereo as stereo
let shareSoundPublish: TrackPublishOptions = {}
// Whose share you chose to watch. Nobody's picture or sound is received until then:
// a share is the heaviest thing in a call, and its sound shouldn't start on its own.
let watching: string | null = null
const isShare = (source: Track.Source) => source === Track.Source.ScreenShare || source === Track.Source.ScreenShareAudio

// What LiveKit's permission lists call each source (its protocol's TrackSource)
const SOURCE = { camera: 1, microphone: 2, screen: 3, screenSound: 4 } as const

// Video quality (0.9.0): what this server's calls publish at, from the join
// grant (Instance admin → Voice and video, or the server's own). Until a
// grant says otherwise: 720p cameras, 1080p30 screens, as before.
let quality = { camera: cameraStep(DEFAULT_CAMERA_QUALITY), screen: screenStep(DEFAULT_SCREEN_QUALITY) }
/** The video steps this call publishes at (its join grant's). */
export const videoSteps = () => quality
// Voice quality: what your microphone sends at, from the join grant too. 48 kbps until one says otherwise, as before.
let voiceQuality = voiceStep(DEFAULT_VOICE_QUALITY)
const micPublish = () => ({ source: Track.Source.Microphone, dtx: true, red: true, audioPreset: { maxBitrate: voiceQuality.bitrate } })
const cameraResolution = () => ({ width: quality.camera.width, height: quality.camera.height, frameRate: quality.camera.fps })
const cameraEncoding = () => ({ maxBitrate: quality.camera.bitrate, maxFramerate: quality.camera.fps })
const screenResolution = () => ({ width: quality.screen.width, height: quality.screen.height, frameRate: quality.screen.fps })
const screenEncoding = () => ({ maxBitrate: quality.screen.bitrate, maxFramerate: quality.screen.fps })
const allowed = (r: Room, source: number) => !!r.localParticipant.permissions?.canPublishSources?.includes(source)

/**
 * Video held to its step before it goes out (0.10.0, K7): the server takes down a camera or a share that says it's
 * bigger than the call's step, and a browser or a camera may hand over more than was asked (a camera's nearest mode, a
 * phone held upright, a wide display). Over the step, it's asked for no more than the step's size (turned as the
 * capture is, so a portrait phone stays portrait), then, if the browser didn't apply that, taken again at that size.
 * False: it still can't be that small, and isn't sent.
 */
const pastStep = (t: MediaStreamTrack, step: VideoStep) => {
  const { width = 0, height = 0 } = t.getSettings()
  return Math.max(width, height) > step.width || Math.min(width, height) > step.height
}
async function fitToStep(track: LocalVideoTrack, step: VideoStep, retake?: (size: { width: { max: number }; height: { max: number } }) => Promise<LocalVideoTrack | void>) {
  const capture = track.mediaStreamTrack
  // A capture whose size isn't known yet (a slow first frame) is waited for, up to 3 s: livekit-client waits a second
  // and then claims its stand-in, the camera step's size, even for a screen held to a lower step
  for (let i = 0; i < 30 && !capture.getSettings().width; i++) await new Promise((done) => setTimeout(done, 100))
  if (!pastStep(capture, step)) return true
  const { width = 0, height = 0 } = capture.getSettings()
  const scale = Math.min(step.width / Math.max(width, height), step.height / Math.min(width, height))
  const size = { width: { max: Math.floor(width * scale) }, height: { max: Math.floor(height * scale) } }
  await capture.applyConstraints({ ...capture.getConstraints(), ...size }).catch(() => {})
  if (pastStep(track.mediaStreamTrack, step) && retake) {
    // (a capture's retake gives the track that takes its place: retakeAtStep)
    const now = (await retake(size).catch(() => {})) || track
    return now.mediaStreamTrack.readyState === 'live' && !pastStep(now.mediaStreamTrack, step)
  }
  return !pastStep(track.mediaStreamTrack, step)
}

const audioBox = () => {
  let box = document.getElementById('voice-audio')
  if (!box) {
    box = document.createElement('div')
    box.id = 'voice-audio'
    box.hidden = true
    document.body.appendChild(box)
  }
  return box
}

function micOptions() {
  const s = useVoiceSettings.getState()
  return {
    deviceId: s.microphone || undefined,
    noiseSuppression: s.noiseSuppression,
    echoCancellation: s.echoCancellation,
    autoGainControl: s.autoGain,
    // Voice is mono. Firefox otherwise captures a stereo mic in stereo,
    // which comes out quiet and noisy.
    channelCount: 1,
  }
}

/**
 * Voice activity (5.10): sound quieter than the bar is sent as silence. The
 * bar is your set sensitivity, or with "Set sensitivity automatically" a
 * little above the room's own noise (roomNoise): through 0.9.8, automatic
 * sent everything the microphone heard, the hiss between words included.
 * What's sent runs a moment behind what's measured, so the gate is open
 * before a word arrives, and it stays open a moment after you stop: neither
 * end of a word is clipped.
 *
 * The gate runs on the audio thread (public/voice-gate.worklet.js): a page's
 * timers slow to once a second in a tab that isn't in front, and a gate that
 * late cuts the start of every sentence. Where a browser can't load it, the
 * same gate runs on a timer in the page, as it did before.
 */
// The level that counts as talking with automatic sensitivity, as the gate last worked it out (your own glow follows it)
let autoBar = QUIET
const LOOK_AHEAD_SECONDS = 0.04
const GATE_MODULE = `${import.meta.env.BASE_URL}voice-gate.worklet.js`
// The audio contexts the gate's module is loaded into (LiveKit gives one per room)
const gateLoaded = new WeakMap<AudioContext, Promise<boolean>>()
const loadGate = (context: AudioContext) => {
  let loaded = gateLoaded.get(context)
  if (!loaded) {
    loaded = context.audioWorklet ? context.audioWorklet.addModule(GATE_MODULE).then(() => true, () => false) : Promise.resolve(false)
    gateLoaded.set(context, loaded)
  }
  return loaded
}
function noiseGate(): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let stop = () => {}
  // LiveKit hands the audio context to init only; a restart (a new
  // microphone track) comes without one.
  let context: AudioContext | null = null
  const gate: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: 'slandr-noise-gate',
    async init(opts) {
      const { track } = opts
      const audioContext = context = opts.audioContext ?? context!
      const source = audioContext.createMediaStreamSource(new MediaStream([track]))
      // One channel out, as the microphone comes in (micOptions): the node would make it two otherwise.
      const out = new MediaStreamAudioDestinationNode(audioContext, { channelCount: 1, channelCountMode: 'explicit' })
      gate.processedTrack = out.stream.getAudioTracks()[0]
      autoBar = QUIET
      const settings = () => { const s = useVoiceSettings.getState(); return { auto: s.autoSensitivity, sensitivity: s.sensitivity } }
      if (await loadGate(audioContext)) {
        const node = new AudioWorkletNode(audioContext, 'slandr-voice-gate', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', processorOptions: settings(),
        })
        node.port.onmessage = (e: MessageEvent<{ bar?: number }>) => { if (typeof e.data.bar === 'number') autoBar = e.data.bar }
        // The switch or the slider moved: the gate hears of it at once.
        const unsubscribe = useVoiceSettings.subscribe(() => node.port.postMessage(settings()))
        source.connect(node).connect(out)
        if (import.meta.env.DEV) (window as unknown as { slandrGate?: string }).slandrGate = 'audio thread' // i18n-english: a development mark
        stop = () => { unsubscribe(); node.port.onmessage = null; source.disconnect(); node.disconnect() }
        return
      }
      // No audio worklet here: the same gate on a timer.
      const analyser = audioContext.createAnalyser()
      analyser.fftSize = 1024
      const gain = audioContext.createGain()
      gain.gain.value = 0
      const behind = audioContext.createDelay(0.2)
      behind.delayTime.value = LOOK_AHEAD_SECONDS
      source.connect(analyser)
      source.connect(behind).connect(gain).connect(out)
      const samples = new Float32Array(analyser.fftSize)
      let openUntil = 0
      const room = roomNoise()
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        const level = levelOf(samples)
        const s = useVoiceSettings.getState()
        autoBar = room(level)
        if (level >= (s.autoSensitivity ? autoBar : s.sensitivity)) openUntil = Date.now() + 350
        gain.gain.setTargetAtTime(Date.now() < openUntil ? 1 : 0, audioContext.currentTime, 0.015)
      }, 20)
      if (import.meta.env.DEV) (window as unknown as { slandrGate?: string }).slandrGate = 'timer'
      stop = () => { clearInterval(timer); source.disconnect(); behind.disconnect(); gain.disconnect(); analyser.disconnect() }
    },
    async restart(opts) { stop(); await gate.init(opts) },
    async destroy() { stop() },
  }
  return gate
}
// Voice activity always goes through the gate, automatic or set; push to talk has the key.
const wantsGate = () => useVoiceSettings.getState().mode === 'voiceActivity'

// How the microphone is open (settings change often; it restarts only when this does)
let micChoice = ''
const micChoiceOf = () => JSON.stringify(micOptions())

// The microphone closed and wouldn't open again ('closed'), or gives no sound ('silent'): the call says so, with "Try again".
const setMicLost = (micLost: MicLost) => {
  if ((useVoiceStore.getState().connection?.micLost ?? false) !== micLost) useVoiceStore.setState((s) => ({ connection: s.connection && { ...s.connection, micLost } }))
}

/**
 * Keeps your microphone the one you chose, open and sending (0.9.15). A
 * microphone can close in the middle of a call: a Bluetooth headset changing
 * modes as the call opens it, another app taking the device, the system
 * swapping devices. LiveKit then opens the system's default microphone in its
 * place, with none of your options (the device you chose, noise suppression,
 * one channel), or, when nothing will open, mutes you and says nothing: the
 * call looked connected and unmuted while nobody heard you, with no way back
 * but leaving. A microphone that closed is now opened again with your own
 * options, for about twelve seconds if the device takes that long to come back,
 * and the call says "Microphone stopped", with "Try again", when it won't.
 * The browser can also say a microphone gives no sound (muted on the headset
 * or in the system): LiveKit stops sending after five seconds of that, and
 * the call says so too, until the sound comes back.
 */
const watchMic = (track: LocalAudioTrack) => {
  track
    // Opened again, and not by us (our own say so): LiveKit's choice of device and options, which may not be yours.
    .on(TrackEvent.Restarted, () => { if (!ownRestart) keepMicSoon(0) })
    // Closed. LiveKit tries the system's default microphone first; a moment later, see how that went.
    .on(TrackEvent.Ended, () => keepMicSoon(1000))
    // Muted while it should be sending: not by syncMic, which mutes only a microphone that shouldn't be, so by LiveKit, which couldn't reopen it.
    .on(TrackEvent.Muted, () => { if (micOpen()) keepMicSoon(1000) })
    .on(TrackEvent.UpstreamPaused, () => setMicLost('silent'))
    .on(TrackEvent.UpstreamResumed, () => { if (useVoiceStore.getState().connection?.micLost === 'silent') setMicLost(false) })
}
// Our own restarts (apply, keepMic) emit Restarted as LiveKit's do: the keeper looks only at theirs.
let ownRestart = false
// How long to wait before each new try when a microphone won't open: a headset changing modes takes a few seconds.
const TRY_AGAIN_AFTER = [500, 1500, 3000, 6000]
let keepTimer: ReturnType<typeof setTimeout> | null = null
function keepMicSoon(ms: number) {
  if (keepTimer) clearTimeout(keepTimer)
  keepTimer = setTimeout(() => { keepTimer = null; void queue(keepMic) }, ms)
}
// The microphone itself: with the gate on, mediaStreamTrack is the gate's output, which is live whatever became of the microphone.
const rawMic = (track: LocalAudioTrack) => track.mediaStream?.getAudioTracks()[0] ?? track.mediaStreamTrack
const SOUND_OPTIONS = ['noiseSuppression', 'echoCancellation', 'autoGainControl', 'channelCount'] as const
/** Whether the microphone is live, and the one you chose with your options, as far as the browser says what it opened. */
function micAsChosen(track: LocalAudioTrack) {
  const raw = rawMic(track)
  if (raw.readyState !== 'live') return false
  const want = micOptions(), have = raw.getSettings()
  if (want.deviceId && have.deviceId && have.deviceId !== want.deviceId) return false
  return SOUND_OPTIONS.every((k) => have[k] === undefined || have[k] === want[k])
}
/** Opens the microphone again with your options. False when the browser wouldn't (another app has it, or it's gone). */
async function reopenMic(track: LocalAudioTrack) {
  ownRestart = true
  try {
    // Every option goes with it (LiveKit asks for 'default', Chrome's name for the system's default microphone, when you
    // chose none). LiveKit's own restart after an end asks for 'default' and nothing else, which is why this is needed.
    await track.restartTrack(micOptions())
    micChoice = micChoiceOf()
    return true
  } catch {
    return false
  } finally {
    ownRestart = false
  }
}
async function keepMic() {
  const current = room
  if (!current || !allowed(current, SOURCE.microphone) || !useVoiceStore.getState().connection?.hasMic) return
  for (let i = 0; ; i++) {
    if (room !== current) return
    const track = micTrack
    // Live and yours: only see that it's sending when it should (LiveKit may have muted it).
    const ok = track && micAsChosen(track) ? true : track ? await reopenMic(track) : await republishMic(current)
    if (ok) {
      await syncMic().catch(() => {})
      if (useVoiceStore.getState().connection?.micLost === 'closed') setMicLost(false)
      return
    }
    if (i >= TRY_AGAIN_AFTER.length) break
    await new Promise((r) => setTimeout(r, TRY_AGAIN_AFTER[i]))
  }
  // Nothing opened. "Try again" (or the next change in Voice settings) asks once more.
  micChoice = ''
  setMicLost('closed')
}

/** Whether your microphone should be sending now. */
function micOpen() {
  const { muted, deafened, talking, connection } = useVoiceStore.getState()
  if (!connection?.hasMic || muted || deafened) return false
  return useVoiceSettings.getState().mode === 'pushToTalk' ? talking : true
}

export async function syncMic() {
  if (!micTrack) return
  const open = micOpen()
  if (open && micTrack.isMuted) await micTrack.unmute()
  else if (!open && !micTrack.isMuted) await micTrack.mute()
}

// Push to talk: only while Slandr's tab has focus (browsers see no other keys).
const typingTarget = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
}
function onKeyDown(e: KeyboardEvent) {
  const s = useVoiceSettings.getState()
  if (s.mode !== 'pushToTalk' || e.code !== s.pushToTalkKey || e.repeat || typingTarget(e)) return
  e.preventDefault()
  // People talking at once (0.9.18, part seven): the key asks for a place, as an unmute does
  if (!useVoiceStore.getState().pressToTalk()) return
  useVoiceStore.setState({ talking: true })
  void syncMic()
}
function onKeyUp(e: KeyboardEvent) {
  if (e.code !== useVoiceSettings.getState().pushToTalkKey || !useVoiceStore.getState().talking) return
  useVoiceStore.setState({ talking: false })
  void syncMic()
}
let shellShortcutsOn = false
function onBlur() {
  if (!useVoiceStore.getState().talking) return
  useVoiceStore.setState({ talking: false })
  void syncMic()
}

function volumeFor(userId: string) {
  if (useVoiceStore.getState().deafened) return 0
  const person = useVoiceSettings.getState().volumes[userId]
  if (!person) return 1
  return person.muted ? 0 : person.volume / 100
}

/** A share's sound has a volume of its own, apart from the person's voice. */
function shareVolumeFor(userId: string) {
  if (useVoiceStore.getState().deafened) return 0
  const share = useVoiceSettings.getState().shares[userId]
  if (!share) return 1
  return share.muted ? 0 : share.volume / 100
}

const setVolumes = (participant: RemoteParticipant) => {
  participant.setVolume(volumeFor(participant.identity))
  participant.setVolume(shareVolumeFor(participant.identity), Track.Source.ScreenShareAudio)
}

export function applyVolumes() {
  if (!room) return
  for (const participant of room.remoteParticipants.values()) setVolumes(participant)
}

/** Takes up what a person publishes: voices and cameras always, a share only when you chose to watch it. */
function take(publication: RemoteTrackPublication, participant: RemoteParticipant) {
  publication.setSubscribed(isShare(publication.source) ? participant.identity === watching : true)
}

/** Watch someone's share (its picture and its sound start arriving), or nobody's. */
export function watchShare(userId: string | null) {
  watching = userId
  if (!room) return
  for (const participant of room.remoteParticipants.values()) {
    for (const publication of participant.trackPublications.values()) if (isShare(publication.source)) take(publication, participant)
  }
  syncVideoSoon()
}

/**
 * Whose camera and screen can be shown now (0.5.0): the video tracks the
 * screens attach, yours included (your camera, for your own tile, and your
 * screen for the stage to show you what you're sharing, 0.9.7).
 */
function syncVideo() {
  const r = room
  if (!r) return
  const tracks: Record<string, VideoTracks> = {}
  const me = r.localParticipant
  const mine = me.getTrackPublication(Track.Source.Camera)?.track
  if (mine) tracks[me.identity] = { camera: mine }
  for (const p of r.remoteParticipants.values()) {
    const camera = p.getTrackPublication(Track.Source.Camera)
    const screen = p.getTrackPublication(Track.Source.ScreenShare)
    const entry = {
      camera: camera?.isSubscribed && !camera.isMuted ? camera.track : undefined,
      screen: screen?.isSubscribed ? screen.track : undefined,
      screenAudio: !!p.getTrackPublication(Track.Source.ScreenShareAudio),
    }
    if (entry.camera || entry.screen) tracks[p.identity] = entry
  }
  const myScreen = screenTracks.find((t) => t.kind === Track.Kind.Video) ?? null
  useVoiceStore.setState({ tracks, camera: !!mine, sharing: screenTracks.length > 0, shareKind: screenTracks.length ? screenKind : null, myScreen, ...(myScreen ? {} : { shareOwnWindow: false, watchers: [] }) })
}

// Which camera is on (settings change often; the camera restarts only when this does)
let cameraChoice = ''
const choiceOf = () => JSON.stringify(cameraOptions())

// LiveKit's events fire before its own state has caught up (a track being
// unpublished is still listed during TrackUnsubscribed), so look just after.
let syncing: ReturnType<typeof setTimeout> | null = null
const syncVideoSoon = () => {
  if (syncing) return
  syncing = setTimeout(() => { syncing = null; syncVideo() }, 0)
}

function cameraOptions() {
  const s = useVoiceSettings.getState()
  // Phones pick front or back; computers a device.
  return s.camera ? { deviceId: s.camera } : { facingMode: s.frontCamera ? 'user' as const : 'environment' as const }
}

/**
 * Turns your camera on or off. 'blocked': the browser won't give Slandr the camera. 'too-big': it can't send video as
 * small as the call's step (0.10.0, K7), so it stays off.
 */
export async function setCamera(on: boolean): Promise<'ok' | 'blocked' | 'failed' | 'too-big'> {
  const r = room
  if (!r) return 'failed'
  // On: the server has just given a camera place (0.9.0); LiveKit takes a moment to allow it.
  if (on && !(await whenAllowed(r, SOURCE.camera))) { syncVideo(); return 'failed' }
  if (room !== r) return 'failed'
  try {
    const kept = r.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined
    if (!on || kept) {
      // Off, or back on with the camera LiveKit still has (turned off a moment ago): held to the step again as it restarts
      await r.localParticipant.setCameraEnabled(on, { ...cameraOptions(), resolution: cameraResolution() })
      if (on && kept && !(await fitCamera(kept))) { await r.localParticipant.setCameraEnabled(false); return 'too-big' }
    } else {
      // Taken first and held to the step, then published: what LiveKit is told is what the call allows
      const [track] = await r.localParticipant.createTracks({ video: { ...cameraOptions(), resolution: cameraResolution() } }) as LocalVideoTrack[]
      if (!(await fitCamera(track))) { track.stop(); return 'too-big' }
      if (room !== r) { track.stop(); return 'failed' }
      await r.localParticipant.publishTrack(track, { source: Track.Source.Camera }).catch((err: unknown) => { track.stop(); throw err })
    }
    cameraChoice = choiceOf()
    return 'ok'
  } catch (err) {
    const name = (err as Error).name
    return name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : 'failed'
  } finally {
    syncVideo()
  }
}

/** Your camera held to the call's step (fitToStep), taken again at that size if the browser didn't apply it. */
const fitCamera = (track: LocalVideoTrack) =>
  fitToStep(track, quality.camera, (size) => track.restartTrack({ ...cameraOptions(), ...size } as Parameters<LocalVideoTrack['restartTrack']>[0]))

/** A different camera while it's on (Voice settings, or front and back on a phone). */
export async function switchCamera() {
  const track = room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined
  if (!track || choiceOf() === cameraChoice) return
  cameraChoice = choiceOf()
  await track.restartTrack({ ...cameraOptions(), resolution: cameraResolution() }).catch(() => {})
  // The new camera may hand over more than the step: held to it as the first was (one that can't be is turned off)
  if (!(await fitCamera(track))) void useVoiceStore.getState().toggleCamera()
}

/** Whether LiveKit lets your microphone out now (0.9.18, slice 7b: after being held out, not until you have a place). */
export const micAllowed = () => !!room && allowed(room, SOURCE.microphone)

/** LiveKit takes a moment to apply a permission the server just gave. */
function whenAllowed(r: Room, source: number, ms = 5000) {
  if (allowed(r, source)) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); r.off(RoomEvent.ParticipantPermissionsChanged, check); resolve(ok) }
    const check = () => { if (allowed(r, source)) done(true) }
    const timer = setTimeout(() => done(allowed(r, source)), ms)
    r.on(RoomEvent.ParticipantPermissionsChanged, check)
  })
}

/**
 * Shares your screen (0.5.0). The browser's picker comes first, straight
 * from the click (it must); then `claim` asks the server for one of the
 * channel's places, and once LiveKit allows it the share goes out, with the
 * sound if the browser offered it. The browser's own "Stop sharing" ends it.
 */
export async function shareScreen(claim: (share: { name: string; echo: boolean }) => Promise<boolean>): Promise<'ok' | 'cancelled' | 'taken' | 'failed' | 'too-big'> {
  const r = room
  if (!r || screenTracks.length) return 'failed'
  let tracks: LocalTrack[]
  try {
    tracks = await r.localParticipant.createScreenTracks({
      // The call's own sound stays out of the shared system sound (restrictOwnAudio, Chromium 2024+ and
      // the desktop app; checked on Windows 2026-10-06): without it everyone watching would hear themselves.
      audio: { restrictOwnAudio: true } as unknown as AudioCaptureOptions,
      resolution: screenResolution(), contentHint: 'detail',
      selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'include',
    })
  } catch {
    // The app's helper may have started for it (Windows 10): stopped, its port let go
    const was = useVoiceStore.getState().sharePicked
    if (was?.sound === 'app' && was.soundId !== undefined) dropUnclaimed(was.soundId)
    return 'cancelled'
  }
  // What others are told the share is, before they choose to watch it: the app's own dialog asked
  // (a window's name, as the person sharing left it); a browser only knows the kind of thing.
  const picked = useVoiceStore.getState().sharePicked
  // The desktop app on Windows 10 (0.10.2): the share's sound is its own helper's (the computer's sound with Slandr's
  // left out, so nobody hears themselves), which comes as a port and goes out as a track the page makes; 'none' when
  // that helper couldn't start, and the share goes out with its picture alone. Never the computer's whole sound.
  let app: AppSound | null = null
  let noSound = picked?.sound === 'none'
  if (picked?.sound === 'app') {
    app = picked.soundId !== undefined ? await openAppSound(picked.soundId) : null
    if (!app) noSound = true
    // Only the helper's: Chromium's own capture of the computer's sound carries the call there
    for (const t of tracks) if (t.kind === Track.Kind.Audio) t.stop()
    tracks = tracks.filter((t) => t.kind !== Track.Kind.Audio)
    if (app) tracks = [...tracks, new LocalAudioTrack(app.track, undefined, true)]
  }
  const surface = (tracks.find((t) => t.kind === Track.Kind.Video)?.mediaStreamTrack.getSettings() as { displaySurface?: string } | undefined)?.displaySurface
  const name = picked ? picked.name : surface === 'browser' ? i18n.t('a browser tab') : surface === 'window' ? i18n.t('a window') : ''
  // Windows 10 can't keep the call out of the computer's sound (restrictOwnAudio needs Windows 11), so
  // everyone watching would hear themselves. The app's dialog asked about the sound there; in a browser
  // the sound is held back, and the person sharing can send it anyway.
  let echo = !!picked?.echo
  const sound = tracks.find((t) => t.kind === Track.Kind.Audio)
  const win10 = !!sound && !picked && surface !== 'browser' && await onWindows10()
  // The screen's own sound is kept for the whole share, so "Sound from" can go back to it after an input (0.10.2)
  screenOwn = sound ?? null
  screenOwnEcho = !!sound && (echo || win10)
  // The helper's sound goes out in stereo as an input's does (S1's options); Chromium's own as before
  screenOwnPublish = app ? STEREO : {}
  appSound = app
  soundFrom = sound ? '' : 'none'
  // An input chosen as a share's sound before (Sound from, remembered): the share goes out with it from the start, the
  // screen's own sound set aside rather than held back and offered (Windows 10)
  const input = await rememberedInput(r)
  if (input) {
    if (sound) tracks = tracks.filter((t) => t !== sound)
    tracks = [...tracks, input.track]
    soundFrom = input.from
    echo = false
  } else if (win10 && sound) {
    heldSound = sound
    tracks = tracks.filter((t) => t !== sound)
    echo = false
    soundFrom = 'none'
  }
  const stopAll = () => { tracks.forEach((t) => t.stop()); heldSound?.stop(); heldSound = null; screenOwn?.stop(); closeAppSound(); forgetSound() }
  const result = await goOut(r, tracks, { name, echo }, claim, stopAll, 'screen', {}, input?.publish ?? screenOwnPublish)
  if (result === 'ok' && noSound) useVoiceStore.setState({ mediaProblem: { kind: 'share-no-sound' } })
  // The helper's sound ended while the share was going out (appSoundEnded closed it): not left out silent
  const ended = app && appSound !== app ? screenTracks.find((t) => t.kind === Track.Kind.Audio && t.mediaStreamTrack.readyState === 'ended') : undefined
  if (result === 'ok' && ended) dropShareSound(r, ended)
  return result
}

type Claim = (share: { name: string; echo: boolean }) => Promise<boolean>

/**
 * A share's tracks out into the call, a screen's and a capture device's alike (0.10.2: one path, so the two can't
 * drift apart): held to the call's screen step, one of the channel's places claimed, LiveKit's leave waited for, then
 * published (the sound held aside while a moderator has share sound off), and the picture's end ends the share.
 */
async function goOut(r: Room, tracks: LocalTrack[], share: { name: string; echo: boolean }, claim: Claim, stopAll: () => void, kind: 'screen' | 'capture', picturePublish: TrackPublishOptions = {}, soundPublish: TrackPublishOptions = {}): Promise<'ok' | 'taken' | 'failed' | 'too-big'> {
  if (room !== r) { stopAll(); return 'failed' }
  // A wide or big display held to the call's step before anything is asked (0.10.0, K7): the server takes down more
  const at = tracks.findIndex((t) => t.kind === Track.Kind.Video)
  let picture = at < 0 ? undefined : (tracks[at] as LocalVideoTrack)
  // A capture device the engine didn't scale (Firefox's fake camera keeps its size) is opened again at the step, as
  // your camera is: the new track takes the old one's place in the share (stopAll and the share's end follow it)
  const retake = kind === 'capture' ? async () => {
    const old = picture as LocalVideoTrack
    const next = await retakeAtStep(old.mediaStreamTrack, quality.screen)
    if (next === old.mediaStreamTrack) return old
    next.contentHint = 'motion'
    old.stop()
    picture = tracks[at] = new LocalVideoTrack(next, undefined, true)
    return picture
  } : undefined
  if (picture && !(await fitToStep(picture, quality.screen, retake))) { stopAll(); return 'too-big' }
  if (!(await claim(share))) { stopAll(); return 'taken' }
  // A capture device asked again during the claim (askAtStep: it was your camera) is held to the step once more
  if (kind === 'capture' && picture && pastStep(picture.mediaStreamTrack, quality.screen) && !(await fitToStep(picture, quality.screen, retake))) { stopAll(); return 'too-big' }
  if (!(await whenAllowed(r, SOURCE.screen)) || room !== r) { stopAll(); return 'failed' }
  screenTracks = tracks
  screenKind = kind
  shareSoundPublish = soundPublish
  shareSerial++
  try {
    for (const t of tracks) {
      // (The share's sound may end while the share is getting its place, the app's helper sound or an unplugged
      // input: nothing to send, nor to wait for a moderator's Allow, which would send it ended. A share has one
      // sound at most, so Sound from now says No sound)
      if (t.kind === Track.Kind.Audio && t.mediaStreamTrack.readyState === 'ended') { screenTracks = screenTracks.filter((x) => x !== t); soundFrom = 'none'; continue }
      // A moderator turned off your share's sound: the picture goes out, the sound waits until it's allowed again.
      if (t.kind === Track.Kind.Audio && !allowed(r, SOURCE.screenSound)) { soundOff = t; continue }
      await r.localParticipant.publishTrack(t, t.kind === Track.Kind.Video
        ? { source: Track.Source.ScreenShare, videoEncoding: screenEncoding(), ...picturePublish }
        : { source: Track.Source.ScreenShareAudio, ...soundPublish })
    }
    if (soundOff) screenTracks = screenTracks.filter((t) => t !== soundOff)
  } catch {
    await stopScreen()
    return 'failed'
  }
  tracks.find((t) => t.kind === Track.Kind.Video)?.mediaStreamTrack.addEventListener('ended', () => void useVoiceStore.getState().stopSharing())
  useVoiceStore.setState({ shareSoundHeld: !!heldSound })
  tellSound()
  syncVideo()
  return 'ok'
}

/**
 * Shares a capture device (0.10.2): a capture card or a camera, as a screen share rather than as your camera, so it
 * takes a share's place, goes out at the call's screen step and is watched by choice. `video` and `sound` are the
 * dialog's own tracks (the device is opened once: what was previewed goes live); from here on they're this
 * function's, stopped on any answer but 'ok'. `name` is what the others are told (the device's name).
 *
 * Its sound is never held back as a screen's is on Windows 10 (heldSound): that's the computer's own sound, which
 * carries the call; a capture device's is the console's, which never does (echo: false). No `audioPreset`: the
 * sound goes out at a share's sound bitrate (LiveKit's music preset, 48 kbps, which the server's meter judges a
 * share's sound by), in stereo when the device gives two channels.
 */
export async function shareCapture(video: MediaStreamTrack, sound: MediaStreamTrack | null, name: string, claim: Claim): Promise<'ok' | 'taken' | 'failed' | 'too-big'> {
  const r = room
  if (!r || screenTracks.length || capturing || video.readyState !== 'live') { video.stop(); sound?.stop(); return 'failed' }
  capturing = true
  try {
    // A game's picture: smooth motion over sharp still detail (a screen's is 'detail')
    video.contentHint = 'motion'
    const picture = new LocalVideoTrack(video, undefined, true)
    const voice = sound && sound.readyState === 'live' ? new LocalAudioTrack(sound, undefined, true) : null
    if (sound && !voice) sound.stop()
    const tracks: LocalTrack[] = voice ? [picture, voice] : [picture]
    const stopAll = () => { tracks.forEach((t) => t.stop()); forgetSound() }
    // Its sound is the device's own input (Sound from lists it with the others); no screen's sound to go back to
    screenOwn = null
    screenOwnEcho = false
    soundFrom = (voice && voice.mediaStreamTrack.getSettings().deviceId) || 'none'
    // Stereo when the device gives two channels: livekit-client 2.22.3 never finds that out itself (its publish defaults
    // say forceStereo: false, which wins over the track's channel count); stereo also turns its DTX and RED off, so the
    // sound goes out at the music preset's 48 kbps rather than about twice that with RED's copies
    const stereo = (voice?.mediaStreamTrack.getSettings().channelCount ?? 1) >= 2
    await scaleToStep(video)
    // Frames kept over size when the network is short (LiveKit keeps a share's size): a game is followed by its motion
    const result = await goOut(r, tracks, { name, echo: false }, claim, stopAll, 'capture', { degradationPreference: 'maintain-framerate' },
      stereo ? { forceStereo: true, dtx: false, red: false } : {})
    // Its sound unplugged or taken by another app on its own: the sound goes, the picture carries on
    if (result === 'ok' && voice) voice.mediaStreamTrack.addEventListener('ended', () => dropShareSound(r, voice))
    return result
  } finally {
    capturing = false
  }
}

/**
 * A capture device bigger than the call's screen step, scaled to the step's size at its own shape before it goes out
 * (the share's own check after this finds it within). Asked as an ideal as well as a limit: with a limit alone,
 * Chromium takes the device's nearest small mode (a 1080p card at a 360p step sent 320×240, a 4:3 one at 720p
 * 640×480), where scaling gives 640×360 and 960×720.
 */
async function scaleToStep(video: MediaStreamTrack) {
  for (let i = 0; i < 30 && !video.getSettings().width; i++) await new Promise((done) => setTimeout(done, 100))
  const { width = 0, height = 0 } = video.getSettings()
  const size = fitWithin(width, height, quality.screen)
  if (!size) return
  await video.applyConstraints({ ...video.getConstraints(), width: { ideal: size.width, max: size.width }, height: { ideal: size.height, max: size.height }, resizeMode: 'crop-and-scale' } as MediaTrackConstraints).catch(() => {})
}

/**
 * A share's sound that ended by itself (its device unplugged): dropped from the share, the picture kept, and "Sound
 * from" then says No sound. In turn with the switches (inTurn), so one that ends while it's going out is still dropped.
 */
function dropShareSound(r: Room, sound: LocalTrack) {
  void inTurn(async () => dropShareSoundNow(r, sound))
}
function dropShareSoundNow(r: Room, sound: LocalTrack) {
  if (soundOff === sound) { soundOff = null; sound.stop() }
  else if (screenTracks.includes(sound)) {
    screenTracks = screenTracks.filter((t) => t !== sound)
    sound.stop()
    // (LiveKit unpublishes a share's ended track itself; this makes sure of it)
    if (room === r) void r.localParticipant.unpublishTrack(sound).catch(() => {})
  } else if (sound === screenOwn) {
    // The screen's own sound, set aside while an input is the share's sound: no longer offered (0.10.2, the helper's)
    screenOwn = null
    sound.stop()
    // Ended while the share was still claiming its place (`''`, the screen's own, not yet settled): no sound now
    if (soundFrom === '') soundFrom = 'none'
    tellSound()
    return
  } else return
  if (sound === screenOwn) screenOwn = null
  soundFrom = 'none'
  tellSound()
  syncVideo()
}

/**
 * The desktop app's helper sound ended by itself mid-share (0.10.2, Windows 10: it stopped twice, its sound device
 * went, or another share took it): the share's sound goes, the picture carries on, and the person sharing is told.
 * Only for the share it belongs to (`id`).
 */
export function appSoundEnded(id: number) {
  if (!appSound || appSound.id !== id) return
  const r = room
  const serial = shareSerial
  closeAppSound()
  useVoiceStore.setState({ mediaProblem: { kind: 'share-sound-stopped' } })
  if (!r) return
  // Whatever stands for it when its turn comes (a moderator's off, or a copy of it, may have taken its place)
  void inTurn(async () => { if (room === r && serial === shareSerial && screenOwn) dropShareSoundNow(r, screenOwn) })
}

/**
 * A capture device that was your camera in this call, asked again at the call's screen step once the camera has let go
 * of it (0.10.2). A browser opens a device once per page, so while the camera held it the share was given the camera's
 * size (1280×720 at a 720p camera step, 640×480 at 360p) where the step is 1080p. Asked as the dialog asks (the step's
 * height, no less than 720, and frame rate as ideals, at the device's own shape: no width, which would crop a 4:3-only
 * device to 16:9 or an ultrawide one's sides), with no limit (one turns Chromium to the device's nearest small mode,
 * 4:3 at 360p); then scaled to the step as before it goes out, and goOut holds it there. A device that can't is left as
 * it was: the share goes out smaller rather than not at all.
 */
export async function askAtStep(video: MediaStreamTrack) {
  if (video.readyState !== 'live') return
  const step = quality.screen
  await video.applyConstraints({ height: { ideal: Math.max(step.height, 720) }, frameRate: { ideal: step.fps }, resizeMode: 'crop-and-scale' } as MediaTrackConstraints).catch(() => {})
  await scaleToStep(video)
}

/** The device your camera in this call is ('' when it's off), and your microphone's. */
export const cameraDevice = () => room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track?.mediaStreamTrack.getSettings().deviceId ?? ''
export const micDevice = () => (micTrack ? rawMic(micTrack).getSettings().deviceId ?? '' : '')
/** The call's screen step: what a capture device is opened at. */
export const screenStepNow = () => quality.screen

// A share's sound that was captured and held back (Windows 10, in a browser)
let heldSound: LocalTrack | null = null
// Your share's sound while a moderator has it turned off: kept, so it comes back when they allow it
let soundOff: LocalTrack | null = null
// The shared screen's own sound, for the whole share (0.10.2, Sound from): out, held back (Windows 10), or set aside
// while the share's sound comes from an input, so it can be chosen again without sharing again; stopped with the
// share. Null for a capture device's share, and for a screen shared without its sound.
let screenOwn: LocalTrack | null = null
// It has the call in it (Windows 10): what the channel is told while it's the share's sound
let screenOwnEcho = false
// How it's published: as Chromium gives it ({}), or in stereo as an input is (the app's Windows 10 helper, 0.10.2)
let screenOwnPublish: TrackPublishOptions = {}
const STEREO: TrackPublishOptions = { forceStereo: true, dtx: false, red: false }
// The app's helper sound behind it (0.10.2, Windows 10): its worklet, its port and the helper, closed with the share
let appSound: AppSound | null = null
function closeAppSound() {
  appSound?.close()
  appSound = null
}
// Where the share's sound comes from now: '' the screen's own, 'none', or an input's deviceId
let soundFrom = ''
// Which share this is: a switch that outlives its share changes nothing
let shareSerial = 0
// The share's sound changes one at a time (a switch, a moderator's Allow, an unplugged input), so two are never out
let soundTurn: Promise<unknown> = Promise.resolve()
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const run = soundTurn.then(change)
  soundTurn = run.catch(() => {})
  return run
}
// What "Sound from" shows: where it comes from now, that input's name, and whether the screen's own sound is there
function tellSound() {
  const input = soundFrom && soundFrom !== 'none' ? [...screenTracks, soundOff].find((t) => t?.kind === Track.Kind.Audio && t !== screenOwn) : undefined
  useVoiceStore.setState({ shareSound: { from: soundFrom, label: input?.mediaStreamTrack.label ?? '', screen: !!screenOwn } })
}
function forgetSound() {
  screenOwn = null
  screenOwnEcho = false
  screenOwnPublish = {}
  soundFrom = ''
  useVoiceStore.setState({ shareSound: null })
}
// Publish options for a share's sound from an input, as a capture device's (S1): stereo when it gives two channels,
// which needs forceStereo (and DTX and RED off) in livekit-client 2.22.3; no audioPreset, so the meter's judgement holds
const soundPublishOf = (track: MediaStreamTrack): TrackPublishOptions =>
  ((track.getSettings().channelCount ?? 1) >= 2 ? STEREO : {})

/** An input opened as a share's sound (Sound from), as it is: no processing. Its unplugging drops it from the share. */
async function openInput(r: Room, deviceId: string) {
  let raw: MediaStreamTrack | undefined
  try {
    raw = (await navigator.mediaDevices.getUserMedia({ audio: captureSound(deviceId) })).getAudioTracks()[0]
  } catch {
    return null
  }
  if (!raw) return null
  const track = new LocalAudioTrack(raw, undefined, true)
  raw.addEventListener('ended', () => dropShareSound(r, track))
  return { track, publish: soundPublishOf(raw), from: raw.getSettings().deviceId || deviceId }
}

/** The input a share's sound was last taken from (Sound from), opened for the next screen share if it's listed now and isn't the call's microphone. */
async function rememberedInput(r: Room) {
  const want = useVoiceSettings.getState().shareSoundFrom
  if (!want) return null
  const inputs = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audioinput')
  if (!inputs.some((d) => d.deviceId === want) || refusedSound(want, inputs, callMic())) return null
  return openInput(r, want)
}

// The call's microphone, as the device it was opened on ('default' when it follows the system's)
const callMic = () => micDevice() || useVoiceSettings.getState().microphone

/**
 * The call's microphone changed to the input your share's sound comes from (Sound from, or a capture device's own
 * sound): the share's sound goes (No sound, as the control then says), or the others would hear your voice twice. What
 * was remembered for the next share stays; that share leaves the input out while it's the call's microphone.
 */
async function micLeavesShare() {
  if (!screenTracks.length || !soundFrom || soundFrom === 'none') return
  const inputs = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audioinput')
  if (refusedSound(soundFrom, inputs, callMic())) void setShareSound('none')
}

/**
 * Where your share's sound comes from (0.10.2, "Sound from"): the shared screen's own sound, an input (a second
 * microphone, a capture card's sound, a virtual cable carrying one program), or none. The old sound is unpublished and
 * the new one published (not replaceTrack: stereo, DTX and RED are fixed when a track is published), so there's about a
 * second without sound, and the page never has two out (nor is a watcher sent two). The screen's own sound is set
 * aside, not stopped; an input that's replaced is stopped. While a moderator has your share's sound off, only the sound
 * waiting for their Allow changes. The call's microphone is refused ('refused'): it would send your voice twice.
 */
export function setShareSound(source: 'screen' | 'none' | { deviceId: string }): Promise<'ok' | 'failed' | 'refused'> {
  const r = room
  const serial = shareSerial
  const current = () => room === r && serial === shareSerial && screenTracks.length > 0
  if (!r || !current()) return Promise.resolve('failed')
  return inTurn(async () => {
    if (!current()) return 'failed'
    let next: LocalTrack | null = null
    let publish: TrackPublishOptions = {}
    let from = 'none'
    if (source === 'screen') {
      if (!screenOwn) return 'failed'
      next = screenOwn
      from = ''
    } else if (source !== 'none') {
      const inputs = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audioinput')
      if (refusedSound(source.deviceId, inputs, callMic())) return 'refused'
      if (source.deviceId === soundFrom) return 'ok'
      const input = await openInput(r, source.deviceId)
      if (!input) return 'failed'
      if (!current()) { input.track.stop(); return 'failed' }
      ;({ track: next, publish, from } = input)
    }
    const old = screenTracks.find((t) => t.kind === Track.Kind.Audio) ?? soundOff
    if (old === next && next) return 'ok'
    // The old sound out: set aside if it's the screen's own, else stopped
    if (old) {
      if (soundOff === old) soundOff = null
      else {
        screenTracks = screenTracks.filter((t) => t !== old)
        await r.localParticipant.unpublishTrack(old, false).catch(() => {})
        // LiveKit's room lets go of it a moment after the page has (its list showed both for one 100-ms look in 20
        // switches without this): a quarter of a second more of the gap makes that rarer there. Not a promise about
        // LiveKit's list under load, and nothing counts a person's share sounds in it; the page and the watcher have one
        await new Promise((done) => setTimeout(done, 250))
      }
      if (old !== screenOwn) old.stop()
    }
    // A sound held back on Windows 10 is set aside too (it's the screen's own): nothing is offered any more
    heldSound = null
    useVoiceStore.setState({ shareSoundHeld: false })
    soundFrom = from
    shareSoundPublish = next === screenOwn ? screenOwnPublish : publish
    if (next && !(await putOut(r, next, current))) {
      if (current()) { soundFrom = 'none'; tellSound() }
      return 'failed'
    }
    tellSound()
    syncVideo()
    return 'ok'
  })
}

/**
 * A share's sound out into the call, or waiting while a moderator has share sound off (their Allow sends it); false when
 * it couldn't go out (and it's stopped, unless it's the screen's own). Published as a moderator turns share sound off,
 * LiveKit doesn't answer (the page gives up after 10 s) and then never answers for that track again: the sound is
 * kept as a copy of itself (its own id), which waits for their Allow, or is tried once more when it's still allowed.
 */
async function putOut(r: Room, sound: LocalTrack, still: () => boolean): Promise<boolean> {
  let track = sound
  for (let tries = 0; tries < 2 && still(); tries++) {
    if (!allowed(r, SOURCE.screenSound)) { soundOff = track; return true }
    try {
      await r.localParticipant.publishTrack(track, { source: Track.Source.ScreenShareAudio, ...shareSoundPublish })
    } catch {
      // The moderator's change may reach this page a moment after LiveKit acted on it
      for (let i = 0; i < 15 && still() && allowed(r, SOURCE.screenSound); i++) await new Promise((done) => setTimeout(done, 100))
      track = copyOf(r, track)
      continue
    }
    if (!still()) { void r.localParticipant.unpublishTrack(track, false).catch(() => {}); break }
    // Turned off by a moderator while it was going out: taken back, and it waits
    if (!allowed(r, SOURCE.screenSound)) {
      await r.localParticipant.unpublishTrack(track, false).catch(() => {})
      soundOff = track
    } else screenTracks = [...screenTracks, track]
    return true
  }
  if (still() && !allowed(r, SOURCE.screenSound)) { soundOff = track; return true }
  if (track !== screenOwn) track.stop()
  return false
}

/** A share's sound as a new track of the same source (a clone, so the device stays open), the old one stopped. */
function copyOf(r: Room, sound: LocalTrack): LocalTrack {
  const copy = new LocalAudioTrack(sound.mediaStreamTrack.clone(), undefined, true)
  copy.mediaStreamTrack.addEventListener('ended', () => dropShareSound(r, copy))
  if (sound === screenOwn) screenOwn = copy
  sound.stop()
  return copy
}

/** Whether what the channel should be told now is that your share's sound has the call in it (Windows 10's own sound). */
export const shareEchoNow = () => !!screenOwn && screenOwnEcho && soundFrom === ''

/** A moderator turned your share's sound off or allowed it again: the picture carries on either way. */
function applyShareSound(r: Room) {
  if (!screenTracks.length) return
  const sound = screenTracks.find((t) => t.kind === Track.Kind.Audio)
  if (!allowed(r, SOURCE.screenSound) && sound) {
    soundOff = sound
    screenTracks = screenTracks.filter((t) => t !== sound)
    // Not stopped: it goes out again when a moderator allows it.
    void r.localParticipant.unpublishTrack(sound, false).catch(() => {})
  } else if (allowed(r, SOURCE.screenSound) && soundOff) {
    // In turn with Sound from's switches: whichever sound is waiting when its turn comes is the one that goes out
    const serial = shareSerial
    void inTurn(async () => {
      const back = soundOff
      if (!back || room !== r || serial !== shareSerial || !allowed(r, SOURCE.screenSound)) return
      soundOff = null
      const still = () => room === r && serial === shareSerial && screenTracks.length > 0
      if (!(await putOut(r, back, still)) && still()) { soundFrom = 'none'; tellSound(); syncVideo() }
    })
  }
}

/** Whether this is Windows 10, as far as a browser will say (its hint of the Windows version: 13 and up is Windows 11). */
async function onWindows10() {
  const ua = (navigator as Navigator & { userAgentData?: { platform?: string; getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> } }).userAgentData
  if (ua?.platform !== 'Windows' || !ua.getHighEntropyValues) return false
  try {
    const major = Number((await ua.getHighEntropyValues(['platformVersion'])).platformVersion?.split('.')[0])
    return major > 0 && major < 13
  } catch {
    return false
  }
}

/** Sends the share's held-back sound after all (the person sharing chose to, knowing people will hear themselves). */
export async function shareHeldSound() {
  if (!room || !heldSound || !screenTracks.length) return false
  return (await setShareSound('screen')) === 'ok'
}

/** Stops your screen share (the store also gives back its place). */
export async function stopScreen() {
  const r = room
  const tracks = screenTracks
  screenTracks = []
  heldSound?.stop()
  heldSound = null
  soundOff?.stop()
  soundOff = null
  screenOwn?.stop()
  closeAppSound()
  forgetSound()
  shareSerial++
  // What was said about the helper's sound belonged to this share
  const said = useVoiceStore.getState().mediaProblem?.kind
  if (said === 'share-no-sound' || said === 'share-sound-stopped') useVoiceStore.setState({ mediaProblem: null })
  for (const t of tracks) {
    if (r) await r.localParticipant.unpublishTrack(t).catch(() => {})
    t.stop()
  }
  useVoiceStore.setState({ shareSoundHeld: false })
  syncVideo()
}

/**
 * Your own glow (3.8), straight from your microphone: the server's list of
 * who is talking lags about half a second. Lit only while what you say is
 * being sent: not muted, push to talk held, above your sensitivity (or a
 * quiet default), with a short hold so it doesn't flicker between words.
 */
let meter: { stop: () => void } | null = null
function startMeter(identity: string) {
  meter?.stop()
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  const samples = new Float32Array(analyser.fftSize)
  let source: MediaStreamAudioSourceNode | null = null
  let trackId = ''
  let openUntil = 0
  let shown = false
  const quiet = watchQuiet(context)
  const timer = setInterval(() => {
    // A new device or a republished microphone is a new track.
    const track = micTrack?.mediaStreamTrack
    if (track && track.id !== trackId) {
      source?.disconnect()
      source = context.createMediaStreamSource(new MediaStream([track]))
      source.connect(analyser)
      trackId = track.id
    }
    if (source && micOpen()) {
      analyser.getFloatTimeDomainData(samples)
      const s = useVoiceSettings.getState()
      const threshold = s.mode !== 'voiceActivity' ? QUIET : s.autoSensitivity ? autoBar : s.sensitivity
      if (levelOf(samples) >= threshold) openUntil = Date.now() + 300
    } else {
      openUntil = 0
    }
    const talking = Date.now() < openUntil
    if (talking !== shown) {
      shown = talking
      useVoiceStore.setState((st) => ({ speaking: { ...st.speaking, [identity]: talking } }))
    }
    quiet.look()
  }, 50)
  meter = { stop: () => { clearInterval(timer); source?.disconnect(); quiet.stop(); void context.close() } }
}

/**
 * A microphone that hears nothing at all (0.9.15). A headset's own mute
 * button, or the system's, can leave the microphone open and sending
 * digital silence: the browser doesn't call that a mute, so the keeper above
 * can't see it, and the call looked fine while nobody heard you. After about
 * twenty seconds of it while you're unmuted, the call says so, quietly, and
 * once aloud; it goes as soon as a sound arrives or you mute, and once
 * dismissed it stays away for the call. Measured on the microphone itself,
 * not the gate's output, so push to talk and voice activity don't matter
 * (with push to talk the browser gives nothing while the key is up: those
 * moments don't count either way). Never in Listen only or a stage's
 * audience (no microphone), nor while deafened.
 */
// Quieter than this, RMS, is a dead input: digital silence, or a muted device's floor. One step of 16-bit sound, as
// noise, is about −95 dBFS, so any microphone that hears anything is louder; a quiet room through a headset is about −60
// to −75, and the browser's noise suppression took about 6 dB off white noise in Chromium (measured 2026-10-16:
// −90 dBFS in, −95 out). A quiet room never counts, only a microphone that gives nothing.
const DEAD_INPUT_DBFS = -100
const QUIET_FOR_MS = 20000
const setMicQuiet = (micQuiet: boolean) => useVoiceStore.setState((s) => ({ connection: s.connection && { ...s.connection, micQuiet } }))
function watchQuiet(context: AudioContext) {
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  const samples = new Float32Array(analyser.fftSize)
  let source: MediaStreamAudioSourceNode | null = null
  let trackId = ''
  let quietFor = 0
  let lastLook = Date.now()
  return {
    look() {
      const now = Date.now()
      // A tab that isn't in front looks once a second at most: a longer gap counts as a second
      const since = Math.min(now - lastLook, 1000)
      lastLook = now
      const raw = micTrack ? rawMic(micTrack) : null
      if (raw && raw.id !== trackId) {
        source?.disconnect()
        source = context.createMediaStreamSource(new MediaStream([raw]))
        source.connect(analyser)
        trackId = raw.id
        quietFor = 0
      }
      const { muted, deafened, connection } = useVoiceStore.getState()
      if (!connection) return
      // Muted, deafened, the microphone lost (the keeper says that), or a moderator's mute: nothing to say, and the count starts again
      if (connection.status !== 'connected' || !connection.hasMic || connection.micLost || muted || deafened || !room || !allowed(room, SOURCE.microphone)) {
        quietFor = 0
        if (connection.micQuiet) setMicQuiet(false)
        return
      }
      // Nothing to hear for now (push to talk with the key up, a closed microphone, sound not allowed to start yet): wait
      if (!source || !raw || raw.readyState !== 'live' || !raw.enabled || context.state !== 'running') return
      analyser.getFloatTimeDomainData(samples)
      if (dbfsOf(samples) > DEAD_INPUT_DBFS) {
        quietFor = 0
        if (connection.micQuiet) setMicQuiet(false)
      } else if ((quietFor += since) >= QUIET_FOR_MS && !connection.micQuiet && !connection.quietDismissed) {
        setMicQuiet(true)
        say(i18n.t(MIC_QUIET_WORDS))
      }
    },
    stop() { source?.disconnect() },
  }
}

/**
 * A weak connection, as this browser measures it (0.9.16). LiveKit's own mark
 * (ConnectionQualityChanged) stayed Good with a tenth of everything you send
 * and receive lost (the bad-network suite, test/calls), while the picture
 * stuttered, at times at half its frames a second, so the call said nothing. Every two seconds:
 * the share of voice packets lost on their way to you (each voice you hear)
 * and on their way from you (LiveKit's reports on your microphone, as running
 * totals: a delayed network reorders packets, and a report's own fraction for
 * its moment counts those as lost), the worse of the two. Weak from 8% lost,
 * and fine again under 4%, so it doesn't flicker; a network that loses a
 * packet in a hundred, or one in twenty, or only delays them, never shows it.
 * Only the voices that spoke last are asked (at most LOSS_VOICES, by
 * LiveKit's lastSpokeAt), so a large call costs what a small one does: a few
 * statistics calls every two seconds; a quiet voice sends too little to
 * measure anyway. The same reports give a call report (0.9.16, lib/callDiagnostic)
 * what it keeps: how the call connected (the selected candidate pair: direct or
 * relayed, UDP, TCP or TLS), the round trip, the jitter of what you hear, the
 * codec and the microphone's name.
 */
const LOSS_WEAK = 0.08
const LOSS_FINE = 0.04
const LOSS_VOICES = 4
// LiveKit says Poor or Lost; the measured loss says weak: the call shows Weak connection while either does
let poorQuality = false
let lossy = false
let lossTimer: ReturnType<typeof setInterval> | null = null
type Count = { lost: number; got: number }
type Stat = { type: string; id: string; packetsLost?: number; packetsReceived?: number; packetsSent?: number; jitter?: number; codecId?: string; mimeType?: string
  selectedCandidatePairId?: string; selected?: boolean; nominated?: boolean; state?: string; localCandidateId?: string; currentRoundTripTime?: number
  candidateType?: string; protocol?: string; relayProtocol?: string; roundTripTime?: number }
/** How a report's connection goes (its selected candidate pair), its round trip (s), and its codec, where it says. */
function pathOf(report: RTCStatsReport | undefined) {
  if (!report) return null
  const all = [...(report.values() as IterableIterator<Stat>)]
  const transport = all.find((s) => s.type === 'transport' && s.selectedCandidatePairId)
  const pair = (transport && report.get(transport.selectedCandidatePairId!) as Stat | undefined)
    ?? all.find((s) => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')))
  const local = pair?.localCandidateId ? report.get(pair.localCandidateId) as Stat | undefined : undefined
  const relayed = local?.candidateType ? local.candidateType === 'relay' : null
  const via = (relayed ? local?.relayProtocol ?? local?.protocol : local?.protocol)?.toLowerCase()
  const rtp = all.find((s) => (s.type === 'outbound-rtp' || s.type === 'inbound-rtp') && s.codecId)
  const codec = rtp?.codecId ? (report.get(rtp.codecId) as Stat | undefined)?.mimeType?.replace(/^audio\//i, '').toLowerCase() : undefined
  return {
    path: { relayed, protocol: via === 'udp' || via === 'tcp' || via === 'tls' ? via : null } as const,
    rtt: typeof pair?.currentRoundTripTime === 'number' ? pair.currentRoundTripTime : undefined,
    codec,
  }
}
function watchLoss(r: Room, changed: () => void) {
  let last = new Map<string, Count>()
  lossTimer = setInterval(() => void (async () => {
    const now = new Map<string, Count>()
    let jitter: number | null = null
    let heard: ReturnType<typeof pathOf> = null
    const recent = [...r.remoteParticipants.values()].sort((a, b) => (b.lastSpokeAt?.getTime() ?? 0) - (a.lastSpokeAt?.getTime() ?? 0)).slice(0, LOSS_VOICES)
    for (const p of recent) {
      const pub = p.getTrackPublication(Track.Source.Microphone)
      if (!pub?.isSubscribed || !pub.track) continue
      const report = await pub.track.getRTCStatsReport().catch(() => undefined)
      report?.forEach((s: Stat) => {
        if (s.type !== 'inbound-rtp') return
        now.set(`${p.identity}:${s.id}`, { lost: s.packetsLost ?? 0, got: s.packetsReceived ?? 0 })
        if (typeof s.jitter === 'number') jitter = Math.max(jitter ?? 0, s.jitter * 1000)
      })
      heard ??= pathOf(report)
    }
    // Yours: what LiveKit says it lost of what you sent (while you're unmuted: muted, you send nothing to count).
    // Muted, your microphone's report still says how the call connects, for a call report.
    const report = micTrack ? await micTrack.getRTCStatsReport().catch(() => undefined) : undefined
    const mine = micTrack && !micTrack.isMuted ? report : undefined
    let sent = 0, lostOfMine = -1, rttOfMine: number | undefined
    mine?.forEach((s: Stat) => {
      if (s.type === 'outbound-rtp') sent += s.packetsSent ?? 0
      if (s.type === 'remote-inbound-rtp' && typeof s.packetsLost === 'number') lostOfMine = Math.max(0, lostOfMine) + s.packetsLost
      if (s.type === 'remote-inbound-rtp' && typeof s.roundTripTime === 'number') rttOfMine = s.roundTripTime
    })
    if (lostOfMine >= 0) now.set('mine', { lost: lostOfMine, got: sent - lostOfMine })
    let down = 0, up = 0, downSaid = false, upSaid = false
    for (const [id, n] of now) {
      const was = last.get(id)
      if (!was) continue
      const lost = n.lost - was.lost, got = n.got - was.got
      // Too few packets to say (a voice that went quiet sends almost nothing)
      if (got + lost < 25) continue
      if (id === 'mine') { up = Math.max(0, lost) / (got + lost); upSaid = true }
      else { down = Math.max(down, Math.max(0, lost) / (got + lost)); downSaid = true }
    }
    last = now
    // For a call report: what was measured this time, and how the call connects
    const sending = pathOf(report)
    const rtt = sending?.rtt ?? rttOfMine ?? heard?.rtt
    callSample({
      down: downSaid ? down : null, up: upSaid ? up : null, rtt: typeof rtt === 'number' ? rtt * 1000 : null, jitter,
      path: sending?.path.relayed != null ? sending.path : heard?.path, codec: sending?.codec ?? heard?.codec,
      // The microphone itself (behind the noise gate, the track sent is the gate's): named from its device at the report
      microphone: micTrack ? { id: micTrack.getSourceTrackSettings().deviceId ?? '', label: micTrack.getProcessor() ? '' : micTrack.mediaStreamTrack.label } : null,
      others: r.remoteParticipants.size,
    })
    const worst = Math.max(down, up)
    // Development only: the call tests read what was measured
    if (import.meta.env.DEV) (window as unknown as { slandrLoss?: { down: number; up: number } }).slandrLoss = { down, up }
    if (room !== r) return
    const next = lossy ? worst >= LOSS_FINE : worst >= LOSS_WEAK
    if (next !== lossy) { lossy = next; changed() }
  })(), 2000)
}

/**
 * When LiveKit can't bring a call back by itself (0.9.16). It tries for about
 * forty seconds after a drop and then gives up (the call ended: "Lost the
 * connection to voice"), and in Firefox a camera's sender could stay at
 * Reconnecting… for good after a 30 s cut, missing from everyone's list (the
 * reconnect suite, test/calls). Either way the call is started over: this
 * room let go, and the voice store joins the channel again with a fresh token
 * (rejoin), saying Reconnecting… meanwhile, with mute, deafen and the camera
 * as they were, unless another tab or device of yours has asked to join since
 * (then it ends here: you joined from somewhere else).
 */
const STUCK_MS = 30000
let stuckTimer: ReturnType<typeof setTimeout> | null = null
function stuckDone() {
  if (stuckTimer) clearTimeout(stuckTimer)
  stuckTimer = null
}
function watchStuck(r: Room) {
  stuckDone()
  stuckTimer = setTimeout(() => {
    stuckTimer = null
    if (room === r && useVoiceStore.getState().connection?.status === 'reconnecting') startOver(r, 'still reconnecting') // i18n-english: the call's log
  }, STUCK_MS)
}
function startOver(r: Room, why: string, onlyIfMine = false) {
  // Development only: the call tests' logs say why a call started over
  if (import.meta.env.DEV) console.warn(`voice: starting the call over (${why})`)
  callStartingOver(why)
  const camera = !!r.localParticipant.getTrackPublication(Track.Source.Camera)
  const sharing = screenTracks.length > 0
  const capture = sharing && screenKind === 'capture'
  cleanUp()
  // Its own Disconnected finds room changed and says nothing
  void r.disconnect()
  void useVoiceStore.getState().rejoin({ camera, sharing, capture, onlyIfMine })
}

function cleanUp() {
  stuckDone()
  meter?.stop()
  meter = null
  if (lossTimer) clearInterval(lossTimer)
  lossTimer = null
  poorQuality = lossy = false
  if (keepTimer) clearTimeout(keepTimer)
  keepTimer = null
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onBlur)
  micTrack?.stop()
  micTrack = null
  for (const t of screenTracks) t.stop()
  screenTracks = []
  heldSound?.stop()
  heldSound = null
  soundOff?.stop()
  soundOff = null
  screenOwn?.stop()
  closeAppSound()
  forgetSound()
  shareSerial++
  room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track?.stop()
  room = null
  watching = null
  useVoiceStore.setState({ tracks: {}, camera: false, sharing: false, shareKind: null, watching: null, watchers: [], shareSoundHeld: false })
  document.getElementById('voice-audio')?.replaceChildren()
}

/** The address a security policy violation was about, as a host ('' if it isn't one). */
function hostOf(address: string) {
  try { return new URL(address).host } catch { return '' }
}

/**
 * Connects to a voice channel's room with a token from the server. Asks for
 * the microphone first when you can speak, so a "no" shows before anything
 * connects (3.10). Resolves once connected, or with what went wrong:
 * 'outdated' when this page's security policy refused LiveKit's address,
 * which is a page opened before voice moved to a LiveKit elsewhere (0.9.4).
 * `again`: joining again after the call dropped (rejoin in the voice store):
 * the call keeps saying Reconnecting… until it's back.
 */
export async function connect(channelId: string, grant: VoiceTokenResponse, options: { listenOnly?: boolean; again?: boolean; mustSeal?: boolean }): Promise<'connected' | 'blocked' | 'failed' | 'outdated' | 'cancelled' | 'plain-offered'> {
  const store = useVoiceStore
  const stillWanted = () => store.getState().connection?.channelId === channelId
  // (0.10.0 E3-4 fix round 5, Codex's round 6: the send gate said this conversation's call is encrypted: nothing is made,
  // no microphone opened, nothing published. Encrypted calls aren't in this version (1.0.0), so no grant can carry one)
  if (options.mustSeal) return 'plain-offered'

  let track: LocalAudioTrack | null = null
  // A microphone that's there but wouldn't open (another app has it, a headset changing modes): joined without it, and asked for again.
  let lost = false
  if (grant.canSpeak && !options.listenOnly) {
    if (!options.again) store.setState((s) => ({ connection: s.connection && { ...s.connection, status: 'asking' } }))
    try {
      track = await createLocalAudioTrack(micOptions())
      micChoice = micChoiceOf()
      watchMic(track)
    } catch (err) {
      const name = (err as Error).name
      if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked'
      // No microphone at all: join to listen.
      track = null
      lost = name !== 'NotFoundError' && name !== 'OverconstrainedError'
    }
    if (!stillWanted()) { track?.stop(); return 'cancelled' }
  }

  const speaker = useVoiceSettings.getState().speaker
  // Video (0.5.0): cameras and screens at the quality the instance set
  // (0.9.0; 720p and 1080p30 unless changed), in layers (simulcast) so each
  // person gets what their connection and the size on their screen need
  // (adaptive stream), and nothing nobody watches is sent (dynacast).
  if (grant.video) quality = grant.video
  if (grant.voice) voiceQuality = grant.voice
  const next = new Room({
    webAudioMix: true, adaptiveStream: true, dynacast: true, disconnectOnPageLeave: true,
    videoCaptureDefaults: { resolution: cameraResolution() },
    publishDefaults: { simulcast: true, videoEncoding: cameraEncoding(), screenShareEncoding: screenEncoding() },
    ...(speaker && { audioOutput: { deviceId: speaker } }),
  })
  room = next
  let joined = false
  micTrack = track
  // Development only: the browser tests look at LiveKit's view of the call.
  if (import.meta.env.DEV) (window as unknown as { slandrRoom?: Room }).slandrRoom = next
  store.setState((s) => ({ connection: s.connection && { ...s.connection, ...(!options.again && { status: 'connecting' as const }), hasMic: !!track || lost, micLost: lost ? 'closed' : false }, speaking: {} }))

  const update = (change: Partial<NonNullable<ReturnType<typeof store.getState>['connection']>>) => {
    if (room === next) store.setState((s) => ({ connection: s.connection && { ...s.connection, ...change } }))
  }
  next
    .on(RoomEvent.TrackSubscribed, (remote: RemoteTrack, _pub, participant: RemoteParticipant) => {
      if (remote.kind !== Track.Kind.Audio) return syncVideoSoon()
      audioBox().appendChild(remote.attach())
      setVolumes(participant)
    })
    // Nothing is taken up on its own (autoSubscribe is off): each track as it's published, by what it is.
    // A share's sound published again (Sound from, or a moderator's Allow, 0.10.2) is said too: its volume control comes back
    .on(RoomEvent.TrackPublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => { take(publication, participant); syncVideoSoon() })
    .on(RoomEvent.TrackUnsubscribed, (remote: RemoteTrack) => {
      if (remote.kind === Track.Kind.Audio) remote.detach().forEach((el) => el.remove())
      else syncVideoSoon()
    })
    .on(RoomEvent.TrackUnpublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
      // The share you were watching ended: you're watching nobody's.
      if (participant.identity === watching && publication.source === Track.Source.ScreenShare) useVoiceStore.getState().watchEnded()
      syncVideoSoon()
    })
    .on(RoomEvent.TrackMuted, syncVideoSoon)
    .on(RoomEvent.TrackUnmuted, syncVideoSoon)
    .on(RoomEvent.LocalTrackPublished, syncVideoSoon)
    .on(RoomEvent.LocalTrackUnpublished, syncVideoSoon)
    .on(RoomEvent.ParticipantDisconnected, syncVideoSoon)
    // Everyone else's glow comes from the server; yours from startMeter.
    .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      const me = next.localParticipant.identity
      store.setState((st) => ({
        speaking: { ...Object.fromEntries(speakers.filter((p) => p.identity !== me).map((p) => [p.identity, true])), [me]: !!st.speaking[me] },
      }))
    })
    .on(RoomEvent.ParticipantConnected, () => voiceSounds.join())
    .on(RoomEvent.ParticipantDisconnected, () => voiceSounds.leave())
    .on(RoomEvent.ConnectionQualityChanged, (quality: ConnectionQuality, participant: Participant) => {
      if (participant !== next.localParticipant) return
      poorQuality = quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost
      update({ weak: poorQuality || lossy })
    })
    .on(RoomEvent.Reconnecting, () => { update({ status: 'reconnecting' }); watchStuck(next) })
    .on(RoomEvent.Reconnected, () => { stuckDone(); update({ status: 'connected' }); tellServer() })
    .on(RoomEvent.AudioPlaybackStatusChanged, () => store.setState({ audioBlocked: !next.canPlaybackAudio }))
    // A moderator moved you (3.11): the same call, another channel.
    .on(RoomEvent.Moved, (roomName: string) => { update({ channelId: roomName }); tellServer() })
    // What you may send changed. A moderator's mute was lifted: LiveKit let
    // go of your microphone when it took it away, so publish a fresh one. A
    // moderator stopped your video or screen share (3.45), or your roles lost
    // Video: turn them off here too, so the camera light goes out.
    .on(RoomEvent.ParticipantPermissionsChanged, (_before: unknown, participant: Participant) => {
      if (participant !== next.localParticipant) return
      if (!allowed(next, SOURCE.camera) && next.localParticipant.getTrackPublication(Track.Source.Camera)) void setCamera(false)
      if (!allowed(next, SOURCE.screen) && screenTracks.length) void useVoiceStore.getState().stopSharing()
      else applyShareSound(next)
      if (!allowed(next, SOURCE.microphone)) return
      // Brought onto a stage after joining to listen (0.9.11): this is the first microphone of the call.
      const wanted = store.getState().connection?.hasMic || store.getState().onStage
      if (!wanted || next.localParticipant.getTrackPublication(Track.Source.Microphone)) return
      const first = !store.getState().connection?.hasMic
      if (first) update({ hasMic: true, canSpeak: true })
      // …and everyone is told you're no longer muted, once it's open
      void republishMic(next).then(() => { store.setState({ micOpening: false }); if (first) tellServer() })
    })
    .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      // A call that never connected isn't one that was lost: connect()
      // below says what went wrong ("Couldn't connect to voice").
      if (room !== next || !joined) return
      const ended: EndedReason =
        reason === DisconnectReason.DUPLICATE_IDENTITY ? 'elsewhere'
        // Taken out by the server for video past the call's limits (0.10.0, K7: it says so first), or for lost access
        : reason === DisconnectReason.PARTICIPANT_REMOVED ? (removedForVideo(store.getState().connection?.channelId ?? '') ?? 'removed')
        : reason === DisconnectReason.ROOM_DELETED ? 'deleted'
        : 'lost'
      // Lost, not left: LiveKit gave up bringing the call back by itself. The store joins again with a fresh token.
      if (ended === 'lost' && reason !== DisconnectReason.CLIENT_INITIATED && store.getState().connection) return startOver(next, `LiveKit disconnected: ${reason}`)
      // "Joined somewhere else": the call's own second try overtaking its first (Firefox after a 30 s cut: two of LiveKit's
      // attempts at once), a device that came back online taking the call from this one, or really you somewhere else. The
      // store asks the server which of your tabs and devices last asked to join, and joins again only if it's this one.
      if (ended === 'elsewhere' && store.getState().connection) return startOver(next, 'LiveKit: the same account joined again', true) // i18n-english: the call's log
      cleanUp()
      const c = store.getState().connection
      store.setState({ connection: null, speaking: {}, talking: false, ended: c && reason !== DisconnectReason.CLIENT_INITIATED ? { channelId: c.channelId, reason: ended } : null })
    })

  // The page's policy refused LiveKit's address: stop here, since Firefox
  // otherwise waits out the whole connection attempt before saying so.
  let refused = false
  const onViolation = (e: SecurityPolicyViolationEvent) => {
    if (refused || hostOf(e.blockedURI) !== hostOf(grant.url)) return
    refused = true
    void next.disconnect()
  }
  document.addEventListener('securitypolicyviolation', onViolation)
  try {
    await next.connect(grant.url, grant.token, { autoSubscribe: false, ...(relayOnly() ? { rtcConfig: { iceTransportPolicy: 'relay' } } : {}) })
  } catch {
    if (room === next) cleanUp()
    return room === null && stillWanted() ? (refused ? 'outdated' : 'failed') : 'cancelled'
  } finally {
    document.removeEventListener('securitypolicyviolation', onViolation)
  }
  if (room !== next) return 'cancelled'
  joined = true
  // Whoever was here first: their voices and cameras (a share waits to be watched).
  for (const participant of next.remoteParticipants.values()) {
    for (const publication of participant.trackPublications.values()) take(publication, participant)
  }
  // Joining while a moderator has you muted for everyone: LiveKit takes no microphone from you, and never answers
  // a publish it refuses, which left joining stuck for good. The microphone goes out when they unmute you
  // (ParticipantPermissionsChanged publishes a fresh one).
  if (track && allowed(next, SOURCE.microphone)) {
    // Muted before it goes out unless it should be sending: never a moment of sound from a muted microphone (0.9.18)
    if (!micOpen()) await track.mute()
    await next.localParticipant.publishTrack(track, micPublish())
    if (wantsGate()) await track.setProcessor(noiseGate()).catch(() => {})
    startMeter(next.localParticipant.identity)
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  // The desktop app (0.9.7): its global shortcuts work in any window. Push to
  // talk follows the key's press and release; mute and deafen toggle on the press.
  if (desktop && !shellShortcutsOn) {
    shellShortcutsOn = true
    desktop.shortcuts.onEvent((name, state) => {
      const store = useVoiceStore.getState()
      if (name === 'talk') {
        if (useVoiceSettings.getState().mode !== 'pushToTalk' || !store.connection) return
        if (store.talking === (state === 'down')) return
        if (state === 'down' && !store.pressToTalk()) return
        useVoiceStore.setState({ talking: state === 'down' })
        void syncMic()
      } else if (state === 'down' && store.connection) {
        if (name === 'mute') store.toggleMute()
        else if (name === 'deafen') store.toggleDeafen()
      }
    })
  }
  update({ status: 'connected' })
  watchLoss(next, () => update({ weak: poorQuality || lossy }))
  store.setState({ audioBlocked: !next.canPlaybackAudio })
  await syncMic()
  if (lost) keepMicSoon(500)
  return 'connected'
}

/** Opens and publishes a fresh microphone. False when none opened: you're listening for now. */
async function republishMic(current: Room) {
  try {
    const choice = micChoiceOf()
    const track = await createLocalAudioTrack(micOptions())
    if (room !== current) { track.stop(); return false }
    micChoice = choice
    micTrack?.stop()
    micTrack = track
    watchMic(track)
    setMicLost(false)
    // Muted before it goes out unless it should be sending: a microphone given back (a place freed, a moderator's
    // unmute) never sends a moment of sound before syncMic below mutes it (0.9.18, part seven)
    if (!micOpen()) await track.mute()
    await current.localParticipant.publishTrack(track, micPublish())
    if (wantsGate()) await track.setProcessor(noiseGate()).catch(() => {})
    if (!meter) startMeter(current.localParticipant.identity)
    await syncMic()
    // A microphone given to the call now (joined without one, or one lost) may be the input your share's sound is from
    void micLeavesShare()
    return true
  } catch {
    return false
  }
}

/**
 * On a stage now (0.9.11): open a microphone if LiveKit already lets you; if not yet, its permission change does (above).
 * `ask` (your new-member wait ended, 0.9.18): held out of a full channel's places, LiveKit lets the microphone out only
 * once the server gives you a place (slice 7b), so saying you unmuted asks for one, and the permission change opens it.
 */
export async function takeMic({ ask = false }: { ask?: boolean } = {}) {
  const current = room
  if (current && ask && !allowed(current, SOURCE.microphone) && !current.localParticipant.getTrackPublication(Track.Source.Microphone)) {
    useVoiceStore.setState((s) => ({ connection: s.connection && { ...s.connection, hasMic: true, canSpeak: true } }))
    tellServer()
    return
  }
  if (!current || !allowed(current, SOURCE.microphone) || current.localParticipant.getTrackPublication(Track.Source.Microphone)) return
  useVoiceStore.setState((s) => ({ connection: s.connection && { ...s.connection, hasMic: true, canSpeak: true } }))
  await republishMic(current)
  tellServer()
}

export async function disconnect() {
  const current = room
  cleanUp()
  if (current) await current.disconnect()
}

export async function startAudio() {
  await room?.startAudio()
  useVoiceStore.setState({ audioBlocked: room ? !room.canPlaybackAudio : false })
}

/**
 * Voice settings changed while in a call: devices, sound options, the gate.
 * One change at a time (the sensitivity slider sends many), and the
 * microphone restarts only for a change to the microphone itself: a restart
 * closes it and opens it again, a gap in what you send.
 */
let applying: Promise<void> = Promise.resolve()
// One thing at a time: a settings change and the keeper's reopening never work on the microphone together.
function queue(job: () => Promise<void>) {
  applying = applying.then(job, job)
  return applying
}
export const applySettings = () => queue(apply)

async function apply() {
  const s = useVoiceSettings.getState()
  const current = room
  if (!current) return
  if (s.speaker) await current.switchActiveDevice('audiooutput', s.speaker).catch(() => {})
  const connection = useVoiceStore.getState().connection
  // "Try again" after a microphone was lost: open it whatever the settings.
  const lost = !!connection?.micLost
  if (micTrack) {
    if (micChoiceOf() !== micChoice || lost) {
      // Kept only once it worked (reopenMic), so the next change (or "Try again") opens it again.
      micChoice = ''
      setMicLost(await reopenMic(micTrack) ? false : 'closed')
      void micLeavesShare()
    }
    const gate = wantsGate()
    if (gate && !micTrack.getProcessor()) await micTrack.setProcessor(noiseGate()).catch(() => {})
    if (!gate && micTrack.getProcessor()) await micTrack.stopProcessor().catch(() => {})
  } else if (lost && connection?.hasMic && allowed(current, SOURCE.microphone)) {
    // Joined without a microphone that wouldn't open: "Try again" asks for it.
    if (!(await republishMic(current))) setMicLost('closed')
  }
  await switchCamera()
  await syncMic()
}
