import { z } from 'zod'
import { MUTED_FOREVER } from './mention.js'
import { tk } from '../i18n/index.js'

// POST /api/dms: open (or start) a direct message with someone (2.3).
export const OpenDmSchema = z.object({ userId: z.string().min(1).max(64) })

export type OpenDmInput = z.infer<typeof OpenDmSchema>

// Group DMs (2.7, 2.8): up to GROUP_MAX people, the starter included.
export const GROUP_MAX = 10
const people = z.array(z.string().min(1).max(64)).min(1).max(GROUP_MAX - 1)
  .refine((ids) => new Set(ids).size === ids.length, tk('Each person once'))
const groupName = z.string().trim().max(100)

// POST /api/dms/groups: start a group with at least two other people.
export const CreateGroupSchema = z.object({ userIds: people.refine((ids) => ids.length >= 2, tk('A group needs at least two other people')), name: groupName.optional() })
// PATCH /api/dms/:channelId: rename it ('' takes the name away).
export const RenameGroupSchema = z.object({ name: groupName })
// POST /api/dms/:channelId/members: add people.
export const AddGroupMembersSchema = z.object({ userIds: people })

/** A group DM event (2.8), shown as a line in the conversation. */
export interface GroupEvent {
  // 'encrypted', 'unencrypted', 'encryption-waiting' (0.9.2): the conversation's encryption was turned on or off, or waits for someone's keys
  // 'call' (0.9.18, part two): a call in the conversation, its author the person who started it
  // 'e2ee-device-added', 'e2ee-started-over' (0.10.0 E2): written by the instance, its author the person whose device it
  // was: a device of theirs got its first welcome here, or they started their encryption over
  // 'e2ee-restarted' (0.10.0 E3-3): written by the instance, its author the person whose device restarted this
  // conversation's encryption (a new generation of its group)
  kind: 'started' | 'added' | 'removed' | 'left' | 'renamed' | 'encrypted' | 'unencrypted' | 'encryption-waiting' | 'call' | 'e2ee-device-added' | 'e2ee-started-over' | 'e2ee-restarted'
  userIds?: string[]
  // Their names when it happened, for anyone who has since left
  names?: string[]
  name?: string
  call?: CallLine
  // On 'unencrypted' (1.0.0): continued without encryption because this version of Slandr can't encrypt (POST
  // /api/dms/:channelId/unencrypted). The instance switched it, with no sealed turn-off from anyone's device
  unavailable?: true
}

/**
 * A call's line in its conversation (0.9.18, part two): "Mara started a call" while it runs, then "Call · 12 min",
 * "Missed call from Mara" or "Mara missed your call", as each person sees it. The line is the call's message; it
 * changes once, when the call ends (message:edited, with the event).
 */
export interface CallLine {
  video: boolean
  startedAt: string
  // Null while it runs
  endedAt: string | null
  // Who was rung (not the person calling), and who was in the call besides them
  rung: string[]
  joined: string[]
  // Why it ended, when it wasn't its people: encryption was turned on in the conversation ('encrypted') or off
  // ('unencrypted'), and the call wasn't the kind the conversation now has
  reason?: 'encrypted' | 'unencrypted'
}

// How long a call rings before it's a missed call. DM_RING_SECONDS sets it for the tests.
export const DM_RING_SECONDS = 20

// POST /api/dms/:channelId/call: start a call in the conversation (it rings), or join the one running there
// (answering it, if it was ringing you). `video`: you start with your camera on, and it rings as a video call.
// `tab`: the asking page's own id, as for a server's call (0.9.16). `device`: what you're answering on, for the
// note where it was ringing ("Answered on your phone"). `join`: only join the call running there, never start one
// (Join, and a call getting back by itself after a drop): 409 'call-ended' when there's none.
export const CallDevices = ['phone', 'computer'] as const
export type CallDevice = (typeof CallDevices)[number]
export const StartCallSchema = z.object({
  video: z.boolean().optional(),
  join: z.boolean().optional(),
  // Answer from a push notification: the ring's one-time token, which only the person rung can use, once
  answerToken: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).optional(),
  tab: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
  device: z.enum(CallDevices).optional(),
  // An app of 0.9.18 to 0.10.2 that encrypted its calls said so here; 1.0.0 reads nothing of it
  e2ee: z.boolean().optional(),
}).optional()
// POST /api/dms/:channelId/call/ring: ring someone in the group again (from the call)
export const RingAgainSchema = z.object({ userId: z.string().min(1).max(64) })
// POST /api/dms/:channelId/call/decline: `userId` (from a push notification's Decline) must be whoever is signed in
export const DeclineCallSchema = z.object({ userId: z.string().min(1).max(64).optional() }).optional()

