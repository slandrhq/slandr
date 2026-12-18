// Stores that stall (0.10.0, F7, S98): a request that needs a store which doesn't answer is answered, 503
// STORE_UNAVAILABLE, in the time the store is given (Redis 2 s; the database 10 s for a connection, 10 s for a lock,
// 35 s for an answer), rather than held for as long as the store stalls; and a sweep never runs twice at once.
//
// Lane-level, like redis-away.test.mjs: it starts its own API from the source (tsx src/app.ts) on a free port, with
// Redis and the database behind proxies it can pause, slow and cut (storeProxy.mjs), and LiveKit a stand-in it can make
// slow. Its environment is the lane's (DATABASE_URL and REDIS_URL the lane's own stores, behind the proxies;
// BETTER_AUTH_SECRET, CLIENT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, NODE_ENV=test). The lane's API needn't run.
//
//   node apps/server/test/resilience/timeouts.test.mjs
//   PHASES=redis-pause,redis-slow,pg-pause,pg-lock,sweep-lock,talk-sweep,pg-cut (the default: all, in this order)
//
// While each store stalls, five probes go each on their own, about once a second: GET /api/users/me, GET /api/servers,
// a channel's messages, an incoming webhook's POST, and a message sent over a live connection (its answer waited 3 s);
// /health too. Each phase says, per probe, its answers and the slowest, and the server's memory before and at most.
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProxy, freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const req = createRequire(path.join(serverDir, 'package.json'))
const pg = req('pg')

for (const name of ['REDIS_URL', 'DATABASE_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) if (!process.env[name]) throw new Error(`${name} (the lane's) is needed`)
const behind = (url, proxy) => { const u = new URL(url); u.hostname = '127.0.0.1'; u.port = String(proxy.port); return u.toString() }
const rUp = new URL(process.env.REDIS_URL), dUp = new URL(process.env.DATABASE_URL)
const redisProxy = await startProxy({ host: rUp.hostname, port: Number(rUp.port || 6379) })
const pgProxy = await startProxy({ host: dUp.hostname, port: Number(dUp.port || 5432) })

// LiveKit's stand-in: every RoomService call answered with nothing, ListRooms held `holdMs` when asked; how many at once
const lk = { holdMs: 0, inFlight: 0, most: 0, calls: 0 }
const livekit = createServer((rq, rs) => {
  rq.resume()
  rq.on('end', () => {
    const method = rq.url.split('/').pop()
    const answer = () => { rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end(method === 'ListRooms' ? '{"rooms":[]}' : method === 'ListParticipants' ? '{"participants":[]}' : '{}') }
    if (method !== 'ListRooms' || !lk.holdMs) return answer()
    // (counted while its asker still waits: the SDK gives up on a call after 10 s and closes it)
    lk.calls++; lk.inFlight++; lk.most = Math.max(lk.most, lk.inFlight)
    let open = true
    const done = () => { if (open) { open = false; lk.inFlight-- } }
    rs.on('close', done)
    setTimeout(() => { done(); if (!rs.destroyed) answer() }, lk.holdMs)
  })
})
const lkPort = await freePort()
await new Promise((r) => livekit.listen(lkPort, '127.0.0.1', r))

const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep, ORIGIN, PASSWORD } = await import('../integration/helpers.mjs')

const ALL = ['redis-pause', 'redis-slow', 'pg-pause', 'pg-lock', 'sweep-lock', 'talk-sweep', 'pg-cut']
const PHASES = (process.env.PHASES ?? ALL.join(',')).split(',')
const PROBE_TIMEOUT_MS = 65_000 // past the database's 35 s for an answer and a 10 s wait for a connection, so a request held longer is seen as held
const K1_LINE = /a promise failed with nothing to catch it/i

function startServer(port) {
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', BETTER_AUTH_URL: `http://127.0.0.1:${port}`, SLANDR_PLUGINS: '',
    REDIS_URL: behind(process.env.REDIS_URL, redisProxy), DATABASE_URL: behind(process.env.DATABASE_URL, pgProxy),
    LIVEKIT_HOST: `http://127.0.0.1:${lkPort}`,
  }
  const child = spawn(process.execPath, [tsx, 'src/app.ts'], { cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const s = { child, base: `http://127.0.0.1:${port}`, out: '', exitCode: undefined }
  child.stdout.on('data', (d) => { s.out += d })
  child.stderr.on('data', (d) => { s.out += d })
  s.exited = new Promise((resolve) => child.once('exit', (code) => { s.exitCode = code; resolve(code) }))
  return s
}
const lines = (s, re) => s.out.split('\n').filter((l) => re.test(l))
async function health(base, ms = 3000) {
  try { const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(ms) }); return r.status } catch { return 0 }
}

