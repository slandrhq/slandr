import type { FastifyInstance } from 'fastify'
import { TrackSource, TrackType } from 'livekit-server-sdk'
import { CAMERA_STEPS, SCREEN_STEPS, VOICE_STEPS, cameraStep, screenStep, voiceStep, type CallQuality, type VideoQuality, type VideoStep } from '@slandr/shared'

/**
 * Video limits held by the server (0.10.0, K7). A call's video steps (Instance admin → Voice and video, or a server's
 * own) are what the app publishes at; LiveKit forwards whatever a sender publishes, so the server checks what each
 * video track claims, as LiveKit hands it over (the track_published webhook, and the sweep's listing every 5 s).
 *
 * Everything here is the publisher's own claim: the track's size, its layers and their bitrates, its codec. What is
 * actually sent can differ (a modified app can claim 360p and send more), and LiveKit tells nobody what a track really
 * sends, nor its frame rate: there is none to read, so this never reads one. So this holds an honest app, and any app
 * that says what it sends, to the step; it doesn't measure the stream.
 *
 * Measured (k7a, Chromium, Firefox and WebKit, every step): an honest app's claim is the step's size or less, its top
 * layer at the step's bitrate, at most three layers, VP8. The margins below are for odd crops and rounding only, well
 * short of the next step.
 */

/** Why a video track is over its step: its size, its layers, its bitrate, its codec, or a source that takes no video. */
export type VideoOver = 'size' | 'layers' | 'bitrate' | 'codec' | 'source'

/** A video track's claim, as LiveKit's TrackInfo has it (only what's read here). */
export interface VideoClaim {
  type: TrackType
  source: TrackSource
  width: number
  height: number
  mimeType?: string
  layers?: readonly VideoLayerClaim[]
  codecs?: readonly { mimeType?: string; layers?: readonly VideoLayerClaim[] }[]
}
export interface VideoLayerClaim { width: number; height: number; bitrate: number }

/** Pixels past the step's long or short side still taken (an odd crop, a rounding): far under the next step's. */
export const SIZE_MARGIN = 8
/** A layer's claimed bitrate may be this much over the step's (livekit-client puts the step's maxBitrate there). */
export const BITRATE_MARGIN = 1.1
/** livekit-client sends at most three layers (simulcast's low, middle and full). */
export const MAX_LAYERS = 3
/**
 * What livekit-client publishes with no codec asked for (the app asks none): VP8, and H.264 where an engine offers it
 * first. VP9 and AV1 carry their layers inside one stream, which the layer check can't read; LiveKit's own config
 * refuses them too (room.enabled_codecs), and this is for a LiveKit that isn't so configured.
 */
export const VIDEO_CODECS: ReadonlySet<string> = new Set(['video/vp8', 'video/h264'])

const longSide = (w: number, h: number) => Math.max(w, h)
const shortSide = (w: number, h: number) => Math.min(w, h)

/**
 * Whether a video track's claim is past its step, and why (null: within it, or not a video track). Sizes are compared
 * long side to long side and short to short, so a portrait phone counts as landscape; in pixels, so a 4:3 camera at
 * 720p's height (960×720) is within 720p and 1080p is past it.
 */
export function videoOverStep(track: VideoClaim, step: VideoStep | null): VideoOver | null {
  if (track.type !== TrackType.VIDEO) return null
  // Video only as a camera or a screen: never as a microphone or a share's sound, where it would pass the places to
  // talk, the camera places, a moderator's Stop video and the lock (S39)
  if (track.source !== TrackSource.CAMERA && track.source !== TrackSource.SCREEN_SHARE) return 'source'
  const codecs = track.codecs ?? []
  const mimes = [track.mimeType, ...codecs.map((c) => c.mimeType)].filter((m): m is string => !!m).map((m) => m.toLowerCase())
  if (mimes.some((m) => !VIDEO_CODECS.has(m))) return 'codec'
  if (!step) return null
  const layers = [...(track.layers ?? []), ...codecs.flatMap((c) => c.layers ?? [])]
  const long = longSide(step.width, step.height) + SIZE_MARGIN
  const short = shortSide(step.width, step.height) + SIZE_MARGIN
  const past = (w: number, h: number) => longSide(w, h) > long || shortSide(w, h) > short
  // A video that claims no size has nothing to hold to the step
  if (!(track.width > 0) || !(track.height > 0)) return 'size'
  if (past(track.width, track.height) || layers.some((l) => past(l.width, l.height))) return 'size'
  if ((track.layers?.length ?? 0) > MAX_LAYERS || codecs.some((c) => (c.layers?.length ?? 0) > MAX_LAYERS)) return 'layers'
  const trackLong = longSide(track.width, track.height) + SIZE_MARGIN
  const trackShort = shortSide(track.width, track.height) + SIZE_MARGIN
  if (layers.some((l) => longSide(l.width, l.height) > trackLong || shortSide(l.width, l.height) > trackShort)) return 'layers'
  if (layers.some((l) => l.bitrate > step.bitrate * BITRATE_MARGIN)) return 'bitrate'
  return null
}

