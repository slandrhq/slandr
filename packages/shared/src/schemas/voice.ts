// Voice channels (0.2.0): who is in them, what joining one returns,
// moderation and invitations.

import { z } from 'zod'
import { tk } from '../i18n/index.js'

// Someone in a voice channel, as everyone who can see the channel is told.
export interface VoiceParticipant {
  userId: string
  channelId: string
  joinedAt: string
  // Their own mute and deafen (3.8); deafened people are muted too
  muted: boolean
  deafened: boolean
  // A moderator's, for everyone (3.11); only a moderator undoes them
  serverMuted: boolean
  serverDeafened: boolean
  // Their camera and screen share are on (0.5.0), from LiveKit's track events
  camera: boolean
  screen: boolean
  // What their share is called, as they chose to show it (an application, "a window"); '' when it has no name
  screenName: string
  // Their share's sound has the call itself in it (Windows 10 can't keep it out), so the people watching hear themselves
  screenEcho: boolean
  // A moderator turned off their video or screen share (3.45), until allowed again
  serverVideoOff: boolean
  serverScreenOff: boolean
  // A moderator turned off their share's sound and left the picture, until allowed again
  serverScreenSoundOff: boolean
}

// A share's name is short: an application's or a window's, never a paragraph
export const SCREEN_NAME_MAX = 60
// POST …/voice/screen: asking for a screen-share place, with what the share is called
export const VoiceScreenSchema = z.object({ name: z.string().max(200).optional(), echo: z.boolean().optional() }).optional()
// voice:watchers (to the person sharing alone): who is watching their share
export interface VoiceWatchers { channelId: string; userId: string; watchers: string[] }

// POST /api/servers/:serverId/voice/members/:userId (3.11): a moderator
// acting on someone in a call. Moving takes a voice channel to move them to.
export const VoiceModerationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['mute', 'unmute', 'deafen', 'undeafen', 'stop-video', 'allow-video', 'stop-screen', 'allow-screen', 'stop-screen-sound', 'allow-screen-sound', 'disconnect']) }),
  z.object({ action: z.literal('move'), channelId: z.string().uuid() }),
])
export type VoiceModerationInput = z.infer<typeof VoiceModerationSchema>

// voice:moderated (to the person acted on, 3.12). 'removed': they lost
// access to the channel (a role, a kick, the channel going private).
export interface VoiceModerated {
  action: 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'stop-video' | 'allow-video' | 'stop-screen' | 'allow-screen' | 'stop-screen-sound' | 'allow-screen-sound' | 'disconnect' | 'move' | 'removed'
  serverId: string
  channelId: string
  channelName: string
  // Moving: where to
  toChannelId?: string
  toChannelName?: string
  by: { id: string; name: string } | null
}

// voice:video_limit (to the person alone, 0.10.0, K7): the server took down their camera or screen share, which said
// it sent more than the call allows (lib/videoLimits on the server: its size, layers, bitrate or codec, or video sent as
// something else), at the step it was held to. `out`: the second time in the same call, or sound sent as a camera or a
// screen a second time, which took them out of the call (they can join again). In a DM or a group, serverId is null.
// The video meter (0.10.0, K11) takes down what's really sent past the step too: a camera, a microphone or a share's
// sound (`microphone`, `screen-sound`); a screen share past the shares' ceiling (VIDEO_METER_SHARES=ceiling, the default) or margin (on). `hour`: the
// third time in the same call within the hour, which keeps them out of it for the rest of the hour (K11-D4).
export interface VoiceVideoLimit {
  channelId: string
  serverId: string | null
  source: 'camera' | 'screen' | 'microphone' | 'screen-sound'
  out: boolean
  hour?: true
  step: { label: string }
}

// A voice invitation's card in a direct message (3.13, 3.14)
export interface VoiceInviteInfo {
  serverId: string | null
  serverName: string | null
  // Null once the channel is gone
  channelId: string | null
  channelName: string | null
  // When its call emptied: an ended invitation stays ended
  endedAt: string | null
}

