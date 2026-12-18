// 1.0.0: Health's Recent errors (lib/errorLog.ts) stores none older than 7 days, not only shows none. 250 errors with
// times spread over 10 days, written through the logger's hook (keepError) with the clock set back (each write keeps
// 7 days back from its own time), then one more written now: the list holds the newest 200 at most and nothing older than 7 days, a line out of order (a node whose
// clock is behind, one written by hand) and a line that isn't one go too, and what Health reads is what's stored. Then
// the honest use under it: two servers writing at once keep all of their recent lines (200), none dropped.
// Runs errorLog in a process of its own (tsx), on this server's Redis (REDIS_URL) under a key prefix of its own, so the
// server's own list (and host-health.test.mjs, which counts it) is never touched. Needs no API.
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { check, finish, envVar, T } from './helpers.mjs'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const Redis = createRequire(`${SERVER}/package.json`)('ioredis')
const PREFIX = `it-errage:${T}:`
const redis = new Redis(envVar('REDIS_URL'), { keyPrefix: PREFIX })
const DAY = 86_400_000
const KEY = 'slandr:errors'

/** A script run where errorLog writes to this prefix's list; `clock` sets what Date.now() says (null: the real time). */
function asTheServer(script) {
  return new Promise((done) => {
    const child = spawn(`${SERVER}/node_modules/.bin/tsx`, ['--eval', `(async () => {
      const { default: Redis } = await import('ioredis')
      const { keepErrorsIn, keepError, recentErrors } = await import(${JSON.stringify(`${SERVER}/src/lib/errorLog.ts`)})
      const r = new Redis(${JSON.stringify(envVar('REDIS_URL'))}, { keyPrefix: ${JSON.stringify(PREFIX)} })
      const realNow = Date.now
      let at = null
      Date.now = () => at ?? realNow()
      const clock = (t) => { at = t }
      keepErrorsIn(r)
      ${script}
      await r.ping()
      r.disconnect()
    })().catch((e) => { console.error(e); process.exit(1) })`], { cwd: SERVER, env: { ...process.env, BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') } })
    let out = '', err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (status) => { if (status !== 0) console.log(err.slice(-2000)); done({ status, out }) })
  })
}

const stored = async () => (await redis.lrange(KEY, 0, -1)).map((r) => { try { return JSON.parse(r) } catch { return { raw: r } } })
const olderThan = (lines, ms, now = Date.now()) => lines.filter((k) => typeof k.t !== 'number' || k.t < now - ms).length

try {
  await redis.del(KEY)
  // ------------------------------------------------------------ 250 over 10 days, then one now
  const NOW = Date.now()
  const planted = await asTheServer(`
    for (let i = 0; i < 250; i++) {
      clock(${NOW} - 10 * 86_400_000 + Math.round(i * 10 * 86_400_000 / 250))
      keepError([{ err: new Error('planted failure ' + i) }, 'a planted error'], 50)
    }
  `)
  const before = await stored()
  const LAST = NOW - 10 * DAY + Math.round(249 * 10 * DAY / 250)
  check('250 errors over 10 days, written with the clock set back: each write keeps 7 days back from its own time (about 175 lines, at most 200), the newest first',
    [0, true, 0, 'planted failure 249'], [planted.status, before.length >= 174 && before.length <= 177, olderThan(before, 7 * DAY, LAST), before[0]?.m?.match(/planted failure \d+/)?.[0]])
  // A line out of order (a node's clock behind, or one written by hand) at the newest end, and one that isn't JSON
  await redis.lpush(KEY, JSON.stringify({ t: NOW - 9 * DAY, lv: 'error', m: 'out of order, nine days old' }), 'not a line at all')
  const next = await asTheServer(`keepError(['the next error, written now'], 50)`)
  const after = await stored()
  const newest = after.filter((k) => typeof k.t === 'number' && k.t >= Date.now() - 7 * DAY)
  console.log(`  (stored: ${before.length} after the 250, ${olderThan(before, 7 * DAY, LAST)} older than 7 days by then; ${after.length} after the next write, ${olderThan(after, 7 * DAY)} older than 7 days now)`)
  check('…after the next write: none older than 7 days stored, the out-of-order line and the non-line gone',
    [0, 0, false, false], [next.status, olderThan(after, 7 * DAY), after.some((k) => k.m === 'out of order, nine days old'), after.some((k) => k.raw)])
  check('…and every line of the last 7 days still there: the 175 planted since, and the new one first',
    [after.length, true, 'the next error, written now'], [newest.length, newest.length >= 174 && newest.length <= 176, after[0]?.m])
  check('…the list still expires 7 days after its last write', true, (await redis.pttl(KEY)) > 7 * DAY - 60_000)
  // What Health reads (recentErrors) over the 7 days is exactly what's stored; its day's view is unchanged
  const read = await asTheServer(`
    const week = await recentErrors(r, 7 * 86_400_000), day = await recentErrors(r)
    console.log(JSON.stringify({ week: week.reduce((n, l) => n + l.count, 0), day: day.reduce((n, l) => n + l.count, 0) }))
  `)
  const counts = JSON.parse(read.out.trim().split('\n').at(-1) || '{}')
  const inDay = after.filter((k) => k.t >= Date.now() - DAY).length
  check('…what Health reads over 7 days is what Redis holds; over a day, the day\'s lines', [after.length, inDay], [counts.week, counts.day])

  // ------------------------------------------------------------ the honest use: two servers at once, all recent
  await redis.del(KEY)
  const burst = (n) => `for (let i = 0; i < 100; i++) keepError([{ err: new Error('server ${n} failure ' + i) }, 'a busy minute'], 50)`
  const both = await Promise.all([asTheServer(burst(1)), asTheServer(burst(2))])
  const busy = await stored()
  check('two servers writing 100 errors each at once: all 200 kept, none dropped as old', [[0, 0], 200, 0, 100, 100],
    [both.map((b) => b.status), busy.length, olderThan(busy, 7 * DAY), busy.filter((k) => k.m.includes('server 1 failure')).length, busy.filter((k) => k.m.includes('server 2 failure')).length])
} finally {
  await redis.del(KEY)
  redis.disconnect()
}
await finish()
