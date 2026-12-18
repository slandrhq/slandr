import type { FastifyBaseLogger } from 'fastify'
import Redis, { type RedisOptions } from 'ioredis'
import { config } from '../config.js'
import { quietErrors } from './redisLog.js'

/**
 * Every Redis connection the server makes (0.10.0, F7, S98), made here so they all give up in the same time. Before,
 * none had a command timeout and each kept a queue while Redis was away: a Redis that stalled (paused, a full disk
 * under its saving, a route that stopped carrying anything) held every request that touched it for as long as it
 * stalled, and one that was away held each command for ioredis's three tries (about 8 s), the pub/sub ones' twenty.
 *  - a connection that doesn't open in 5 s is given up and tried again;
 *  - a command that has no answer in 2 s fails (one waiting in the queue while Redis is away included), so a request
 *    that needed it is answered 503 STORE_UNAVAILABLE (app.ts) in about 2 s;
 *  - a command is tried again on at most three new connections. Nothing here uses a command that blocks (BLPOP and
 *    the like), which a 2 s timeout would cut short.
 * The address is REDIS_URL whole, its password and database with it. Each connection's errors go to the server's log
 * quietly (redisLog.ts), under its name.
 */
export const REDIS_CONNECT_TIMEOUT_MS = 5_000
export const REDIS_COMMAND_TIMEOUT_MS = 2_000
export const REDIS_TRIES_PER_COMMAND = 3

export const REDIS_TIMEOUTS = {
  connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
  commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
  maxRetriesPerRequest: REDIS_TRIES_PER_COMMAND,
} as const satisfies RedisOptions

/** The server's log, once it has one (app.ts); until then (and in a script) the console's (logNow, for the limits too) */
let serverLog: FastifyBaseLogger | null = null
export function redisLogTo(log: FastifyBaseLogger) {
  serverLog = log
}
export const logNow = {
  error: (o: object, m: string) => (serverLog ? serverLog.error(o, m) : console.error(m)),
  warn: (o: object, m: string) => (serverLog ? serverLog.warn(o, m) : console.warn(m)),
  info: (m: string) => (serverLog ? serverLog.info(m) : console.log(m)),
} as unknown as FastifyBaseLogger

/** A connection to the instance's Redis, named for the log; `options` over the timeouts above */
export function redisClient(name: string, options: RedisOptions = {}): Redis {
  const client = new Redis(config.REDIS_URL, { ...REDIS_TIMEOUTS, ...options })
  quietErrors(client, logNow, name)
  return client
}
