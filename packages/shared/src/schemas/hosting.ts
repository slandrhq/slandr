import { z } from 'zod'

/**
 * How the Host role spreads (0.9.20): four ways a User becomes a Host without an Admin making each one, each off until
 * an Admin turns it on (Instance admin → Hosting, for Manage access). Ask to host (a request Manage users answers), Hosts
 * invite Hosts (a monthly number of host invites each, one generation only if chosen), Earned automatically (the
 * conditions the Admin ticks, checked daily and when someone tries to make a server) and New accounts start as Hosts
 * (for a small instance of friends). Every Host is made by one of them, by an Admin, or by a host invite, and keeps
 * how: "Made a Host by…" on Users, the chain from a Host's row, the audit log's Hosting entries.
 */

/** The note someone asking to host may write. */
export const HOST_NOTE_MAX = 300
/** An Admin's reply to a request. */
export const HOST_REPLY_MAX = 300

const days = (max: number, fallback: number) => z.number().int().min(1).max(max).default(fallback)

/** The kinds of condition (Earned automatically's, and who may ask to host), each with its own defaults. */
const conditionsSchema = (d: { age: number; email: boolean; twoStep: boolean; clean: number; member: number; on: Record<'age' | 'clean' | 'member', boolean> }) => z.object({
  // Account at least N days old
  age: z.object({ on: z.boolean().default(d.on.age), days: days(3650, d.age) }).default({}),
  // Email confirmed (left out while the instance sends no email)
  email: z.object({ on: z.boolean().default(d.email) }).default({}),
  // Two-step sign-in on
  twoStep: z.object({ on: z.boolean().default(d.twoStep) }).default({}),
  // No ban, timeout or held message removed in the last N days, in any server or by an instance Admin
  clean: z.object({ on: z.boolean().default(d.on.clean), days: days(3650, d.clean) }).default({}),
  // A member of a server for at least N days
  member: z.object({ on: z.boolean().default(d.on.member), days: days(3650, d.member) }).default({}),
})

export const EarnedConditionsSchema = conditionsSchema({ age: 60, email: true, twoStep: true, clean: 90, member: 30, on: { age: true, clean: true, member: true } })
/**
 * Who may ask to host (changed after the build, 2026-10-27): the same kinds of condition as Earned, their own list and
 * values, so asking can open earlier than Earned's automatic promotion. Lighter by default.
 */
export const AskConditionsSchema = conditionsSchema({ age: 7, email: true, twoStep: false, clean: 30, member: 7, on: { age: true, clean: true, member: true } })
export type EarnedConditions = z.infer<typeof EarnedConditionsSchema>
export const EARNED_CONDITION_KEYS = ['age', 'email', 'twoStep', 'clean', 'member'] as const
export type EarnedConditionKey = (typeof EARNED_CONDITION_KEYS)[number]

/** Who may ask to host: anyone (a User), or only people who meet the conditions the Admin picks. */
export const AskWhos = ['anyone', 'conditions'] as const
export type AskWho = (typeof AskWhos)[number]

export const HostingSettingsSchema = z.object({
  ask: z.object({
    on: z.boolean().default(false),
    // After a decline, they can ask again in this many days; withdrawing costs nothing
    waitDays: z.number().int().min(0).max(365).default(30),
    // Who can ask: anyone, or only people who meet these (the server refuses anyone else)
    who: z.enum(AskWhos).default('anyone'),
    conditions: AskConditionsSchema.default({}),
  }).default({}),
  invite: z.object({
    on: z.boolean().default(false),
    // Host invites each month, for each Host; counted when made, given back when one lapses or is revoked unused
    perMonth: z.number().int().min(1).max(50).default(2),
    // A Host made by another Host's invite can't make host invites
    oneGeneration: z.boolean().default(true),
  }).default({}),
  earned: z.object({ on: z.boolean().default(false), conditions: EarnedConditionsSchema.default({}) }).default({}),
  everyone: z.object({ on: z.boolean().default(false) }).default({}),
})
export type HostingSettings = z.infer<typeof HostingSettingsSchema>

/** The settings as they're kept (instance_settings.hosting, jsonb), with every default filled in. */
export const hostingSettingsOf = (stored: unknown): HostingSettings => {
  const parsed = HostingSettingsSchema.safeParse(stored ?? {})
  return parsed.success ? parsed.data : HostingSettingsSchema.parse({})
}

/** PUT /api/instance/hosting: any of the four ways, and (turning New accounts on) whether the Users already here become Hosts too. */
export const UpdateHostingSchema = z.object({
  ask: z.object({ on: z.boolean(), waitDays: z.number().int().min(0).max(365), who: z.enum(AskWhos), conditions: AskConditionsSchema }).partial().optional(),
  invite: z.object({ on: z.boolean(), perMonth: z.number().int().min(1).max(50), oneGeneration: z.boolean() }).partial().optional(),
  earned: z.object({ on: z.boolean().optional(), conditions: EarnedConditionsSchema.optional() }).optional(),
  everyone: z.object({ on: z.boolean() }).optional(),
  makeUsersHosts: z.boolean().optional(),
})
export type UpdateHostingInput = z.infer<typeof UpdateHostingSchema>

/** POST /api/instance/hosting/preview: who a way would reach now (Earned with these conditions, or every User). */
export const HostingPreviewSchema = z.union([
  z.object({ way: z.literal('earned'), conditions: EarnedConditionsSchema }),
  // Who can ask, with these conditions: how many Users could ask now
  z.object({ way: z.literal('ask'), conditions: AskConditionsSchema }),
  z.object({ way: z.literal('everyone') }),
])

/** How someone became a Host. 'admin': on Users (or before 0.9.20, with no name unless the audit log had it). */
export const HostHows = ['invite', 'request', 'earned', 'new-account', 'admin'] as const
export type HostHow = (typeof HostHows)[number]

