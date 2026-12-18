// Redis away (0.10.0, F7, S45): the server keeps serving while its Redis is stopped, and a server started while Redis
// is away waits for it rather than exiting.
//
// Lane-level, not one of the integration suites: it starts its own API from the source (tsx src/app.ts) on a free port,
// on the lane's database, with its Redis behind a proxy it can stop (storeProxy.mjs), and a second one for the boot.
// The lane's own API needn't run. Its environment is the lane's (DATABASE_URL, REDIS_URL as the Redis behind the
// proxy, BETTER_AUTH_SECRET, CLIENT_URL, NODE_ENV=test), and the Redis behind the proxy must be one the lane owns.
//
//   node apps/server/test/resilience/redis-away.test.mjs
//   REDIS_AWAY=5,30,300 (the outages, in seconds; default 5,30,300) BOTS=50 (default)
//
// What it measures, with Redis stopped for each outage while 50 connections send 2 messages a second in all:
//   - the server's process is the same one throughout, and its log has no line of K1's handler for a promise nothing
//     caught ("a promise failed with nothing to catch it");
//   - every message acknowledged is heard by every other connection (they're all on this one node, which delivers
//     its own broadcasts whatever Redis does), and how long that takes (p99) before, during and after;
//   - the answers of /health and two signed-in routes during the outage (status, slowest);
//   - after each outage: the adapter subscribed again (its channels have a subscriber) and delivery p99 back near its
//     value before, 15 s after Redis returns;
//   - a second server started with Redis stopped: still running 15 s later, its log saying it waits every 5 s, and
//     answering /health within 5 s of Redis coming back.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProxy, freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const req = createRequire(path.join(serverDir, 'package.json'))
const Redis = req('ioredis')

const UPSTREAM = process.env.REDIS_URL
if (!UPSTREAM) throw new Error('REDIS_URL (the lane’s own Redis, behind the proxy) is needed')
const up = new URL(UPSTREAM)
const proxy = await startProxy({ host: up.hostname, port: Number(up.port || 6379) })
const viaProxy = `redis://${up.username || up.password ? `${up.username}:${up.password}@` : ''}127.0.0.1:${proxy.port}${up.pathname}`
const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, joinByInvite, sleep, redisPrefix } = await import('../integration/helpers.mjs')

const OUTAGES = (process.env.REDIS_AWAY ?? '5,30,300').split(',').map(Number)
const BOTS = Number(process.env.BOTS ?? 50)
const K1_LINE = /a promise failed with nothing to catch it/i
const WAITING = /Waiting for Redis/

function startServer(port) {
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', REDIS_URL: viaProxy, BETTER_AUTH_URL: `http://127.0.0.1:${port}`, SLANDR_PLUGINS: '' }
  const child = spawn(process.execPath, [tsx, 'src/app.ts'], { cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const s = { child, base: `http://127.0.0.1:${port}`, out: '', exitCode: undefined }
  child.stdout.on('data', (d) => { s.out += d })
  child.stderr.on('data', (d) => { s.out += d })
  s.exited = new Promise((resolve) => child.once('exit', (code) => { s.exitCode = code; resolve(code) }))
  return s
}
const lines = (s, re) => s.out.split('\n').filter((l) => re.test(l))
async function health(base) {
  try { const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) }); return r.status } catch { return 0 }
}
async function waitHealthy(base, ms, every = 100) {
  const start = Date.now()
  while (Date.now() - start < ms) { if (await health(base) === 200) return Date.now() - start; await sleep(every) }
  return null
}
const p = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] }

async function stop(s) {
  if (!s || s.exitCode !== undefined) return
  s.child.kill('SIGTERM')
  await Promise.race([s.exited, sleep(20_000)])
  if (s.exitCode === undefined) s.child.kill('SIGKILL')
}
let cleaned = false
async function cleanUp() {
  if (cleaned) return
  cleaned = true
  for (const s of sockets) s.disconnect()
  if (ownerServer && main.exitCode === undefined) await http(users[0].cookie, 'DELETE', `/api/servers/${ownerServer}`).catch(() => {})
  for (const u of users) await deleteAccount(u).catch(() => {})
}

