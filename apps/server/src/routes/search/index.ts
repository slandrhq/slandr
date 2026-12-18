import type { FastifyPluginAsync } from 'fastify'
import { SearchQuerySchema, issueWords } from '@slandr/shared'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember } from '../../middleware/serverAccess.js'
import { sql } from 'drizzle-orm'
import { ageOpenSql, readableChannelsSql, visibleChannelsSql } from '../../lib/access.js'
import { searchMessages, searchPages } from '../../lib/search.js'
import { rateLimit } from '../../lib/rateLimit.js'

// Registered with prefix /api/servers/:serverId/search.
const searchRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/search?q=&channelId=&authorId=&has=&after=&before=
  // Search the server (3.4): only channels you can read, private ones you're
  // let into included. Messages: where View channel and Read history hold
  // after each channel's permissions (0.10.0: before, Read history was asked
  // server-wide only). Pages: where View channel holds, as the pages route asks.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, rateLimit('search'), requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const query = SearchQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
      const access = request.serverAccess!, me = request.user!.id
      // Nothing in an age-restricted channel turns up for someone who hasn't answered (0.9.12).
      const found = await searchMessages(fastify.db, { serverId, channels: sql`${readableChannelsSql(access, me, serverId)} and ${ageOpenSql(me)}` }, query.data)
      // Pages (0.7.4) come first, on the first page of results only.
      const pages = await searchPages(fastify.db, { serverId, channels: sql`${visibleChannelsSql(access, me, serverId)} and ${ageOpenSql(me)}` }, query.data)
      return reply.send({ ...found, pages })
    },
  })
}

export default searchRoutes
