// Redis full (0.10.0, F7, S47): its refusals are told as a store failure (OOM from a command, a script or a MULTI's
// EXECABORT; LOADING), so they answer 503 rather than 500; a limit that can't count there counts in this process, except
// the floor (first-run setup codes and the mail limits; the encryption proofs count on their own, lib/e2eeProofs.ts),
// which throws; and Health warns from 80% of Redis's maxmemory. test/resilience/redis-full.test.mjs measures the same against a real Redis.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-tests-only-not-a-secret-at-all-0000'
process.env.RATE_LIMITS = 'on'
const { redisFull, storeFailure, unlessRedisFails, STORE_RETRY_SECONDS } = await import('../../src/lib/stores.ts')
const { withinLimit, allowed, reserve, giveBack, secondsLeft, tooMany, resetRequestAllowed, FAIL_CLOSED, localCountKeys } = await import('../../src/lib/rateLimit.ts')
const { problemsOf, redisMemoryOf } = await import('../../src/lib/hostHealth.ts')
const { REDIS_WARN_PERCENT } = await import('@slandr/shared')

const replyError = (message, more = {}) => Object.assign(new Error(message), { name: 'ReplyError', ...more })
const OOM = "OOM command not allowed when used memory > 'maxmemory'."
const cases = {
  command: replyError(OOM),
  script: replyError(`${OOM} script: 4df524a4efaab0bea0e18a8cc02df7c804d3ca0f, on @user_script:2.`),
  // Redis 7's EXECABORT names the error; ioredis keeps the queued commands' errors in previousErrors besides
  multi7: replyError(`EXECABORT Transaction discarded because of: ${OOM}`),
  multi: replyError('EXECABORT Transaction discarded because of previous errors.', { previousErrors: [replyError(OOM)] }),
}

test('a full Redis is a Redis store failure, by command, script and MULTI; LOADING too; other refusals aren\'t', () => {
  for (const [name, err] of Object.entries(cases)) {
    assert.equal(storeFailure(err), 'redis', name)
    assert.equal(redisFull(err), true, name)
  }
  assert.equal(storeFailure(replyError('LOADING Redis is loading the dataset in memory')), 'redis')
  assert.equal(redisFull(replyError('LOADING Redis is loading the dataset in memory')), false)
  assert.equal(storeFailure(replyError('ERR wrong number of arguments for \'incr\' command')), null)
  assert.equal(storeFailure(replyError('EXECABORT Transaction discarded because of previous errors.', { previousErrors: [replyError('ERR syntax error')] })), null)
})

/** Redis as far as the limits use it, every command refused with `err` */
const refusing = (err) => {
  const multi = { incr() { return multi }, expire() { return multi }, exec: async () => { throw err } }
  return { multi: () => multi, eval: async () => { throw err }, pttl: async () => { throw err } }
}
const quiet = { warn() {}, error() {}, info() {} }
const fastify = (err) => ({ redis: refusing(err), log: quiet })

test('a limit that can\'t count in Redis counts in this process; closed, it throws; another error throws', async () => {
  assert.equal(await withinLimit(refusing(cases.multi7), 'search:u1', 1, 60), true)
  // (its second, past its 1: counted here, fix round 1)
  assert.equal(await withinLimit(fastify(cases.command), 'search:u1', 1, 60), false)
  await assert.rejects(withinLimit(fastify(cases.multi7), 'x', 1, 60, { closed: true }), /EXECABORT/)
  await assert.rejects(withinLimit(fastify(replyError('ERR wrong type')), 'x', 1, 60), /wrong type/)
  assert.equal(await allowed(fastify(cases.multi7), 'api', 'ip:1.2.3.4'), true)
  assert.equal(await allowed(fastify(cases.multi7), 'signInEmail', 'ip:1.2.3.4'), true)
  const place = await reserve(fastify(cases.script), 'signUpInvite', 'ip:1.2.3.4')
  assert.equal(place?.here, true, 'a place taken here')
  await giveBack(fastify(cases.script), 'signUpInvite', 'ip:1.2.3.4', place)
})