/**
 * What the video meter (apps/meter, 0.10.0 K11) really received of one track, as opposed to the claim above: the
 * bytes LiveKit forwarded it (RTP payload and headers; padding and retransmissions not counted) over its last window
 * (2 s) and over its last two (4 s, when they follow each other on one layer), and the largest picture size read from
 * a keyframe in them (0 when none came).
 */
export interface SentMeasure {
  sound: boolean
  bytes2: number
  seconds2: number
  packets2: number
  bytes4?: number
  seconds4?: number
  packets4?: number
  width: number
  height: number
}
/** Past its rate by its bytes, past it only once each video packet is charged MIN_VIDEO_PACKET (a flood of tiny ones), or a picture past its size */
export type SentOver = 'rate' | 'packets' | 'size'

/**
 * How far past its step a track's real rate may go before it counts (k11a's table, 2026-11-10/11, three engines, the
 * real app at every step: see notes-k11b). The step's bitrate is a target the encoder overshoots a little (honest
 * video peaked at SENT_HONEST_PEAK.video of it in a 2-s window), a keyframe every look, and sound is sent twice over
 * with RED (SENT_HONEST_PEAK.sound). A track is past its step when its 4-s rate is past x4 times the step's bitrate
 * plus the floor, or its 2-s rate past x2 times plus the floor; or a keyframe's size is past the step's (SENT_SIZE_MARGIN).
 */
export const SENT_MARGIN = {
  video: { x4: 2.5, x2: 3.5, floor: 200_000 },
  sound: { x4: 3.5, x2: 4.5, floor: 32_000 },
} as const
/**
 * What a video packet costs LiveKit is in the packet, not the bytes: a flood of tiny packets forwards as many times as
 * a flood of full ones but carries far fewer bytes, so the byte rate above misses it (round 1, B1: a 2.4 Mbit/s camera
 * in 40-byte packets, 7500 a second, cost LiveKit 82% of a core and was under the byte margin). So each video packet is
 * charged at least MIN_VIDEO_PACKET bytes in the rate judged. Honest video packs near the MTU — the smallest honest
 * mean packet measured across Chromium, Firefox and WebKit was 728 bytes (a 360p camera) — so this never touches an
 * honest stream and inflates a tiny-packet flood about tenfold. Sound isn't charged: its step's byte margin is tiny
 * (a 48k voice step allows under 250 kbit/s), so a tiny-packet audio flood is already caught by its bytes.
 */
export const MIN_VIDEO_PACKET = 400
/**
 * A real picture past the step by more than this, side for side (long to long, short to short), counts. Not the
 * claim's 8 pixels: Firefox sharing a window dragged from 1280×720 to 2560×1440 at 1080p30 sent 2364×1330 (1.23×),
 * honestly (k11a's table). 1.4 still catches a 1080p picture under 720p (1.5×) and k7e's liar, 1080p under 360p (3×).
 */
export const SENT_SIZE_MARGIN = 1.4
/**
 * The shares' ceiling (VIDEO_METER_SHARES=ceiling, the default; 0.10.0 K11 fix 2): a screen share's video is taken down
 * only past twelve times its step plus the floor, over 2 s or 4 s, or for a picture past its size or a flood of tiny
 * packets; between its margin and this it is logged only. WebKit doesn't hold a sender's maxBitrate: a busy screen in it
 * sent 1.15 times its step, and a share of per-pixel noise, the worst case, 8.62 times (k11a's table); 12 is above that. So at 1080p30 (a 5 Mbit/s
 * step) a share is taken down past 60.2 Mbit/s, and one sending 20 Mbit/s in full packets is logged only.
 */
