import type { FastifyInstance } from 'fastify'
import { SocketEvents } from '@slandr/shared'
import { channelViewers, getChannelAccess } from './access.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'
import { reviewVoiceAccess } from './voice.js'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { channels, user } from '../db/index.js'
import { seenByWholeServer } from './overrides.js'
import { forgetSeen } from './outgoingSeen.js'

export const channelRoom = (channelId: string) => `channel:${channelId}`
const NOBODY = 'nobody'

/**
 * Who hears about a channel (its activity, renames): the whole server when
 * every member sees it (nobody's View channel is denied there and @everyone
 * holds View: seenByWholeServer, 0.10.0); otherwise only the people who can
 * see it (4.1, 0.7.5); for a direct message, its two people.
 *
 * `ageGated` (0.9.14), for what goes on inside a channel rather than the
 * channel itself (who is in its call, its stage): an age-restricted
 * channel's is told only to those of them who have said they're 18 or
 * older, as the channel itself is open only to them.
 */
export async function channelAudience(fastify: FastifyInstance, channel: { id: string; serverId: string | null }, { ageGated = false } = {}) {
  // Whether anyone's View channel is denied here (0.7.5), not just @everyone's, or @everyone isn't given it (0.10.0).
  if (channel.serverId) {
    const [c] = await fastify.db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted })
      .from(channels).where(eq(channels.id, channel.id)).limit(1)
    const restricted = !!c && !(await seenByWholeServer(fastify.db, { ...c, serverId: channel.serverId }))
    if (c && ageGated && c.ageRestricted) {
      const said = sql`(u.adult is true or u.is_bot)`
      const ids = restricted
        ? await adultsAmong(fastify, await channelViewers(fastify.db, channel.id))
        : (await fastify.db.execute<{ user_id: string }>(sql`select m.user_id from server_members m join "user" u on u.id = m.user_id
            where m.server_id = ${channel.serverId}::uuid and ${said}`)).rows.map((r) => r.user_id)
      // Nobody yet: a room nobody is in (to([]) would be every connection on the instance)
      return ids.length ? ids.map(userRoom) : [NOBODY]
    }
    if (c && !restricted) return [serverRoom(channel.serverId)]
  }
  // Nobody (a channel gone as a message arrived, a conversation everyone left): a room nobody is in, as above, never [] (0.10.0)
  return ((rooms) => (rooms.length ? rooms : [NOBODY]))((await channelViewers(fastify.db, channel.id)).map(userRoom))
}

/** Those of these people who have said they're 18 or older (a bot is taken as its owner's business). */
async function adultsAmong(fastify: FastifyInstance, ids: string[]) {
  if (!ids.length) return []
  const rows = await fastify.db.select({ id: user.id }).from(user).where(and(inArray(user.id, ids), or(eq(user.adult, true), eq(user.isBot, true))))
  return rows.map((r) => r.id)
}

/**
 * Who can see a channel changed: everyone in the server refetches its
 * channel list (the server filters it), and sockets that can no longer see
 * the channel stop getting its messages at once.
 */
export async function channelVisibilityChanged(fastify: FastifyInstance, serverId: string, channelId: string) {
  forgetSeen()
  fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNELS_CHANGED, { serverId })
  // Anyone in its call who can't see it now leaves the call.
  await reviewVoiceAccess(fastify, serverId).catch((err) => fastify.log.error({ err }, 'reviewing voice access failed'))
  const sockets = await fastify.io.in(channelRoom(channelId)).fetchSockets()
  for (const socket of sockets) {
    const userId = socket.data.userId as string | undefined
    if (!userId || !(await getChannelAccess(fastify.db, userId, channelId))) socket.leave(channelRoom(channelId))
  }
}
