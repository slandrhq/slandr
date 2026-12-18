// /health's look at the stores (0.10.0, F8, lib/storesAnswer.ts): yes for each that answers within its time, no for one
// that refuses (a password the database role no longer has), throws, or hangs (a Redis that's stopped answering), and
// the answer comes within that time whatever the store does.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownConnection, storesAnswer } from '../../src/lib/storesAnswer.ts'

const hang = () => new Promise(() => {})

test('both answer: both yes', async () => {
  assert.deepEqual(await storesAnswer({ database: async () => ({ rows: [] }), redis: async () => 'PONG' }, 200), { database: true, redis: true })
})

test('the database refuses (28P01, a password changed): no for it, yes for Redis', async () => {
  const refused = Object.assign(new Error('password authentication failed for user "slandr_app"'), { code: '28P01' })
  assert.deepEqual(await storesAnswer({ database: () => Promise.reject(refused), redis: async () => 'PONG' }, 200), { database: false, redis: true })
})

test('Redis hangs: no for it, within the time given', async () => {
  const t = performance.now()
  assert.deepEqual(await storesAnswer({ database: async () => ({}), redis: hang }, 150), { database: true, redis: false })
  assert.ok(performance.now() - t < 1000, `took ${Math.round(performance.now() - t)} ms`)
})

test('both hang, or one throws before it starts: both no, within the time given', async () => {
  const t = performance.now()
  assert.deepEqual(await storesAnswer({ database: hang, redis: () => { throw new Error('not connected') } }, 150), { database: false, redis: false })
  assert.ok(performance.now() - t < 1000)
})

// Instance admin, Health, on the scripts' last start of Slandr's own database role (deploy/lib.sh, SLANDR_DB_ROLE_STEP)
test('Health: the role step failed or the superuser chosen, a problem each; done, none', async () => {
  // Only read (config.ts), never connected to
  process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
  process.env.BETTER_AUTH_SECRET ??= 'unit-tests-only-not-a-secret-at-all-0000'
  const { dbRoleProblem, problemsOf } = await import('../../src/lib/hostHealth.ts')
  assert.deepEqual([dbRoleProblem('failed'), dbRoleProblem('superuser'), dbRoleProblem(''), dbRoleProblem('anything')],
    [{ kind: 'database-role', step: 'failed' }, { kind: 'database-role', step: 'superuser' }, null, null])
  const view = { services: [], certificate: null, memory: { machine: null, server: { used: 0, limit: null } }, helper: 'none', answeredAt: null }
  process.env.SLANDR_DB_ROLE_STEP = 'failed'
  try { assert.deepEqual(problemsOf(view, []), [{ kind: 'database-role', step: 'failed' }]) } finally { delete process.env.SLANDR_DB_ROLE_STEP }
  assert.deepEqual(problemsOf(view, []), [])
})

// (read F8 round 2 N1) /health's own connection: never behind the pool's queue; made when first asked, kept, shared by
// probes at once, and made again after a query or the connection fails
test('the database probe: its own connection, opened once and kept, one query at a time, made again after a failure', async () => {
  const made = []
  const open = () => {
    const c = { queries: 0, ended: false, fail: false, handlers: {},
      on(ev, fn) { this.handlers[ev] = fn; return this },
      async connect() {},
      async query() { c.queries++; await new Promise((r) => setTimeout(r, 20)); if (c.fail) throw new Error('gone') },
      async end() { c.ended = true },
    }
    made.push(c)
    return c
  }
  const own = ownConnection('postgres://x', open)
  await Promise.all([own.probe(), own.probe(), own.probe()])
  assert.equal(made.length, 1)
  assert.equal(made[0].queries, 1, 'three probes at once share one query')
  await own.probe()
  assert.deepEqual([made.length, made[0].queries], [1, 2], 'kept for the next')
  made[0].fail = true
  await assert.rejects(own.probe())
  assert.equal(made[0].ended, true, 'a failed query ends the connection')
  await own.probe()
  assert.deepEqual([made.length, made[1].queries], [2, 1], 'made again')
  made[1].handlers.error(new Error('terminated'))
  await own.probe()
  assert.equal(made.length, 3, 'a connection that errors is made again')
  await own.close()
  assert.equal(made[2].ended, true)
})

test('under a pool that\'s busy (its queue past 2 s), the probe on its own connection still answers yes', async () => {
  const open = () => ({ on() { return this }, async connect() {}, async query() {}, async end() {} })
  const own = ownConnection('postgres://x', open)
  const busyPool = () => new Promise((r) => setTimeout(r, 3000).unref())
  assert.deepEqual(await storesAnswer({ database: busyPool, redis: async () => 'PONG' }, 200), { database: false, redis: true })
  assert.deepEqual(await storesAnswer({ database: own.probe, redis: async () => 'PONG' }, 200), { database: true, redis: true })
})
