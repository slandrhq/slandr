import type { FastifyInstance } from 'fastify'
import { and, eq, isNull } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { ownershipTransfers, serverMembers, session, user, type getDb } from '../db/index.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { dropRevokedSockets } from './profile.js'
import { endCallOf } from './voice.js'
import { beforeDeleting } from './deletions.js'
import { rehomeSoon, reportsChanged, serversOf } from './reports.js'
import { settleFlagsOf } from './evasion.js'
import { tellAccountGone } from './tell.js'
import { closeOpenRequests, hostingChanged } from './hosting.js'
import { forgetTrustedDevices } from './twoFactor.js'
import { forgetPasses } from './knownDevice.js'
import { tellConversationsOf } from './e2eeRoster.js'
import { forgetAllOutgoing } from './outgoing.js'
import { forgetSeen } from './outgoingSeen.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Everyone in this person's servers refetches their member list. */
export async function membersChanged(fastify: FastifyInstance, userId: string) {
  const memberships = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, userId))
  for (const { serverId } of memberships) fastify.io.to(serverRoom(serverId)).emit(SocketEvents.MEMBERS_CHANGED, { serverId })
}

/**
 * Deactivate an account (5.8): signed out everywhere, out of voice,
 * transfers to them declined, hidden from member lists. `by` is the Admin
 * who did it (6.1); leave it out when they did it themselves. The caller
 * checks they own no servers.
 */
export async function deactivate(fastify: FastifyInstance, userId: string, by?: string) {
  await beforeDeleting({ kind: 'account', ids: [userId], actorId: by ?? userId, reason: 'deactivated' })
  const at = new Date()
  await fastify.db.update(user).set({ deactivatedAt: at, deactivatedBy: by ?? null, updatedAt: at }).where(eq(user.id, userId))
  // The webhooks they answer for stop at once (1.0.0 fix round 3, read 2 S2: lib/outgoing.ts asks again)
  forgetSeen()
  forgetAllOutgoing()
  await fastify.db.delete(session).where(eq(session.userId, userId))
  // Its devices that skipped the 2FA code ask again when it comes back (0.10.0, S21)
  await forgetTrustedDevices(userId)
  // …and its device passes (lib/knownDevice.ts; fix round 2)
  await forgetPasses(userId)
  // No longer a User the ways reach (0.9.20): an open request to host closes, saying so, and the count goes down
  if (await closeOpenRequests(fastify.db, [userId], 'not-a-user')) hostingChanged(fastify)
  // Flagged to the Admins as maybe someone deactivated for abuse (0.9.18, part four): deactivated now, nothing to answer
  if (await settleFlagsOf(fastify.db, userId)) reportsChanged(fastify, 'instance', null)
  await dropRevokedSockets(fastify, userId)
  await declineTransfersTo(fastify, userId)
  await membersChanged(fastify, userId)
  await endCallOf(fastify, userId)
  // A moderator deactivated keeps their roles but can't act: reports about whoever is now a server's only moderator go
  // to the Admins (0.9.18), for every server they were in, and their bots' (below)
  const touched = await serversOf(fastify, userId)
  // Their bots (0.8.0) go with them, marked as deactivated by their owner's
  // deactivation so reactivating brings exactly those back.
  const bots = await fastify.db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.botOwnerId, userId), eq(user.isBot, true), isNull(user.deactivatedAt)))
  for (const bot of bots) {
    await fastify.db.update(user).set({ deactivatedAt: at, deactivatedBy: userId, updatedAt: at }).where(eq(user.id, bot.id))
    await dropRevokedSockets(fastify, bot.id)
    await membersChanged(fastify, bot.id)
    await endCallOf(fastify, bot.id)
    touched.push(...(await serversOf(fastify, bot.id)))
  }
  rehomeSoon(touched)
  // Its devices are off every encrypted conversation's roster now (0.10.0 E3-4, S84): each hears of it
  await tellConversationsOf(fastify, userId)
  // The bus's account.gone (0.9.19): the account and each of its bots
  void tellAccountGone(fastify.db, userId, 'deactivated', null)
  for (const bot of bots) void tellAccountGone(fastify.db, bot.id, 'deactivated', null)
  return at
}

/** Whether an Admin deactivated it (then only an Admin brings it back). */
export async function deactivatedByAdmin(fastify: FastifyInstance, userId: string) {
  const [row] = await fastify.db.select({ by: user.deactivatedBy, at: user.deactivatedAt }).from(user).where(eq(user.id, userId)).limit(1)
  return !!row?.at && !!row.by && row.by !== userId
}

/**
 * A reactivation's rows: the account, and the bots that went with it (not ones an Admin deactivated on their own), in
 * the caller's transaction when given one (Restore lifts the instance's ban in the same one, 0.10.0 F9b). Returns the
 * bots brought back, for `reactivated` once it commits.
 */
export async function reactivateRows(db: Db | Tx, userId: string) {
  await db.update(user).set({ deactivatedAt: null, deactivatedBy: null, updatedAt: new Date() }).where(eq(user.id, userId))
  return db
    .update(user)
    .set({ deactivatedAt: null, deactivatedBy: null, updatedAt: new Date() })
    .where(and(eq(user.botOwnerId, userId), eq(user.isBot, true), eq(user.deactivatedBy, userId)))
    .returning({ id: user.id })
}

/**
 * After a reactivation commits: everyone in their servers (and their bots') refetches the member list, and their encrypted
 * conversations look again (0.10.0 E3-4).
 */
export async function reactivated(fastify: FastifyInstance, userId: string, bots: { id: string }[]) {
  // (webhooks ask again whether they're still in their servers: 1.0.0 fix round 3)
  forgetSeen()
  forgetAllOutgoing()
  await membersChanged(fastify, userId)
  for (const bot of bots) await membersChanged(fastify, bot.id)
  // Its devices are back on its encrypted conversations' rosters (0.10.0 E3-4): the others' devices add them
  await tellConversationsOf(fastify, userId)
}

/** Bring a deactivated account back: servers, roles and all. */
export async function reactivate(fastify: FastifyInstance, userId: string) {
  await reactivated(fastify, userId, await reactivateRows(fastify.db, userId))
}

/** Requests waiting on a deactivated person can't be answered: decline them. */
export async function declineTransfersTo(fastify: FastifyInstance, userId: string) {
  await fastify.db
    .update(ownershipTransfers)
    .set({ status: 'declined', resolvedAt: new Date() })
    .where(and(eq(ownershipTransfers.toUserId, userId), eq(ownershipTransfers.status, 'pending')))
}
