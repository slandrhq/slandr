// The database's timeouts as the server's pool has them (0.10.0, F7, S98: db/index.ts), on the lane's database: a
// statement past 30 s is ended, a lock not had in 10 s is given up, and a job given its own time (withLongStatements),
// or a plugin's query given its own (SET LOCAL and query_timeout, docs/api/plugins.md), runs past them; the connection
// it used has the usual ones again after.
//
//   node --import tsx apps/server/test/resilience/long-statements.test.mjs   (the lane's environment; about 2 minutes)
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { getDb, withLongStatements } from '../../src/db/index.ts'
import { storeFailure } from '../../src/lib/stores.ts'

let passed = 0, failed = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  if (ok) passed++; else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`}`)
}
const timed = async (run) => {
  const at = Date.now()
  try { return { ok: true, value: await run(), ms: Date.now() - at } } catch (err) { return { ok: false, err, ms: Date.now() - at } }
}

const db = getDb()
const pool = db.$client
try {
  // ------------------------------------------------------------ what every connection of the pool has
  const shows = await Promise.all(Array.from({ length: 8 }, () => pool.query(`select current_setting('statement_timeout') s, current_setting('lock_timeout') l, current_setting('idle_in_transaction_session_timeout') i, current_setting('jit') j`).then((r) => r.rows[0])))
  check('every connection: statements 30 s, locks 10 s, idle in a transaction 1 min, no JIT', true, shows.every((r) => r.s === '30s' && r.l === '10s' && r.i === '1min' && r.j === 'off'))

  // ------------------------------------------------------------ a statement past 30 s
  const long = await timed(() => db.execute(sql`select pg_sleep(31)`))
  console.log(`a 31 s statement: ${long.ok ? 'ran' : `${long.err.cause?.code ?? long.err.code} after ${long.ms} ms`}`)
  check('a statement past 30 s is ended by Postgres (57014), told as the database not answering', [false, '57014', 'database', true],
    [long.ok, long.err?.cause?.code ?? long.err?.code, storeFailure(long.err), long.ms >= 29_000 && long.ms < 33_000])

  // ------------------------------------------------------------ a lock not had in 10 s
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await holder.connect()
  await holder.query('begin')
  await holder.query('lock table instance_settings in access exclusive mode')
  const locked = await timed(() => db.execute(sql`select 1 from instance_settings limit 1`))
  await holder.query('rollback')
  await holder.end()
  console.log(`a read of a locked table: ${locked.ok ? 'ran' : `${locked.err.cause?.code ?? locked.err.code} after ${locked.ms} ms`}`)
  check('a lock not had in 10 s is given up (55P03), told as the database not answering', [false, '55P03', 'database', true],
    [locked.ok, locked.err?.cause?.code ?? locked.err?.code, storeFailure(locked.err), locked.ms >= 9_500 && locked.ms < 13_000])

  // ------------------------------------------------------------ a job given its own time
  const job = await timed(() => withLongStatements(40, (own) => own.execute(sql`select pg_sleep(33), current_setting('statement_timeout') s`)))
  console.log(`a 33 s statement in withLongStatements(40): ${job.ok ? `ran in ${job.ms} ms, its statement_timeout ${job.value.rows[0].s}` : `${job.err.message} after ${job.ms} ms`}`)
  check('a job given 40 s runs a 33 s statement (Postgres\'s timeout and the answer\'s both lifted)', [true, '40s'], [job.ok, job.value?.rows[0].s])
  const after = await Promise.all(Array.from({ length: 10 }, () => pool.query(`select current_setting('statement_timeout') s, current_setting('idle_in_transaction_session_timeout') i`).then((r) => r.rows[0])))
  check('…and every connection has 30 s again after (the job\'s among them)', true, after.every((r) => r.s === '30s' && r.i === '1min'))
  const failing = await timed(() => withLongStatements(40, async () => { throw new Error('the job failed') }))
  check('a job that fails: its error comes back, its connection is closed', [false, 'the job failed'], [failing.ok, failing.err?.message])
  const still = await pool.query(`select current_setting('statement_timeout') s`)
  check('…and the pool still answers with the usual timeout', '30s', still.rows[0].s)

  // ------------------------------------------------------------ a plugin's long query on ctx.postgres (the docs' way)
  const client = await pool.connect()
  const plugin = await timed(async () => {
    await client.query('begin')
    await client.query(`set local statement_timeout = '40s'`)
    const r = await client.query({ text: 'select pg_sleep(33)', query_timeout: 45_000 })
    await client.query('commit')
    return r
  })
  client.release(!plugin.ok)
  console.log(`a plugin's 33 s query with SET LOCAL and its own query_timeout: ${plugin.ok ? `ran in ${plugin.ms} ms` : `${plugin.err.message} after ${plugin.ms} ms`}`)
  check('a plugin\'s query given its own time in a transaction runs past 30 s', true, plugin.ok)
} catch (err) {
  check(`ran to the end (${err.message})`, true, false)
} finally {
  await pool.end()
}
console.log(`---\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
