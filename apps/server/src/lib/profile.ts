import type { FastifyInstance } from 'fastify'
import { eq, sql } from 'drizzle-orm'
import { SocketEvents, type CustomStatus } from '@slandr/shared'
import { serverMembers, user } from '../db/index.js'
import { isSessionActive } from './access.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'
import { avatarOf } from './avatar.js'

/**
 * Someone's custom status (0.7.7) as others see it: { emoji, text,
 * expiresAt } while it hasn't run out and they aren't Invisible, else null.
 * Callers still drop it for anyone shown offline.
 */
export function customStatusOf(t: typeof user) {
  return sql<CustomStatus | null>`case when (${t.statusEmoji} is not null or ${t.statusText} is not null)
      and (${t.statusExpiresAt} is null or ${t.statusExpiresAt} > now()) and ${t.presenceStatus} <> 'invisible'
    then json_build_object('emoji', ${t.statusEmoji}, 'text', coalesce(${t.statusText}, ''), 'expiresAt', to_char(${t.statusExpiresAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    else null end`
}

/**
 * A message's author as a server knows them (0.7.7): their nickname and
 * avatar there, else the account's. With no server (a DM), the account's.
 */
export function authorIn(serverId: string | null | ReturnType<typeof sql>) {
  const here = (col: string) => sql.raw(`(select sm.${col} from server_members sm where sm.user_id = "user"."id" and sm.server_id = `)
  return {
    id: user.id,
    name: serverId ? sql<string>`coalesce(${here('nickname')}${serverId}), ${user.name})` : sql<string>`${user.name}`,
    image: serverId ? sql<string | null>`coalesce(${here('avatar')}${serverId}), ${avatarOf(user)})` : avatarOf(user),
    deactivated: sql<boolean>`${user.deactivatedAt} is not null`,
    // A bot (0.8.0): shown with a BOT tag.
    bot: user.isBot,
    // A demo account (0.9.19): the demo picture, no online status, no messages
    demo: sql<boolean>`${user.demoAt} is not null`,
  }
}

/** Tell everyone who shares a server with this person (and their own tabs) about their public profile. */
export async function announceProfile(fastify: FastifyInstance, userId: string) {
  const [profile] = await fastify.db
    .select({ id: user.id, name: user.name, image: avatarOf(user), bio: user.bio, accent: user.accent, customStatus: customStatusOf(user), bot: user.isBot, demo: sql<boolean>`${user.demoAt} is not null` })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  if (!profile) return
  const memberships = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, userId))
  fastify.io.to([userRoom(userId), ...memberships.map((m) => serverRoom(m.serverId))]).emit(SocketEvents.USER_UPDATED, { user: profile })
}

/** Disconnect this person's sockets whose session was signed out or revoked. */
export async function dropRevokedSockets(fastify: FastifyInstance, userId: string) {
  const sockets = await fastify.io.in(userRoom(userId)).fetchSockets()
  for (const socket of sockets) {
    if (!(await isSessionActive(fastify.db, socket.data.sessionId))) socket.disconnect(true)
  }
}
