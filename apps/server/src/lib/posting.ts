import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { attachments, channels, forumPostTags, forumPosts, messages, user } from '../db/index.js'
import type { ChannelAccess } from './access.js'
import { attachmentsFor, describe } from './attachments.js'
import { channelAudience } from './channelEvents.js'
import { announcePost, postInfos } from './forums.js'
import { allowedMentions } from './mentions.js'
import { mentionsIn, notifyNewMessage, resolveMentions } from './notify.js'
import { createPoll, pollsFor } from './polls.js'
import { authorIn } from './profile.js'
import { outgoing } from './outgoing.js'
import { tellTookPart } from './tell.js'
import { posted } from './safety.js'
import { announceThread, markThreadRead } from './threads.js'
import { reopenConversation } from './dms.js'

/**
 * Save a message that has passed every check and tell everyone who should
 * hear of it: the channel's sockets, the thread or the forum's list, the
 * channel's unread mark, outgoing webhooks, notifications. What a
 * message:send does once it may be sent (socket/handlers/message.ts), and
 * what posting a held message does later (0.9.12, lib/held.ts), which is
 * why it lives here: `heldSentAt` is when a held message was really sent.
 */
export async function deliverMessage(fastify: FastifyInstance, p: {
  access: ChannelAccess
  userId: string
  nonce: string
  channelId: string
  parentId: string | null
  content: string
  title?: string | null
  postTags?: string[]
  poll?: Parameters<typeof createPoll>[2]
  attachmentIds: string[]
  heldSentAt?: Date | null
  // Its pictures blurred until someone chooses Show (0.9.18), and their alt text by attachment id, written here, once
  // it may be posted
  sensitive?: boolean
  alts?: Record<string, string>
  /**
   * Run first in the message's transaction (0.10.0 E3-4): a direct conversation's send guard (lib/e2eeSend.ts), or a
   * held message marked posted (1.0.1, lib/held.ts). It throws to refuse the message, nothing stored
   */
  guard?: (tx: Pick<FastifyInstance['db'], 'select' | 'update'>) => Promise<void>
}) {
  const { access, userId, channelId, parentId, attachmentIds, poll } = p
  const forum = access.channel.type === 'forum'
  // A forum's post: what's sent to the channel itself. A gallery's may have no title (''), and shows its first line instead (0.9.18).
  const isPost = forum && !parentId && p.title != null
  const title = isPost ? p.title! : undefined, postTags = p.postTags ?? []
  const io = fastify.io
  // Everything but the search column, which is Postgres's business. The
  // message and its files go in together.
  const { message, files } = await fastify.db.transaction(async (tx) => {
    if (p.guard) await p.guard(tx)
    const [{ search: _search, ...message }] = await tx
      .insert(messages)
      .values({ nonce: p.nonce, channelId, authorId: userId, content: p.content, parentId, viaAdmin: access.adminView === 'moderate', heldSentAt: p.heldSentAt ?? null, sensitive: !!p.sensitive && attachmentIds.length > 0 })
      .returning()
    if (poll) await createPoll(tx, message.id, poll)
    // A conversation someone closed is back on their list (0.9.18)
    if (access.dm) await reopenConversation(tx, channelId)
    if (title !== undefined) {
      await tx.insert(forumPosts).values({ messageId: message.id, channelId, title })
      if (postTags.length) await tx.insert(forumPostTags).values(postTags.map((tagId) => ({ messageId: message.id, tagId })))
    }
    if (attachmentIds.length && p.alts) await writeAlts(tx, p.alts, userId)
    let files = attachmentIds.length
      ? await tx.update(attachments).set({ messageId: message.id, heldId: null, sentAt: message.createdAt })
        .where(and(inArray(attachments.id, attachmentIds), isNull(attachments.messageId), isNull(attachments.pageId)))
        .returning()
      : []
    // In the order they were attached (0.9.18: a gallery's post puts any first, its card's), which is how they're
    // read back: by when each was added. Uploads at once can share a millisecond here (the database keeps
    // microseconds), so several take a millisecond each, in the order they were attached.
    if (files.length > 1) {
      const start = Math.min(...files.map((f) => f.createdAt.getTime()))
      const wanted = attachmentIds.filter((id) => files.some((f) => f.id === id))
      files = await Promise.all(wanted.map(async (id, i) => (await tx.update(attachments).set({ createdAt: new Date(start + i) }).where(eq(attachments.id, id)).returning())[0]))
    }
    return { message, files }
  })
  await posted(fastify, access, userId)
  // In the order they were attached.
  const described = files.map(describe).sort((a, b) => attachmentIds.indexOf(a.id) - attachmentIds.indexOf(b.id))
  // What a notification says of a message that's only files.
  const said = (poll ? `📊 ${poll.question}` : message.content) || (described.length === 1 ? `📎 ${described[0].filename}` : `📎 ${described.length} files`)
  const notifyText = title ? `${title}: ${said}` : said

  // Public profile fields only — this goes to everyone in the channel.
  const [author] = await fastify.db
    .select((({ id, name, image, bot, demo }) => ({ id, name, image, bot, demo }))(authorIn(access.channel.serverId)))
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)

  const resolved = await resolveMentions(fastify.db, access.channel.serverId, [message.content])
  // Direct messages have no mentions (2.3).
  // A poll goes out as anyone sees it before voting; each person fetches their own view.
  const pollView = poll ? (await pollsFor(fastify.db, [message.id], '')).get(message.id) : undefined
  const post = title !== undefined ? (await postInfos(fastify.db, [message.id])).get(message.id) : undefined
  io.to(`channel:${channelId}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author, mentions: access.dm ? [] : mentionsIn(message.content, resolved), attachments: described, reactions: [], ...(pollView && { poll: pollView }), ...(post && { post }) })
  if (post) announcePost(fastify, channelId, message.id, 'created')
  outgoing(fastify, access.channel.serverId, 'message.posted', { message: { id: message.id, channelId, parentId: message.parentId ?? null, content: message.content, createdAt: new Date(message.createdAt).toISOString(), author: { id: author.id, name: author.name, bot: !!author.bot } } }, channelId)
  // The bus (0.9.19): someone took part in a server's channel (a DM or a group is never told)
  void tellTookPart('message.posted', fastify.db, userId, access.channel.serverId, channelId)
  if (parentId) {
    // Thread replies stay in the thread: no channel activity (3.2).
    await markThreadRead(fastify.db, userId, parentId)
    await announceThread(fastify, channelId, parentId, userId)
    // A reply opens a closed post again, and the forum's list hears of the new reply.
    if (forum) {
      await fastify.db.update(forumPosts).set({ closedAt: null, closedBy: null }).where(and(eq(forumPosts.messageId, parentId), isNotNull(forumPosts.closedAt)))
      announcePost(fastify, channelId, parentId, 'updated')
    }
    notifyNewMessage(fastify, { id: message.id, channelId, authorId: userId, content: notifyText, parentId })
      .catch((err) => fastify.log.error({ err }, 'sending notifications failed'))
    return message
  }
  // No content: just enough for other members to mark the channel unread.
  // A private channel's activity only reaches those who can see it (4.1).
  io.to(await channelAudience(fastify, access.channel)).emit(SocketEvents.CHANNEL_ACTIVITY, { serverId: access.channel.serverId, channelId, messageId: message.id, authorId: userId })
  notifyNewMessage(fastify, { id: message.id, channelId, authorId: userId, content: notifyText })
    .catch((err) => fastify.log.error({ err }, 'sending notifications failed'))
  return message
}

/**
 * Post a plain message in a server channel on behalf of an account that
 * isn't connected: an incoming webhook (0.8.0). The same shape as a
 * message:send (socket/handlers/message.ts) without files, polls or
 * threads: saved, sent to the channel's sockets, the channel marked active
 * for everyone who can see it, and notifications sent. Group mentions
 * (@everyone, @here, roles) are written out as plain text: a webhook holds
 * no Mention everyone.
 */
export async function postPlainMessage(fastify: FastifyInstance, p: { channelId: string; authorId: string; content: string; title?: string }) {
  const [channel] = await fastify.db
    .select({ id: channels.id, serverId: channels.serverId, isPrivate: channels.isPrivate, isGroup: channels.isGroup, type: channels.type, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, forumLayout: channels.forumLayout })
    .from(channels)
    .where(eq(channels.id, p.channelId))
    .limit(1)
  // A forum (0.9.11) takes it as a post: titled by what the sender said (Discord's thread_name), else by its first line.
  if (!channel || !channel.serverId || (channel.type !== 'text' && channel.type !== 'forum')) return null
  // A gallery's post carries a picture (0.9.18), and a webhook's message has none
  if (channel.type === 'forum' && channel.forumLayout === 'gallery') return 'gallery' as const
  const title = channel.type === 'forum' ? (p.title?.trim() || p.content.split('\n')[0].replace(/[*_~`#>[\]()]/g, '').trim() || 'Untitled').slice(0, 100) : null
  const { forumLayout: _layout, ...place } = channel
  const access: ChannelAccess = { isOwner: false, permissions: 0n, rank: 0, channel: { ...place, type: channel.type }, moderator: false }
  const content = await allowedMentions(fastify.db, p.content, access)

  const [{ search: _search, ...message }] = await fastify.db
    .insert(messages)
    .values({ nonce: randomUUID(), channelId: channel.id, authorId: p.authorId, content, parentId: null, viaAdmin: false })
    .returning()
  if (title) await fastify.db.insert(forumPosts).values({ messageId: message.id, channelId: channel.id, title })
  const post = title ? { title, tagIds: [], locked: false, closedAt: null, pinnedAt: null } : undefined
  const [author] = await fastify.db
    .select((({ id, name, image, bot, demo }) => ({ id, name, image, bot, demo }))(authorIn(channel.serverId)))
    .from(user)
    .where(eq(user.id, p.authorId))
    .limit(1)
  const resolved = await resolveMentions(fastify.db, channel.serverId, [message.content])
  fastify.io.to(`channel:${channel.id}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author, mentions: mentionsIn(message.content, resolved), attachments: [], reactions: [], ...(post && { post }) })
  if (post) fastify.io.to(`channel:${channel.id}`).emit(SocketEvents.FORUM_POST, { channelId: channel.id, postId: message.id, kind: 'created' })
  outgoing(fastify, channel.serverId, 'message.posted', { message: { id: message.id, channelId: channel.id, parentId: null, content: message.content, createdAt: new Date(message.createdAt).toISOString(), author: { id: author.id, name: author.name, bot: !!author.bot } } }, channel.id)
  void tellTookPart('message.posted', fastify.db, p.authorId, channel.serverId, channel.id)
  fastify.io.to(await channelAudience(fastify, channel)).emit(SocketEvents.CHANNEL_ACTIVITY, { serverId: channel.serverId, channelId: channel.id, messageId: message.id, authorId: p.authorId })
  notifyNewMessage(fastify, { id: message.id, channelId: channel.id, authorId: p.authorId, content: title ? `${title}: ${message.content}` : message.content })
    .catch((err) => fastify.log.error({ err }, 'sending notifications failed'))
  return message
}

/**
 * A message's pictures changed (0.9.18): their alt text, or whether it's
 * Sensitive. Everyone looking at it hears how they are now (message:files),
 * and a forum's list reads its post again.
 */
export async function announceFiles(fastify: FastifyInstance, messageId: string) {
  const [m] = await fastify.db.select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, sensitive: messages.sensitive, isPost: forumPosts.messageId })
    .from(messages).leftJoin(forumPosts, eq(forumPosts.messageId, messages.id)).where(eq(messages.id, messageId)).limit(1)
  if (!m) return
  const files = (await attachmentsFor(fastify.db, [m.id])).get(m.id) ?? []
  fastify.io.to(`channel:${m.channelId}`).emit(SocketEvents.MESSAGE_FILES, { id: m.id, channelId: m.channelId, parentId: m.parentId, attachments: files, sensitive: m.sensitive })
  if (m.isPost) announcePost(fastify, m.channelId, m.id, 'updated')
}

/**
 * Alt text (0.9.18) onto a message's pictures, before they go out with it (or while they wait with it, held): only the
 * sender's own uploads not yet sent, pictures only, never a sealed file. '' leaves none.
 */
export async function writeAlts(db: Pick<FastifyInstance['db'], 'update'>, alts: Record<string, string>, uploaderId: string) {
  for (const [id, altText] of Object.entries(alts)) {
    await db.update(attachments).set({ altText: altText || null })
      // A picture's alone: a video (0.9.18) has a width too, and no alt text
      .where(and(eq(attachments.id, id), eq(attachments.uploaderId, uploaderId), isNull(attachments.messageId), isNull(attachments.pageId), eq(attachments.encrypted, false), isNotNull(attachments.width), eq(attachments.contentType, 'image/webp')))
  }
}