// voice:invite (to the person invited): the toast with Join and Not now
export interface VoiceInviteToast {
  messageId: string
  dmChannelId: string
  from: { id: string; name: string; image: string | null }
  serverId: string
  serverName: string
  channelId: string
  channelName: string
}

// voice:state (client -> server): your own mute and deafen, sent when they
// change and whenever you connect
export interface VoiceSelfState {
  muted: boolean
  deafened: boolean
}

// POST /api/servers/:serverId/channels/:channelId/voice: a short-lived
// LiveKit token for this channel and where to connect with it.
export interface VoiceTokenResponse {
  token: string
  url: string
  // Speak: without it you join to listen (3.10)
  canSpeak: boolean
  // Video (0.5.0): turning on a camera and sharing a screen
  canVideo: boolean
  // Video quality (0.9.0): what this server's calls publish at
  video?: { camera: VideoStep; screen: VideoStep }
  // Voice quality: what a microphone in this server's calls sends at
  voice?: VoiceStep
  // The new-member wait (0.9.18, part seven): you join to listen, with no microphone, camera or screen, until it ends.
  // `until`: when the server's wait ends; null while it waits for you to confirm your email (`email`)
  wait?: VoiceWait
}

/**
 * Someone's new-member wait in a voice channel (0.9.18, part seven): the time it ends, or the email it waits for.
 * `held` (part four): a moderator looks at the account first (it may belong to someone banned here), with no end time.
 */
export interface VoiceWait { until: string | null; email: boolean; held?: boolean }

// ---------------------------------------------------------------- people talking at once (0.9.18, part seven)
/**
 * A voice channel's places to talk: the instance's ceiling for one channel, and the channel's own lower number when it
 * has one (off, or 2 to 10). Someone who unmutes in a channel at its number stays muted (the server gives their
 * microphone no place) and may join the line; whoever stops frees a place, kept 15 seconds for the first in line.
 * Moderators (Mute members) are never held and take no place. Stages keep their own speakers and have none of this.
 */
export const TALK_LIMIT_MIN = 2
export const TALK_LIMIT_MAX = 10
export const TalkLimitSchema = z.number().int().min(TALK_LIMIT_MIN).max(TALK_LIMIT_MAX).nullable()
/** How long a freed place is kept for the first in line, in seconds */
export const TALK_KEEP_SECONDS = 15
/** The instance's ceiling may be set from 1 to this */
export const CALL_TALKING_MAX = 500
/**
 * People in one call (0.9.18, slice 7b): the instance's ceiling on people in any one voice channel's call, from 2 to
 * this. A channel's own limit (its "people at a time", 1 to 99) stays under it.
 */
export const CALL_CHANNEL_PEOPLE_MIN = 2
export const CALL_CHANNEL_PEOPLE_MAX = 2000

/** voice:talk, to everyone who can see the channel, and in GET /api/servers/:serverId/voice: a channel's places and line. */
export interface VoiceTalkState {
  channelId: string
  /** The number that holds here: the channel's own, or the instance's ceiling */
  limit: number
  /** The channel's own number (null: off, the instance's holds) and the instance's ceiling */
  own: number | null
  instance: number
  /** Who holds a place, first taken first */
  talking: string[]
  /** People here who are never held (Mute members): they talk outside the places */
  free: string[]
  /** The line, first first, with when each joined it */
  line: { userId: string; since: string }[]
  /** A place freed and kept for the first in line until `until` */
  kept: { userId: string; until: string } | null
}

/** voice:held, to you: you unmuted in a channel at its number, and stay muted (the line's offer). */
export interface VoiceHeld { channelId: string; limit: number; talking: number }

/** voice:wait_over, to you: your new-member wait ended in the call you're in; your microphone, camera and screen are allowed. */
export interface VoiceWaitOver { channelId: string; serverId: string }

/**
 * voice:full, to you (0.9.18, slice 7b): you reached LiveKit with a token while the call was already at its number of
 * people (a token kept from before, or the number lowered since), and were taken out of it. `limit`: the number there.
 */
export interface VoiceFull { channelId: string; limit: number }

