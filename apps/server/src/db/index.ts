import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { config } from '../config.js'
import * as authSchema from './schema/auth.js'
import * as serverSchema from './schema/servers.js'
import * as channelSchema from './schema/channels.js'
import * as messageSchema from './schema/messages.js'
import * as instanceSchema from './schema/instance.js'
import * as peopleSchema from './schema/people.js'
import * as botSchema from './schema/bots.js'
import * as webhookSchema from './schema/webhooks.js'
import * as archiveSchema from './schema/archives.js'
import * as themeSchema from './schema/themes.js'
import * as e2eeSchema from './schema/e2ee.js'
import * as mailServerSchema from './schema/mailServer.js'
import * as jobSchema from './schema/jobs.js'
import * as backupSchema from './schema/backups.js'
import * as hostSchema from './schema/host.js'
import { cleanLine } from '../lib/logClean.js'

/**
 * The database: one Postgres holds everything that has to last, search
 * included (a generated tsvector column on messages), so an instance has
 * one thing to back up and no search service to run. Redis holds only
 * what's live or queued (presence, calls, rate limits, the webhook queue).
 *
 * What the tables have in common:
 *  - Slandr's own rows have uuid ids (messages' are time-ordered, UUIDv7);
 *    an account's id is Better Auth's, a text. Better Auth's tables
 *    (schema/auth.ts) only ever gain columns.
 *  - A direct message is a channel with no server, so messages, files,
 *    reactions and search work the same in both.
 *  - What a person wrote outlives their account: author columns are set to
 *    null when the account goes ("Deleted User"), while what belonged only
 *    to them (sessions, memberships, settings) goes with it.
 *  - Permissions are 64-bit integers, read as bigints.
 *  - Every schema change is a migration (pnpm db:generate), applied when
 *    the server's container starts. A module's tables carry its own prefix
 *    and its own migration journal (modules/index.ts).
 */
export const schema = {
  ...authSchema,
  ...serverSchema,
  ...channelSchema,
  ...messageSchema,
  ...instanceSchema,
  ...peopleSchema,
  ...botSchema,
  ...webhookSchema,
  ...archiveSchema,
  ...themeSchema,
  ...e2eeSchema,
  ...mailServerSchema,
  ...jobSchema,
  ...backupSchema,
  ...hostSchema,
}

let pool: pg.Pool
let db: ReturnType<typeof drizzle<typeof schema, pg.Pool>>
/** A database a long job is given (withLongStatements) */
export type Db = NodePgDatabase<typeof schema>

/**
 * How long the database is waited for (0.10.0, F7, S98). Before, a request waited with no end for a query that hung:
 * on a Postgres that stalled, on a table someone held locked, on a route to the database that stopped carrying anything
 * (W11's R2, R3, R9). Now:
 *  - a statement is ended by Postgres after 30 s (`statement_timeout`), a wait for a lock after 10 s (`lock_timeout`),
 *    and a transaction left open with nothing sent for 60 s (`idle_in_transaction_session_timeout`);
 *  - an answer that hasn't come 35 s after the query went is given up here (`query_timeout`: Postgres's own timeout
 *    can't reach a server that can't hear it), and the connection with it, so the pool makes a new one;
 *  - a connection idle 10 s is asked whether it's there (TCP keepalive), so one whose route went dead is found when
 *    nothing is sent on it either;
 *  - a connection is waited for 10 seconds at most (0.10.0 F9a fix round 1): a pool every connection of which is held
 *    answers an error then, where it hung for good (ten invite accepts at once did that), and the request after it is
 *    served. Nothing waits that long for one in ordinary use; a long job holds its connection, it doesn't wait for one.
 * A request that fails on any of these is answered 503 STORE_UNAVAILABLE (app.ts, lib/stores.ts). A job whose statements
 * may run longer gives them their own time (withLongStatements below); the migrations run with none of these
 * (`getDb({ timeouts: false })`, db/migrate.ts).
 *
 * And without Postgres's JIT (0.9.13): once a query's estimate passes jit_above_cost (100,000, which GET /api/servers
 * does on a busy instance) Postgres compiles it for about 90 to 230 ms to run it in a few; past 500,000 it inlines and
 * optimises too, for over a second. Nothing here runs long enough to earn that. (lib/unreadMentions sets it off for
 * itself too.)
 */
export const STATEMENT_TIMEOUT_SECONDS = 30
export const LOCK_TIMEOUT_SECONDS = 10
export const IDLE_IN_TRANSACTION_SECONDS = 60
export const QUERY_TIMEOUT_MS = 35_000
export const CONNECTION_TIMEOUT_MS = 10_000
export const KEEPALIVE_AFTER_MS = 10_000

const WITH_TIMEOUTS = [
  `-c statement_timeout=${STATEMENT_TIMEOUT_SECONDS}s`,
  `-c lock_timeout=${LOCK_TIMEOUT_SECONDS}s`,
  `-c idle_in_transaction_session_timeout=${IDLE_IN_TRANSACTION_SECONDS}s`,
]

