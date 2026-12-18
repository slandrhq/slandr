import { randomBytes } from 'node:crypto'
import { and, eq, or, sql } from 'drizzle-orm'
import { blocks, friendRequests, friends, user, type getDb } from '../db/index.js'
import { heldHere } from './evasion.js'
import { joinedDuringLockdown } from './raids.js'

type Db = ReturnType<typeof getDb>

// ------------------------------------------------------------------
// Friends and blocking (2.4–2.10): who may reach whom outside a server.
// ------------------------------------------------------------------

/** Either one has blocked the other. */
export async function blockedEitherWay(db: Db, a: string, b: string) {
  const [row] = await db
    .select({ one: sql`1` })
    .from(blocks)
    .where(or(and(eq(blocks.blockerId, a), eq(blocks.blockedId, b)), and(eq(blocks.blockerId, b), eq(blocks.blockedId, a))))
    .limit(1)
  return !!row
}

/** A one-to-one DM whose other person you've blocked, or who blocked you. */
export async function dmBlocked(db: Db, channelId: string, me: string) {
  const rows = await db.execute(sql`
    select 1 from dm_participants other
    join blocks b on (b.blocker_id = ${me} and b.blocked_id = other.user_id) or (b.blocker_id = other.user_id and b.blocked_id = ${me})
    where other.channel_id = ${channelId} and other.user_id <> ${me} limit 1`)
  return rows.rows.length > 0
}

/** Everyone who has blocked this person (they don't get notified by them). */
export async function blockersOf(db: Db, userId: string): Promise<Set<string>> {
  const rows = await db.select({ id: blocks.blockerId }).from(blocks).where(eq(blocks.blockedId, userId))
  return new Set(rows.map((r) => r.id))
}

/** Everyone who has blocked this person, or whom they have blocked. */
export async function blockedWith(db: Db, me: string): Promise<Set<string>> {
  const rows = await db.execute<{ id: string }>(sql`
    select blocked_id as id from blocks where blocker_id = ${me}
    union select blocker_id from blocks where blocked_id = ${me}`)
  return new Set(rows.rows.map((r) => r.id))
}

export async function shareServer(db: Db, a: string, b: string) {
  const rows = await db.execute(sql`
    select 1 from server_members mine join server_members theirs on theirs.server_id = mine.server_id
    where mine.user_id = ${a} and theirs.user_id = ${b} limit 1`)
  return rows.rows.length > 0
}

/**
 * A server in common that lets `me` reach `them` outside it (0.9.18, part four): not one where `me` is held, as a
 * member who may belong to someone banned there, or held by a lockdown they joined during. Someone held reads, and
 * can't use the server to start conversations, add people to groups or send friend requests either.
 */
export async function shareServerToReach(db: Db, me: string, them: string) {
  const rows = await db.execute<{ server_id: string }>(sql`
    select mine.server_id from server_members mine join server_members theirs on theirs.server_id = mine.server_id
    where mine.user_id = ${me} and theirs.user_id = ${them}`)
  for (const { server_id: serverId } of rows.rows) {
    if (await heldHere(db, serverId, me)) continue
    if (await joinedDuringLockdown(db, serverId, me)) continue
    return true
  }
  return false
}

/** They're in a DM or a group together. */
export async function shareConversation(db: Db, a: string, b: string) {
  const rows = await db.execute(sql`
    select 1 from dm_participants mine join dm_participants theirs on theirs.channel_id = mine.channel_id
    where mine.user_id = ${a} and theirs.user_id = ${b} limit 1`)
  return rows.rows.length > 0
}

/**
 * Whether two people are linked (0.9.18): a server in common, a friendship or a conversation, which is what lets one
 * open the other's card (GET /api/users/:id). With `requests`, a friend request waiting either way counts too; with
 * `blocks`, a block either way (on its own: someone who harassed and was then blocked is still linked). Reporting a
 * person outside a server takes all of them.
 */
