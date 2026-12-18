import type { FastifyInstance } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { adminViews, channels, serverMembers } from '../db/index.js'
import { adminViewStands } from './access.js'
import { getInstanceAccess } from './instanceAccess.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'

// An instance Admin's look into a server they aren't in (6.3) lasts until
// they exit, two hours pass, or they stop holding the permission it needs.
// Every request asks again (lib/access.ts, adminViewAccess); this is the
// other half: their open connections, which are in the server's room and
// in the rooms of the channels they opened, and would go on hearing what is
// said there.

/**
 * End one look: their open tabs stop getting the server's channels, then the
 * row goes (in that order, so a look whose tabs could not be moved is tried
 * again by the next sweep). Someone who has joined the server since keeps
 * their rooms: they are a member's now.
 */
export async function endAdminView(fastify: FastifyInstance, userId: string, serverId: string) {
  const [member] = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers)
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (!member) {
    const rooms = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
    fastify.io.in(userRoom(userId)).socketsLeave([serverRoom(serverId), ...rooms.map((c) => `channel:${c.id}`)])
  }
  await fastify.db.delete(adminViews).where(and(eq(adminViews.userId, userId), eq(adminViews.serverId, serverId)))
}

/**
 * End every look that no longer stands: its time is up, or its holder's
 * role no longer holds View servers (Moderate servers for a moderator's).
 * Run for one person when their instance role changes, for everyone when a
 * role's permissions do, and every half minute for the two hours.
 */
export async function endStaleAdminViews(fastify: FastifyInstance, userId?: string) {
  const rows = await fastify.db.select().from(adminViews).where(userId ? eq(adminViews.userId, userId) : undefined)
  const instanceOf = new Map<string, ReturnType<typeof getInstanceAccess>>()
  for (const view of rows) {
    if (!instanceOf.has(view.userId)) instanceOf.set(view.userId, getInstanceAccess(fastify.db, view.userId))
    if (!adminViewStands(view, await instanceOf.get(view.userId)!)) await endAdminView(fastify, view.userId, view.serverId)
  }
}
