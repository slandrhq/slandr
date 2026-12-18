/**
 * A capture device shared in a call (0.10.2): a capture card (an Elgato, a Cam Link, an AVerMedia) or any camera,
 * sent as a screen share rather than as your camera. What's here is pure but for one call to the browser (a picture
 * opened again at the step: retakeAtStep): the name the others are told, the sound that goes with the picture, which
 * device looks like a capture card, what's asked of the browser, and how Share offers the choice. No i18n and no
 * LiveKit here (lib/voiceRoom.ts sends it; the store and the dialog ask).
 */

/** A device as `enumerateDevices` lists it (only what's used here). */
export interface CaptureDeviceInfo { deviceId: string; label: string; groupId?: string }
/** The call's screen step (`VideoStep` in @slandr/shared): what a capture share is asked for and held to. */
export interface CaptureStep { width: number; height: number; fps: number }

// Chromium adds a USB device's vendor and product ids to its label: "Cam Link 4K (0fd9:0066)"
const USB_ID = /\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/gi
// The longest name the server takes for a share (POST …/screen)
const NAME_MAX = 200

/** What the others are told the share is: the device's label without Chromium's USB id, at most 200 characters. */
export function captureName(label: string): string {
  return label.replace(USB_ID, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim()
}

// Not a device of its own: the system's choice, which follows whatever the computer's default is
const SYSTEM = new Set(['', 'default', 'communications'])
// Words a device's sound and picture are labelled with but its name isn't: "Digital Audio Interface (Cam Link 4K)",
// "Game Capture HD60 S+ Analog Stereo", "Line (AVerMedia Live Gamer Portable 2 Plus)", "AVerMedia GC513 Audio Capture".
// Longest first, so "Digital Audio Interface" goes before "Audio".
const SOUND_WORDS = [
  'digital audio interface', 'analog stereo', 'digital stereo', 'analog surround', 'multichannel', 'iec958', 'hdmi audio',
  'audio capture', 'video capture', 'microphone', 'line in', 'stereo', 'mono', 'line', 'mic', 'audio', 'video', 'input',
]
const WORDS = new RegExp(`\\b(${SOUND_WORDS.join('|')})\\b`, 'g')
// What's left of a label too plain to say which device it is ("USB Audio" and "USB Video" are any two devices)
const PLAIN = new Set(['', 'usb', 'usb device', 'device', 'hd', 'camera', 'webcam', 'capture', 'usb capture', 'usb2.0', 'usb3.0'])

/** A label reduced to the device's own name, for matching a picture to its sound. */
export function coreOf(label: string): string {
  return label.toLowerCase()
    .replace(USB_ID, ' ')
    // Windows numbers a second device of the same kind: "2- Cam Link 4K"; Chromium names the system's choice "Default - …"
    .replace(/^\s*(default|communications)\s+-\s+/, '')
    .replace(/(^|\()\s*\d+\s*-\s+/g, '$1')
    .replace(/[():,]/g, ' ')
    .replace(WORDS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The real device your call's microphone is: its own id, or, when the call follows the system's choice ('' or
 * 'default'), the device Chromium's "Default - …" entry stands for. '' when that can't be told.
 */
export function callMicOf(audioInputs: CaptureDeviceInfo[], callMicId: string): string {
  if (!SYSTEM.has(callMicId)) return callMicId
  const chosen = audioInputs.find((d) => d.deviceId === 'default')
  if (!chosen) return ''
  const name = chosen.label.replace(/^\s*default\s+-\s+/i, '')
  const real = audioInputs.filter((d) => !SYSTEM.has(d.deviceId))
  return (real.find((d) => d.label === name) ?? (chosen.groupId ? real.find((d) => d.groupId === chosen.groupId) : undefined))?.deviceId ?? ''
}

/**
 * The sound that comes with a capture device: the `audioinput` from the same physical device. Never the system's
 * choice (`default`, `communications`) and never the call's own microphone (the others would hear you twice). The same
 * non-empty `groupId` first; then a label naming the same device once USB ids and words like "Digital Audio Interface",
 * "Analog Stereo", "Microphone", "Line" are taken out. None: null (the dialog says No sound).
 */
export function pairSound(video: CaptureDeviceInfo, audioInputs: CaptureDeviceInfo[], callMicId: string): string | null {
  const mic = callMicOf(audioInputs, callMicId)
  const options = audioInputs.filter((d) => !SYSTEM.has(d.deviceId) && d.deviceId !== mic && d.deviceId !== callMicId)
  if (video.groupId) {
    const same = options.find((d) => d.groupId === video.groupId)
    if (same) return same.deviceId
  }
  const name = coreOf(video.label)
  if (PLAIN.has(name)) return null
  const exact = options.find((d) => coreOf(d.label) === name)
  if (exact) return exact.deviceId
  // One name inside the other ("Game Capture HD60 S+" and "Game Capture HD60 S+ Digital Stereo (IEC958)"), as whole words
  const within = (a: string, b: string) => a.length >= 4 && !PLAIN.has(a) && ` ${b} `.includes(` ${a} `)
  return options.find((d) => { const other = coreOf(d.label); return within(other, name) || within(name, other) })?.deviceId ?? null
}

// Labels capture cards and HDMI grabbers go by (a webcam can't be told apart from a plain "USB Video" grabber)
const CAPTURE = /\b(capture|cam ?link|hdmi|elgato|avermedia|live gamer|hd60|4k60|gc5\d\d|magewell|blackmagic|decklink|ultrastudio|ripsaw|xcapture|genki|shadowcast|grabber|easycap|usb ?3(\.0)? ?video)\b/i

/** Whether a label looks like a capture card rather than a webcam. */
export const looksLikeCapture = (label: string) => CAPTURE.test(label)

/** Every device, capture-looking first, otherwise in the order listed (the call's camera stays where it is in its group). */
export function captureOrder<T extends CaptureDeviceInfo>(devices: T[]): T[] {
  return [...devices.filter((d) => looksLikeCapture(d.label)), ...devices.filter((d) => !looksLikeCapture(d.label))]
}

/**
 * The device the dialog starts on when nothing else says (no device chosen in the app's picker, none shared before):
 * a capture-looking one that isn't the call's camera, else the first that isn't the call's camera, else the first.
 */
export function likelyCapture(devices: CaptureDeviceInfo[], cameraId: string): string | null {
  const real = devices.filter((d) => d.deviceId)
  const others = real.filter((d) => d.deviceId !== cameraId)
  return (others.find((d) => looksLikeCapture(d.label)) ?? others[0] ?? real[0])?.deviceId ?? null
}

/**
 * What's asked of the browser: the picture at the call's screen step (its height, no less than 720, and its frame rate as
 * ideals, its width the device's own shape; scaled to the step before it's shown or goes out), and its sound as it is: no echo cancellation,
 * noise suppression or automatic gain (they're for a voice, and would pump and cut a game's music), stereo and 48 kHz
 * where the device has them.
 */
export function captureConstraints(step: CaptureStep, videoId: string, soundId: string | null): MediaStreamConstraints {
  return {
    // crop-and-scale: held to the step by scaling (applyConstraints, before it goes out), not by the device's nearest
    // mode (a 1080p card at a 360p step would otherwise send 320×240, and a 4:3 one at 720p 640×480). The height alone:
    // with a width too, Chromium crops a device that has only 4:3 modes to the step's 16:9 (a 1440×1080 card at the
    // 720p step came out 1280×720, its top and bottom cut; asked by height, 960×720 whole). No less than 720 high: at
    // 360, Chromium takes the mode whose height is nearest, whatever its shape (a card's 640×480 SD mode beside its 720p
    // and 1080p ones: 480×360 went out where its 16:9 picture scaled is 640×360)
    video: { deviceId: { exact: videoId }, height: { ideal: Math.max(step.height, 720) }, frameRate: { ideal: step.fps }, resizeMode: 'crop-and-scale' } as MediaTrackConstraints,
    audio: soundId ? captureSound(soundId) : false,
  }
}

/** A share's sound from an input, as it is (a capture device's, or "Sound from" an input: 0.10.2, S4): no processing, stereo and 48 kHz where offered. */
export const captureSound = (soundId: string): MediaTrackConstraints =>
  ({ deviceId: { exact: soundId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } })

/** One choice of "Sound from" on your own share: `from` is '' (the shared screen's own sound), 'none', or an input's deviceId. */
export interface SoundSource { from: string; label: string; callMic: boolean }

/**
 * What "Sound from" lists for your own share (0.10.2, S4): the shared screen's own sound when the share captured one
 * (or holds one back, on Windows 10), every real input by its label (not the system's `default`/`communications`, not
 * one without a name), and No sound last. The call's microphone is listed and marked, so it can be shown and refused:
 * the voice would go out twice, once cleaned up in the call and once raw on the share.
 */
export function soundSources({ screenSound, audioInputs, callMicId }: { screenSound: boolean; audioInputs: CaptureDeviceInfo[]; callMicId: string }): SoundSource[] {
  const mic = callMicOf(audioInputs, callMicId)
  const seen = new Set<string>()
  const inputs = audioInputs.filter((d) => !SYSTEM.has(d.deviceId) && captureName(d.label) && !seen.has(d.deviceId) && !!seen.add(d.deviceId))
  return [
    ...(screenSound ? [{ from: '', label: '', callMic: false }] : []),
    ...inputs.map((d) => ({ from: d.deviceId, label: captureName(d.label), callMic: !!mic && d.deviceId === mic })),
    { from: 'none', label: '', callMic: false },
  ]
}

/**
 * Whether an input asked for as a share's sound (a real one: not No sound, not the system's choice) is the call's own
 * microphone, which refusedSound refuses: the dialog's Sound list and the store's shareCapture check with this.
 */
export const isCallMic = (deviceId: string | null | undefined, audioInputs: CaptureDeviceInfo[], callMicId: string): boolean =>
  !!deviceId && deviceId !== 'none' && !SYSTEM.has(deviceId) && refusedSound(deviceId, audioInputs, callMicId)

/** Whether a share may not take its sound from this input: the system's pseudo-devices, and the call's own microphone. */
export function refusedSound(deviceId: string, audioInputs: CaptureDeviceInfo[], callMicId: string): boolean {
  if (SYSTEM.has(deviceId) || deviceId === 'none') return true
  return deviceId === callMicId || deviceId === callMicOf(audioInputs, callMicId)
}

/**
 * The size a capture's picture is scaled to when it's bigger than the call's screen step: as large as fits the step,
 * at the device's own shape (a 4:3 card stays 4:3; turned as it is), to the nearest pixel within the step (a device
 * already scaled once, 2560×1080 opened at 1707×720, comes out 640×270 at 360p, not 640×269). Null when it already fits
 * (or isn't known yet).
 */
export function fitWithin(width: number, height: number, step: CaptureStep): { width: number; height: number } | null {
  if (!width || !height || (Math.max(width, height) <= step.width && Math.min(width, height) <= step.height)) return null
  const scale = Math.min(step.width / Math.max(width, height), step.height / Math.min(width, height))
  const long = width >= height
  return { width: Math.min(long ? step.width : step.height, Math.round(width * scale)), height: Math.min(long ? step.height : step.width, Math.round(height * scale)) }
}

/**
 * A capture device's picture still past the call's screen step after it was scaled (an engine that answers the scale
 * and keeps the size: Firefox 155's fake camera does), opened again at the step, as your camera is: stopped, then asked
 * by its deviceId for no more than the step (its height as the ideal and the limit, its width as a limit), so the
 * engine takes a mode within it. Gives the new track, which may still be past the step (a device with no mode that
 * small: the share is refused as too big), or the track as it was when it's within the step. Throws as getUserMedia
 * does when the device won't open that way (the old track is stopped by then). Where the scale takes (Chromium, the
 * desktop app) it's never needed.
 */
export async function retakeAtStep(track: MediaStreamTrack, step: CaptureStep, open = (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)): Promise<MediaStreamTrack> {
  const { width = 0, height = 0, deviceId = '' } = track.getSettings()
  if (!fitWithin(width, height, step)) return track
  track.stop()
  const video = { deviceId: { exact: deviceId }, height: { ideal: step.height, max: step.height }, width: { max: step.width }, frameRate: { ideal: step.fps }, resizeMode: 'crop-and-scale' } as MediaTrackConstraints
  const next = (await open({ video })).getVideoTracks()[0]
  if (!next) throw new DOMException('No picture', 'NotReadableError')
  return next
}

/**
 * How Share offers a capture device. The desktop app's own picker (Windows, X11) lists devices in its Devices row:
 * Share opens it as before. Anywhere else (a browser's picker, Wayland's portal, an older app) Share is a small menu,
 * Screen or window / Capture device, while any camera is listed; with none, Share opens the picker in one click.
 */
export function shareRoute({ hasDevicesBridge, videoInputs }: { hasDevicesBridge: boolean; videoInputs: number }): 'picker-with-devices' | 'menu' | 'picker' {
  if (hasDevicesBridge) return 'picker-with-devices'
  return videoInputs > 0 ? 'menu' : 'picker'
}

/**
 * What Share offers the desktop app's picker for its Devices row (0.10.2): every camera the browser has named,
 * capture-looking first, the call's own camera marked. One with no name yet (the camera not allowed here) isn't
 * offered: the row shows only what it can name, and with nothing named there is no row.
 */
export function offeredDevices(devices: (CaptureDeviceInfo & { kind: string })[], cameraId: string): { deviceId: string; label: string; groupId: string; camera?: boolean }[] {
  const named = devices.filter((d) => d.kind === 'videoinput' && !SYSTEM.has(d.deviceId) && d.label.trim())
  return captureOrder(named).map((d) => ({ deviceId: d.deviceId, label: d.label, groupId: d.groupId ?? '', ...(cameraId && d.deviceId === cameraId ? { camera: true } : {}) }))
}