export async function linkedTo(db: Db, a: string, b: string, opts: { requests?: boolean; blocks?: boolean } = {}) {
  const rows = await db.execute(sql`
    select 1 where
      exists (select 1 from server_members mine join server_members theirs on theirs.server_id = mine.server_id where mine.user_id = ${a} and theirs.user_id = ${b})
      or exists (select 1 from friends where user_id = ${a} and friend_id = ${b})
      or exists (select 1 from dm_participants mine join dm_participants theirs on theirs.channel_id = mine.channel_id where mine.user_id = ${a} and theirs.user_id = ${b})
      ${opts.requests ? sql`or exists (select 1 from friend_requests where (from_id = ${a} and to_id = ${b}) or (from_id = ${b} and to_id = ${a}))` : sql``}
      ${opts.blocks ? sql`or exists (select 1 from blocks where (blocker_id = ${a} and blocked_id = ${b}) or (blocker_id = ${b} and blocked_id = ${a}))` : sql``}`)
  return rows.rows.length > 0
}

export async function areFriends(db: Db, a: string, b: string) {
  const [row] = await db.select({ one: sql`1` }).from(friends).where(and(eq(friends.userId, a), eq(friends.friendId, b))).limit(1)
  return !!row
}

/**
 * Whether you may start a conversation with someone, or add them to a
 * group: a server in common or a friendship, and no block either way.
 */
export async function mayMessage(db: Db, me: string, them: string) {
  if (await blockedEitherWay(db, me, them)) return false
  return (await areFriends(db, me, them)) || (await shareServerToReach(db, me, them))
}

export type FriendState = 'none' | 'sent' | 'received' | 'friends'

/** Where you stand with someone. */
export async function friendState(db: Db, me: string, them: string): Promise<FriendState> {
  if (await areFriends(db, me, them)) return 'friends'
  const rows = await db
    .select({ fromId: friendRequests.fromId })
    .from(friendRequests)
    .where(or(and(eq(friendRequests.fromId, me), eq(friendRequests.toId, them)), and(eq(friendRequests.fromId, them), eq(friendRequests.toId, me))))
  if (rows.some((r) => r.fromId === them)) return 'received'
  if (rows.length) return 'sent'
  return 'none'
}

/**
 * Whether you may send someone a friend request (5.12): 'hidden' when you
 * can't see them at all (or there's a block), 'closed' when their setting
 * says no, otherwise 'ok'. Everyone = anyone who can open their profile
 * card (a server, a DM or a group in common); People in my servers = a
 * server in common now; Nobody = no one (their friend link still works).
 */
export async function mayRequest(db: Db, me: string, them: string): Promise<'ok' | 'closed' | 'hidden'> {
  if (await blockedEitherWay(db, me, them)) return 'hidden'
  const [person] = await db.select({ setting: user.friendRequests, deactivatedAt: user.deactivatedAt, demoAt: user.demoAt }).from(user).where(eq(user.id, them)).limit(1)
  if (!person || person.deactivatedAt) return 'hidden'
  // A demo account (0.9.19) takes no friend requests
  if (person.demoAt) return 'closed'
  const server = await shareServerToReach(db, me, them)
  const conversation = server || (await shareConversation(db, me, them))
  if (!conversation) return 'hidden'
  if (person.setting === 'nobody') return 'closed'
  if (person.setting === 'everyone') return 'ok'
  return server ? 'ok' : 'closed'
}

/** Make two people friends, clearing any requests between them. */
export async function makeFriends(db: Db, a: string, b: string) {
  await db.transaction(async (tx) => {
    await tx.delete(friendRequests).where(or(and(eq(friendRequests.fromId, a), eq(friendRequests.toId, b)), and(eq(friendRequests.fromId, b), eq(friendRequests.toId, a))))
    await tx.insert(friends).values([{ userId: a, friendId: b }, { userId: b, friendId: a }]).onConflictDoNothing()
  })
}

/** End a friendship and any requests between two people. */
export async function unfriend(db: Db, a: string, b: string) {
  await db.transaction(async (tx) => {
    await tx.delete(friends).where(or(and(eq(friends.userId, a), eq(friends.friendId, b)), and(eq(friends.userId, b), eq(friends.friendId, a))))
    await tx.delete(friendRequests).where(or(and(eq(friendRequests.fromId, a), eq(friendRequests.toId, b)), and(eq(friendRequests.fromId, b), eq(friendRequests.toId, a))))
  })
}

/** A friend link code: 8 characters from an alphabet without look-alikes, as "Jk7q-2mWx". */
export function newFriendCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(8)
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
}
