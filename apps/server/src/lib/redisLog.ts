import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

/** How often a Redis connection that keeps failing is said again in the log */
export const REDIS_TROUBLE_EVERY_MS = 60_000

/**
 * A Redis connection's errors in the server's log (0.10.0, F7, S45): the first one as it happens, then at most one line
 * a minute while they go on (with how many there were), and one line when it answers again. While Redis is away ioredis
 * tries again every 2 s or less and each try fails with an error: logged each time, a five-minute outage wrote some
 * 3,000 lines of stack traces for each connection.
 */
export function quietErrors(client: Redis, log: FastifyBaseLogger, name: string) {
  let failing = 0
  let saidAt = 0
  client.on('error', (err) => {
    failing++
    const now = Date.now()
    if (failing > 1 && now - saidAt < REDIS_TROUBLE_EVERY_MS) return
    saidAt = now
    log.error({ err }, failing === 1 ? `${name}: connection error` : `${name}: connection error (${failing} since it last answered)`)
  })
  client.on('ready', () => {
    if (failing) log.info(`${name}: answering again (${failing} connection error${failing === 1 ? '' : 's'} while it didn't)`)
    failing = 0
    saidAt = 0
  })
}

/** Where Redis is, for the log: its host and port, never the address's password or database */
export function redisWhere(url: string) {
  try {
    const { hostname, port } = new URL(url)
    return `${hostname}:${port || 6379}`
  } catch {
    return 'REDIS_URL'
  }
}
