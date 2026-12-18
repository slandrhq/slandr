import { z } from 'zod'
import { Permissions } from '../constants/permissions.js'
import { SLOW_MODE_SECONDS } from './safety.js'
import type { FilterAction, FilterInput, LinkRules, RaidRules } from './filters.js'
import { tk } from '../i18n/index.js'
import { inEnglish, type Translate } from '../i18n/words.js'

/**
 * Settings locked by an instance Admin (0.9.0): an Admin sets one of a
 * server's settings to a value and locks it, for one server or as a default
 * for every server (a server's own lock wins). In Server settings the
 * locked control stays visible but can't be changed, with "Locked by an
 * instance Admin" and the Admin's reason; the server refuses changes too.
 * A locked permission can't be held by any of the server's roles, nor by
 * the Principal: the instance overrides a server's own settings.
 */
export const LOCK_KEYS = ['name', 'icon', 'invites', 'video', 'files', 'onboarding', 'theme', 'posting', 'slowMode', 'mentions', 'safety'] as const
export type LockKey = (typeof LOCK_KEYS)[number]

/**
 * Locks set for one server at a time only, never as every server's default (0.9.21): pausing posting in every server
 * at once would be pausing the whole instance, which isn't a lock. PUT /api/instance/locks refuses them without a server.
 */
export const ONE_SERVER_LOCKS: readonly LockKey[] = ['posting']

export const INVITE_EXPIRY_HOURS = [1, 6, 24, 168] as const

export const LockValueSchemas = {
  // The server's name is this, and stays so.
  name: z.object({ name: z.string().trim().min(1).max(100) }),
  // The icon can't be changed (what it is now stays).
  icon: z.object({}),
  // Who may make invites: anyone with Create invites, only those with Manage
  // server (and the Principal), or nobody; and how long an invite may last.
  invites: z.object({
    who: z.enum(['anyone', 'managers', 'nobody']),
    maxHours: z.union([z.literal(1), z.literal(6), z.literal(24), z.literal(168)]).nullable(),
  }),
  // Whether anyone may turn on a camera or share a screen (the Video
  // permission), and the most people a voice channel may take at once.
  video: z.object({ cameras: z.boolean(), memberLimitMax: z.number().int().min(1).max(99).nullable() }),
  // Whether anyone may attach files, and whether links get previews here.
  files: z.object({ attachments: z.boolean(), linkPreviews: z.boolean() }),
  // Onboarding stays on; with rulesRequired, new members must accept the rules.
  onboarding: z.object({ rulesRequired: z.boolean() }),
  // The server's theme (0.9.18, part ten) stays as it is: what it wears, and its uploads
  theme: z.object({}),
  // Posting paused (0.9.21): nobody in the server posts, reacts, edits, forwards, votes or makes a poll, event or page,
  // its Principal and staff included; an instance Admin looking in still can. For one server at a time, with a reason
  // every member reads.
  posting: z.object({ paused: z.literal(true) }),
  // A slow mode floor (0.9.21): every channel waits at least this long between one person's messages, one of the slow
  // mode steps; a channel's own can be longer, never shorter
  slowMode: z.object({ seconds: z.number().int().refine((s) => s > 0 && (SLOW_MODE_SECONDS as readonly number[]).includes(s), { message: tk('Pick one of the slow mode steps') }) }),
  // Mentions of everyone (0.9.21): Mention @everyone, @here and all roles withheld from everyone in the server, the
  // Principal included, as the Files lock withholds Attach files; a role anyone may mention notifies nobody meanwhile
  mentions: z.object({ everyone: z.literal(false) }),
  // Safety settings kept on (0.9.21): no looser than they were when locked, or than the Admin raised them to. `filters`:
  // the server's filters kept (ready-made lists and its own: not deleted, no words taken out, never loosened); `links`:
  // its link rules no looser; the new-member wait at least this; `raid`: raid protection (locking down by itself) stays
  // on. Every server's default sets the wait and raid protection only, as minimums; a server's own lock adds the rest
  // as the server has them when it's set.
  safety: z.object({
    filters: z.array(z.string().uuid()).max(100).default([]),
    links: z.boolean().default(false),
    newMemberWaitMinutes: z.union([z.literal(0), z.literal(10), z.literal(60), z.literal(1440)]).default(0),
    raid: z.boolean().default(false),
  }),
} as const
export type LockValues = { [K in LockKey]: z.infer<(typeof LockValueSchemas)[K]> }
export type LockValue = LockValues[LockKey]

