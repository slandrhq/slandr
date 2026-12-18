import { CreatePollSchema } from './polls.js'
import { z } from 'zod'
import { UserSchema } from './user.js'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'

/** Files one message can carry (3.18). */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10

export const AttachmentSchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int(),
})

export const MessageSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  // null once the author deletes their account — render as "Deleted User".
  authorId: z.string().nullable(),
  author: UserSchema.nullable().optional(),
  content: z.string().max(4000),
  attachments: z.array(AttachmentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).default([]),
  editedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  // Optimistic UI fields (client-only)
  pending: z.boolean().optional(),
  failed: z.boolean().optional(),
  nonce: z.string().uuid().optional(),
})

/** The longest a picture's alt text may be (0.9.18) */
export const ALT_TEXT_MAX = 1000
export const AltTextSchema = z.string().trim().max(ALT_TEXT_MAX, tk('Alt text is {{max, number}} characters at most', FILLED_IN_LATER))

/** The longest an encrypted message's content (base64 ciphertext of up to 4,000 characters, its files' keys and names, and format 2's commitment and padding) can be. */
export const E2EE_CONTENT_MAX = 34_000

export const SendMessageSchema = z.object({
  nonce: z.string().uuid(),
  channelId: z.string().uuid(),
  // trim first, so a message of only spaces counts as empty
  // An encrypted message's content is ciphertext, which is longer than what was typed
  content: z.string().trim().max(E2EE_CONTENT_MAX).default(''),
  // An end-to-end encrypted message (0.9.2): the epoch whose key encrypted it. The server stores it and can't read the content.
  e2ee: z.object({ epoch: z.number().int().min(1).max(2_000_000_000) }).optional(),
  // A reply in this message's thread (3.2)
  parentId: z.string().uuid().optional(),
  // Files uploaded for it first (POST /api/attachments)
  attachmentIds: z.array(z.string().uuid()).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  // A poll (0.7.5): the message's content becomes its question
  poll: CreatePollSchema.optional(),
  // A post in a forum (0.9.11): its title, and its tags
  title: z.string().trim().min(1).max(100).optional(),
  tagIds: z.array(z.string().uuid()).max(5).optional(),
  // Alt text for its pictures (0.9.18), by attachment id; and Sensitive: its pictures blurred until someone chooses Show
  alts: z.record(z.string().uuid(), AltTextSchema).optional(),
  sensitive: z.boolean().optional(),
}).refine((m) => m.content.length > 0 || (m.attachmentIds?.length ?? 0) > 0 || !!m.poll, { message: tk('Message cannot be empty'), path: ['content'] })
  .refine((m) => !!m.e2ee || m.content.length <= 4000, { message: tk('Message is too long'), path: ['content'] })

// POST /api/messages/:messageId/forward (0.9.11): a copy of a message you can read, to up to five
// places you can post in, with a line of your own
export const FORWARD_PLACES_MAX = 5
export const ForwardMessageSchema = z.object({
  to: z.array(z.string().uuid()).min(1).max(FORWARD_PLACES_MAX),
  note: z.string().trim().max(4000).default(''),
})
export type ForwardMessageInput = z.infer<typeof ForwardMessageSchema>
/**
 * What a forwarded message carries: who wrote the original (null once their account is gone; `authorName`
 * is their name when it was forwarded), what it said, when, and where it came from while that exists.
 * `source` is ids only: an app shows the channel's name, and a way back, to those who can see it.
 */
export interface ForwardInfo {
  author: { id: string; name: string; image: string | null; bot?: boolean } | null
  authorName: string
  content: string
  sentAt: string
  source: { serverId: string | null; channelId: string; messageId: string | null } | null
}
/** One place a forward was sent to: the new message, or why not there */
export interface ForwardResult { channelId: string; messageId?: string; error?: string; code?: string }

// GET /api/servers/:serverId/channels/:channelId/messages
// Pages go backwards in time: pass the oldest id you have as `before`.
/** At most this many ranges in one ask of GET /api/dms/:channelId/deleted (0.10.0 E3-5) */
export const DELETED_RANGES_MAX = 50
/**
 * How many deleted messages the instance counts in one range at most (0.10.0 E3-5 fix round 1, C5): past this, the
 * range answers `more` instead of every author's count, and covers any skip in it (a device's skip that needs more than
 * this many explained counts no further: lib/e2ee/gaps.ts). So one range costs the instance this many rows at most,
 * however long the conversation's history
 */
