import { EventEmitter } from 'node:events'
import type { auditLog } from '../db/index.js'
import type { SignUpFrom } from './signUpFrom.js'
import { errForLog } from './errorLog.js'

/**
 * The event bus (0.9.1): what happens inside the server, told to whoever
 * listens, in process. Slandr's own code emits; plugins (pluginApi/index.ts)
 * listen, and may emit their own events under their own name
 * (`candr-insights:something`). It's what audit streaming, alerts, retention and,
 * later, outgoing webhooks are built on, without changing the code that
 * does the work.
 *
 * - `audit`: an audit log entry, right after it's written (lib/audit.ts).
 * - `deleting`: something is about to be deleted and no guard held it
 *   (lib/deletions.ts); what, whose, and why.
 * - `plugin:ready`: a plugin finished registering (0.9.21; `module:ready` before).
 *
 * What people do (0.9.19), told so a module can count it (lib/tell.ts emits them). Named with dots, as outgoing
 * webhooks' are (`member.joined`), so they never meet a module's own `<name>:<event>`. Each carries ids, flags and
 * kinds only: never what was written, an address, a user agent or a referrer. Each is told after what it
 * tells of is saved (after the transaction commits), and costs nothing while nobody listens. `demo` and `bot` say what
 * the account is (a demo account, 0.9.19; a bot): Slandr tells of them too, and a listener that counts people leaves
 * them out. Days are the listener's: Slandr gives instants and never decides when a day starts.
 * - `page.served`: the front page or a public server's page was sent (a GET that found one); `crawler` from its user
 *   agent (lib/crawlers.ts).
 * - `page.pressed`: Join (a public server's page) or Create an account (the front page's top bar, or a server's page)
 *   was pressed on one, through /api/public/press/*.
 * - `account.created`: an account was made: by signing up with an email, through a sign-in provider, or by an Admin;
 *   with the kind of invite it came by, if any, and (`from`) which of this instance's public pages led to it: 'front',
 *   or `{ serverId }` for a public server's page, when the sign-up began at its Create an account or Join (the page
 *   rides in the address, lib/signUpFrom.ts); null otherwise, and always for an Admin's.
 * - `account.gone`: an account was deleted, or deactivated.
 * - `member.joined`: someone joined a server; how (`via`), and whether it was at signing up (`atSignUp`).
 * - `member.left`: someone left a server, was removed from it or banned.
 * - `person.connected`: someone connected, and again while they stay each time their activity crosses into a new quarter
 *   hour; `lastActiveAt` is when they were last active before now (null: never), so a listener counts a person once a
 *   day by comparing it with its own day's start (every time zone's midnight falls on a quarter hour).
 * - `message.posted`, `reaction.added`, `poll.voted`, `call.joined`: someone took part in a server's channel (never a
 *   direct message or a group).
 *
 * Listeners run inline, as the event is told, so they must be quick (hand
 * slow work to a queue of your own). Slandr tells every event through
 * emitSafely(): a listener that throws is logged with the event's name and
 * the others still run; one that returns a promise that rejects is logged
 * too (0.9.19). The bus also captures rejections (captureRejections) and
 * logs an 'error', for anything emitted another way, so no listener can take
 * the server down.
 */
export type AuditEntry = typeof auditLog.$inferSelect

// 'avatar' and 'audit' (0.9.18): a deactivated account's avatar, and audit log entries, cleaned up from Instance admin
// → Storage (a module's legal hold may want either). 'report' and 'held' (0.9.19): a report, and a held message's
// record, past their year (lib/retention.ts), as audit entries past their two years are
export type DeletionKind = 'message' | 'channel' | 'server' | 'page' | 'attachment' | 'account' | 'bot' | 'group' | 'avatar' | 'audit' | 'report' | 'held'

export interface Deletion {
  kind: DeletionKind
  /** What's going: message, channel, server, page, attachment, account, audit entry, report or held message ids (an avatar's: its account's). */
  ids: string[]
  serverId?: string | null
  channelId?: string | null
  /** Who asked; null for the server's own sweeps. */
  actorId: string | null
  /**
   * 'deleted' (asked for), 'deactivated' (an account paused), 'swept' (unsent files past a day; 0.9.19, records past
   * their time: lib/retention.ts), 'left' (the last person
   * left a group), 'cleanup' (removed to make room from Instance admin → Storage, 0.9.18: an attachment's message stays).
   */
  reason: 'deleted' | 'deactivated' | 'swept' | 'left' | 'cleanup'
}