// PUT /api/instance/locks: one lock, for a server (serverId) or for every
// server (serverId null). The value is checked by its key.
export const SetLockSchema = z.object({
  serverId: z.string().uuid().nullable().optional(),
  key: z.enum(LOCK_KEYS),
  value: z.unknown(),
  reason: z.string().trim().max(200).nullable().optional(),
})
export type SetLockInput = z.infer<typeof SetLockSchema>

// A lock as a server's settings pages and Instance admin see it
export interface SettingLock {
  key: LockKey
  value: LockValue
  reason: string | null
  // Whose lock: this server's own, or the instance's default for every server
  scope: 'server' | 'instance'
  lockedBy: { id: string; name: string } | null
  updatedAt: string
}
export type ServerLocks = Partial<Record<LockKey, SettingLock>>

/**
 * What the chat locks' forms say of one server (0.9.21), with its locks in Instance admin: `slowModes`, the own slow
 * mode of each of its channels that slow mode holds (text channels and forums), so the floor's form counts those it
 * reaches.
 */
export interface LockContext {
  slowModes: number[]
  /**
   * What Safety settings kept on would keep (0.9.21): the ready-made lists switched on (their filters' names), its own
   * filters and their words, which link rules are on, the new-member wait, and whether raid protection is on
   */
  safety: { lists: string[]; filters: number; words: number; links: ('invites' | 'scam' | 'sites' | 'channels')[]; newMemberWaitMinutes: number; raid: boolean }
}

// ------------------------------------------------------------------ what loosens a kept safety setting (0.9.21)
/** How strict a filter's or the link rules' answer is: letting through and reporting, holding, refusing, refusing with a timeout. */
const ACTION_RANK: Record<FilterAction, number> = { report: 1, hold: 2, refuse: 3, timeout: 4 }
const lower = (list: string[]) => new Set(list.map((w) => w.toLowerCase()))
const within = (small: string[], big: string[]) => { const b = lower(big); return small.every((x) => b.has(x.toLowerCase())) }
type Answer = { action: FilterAction; timeoutMinutes: number; report: boolean; exemptRoleIds: string[] }
/** Whether an answer is looser: a milder action, a shorter timeout, a report dropped, or a role newly skipped. */
function answerLooser(before: Answer, after: Answer) {
  if (ACTION_RANK[after.action] < ACTION_RANK[before.action]) return true
  if (before.action === 'timeout' && after.action === 'timeout' && after.timeoutMinutes < before.timeoutMinutes) return true
  if (before.report && !after.report) return true
  return !within(after.exemptRoleIds, before.exemptRoleIds)
}

/**
 * Whether a kept filter's change loosens it (0.9.21): a word taken out, an allowed phrase added, dressed-up spellings no
 * longer caught, a milder answer, a role newly skipped, or fewer channels watched. Anything else (words added, a
 * stricter answer, more channels) tightens it.
 */
export function filterLooser(before: FilterInput & Answer, after: FilterInput & Answer): boolean {
  if (!within(before.words ?? [], after.words ?? [])) return true
  if (!within(after.allowed ?? [], before.allowed ?? [])) return true
  if (before.loose !== false && after.loose === false) return true
  if (answerLooser(before, after)) return true
  const b = before.scope ?? 'all', a = after.scope ?? 'all'
  if (a === 'all') return false
  if (b === 'all') return true
  if (a !== b) return true
  // Only these channels: none taken away. All but these: none added.
  return a === 'only' ? !within(before.channelIds ?? [], after.channelIds ?? []) : !within(after.channelIds ?? [], before.channelIds ?? [])
}

/** How strict an account-age gate is: never, after a raid, always. */
const AGE_GATE_RANK: Record<RaidRules['ageGate'], number> = { never: 0, raid: 1, always: 2 }

/**
 * Whether a change to the raid rules loosens raid protection while it's kept on (0.9.21): locking down by itself
 * switched off; more joins, or fewer seconds, needed to call it a raid; a lockdown that lifts sooner (0, until a
 * moderator lifts it, is the strictest); an age gate that holds less often, or asks for a younger account.
 */
export function raidLooser(before: RaidRules, after: RaidRules): boolean {
  if (before.autoLockdown && !after.autoLockdown) return true
  if (after.joins > before.joins || after.seconds < before.seconds) return true
  const lift = (m: number) => (m === 0 ? Infinity : m)
  if (lift(after.liftMinutes) < lift(before.liftMinutes)) return true
  if (AGE_GATE_RANK[after.ageGate] < AGE_GATE_RANK[before.ageGate]) return true
  return before.ageGate !== 'never' && after.ageGate !== 'never' && after.ageMinutes < before.ageMinutes
}

