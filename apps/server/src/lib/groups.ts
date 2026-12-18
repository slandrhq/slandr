import type { FastifyInstance } from 'fastify'
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { SocketEvents, type GroupEvent } from '@slandr/shared'
import { channels, dmParticipants, messages, user, type getDb } from '../db/index.js'
import { avatarOf } from './avatar.js'
import { userRoom } from '../socket/handlers/presence.js'
import { beforeDeleting } from './deletions.js'
import { reopenConversation } from './dms.js'
import { removeAttachmentsIn } from './attachments.js'

type Db = ReturnType<typeof getDb>

// ------------------------------------------------------------------
// Group DMs (2.7, 2.8): a DM channel with is_group, up to GROUP_MAX
// people. Whoever started it manages it (owner_id): renames it and removes
// people. When the manager leaves, whoever has been in it longest takes
// over; the last one out deletes it.
// ------------------------------------------------------------------

/** The people in a group, longest-standing first, deactivated ones left out. */
export async function groupMembers(db: Db, channelId: string) {
  return db
    .select({ id: user.id, name: user.name, image: avatarOf(user), joinedAt: dmParticipants.joinedAt })
    .from(dmParticipants)
    .innerJoin(user, eq(user.id, dmParticipants.userId))
    .where(and(eq(dmParticipants.channelId, channelId), isNull(user.deactivatedAt)))
    .orderBy(asc(dmParticipants.joinedAt), asc(user.name))
}

/** Everyone in it (deactivated too): whose DM lists change. */
export async function participantIds(db: Db, channelId: string) {
  return (await db.select({ id: dmParticipants.userId }).from(dmParticipants).where(eq(dmParticipants.channelId, channelId))).map((p) => p.id)
}

/** These people's DM lists changed: they reload. */
export function dmsChanged(fastify: FastifyInstance, userIds: string[]) {
  if (userIds.length) fastify.io.to(userIds.map(userRoom)).emit(SocketEvents.DMS_CHANGED)
}

/**
 * Post a group event ("Theo added Priya") as a message: a line in the
 * conversation for everyone in it now.
 */
export async function postGroupEvent(fastify: FastifyInstance, channelId: string, actorId: string, event: GroupEvent) {
  await announceGroupEvent(fastify, await writeGroupEvent(fastify.db, channelId, actorId, event))
}

/**
 * A group event's line, written (1.0.0: split from postGroupEvent, so a change and its line can be one transaction) and
 * not yet told: announceGroupEvent, once it's committed.
 */
export async function writeGroupEvent(q: Pick<Db, 'select' | 'insert'>, channelId: string, actorId: string, event: GroupEvent) {
  if (event.userIds?.length) {
    const rows = await q.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, event.userIds))
    const byId = new Map(rows.map((r) => [r.id, r.name]))
    event = { ...event, names: event.userIds.map((id) => byId.get(id) ?? 'someone') }
  }
  const [message] = await q
    .insert(messages)
    .values({ channelId, authorId: actorId, content: '', event })
    .returning({ id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content, event: messages.event, parentId: messages.parentId, editedAt: messages.editedAt, createdAt: messages.createdAt })
  return message
}

/** A group event's line, written, to everyone in the conversation now */
export async function announceGroupEvent(fastify: FastifyInstance, message: Awaited<ReturnType<typeof writeGroupEvent>>) {
  // A line in the conversation reopens it for whoever closed it (0.9.18), as a message does; the callers tell their lists
  await reopenConversation(fastify.db, message.channelId)
  const [author] = message.authorId ? await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(eq(user.id, message.authorId)).limit(1) : []
  fastify.io.to(`channel:${message.channelId}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author, mentions: [], attachments: [], reactions: [] })
}

/**
 * Take someone out of a group (removed, or leaving). If they managed it,
 * the longest-standing member takes over; if nobody's left, it goes.
 * Their open tabs stop getting its messages.
 */
export async function dropFromGroup(fastify: FastifyInstance, channelId: string, userId: string) {
  const db = fastify.db
  await db.delete(dmParticipants).where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, userId)))
  fastify.io.in(userRoom(userId)).socketsLeave(`channel:${channelId}`)
  const [group] = await db.select({ ownerId: channels.ownerId }).from(channels).where(eq(channels.id, channelId)).limit(1)
  const [next] = await db
    .select({ id: dmParticipants.userId })
    .from(dmParticipants)
    .innerJoin(user, eq(user.id, dmParticipants.userId))
    .where(and(eq(dmParticipants.channelId, channelId), ne(dmParticipants.userId, userId), isNull(user.deactivatedAt)))
    .orderBy(asc(dmParticipants.joinedAt))
    .limit(1)
  if (!next) {
    // The last one out: the group goes with them (a module may hold it).
    await beforeDeleting({ kind: 'group', ids: [channelId], channelId, actorId: userId, reason: 'left' })
    // Its files first (their rows would cascade, the files and any video's original in the queue wouldn't; 0.9.19, part twelve)
    await removeAttachmentsIn(db, [channelId], fastify.log)
    await db.delete(channels).where(eq(channels.id, channelId))
    return { deleted: true, ownerId: null }
  }
  if (!group?.ownerId || group.ownerId === userId) {
    await db.update(channels).set({ ownerId: next.id, updatedAt: new Date() }).where(eq(channels.id, channelId))
    return { deleted: false, ownerId: next.id }
  }
  return { deleted: false, ownerId: group.ownerId }
}

/** Of these people, the ones already in the group. */
export async function alreadyIn(db: Db, channelId: string, userIds: string[]) {
  if (userIds.length === 0) return new Set<string>()
  const rows = await db.select({ id: dmParticipants.userId }).from(dmParticipants)
    .where(and(eq(dmParticipants.channelId, channelId), inArray(dmParticipants.userId, userIds)))
  return new Set(rows.map((r) => r.id))
}
