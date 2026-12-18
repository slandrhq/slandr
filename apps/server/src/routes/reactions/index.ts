import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, eq, sql } from 'drizzle-orm'
import { CUSTOM_REACTION, MAX_REACTIONS_PER_MESSAGE, Permissions, SocketEvents, isReactionEmoji, normalizeEmoji, type ReactionEvent } from '@slandr/shared'
import { channels, messageReactions, messages, serverEmoji, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { LOOKING_ONLY, actsBy, can, getChannelAccess } from '../../lib/access.js'
import { channelRoom } from '../../lib/channelEvents.js'
import { reactionCount } from '../../lib/reactions.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { avatarOf } from '../../lib/avatar.js'
import { limitMessage, postingLimit } from '../../lib/safety.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { tellTookPart } from '../../lib/tell.js'

type Params = { messageId: string; emoji: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Reactions (3.17), for messages in server channels and direct messages
 * alike: reacting takes what posting takes (seeing the channel, its history,
 * and Send messages); anyone who can read the message sees who reacted.
 */
const reactionRoutes: FastifyPluginAsync = async (fastify) => {
  /** The message and your access to it, or a reply already sent. */
  async function target(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply, toReact: boolean) {
    const { messageId } = request.params
    // One spelling per emoji: 👍 and 👍 with a presentation selector are the same reaction.
    // A server's own emoji (0.7.7) is "custom:<id>"; anything else, one emoji.
    const custom = CUSTOM_REACTION.exec(request.params.emoji)
    const emoji = custom ? request.params.emoji : normalizeEmoji(request.params.emoji)
    if (!UUID.test(messageId)) { reply.status(404).send({ error: request.t('Not found') }); return null }
    if (!custom && !isReactionEmoji(emoji)) { reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That isn’t one emoji.') }); return null }
    const [message] = await fastify.db
      .select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, deleted: sql<boolean>`${messages.deletedAt} is not null`, sealed: sql<boolean>`${messages.e2eeEpoch} is not null` })
      .from(messages)
      .where(eq(messages.id, messageId))
      .limit(1)
    const access = message && await getChannelAccess(fastify.db, request.user!.id, message.channelId)
    if (!message || message.deleted || !access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) {
      reply.status(404).send({ error: request.t('Not found') }); return null
    }
    // An instance Admin looking in reacts, and takes a reaction of theirs off, only as a moderator (who holds
    // Add reactions): a read-only look joins no reaction that is already there, and leaves what it once put on.
    if (!actsBy(access, Permissions.ADD_REACTIONS) && (request.method === 'PUT' || request.method === 'DELETE')) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) }); return null }
    // A new emoji on a message takes Add reactions (0.9.11; it was Send messages). Adding to one that's
    // already there takes only reading the channel, so a channel's moderators can put up what people vote with.
    if (toReact && !can(access, Permissions.ADD_REACTIONS)) {
      const [there] = await fastify.db.select({ emoji: messageReactions.emoji }).from(messageReactions)
        .where(and(eq(messageReactions.messageId, message.id), eq(messageReactions.emoji, emoji))).limit(1)
      if (!there) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Your roles here don’t include Add reactions. You can add to a reaction that’s already on a message.'), code: 'NO_ADD_REACTIONS' }); return null }
    }
    // Only this server's emoji, and only in it.
    if (toReact && custom) {
      const [found] = access.channel.serverId
        ? await fastify.db.select({ id: serverEmoji.id }).from(serverEmoji).where(and(eq(serverEmoji.id, custom[1]), eq(serverEmoji.serverId, access.channel.serverId))).limit(1)
        : []
      if (!found) { reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That emoji isn’t this server’s.') }); return null }
    }
    if (toReact && await mustAcceptAbout(fastify.db, request.user!.id)) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' }); return null }
    // An encrypted message (1.0.0): this version puts no reaction on it, plain or sealed. Taking one off stays as it was.
    if (toReact && message.sealed) { reply.status(409).send({ error: request.t('Conflict'), message: request.t('This message is encrypted, and this version of Slandr can’t react to it.'), code: 'ENCRYPTION_UNAVAILABLE' }); return null }
    // Timed out: reading only (3.49).
    const limit = toReact ? await postingLimit(fastify, { userId: request.user!.id, access, kind: 'react', t: request.t }) : null
    if (limit) { reply.status(403).send({ error: request.t('Forbidden'), message: limitMessage(limit, '', request.t), code: limit.code, limit }); return null }
    return { message, emoji, serverId: access.channel.serverId }
  }

  const announce = async (m: { id: string; channelId: string; parentId: string | null }, emoji: string, userId: string, added: boolean) => {
    const event: ReactionEvent = { messageId: m.id, channelId: m.channelId, parentId: m.parentId, emoji, userId, added, count: await reactionCount(fastify.db, m.id, emoji) }
    fastify.io.to(channelRoom(m.channelId)).emit(SocketEvents.MESSAGE_REACTION, event)
  }

  // ----------------------------------------------------------------
  // PUT /api/messages/:messageId/reactions/:emoji — react (again is a no-op)
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/:messageId/reactions/:emoji', {
    preHandler: [requireAuth, rateLimit('react')],
    async handler(request, reply) {
      const found = await target(request, reply, true)
      if (!found) return
      const { message, emoji, serverId } = found
      // At most MAX_REACTIONS_PER_MESSAGE different emoji on one message (0.10.0 react-toast: TOO_MANY_KINDS, which the app
      // shows in these words)
      const [kinds] = await fastify.db
        .select({ n: sql<number>`count(distinct ${messageReactions.emoji})::int`, has: sql<boolean>`bool_or(${messageReactions.emoji} = ${emoji})` })
        .from(messageReactions)
        .where(eq(messageReactions.messageId, message.id))
      if (!kinds.has && kinds.n >= MAX_REACTIONS_PER_MESSAGE) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A message can have {{max}} different reactions at most.', { max: MAX_REACTIONS_PER_MESSAGE }), code: 'TOO_MANY_KINDS' })
      }
      // (1.0.0: a reaction in a direct conversation that's encrypted isn't taken, 409 ENCRYPTED_ONLY, until someone in it
      // continues without encryption. Read with the conversation's row shared-locked in the insert's transaction, as a send
      // is (lib/e2eeSend.ts), so continuing waits for a reaction taken just before it. Waiting, off and server channels: as before)
      const added = await fastify.db.transaction(async (tx) => {
        if (!serverId) {
          const [ch] = await tx.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, message.channelId)).for('share')
          if (ch?.encryption === 'on') return null
        }
        return tx.insert(messageReactions)
          .values({ messageId: message.id, userId: request.user!.id, emoji })
          .onConflictDoNothing()
          .returning({ emoji: messageReactions.emoji })
      })
      if (!added) return reply.status(409).send({ error: request.t('Conflict'), code: 'ENCRYPTED_ONLY', message: request.t('This conversation is encrypted, and this version of Slandr can’t react in it. To react here, continue without encryption.') })
      if (added.length) {
        await announce(message, emoji, request.user!.id, true)
        // The bus (0.9.19): only a reaction that wasn't there already, in a server's channel
        void tellTookPart('reaction.added', fastify.db, request.user!.id, serverId, message.channelId)
      }
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/messages/:messageId/reactions/:emoji — take yours away
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Params }>('/:messageId/reactions/:emoji', {
    preHandler: [requireAuth, rateLimit('react')],
    async handler(request, reply) {
      const found = await target(request, reply, false)
      if (!found) return
      const { message, emoji } = found
      const removed = await fastify.db
        .delete(messageReactions)
        .where(and(eq(messageReactions.messageId, message.id), eq(messageReactions.userId, request.user!.id), eq(messageReactions.emoji, emoji)))
        .returning({ emoji: messageReactions.emoji })
      if (removed.length) await announce(message, emoji, request.user!.id, false)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/messages/:messageId/reactions/:emoji — who reacted (3.33), first 100
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:messageId/reactions/:emoji', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const found = await target(request, reply, false)
      if (!found) return
      const people = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user) })
        .from(messageReactions)
        .innerJoin(user, eq(messageReactions.userId, user.id))
        .where(and(eq(messageReactions.messageId, found.message.id), eq(messageReactions.emoji, found.emoji)))
        .orderBy(asc(messageReactions.createdAt))
        .limit(100)
      return reply.send({ people })
    },
  })
}

export default reactionRoutes