test('while Redis is full, each limit holds at its number in this process, per account; then Redis\'s count and what was counted here together (fix round 1, S1)', async () => {
  const made = []
  for (let i = 0; i < 25; i++) made.push(await allowed(fastify(cases.multi7), 'createServer', 'u-flood'))
  assert.deepEqual([made.filter(Boolean).length, made.slice(10).some(Boolean)], [10, false])
  const me = []
  for (let i = 0; i < 1500; i++) me.push(await allowed(fastify(cases.multi7), 'apiAccount', 'u-flood'))
  assert.equal(me.filter(Boolean).length, 1200)
  assert.equal(await allowed(fastify(cases.multi7), 'createServer', 'u-other'), true, 'another account counts on its own')
  // A reservation is refused at its most without climbing, and a place given back is taken again
  const places = []
  for (let i = 0; i < 3; i++) places.push(await reserve(fastify(cases.script), 'signUpInvite', 'ip:9.9.9.9'))
  assert.deepEqual(places.map(Boolean), [true, true, true])
  // A refusal counted here says when its window ends here, not "a moment"
  assert.ok(await secondsLeft(fastify(cases.command), 'createServer', 'u-flood') > 3000)
  // Redis counts again: nothing new counted here, and what was still counts until its window ends (a Redis that has room
  // for a moment doesn't start every count again)
  const keys = localCountKeys()
  assert.ok(keys > 0)
  const ok = { multi: () => { const m = { incr() { return m }, expire() { return m }, exec: async () => [[null, 1], [null, 1]] }; return m } }
  assert.equal(await allowed({ redis: ok, log: quiet }, 'createServer', 'u-flood'), false, 'its 10 counted here, and Redis\'s 1')
  assert.equal(await allowed({ redis: ok, log: quiet }, 'createServer', 'u-new'), true, 'a count Redis keeps alone')
  assert.equal(localCountKeys(), keys, 'nothing new counted here')
  // Room for a moment in a full Redis: its count is kept beside this process's, so a Redis that fails again doesn't give
  // one more (on a lane: 11 servers of 10 before this)
  for (let i = 0; i < 9; i++) await allowed(fastify(cases.multi7), 'createServer', 'u-flicker')
  assert.equal(await allowed({ redis: ok, log: quiet }, 'createServer', 'u-flicker'), true, '9 here and Redis\'s 1')
  assert.equal(await allowed(fastify(cases.multi7), 'createServer', 'u-flicker'), false, 'and no 11th once it fails again')
})

test('the floor refuses: setup codes and the mail limits throw (503 STORE_UNAVAILABLE)', async () => {
  assert.deepEqual([...FAIL_CLOSED].sort(), ['setupCode'])
  for (const name of FAIL_CLOSED) await assert.rejects(allowed(fastify(cases.multi7), name, 'u1'), /EXECABORT/, name)
  await assert.rejects(resetRequestAllowed(fastify(cases.multi7), '1.2.3.4', 'a@b.c'), /EXECABORT/)
})

test('a refusal whose time Redis can\'t read waits a moment (Retry-After 5)', async () => {
  assert.equal(await secondsLeft(fastify(cases.command), 'search', 'u-none'), STORE_RETRY_SECONDS)
  const headers = {}
  const reply = { request: { t: (w) => w }, status() { return this }, header(n, v) { headers[n] = v; return this }, send() { return this } }
  await tooMany(fastify(cases.command), reply, 'search', 'u-none')
  assert.equal(headers['Retry-After'], String(STORE_RETRY_SECONDS))
  await assert.rejects(secondsLeft(fastify(replyError('ERR wrong type')), 'search', 'u-none2'), /wrong type/)
})

test('a server\'s spam and slow mode counts: the fallback when Redis fails, anything else thrown', async () => {
  assert.equal(await unlessRedisFails(quiet, 'counting a spam rule', async () => { throw cases.multi7 }, 0), 0)
  assert.equal(await unlessRedisFails(quiet, 'x', async () => 3, 0), 3)
  await assert.rejects(unlessRedisFails(quiet, 'x', async () => { throw new Error('a bug') }, 0), /a bug/)
})

test('Health: Redis from 80% of its maxmemory a warning, full a problem near the top; under it or with none, nothing', () => {
  const MB = 1024 * 1024
  const view = (used, max) => ({
    helper: 'none', answeredAt: null, certificate: null, memory: { machine: { total: 100, available: 5 }, server: { used: 1, limit: null } },
    services: [{ id: 'redis', state: 'running', ms: 1, docker: null, restart: false, logs: false, bytes: used, maxBytes: max }],
  })
  const redisOf = (v) => problemsOf(v, []).filter((p) => p.kind === 'memory' && p.of === 'redis')
  assert.equal(REDIS_WARN_PERCENT, 80)
  assert.deepEqual(redisOf(view(163.2 * MB, 192 * MB)), [{ kind: 'memory', of: 'redis', percent: 85 }])
  assert.deepEqual(redisOf(view(150 * MB, 192 * MB)), [])
  assert.deepEqual(redisOf(view(150 * MB, null)), [])
  const full = problemsOf(view(192 * MB, 192 * MB), [])
  assert.deepEqual(full[0], { kind: 'memory', of: 'redis', percent: 100 })
  // Full from 99% (fix round 3): a Redis that's refusing reads 99 as often as 100
  assert.deepEqual(problemsOf(view(190.1 * MB, 192 * MB), [])[0], { kind: 'memory', of: 'redis', percent: 99 })
  // (85% ranks with the machine's memory, after it)
  assert.deepEqual(problemsOf(view(163.2 * MB, 192 * MB), []).map((p) => p.of), ['machine', 'redis'])
})

