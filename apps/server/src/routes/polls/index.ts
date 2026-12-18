import type { FastifyPluginAsync } from 'fastify'
import { eq } from 'drizzle-orm'
import { Permissions, SocketEvents, VoteSchema } from '@slandr/shared'
import { pollAnswers, polls } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { LOOKING_ONLY, actsBy, can, getChannelAccess } from '../../lib/access.js'
import { limitMessage, postingLimit } from '../../lib/safety.js'
import { pollEnded, pollOf, pollsFor, replaceVotes } from '../../lib/polls.js'
import { tellTookPart } from '../../lib/tell.js'
import { rateLimit } from '../../lib/rateLimit.js'

// ------------------------------------------------------------------
// Polls (0.7.5), mounted at /api/polls: one as you see it, voting (and
// changing or taking back your vote), and ending it early. Made with a
// message (message:send with a poll).
// ------------------------------------------------------------------
const pollRoutes: FastifyPluginAsync = async (fastify) => {
  const db = fastify.db

  async function visible(pollId: string, me: string) {
    const row = await pollOf(db, pollId)
    if (!row || row.deletedAt) return null
    const access = await getChannelAccess(db, me, row.channelId)
    if (!access || !can(access, Permissions.VIEW_CHANNEL) || (!access.dm && !can(access, Permissions.READ_HISTORY))) return null
    return { ...row, access }
  }
  const announce = (channelId: string, pollId: string, messageId: string) =>
    fastify.io.to(`channel:${channelId}`).emit(SocketEvents.POLL_UPDATED, { channelId, pollId, messageId })

  // GET /:pollId
  fastify.get('/:pollId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { pollId } = request.params as { pollId: string }
      const me = request.user!.id
      const row = await visible(pollId, me)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ poll: (await pollsFor(db, [row.poll.messageId], me)).get(row.poll.messageId) })
    },
  })

  // PUT /:pollId/votes  { answerIds } — voting takes what reacting takes (its limit too, 0.10.0: each vote makes
  // everyone in the channel fetch the poll again)
  fastify.put('/:pollId/votes', {
    preHandler: [requireAuth, rateLimit('react')],
    async handler(request, reply) {
      const { pollId } = request.params as { pollId: string }
      const me = request.user!.id
      // (the poll first, then the body: 0.10.0 F9a, S115)
      const row = await visible(pollId, me)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      const body = VoteSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed') })
      // Anyone who can read a poll can vote in it (0.9.12; it took Send messages): a channel only some roles post in
      // can still ask everyone. A timeout stops voting, as it stops reacting. An instance Admin looking in isn't one
      // of the people asked: they vote only as a moderator, who may react; a read-only look doesn't.
      if (!actsBy(row.access, Permissions.ADD_REACTIONS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      if (pollEnded(row.poll)) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This poll has ended.') })
      const limit = await postingLimit(fastify, { userId: me, access: row.access, kind: 'react', t: request.t })
      if (limit) return reply.status(403).send({ error: request.t('Forbidden'), message: limitMessage(limit, '', request.t), code: limit.code })
      const ids = [...new Set(body.data.answerIds)]
      if (!row.poll.multiple && ids.length > 1) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Pick one answer.') })
      const valid = new Set((await db.select({ id: pollAnswers.id }).from(pollAnswers).where(eq(pollAnswers.pollId, pollId))).map((a) => a.id))
      if (!ids.every((id) => valid.has(id))) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Not one of its answers.') })
      await replaceVotes(db, pollId, me, ids)
      announce(row.channelId, pollId, row.poll.messageId)
      // The bus (0.9.19): a vote cast (not one taken back), in a server's channel
      if (ids.length) void tellTookPart('poll.voted', db, me, row.access.channel.serverId, row.channelId)
      return reply.send({ poll: (await pollsFor(db, [row.poll.messageId], me)).get(row.poll.messageId) })
    },
  })

  // POST /:pollId/end — the person who made it ends it early
  fastify.post('/:pollId/end', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { pollId } = request.params as { pollId: string }
      const me = request.user!.id
      const row = await visible(pollId, me)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      if (row.authorId !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only the person who made the poll can end it.') })
      if (!actsBy(row.access, Permissions.SEND_MESSAGES)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      if (pollEnded(row.poll)) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('It has ended already.') })
      await db.update(polls).set({ endedAt: new Date() }).where(eq(polls.id, pollId))
      announce(row.channelId, pollId, row.poll.messageId)
      return reply.send({ poll: (await pollsFor(db, [row.poll.messageId], me)).get(row.poll.messageId) })
    },
  })
}

export default pollRoutes