const main = startServer(PORT)
const P = 'it-to'
const users = []
let sock = null
let ownerServer = null
const direct = new pg.Client({ connectionString: process.env.DATABASE_URL })
try {
  for (let i = 0; i < 180 && (await health(main.base)) !== 200; i++) await sleep(500)
  if ((await health(main.base)) !== 200) throw new Error(`the API didn't start:\n${main.out.slice(-3000)}`)
  await direct.connect()
  await cleanupLeftovers(P)
  const owner = await signUp(P, 'owner')
  users.push(owner)
  const made = await http(owner.cookie, 'POST', '/api/servers', { name: 'Stalls' })
  const S = made.json.server.id, G = made.json.defaultChannelId
  ownerServer = S
  const hook = (await http(owner.cookie, 'POST', `/api/servers/${S}/channels/${G}/webhooks`, { name: 'Stall Bot' })).json.webhook
  const hookUrl = hook.url.replace(ORIGIN, main.base)
  sock = await connect(owner)
  check('the live connection joins the channel', true, (await emit(sock, 'channel:join', { channelId: G }))?.success === true)

  // ------------------------------------------------------------ probes, each on its own, about once a second
  const probes = []
  let probing = true
  let pending = 0
  const timed = async (name, run) => {
    const at = Date.now()
    pending++
    const r = await run().catch((e) => ({ status: `error ${e.name}` }))
    pending--
    probes.push({ name, at, ms: Date.now() - at, status: r.status, code: r.json?.code, retryAfter: r.retryAfter })
  }
  const withTimeout = (method, url, body, cookie) => fetch(`${main.base}${url}`, {
    method, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    headers: { Origin: ORIGIN, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  }).then(async (r) => ({ status: r.status, retryAfter: r.headers.get('retry-after'), json: await r.json().catch(() => null) }))
  let n = 0
  const loops = [
    ['me', 1000, () => withTimeout('GET', '/api/users/me', null, owner.cookie)],
    ['servers', 1000, () => withTimeout('GET', '/api/servers', null, owner.cookie)],
    ['messages', 2000, () => withTimeout('GET', `/api/servers/${S}/channels/${G}/messages?limit=20`, null, owner.cookie)],
    ['webhook', 1000, () => fetch(hookUrl, { method: 'POST', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: `${P} hook ${++n}` }) })
      .then(async (r) => ({ status: r.status, retryAfter: r.headers.get('retry-after'), json: await r.json().catch(() => null) }))],
    ['socket send', 1000, async () => {
      if (!sock.connected) sock = await connect(owner).then(async (s) => { await emit(s, 'channel:join', { channelId: G }); return s }).catch(() => sock)
      const a = await emit(sock, 'message:send', { nonce: crypto.randomUUID(), channelId: G, content: `${P} live ${++n}` })
      return { status: a?.success === true ? 'ok' : a?.timeout ? 'no answer in 3 s' : `refused ${a?.code ?? a?.error ?? ''}`.trim() }
    }],
    ['health', 1000, () => fetch(`${main.base}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).then((r) => ({ status: r.status }))],
  ]
  const running = loops.map(([name, every, run]) => (async () => {
    while (probing) {
      const started = Date.now()
      void timed(name, run)
      await sleep(Math.max(0, every - (Date.now() - started)))
    }
  })())
  let rss = 0
  const rssNow = () => {
    try {
      const kb = execFileSync('ps', ['-o', 'rss=', '-p', String(main.child.pid), '--ppid', String(main.child.pid)], { encoding: 'utf8' }).split('\n').reduce((a, l) => a + (Number(l.trim()) || 0), 0)
      return Math.round(kb / 1024)
    } catch { return 0 }
  }
  const rssTimer = setInterval(() => { rss = Math.max(rss, rssNow()) }, 2000)
  let lag = 0, tick = Date.now()
  const lagTimer = setInterval(() => { const now = Date.now(); lag = Math.max(lag, now - tick - 100); tick = now }, 100)
  const takeLag = () => { const l = lag; lag = 0; return l }
  const load = () => execFileSync('cat', ['/proc/loadavg'], { encoding: 'utf8' }).split(' ').slice(0, 3).join(' ')

  // Probes started from `from` until `to`, settled by now
  const summary = (from, to) => {
    const out = {}
    for (const pr of probes.filter((x) => x.at >= from && x.at < to)) {
      const o = (out[pr.name] ??= { n: 0, slowest: 0, statuses: {} })
      o.n++; o.slowest = Math.max(o.slowest, pr.ms)
      const key = pr.code ? `${pr.status} ${pr.code}` : String(pr.status)
      o.statuses[key] = (o.statuses[key] ?? 0) + 1
    }
    return out
  }
  const said = (sum) => Object.entries(sum).map(([k, o]) => `${k} ${o.n}: ${Object.entries(o.statuses).map(([s, c]) => `${s}×${c}`).join(' ')} (slowest ${o.slowest} ms)`).join('; ')
  const failures = (from, to, name) => probes.filter((x) => x.at >= from && x.at < to && (!name || x.name === name) && x.status !== 200 && x.status !== 201 && x.status !== 'ok')
  const unplanned = (from, to) => probes.filter((x) => x.at >= from && x.at < to && typeof x.status === 'number' && x.status >= 500 && !(x.status === 503 && (x.code === 'STORE_UNAVAILABLE' || x.name === 'health')))
  // Until every probe started so far has its answer (or its timeout)
  const settle = async () => { const until = Date.now() + PROBE_TIMEOUT_MS + 2000; while (Date.now() < until && pending > 0) await sleep(500) }

  await sleep(8000)
  const t0 = Date.now()
  await sleep(10_000)
  const calm = summary(t0, Date.now() - 1000)
  console.log(`calm (load ${load()}, the server's memory ${rssNow()} MB, this test's longest stall ${takeLag()} ms): ${said(calm)}`)
  check('calm: every probe answered', 0, failures(t0, Date.now() - 1000).length)

  /**
   * One stall: `begin` it, wait `seconds`, `end` it, then 20 s for the server to come back. What it says, and the
   * phase's bars: `bar(ms)` the most any probe that touched the stalled store may take; `untouched` the probes that
   * shouldn't notice at all.
   */
  async function phase(name, seconds, begin, end, { bar, untouched = [], recoverWithin = 15_000, socketAnswers = false, also } = {}) {
    if (!PHASES.includes(name)) return
    const k1 = lines(main, K1_LINE).length
    rss = 0
    const before = rssNow()
    const from = Date.now()
    await begin()
    await sleep(seconds * 1000)
    const stallEnd = Date.now()
    await end()
    // Back: the probes started from `recoverWithin` after the stall all answered, none failing in that window
    await sleep(recoverWithin)
    const settledAt = Date.now()
    await sleep(10_000)
    await settle()
    const during = summary(from, stallEnd)
    const unanswered = probes.filter((x) => x.at >= from && x.at < stallEnd && x.status === 'no answer in 3 s').length
    const after = summary(settledAt, settledAt + 10_000)
    const most = Math.max(rss, rssNow())
    console.log(`${name} ${seconds} s (load ${load()}; this test's longest stall ${takeLag()} ms; the server's memory ${before} MB before, ${most} MB at most):\n  during: ${said(during)}\n  ${recoverWithin / 1000} s after: ${said(after)}`)
    const slowest = Math.max(0, ...Object.entries(during).filter(([k]) => !untouched.includes(k)).map(([, o]) => o.slowest))
    check(`${name}: every request touching the stalled store was answered within ${bar} ms (slowest ${slowest} ms)`, true, slowest <= bar)
    if (socketAnswers) check(`${name}: every message sent over the live connection was answered within its 3 s (${unanswered} weren't)`, 0, unanswered)
    const odd = unplanned(from, stallEnd + PROBE_TIMEOUT_MS)
    check(`${name}: what failed was 503 STORE_UNAVAILABLE, with a Retry-After (${odd.length} otherwise: ${[...new Set(odd.map((x) => `${x.name} ${x.status} ${x.code ?? ''}`))].join(', ') || 'none'})`,
      [0, true], [odd.length, probes.filter((x) => x.at >= from && x.code === 'STORE_UNAVAILABLE').every((x) => x.retryAfter === '5')])
    const quiet = untouched.flatMap((k) => failures(from, stallEnd, k))
    if (untouched.length) check(`${name}: ${untouched.join(', ')} kept answering (${quiet.length} didn't)`, 0, quiet.length)
    const late = failures(settledAt, settledAt + 10_000)
    check(`${name}: ${recoverWithin / 1000} s after, every probe answered, no burst of failures (${late.length}: ${[...new Set(late.map((x) => `${x.name} ${x.status}`))].join(', ') || 'none'})`, 0, late.length)
    check(`${name}: the server's memory rose under 50 MB (${most - before} MB)`, true, most - before < 50)
    check(`${name}: no promise failed with nothing to catch it`, 0, lines(main, K1_LINE).length - k1)
    check(`${name}: the same server, still answering /health`, [undefined, 200], [main.exitCode, await health(main.base)])
    if (also) await also({ from, stallEnd, during })
  }

  const storeLines = () => lines(main, /didn't answer/).length
  let storeBefore = storeLines()
  // ------------------------------------------------------------ Redis paused 30 s, then slowed to 2 s an answer for 30 s
  await phase('redis-pause', 30, () => redisProxy.pause(), () => redisProxy.resume(), {
    bar: 3000, untouched: ['me', 'servers', 'messages', 'webhook'], socketAnswers: true,
    also: async () => {
      const n = storeLines() - storeBefore
      check(`redis-pause: a store not answering said a few times in the log, not once a request (${n} lines)`, true, n <= 20)
      storeBefore = storeLines()
    },
  })
  await phase('redis-slow', 30, () => redisProxy.delay(2000), () => redisProxy.delay(0), { bar: 3000, untouched: ['me', 'servers', 'messages', 'webhook'], socketAnswers: true })

  // ------------------------------------------------------------ the database paused 30 s
  // A request that needs a connection fails in 10 s (the pool's wait); one whose query went out on a connection just
  // before is answered when the database answers again, or given up at 35 s
  await phase('pg-pause', 30, () => pgProxy.pause(), () => pgProxy.resume(), { bar: 36_000 })

  // ------------------------------------------------------------ messages locked 60 s
  // Reads and writes of messages wait 10 s for the lock (lock_timeout) and give their connections back. With them coming
  // at about 2.5 a second the pool's 10 connections are mostly theirs, so the rest wait for one too (10 s at most for
  // each query): GET /api/users/me is answered most of the time, not every time
  let locker = null
  await phase('pg-lock', 60, async () => {
    locker = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await locker.connect()
    await locker.query('begin')
    await locker.query('lock table messages in access exclusive mode')
  }, async () => { await locker.query('rollback'); await locker.end() }, {
    bar: 50_000,
    also: ({ during }) => {
      const me = during.me ?? { n: 0, statuses: {} }
      const ok = me.statuses['200'] ?? 0
      check(`pg-lock: GET /api/users/me answered 200 at least half the time (${ok} of ${me.n})`, true, me.n > 0 && ok * 2 >= me.n)
    },
  })

  // ------------------------------------------------------------ a sweep held: never two runs at once
  if (PHASES.includes('sweep-lock')) {
    // The events sweep (every 30 s) waits on a locked server_events for 75 s: how many of its runs wait at once
    const l = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await l.connect()
    await l.query('begin')
    await l.query('lock table server_events in access exclusive mode')
    let mostWaiting = 0
    const until = Date.now() + 75_000
    while (Date.now() < until) {
      const [{ n: w }] = (await direct.query(`select count(*)::int n from pg_stat_activity where datname = current_database() and pid <> $1 and wait_event_type = 'Lock' and query ilike '%notified_at" is null%'`, [l.processID])).rows
      mostWaiting = Math.max(mostWaiting, w)
      await sleep(1000)
    }
    await l.query('rollback'); await l.end()
    console.log(`sweep-lock 75 s: most runs of the events sweep waiting at once ${mostWaiting}`)
    check(`sweep-lock: the events sweep never had two runs going at once (most waiting ${mostWaiting})`, true, mostWaiting <= 1)
  }
  if (PHASES.includes('talk-sweep')) {
    // The talk sweep (every 5 s) asks LiveKit for its rooms each run
    lk.holdMs = 12_000; lk.most = 0; lk.calls = 0
    await sleep(40_000)
    const held12 = { most: lk.most, calls: lk.calls }
    const warnBefore = lines(main, /sweeping the places to talk: a run is still going/).length
    lk.holdMs = 22_000; lk.most = 0; lk.calls = 0
    await sleep(50_000)
    const held22 = { most: lk.most, calls: lk.calls }
    lk.holdMs = 0
    await sleep(25_000)
    const warned = lines(main, /sweeping the places to talk: a run is still going/).length - warnBefore
    console.log(`talk-sweep: LiveKit held 12 s for 40 s: ${held12.calls} runs, at most ${held12.most} at once; held 22 s for 50 s: ${held22.calls} runs, at most ${held22.most} at once; ${warned} warnings of turns skipped`)
    // (LiveKit's SDK gives up on a call after 10 s, so a run lasts about that: one turn skipped, never three; the warning
    // is the unit test's, test/unit/sweeps.test.mjs)
    check(`talk-sweep: LiveKit held 12 s, never two runs at once (${held12.most})`, true, held12.most <= 1 && held12.calls >= 1)
    check(`talk-sweep: LiveKit held 22 s, never two at once (${held22.most})`, true, held22.most <= 1 && held22.calls >= 1)
  }

  // ------------------------------------------------------------ signing in while Redis is slow (RATE_LIMITS=on: the
  // sign-in limits count in Redis; not in the default phases)
  if (PHASES.includes('signin-slow')) {
    const signInAt = async (delay, times) => {
      redisProxy.delay(delay)
      const out = []
      for (let i = 0; i < times; i++) {
        const at = Date.now()
        const r = await withTimeout('POST', '/api/auth/sign-in/email', { email: owner.email, password: PASSWORD }).catch((e) => ({ status: `error ${e.name}` }))
        out.push({ status: r.status, code: r.json?.code, ms: Date.now() - at })
        await sleep(1000)
      }
      redisProxy.delay(0)
      return out
    }
    const slow = await signInAt(300, 5)
    const stalled = await signInAt(2000, 3)
    console.log(`signin-slow: Redis 300 ms each way: ${JSON.stringify(slow)}; 2,000 ms each way: ${JSON.stringify(stalled)}`)
    check(`signin-slow: Redis answering in about 600 ms, every sign-in goes through (slowest ${Math.max(...slow.map((x) => x.ms))} ms)`, true, slow.every((x) => x.status === 200))
    check(`signin-slow: Redis answering in about 4 s, a sign-in is answered within 6 s, 503 STORE_UNAVAILABLE (${stalled.map((x) => `${x.status} ${x.code ?? ''}`).join(', ')})`, true, stalled.every((x) => x.ms <= 6000 && x.status === 503 && x.code === 'STORE_UNAVAILABLE'))
  }

  // ------------------------------------------------------------ the database's route cut 2 minutes
  // Nothing comes back on the connections open across the cut, ever: each query on one is given up at 35 s and the
  // connection with it; a new one isn't had in 10 s. After, the pool makes new ones by itself
  await phase('pg-cut', 120, () => pgProxy.cut(), () => pgProxy.mend(), { bar: 36_000, recoverWithin: 45_000 })

  probing = false
  clearInterval(rssTimer); clearInterval(lagTimer)
  await Promise.all(running)
  await settle()
  if (process.env.PROBES_LOG) { const { writeFileSync } = await import('node:fs'); writeFileSync(process.env.PROBES_LOG, JSON.stringify(probes.map((x) => ({ ...x, at: new Date(x.at).toISOString().slice(11, 23) })))) }
  const said5 = lines(main, /didn't answer/)
  console.log(`the server's log: ${said5.length} lines of a store not answering in the whole run; K1 lines ${lines(main, K1_LINE).length}`)
} catch (err) {
  check(`ran to the end (${err.message})`, true, false)
} finally {
  redisProxy.resume(); redisProxy.delay(0); pgProxy.resume(); pgProxy.mend()
  sock?.disconnect()
  if (ownerServer && main.exitCode === undefined) await http(users[0].cookie, 'DELETE', `/api/servers/${ownerServer}`).catch(() => {})
  for (const u of users) await deleteAccount(u).catch(() => {})
  await direct.end().catch(() => {})
  if (main.exitCode === undefined) { main.child.kill('SIGTERM'); await Promise.race([main.exited, sleep(20_000)]); if (main.exitCode === undefined) main.child.kill('SIGKILL') }
  if (process.env.TIMEOUTS_LOG) { const { writeFileSync } = await import('node:fs'); writeFileSync(process.env.TIMEOUTS_LOG, main.out) }
  livekit.close()
  await redisProxy.close(); await pgProxy.close()
}
await finish()
