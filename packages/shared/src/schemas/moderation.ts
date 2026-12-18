import { z } from 'zod'
import { tk } from '../i18n/index.js'

// PUT /api/servers/:serverId/bans/:userId. The reason is shown to the
// person banned (3.7) and on the Bans page.
export const BanSchema = z.object({
  reason: z.string().trim().max(300).optional().transform((r) => r || null),
  // A ban with a length (0.9.12): when it ends by itself; without it, until someone lifts it
  expiresAt: z.string().datetime().nullish().refine((d) => !d || (Date.parse(d) > Date.now() && Date.parse(d) < Date.now() + 5 * 366 * 86_400_000), tk('A time ahead, within five years')),
  // Also delete what they wrote in the last so many hours, in every channel
  deleteHours: z.union([z.literal(0), z.literal(1), z.literal(24), z.literal(168)]).optional(),
})

/** Changing how long someone stays banned. */
export const BanLengthSchema = BanSchema.pick({ expiresAt: true })

export type BanInput = z.input<typeof BanSchema>

/**
 * Bans for good come up for review (0.9.21): twelve months after a ban was made or last kept, and if nobody keeps or
 * lifts it within 30 days, what it keeps to spot a new account of theirs is deleted (the ban itself stays), and a
 * deleted account's ban goes entirely. A timed ban ends by itself and never comes up.
 */
export const BAN_REVIEW_MONTHS = 12
export const BAN_REVIEW_GRACE_DAYS = 30

/** POST …/bans/:userId/keep, …/kept-bans/:keptId/keep (and the instance's): why it stays, written with who kept it. */
export const KeepBanSchema = z.object({
  reason: z.string().trim().min(1, tk('Say why it stays')).max(300),
})

/**
 * Where a ban for good stands in its review (0.9.21), on each row of a server's GET /bans (and `deleted`), and the
 * instance's: when it's next up for review (null: not a ban for good, or its signals already went unreviewed), when it
 * was last kept, why and by whom, and when what it kept was deleted because nobody reviewed it.
 */
export interface BanReview {
  reviewDueAt: string | null
  keptAt: string | null
  keptReason: string | null
  keptBy: { id: string; name: string } | null
  signalsDroppedAt: string | null
}

// What `server:removed` tells the person removed or banned.
export interface ServerRemoval {
  serverId: string
  serverName: string
  banned: boolean
  reason: string | null
  // A ban with a length (0.9.12): when it ends by itself
  expiresAt?: string | null
  // Done by an instance Admin from the Moderator view, not by the server's own people
  byAdmin?: boolean
}

// ---------------------------------------------------------------- ban evasion (0.9.18, part four)

/**
 * A device's mark: a random id the app keeps on each device (the browser's storage, the desktop app's keychain), sent
 * at sign-in and as it joins a server. The instance keeps only an HMAC of it, on the session it came with.
 */
export const DeviceMarkSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/)

/** POST /api/instance/users/:userId/deactivate. For abuse: what would let them sign up again is kept (the instance's ban). */
export const AdminDeactivateSchema = z.object({
  forAbuse: z.boolean().optional().default(false),
  reason: z.string().trim().max(300).optional().transform((r) => r || null),
})

/**
 * Who a match points at, and their ban as the Bans page has it: never which signal matched. `deleted`: the account was
 * deleted while banned (its name as it was, no id), and the ban is kept until it ends.
 */
export interface BanMatchBan {
  user: { id: string | null; name: string; image: string | null }
  deleted?: boolean
  reason: string | null
  createdAt: string
  expiresAt: string | null
  bannedBy: { id: string; name: string } | null
}

/**
 * Whether whoever asks may end a ban (0.10.0 F9): change its length, lift it, Let in or Not them, which lift it for the
 * one matched. The rank rule on the ban's maker; `cantChange` the reason, in the asker's words, when not.
 */
export interface BanChange {
  canChange?: boolean
  cantChange?: string
}

/**
 * An account that may belong to someone banned from this server (GET /api/servers/:serverId/ban-matches), for whoever
 * holds Ban members. 'strong' holds them (they can't post, and listen only in voice) until Ban or Let in; 'weak' (a
 * network address alone) only flags.
 */
export interface BanMatchView extends BanChange {
  id: string
  strength: 'strong' | 'weak'
  createdAt: string
  member: { id: string; name: string; image: string | null; joinedAt: string; accountCreatedAt: string }
  ban: BanMatchBan
}

/** The same for the Admins (GET /api/instance/flagged): an account signed in on a device of one deactivated for abuse. */
export interface FlaggedAccountView extends BanChange {
  id: string
  createdAt: string
  account: { id: string; name: string; image: string | null; accountCreatedAt: string; deactivatedAt: string | null }
  ban: BanMatchBan
}

/**
 * A ban whose account was deleted while it held (0.9.18, part four): kept, with the name the account had, until it ends
 * (lifted, or its length running out; an instance ban for abuse until an Admin removes it). In a server's GET /bans as
 * `deleted`, and on Instance admin → Reports → Flagged for the instance's.
 */
export interface KeptBanView extends BanReview, BanChange {
  id: string
  name: string
  reason: string | null
  createdAt: string
  expiresAt: string | null
  deletedAt: string
  bannedBy: { id: string; name: string } | null
}