export const SHARE_CEILING = { x4: 12, x2: 12, floor: 200_000 } as const
/** A share's sound: livekit-client's default for it (AudioPresets.music, the app asks no other), not the voice step. */
export const SHARE_SOUND_BITRATE = 48_000

/**
 * Whether what was really sent is past the step (pure): 'rate', 'packets' or 'size', with the rate (bits a second)
 * that was judged and the limit it passed. `step` is a video step for a camera or a screen, or { bitrate } for a sound.
 * `margin`: SENT_MARGIN's for the kind unless given (SHARE_CEILING). Null: within it, or nothing to judge (no step, a
 * window too short to say).
 */
export function sentOverStep(m: SentMeasure, step: { bitrate: number; width?: number; height?: number } | null, margin: { x4: number; x2: number; floor: number } = m.sound ? SENT_MARGIN.sound : SENT_MARGIN.video): { why: SentOver; bits: number; limit: number } | null {
  if (!step || !(step.bitrate > 0)) return null
  const limit4 = step.bitrate * margin.x4 + margin.floor
  const limit2 = step.bitrate * margin.x2 + margin.floor
  // Video packets are charged at least MIN_VIDEO_PACKET bytes each (B1): the cost of what's forwarded (a tiny-packet
  // flood) is in the packets, not the bytes. Sound is judged by its bytes.
  const charged = (bytes: number, packets: number) => m.sound ? bytes : Math.max(bytes, (packets || 0) * MIN_VIDEO_PACKET)
  const cap = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER / 8)
  // 'packets' when the bytes alone are within it: it's the packets' number that passed it
  const judge = (bytes: number, packets: number, seconds: number, limit: number) => {
    const bits = cap(charged(bytes, packets)) * 8 / seconds
    if (!(bits > limit)) return null
    return { why: (cap(bytes) * 8 / seconds > limit ? 'rate' : 'packets') as SentOver, bits: Math.round(bits), limit: Math.round(limit) }
  }
  // A window under a second says too little (a look just begun, a cut); the 4-s rate needs most of its 4 s
  if (m.seconds4 && m.seconds4 >= 3 && m.bytes4 != null) {
    const over = judge(m.bytes4, m.packets4 ?? 0, m.seconds4, limit4)
    if (over) return over
  }
  if (m.seconds2 >= 1) {
    const over = judge(m.bytes2, m.packets2, m.seconds2, limit2)
    if (over) return over
  }
  if (!m.sound && step.width && step.height && m.width > 0 && m.height > 0) {
    if (longSide(m.width, m.height) > longSide(step.width, step.height) * SENT_SIZE_MARGIN || shortSide(m.width, m.height) > shortSide(step.width, step.height) * SENT_SIZE_MARGIN) {
      return { why: 'size', bits: 0, limit: 0 }
    }
  }
  return null
}

// The steps someone's token was given for a call (outside voice:*, so a restart of the server keeps them). A token not
// used yet, or a call left (a token LiveKit kept can still come back), keeps it a day; while they're in the call it
// doesn't run out at all, however long the call goes on
const stepKey = (channelId: string, userId: string) => `voicestep:${channelId}:${userId}`
export const STEP_KEPT_S = 24 * 60 * 60

/** Notes the steps a call's token was given with, for the checks to judge that person's video against. */
export async function recordStep(fastify: FastifyInstance, channelId: string, userId: string, video: VideoQuality & { voice?: string }) {
  await fastify.redis.set(stepKey(channelId, userId), JSON.stringify({ camera: video.camera, screen: video.screen, ...(video.voice && { voice: video.voice }) }), 'EX', STEP_KEPT_S)
}
/** They're in the call (LiveKit says they joined): the note lasts as long as they're there. */
export const holdStep = (fastify: FastifyInstance, channelId: string, userId: string) => fastify.redis.persist(stepKey(channelId, userId))
/** They left the call: the note is kept a day, for a token LiveKit kept that brings them back. */
export const letGoStep = (fastify: FastifyInstance, channelId: string, userId: string) => fastify.redis.expire(stepKey(channelId, userId), STEP_KEPT_S)

