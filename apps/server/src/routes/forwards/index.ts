import type { FastifyPluginAsync } from 'fastify'
import { ForwardMessageSchema, issueWords } from '@slandr/shared'
import { requireAuth } from '../../middleware/requireAuth.js'
import { forwardMessage } from '../../lib/forwards.js'
import { rateLimit } from '../../lib/rateLimit.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ------------------------------------------------------------------
// Forwarding a message (0.9.11). Mounted at /api/messages.
//   POST /:messageId/forward  { to: [channelId, …up to 5], note? }
// A copy of a message you can read, sent as a message of your own to each
// place you can post in: a text channel, a direct message or a group. It
// answers with what happened in each place.
// ------------------------------------------------------------------
const forwardRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post<{ Params: { messageId: string } }>('/:messageId/forward', {
    preHandler: [requireAuth, rateLimit('react')],
    async handler(request, reply) {
      const { messageId } = request.params
      if (!UUID.test(messageId)) return reply.status(404).send({ error: request.t('Not found') })
      const input = ForwardMessageSchema.safeParse(request.body)
      if (!input.success) return reply.status(400).send({ error: request.t('Validation failed'), message: issueWords(input.error.issues[0], request.t) })
      const done = await forwardMessage(fastify, request.user!, messageId, input.data.to, input.data.note, request.t)
      if ('status' in done) return reply.status(done.status).send(done.body)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(done)
    },
  })
}

export default forwardRoutes
