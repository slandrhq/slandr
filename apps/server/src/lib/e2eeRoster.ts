import type { FastifyInstance } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import { channels, dmParticipants } from '../db/index.js'
import { userRoom } from '../socket/handlers/presence.js'

// An encrypted conversation's bookkeeping (0.9.2; 1.0.0 keeps only this): its people's apps hear when its encryption or
// its roster moves (`e2ee:conversation`), as before. No keys and no checks.

/** The people of a conversation hear that its encryption, or its group, moved on (`e2ee:conversation`, its payload as before) */
export async function tell(fastify: FastifyInstance, channelId: string, extra: Record<string, unknown> = {}) {
  const ids = (await fastify.db.select({ id: dmParticipants.userId }).from(dmParticipants).where(eq(dmParticipants.channelId, channelId))).map((p) => p.id)
  if (ids.length) fastify.io.to(ids.map(userRoom)).emit('e2ee:conversation', { channelId, ...extra })
}

/**
 * Every encrypted conversation of an account (on, or waiting to be) hears that its roster changed (0.10.0 E3-4, S84): one
 * of its active devices removed, the account deactivated, reactivated or its deletion asked for. A failure is logged,
 * never thrown: what changed the roster has already happened
 */
export async function tellConversationsOf(fastify: FastifyInstance, userId: string) {
  try {
    const theirs = await fastify.db.select({ id: channels.id }).from(dmParticipants).innerJoin(channels, eq(channels.id, dmParticipants.channelId))
      .where(and(eq(dmParticipants.userId, userId), inArray(channels.encryption, ['on', 'waiting'])))
    await Promise.all(theirs.map((c) => tell(fastify, c.id)))
    return theirs.length
  } catch (err) {
    fastify.log.warn({ err }, 'e2ee: an account\'s conversations could not be told its roster changed') // i18n-english: a log's words
    return 0
  }
}
