// A sweep never runs twice at once (lib/sweeps.ts every(), 0.10.0 F7, S98), and a store that didn't answer is told
// from any other failure and said at most once a minute (lib/stores.ts).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { every, SKIPS_BEFORE_WARNING } from '../../src/lib/sweeps.ts'
import { sayFailed, storeFailure } from '../../src/lib/stores.ts'

const dbPort = Number(new URL(process.env.DATABASE_URL ?? 'postgres://x@localhost:5432/x').port) || 5432
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fakeLog = () => {
  const said = []
  const at = (level) => (o, m) => said.push({ level, m: m ?? o, err: o?.err })
  return { said, warn: at('warn'), error: at('error'), info: at('info') }
}

test('a turn that comes while the last run is going is skipped: never two at once', async () => {
  const log = fakeLog()
  let going = 0, most = 0, runs = 0
  // Every 20 ms, each run 130 ms: a bare setInterval would have six or seven going at once
  const sweep = every(log, 'a slow sweep', 20, async () => { runs++; going++; most = Math.max(most, going); await sleep(130); going-- })
  await sleep(600)
  sweep.stop()
  await sweep.now()
  assert.equal(most, 1)
  assert.ok(runs >= 3 && runs <= 6, `runs ${runs}`)
  // …said once for each run that long, not at every turn skipped
  const warnings = log.said.filter((s) => s.level === 'warn' && /still going/.test(s.m))
  assert.ok(warnings.length >= 2 && warnings.length <= runs, `warnings ${warnings.length}, runs ${runs}`)
  assert.match(warnings[0].m, new RegExp(`^a slow sweep: a run is still going after ${SKIPS_BEFORE_WARNING} more turns came \\(every 0.02 s\\)`))
})

test('a run that ends before its next turn is never warned about', async () => {
  const log = fakeLog()
  const sweep = every(log, 'a quick sweep', 30, async () => { await sleep(5) })
  await sleep(200)
  sweep.stop()
  assert.equal(log.said.length, 0)
})

test('now() runs a turn at once, or waits for the one going', async () => {
  const log = fakeLog()
  let runs = 0
  const sweep = every(log, 'started at once', 60_000, async () => { runs++; await sleep(50) })
  const a = sweep.now(), b = sweep.now()
  await Promise.all([a, b])
  assert.equal(runs, 1)
  await sweep.now()
  assert.equal(runs, 2)
  sweep.stop()
})

test('what a store says when it doesn’t answer is told from any other failure', () => {
  const drizzleWrapped = (cause) => Object.assign(new Error('Failed query: select 1'), { cause })
  const cases = [
    [Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), 'database'],
    [Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }), 'database'],
    [new Error('timeout exceeded when trying to connect'), 'database'],
    [new Error('Connection terminated due to connection timeout'), 'database'],
    [new Error('Query read timeout'), 'database'],
    [drizzleWrapped(new Error('Connection terminated unexpectedly')), 'database'],
    [Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED', port: dbPort }), 'database'],
    // …not anything else refusing: LiveKit's, the storage's, a webhook's receiver
    [Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7880'), { code: 'ECONNREFUSED', port: 7880 }) }), null],
    [new Error('Command timed out'), 'redis'],
    [Object.assign(new Error('Reached the max retries per request limit (which is 3). Refer to "maxRetriesPerRequest" option for details.'), { name: 'MaxRetriesPerRequestError' }), 'redis'],
    [new Error('Connection is closed.'), 'redis'],
    [new Error("Stream isn't writeable and enableOfflineQueue options is false"), 'redis'],
    // Not a store not answering: a query that's wrong, a constraint, anything else
    [Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }), null],
    [Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' }), null],
    [drizzleWrapped(Object.assign(new Error('relation "x" does not exist'), { code: '42P01' })), null],
    [new Error('Something else'), null],
    [null, null],
    ['a string', null],
  ]
  for (const [err, want] of cases) assert.equal(storeFailure(err), want, String(err?.message ?? err))
})

test('a store failure is said at most once a minute for each thing that failed; anything else each time', () => {
  const log = fakeLog()
  const timeout = new Error('Command timed out')
  for (let i = 0; i < 50; i++) assert.equal(sayFailed(log, 'sweeping something', timeout), true)
  assert.equal(log.said.length, 1)
  assert.equal(log.said[0].m, "sweeping something failed: Redis didn't answer")
  sayFailed(log, 'sweeping another thing', timeout)
  assert.equal(log.said.length, 2)
  for (let i = 0; i < 3; i++) assert.equal(sayFailed(log, 'sweeping something', new Error('a bug')), false)
  assert.equal(log.said.length, 5)
  assert.equal(log.said[4].m, 'sweeping something failed')
})
