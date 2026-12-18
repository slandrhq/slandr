import { z } from 'zod'
import { LinkRulesSchema, RaidRulesSchema, SpamRulesSchema, type FilterView, type LinkRules, type LinkWhy, type RaidRules, type SpamRules } from './filters.js'
import { TalkLimitSchema } from './voice.js'
import { tk } from '../i18n/index.js'

// Keeping servers safe (0.6.0): reports, timeouts, slow mode, the
// new-member wait, spam limits, lockdown and word filters.

export const ReportReasons = ['spam', 'harassment', 'explicit', 'illegal', 'other'] as const
export type ReportReason = (typeof ReportReasons)[number]

/** A report's reason in words (phrases for the catalog, translated where drawn) */
export const REPORT_REASON_LABELS: Record<ReportReason | 'filter' | 'spam-limit' | 'link-rule', string> = {
  spam: tk('Spam'),
  harassment: tk('Harassment or hate'),
  explicit: tk('Something sexual or violent'),
  illegal: tk('Something illegal'),
  other: tk('Something else'),
  filter: tk('Word filter'),
  'spam-limit': tk('Spam limit'),
  'link-rule': tk('Link rule'),
}

/** What opens a format-2 message's franking commitment (0.9.18): its franking key and its body, base64 */
export const FrankOpeningSchema = z.object({
  key: z.string().length(44).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  body: z.string().min(4).max(32_100).regex(/^[A-Za-z0-9+/]+={0,2}$/),
})
/**
 * What the instance found when it checked a reported encrypted message (0.9.18): `match`, the words are what its
 * sender's device sealed; `none`, it was sent in the format before 0.9.18, which has no commitment to check; `mismatch`,
 * the words don't open the commitment (kept, and flagged).
 */
export type FrankCheck = 'match' | 'none' | 'mismatch'

/** Reporting a message (in a server, DM or group DM) or a person (3.47). */
export const CreateReportSchema = z.object({
  messageId: z.string().uuid().optional(),
  userId: z.string().min(1).max(64).optional(),
  // Where a person was reported from: a server's member list or card
  serverId: z.string().uuid().optional(),
  // A public server (0.9.10), reported from its card or page, to the instance's Admins
  publicServerId: z.string().uuid().optional(),
  reason: z.enum(ReportReasons),
  details: z.string().trim().max(500).optional(),
  // An encrypted message's words as the reporter's device showed them, with their openings (0.9.2 to 0.10.2). Taken
  // only to be refused (1.0.0: 409 ENCRYPTION_UNAVAILABLE), so an older app's report isn't filed without them
  revealed: z.object({
    text: z.string().max(8000),
    opening: FrankOpeningSchema.optional(),
    before: z.array(z.object({ messageId: z.string().uuid(), text: z.string().max(8000), opening: FrankOpeningSchema.optional() })).max(5).default([]),
  }).optional(),
  // A person reported again (0.9.18): take back the notes you added before, then add this one (if any)
  clearNotes: z.boolean().optional(),
}).refine((r) => Number(!!r.messageId) + Number(!!r.userId) + Number(!!r.publicServerId) === 1, { message: tk('Report a message, a person or a public server') })

export type CreateReportInput = z.infer<typeof CreateReportSchema>

/** How a report is closed: acted on (the action itself goes in the audit log) or dismissed. */
export const ResolveReportSchema = z.object({ outcome: z.enum(['acted', 'dismissed']) })

