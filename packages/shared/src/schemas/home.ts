import { z } from 'zod'
import type { ServerEvent } from './events.js'
import type { StageState, VoiceParticipant } from './voice.js'
import type { HostProblem } from './host.js'
import type { JobView } from './instance.js'
import { tk } from '../i18n/index.js'

// ---------------------------------------------------------------- Home's cards (0.9.14)

/** A card's id, as a module registers it: lower-case letters, digits and dashes. */
export const HOME_CARD_ID_MAX = 40
/** How many ids each list may hold: far past every card there is, so a module's card is never lost to it. */
export const HOME_CARDS_MAX = 50
export const HomeCardIdSchema = z.string().max(HOME_CARD_ID_MAX).regex(/^[a-z][a-z0-9-]*$/, tk('A card’s id is lower-case letters, digits and dashes'))

/**
 * Your order of Home's cards and the ones you pushed away, kept on your
 * account. Ids the app doesn't know (a module's card while the module is
 * off) are kept as they are, so the card is where you left it when it
 * comes back. Null on the account: Slandr's order, nothing hidden.
 */
export const HomeCardsSchema = z.object({
  order: z.array(HomeCardIdSchema).max(HOME_CARDS_MAX),
  hidden: z.array(HomeCardIdSchema).max(HOME_CARDS_MAX),
}).strict().refine((p) => new Set(p.order).size === p.order.length && new Set(p.hidden).size === p.hidden.length, tk('A card is named twice'))
export type HomeCards = z.infer<typeof HomeCardsSchema>