/** The line under a Host's rank on Users, and the person's own "why". */
export interface HostMadeView {
  how: HostHow
  /** Whose invite, who said yes, or the Admin; null: unknown (before 0.9.20) or the instance itself */
  by: { id: string; name: string } | null
  /** A Host's own invite (counted in their month), not an Admin's */
  byHost: boolean
  at: string | null
  /** Hosts this one made with their invites who still hold Host */
  made: number
  /** Host taken away: when and by whom (the line keeps the history) */
  ended: { at: string; by: string | null } | null
}

export const AskToHostSchema = z.object({ note: z.string().trim().max(HOST_NOTE_MAX).default('') })
export const AnswerHostRequestSchema = z.object({ reply: z.string().trim().max(HOST_REPLY_MAX).default('') })

/** 'closed': they became a Host another way (or stopped being a User) while it was open; closedReason says how. */
export type HostRequestStatus = 'open' | 'approved' | 'declined' | 'withdrawn' | 'closed'
/** Why an open request closed by itself: how they became a Host, or 'not-a-user' (their rank changed). */
export type HostRequestClosed = HostHow | 'not-a-user'

/** What Earned would check of someone, for the queue: each condition as the instance sets it, and how many servers they're in. */
export interface HostFacts { conditions: EarnedProgress[]; servers: number }

export interface HostRequestView {
  id: string
  user: { id: string; name: string; email: string | null; image: string | null }
  note: string
  status: HostRequestStatus
  createdAt: string
  answeredAt: string | null
  answeredBy: { id: string; name: string } | null
  reply: string | null
  /** A declined one: when they may ask again */
  againAt: string | null
  /** A closed one: why */
  closedReason: HostRequestClosed | null
  facts: HostFacts
}

/** Instance admin → Hosting (GET /api/instance/hosting). */
export interface HostingAdminView {
  settings: HostingSettings
  /** Hosts now, and how each came to be one */
  hosts: number
  byHow: { admin: number; adminInvite: number; hostInvite: number; request: number; earned: number; newAccount: number }
  /** Accounts that hold the User role (the ways reach them) */
  users: number
  /** People with Manage users (who answer requests), the Creator included */
  answerers: number
  /** Open requests */
  open: number
  /** How many became Hosts by Earned automatically and are Hosts by it still */
  earnedCount: number
  emailEnabled: boolean
  defaultServerSlots: number
  /** Changes the ways (Manage access); answers requests (Manage users) */
  canChangeWays: boolean
  canAnswer: boolean
}

export interface HostingPreview { count: number; people: { id: string; name: string }[] }

/** One condition with the person's own progress (Profile, the + and Why?). */
export interface EarnedProgress {
  key: EarnedConditionKey
  ok: boolean
  /** The number the Admin set (days), where there is one */
  days: number | null
  /** Where they are: the account's age in days, the longest membership in days, days since the last trouble (null: none, or no number) */
  have: number | null
  /** The day it will hold by waiting (age, member, clean), else null */
  on: string | null
}

/** Your own side of hosting (GET /api/users/me/hosting). */
export interface MyHosting {
  /** 'user': the ways reach you; 'host': you hold Host; 'other': another rank (an Admin, a Moderator…) */
  rank: 'user' | 'host' | 'other'
  ways: { ask: boolean; invite: boolean; earned: boolean; everyone: boolean }
  /** Your latest request (an open one, or the last answered) */
  request: { id: string; note: string; status: HostRequestStatus; createdAt: string; answeredAt: string | null; reply: string | null; againAt: string | null } | null
  /** You may ask now */
  canAsk: boolean
  /** Who can ask is "only people who meet conditions": those conditions with your progress (while you're a User), else null */
  askConditions: { conditions: EarnedProgress[]; left: number; soonest: string | null } | null
  /** Earned automatically's conditions with your progress (while it's on and you're a User) */
  earned: { conditions: EarnedProgress[]; left: number; soonest: string | null } | null
  /** How you became a Host */
  made: HostMadeView | null
  /** Host invites (Hosts invite Hosts): whether you may make one now, and the month's count */
  invites: { allowed: boolean; unlimited: boolean; used: number; perMonth: number; resetsAt: string; why: 'none-left' | 'generation' | 'off' | null }
  /** What the Dashboard's line says once: approved, declined or earned, not yet seen */
  news: { kind: 'approved' | 'declined' | 'earned'; at: string; reply: string | null; againAt: string | null; conditions: EarnedProgress[] | null } | null
}

/** A Host below another in the chain: whose invite made them (by), and how far down (depth 1: the Host's own). */
export interface HostBelow { id: string; name: string; image: string | null; at: string | null; depth: number; by: string }

/** A Host's chain (Users, "made N"): up to whoever made them, down to the Hosts their invites made. */
export interface HostChainView {
  /** Whoever made them a Host by invite, and whoever made that one, up to the Admin or the Creator who started it */
  up: { id: string; name: string; image: string | null; rank: string; how: HostHow | null; at: string | null }[]
  /** The climb stopped at its limit before reaching an Admin or the Creator */
  upCut: boolean
  me: { id: string; name: string; image: string | null; how: HostHow | null; at: string | null }
  /** The Hosts their invites made who still hold Host, level by level (all of them, whatever one generation says) */
  down: HostBelow[]
  /** The list stopped at its depth limit: there are more below */
  downCut: boolean
  /** Who taking Host away from them reaches (one generation only: their own Hosts; off: everyone below), as the server would demote them */
  takeReaches: HostBelow[]
  takeCut: boolean
  oneGeneration: boolean
  /** Host invites they have left this month (for the line under the chain) */
  left: number | null
}