/**
 * A call running in a conversation (0.9.18, part two), as its people are told it (dmcall:state, GET /api/dms/calls).
 * Who is in it comes with voice:join and voice:leave, as for a server's call. `declined`: in a group, the people who
 * declined (its call page lists them); in a DM it's always empty, so a decline reads to the caller as no answer.
 * `unanswered` (to the caller alone, with call null): it rang out and nobody answered.
 */
export interface DmCall {
  channelId: string
  startedBy: string
  startedAt: string
  video: boolean
  // Still ringing: until when (ISO), and in a group who (a DM's is never said, so a call never shows you're online)
  ringingUntil: string | null
  ringing: string[]
  declined: string[]
  // A DM's call with one person left in it ends then (ISO), unless someone comes back
  aloneUntil: string | null
  // Encrypted end to end (an encrypted conversation's call): its key comes from the conversation's keys
  encrypted: boolean
}
export interface DmCallState { channelId: string; call: DmCall | null; unanswered?: boolean }

/** dmcall:ring, to every app and device of the person rung: the card with Decline, With camera and Answer. */
export interface DmCallRing {
  channelId: string
  from: { id: string; name: string; image: string | null }
  // A group: its name ('' until named) and its other people's names, for the card's title
  group: { name: string; people: string[] } | null
  video: boolean
  // When it stops ringing (ISO)
  until: string
  // The conversation is muted (0.9.18, part six): the card shows, quietly, and a missed call doesn't notify
  silent: boolean
}
/**
 * dmcall:ring_ended, to every app and device of the person who was rung: stop ringing. 'answered' (on another of
 * your devices: `device` says which), 'declined' (you did, somewhere), 'missed', 'cancelled' (the caller hung up),
 * 'ended' (the call ended while it rang, or you can't be in it any more).
 */
export interface DmCallRingEnded {
  channelId: string
  why: 'answered' | 'declined' | 'missed' | 'cancelled' | 'ended'
  device?: CallDevice
}
/** friends:call, to someone's friends: whether they're in a call in a DM or a group now, never with whom. */
export interface FriendCall { userId: string; inCall: boolean }

// PUT /api/dms/:channelId/mute (0.9.18): mute a conversation for you, for one of the times the menus offer (as a
// server's or a channel's), or until you turn it back on; null unmutes it.
export const MUTE_DURATIONS = ['15m', '1h', '8h', '24h', 'forever'] as const
export type MuteDuration = (typeof MUTE_DURATIONS)[number]
export const MUTE_DURATION_MS: Record<MuteDuration, number | null> = { '15m': 15 * 60_000, '1h': 3_600_000, '8h': 8 * 3_600_000, '24h': 24 * 3_600_000, forever: null }
export const MuteConversationSchema = z.object({ duration: z.enum(MUTE_DURATIONS).nullable() }).strict()
/** When a mute of this length, starting now, runs out (MUTED_FOREVER for until you turn it back on). */
export const muteEnds = (duration: MuteDuration, now = Date.now()) => {
  const ms = MUTE_DURATION_MS[duration]
  return ms === null ? MUTED_FOREVER : new Date(now + ms).toISOString()
}

/**
 * reads:changed (0.9.18), to your own devices: where you've read to moved on purpose, back (a message marked
 * unread) or forward (a whole server marked as read). `serverId` null is a conversation (reload your DM list);
 * otherwise that server's channels whose place moved, and whether a thread's did.
 */
export interface ReadsChanged {
  kind: 'unread' | 'read'
  serverId: string | null
  channelIds: string[]
  threads?: boolean
}