export const DELETED_COUNT_MAX = 1000
/**
 * GET /api/dms/:channelId/deleted (0.10.0 E3-5 slice 5, decision E-D5): `ranges`, "a:b,c:d…", pairs of message ids, at
 * most DELETED_RANGES_MAX; for each, how many encrypted messages of each author the instance holds deleted strictly
 * between the two (":b", no first id: from the conversation's start to b). A device asks only for a skip in a sender's
 * counter the listing doesn't explain
 */
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const DeletedRangesQuerySchema = z.object({
  ranges: z.string().max(DELETED_RANGES_MAX * 74 + 50).transform((v, ctx) => {
    const pairs = v.split(',').map((p) => p.split(':'))
    if (!pairs.length || pairs.length > DELETED_RANGES_MAX || pairs.some((p) => p.length !== 2 || (p[0] !== '' && !uuidRe.test(p[0])) || !uuidRe.test(p[1]))) { ctx.addIssue({ code: 'custom', message: 'ranges' }); return z.NEVER }
    return pairs.map(([from, to]) => ({ from: from.toLowerCase(), to: to.toLowerCase() }))
  }),
})
/**
 * Its answer: for each range asked, in order, each author's count of encrypted messages deleted between its ends (none:
 * empty), counted only from when the asker joined the conversation; `more` where there are more than DELETED_COUNT_MAX,
 * the counts then of the first DELETED_COUNT_MAX only (fix round 1)
 */
export interface DeletedRanges { ranges: { from: string; to: string; deleted: { authorId: string; n: number }[]; more?: true }[] }

export const MessageHistoryQuerySchema = z.object({
  before: z.string().uuid().optional(),
  // Newer than this message, oldest first (catching up after a jump, 0.7.0)
  after: z.string().uuid().optional(),
  // The messages around this one: a search result or a pin, however old (0.7.0)
  around: z.string().uuid().optional(),
  // Where you'd read up to, as a time (0.9.13): the messages around the first one from someone else after it,
  // as `around` gives them; the newest page when there is none
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).refine((q) => [q.before, q.after, q.around, q.since].filter(Boolean).length <= 1, { message: tk('Use one of before, after, around or since') })

/**
 * GET .../messages/:messageId/thread (0.10.2): with `replies`, only the newest that many replies (a gallery's viewer
 * asks for 30); with `before` as well, the that many just before that reply. The answer's `earlier` says how many
 * replies come before the ones it carries (0 when it carries them all).
 */
export const ThreadQuerySchema = z.object({
  replies: z.coerce.number().int().min(1).max(100).optional(),
  before: z.string().uuid().optional(),
}).refine((q) => !q.before || q.replies, { message: tk('Use before with replies'), path: ['before'] })
/** How many replies a gallery's viewer draws at first, and how many more each Show earlier replies adds (0.10.2). */
export const THREAD_REPLIES_VIEWER = 30

export const EditMessageSchema = z.object({
  content: z.string().trim().min(1, tk('Message cannot be empty')).max(E2EE_CONTENT_MAX),
  e2ee: z.object({ epoch: z.number().int().min(1).max(2_000_000_000) }).optional(),
}).refine((m) => !!m.e2ee || m.content.length <= 4000, { message: tk('Message is too long'), path: ['content'] })

// PUT .../messages/:messageId/pin (3.1): pin it, or change whether its
// thread takes replies.
export const PinMessageSchema = z.object({
  allowReplies: z.boolean().default(true),
})

export type Attachment = z.infer<typeof AttachmentSchema>
export type Message = z.infer<typeof MessageSchema>
export type SendMessageInput = z.infer<typeof SendMessageSchema>
export type EditMessageInput = z.infer<typeof EditMessageSchema>

// PATCH /api/attachments/:id (0.9.18): its alt text, by its sender, before it's sent or after ('' takes it away)
export const AttachmentAltSchema = z.object({ altText: AltTextSchema })
// PUT /api/attachments/order (0.10.2): a posted message's files in a new order, by its author: every one of them, once
export const AttachmentOrderSchema = z.object({
  messageId: z.string().uuid(),
  attachmentIds: z.array(z.string().uuid()).min(1).max(MAX_ATTACHMENTS_PER_MESSAGE),
})
export type AttachmentOrderInput = z.infer<typeof AttachmentOrderSchema>
// PUT .../messages/:messageId/sensitive (0.9.18): Manage threads or Manage messages marks a message's pictures Sensitive, or not
export const SensitiveSchema = z.object({ sensitive: z.boolean() })
/** message:files (0.9.18): a message's pictures as they are now (their alt text), and whether it's Sensitive */
export interface MessageFilesEvent { id: string; channelId: string; parentId: string | null; attachments: AttachmentInfo[]; sensitive: boolean }

// ---------------------------------------------------------------- reactions (3.17)
/** The most different emoji one message can carry. */
export const MAX_REACTIONS_PER_MESSAGE = 20

// Intl.Segmenter isn't in this package's TypeScript library settings; every supported runtime has it.
type Segmenter = { segment(text: string): Iterable<unknown> }
const SegmenterCtor = (globalThis.Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => Segmenter }).Segmenter
const segmenter = SegmenterCtor ? new SegmenterCtor(undefined, { granularity: 'grapheme' }) : null

