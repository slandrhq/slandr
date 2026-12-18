import type { FastifyInstance } from 'fastify'
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { Permissions, SocketEvents, hasPermission } from '@slandr/shared'
import { attachments, channels, heldMessages, messageForwards, messages, user } from '../db/index.js'
import { channelPermissionsOf, visibleChannelsSql, type ServerAccess } from './access.js'
import { removeAttachmentsOf } from './attachments.js'
import { auditServer } from './audit.js'
import { beforeDeleting } from './deletions.js'
import { outgoing } from './outgoing.js'
import { dropPollsOf } from './polls.js'
import { reportsChanged } from './reports.js'
import { announceThread } from './threads.js'
import { channelRoom } from './channelEvents.js'

// Deleting one person's recent messages (0.9.12): from their card, or as a
// choice on a ban. One person at a time. A moderator's reach is the
// channels where they hold Manage messages; on a ban, the whole server.

/** The channels of a server where someone deletes other people's messages. */
export async function moderatedChannels(fastify: FastifyInstance, userId: string, serverId: string, access: ServerAccess) {
  const rows = await fastify.db
    .select({ id: channels.id, name: channels.name, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced,
      moderator: sql<boolean>`exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${userId})` })
    .from(channels).where(visibleChannelsSql(access, userId, serverId))
  const mine = await channelPermissionsOf(fastify.db, userId, serverId, access, rows)
  return rows.filter((c) => access.isOwner || hasPermission(mine.get(c.id) ?? 0n, Permissions.MANAGE_MESSAGES) || hasPermission(mine.get(c.id) ?? 0n, Permissions.ADMINISTRATOR))
}

/** What someone wrote in a server since so many hours ago and that is still there: messages, replies in threads, forum posts. A page's discussion root isn't one. */
async function recent(fastify: FastifyInstance, serverId: string, targetId: string, hours: number) {
  return fastify.db
    .select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, channel: channels.name })
    .from(messages).innerJoin(channels, eq(channels.id, messages.channelId))
    .where(and(
      eq(channels.serverId, serverId), eq(messages.authorId, targetId), isNull(messages.deletedAt),
      gte(messages.createdAt, new Date(Date.now() - hours * 60 * 60 * 1000)),
      sql`not exists (select 1 from pages p where p.thread_root_id = ${messages.id})`,
    ))
    .limit(5000)
}

const tally = (rows: { channelId: string; channel: string }[]) => {
  const by = new Map<string, { id: string; name: string; count: number }>()
  for (const r of rows) by.set(r.channelId, { id: r.channelId, name: r.channel, count: (by.get(r.channelId)?.count ?? 0) + 1 })
  return [...by.values()].sort((a, b) => b.count - a.count)
}

/** How many there are to delete, channel by channel, and how many sit where the moderator can't reach (`reach` null: everywhere). */
export async function recentCount(fastify: FastifyInstance, p: { serverId: string; targetId: string; hours: number; reach: string[] | null }) {
  const rows = await recent(fastify, p.serverId, p.targetId, p.hours)
  const mine = p.reach ? rows.filter((r) => p.reach!.includes(r.channelId)) : rows
  return { count: mine.length, channels: tally(mine), elsewhere: rows.length - mine.length }
}

/**
 * Delete them: gone for everyone as a deleted message is, their files and
 * forwards with them, each thread's count put right. What that person had
 * waiting for a moderator in those channels is dropped too.
 */
export async function deleteRecent(fastify: FastifyInstance, p: { serverId: string; targetId: string; actorId: string; hours: number; reach: string[] | null; byBan?: boolean }) {
  const db = fastify.db
  const all = await recent(fastify, p.serverId, p.targetId, p.hours)
  const rows = p.reach ? all.filter((r) => p.reach!.includes(r.channelId)) : all
  const byChannel = new Map<string, typeof rows>()
  for (const r of rows) byChannel.set(r.channelId, [...(byChannel.get(r.channelId) ?? []), r])
  // A module may hold a deletion (lib/deletions.ts): asked channel by channel, before anything goes.
  for (const [channelId, list] of byChannel) await beforeDeleting({ kind: 'message', ids: list.map((m) => m.id), serverId: p.serverId, channelId, actorId: p.actorId, reason: 'deleted' })
  const ids = rows.map((r) => r.id)
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    await db.update(messages).set({ deletedAt: new Date(), content: '', pinnedAt: null, pinnedBy: null, repliesLocked: false }).where(inArray(messages.id, part))
    await db.delete(messageForwards).where(inArray(messageForwards.messageId, part))
    await dropPollsOf(db, part)
  }
  for (const m of rows) {
    await removeAttachmentsOf(db, m.id, fastify.log)
    fastify.io.to(channelRoom(m.channelId)).emit(SocketEvents.MESSAGE_DELETED, { id: m.id, channelId: m.channelId, parentId: m.parentId })
    outgoing(fastify, p.serverId, 'message.deleted', { message: { id: m.id, channelId: m.channelId } }, m.channelId)
  }
  // Each thread that lost replies: its count changes (a thread whose own first message went has none to show).
  const gone = new Set(ids)
  const threads = new Map<string, string>()
  for (const m of rows) if (m.parentId && !gone.has(m.parentId)) threads.set(m.parentId, m.channelId)
  for (const [parentId, channelId] of threads) await announceThread(fastify, channelId, parentId, null)

  // What they had waiting for a moderator goes with it, without a word to them.
  const waiting = await db.update(heldMessages).set({ status: 'refused', handledById: p.actorId, handledAt: new Date() })
    .where(and(eq(heldMessages.serverId, p.serverId), eq(heldMessages.authorId, p.targetId), eq(heldMessages.status, 'waiting'), ...(p.reach ? [inArray(heldMessages.channelId, p.reach.length ? p.reach : ['00000000-0000-0000-0000-000000000000'])] : [])))
    .returning({ id: heldMessages.id })
  if (waiting.length) {
    await db.update(attachments).set({ heldId: null }).where(inArray(attachments.heldId, waiting.map((w) => w.id)))
    reportsChanged(fastify, 'server', p.serverId)
  }

  if (rows.length || waiting.length) {
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, p.targetId)).limit(1)
    await auditServer(db, {
      actorId: p.actorId, serverId: p.serverId, category: 'moderation', action: 'member.messages-deleted', targetUserId: p.targetId,
      details: { name: who?.name ?? null, count: rows.length, hours: p.hours, channels: byChannel.size, ...(p.byBan && { withBan: true }) },
    })
  }
  return { deleted: rows.length, channels: tally(rows), elsewhere: all.length - rows.length }
}
