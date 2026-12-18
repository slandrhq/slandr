import type { FastifyPluginAsync } from 'fastify'
import { MediaQuerySchema, issueWords } from '@slandr/shared'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember } from '../../middleware/serverAccess.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { mediaPage } from '../../lib/mediaView.js'

// ------------------------------------------------------------------
// The Media view (0.9.18): /api/servers/:serverId/media.
// GET ?channelId=&authorId=&before=&limit= — every picture in the
// server's channels you can read, newest first, a page at a time (lib/mediaView).
// ------------------------------------------------------------------
const mediaViewRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', { preHandler: [requireAuth, rateLimit('mediaView'), requireMember] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const query = MediaQuerySchema.safeParse(request.query)
    if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
    return reply.send(await mediaPage(fastify.db, request.serverAccess!, request.user!.id, serverId, query.data))
  })
}

export default mediaViewRoutes
