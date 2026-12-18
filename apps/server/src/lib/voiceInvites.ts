import type { FastifyInstance } from 'fastify'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { SocketEvents, type VoiceInviteInfo, type VoiceInviteToast } from '@slandr/shared'
import { channels, messages, user, voiceInvites, type getDb } from '../db/index.js'
import { avatarOf } from './avatar.js'
import { channelAudience } from './channelEvents.js'
import { notifyNewMessage } from './notify.js'
import { dmKey, openDm, reopenConversation } from './dms.js'
import { dmBlocked, mayMessage } from './people.js'
import { userRoom } from '../socket/handlers/presence.js'

/**
 * A message's voice invitation card (3.13), or null for an ordinary
 * message: which call, and whether it has ended. Select it next to a
 * message's own columns ("messages" in the query).
 */
export const voiceInviteColumns = sql<VoiceInviteInfo | null>`(
  select json_build_object(
    'serverId', vi.server_id, 'serverName', s.name,
    'channelId', vi.channel_id, 'channelName', c.name,
    'endedAt', vi.ended_at
  )
  from voice_invites vi
  left join channels c on c.id = vi.channel_id
  left join servers s on s.id = vi.server_id
  where vi.message_id = "messages"."id"
)`

/**
 * Why an invitation may not go from one person to another, or null when it may (0.10.0 F5, S41). It comes as a
 * direct message, so it takes what a direct message takes: in a conversation they already have, no block either way
 * (as sending there); with none, what starting one takes (POST /api/dms): not a bot, then friends or a server in
 * common where the inviter isn't held, and no block.
 */
export async function inviteRefusal(db: ReturnType<typeof getDb>, fromId: string, toId: string): Promise<'BLOCKED' | 'BOT' | null> {
  const [existing] = await db.select({ id: channels.id }).from(channels).where(eq(channels.dmKey, dmKey(fromId, toId))).limit(1)
  if (existing) return (await dmBlocked(db, existing.id, fromId)) ? 'BLOCKED' : null
  // A bot (0.8.0) answers people who message it; it doesn't message first, so it invites only into a conversation
  // someone started with it
  const [from] = await db.select({ isBot: user.isBot }).from(user).where(eq(user.id, fromId)).limit(1)
  if (!from || from.isBot) return 'BOT'
  return (await mayMessage(db, fromId, toId)) ? null : 'BLOCKED'
}

/**
 * Invites someone to the call you're in (3.13): a direct message from you
 * with a Join card, the usual DM notification, and a toast with Join and
 * Not now (3.14). An invitation already open (from you, for this call)
 * isn't sent twice. { refused }, with nothing made or sent, when the DM
 * rules refuse it (inviteRefusal); the caller checks who may join the call,
 * a confirmed email and About.
 */
export async function sendVoiceInvite(fastify: FastifyInstance, invite: {
  fromId: string
  toId: string
  serverId: string
  serverName: string
  channelId: string
  channelName: string
}): Promise<{ messageId: string; dmChannelId: string; resent: boolean } | { refused: 'BLOCKED' | 'BOT' }> {
  const refused = await inviteRefusal(fastify.db, invite.fromId, invite.toId)
  if (refused) return { refused }
  const { channelId: dmChannelId } = await openDm(fastify.db, invite.fromId, invite.toId)
  const [open] = await fastify.db
    .select({ messageId: voiceInvites.messageId })
    .from(voiceInvites)
    .where(and(eq(voiceInvites.channelId, invite.channelId), eq(voiceInvites.inviterId, invite.fromId), eq(voiceInvites.inviteeId, invite.toId), isNull(voiceInvites.endedAt)))
    .limit(1)
  if (open) return { messageId: open.messageId, dmChannelId, resent: true }

  const content = `Invited you to voice: ${invite.channelName} in ${invite.serverName}`
  const message = await fastify.db.transaction(async (tx) => {
    const [row] = await tx.insert(messages).values({ channelId: dmChannelId, authorId: invite.fromId, content }).returning({
      id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content,
      parentId: messages.parentId, editedAt: messages.editedAt, createdAt: messages.createdAt,
    })
    await tx.insert(voiceInvites).values({ messageId: row.id, serverId: invite.serverId, channelId: invite.channelId, inviterId: invite.fromId, inviteeId: invite.toId })
    // A conversation someone closed is back on their list (0.9.18)
    await reopenConversation(tx, dmChannelId)
    return row
  })

  const [author] = await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(eq(user.id, invite.fromId)).limit(1)
  const card: VoiceInviteInfo = { serverId: invite.serverId, serverName: invite.serverName, channelId: invite.channelId, channelName: invite.channelName, endedAt: null }
  // As any direct message: live to the conversation, its dot, a notification.
  fastify.io.to(`channel:${dmChannelId}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author, mentions: [], voiceInvite: card })
  fastify.io.to(await channelAudience(fastify, { id: dmChannelId, serverId: null })).emit(SocketEvents.CHANNEL_ACTIVITY, {
    serverId: null, channelId: dmChannelId, messageId: message.id, authorId: invite.fromId,
  })
  notifyNewMessage(fastify, { id: message.id, channelId: dmChannelId, authorId: invite.fromId, content })
    .catch((err) => fastify.log.error({ err }, 'sending notifications failed'))
  const toast: VoiceInviteToast = {
    messageId: message.id, dmChannelId, from: author,
    serverId: invite.serverId, serverName: invite.serverName, channelId: invite.channelId, channelName: invite.channelName,
  }
  fastify.io.to(userRoom(invite.toId)).emit(SocketEvents.VOICE_INVITE, toast)
  return { messageId: message.id, dmChannelId, resent: false }
}