const rank = (steps: readonly VideoStep[], id: string) => steps.findIndex((s) => s.id === id)

async function notedSteps(fastify: FastifyInstance, channelId: string, userId: string): Promise<Partial<CallQuality>> {
  const raw = await fastify.redis.get(stepKey(channelId, userId))
  try { return raw ? JSON.parse(raw) as Partial<CallQuality> : {} } catch { return {} /* a broken note is no note */ }
}

/**
 * The step a camera or a screen in a call is held to: the one in force when this person's token was given (a step an
 * Admin lowered mid-call reaches a call at its next join, so nobody already in it is judged by the lower one), or the
 * one in force now if it's higher or none was noted. `now` is the call's current quality (lib/voice callLimitsOf).
 * Null for a source that has no step.
 */
export async function stepFor(fastify: FastifyInstance, channelId: string, userId: string, source: TrackSource, now: VideoQuality): Promise<VideoStep | null> {
  if (source !== TrackSource.CAMERA && source !== TrackSource.SCREEN_SHARE) return null
  const noted = await notedSteps(fastify, channelId, userId)
  return source === TrackSource.CAMERA ? higherOf(CAMERA_STEPS, cameraStep, now.camera, noted.camera) : higherOf(SCREEN_STEPS, screenStep, now.screen, noted.screen)
}

/**
 * The bitrate a sound in a call is held to by the meter (0.10.0, K11): a microphone's voice step (the one noted at the
 * join, or now's if higher), a share's sound SHARE_SOUND_BITRATE or the voice step if higher. Null for a video source.
 */
export async function soundStepFor(fastify: FastifyInstance, channelId: string, userId: string, source: TrackSource, now: CallQuality): Promise<{ bitrate: number; label: string } | null> {
  if (source !== TrackSource.MICROPHONE && source !== TrackSource.SCREEN_SHARE_AUDIO) return null
  const noted = (await notedSteps(fastify, channelId, userId)).voice
  const current = voiceStep(now.voice)
  const step = noted && VOICE_STEPS.some((v) => v.id === noted) && voiceStep(noted).bitrate > current.bitrate ? voiceStep(noted) : current
  if (source === TrackSource.SCREEN_SHARE_AUDIO && step.bitrate < SHARE_SOUND_BITRATE) return { bitrate: SHARE_SOUND_BITRATE, label: '48 kbps' } // i18n-english: a bitrate
  return { bitrate: step.bitrate, label: step.label }
}

function higherOf(steps: readonly VideoStep[], stepOf: (id: string) => VideoStep, now: string, noted: string | undefined) {
  const current = stepOf(now)
  if (!noted || rank(steps, noted) < 0) return current
  return rank(steps, noted) > rank(steps, current.id) ? stepOf(noted) : current
}

/**
 * A video track judged against its step (stepFor), with the call's current quality asked for only when the track is
 * past the step noted at the join, or none was: a call within its steps costs one Redis read a person, no database.
 * Null: within it. Otherwise why, and the step it was judged by (null for a source that has none).
 */
export async function judgeVideo(fastify: FastifyInstance, channelId: string, userId: string, track: VideoClaim, now: () => Promise<VideoQuality>): Promise<{ why: VideoOver; step: VideoStep | null } | null> {
  if (track.type !== TrackType.VIDEO) return null
  const kind = track.source === TrackSource.CAMERA ? 'camera' : track.source === TrackSource.SCREEN_SHARE ? 'screen' : null
  if (!kind) return { why: videoOverStep(track, null) ?? 'source', step: null }
  const noted = (await notedSteps(fastify, channelId, userId))[kind]
  const steps = kind === 'camera' ? CAMERA_STEPS : SCREEN_STEPS
  if (noted && rank(steps, noted) >= 0 && !videoOverStep(track, steps[rank(steps, noted)])) return null
  const q = await now()
  const step = kind === 'camera' ? higherOf(CAMERA_STEPS, cameraStep, q.camera, noted) : higherOf(SCREEN_STEPS, screenStep, q.screen, noted)
  const why = videoOverStep(track, step)
  return why ? { why, step } : null
}