/**
 * One way of writing each emoji, so 👍 and 👍 with a presentation selector
 * (U+FE0F) are the same reaction: the selector goes after exactly those
 * characters that need it to show as emoji (❤️, ☺️, 1️⃣, the 🏳️ in 🏳️‍🌈),
 * as Unicode's fully-qualified forms have it, and nowhere else.
 */
export function normalizeEmoji(value: string): string {
  const chars = [...value.replace(/\ufe0f/g, '')]
  let out = ''
  chars.forEach((c, i) => {
    out += c
    const next = chars[i + 1]
    const skinTone = next !== undefined && /[\u{1F3FB}-\u{1F3FF}]/u.test(next)
    if (/\p{Emoji}/u.test(c) && !/\p{Emoji_Presentation}/u.test(c) && !/\p{Emoji_Modifier}/u.test(c) && c !== '\u200d' && !skinTone) out += '\ufe0f'
  })
  return out
}

/** One emoji: a single character as people see it (skin tones, flags and families included), and a pictograph. */
export function isReactionEmoji(value: string): boolean {
  if (!value || value.length > 64) return false
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value)) return false
  if (/[\p{L}\p{N}\s]/u.test(value.replace(/[#*0-9]\ufe0f?\u20e3/gu, ''))) return false
  return segmenter ? [...segmenter.segment(value)].length === 1 : true
}

export interface ReactionSummary {
  emoji: string
  count: number
  // Whether you're one of them
  me: boolean
}

/** A reaction added or taken away, as the channel hears it. */
export interface ReactionEvent {
  messageId: string
  channelId: string
  parentId: string | null
  emoji: string
  userId: string
  added: boolean
  count: number
}

// ---------------------------------------------------------------- attachments (3.18, 3.19)
/** The choices for the largest file people can attach (6.7), in MB. */
export const ATTACHMENT_LIMITS_MB = [5, 10, 25, 50, 100] as const

/** A file in a message, as the client sees it. */
export interface AttachmentInfo {
  id: string
  filename: string
  contentType: string
  bytes: number
  // Images are shown in the message; everything else is a download card
  image: boolean
  width: number | null
  height: number | null
  // Where to get it (and a smaller copy of a large image to show)
  url: string
  previewUrl: string | null
  /** What's in a picture, for someone who can't see it (0.9.18): written by its sender, null when they didn't */
  altText: string | null
  /** Sealed on the sender's device (0.9.2): the server holds ciphertext, and the message carries its name, type and key */
  encrypted?: boolean
  /**
   * A video that plays in the page (0.9.18): an MP4 or WebM the server recognised by its content and copied without its
   * metadata. `previewUrl` is its cover frame, width and height its picture's; only these are served to play inline
   */
  video?: { duration: number }
  /**
   * Removed to make room (0.9.18, Instance admin → Storage): the message keeps "File removed to make room" with the name
   * and size it had; its address answers 410
   */
  removed?: { reason: 'room'; at: string }
  /**
   * A video waiting its turn (0.9.19, part twelve): 'preparing' until its clean copy is made (nothing to fetch yet;
   * width and height are its picture's when known, for the "Preparing video…" box), 'failed' when none could be (its
   * original deleted, nothing kept). Absent once it's ready, and for everything else
   */
  state?: 'preparing' | 'failed'
}

/** A video job's state (0.9.19, part twelve, the server's video_jobs). */
export type VideoJobState = 'waiting' | 'preparing' | 'done' | 'failed'
/**
 * Why a video couldn't be prepared: ffmpeg couldn't read it, a step was cut off twice, its copy was over the limit, an
 * image scanner refused its cover, a tour's H.265 or length, something else went wrong, or its original was gone.
 */
export type VideoFailReason = 'unreadable' | 'cut-off' | 'too-large' | 'refused' | 'hevc' | 'long' | 'error' | 'gone' | 'no-keyframe'
/** Where a video stands in the queue, for the tray's "Waiting its turn · 2 ahead" (ahead: the videos before it). */
export interface VideoQueuePlace { state: 'waiting' | 'preparing'; ahead: number }
/**
 * VIDEO_JOB, to a video's sender (0.9.19, part twelve): its place while it waits ('waiting' with `ahead`, or
 * 'preparing'), then 'ready' or 'failed' with the attachment as it is now. A tour's carries the server's tour settings.
 */
export type VideoJobUpdate =
  | { kind: 'attachment'; id: string; state: 'waiting' | 'preparing' | 'ready' | 'failed'; ahead?: number; attachment?: AttachmentInfo; reason?: VideoFailReason }
  | { kind: 'tour'; serverId: string; state: 'waiting' | 'preparing' | 'ready' | 'failed'; ahead?: number; reason?: VideoFailReason }
