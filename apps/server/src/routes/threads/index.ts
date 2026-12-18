import type { FastifyPluginAsync } from 'fastify'
import { requireAuth } from '../../middleware/requireAuth.js'
import { followedThreads } from '../../lib/threads.js'
import { rateLimit } from '../../lib/rateLimit.js'

// ------------------------------------------------------------------
// GET /api/servers/:serverId/threads — threads you follow in a server
// (3.23), latest reply first: the ones you started or replied in (unless
// you unfollowed them) and the ones you followed by hand, in channels you
// can read, with whether they have replies you haven't seen. The same
// list across all your servers is GET /api/users/me/threads (0.9.13).
// ------------------------------------------------------------------
const threadRoutes: FastifyPluginAsync = async (fastify) => {
  // (Its limit is Home's lists', 0.10.0: it reads every thread followed in the server)
  fastify.get('/', {
    preHandler: [requireAuth, rateLimit('homeLists', 'serverThreads')],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const found = await followedThreads(fastify.db, request.user!.id, { serverId, most: 50 })
      // (This list is a server's own: it doesn't repeat the server, and keeps the shape it has had since 3.23.)
      const threads = found.map(({ parentId, channelId, channelName, starter, preview, replyCount, lastReplyAt, lastReplier, unread, why, pageId }) =>
        ({ parentId, channelId, channelName, starter, preview, replyCount, lastReplyAt, lastReplier, unread, why, pageId }))
      return reply.send({ threads })
    },
  })
}

export default threadRoutes
