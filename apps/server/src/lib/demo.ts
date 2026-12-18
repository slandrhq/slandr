import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { Column, and, eq, getTableName, inArray, is, isNotNull, isNull, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { account, botTokens, channels, dmParticipants, friendRequests, friends, passkey, serverMembers, session, user, type getDb } from '../db/index.js'
import { builtinRoleId } from './instanceAccess.js'
import { getInstanceSettings } from './instance.js'
import { dropRevokedSockets } from './profile.js'
import { membersChanged } from './deactivation.js'
import { deleteImage } from './media.js'
import { endCallOf } from './voice.js'
import { dmsChanged, dropFromGroup, participantIds, postGroupEvent } from './groups.js'
import { forgetFlags } from './tell.js'
import { tk } from '@slandr/shared'

type Db = ReturnType<typeof getDb>

/**
 * Demo accounts (0.9.19): accounts made to show the features, the showcase
 * server's cast. Ordinary accounts in every table (memberships, roles,
 * messages), so everything they do goes through the app's own rules; what
 * differs is set by `user.demo_at`:
 *  - no email and no password: an address under demo.invalid, no sign-in
 *    account, and lib/auth.ts refuses any session for one, however it was
 *    asked for;
 *  - it posts with a token (bot_tokens, like a bot's), made by an Admin with
 *    Manage users on Instance admin → Users and cut off there;
 *  - it wears the demo picture, sends and takes no messages or friend
 *    requests, holds no rank and is left out of every count.
 * Only an account with no email can become one, so a real person's account
 * never turns into a puppet by a slip.
 */

// A reserved domain (RFC 2606), like bots' bot.invalid: no mail is ever sent there, and nobody can sign up with one.
export const DEMO_EMAIL_DOMAIN = 'demo.invalid'
export const demoEmail = (id: string) => `${id}@${DEMO_EMAIL_DOMAIN}`

/** An address nothing is sent to and nobody signs up with: a bot's, a demo account's, any reserved `.invalid` one. */
export const isNoEmail = (email: string | null | undefined) => !!email && /@[^@\s]+\.invalid$/i.test(email.trim())

/**
 * A server's members as every count gives them (0.9.19): demo accounts left out, so the showcase's cast never makes a
 * server look busier than it is (its card, Find a server, the front page, the invite preview, Instance admin's lists).
 * `serverId` is the server's id column or an expression for it. Lists of people (Server settings → Members, the
 * mention picker) still show them, in their own group; a role's holders count them too.
 */
export const countedMembersSql = (serverId: AnyColumn | SQL) =>
  sql<number>`(select count(*)::int from server_members cm join "user" cu on cu.id = cm.user_id where cm.server_id = ${qualified(serverId)} and cu.demo_at is null)`

// Inside a select's own fields Drizzle writes a column bare ("id"), which inside the subquery would be the user's id:
// written out with its table's name instead.
const qualified = (c: AnyColumn | SQL) => (is(c, Column) ? sql.raw(`"${getTableName(c.table)}"."${c.name}"`) : c)

/**
 * Not a demo account: a condition on a user table (or its alias), for a count that leaves them out. Exported for the
 * modules' counts too (Insights: the bus's events say `demo` as well).
 */
export const notDemo = (t: { demoAt: AnyColumn }) => isNull(t.demoAt)

/** Whether a conversation holds a demo account besides this person (0.9.19: none either way). */
export async function dmHasDemo(db: Db, channelId: string, me: string) {
  const [row] = await db.select({ id: user.id }).from(dmParticipants).innerJoin(user, eq(user.id, dmParticipants.userId))
    .where(and(eq(dmParticipants.channelId, channelId), ne(dmParticipants.userId, me), isNotNull(user.demoAt))).limit(1)
  return !!row
}

/** Whether any of these accounts is a demo account. */
export async function anyDemo(db: Db, userIds: string[]) {
  if (userIds.length === 0) return false
  const [row] = await db.select({ id: user.id }).from(user).where(and(inArray(user.id, userIds), isNotNull(user.demoAt))).limit(1)
  return !!row
}

/** What's said when someone tries to message, befriend or call a demo account. */
export const DEMO_UNREACHABLE = tk('A demo account doesn’t take messages, friend requests or calls. It was written to show the features.')

/** Whether this account is a demo account now. */
export async function isDemo(db: Db, userId: string) {
  const [row] = await db.select({ demoAt: user.demoAt }).from(user).where(eq(user.id, userId)).limit(1)
  return !!row?.demoAt
}

/**
 * A new demo account, as the seed tool asks for one: the User role, nothing
 * left to accept (About <instance>, the hints), no email to confirm, shown
 * offline, and no sign-in account at all.
 */
export async function createDemoAccount(db: Db, input: { name: string; bio?: string | null }) {
  const settings = await getInstanceSettings(db)
  const id = randomUUID()
  const now = new Date()
  const [made] = await db
    .insert(user)
    .values({
      id,
      name: input.name,
      email: demoEmail(id),
      emailVerified: true,
      bio: input.bio || null,
      role: 'member',
      instanceRoleId: await builtinRoleId(db, 'user'),
      tipsSeen: 'home,guide',
      // The version without anyone accepting it: no aboutAcceptedAt (0.9.19), that's a person's
      aboutAcceptedVersion: settings.aboutVersion,
      presenceStatus: 'invisible',
      demoAt: now,
    })
    .returning()
  return made
}

/**
 * Make an account with no email a demo account (the caller checks it has none and isn't a bot): signed out
 * everywhere, with nothing left to sign in with (passwords, providers, passkeys), shown offline, out of any call and its
 * groups, with no friends or friend requests (the caller checks it owns no servers and no bots). Its
 * own pictures go (the account's and each server's): it wears the demo picture from now on.
 */
export async function makeDemo(fastify: FastifyInstance, userId: string) {
  const now = new Date()
  const [own] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, userId)).limit(1)
  const inServers = await fastify.db.select({ avatar: serverMembers.avatar }).from(serverMembers).where(and(eq(serverMembers.userId, userId), isNotNull(serverMembers.avatar)))
  await fastify.db.transaction(async (tx) => {
    await tx.update(user).set({
      demoAt: now, image: null, presenceStatus: 'invisible', statusEmoji: null, statusText: null, statusExpiresAt: null, updatedAt: now,
    }).where(eq(user.id, userId))
    await tx.update(serverMembers).set({ avatar: null }).where(eq(serverMembers.userId, userId))
    await tx.delete(session).where(eq(session.userId, userId))
    await tx.delete(account).where(eq(account.userId, userId))
    await tx.delete(passkey).where(eq(passkey.userId, userId))
    // No friends either way
    await tx.delete(friends).where(or(eq(friends.userId, userId), eq(friends.friendId, userId)))
    await tx.delete(friendRequests).where(or(eq(friendRequests.fromId, userId), eq(friendRequests.toId, userId)))
  })
  // The bus's events say `demo` from now on (lib/tell.ts)
  forgetFlags(userId)
  for (const image of [own?.image, ...inServers.map((m) => m.avatar)]) await deleteImage(fastify, image)
  await dropRevokedSockets(fastify, userId)
  await endCallOf(fastify, userId)
  // Out of its groups, as if it left them: a group with a demo account in it couldn't be written in any more
  const groups = await fastify.db.select({ id: channels.id, encryption: channels.encryption }).from(dmParticipants)
    .innerJoin(channels, eq(channels.id, dmParticipants.channelId)).where(and(eq(dmParticipants.userId, userId), eq(channels.isGroup, true)))
  for (const group of groups) {
    const everyone = await participantIds(fastify.db, group.id)
    const result = await dropFromGroup(fastify, group.id, userId)
    if (!result.deleted) await postGroupEvent(fastify, group.id, userId, { kind: 'left' })
    dmsChanged(fastify, everyone)
    // An encrypted group's devices change its keys, so whoever left reads nothing after
    const rest = everyone.filter((id) => id !== userId)
    if (!result.deleted && group.encryption !== 'off' && rest.length) fastify.io.to(rest.map((id) => `user:${id}`)).emit('e2ee:conversation', { channelId: group.id })
  }
  await membersChanged(fastify, userId)
  return now
}

/** Revoke every token a demo account holds; its live connections drop. */
export async function revokeDemoTokens(fastify: FastifyInstance, userId: string) {
  await fastify.db.update(botTokens).set({ revokedAt: new Date() }).where(and(eq(botTokens.botId, userId), isNull(botTokens.revokedAt)))
  await dropRevokedSockets(fastify, userId)
}

/**
 * Turn a demo account back into an ordinary account: its tokens stop working at once. It starts with no email and no
 * way to sign in (any sign-in account a link may have left while it was one goes); an Admin who may reset passwords can
 * give it a reset link now (refused while it's a demo account).
 */
export async function endDemo(fastify: FastifyInstance, userId: string) {
  await fastify.db.transaction(async (tx) => {
    await tx.update(user).set({ demoAt: null, updatedAt: new Date() }).where(eq(user.id, userId))
    await tx.delete(account).where(eq(account.userId, userId))
  })
  forgetFlags(userId)
  await revokeDemoTokens(fastify, userId)
  await membersChanged(fastify, userId)
}