/** Whether a change to kept link rules loosens them (0.9.21): a rule switched off, a site let through, a channel that takes links again, a milder answer. */
export function linksLooser(before: LinkRules, after: LinkRules): boolean {
  if ((before.invites && !after.invites) || (before.scam && !after.scam)) return true
  if (!within(before.noLinkChannelIds, after.noLinkChannelIds)) return true
  if (answerLooser(before, after)) return true
  if (before.sites === 'any') return false
  if (after.sites !== before.sites) return true
  // Only these sites: none added. Not these sites: none taken away.
  return before.sites === 'only' ? !within(after.siteList, before.siteList) : !within(before.siteList, after.siteList)
}

/**
 * For the Instance admin dialog and the settings pages: what each lock is (phrases for the catalog, translated where
 * drawn: `t(info.label)`). `chat` (0.9.21): one of the chat locks, drawn first under their own heading.
 */
export const LOCK_INFO: { key: LockKey; label: string; description: string; chat?: true }[] = [
  { key: 'posting', label: tk('Pause posting'), description: tk('Nobody in the server posts, reacts, votes or makes a poll, event or page until it’s unlocked: its Principal and moderators too. It can still be read, and voice stays open.'), chat: true },
  { key: 'slowMode', label: tk('A slow mode floor'), description: tk('Every channel waits at least this long between one person’s messages. A channel’s own slow mode can be longer, never shorter.'), chat: true },
  { key: 'mentions', label: tk('Mentions of everyone'), description: tk('Nobody may mention @everyone, @here or a role, the Principal included. A role anyone may mention notifies nobody while it’s on.'), chat: true },
  { key: 'safety', label: tk('Safety settings kept on'), description: tk('Filters, link rules, the new-member wait and raid protection stay as they are, or stricter: they can be tightened, not loosened.'), chat: true },
  { key: 'name', label: tk('Name'), description: tk("The server's name is set here and can't be changed in Server settings.") },
  { key: 'icon', label: tk('Icon'), description: tk("The server's icon stays as it is.") },
  { key: 'invites', label: tk('Invites'), description: tk('Who may make invites, and how long one may last.') },
  { key: 'video', label: tk('Voice and video'), description: tk('Whether cameras and screen shares are allowed, and the most people a voice channel may take at once.') },
  { key: 'files', label: tk('Files and links'), description: tk('Whether files can be attached, and whether links get previews.') },
  { key: 'onboarding', label: tk('Onboarding'), description: tk('Onboarding stays on for people who join; optionally they must accept the rules before posting.') },
  { key: 'theme', label: tk('Theme'), description: tk("The server's theme stays as it is: Server settings can't pick another or upload one.") },
]

/**
 * The permission bits no role of a server may hold under these locks.
 * (Invites locked to managers withhold Create invites from people without
 * Manage server at the time, not from roles: a role may keep the bit.)
 */
export function lockedBits(locks: ServerLocks): bigint {
  let bits = 0n
  const invites = locks.invites?.value as LockValues['invites'] | undefined
  if (invites?.who === 'nobody') bits |= Permissions.CREATE_INVITE
  const video = locks.video?.value as LockValues['video'] | undefined
  if (video && !video.cameras) bits |= Permissions.VIDEO
  const files = locks.files?.value as LockValues['files'] | undefined
  if (files && !files.attachments) bits |= Permissions.ATTACH_FILES
  // Mentions of everyone (0.9.21): the one permission, as Files withholds Attach files
  if (locks.mentions) bits |= Permissions.MENTION_EVERYONE
  return bits
}

/** A slow mode floor's seconds (0.9.21): what every channel waits at least, 0 without the lock. */
export function slowModeFloor(locks: ServerLocks): number {
  return (locks.slowMode?.value as LockValues['slowMode'] | undefined)?.seconds ?? 0
}

/**
 * Someone's reason (an Admin's for a lock, a mail server's answer) as it goes inside a sentence that has its own stop
 * (0.10.0, K1b): trimmed, with a trailing run of . … ? ! 。 (and the full-width ？ ！) taken off, so "Scam wave." reads
 * "…locked by an instance Admin: Scam wave." and not "…: Scam wave..". The sentence keeps its stop, so each language's
 * catalog keeps its own punctuation. Empty when nothing is left: say the sentence without a reason then. A reason quoted
 * as the person wrote it (“{{reason}}”) is left as written.
 */
export function reasonInSentence(reason: string | null | undefined): string {
  return (reason ?? '').trim().replace(/[\s.…?!。？！]+$/u, '')
}

/** The words a locked control shows, in the language of `t` (English without one); the reason is the Admin's own words. */
export function lockedBy(lock: SettingLock | undefined, t: Translate = inEnglish) {
  if (!lock) return ''
  return lock.reason ? t('Locked by an instance Admin: {{reason}}', { reason: lock.reason }) : t('Locked by an instance Admin')
}
