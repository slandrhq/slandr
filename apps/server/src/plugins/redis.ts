import fp from 'fastify-plugin'
import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify'
import type Redis from 'ioredis'
import { config } from '../config.js'
import { redisWhere } from '../lib/redisLog.js'
import { redisClient, redisLogTo } from '../lib/redisClient.js'

declare module 'fastify' {
  interface FastifyInstance {
    redis: Redis
  }
}

/** How often a server waiting for Redis at its start says so */
export const WAITING_FOR_REDIS_EVERY_MS = 5_000

/**
 * The server's Redis connection, once Redis answers (0.10.0, F7, S45). Until then the server waits, saying so every
 * 5 s, rather than exiting: a server started before its Redis (a machine booting, Redis restarting under an update)
 * exited at once, and Docker's restart backoff doubled each time, to a minute between tries. While it waits nothing
 * listens, so its healthcheck fails and it's seen as starting. ioredis tries again by itself, every 2 s at most once
 * the first tries fail, so it starts within about 2 s of Redis answering.
 *
 * Called from app.ts before the plugin below is registered: a plugin that took over 10 s to load would stop the start
 * (Fastify's pluginTimeout), and this waits as long as Redis is away.
 */
export async function connectRedis(log: FastifyBaseLogger): Promise<Redis> {
  redisLogTo(log)
  // Its timeouts are every connection's (lib/redisClient.ts); connected below, once
  const redis = redisClient('Redis', { lazyConnect: true })
  const start = () => { redis.connect().catch(() => {}) }
  // A first try that fails in a way ioredis doesn't try again after leaves the connection ended: started again
  const again = () => setTimeout(() => { if (redis.status === 'end') start() }, 2_000)
  redis.on('end', again)
  const since = Date.now()
  const waiting = setInterval(() => {
    // (where, as a field of its own: it's the operator's own setting, and a warning's words are cleaned, network addresses
    // cut to their /24, F7 slice 6; fix round 1)
    log.warn({ redis: redisWhere(config.REDIS_URL) }, `Waiting for Redis: no answer for ${Math.round((Date.now() - since) / 1000)} s. The server starts once it answers.`)
  }, WAITING_FOR_REDIS_EVERY_MS)
  try {
    await new Promise<void>((resolve) => {
      redis.once('ready', () => resolve())
      start()
    })
  } finally {
    clearInterval(waiting)
    redis.off('end', again)
  }
  return redis
}

const redisPlugin: FastifyPluginAsync<{ redis: Redis }> = async (fastify, { redis }) => {
  fastify.decorate('redis', redis)
  fastify.log.info('Redis connection established')
  fastify.addHook('onClose', async () => {
    await redis.quit()
  })
}

export default fp(redisPlugin, { name: 'redis' })