// POST /api/servers/:serverId/channels/:channelId/voice/screen: one of the
// channel's screen-share places (the instance's screenSharesPerChannel).
// 409 with reason 'taken' when they're all in use.
export interface VoiceScreenRefused {
  error: string
  // 'server-full' and 'instance-full' (0.9.0): the server's or the instance's
  // screen shares at once are all in use
  reason: 'taken' | 'no-permission' | 'moderated' | 'not-in-call' | 'server-full' | 'instance-full'
  message: string
  // Who is sharing now (user ids)
  sharing?: string[]
}

// POST /api/servers/:serverId/channels/:channelId/voice/camera (0.9.0): one
// of the server's (and the instance's) camera places; LiveKit then lets you
// publish your camera. 409 when they're all in use.
export interface VoiceCameraRefused {
  error: string
  reason: 'server-full' | 'instance-full' | 'no-permission' | 'moderated' | 'not-in-call'
  message: string
}

// How many screen shares one channel may have at once (6.8)
export const SCREEN_SHARE_LIMITS = [1, 2, 3, 5, 10] as const

// Why joining was refused (3.10). 'server-full' and 'instance-full' (0.9.0):
// the server's calls, or the whole instance's, are at their limit.
// 'stage-off' (0.9.11): a stage with nothing on takes nobody but those who can start it
// A call in a DM or a group (0.9.18, part two): 'blocked' (a block either way), 'cannot-ring' (their Privacy says
// they don't take calls from you: the message says why), 'bot' (a bot takes no calls), 'encrypted' (1.0.0: an
// encrypted conversation, which has no calls in this version), 'read-only' (a conversation you can only read: the other person is gone, or you haven't
// accepted About or confirmed your email), 'call-ended' (Join, and the call there has just ended)
// 'locked' (0.9.18, part seven): the server is locked down after a burst of joins, and you joined during it
// 'call-full' (0.9.18, slice 7b): the call is at the instance's number of people in one call (or, on a stage, at what
// its speakers leave room for), which nobody passes, moderators included: it's the machine's
// 'video-limit' (0.10.0, K7): taken out of this call a moment ago for video past its limits, for a minute
export type VoiceJoinRefusal = 'full' | 'no-permission' | 'not-voice' | 'voice-off' | 'timed-out' | 'server-full' | 'instance-full' | 'stage-off'
  | 'blocked' | 'cannot-ring' | 'bot' | 'encrypted' | 'read-only' | 'call-ended' | 'locked' | 'call-full' | 'video-limit'

// Video quality for the whole instance (0.9.0): how much video the app
// sends, as steps of resolution, frame rate and bitrate, one slider for
// cameras and one for screen shares. LiveKit forwards whatever a sender
// publishes, so the app honours these; they manage bandwidth, which is what
// a home's upload and a VPS's monthly transfer pay for. Simulcast and
// adaptive stream stay on, so viewers still get what their window needs.
export interface VideoStep { id: string; label: string; width: number; height: number; fps: number; bitrate: number }
export const CAMERA_STEPS: readonly VideoStep[] = [
  { id: '360p', label: '360p', width: 640, height: 360, fps: 20, bitrate: 450_000 },
  { id: '540p', label: '540p', width: 960, height: 540, fps: 25, bitrate: 800_000 },
  { id: '720p', label: '720p', width: 1280, height: 720, fps: 30, bitrate: 1_700_000 },
  { id: '1080p', label: '1080p', width: 1920, height: 1080, fps: 30, bitrate: 3_000_000 },
]
export const SCREEN_STEPS: readonly VideoStep[] = [
  { id: '360p15', label: '360p', width: 640, height: 360, fps: 15, bitrate: 400_000 },
  { id: '720p5', label: '720p', width: 1280, height: 720, fps: 5, bitrate: 800_000 },
  { id: '720p15', label: '720p', width: 1280, height: 720, fps: 15, bitrate: 1_500_000 },
  { id: '720p30', label: '720p', width: 1280, height: 720, fps: 30, bitrate: 2_000_000 },
  { id: '1080p15', label: '1080p', width: 1920, height: 1080, fps: 15, bitrate: 2_500_000 },
  { id: '1080p30', label: '1080p', width: 1920, height: 1080, fps: 30, bitrate: 5_000_000 },
  { id: '1080p60', label: '1080p', width: 1920, height: 1080, fps: 60, bitrate: 8_000_000 },
]
export const DEFAULT_CAMERA_QUALITY = '720p'
export const DEFAULT_SCREEN_QUALITY = '1080p30'
export const CameraQualitySchema = z.enum(CAMERA_STEPS.map((s) => s.id) as [string, ...string[]])
export const ScreenQualitySchema = z.enum(SCREEN_STEPS.map((s) => s.id) as [string, ...string[]])
export interface VideoQuality { camera: string; screen: string }
export interface CallQuality extends VideoQuality { voice: string }
export const cameraStep = (id: string) => CAMERA_STEPS.find((s) => s.id === id) ?? CAMERA_STEPS.find((s) => s.id === DEFAULT_CAMERA_QUALITY)!
export const screenStep = (id: string) => SCREEN_STEPS.find((s) => s.id === id) ?? SCREEN_STEPS.find((s) => s.id === DEFAULT_SCREEN_QUALITY)!
/** What one viewer of a stream at this step costs in an hour, in GB. */
export const gbPerHour = (step: { bitrate: number }) => (step.bitrate * 3600) / 8 / 1e9

