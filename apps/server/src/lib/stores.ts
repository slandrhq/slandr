import { AsyncLocalStorage } from 'node:async_hooks'
import type { FastifyBaseLogger } from 'fastify'
import { tk } from '@slandr/shared'

/**
 * A store that didn't answer (0.10.0, F7, S98): the database or Redis gave up on a request in the time they're given
 * (db/index.ts, lib/redisClient.ts), or wasn't there. Such a request is answered 503 STORE_UNAVAILABLE with a
 * Retry-After (app.ts), not 500: nothing was wrong with it, and it may well work in a moment. The log says so at most
 * once a minute for each thing that failed, with how many times, rather than once a request.
 */
export const STORE_UNAVAILABLE = tk('Slandr is having trouble with its storage right now. Try again in a moment.')
export const STORE_RETRY_SECONDS = 5
/** How often the same store failure is said again in the log */
export const STORE_TROUBLE_EVERY_MS = 60_000

// Postgres's own: a statement ended by statement_timeout (57014, query_canceled), a lock not had in lock_timeout
// (55P03), a session ended for sitting idle in a transaction (25P03), the server shutting down or starting (57P01-57P03),
// too many connections (53300), and the connection exceptions (08…)
const PG_CODES = new Set(['57014', '55P03', '25P03', '57P01', '57P02', '57P03', '53300'])
// pg's and pg-pool's: no connection in time, an answer not had in query_timeout, a connection gone under a query
const PG_WORDS = /^(timeout exceeded when trying to connect|Connection terminated|Query read timeout|Client has encountered a connection error|Client was closed and is not queryable)/
// ioredis's: a command with no answer in commandTimeout, tries used up, a connection closed or not open with no queue
const REDIS_WORDS = /^(Command timed out|Reached the max retries per request limit|Connection is closed|Stream isn't writeable and enableOfflineQueue)/
// Redis's own refusals of a write it can't take (0.10.0, F7, S47): full at its maxmemory under noeviction (OOM, from a
// command, a script's write or a MULTI's EXECABORT, whose previousErrors hold it), or still loading what it saved
const REDIS_FULL = /\bOOM command not allowed\b/
const REDIS_REFUSALS = /^LOADING\b/
// A connection to one of them refused, reset or unreachable: by its port (anything else's, LiveKit's or the storage's,
// isn't a store not answering here)
const NET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH'])
const portOf = (url: string | undefined, fallback: number) => { try { return Number(new URL(url ?? '').port) || fallback } catch { return fallback } }
let ports: { database: number; redis: number } | null = null
const storePorts = () => (ports ??= { database: portOf(process.env.DATABASE_URL, 5432), redis: portOf(process.env.REDIS_URL, 6379) })

/** Which store didn't answer, if that's what `err` is (its causes looked through: Drizzle wraps a query's error) */
export function storeFailure(err: unknown): 'database' | 'redis' | null {
  for (let e = err, depth = 0; e && typeof e === 'object' && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { name, message, code, port } = e as { name?: string; message?: string; code?: string; port?: number }
    if (name === 'MaxRetriesPerRequestError' || REDIS_WORDS.test(message ?? '') || redisFull(e) || REDIS_REFUSALS.test(message ?? '')) return 'redis'
    if (typeof code === 'string' && (PG_CODES.has(code) || code.startsWith('08'))) return 'database'
    if (PG_WORDS.test(message ?? '')) return 'database'
    if (typeof code === 'string' && NET_CODES.has(code) && port) {
      if (port === storePorts().database) return 'database'
      if (port === storePorts().redis) return 'redis'
    }
  }
  return null
}

/** Whether `err` is Redis refusing a write for being full (its maxmemory reached, noeviction), a MULTI's included */
export function redisFull(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const { message, previousErrors } = err as { message?: string; previousErrors?: unknown[] }
  if (REDIS_FULL.test(message ?? '')) return true
  return /^EXECABORT\b/.test(message ?? '') && Array.isArray(previousErrors) && previousErrors.some((e) => REDIS_FULL.test((e as { message?: string })?.message ?? ''))
}

const STORE_NAMES = { database: 'the database', redis: 'Redis' } as const
const said = new Map<string, { at: number; more: number }>()

/**
 * `what failed` in the log, for a store failure at most once a minute for each `what`, with how many more there were
 * meanwhile. Anything else is said each time, as before. Returns whether it was a store failure.
 */
export function sayFailed(log: FastifyBaseLogger, what: string, err: unknown, level: 'warn' | 'error' = 'warn', then = ''): boolean {
  const store = storeFailure(err)
  if (!store) {
    log[level]({ err }, `${what} failed`)
    return false
  }
  const now = Date.now()
  const last = said.get(what)
  if (last && now - last.at < STORE_TROUBLE_EVERY_MS) {
    last.more++
    return true
  }
  const more = last?.more ? ` (and ${last.more} more time${last.more === 1 ? '' : 's'} in the minute before)` : ''
  const why = store === 'redis' && redisFull(err) ? 'Redis is full (its maxmemory)' : `${STORE_NAMES[store]} didn't answer`
  log[level]({ err }, `${what} failed: ${why}${more}${then ? `; ${then}` : ''}`)
  said.set(what, { at: now, more: 0 })
  return true
}

/**
 * Redis away (0.10.0, F7, S47): once a count that may let things through has waited out Redis's 2 s and failed, the
 * others on this node don't wait for it for REDIS_SKIP_MS, and let things through at once: otherwise a message sent
 * while Redis is away waited 2 s at each count it passes (its limit, slow mode, the spam rules). Not for a full Redis,
 * which refuses at once; never for the floor, which always asks.
 */
export const REDIS_SKIP_MS = 5_000
let redisAwayUntil = 0
export const redisSkipped = () => Date.now() < redisAwayUntil
export function noteRedisFailed(err: unknown) {
  if (storeFailure(err) === 'redis' && !redisFull(err)) redisAwayUntil = Date.now() + REDIS_SKIP_MS
}

/**
 * Redis work that lets the thing it counts for through when Redis can't do it (0.10.0, F7, S47): a server's slow mode
 * and spam counts, and the like. `fallback` when Redis is away, stalled or full, said in the log at most once a minute
 * for each `what`; anything else thrown as before.
 */
export async function unlessRedisFails<T>(log: FastifyBaseLogger, what: string, work: () => Promise<T>, fallback: T): Promise<T> {
  if (redisSkipped()) return fallback
  try {
    return await work()
  } catch (err) {
    if (storeFailure(err) !== 'redis') throw err
    noteRedisFailed(err)
    sayFailed(log, what, err, 'warn', 'let through until it can')
    return fallback
  }
}

/**
 * Better Auth catches a store's failure itself, logs it, and answers with an error of its own (500 "Failed to get
 * session"), the store's error gone. Its logger (lib/auth.ts) hands such a failure here: noted for the request it
 * happened in, which then answers 503 STORE_UNAVAILABLE as any other (plugins/auth.ts, routes/auth), and not logged by
 * Better Auth once a request.
 */
const noted = new AsyncLocalStorage<{ err?: unknown }>()

/** `work`, with what Better Auth logs of a store not answering noted in `box` */
export const noticingStoreFailures = <T>(box: { err?: unknown }, work: () => T): T => noted.run(box, work)

/** From Better Auth's logger: true when one of `args` is a store not answering inside a request (noted for it) */
export function noteStoreFailure(args: unknown[]): boolean {
  const box = noted.getStore()
  const err = box && args.find((a) => storeFailure(a))
  if (!box || !err) return false
  box.err ??= err
  return true
}