/** What the account is, on every event about a person: a listener that counts people leaves both out. */
export interface PersonFlags {
  demo: boolean
  bot: boolean
}

/** The kind of invite an account or a membership came by. 'host' grants Server Host; 'instance' an invite to the instance alone. */
export type InviteKind = 'public_join' | 'vanity' | 'server' | 'instance' | 'host'

export interface PageServed { page: 'front' | 'server'; serverId: string | null; crawler: boolean }
export interface PagePressed { page: 'front' | 'server'; serverId: string | null; button: 'join' | 'register'; crawler: boolean }
export interface AccountCreated extends PersonFlags { userId: string; via: 'email' | 'provider' | 'admin'; invite: { kind: InviteKind; serverId: string | null } | null; from: SignUpFrom | null }
export interface AccountGone extends PersonFlags { userId: string; how: 'deleted' | 'deactivated' }
/**
 * How someone joined: 'public_join' a public server's Join link (its own invite), 'public' its join button signed in,
 * 'invite' any other invite, 'vanity' its vanity link, 'discord' with their Discord roles, 'bot' a bot added; null when
 * nothing says (an Admin putting them in, the server's Principal when it's made).
 */
export type JoinVia = 'public_join' | 'public' | 'invite' | 'vanity' | 'discord' | 'bot' | null
export interface MemberJoined extends PersonFlags { userId: string; serverId: string; via: JoinVia; atSignUp: boolean }
export interface MemberLeft extends PersonFlags { userId: string; serverId: string; how: 'left' | 'removed' | 'banned' }
export interface PersonConnected extends PersonFlags { userId: string; lastActiveAt: Date | null }
/** Someone took part in a server's channel. */
export interface TookPart extends PersonFlags { userId: string; serverId: string; channelId: string }

/** Slandr's own events about what people do (0.9.19), by name. */
export type PeopleEvents = {
  'page.served': [PageServed]
  'page.pressed': [PagePressed]
  'account.created': [AccountCreated]
  'account.gone': [AccountGone]
  'member.joined': [MemberJoined]
  'member.left': [MemberLeft]
  'person.connected': [PersonConnected]
  'message.posted': [TookPart]
  'reaction.added': [TookPart]
  'poll.voted': [TookPart]
  'call.joined': [TookPart]
}

export type SlandrEvents = {
  audit: [AuditEntry]
  deleting: [Deletion]
  'plugin:ready': [{ name: string }]
} & PeopleEvents & {
  // A plugin's own events, named <plugin>:<event>.
  [custom: `${string}:${string}`]: [unknown]
}

export const events = new EventEmitter<SlandrEvents>({ captureRejections: true })
// Several modules may each listen to the same few events.
events.setMaxListeners(100)

// Where a listener's failure is written: the server's log once plugins start (pluginApi/index.ts), the console before.
let logFailure: (err: unknown, event: string) => void = (err, event) => console.error(`A listener for ${event} on the event bus failed:`, errForLog(err))
export function logListenerFailuresWith(log: (err: unknown, event: string) => void) {
  logFailure = log
}
// An async listener's rejection (captureRejections), with the event's name; and an 'error' emitted any other way
;(events as unknown as Record<symbol, unknown>)[Symbol.for('nodejs.rejection')] = (err: unknown, event: string | symbol) => logFailure(err, String(event))
events.on('error' as never, ((err: unknown) => logFailure(err, 'error')) as never)

/**
 * Tell an event to every listener, each on its own (0.9.19): one that throws, or returns a promise that rejects, is
 * logged with the event's name, and the rest still hear it. Returns at once when nobody listens.
 */
export function emitSafely<K extends keyof SlandrEvents>(name: K, ...args: SlandrEvents[K]) {
  const listeners = events.rawListeners(name as never) as ((...a: unknown[]) => unknown)[]
  for (const listener of listeners) {
    try {
      const result = listener.apply(events, args)
      if (result && typeof (result as Promise<unknown>).then === 'function') (result as Promise<unknown>).then(undefined, (err) => logFailure(err, String(name)))
    } catch (err) {
      logFailure(err, String(name))
    }
  }
}
