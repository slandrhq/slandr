import type { FastifyPluginAsync } from 'fastify'

/**
 * The desktop app's packages behind sign-in (0.9.21). nginx asks this before it serves anything under /desktop/
 * (auth_request, docker/nginx/nginx.conf, while DESKTOP_DOWNLOADS is signed-in): 204 for a signed-in session of an
 * account that isn't deactivated, 401 otherwise. A bot's or a demo account's token is 401 too: there's nothing to
 * install for either. It reads only what the auth hook already found (plugins/auth.ts), so it costs one session lookup.
 */
const desktopRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/allowed', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const u = request.user
    if (!u || u.bot || u.demo || u.deactivatedAt || request.sessionId?.startsWith('token:')) {
      return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
    }
    return reply.status(204).send()
  })
}

export default desktopRoutes