/** A report as a moderator sees it (4.7, 6.12). */
export interface ReportView {
  id: string
  scope: 'server' | 'instance'
  serverId: string | null
  serverName: string | null
  // 'link' (0.9.12): what a link rule caught
  kind: 'message' | 'user' | 'filter' | 'spam' | 'server' | 'link'
  reason: string
  status: 'open' | 'closed'
  outcome: 'acted' | 'dismissed' | null
  createdAt: string
  handledAt: string | null
  passedUp: boolean
  // What was reported, as it was then
  target: { id: string | null; name: string; joinedAt: string | null } | null
  // A person reported (0.9.18): their profile when first reported (it may have changed since). `image` is the report's
  // own copy of their picture (served only to those handling it), a letter avatar, or null
  profile?: ReportedProfile
  /** The person reported handles these reports themselves (an Admin, a moderator here): they can't see it (0.9.18) */
  aboutHandler?: boolean
  /** It's about you, and nobody else can handle it (0.9.18): shown without who reported it or what they said */
  aboutYou?: boolean
  message: {
    id: string | null; channelId: string | null; channelName: string | null; where: string; content: string; at: string; stillThere: boolean
    /** Where, as the queue says it beside the name (0.9.20: "in #general"), in the reader's language like `where` */
    whereShort?: string
    /** From an encrypted conversation (0.9.2): the text is what the reporter's device showed, which the instance can't check against what was sent */
    revealed?: boolean
    /** The messages just before it, shown the same way; who sent each and when is the server's own record */
    context?: { authorName: string; content: string; at: string; checked?: FrankCheck }[]
    /** What the instance found when it checked the words against what was sent (0.9.18); absent on a report from before then */
    checked?: FrankCheck
  } | null
  // Who reported it and what they said (never shown to the person reported)
  // `at` is when they last reported it; a person's report (0.9.18) also has each reporter's notes, with their times, and
  // the profile as that reporter saw it
  reporters: { id: string; name: string; reason: string; details: string | null; at: string; notes?: { text: string; at: string }[]; profile?: ReportedProfile }[]
}

/** A person's profile as it was when reported (0.9.18). */
export interface ReportedProfile { name: string; image: string | null; bio: string | null; at: string }

/** Your own open report about someone (0.9.18), for the dialog when you report them again. */
export interface MyReportView { reason: string; notes: { text: string; at: string }[]; at: string }

// ------------------------------------------------------------------ timeouts
export const TIMEOUT_MINUTES = [1, 10, 60, 1440, 10080] as const

export const TimeoutSchema = z.object({
  minutes: z.number().int().min(1).max(10080),
  reason: z.string().trim().max(200).optional(),
})

// ------------------------------------------------------------------ server safety (4.8)
export const NEW_MEMBER_WAITS = [0, 10, 60, 1440] as const
export const SLOW_MODE_SECONDS = [0, 5, 10, 30, 60, 300, 900, 3600] as const

export const UpdateSafetySchema = z.object({
  newMemberWaitMinutes: z.union([z.literal(0), z.literal(10), z.literal(60), z.literal(1440)]).optional(),
  newMemberNeedsEmail: z.boolean().optional(),
  spamLimits: z.boolean().optional(),
  lockdown: z.boolean().optional(),
  // 0.9.12: the numbers a server judges by, and its link rules; each is sent whole
  spam: SpamRulesSchema.optional(),
  raid: RaidRulesSchema.optional(),
  links: LinkRulesSchema.optional(),
  // "Not a raid": the alert is put away
  raidAlert: z.literal(false).optional(),
  // People talking at once (0.9.18, part seven): what a new voice channel starts with (null: off, the instance's number holds)
  talkLimitDefault: TalkLimitSchema.optional(),
})

export interface SafetySettings {
  newMemberWaitMinutes: number
  newMemberNeedsEmail: boolean
  spamLimits: boolean
  lockedDownAt: string | null
  lockedDownBy: string | null
  /** When a lockdown that started by itself lifts by itself (0.9.12); null: when a moderator lifts it */
  lockedDownUntil: string | null
  spam: SpamRules
  raid: RaidRules
  links: LinkRules
  /** The server's filters, then the instance's (those come without their words) */
  filters: FilterView[]
  /** A raid spotted and not yet put away */
  raidAlert: RaidAlert | null
  /** The instance's list of scam sites, for the Links page: how many, and when it was fetched; null when it keeps none */
  scamList: { count: number; fetchedAt: string | null } | null
  /** People talking at once (0.9.18, part seven): what a new voice channel starts with (null: off), and the instance's ceiling it stays under */
  talkLimitDefault: number | null
  talkingCeiling: number
  /**
   * What holds, where an instance Admin's Safety settings kept on asks for more than the server's own (0.9.21): the longer
   * wait, and locking down by itself if either says so; null where the server's own settings are what holds
   */
  atLeast?: { newMemberWaitMinutes: number; autoLockdown: boolean } | null
}

