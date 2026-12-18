import type { FastifyInstance } from 'fastify'
import { config } from '../config.js'
import { closeDb } from '../db/index.js'
import { redisClient } from './redisClient.js'

// Stopping cleanly, and restarting to take up new sign-in providers (6.10).
// Better Auth builds its providers once, when the server starts, so saving
// one exits every server node; Docker (restart: unless-stopped) starts them
// again. Open pages reconnect by themselves; calls carry on in LiveKit.

// This instance's own (0.9.21): pub/sub channels ignore the database number, so another Slandr on the same Redis
// mustn't hear it. slandr:<database>:restart unless REDIS_PREFIX says otherwise.
const CHANNEL = `${config.REDIS_PREFIX}restart`
// Past this, stop anyway: a stuck connection mustn't keep the old setup running.
const FORCE_AFTER_MS = 10_000

let stopping = false

/** Close the server (sockets, Redis, the database), then exit. */
export async function stop(app: FastifyInstance, reason: string, code = 0) {
  if (stopping) return
  stopping = true
  app.log.info(`Stopping: ${reason}`)
  setTimeout(() => {
    app.log.warn('Still stopping after 10 seconds; exiting anyway.')
    process.exit(code)
  }, FORCE_AFTER_MS).unref()
  try {
    await app.close()
    await closeDb()
    // (0.9.21) The suites read this to know a stop ran everything's clean-up
    console.log('Stopped cleanly.')
  } catch (err) {
    app.log.error({ err }, 'Stopping cleanly failed')
  }
  process.exit(code)
}

/**
 * Stop on SIGTERM (docker stop, a redeploy) and SIGINT, and whenever any
 * node asks every node to restart.
 */
export function handleStops(app: FastifyInstance) {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void stop(app, signal))
  }
  const sub = redisClient('Redis restart listener')
  // Asked again when Redis next answers if it fails (0.10.0, F7): ioredis subscribes again after a reconnect only to
  // what it was subscribed to, so a first ask that failed (Redis away just then) would never be made
  const listen = () => {
    sub.subscribe(CHANNEL).catch((err) => {
      app.log.error({ err }, 'Listening for restarts failed; asking again when Redis answers')
      sub.once('ready', listen)
    })
  }
  listen()
  sub.on('message', (channel, why) => {
    if (channel === CHANNEL) void stop(app, `restarting to apply ${why}`)
  })
  app.addHook('onClose', async () => {
    sub.disconnect()
  })
}

/**
 * Restart every server node, this one included, a moment from now: long
 * enough for the reply that says so to reach the browser.
 */
export function restartSoon(app: FastifyInstance, why: string) {
  setTimeout(() => {
    app.redis.publish(CHANNEL, why).catch((err) => {
      app.log.error({ err }, 'Asking the other nodes to restart failed; restarting this one')
      void stop(app, `restarting to apply ${why}`)
    })
  }, 500).unref()
}
