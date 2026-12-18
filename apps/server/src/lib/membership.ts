import type { FastifyInstance } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { channelModerators, channels, memberRoles, serverMembers, type getDb } from '../db/index.js'
import { dropOverridesFor } from './overrides.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'
import { reviewVoiceAccess } from './voice.js'
import { outgoing } from './outgoing.js'
import { forgetSeen } from './outgoingSeen.js'
import { rehomeSoon } from './reports.js'
import { tellMemberLeft } from './tell.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Take someone out of a server: the membership and their role grants.
 * Grants aren't tied to the membership row, so without this, rejoining
 * through an invite would hand back every role they had.
 */
export async function deleteMembership(tx: Db | Tx, userId: string, serverId: string) {
  await tx.delete(memberRoles).where(and(eq(memberRoles.userId, userId), eq(memberRoles.serverId, serverId)))
  // Their channel permissions (private channels they were let into, 0.7.5)
  // and channels they moderated: gone too, so rejoining starts afresh.
  const inServer = tx.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
  await dropOverridesFor(tx, serverId, 'user', [userId])
  await tx.delete(channelModerators).where(and(eq(channelModerators.userId, userId), inArray(channelModerators.channelId, inServer)))
  const gone = await tx
    .delete(serverMembers)
    .where(and(eq(serverMembers.userId, userId), eq(serverMembers.serverId, serverId)))
    .returning({ userId: serverMembers.userId })
  return gone.length > 0
}

/**
 * After someone has left or been removed: their open sockets stop getting
 * the server's presence and messages straight away, and the other members'
 * lists drop them. `how`: they left, were removed (a bot taken out too) or banned (0.9.19, the bus's member.left).
 */
export async function announceLeft(fastify: FastifyInstance, userId: string, serverId: string, how: 'left' | 'removed' | 'banned') {
  const serverChannels = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
  fastify.io.in(userRoom(userId)).socketsLeave([serverRoom(serverId), ...serverChannels.map((c) => `channel:${c.id}`)])
  fastify.io.to(serverRoom(serverId)).emit(SocketEvents.MEMBER_LEFT, { serverId, userId })
  // (before the call goes out: a webhook they answer for sends nothing more, their leaving included, 1.0.0)
  forgetSeen()
  outgoing(fastify, serverId, 'member.left', { member: { id: userId } })
  void tellMemberLeft(fastify.db, userId, serverId, how)
  // Removed, banned or gone: reports about whoever is now the server's only moderator go to the Admins (0.9.18)
  rehomeSoon([serverId])
  // Out of the server's calls too.
  await reviewVoiceAccess(fastify, serverId).catch((err) => fastify.log.error({ err }, 'reviewing voice access failed'))
}