/**
 * A burst of joins a server's moderators are told about (0.9.12). Voice (0.9.18, part seven): how many who joined in
 * the last hour are in its calls now (`inVoice`), and the mute of them, while it holds: who pressed it and how many
 * it muted (later arrivals included).
 */
export interface RaidAlert { at: string; count: number; seconds: number; inVoice?: number; voiceMute?: { by: string | null; count: number; at: string } | null }

/** Someone who joined in the last hour and is in voice now (0.9.18, part seven): who the raid mute would mute. */
export interface RaidVoicePerson { id: string; name: string; image: string | null; joinedAt: string; channelId: string; channelName: string; state: 'talking' | 'line' | 'listening' | 'muted' }

/** Who joined in a raid, for the moderators to look through one at a time. */
export interface RaidJoiner { id: string; name: string; image: string | null; joinedAt: string; accountCreatedAt: string; otherServers: number }

/** Why someone can't post right now (the composer says so, 3.48). */
export interface PostingLimit {
  // LOCKDOWN (0.9.18, part seven): the server is locked down after a burst of joins, and you joined during it
  // HELD_MEMBER (0.9.18, part four): a moderator looks at your account before you post here
  // PAUSED (0.9.21): an instance Admin paused posting in the server, for everyone in it (`reason`: the Admin's words)
  code: 'TIMED_OUT' | 'NEW_MEMBER' | 'NEW_MEMBER_EMAIL' | 'SLOW_MODE' | 'WORD_FILTER' | 'LINK_RULE' | 'SPAM_LIMIT' | 'RULES_NOT_ACCEPTED' | 'LOCKDOWN' | 'HELD_MEMBER' | 'PAUSED'
  // When it ends (timeouts, the new-member wait, slow mode; a filter or link rule that also timed the sender out)
  until?: string
  seconds?: number
  // SLOW_MODE (0.10.0): it's an edit that waits, not a new message
  edit?: boolean
  // A filter (0.9.12): the word it caught, when the filter is the server's own; an instance's list isn't shown
  word?: string
  whose?: 'server' | 'instance'
  // A link rule (0.9.12): which one
  why?: LinkWhy
  minutes?: number
  /** The sentence for the sender, when the limit brings its own */
  text?: string
  /** Posting paused (0.9.21): the instance Admin's reason, shown to everyone in the server */
  reason?: string | null
}

/** Something to tell someone once (3.50). */
export interface UserNotice {
  id: string
  // 'event' (0.9.11): something you marked Interested is starting
  // 'held' (0.9.12): a message of yours that was held was turned down or dropped; 'raid': a burst of joins, for moderators
  // 'mail-server' (0.9.13): a mail server proposed, answered, turned off or changed (the Creator, and whoever proposed it)
  // 'sign-in' (0.9.18): a connected account dropped because its OpenID Connect provider now points at another issuer
  // 'video' (0.9.19, part twelve): a video of yours couldn't be prepared (your message keeps saying so)
  // 'discord-import' (0.9.19): a server you imported from Discord is here ('archive-ready' stays an archive's, made or imported)
  kind: 'report-reviewed' | 'settings-locked' | 'webhook-off' | 'archive-ready' | 'public-server' | 'event' | 'held' | 'raid' | 'mail-server' | 'sign-in' | 'video' | 'discord-import'
  text: string
  createdAt: string
  /** A held message that wasn't posted (0.9.12), given back so its text isn't lost */
  held?: { channelName: string | null; content: string; note: string | null; sentAt: string; dropped: boolean }
  /** Live only (0.9.14): the unseen notices about the same thing that this one replaces, marked seen as it was written */
  replaces?: string[]
}