test('full, a count that starts in this process starts from what Redis had for its key (fix round 2)', async () => {
  // Redis refuses the count's write but still answers a read: 6 made with room, so 4 more
  const err = cases.multi7
  const multi = { incr() { return multi }, expire() { return multi }, exec: async () => { throw err } }
  const partUsed = { redis: { multi: () => multi, get: async (key) => (key === 'limit:createServer:u-part' ? '6' : null), pttl: async () => 3_600_000 }, log: quiet }
  const made = []
  for (let i = 0; i < 10; i++) made.push(await allowed(partUsed, 'createServer', 'u-part'))
  assert.equal(made.filter(Boolean).length, 4)
})

test('full, a seeded count ends when Redis\'s window would (fix round 3)', async () => {
  // Redis refuses writes, holds the key at 9 of 10 with 300 ms left: one more, then refused until Redis's window ends
  const multi = { incr() { return multi }, expire() { return multi }, exec: async () => { throw cases.multi7 } }
  const at = Date.now()
  const full = { redis: { multi: () => multi, get: async () => '9', pttl: async () => Math.max(1, 300 - (Date.now() - at)) }, log: quiet }
  assert.deepEqual([await withinLimit(full, 'seed:u1', 10, 3600), await withinLimit(full, 'seed:u1', 10, 3600)], [true, false])
  await new Promise((r) => setTimeout(r, 400))
  const gone = { redis: { multi: () => multi, get: async () => null, pttl: async () => -2 }, log: quiet }
  assert.equal(await withinLimit(gone, 'seed:u1', 10, 3600), true, 'Redis\'s window over: a count of its own again')
})

test('Redis away: after one count waits out its 2 s and fails, the others don\'t ask it for a few seconds; full, they do; the floor always', async () => {
  const { redisSkipped, REDIS_SKIP_MS } = await import('../../src/lib/stores.ts')
  let asked = 0
  const counting = (err) => {
    const multi = { incr() { return multi }, expire() { return multi }, exec: async () => { asked++; throw err } }
    return { redis: { multi: () => multi }, log: quiet }
  }
  // Full refuses at once: every count still asks
  await withinLimit(counting(cases.multi7), 'a', 1, 60)
  await withinLimit(counting(cases.multi7), 'b', 1, 60)
  assert.deepEqual([asked, redisSkipped()], [2, false])
  // Away: the first asks and fails, the next lets it through without asking; the floor asks and throws
  const away = Object.assign(new Error('Command timed out'), { name: 'Error' })
  assert.equal(await withinLimit(counting(away), 'c', 1, 60), true)
  assert.equal(await withinLimit(counting(away), 'd', 1, 60), true)
  assert.equal(await unlessRedisFails(quiet, 'x', async () => { asked++; return 1 }, 0), 0)
  assert.deepEqual([asked, redisSkipped(), REDIS_SKIP_MS], [3, true, 5000])
  await assert.rejects(allowed(counting(away), 'setupCode', 'u1'), /timed out/)
  assert.equal(asked, 4)
})

test('Health reads Redis\'s most only under noeviction: a Redis that evicts is never full (fix round 1)', () => {
  const info = (policy) => `# Memory\r\nused_memory:200000000\r\nmaxmemory:201326592\r\nmaxmemory_policy:${policy}\r\n`
  assert.deepEqual(redisMemoryOf(info('noeviction')), { used: 200000000, max: 201326592 })
  for (const policy of ['allkeys-lru', 'volatile-lfu', 'allkeys-random', 'volatile-ttl']) assert.deepEqual(redisMemoryOf(info(policy)), { used: 200000000, max: null }, policy)
  assert.deepEqual(redisMemoryOf('used_memory:5\r\nmaxmemory:0\r\n'), { used: 5, max: null })
})