// Voice quality for the whole instance: how much a microphone sends, as
// steps of bitrate, one slider beside the two for video. Voices are one
// channel of Opus, sent only while someone talks. 48 kbps is what calls
// sent before there was a setting (LiveKit's own default), so it stays the
// default. A voice is small beside video: this is for a thin connection at
// one end, or music through a microphone at the other.
export interface VoiceStep { id: string; label: string; bitrate: number; sounds: string }
// A step's label is a bitrate, written the same in every language (kept in English); how it sounds is a phrase for the catalog
const KBPS = { '16k': '16 kbps', '24k': '24 kbps', '32k': '32 kbps', '48k': '48 kbps', '64k': '64 kbps', '96k': '96 kbps' } as const // i18n-english: bitrates
export const VOICE_STEPS: readonly VoiceStep[] = [
  { id: '16k', label: KBPS['16k'], bitrate: 16_000, sounds: tk('Easy to follow, a little thin') },
  { id: '24k', label: KBPS['24k'], bitrate: 24_000, sounds: tk('Clear speech') },
  { id: '32k', label: KBPS['32k'], bitrate: 32_000, sounds: tk('Good speech') },
  { id: '48k', label: KBPS['48k'], bitrate: 48_000, sounds: tk('Full speech') },
  { id: '64k', label: KBPS['64k'], bitrate: 64_000, sounds: tk('Speech with room for music') },
  { id: '96k', label: KBPS['96k'], bitrate: 96_000, sounds: tk('Music through a microphone') },
]
export const DEFAULT_VOICE_QUALITY = '48k'
export const VoiceQualitySchema = z.enum(VOICE_STEPS.map((s) => s.id) as [string, ...string[]])
export const voiceStep = (id: string) => VOICE_STEPS.find((s) => s.id === id) ?? VOICE_STEPS.find((s) => s.id === DEFAULT_VOICE_QUALITY)!

// Call capacity (0.9.0): how much of the machine one server's calls may
// take, and the whole instance's: people in calls at once (across all the
// server's voice channels), cameras on at once, screen shares at once.
export interface CallLimits {
  people: number
  cameras: number
  screens: number
}
export const CALL_LIMIT_MAX = 10_000
export const CallLimitSchema = z.number().int().min(0).max(CALL_LIMIT_MAX)
// A server's own limits (Instance admin → Servers): null means the instance's default.
export const ServerCallLimitsSchema = z.object({
  people: CallLimitSchema.nullable().optional(),
  cameras: CallLimitSchema.nullable().optional(),
  screens: CallLimitSchema.nullable().optional(),
  // Video quality of its own (the steps above)
  cameraQuality: CameraQualitySchema.nullable().optional(),
  screenQuality: ScreenQualitySchema.nullable().optional(),
  // …and voice quality
  voiceQuality: VoiceQualitySchema.nullable().optional(),
})
export type ServerCallLimitsInput = z.infer<typeof ServerCallLimitsSchema>
export type ServerCallLimits = { people: number | null; cameras: number | null; screens: number | null; cameraQuality: string | null; screenQuality: string | null; voiceQuality: string | null }

