import { eq } from 'drizzle-orm'
import { user, type getDb } from '../db/index.js'
import { emitSafely, events, type PeopleEvents, type PersonFlags } from './events.js'

type Db = ReturnType<typeof getDb>
type Name = keyof PeopleEvents
type Payload<K extends Name> = PeopleEvents[K][0]
/** An event about a person, before its flags are added. */
type About<K extends Name> = Omit<Payload<K>, keyof PersonFlags>

/**
 * Telling the bus what people do (0.9.19, lib/events.ts has the events): the one way Slandr's code emits them. Call
 * these only once what they tell of is saved (after the transaction commits), and don't wait for them: each returns at
 * once while nobody listens (plain Slandr, no module), so they cost nothing then. A payload is built here field by
 * field, so nothing but the event's own ids, flags and kinds ever leaves.
 */

export const listening = (name: Name) => events.listenerCount(name) > 0

// Every tell goes through emitSafely: a listener that throws or rejects is logged and can't reach the caller
function emit<K extends Name>(name: K, payload: Payload<K>) {
  ;(emitSafely as (name: K, payload: Payload<K>) => void)(name, payload)
}

// ------------------------------------------------------------------ each account's flags, kept a minute

const FLAGS_TTL_MS = 60_000
const FLAGS_KEPT = 10_000
const flags = new Map<string, { value: PersonFlags; until: number }>()

/** Whether an account is a demo account or a bot, read once a minute at most (a deleted account reads as neither). */
export async function flagsOf(db: Db, userId: string): Promise<PersonFlags> {
  const kept = flags.get(userId)
  if (kept && kept.until > Date.now()) return kept.value
  const [row] = await db.select({ demoAt: user.demoAt, isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  const value = { demo: !!row?.demoAt, bot: !!row?.isBot }
  if (flags.size >= FLAGS_KEPT) flags.clear()
  flags.set(userId, { value, until: Date.now() + FLAGS_TTL_MS })
  return value
}

/** Forget an account's flags, when it becomes a demo account or stops being one. */
export function forgetFlags(userId: string) {
  flags.delete(userId)
}

/** An event about a person: their flags read (or given, when the account is about to go), then told. Never throws. */
async function aboutPerson<K extends Name>(name: K, db: Db, about: About<K> & { userId: string }, known?: PersonFlags | null) {
  if (!listening(name)) return
  try {
    const { demo, bot } = known ?? (await flagsOf(db, about.userId))
    emit(name, { ...about, demo, bot } as Payload<K>)
  } catch {
    // The flags couldn't be read: the event is dropped, and the work it tells of is done
  }
}

// ------------------------------------------------------------------ the public pages

export function tellPageServed(page: 'front' | 'server', serverId: string | null, crawler: boolean) {
  if (listening('page.served')) emit('page.served', { page, serverId, crawler })
}

export function tellPagePressed(page: 'front' | 'server', serverId: string | null, button: 'join' | 'register', crawler: boolean) {
  if (listening('page.pressed')) emit('page.pressed', { page, serverId, button, crawler })
}

// ------------------------------------------------------------------ accounts and membership

export function tellAccountCreated(db: Db, e: About<'account.created'>) {
  const invite = e.invite ? { kind: e.invite.kind, serverId: e.invite.serverId } : null
  const from = e.from === 'front' ? 'front' : e.from ? { serverId: e.from.serverId } : null
  return aboutPerson('account.created', db, { userId: e.userId, via: e.via, invite, from })
}

/**
 * An account deleted or deactivated. Its flags are read before it goes (`flagsBeforeGoing`, which asks nothing while
 * nobody listens) and given here once it has.
 */
export function tellAccountGone(db: Db, userId: string, how: 'deleted' | 'deactivated', known: PersonFlags | null) {
  return aboutPerson('account.gone', db, { userId, how }, known)
}

export async function flagsBeforeGoing(db: Db, userId: string): Promise<PersonFlags | null> {
  if (!listening('account.gone')) return null
  return flagsOf(db, userId).catch(() => null)
}

export function tellMemberJoined(db: Db, e: About<'member.joined'>) {
  return aboutPerson('member.joined', db, { userId: e.userId, serverId: e.serverId, via: e.via, atSignUp: e.atSignUp })
}

export function tellMemberLeft(db: Db, userId: string, serverId: string, how: 'left' | 'removed' | 'banned') {
  return aboutPerson('member.left', db, { userId, serverId, how })
}

export function tellConnected(db: Db, userId: string, lastActiveAt: Date | null) {
  return aboutPerson('person.connected', db, { userId, lastActiveAt })
}

// ------------------------------------------------------------------ taking part in a server's channel

type TookPartName = 'message.posted' | 'reaction.added' | 'poll.voted' | 'call.joined'

/** Someone took part in a channel: told only for a server's channels (`serverId` null, a DM or a group: nothing). */
export function tellTookPart(name: TookPartName, db: Db, userId: string, serverId: string | null | undefined, channelId: string) {
  if (!serverId) return
  return aboutPerson(name, db, { userId, serverId, channelId })
}