/** The database. The first call makes the pool: `timeouts: false` only for the migrations, which may take as long as they need */
export function getDb({ timeouts = true }: { timeouts?: boolean } = {}) {
  if (!db) {
    pool = new pg.Pool({
      connectionString: config.DATABASE_URL,
      options: ['-c jit=off', ...(timeouts ? WITH_TIMEOUTS : [])].join(' '),
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      ...(timeouts && { query_timeout: QUERY_TIMEOUT_MS }),
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEPALIVE_AFTER_MS,
    })
    // An idle connection Postgres ends (a restart, a container killed for memory) is an error on the pool; with no listener
    // Node throws it and the whole server exits (0.10.0's walk, W11-2). The pool drops that client and makes a new one.
    pool.on('error', (err) => console.error(`A database connection dropped: ${cleanLine(err.message)}`))
    // The pool listens only while a client is idle: one taken out (a transaction, withLongStatements) that Postgres ends had
    // no listener either, and the whole server exited (ended between two of its queries: by someone, by a failing Postgres,
    // or after the 60 s above; 1.0.1). Each client's own listener says so; the query in flight fails and its request
    // answers as any failed query's does, and the client is closed when it's given back with that error.
    // (an idle one's drop is said by the pool's listener above: said here only while it's taken out)
    const inUse = new WeakSet<object>()
    pool.on('acquire', (client) => inUse.add(client))
    pool.on('release', (_err, client) => inUse.delete(client))
    pool.on('connect', (client) => client.on('error', (err) => {
      if (inUse.has(client)) console.error(`A database connection in use dropped: ${cleanLine(err.message)}`)
    }))
    db = drizzle(pool, { schema })
    db.transaction = onItsOwn
  }
  return db
}

// Drizzle on one of the pool's connections, made once for each (it reads the whole schema: about 0.2 ms)
const made = new WeakMap<pg.PoolClient, Db>()
const on = (client: pg.PoolClient) => {
  const its = made.get(client) ?? drizzle(client, { schema })
  made.set(client, its)
  return its
}

/**
 * `db.transaction`, with its connection taken and given back here (1.0.1). Drizzle's own, on a pool, sends BEGIN before the
 * `try` that gives the connection back, so one that ended just then (a Postgres restart, for one) was never given back: a
 * place of the pool's ten was gone until the process restarted, and with all ten gone every request was answered 503 while
 * /health, which has a connection of its own, went on answering.
 *
 * It's given back for another to use only where the transaction is known to have ended: its commit went through, or its
 * rollback did, which is when Drizzle throws what `run` threw. Otherwise (BEGIN, COMMIT or ROLLBACK failed) it's closed.
 */
const onItsOwn: Db['transaction'] = async (run, config) => {
  const client = await pool.connect()
  let threw: { err: unknown } | undefined
  try {
    const result = await on(client).transaction(async (tx) => {
      try { return await run(tx) } catch (err) {
        threw = { err }
        throw err
      }
    }, config)
    client.release()
    return result
  } catch (err) {
    client.release(threw && threw.err === err ? undefined : err instanceof Error ? err : new Error(String(err)))
    throw err
  }
}

/**
 * A job whose statements may take longer than a request's 30 s (0.10.0, F7): `run` gets a database on one connection
 * of its own, on which a statement may take `seconds` (0: as long as it needs) and an answer is waited for as long;
 * locks are still waited for 10 s at most. The connection is given back with the usual timeouts, or closed if `run`
 * failed. It's held for the whole of `run`: for a few long statements, not a whole job's many short ones.
 */
export async function withLongStatements<T>(seconds: number, run: (db: Db) => Promise<T>): Promise<T> {
  getDb()
  const client = await pool.connect()
  const params = (client as unknown as { connectionParameters: { query_timeout?: number } }).connectionParameters
  const usual = params.query_timeout
  try {
    // (pg reads it at each query: 0 is none)
    params.query_timeout = seconds ? seconds * 1000 + (QUERY_TIMEOUT_MS - STATEMENT_TIMEOUT_SECONDS * 1000) : 0
    await client.query(`select set_config('statement_timeout', $1, false), set_config('idle_in_transaction_session_timeout', $1, false)`, [seconds ? `${seconds}s` : '0'])
    const result = await run(drizzle(client, { schema }))
    await client.query('reset statement_timeout; reset idle_in_transaction_session_timeout')
    params.query_timeout = usual
    client.release()
    return result
  } catch (err) {
    params.query_timeout = usual
    // Closed rather than given back: whatever it was set to goes with it
    client.release(err instanceof Error ? err : new Error(String(err)))
    throw err
  }
}

export async function closeDb() {
  if (pool) await pool.end()
}

export * from './schema/auth.js'
export * from './schema/servers.js'
export * from './schema/channels.js'
export * from './schema/messages.js'
export * from './schema/instance.js'
export * from './schema/moderation.js'
export * from './schema/people.js'
export * from './schema/pages.js'
export * from './schema/bots.js'
export * from './schema/webhooks.js'
export * from './schema/archives.js'
export * from './schema/themes.js'
export * from './schema/e2ee.js'
export * from './schema/mailServer.js'
export * from './schema/jobs.js'
export * from './schema/backups.js'
export * from './schema/host.js'
export * from './schema/badges.js'
export * from './schema/hosting.js'