// How many places are taken, against the limit
export interface CallUsage { used: number; limit: number }
// voice:capacity (0.9.0), to a server's members whenever its calls change,
// and in GET /api/servers/:serverId/voice: what the server's calls use now
// of its limits, and what the whole instance uses of its own.
/**
 * People talking at once in one channel (0.9.18, part seven): what Instance admin → Voice and video says about the
 * ceiling. `proposed`: half of what the load test's "all talking" row carried on a machine this size (`carried`, from
 * `cores`; `projected` where no machine this size was tested and the number is twice the 4-core one). `sized`: when
 * deploy/voice.sh size last proposed it, and for how many cores.
 */
export interface TalkingSize {
  cores: number
  memGb: number
  pi: boolean
  carried: number
  projected: boolean
  proposed: number
  sized: { at: string; cores: number | null } | null
}

/**
 * People in one call (0.9.18, slice 7b): what Instance admin → Voice and video says about the ceiling. A call's cost is
 * its voices forwarded: everyone talking is sent to everyone else. `budget`: the forwarded voices one room carried on a
 * machine this size, `carried` × (`carried` − 1) from the "all talking" row (870 on 2 vCPUs: 30 talking to 29 each).
 * `proposed`: the people that budget leaves room for with the talking ceiling now (`talking`), budget ÷ talking + 1,
 * rounded to 5 (60 with 15 talking on 2 vCPUs, the load test's clean step). `budgetNow`: what the two numbers set now
 * forward at most, talking × (people − 1), which a warning compares with the budget.
 */
export interface CallPeopleSize {
  budget: number
  talking: number
  proposed: number
  budgetNow: number
}

export interface VoiceCapacity {
  serverId: string
  people: CallUsage
  cameras: CallUsage
  screens: CallUsage
  instance: { people: CallUsage; cameras: CallUsage; screens: CallUsage }
}

// ---------------------------------------------------------------- the soundboard (0.9.11)
/** A sound runs five seconds at most and weighs a megabyte at most. */
export const SOUND_MAX_MS = 5000
/** How far over a sound may run and still be kept: a file's length is rarely exact, and Discord's own limit is 5.2 seconds */
export const SOUND_SLACK_MS = 250
export const SOUND_MAX_BYTES = 1024 * 1024
export const SOUND_NAME_MAX = 24
export const SoundNameSchema = z.string().trim().min(1, tk('Give the sound a name')).max(SOUND_NAME_MAX)
/** One of a server's soundboard sounds. */
export interface ServerSound { id: string; name: string; url: string; durationMs: number; bytes: number; createdBy: { id: string; name: string } | null }
/** voice:sound, to everyone in the call: someone played a sound */
export interface VoiceSound { channelId: string; userId: string; sound: { id: string; name: string; url: string; durationMs: number } }

// ---------------------------------------------------------------- stages (0.9.11)
/**
 * A stage room's live state: nothing while it isn't live. The people on
 * stage are heard by everyone; the rest of the call is its audience, and
 * `hands` are the ones asking to speak, oldest first.
 */
export interface StageState {
  live: boolean
  topic: string
  startedAt: string | null
  startedBy: string | null
  /** The scheduled event this stage is, when it was started as one */
  eventId: string | null
  speakers: string[]
  hands: string[]
}
export const STAGE_TOPIC_MAX = 120
export const StageTopicSchema = z.string().trim().min(1, tk('Say what the stage is about')).max(STAGE_TOPIC_MAX)
export const StartStageSchema = z.object({
  topic: StageTopicSchema,
  // The event it is (its Interested people are told it started)
  eventId: z.string().uuid().optional(),
  // Who goes on stage with whoever starts it
  speakers: z.array(z.string().min(1).max(64)).max(20).optional(),
})
/** stage:updated, to everyone who can see the channel */
export interface StageUpdated { serverId: string; channelId: string; stage: StageState }