/** An account's Home cards as kept (a JSON text): null for Slandr's order with nothing hidden, or a value that no longer reads. */
export function readHomeCards(raw: string | null | undefined): HomeCards | null {
  if (!raw) return null
  try {
    const parsed = HomeCardsSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** GET /api/users/me/voice: each of your servers' calls with someone in them and stages that are live, as GET /api/servers/:id/voice says them. */
export interface HomeVoiceServer {
  serverId: string
  /** Who is in each voice channel or stage you can see, earliest first: only those with someone in them */
  channels: Record<string, VoiceParticipant[]>
  /** The stages that are live, by channel */
  stages: Record<string, StageState>
  /** The names of those channels, and whether each is a voice channel or a stage */
  names: Record<string, { name: string; type: 'voice' | 'stage' }>
}
export interface HomeVoice { enabled: boolean; servers: HomeVoiceServer[] }

/** GET /api/users/me/events: live first, then the soonest, in the next seven days, in channels you can see. */
export type HomeEvent = ServerEvent
export const HOME_EVENTS_DAYS = 7

/** GET /api/users/me/held: what waits for you, per server where it isn't zero. */
// `raid` (0.9.18, part seven): a raid alert is up there, one thing waiting that leads the row, with how many its voice mute muted (null: not pressed)
/**
 * `members` (0.9.18, part four): members who may belong to someone banned, for whoever holds Ban members there.
 * `bansToReview` (0.9.21): bans for good up for review there (a year since made or last kept), for the same people.
 */
export interface HomeHeld { serverId: string; held: number; reports: number; members?: number; bansToReview?: number; raid?: { muted: number | null } }

/**
 * GET /api/instance/health: what needs an instance admin now, each row only
 * for whoever can answer it.
 * - safety: a server locked down or under a raid alert (Manage safety; named to its members and View servers)
 * - safety-elsewhere: how many such servers there are that aren't named to you, and how many of them are locked down
 * - email: email is off, or was never tested, while sign-up asks for an address (Manage email)
 * - mail-server: a mail server change waits for the Creator (the Creator)
 * - version: a newer Slandr is out (the Creator and Manage access, with the check on)
 * - call-reports: call problems reported that no Admin has opened yet (Manage access, 0.9.16)
 * - problem-reports: problems reported that no Admin has opened yet (Manage access, 0.9.19)
 * - host: what Instance admin → Health found wrong (the Creator, 0.9.18)
 * - bucket: the storage belongs to another instance (or this one at another address), or has no mark, so orphan cleanup
 *   is off until the Creator says it's this instance's (Manage storage, 0.9.18)
 */
export type HealthRow =
  | { kind: 'safety'; serverId: string; serverName: string; lockedDownAt: string | null; raidAt: string | null; raidCount: number }
  | { kind: 'safety-elsewhere'; servers: number; lockedDown: number }
  | { kind: 'email'; state: 'off' | 'untested' }
  | { kind: 'mail-server'; proposedBy: string | null; host: string }
  // A newer Slandr (0.9.18: `update`, to the Creator where the helper can install it, says Update now)
  | { kind: 'version'; running: string; latest: string; update?: boolean }
  | { kind: 'call-reports'; unread: number }
  // An account's posts being deleted with it (0.9.21, the erasure lane), to Manage users: how far, never whose; and how
  // many more requests wait their turn
  | { kind: 'erasure'; done: number; total: number; waiting: number; startedAt: string | null }
  | { kind: 'problem-reports'; unread: number }
  // Videos waiting their turn (0.9.19, part twelve), to instance Admins: only once the oldest has waited 10 minutes
  | { kind: 'video-queue'; waiting: number; oldestAt: string }
  // The disk running low (0.9.18), to whoever holds Manage storage: the fuller disk's free and total bytes, 'low' under
  // the warning and 'full' under the floor (uploads refused), and the floor itself for the words
  | { kind: 'disk'; free: number; total: number; level: 'low' | 'full'; floorBytes: number }
  // The storage isn't this instance's (0.9.18), to whoever holds Manage storage: its marker names another instance, is
  // gone, or can't be read, so cleaning up files is off (Instance admin → Storage says why)
  | { kind: 'bucket'; state: 'other' | 'missing' | 'unreadable'; reason?: 'instance' | 'address' }
  // Backups (0.9.18), to the Creator alone: the last backup failed (when, and why in a word: 'room' for not enough
  // room), else the backup service stopped answering (when it last did), else none in 3 days (the last one's time, or
  // null for never), else the last copy off the machine failed (when; 'host-key' when the server's key changed); only
  // once the service has reported. Beside that one, 'local-only': copies off the machine aren't set up
  | { kind: 'backup'; state: 'failed' | 'service' | 'stale' | 'copy-failed' | 'local-only'; at: string | null; reason: 'room' | 'database' | 'uploads' | 'env' | 'stopped' | 'host-key' | null }
  // Health (0.9.18), to the Creator alone: what Instance admin → Health found wrong (a service down or failing, the
  // certificate running out, memory nearly gone, the helper quiet), worst first; only while there's something
  | { kind: 'host'; problems: HostProblem[] }

/** GET /api/instance/version: the version this instance runs, and the check for a newer one (the Creator and Manage access). */
export interface VersionCheckView {
  version: string
  /**
   * The deployers' server's invite (0.9.18), named by the newest release's notes in the same answer as `check.latest`
   * (server lib/versionCheck.ts); null while the check is off, through the helper, or until a release names one
   */
  deployersInvite: string | null
  check: {
    /** The Admin's switch (off by default) */
    on: boolean
    /**
     * There's somewhere to ask: this build names an address (SLANDR_RELEASES_URL), or (0.9.18) the host helper can ask
     * the repository this copy came from; without either the switch can't be turned on
     */
    available: boolean
    /** Where it asks: `url` (the address) or `git` (the helper, against the copy's origin); null when nowhere */
    source: 'url' | 'git' | null
    /** The newest release the last answer named, and when that was; null while off or never answered */
    latest: string | null
    checkedAt: string | null
  }
  /**
   * Updating from here (0.9.18, the Creator's): `available` when a newer release is known and the helper can install
   * it; `helper` whether there's one (HostView['helper']; `installed` only when it can update); `pingedAt` when it last
   * answered a ping (Update now asks for one first when that's over ten minutes ago); `backupSeconds` how long the last
   * backup took; `job` the update or the release check going on now, or the last update's end for a while after (a
   * day when it didn't finish, half an hour when it did). Manage access without being the Creator: never available, no
   * job.
   */
  update: {
    available: boolean
    helper: 'platform' | 'off' | 'not-installed' | 'installed'
    pingedAt: string | null
    backupSeconds: number | null
    job: JobView | null
    /**
     * An open update's last word (0.10.0): when its answer last changed. Ten minutes without one, the card offers
     * "Check on the update" (POST /api/instance/host/update/check), whose last time is `checkedAt`; absent when no
     * update is open
     */
    quietSince?: string
    checkedAt?: string | null
    /** What updating asks for first: null when this session proved it's you in the last 5 minutes (the Creator's) */
    confirm?: { hasPassword: boolean; twoFactor: boolean } | null
  }
}

/** A version's numbers ("v0.10.0" → [0, 10, 0]), or null when it isn't one. */
export function versionNumbers(v: string): number[] | null {
  const m = /^v?(\d{1,6}(?:\.\d{1,6}){1,3})$/.exec(v.trim())
  return m ? m[1].split('.').map(Number) : null
}

/** Whether `a` is a later version than `b`, compared as numbers (0.9.14 < 0.10.0); false when either isn't a version. */
export function isNewerVersion(a: string, b: string): boolean {
  const x = versionNumbers(a), y = versionNumbers(b)
  if (!x || !y) return false
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0
  }
  return false
}