const main = startServer(PORT)
const P = 'it-ra'
const users = []
const sockets = []
let second = null
let ownerServer = null
try {
  const ready = await waitHealthy(main.base, 90_000, 500)
  if (ready === null) throw new Error(`the API didn't start:\n${main.out.slice(-3000)}`)
  const pid = main.child.pid
  await cleanupLeftovers(P)

  // ------------------------------------------------------------ the cast: one server, BOTS members, one connection each
  for (let i = 0; i < BOTS; i++) users.push(await signUp(P, `b${i}`))
  const owner = users[0]
  const made = await http(owner.cookie, 'POST', '/api/servers', { name: 'Redis away' })
  const S = made.json.server.id, G = made.json.defaultChannelId
  ownerServer = S
  const joined = await joinByInvite(owner, S, ...users.slice(1))
  check(`${BOTS - 1} members join`, true, joined.every((r) => r.status === 200))
  for (const u of users) sockets.push(await connect(u))
  const joins = await Promise.all(sockets.map((s) => emit(s, 'channel:join', { channelId: G })))
  check(`all ${BOTS} connections join the channel`, true, joins.every((j) => j?.success === true))
  let disconnects = 0
  const reasons = {}
  for (const s of sockets) s.on('disconnect', (why) => { disconnects++; reasons[why] = (reasons[why] ?? 0) + 1 })
  // This process's own event loop, so a machine too busy to run the test is told from a server that stalls
  let lag = 0
  let tick = Date.now()
  const lagTimer = setInterval(() => { const now = Date.now(); lag = Math.max(lag, now - tick - 100); tick = now }, 100)
  const takeLag = () => { const l = lag; lag = 0; return l }
  // The server's memory (resident, MB: tsx's process and the server's under it), sampled with the probes: the most in each phase
  const { execFileSync } = await import('node:child_process')
  let rss = 0
  const sampleRss = () => {
    try {
      const kb = execFileSync('ps', ['-o', 'rss=', '-p', String(main.child.pid), '--ppid', String(main.child.pid)], { encoding: 'utf8' }).split('\n').reduce((a, l) => a + (Number(l.trim()) || 0), 0)
      rss = Math.max(rss, Math.round(kb / 1024))
    } catch { /* no ps */ }
  }
  const takeRss = () => { const r = rss; rss = 0; return r }

  // ------------------------------------------------------------ traffic: 2 messages a second in all, each heard by the rest
  const sent = new Map() // content -> { at, sender, acked, heardBy: Map(index -> ms) }
  let seq = 0
  sockets.forEach((s, i) => s.on('message:new', (m) => {
    const rec = typeof m?.content === 'string' && sent.get(m.content)
    if (rec && !rec.heardBy.has(i)) rec.heardBy.set(i, Date.now() - rec.at)
  }))
  // Typing too, each tick from the next connection, heard by the rest: it needs no Redis of its own on a lane (its limit
  // is off in NODE_ENV=test), so it shows what reaches this node's connections while Redis is away
  const typed = [] // { at, sender, heardBy: Map(index -> ms) }
  sockets.forEach((s, i) => s.on('typing:update', (t) => {
    const rec = typed.findLast((r) => users[r.sender].id === t?.userId && r.at <= Date.now())
    if (rec && !rec.heardBy.has(i)) rec.heardBy.set(i, Date.now() - rec.at)
  }))
  let sending = true
  const traffic = (async () => {
    while (sending) {
      const typer = (seq + Math.floor(BOTS / 2)) % BOTS
      typed.push({ at: Date.now(), sender: typer, heardBy: new Map() })
      sockets[typer].emit('typing:start', { channelId: G })
      const sender = seq % BOTS
      const content = `${P} ${seq++} ${Date.now()}`
      const rec = { at: Date.now(), sender, acked: null, heardBy: new Map() }
      sent.set(content, rec)
      emit(sockets[sender], 'message:send', { nonce: crypto.randomUUID(), channelId: G, content }).then((a) => { rec.acked = a?.success === true ? true : (a?.code ?? a?.error ?? a?.timeout ?? 'no') })
      await sleep(500)
    }
  })()
  const window = (from, to) => [...sent.values()].filter((r) => r.at >= from && r.at < to)
  function typing(from, to) {
    const recs = typed.filter((r) => r.at >= from && r.at < to)
    const lat = recs.flatMap((r) => [...r.heardBy.entries()].filter(([i]) => i !== r.sender).map(([, ms]) => ms))
    const missed = recs.filter((r) => sockets.some((_, i) => i !== r.sender && !r.heardBy.has(i))).length
    return { sent: recs.length, missed, p99: p(lat, 0.99) }
  }
  function delivery(recs) {
    const acked = recs.filter((r) => r.acked === true)
    const lat = acked.flatMap((r) => [...r.heardBy.entries()].filter(([i]) => i !== r.sender).map(([, ms]) => ms))
    const missed = acked.filter((r) => sockets.some((_, i) => i !== r.sender && !r.heardBy.has(i))).length
    const refused = recs.filter((r) => r.acked !== true && r.acked !== null)
    const unanswered = recs.filter((r) => r.acked === null || /timed? ?out/i.test(String(r.acked))).length
    return { sent: recs.length, unanswered, acked: acked.length, refused: refused.length, refusals: [...new Set(refused.map((r) => r.acked))], missed, p50: p(lat, 0.5), p99: p(lat, 0.99) }
  }

  // Probes: /health and two signed-in routes, once a second, with how long each took
  const probes = []
  let probing = true
  const probing$ = (async () => {
    while (probing) {
      for (const [name, run] of [
        ['health', () => fetch(`${main.base}/health`, { signal: AbortSignal.timeout(15_000) }).then((r) => ({ status: r.status }))],
        ['me', () => http(owner.cookie, 'GET', '/api/users/me')],
        ['servers', () => http(owner.cookie, 'GET', '/api/servers')],
      ]) {
        const at = Date.now()
        const r = await run().catch((e) => ({ status: `error ${e.name}` }))
        probes.push({ name, at, ms: Date.now() - at, status: r.status, code: r.json?.code })
      }
      sampleRss()
      await sleep(1000)
    }
  })()
  const probeSummary = (from, to) => {
    const out = {}
    for (const pr of probes.filter((x) => x.at >= from && x.at < to)) {
      const o = (out[pr.name] ??= { n: 0, slowest: 0, statuses: {} })
      o.n++; o.slowest = Math.max(o.slowest, pr.ms)
      const key = pr.code ? `${pr.status} ${pr.code}` : String(pr.status)
      o.statuses[key] = (o.statuses[key] ?? 0) + 1
    }
    return out
  }
  const subscribed = async () => {
    const r = new Redis(UPSTREAM, { lazyConnect: true, maxRetriesPerRequest: 1 })
    try {
      await r.connect()
      const prefix = redisPrefix(UPSTREAM)
      const [, request] = await r.pubsub('NUMSUB', `${prefix}socket.io-request#/#`)
      const patterns = await r.pubsub('NUMPAT')
      return { request: Number(request), patterns: Number(patterns) }
    } finally { r.disconnect() }
  }

  await sleep(10_000)
  const t0 = Date.now()
  await sleep(10_000)
  const before = delivery(window(t0, Date.now() - 2000))
  console.log(`before (the server's most memory ${takeRss()} MB, this test's longest stall ${takeLag()} ms):`, JSON.stringify(before), JSON.stringify(typing(t0, Date.now() - 2000)), JSON.stringify(probeSummary(t0, Date.now())))
  check('before: every acknowledged message is heard by every other connection', 0, before.missed)
  const subsBefore = await subscribed()

  for (const seconds of OUTAGES) {
    const k1Before = lines(main, K1_LINE).length
    const downAt = Date.now()
    await proxy.down()
    await sleep(seconds * 1000)
    const awayUntil = Date.now()
    const duringProbes = probeSummary(downAt, awayUntil)
    await proxy.up()
    const upAt = Date.now()
    await sleep(15_000)
    const settledAt = Date.now()
    await sleep(10_000)
    const after = delivery(window(settledAt, Date.now() - 2000))
    await sleep(2000)
    // What was sent while it was away, counted now: what was heard late (a busy machine) is still heard
    const during = delivery(window(downAt, awayUntil - 4000))
    const duringTyping = typing(downAt, awayUntil - 2000)
    const k1 = lines(main, K1_LINE).length - k1Before
    console.log(`Redis away ${seconds} s: during: messages ${JSON.stringify(during)}, typing ${JSON.stringify(duringTyping)}; probes ${JSON.stringify(duringProbes)}; 15 s after ${JSON.stringify(after)}; K1 lines ${k1}; this test's longest event-loop stall ${takeLag()} ms; the server's most memory ${takeRss()} MB`)
    // (S98, F7's slice 2: every Redis command fails in 2 s) every message answered within the 3 s wait, accepted or
    // refused, and every probe within 3 s (/health gives Redis 2 s)
    const slowest = Math.max(0, ...Object.values(duringProbes).map((o) => o.slowest))
    check(`Redis away ${seconds} s: every message sent was answered within 3 s (${during.unanswered} weren't)`, 0, during.unanswered)
    check(`Redis away ${seconds} s: every probe answered within 3 s (${Object.entries(duringProbes).map(([k, o]) => `${k} ${o.slowest} ms`).join(', ')})`, true, slowest <= 3000)
    check(`Redis away ${seconds} s: the server is the same process, still answering`, [pid, undefined, 200], [main.child.pid, main.exitCode, await health(main.base)])
    check(`Redis away ${seconds} s: no promise failed with nothing to catch it (K1's handler logged nothing)`, 0, k1)
    check(`Redis away ${seconds} s: connections on this node still hear each other's typing (${duringTyping.sent} sent, p99 ${duringTyping.p99} ms)`, [true, 0], [duringTyping.sent > 0, duringTyping.missed])
    check(`Redis away ${seconds} s: every message acknowledged was heard (${during.acked} acknowledged, ${during.refused} refused: ${during.refusals.join(', ') || 'none'})`, 0, during.missed)
    check(`Redis away ${seconds} s: every probe was answered (${Object.entries(duringProbes).map(([k, o]) => `${k}: ${Object.keys(o.statuses).join('/')}`).join(', ')})`, true, Object.values(duringProbes).every((o) => Object.keys(o.statuses).every((st) => !st.startsWith('error'))))
    check(`Redis away ${seconds} s: no connection closed (${JSON.stringify(reasons)})`, 0, disconnects)
    check(`Redis away ${seconds} s: 15 s after it's back, none acknowledged and unheard`, 0, after.missed)
    // (room for a shared machine: 2x, or 250 ms more, whichever is more)
    const bar = Math.max(2 * before.p99, before.p99 + 250)
    check(`Redis away ${seconds} s: 15 s after it's back, delivery p99 ${after.p99} ms within ${bar} ms (before ${before.p99} ms)`, true, after.p99 !== null && after.p99 <= bar)
    const subs = await subscribed()
    check(`Redis away ${seconds} s: the adapter subscribed again (${JSON.stringify(subs)}, before ${JSON.stringify(subsBefore)})`, true, subs.request >= subsBefore.request && subs.patterns >= subsBefore.patterns)
    void upAt
  }
  sending = false
  clearInterval(lagTimer)
  await traffic
  probing = false
  await probing$

  // ------------------------------------------------------------ a server started while Redis is away
  await proxy.down()
  second = startServer(await freePort())
  // From when it reaches Redis (its database first; tsx's start can take a while on a busy machine)
  for (let i = 0; i < 240 && second.exitCode === undefined && !/Database connection established/.test(second.out); i++) await sleep(500)
  await sleep(16_000)
  const waits = lines(second, WAITING).length
  console.log(`started with Redis away: exit ${second.exitCode}, ${waits} waiting lines in 16 s; last lines:\n${second.out.trim().split('\n').slice(-4).join('\n')}`)
  check('a server started with Redis away is still running 16 s later', undefined, second.exitCode)
  check('…saying it waits, every 5 s (3 lines in 16 s)', true, waits >= 3)
  check('…not answering /health while it waits', true, (await health(second.base)) !== 200)
  await proxy.up()
  const tookMs = await waitHealthy(second.base, 30_000)
  console.log(`…answered /health ${tookMs} ms after Redis came back`)
  check('…and answers /health within 5 s of Redis coming back', true, tookMs !== null && tookMs <= 5000)
  check('…with no promise failed with nothing to catch it', 0, lines(second, K1_LINE).length)

  // ------------------------------------------------------------ stopping, with Redis there
  await cleanUp()
  for (const s of [second, main]) await stop(s)
  check('both stop by themselves on SIGTERM', [0, 0], [second.exitCode, main.exitCode])
  check('the first, from its start to its stop, logged no promise failing with nothing to catch it', 0, lines(main, K1_LINE).length)
} catch (err) {
  check(`ran to the end (${err.message})`, true, false)
} finally {
  await proxy.up().catch(() => {})
  await cleanUp()
  for (const s of [second, main]) await stop(s)
  if (process.env.REDIS_AWAY_LOG) {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(process.env.REDIS_AWAY_LOG, `=== main\n${main.out}\n=== second\n${second?.out ?? ''}`)
  }
  await proxy.close()
}
await finish()
