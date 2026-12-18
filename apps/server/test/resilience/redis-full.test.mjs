// Redis filling up (0.10.0, F7, S47; W11's R4a and R4b at lane size). Two phases:
//  - backlog: one server's ten outgoing webhooks point at a receiver that takes the connection and never answers, and
//    three people post 4,000-character messages at a person's and a bot's pace (2 a second, 1, 1) for BACKLOG_MINUTES
//    with Redis held to 32 MB; a second server's webhook to a receiver that answers gets an event a second. Before,
//    the calls waiting grew without end and filled Redis, and the second server's calls fell behind; now at most 100
//    wait for a webhook, Redis levels off, and the second server's arrive within 2 s.
//  - full: Redis filled to its maxmemory with a loop of SETs. Before, every /api request answered 500 (the API's
//    ceiling counts each one), signing in included; now the limits that can't count in Redis count in the server's own
//    process (fix round 1: they let everything through, so one account made 25 servers of its 10 an hour), and the
//    floor (a password sign-in, a 2FA code, a password check) answers 503 STORE_UNAVAILABLE; Health says Redis is full,
//    and at 85% already warned.
//
// Lane-level, like timeouts.test.mjs: it starts its own API from the source (tsx src/app.ts) on a free port, against
// the lane's database and the lane's own Redis (REDIS_URL), whose maxmemory it changes and puts back: never point it
// at a Redis anything else uses. NODE_ENV=test; the full phase runs with RATE_LIMITS=on, or the floor isn't counted.
//
//   node apps/server/test/resilience/redis-full.test.mjs
//   PHASES=backlog,full (the default)  BACKLOG_MINUTES=4  SERVER_LOG=<a file for the server's log>
import { spawn, execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const Redis = createRequire(path.join(serverDir, 'package.json'))('ioredis')

for (const name of ['REDIS_URL', 'DATABASE_URL']) if (!process.env[name]) throw new Error(`${name} (the lane's) is needed`)
const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, connect, emit, joinByInvite, jar, cookieOf, sleep, fixtureInvite, deleteInvite, checkAnswer, PASSWORD } = await import('../integration/helpers.mjs')

const PHASES = (process.env.PHASES ?? 'backlog,full').split(',')
const BACKLOG_MS = Number(process.env.BACKLOG_MINUTES ?? 4) * 60_000
const SMALL_REDIS = 32 * 1024 * 1024
const FULL_LINE = /counting a rate limit failed: Redis is full/

function startServer(env) {
  const child = spawn(process.execPath, [tsx, 'src/app.ts'], {
    cwd: serverDir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', BETTER_AUTH_URL: `http://127.0.0.1:${PORT}`, SLANDR_PLUGINS: '', ...env },
  })
  const s = { child, out: '' }
  child.stdout.on('data', (d) => { s.out += d })
  child.stderr.on('data', (d) => { s.out += d })
  s.exited = new Promise((resolve) => child.once('exit', resolve))
  return s
}
const health = () => fetch(`${process.env.API_URL}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0)
async function up(s) {
  for (let i = 0; i < 180 && (await health()) !== 200; i++) await sleep(500)
  if ((await health()) !== 200) throw new Error(`the API didn't start:\n${s.out.slice(-3000)}`)
}
async function stop(s) {
  s.child.kill('SIGTERM')
  await Promise.race([s.exited, sleep(10_000)])
  if (s.child.exitCode === null) s.child.kill('SIGKILL')
}
const load = () => execFileSync('cat', ['/proc/loadavg'], { encoding: 'utf8' }).split(' ').slice(0, 3).join(' ')
const MB = (b) => (b / 1024 / 1024).toFixed(1)

// The 2FA codes, as an app makes them (two-factor.test.mjs)
function secretOf(uri) {
  const b32 = new URL(uri).searchParams.get('secret').toUpperCase()
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of b32) bits += A.indexOf(c).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}
function code(secret) {
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const mac = createHmac('sha1', secret).update(step).digest()
  const o = mac[mac.length - 1] & 15
  return String((((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1e6).padStart(6, '0')
}

const admin = new Redis(process.env.REDIS_URL)
const info = async () => {
  const text = await admin.info('memory')
  return { used: Number(/^used_memory:(\d+)/m.exec(text)[1]), max: Number(/^maxmemory:(\d+)/m.exec(text)[1]) }
}
const maxBefore = (await admin.config('GET', 'maxmemory'))[1]
const fillKeys = []

// A receiver that takes each call and never answers; one that answers and notes when each tick arrived
const held = new Set()
const tarpit = createServer((req) => { held.add(req.socket); req.socket.once('close', () => held.delete(req.socket)) })
const ticks = new Map()
const heard = new Set()
const counter = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    try { const content = JSON.parse(body).data?.message?.content ?? ''; heard.add(content); const m = /^tick (\d+)$/.exec(content); const t = m && ticks.get(Number(m[1])); if (t) t.arrived ??= Date.now() } catch {}
    res.writeHead(200).end('ok')
  })
})
await new Promise((r) => tarpit.listen(0, '127.0.0.1', r))
await new Promise((r) => counter.listen(0, '127.0.0.1', r))

const P = 'it-full'
const users = []
const sockets = []
const servers = []
let server = startServer({ RATE_LIMITS: 'off' })
try {
  await up(server)
  await cleanupLeftovers(P)
  const owner = await signUp(P, 'owner'), p1 = await signUp(P, 'p1', undefined, { host: false }), p2 = await signUp(P, 'p2', undefined, { host: false })
  const owner2 = await signUp(P, 'owner2'), f = await signUp(P, '2fa', undefined, { host: false })
  // (one who makes servers while Redis is full: 10 an hour, counted in the server's process meanwhile)
  const maker = await signUp(P, 'maker')
  users.push(owner, p1, p2, owner2, f, maker)
  const made = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Tarpits' })).json
  const S = made.server.id, G = made.defaultChannelId
  const made2 = (await http(owner2.cookie, 'POST', '/api/servers', { name: 'Counted' })).json
  const S2 = made2.server.id, G2 = made2.defaultChannelId
  servers.push([owner, S], [owner2, S2])
  await joinByInvite(owner, S, p1, p2)
  const hooks = []
  for (let i = 0; i < 10; i++) {
    const r = await http(owner.cookie, 'POST', `/api/servers/${S}/outgoing-webhooks`, { name: `Tarpit ${i}`, url: `http://127.0.0.1:${tarpit.address().port}/never`, events: ['message.posted'], channelIds: [G] })
    hooks.push(r.json.webhook.id)
  }
  const counted = (await http(owner2.cookie, 'POST', `/api/servers/${S2}/outgoing-webhooks`, { name: 'Counter', url: `http://127.0.0.1:${counter.address().port}/hook`, events: ['message.posted'], channelIds: [G2] })).json.webhook.id
  check('ten webhooks to the tarpit and one to the counter', [10, true], [hooks.filter(Boolean).length, !!counted])
  // 2FA on for one of them (its code asked for in the full phase)
  const enable = await http(f.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD })
  const secret = secretOf(enable.json.totpURI)
  const on = await http(f.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })
  check('2FA is on for the one who\'ll be asked a code', 200, on.status)

  // ------------------------------------------------------------ backlog
  if (PHASES.includes('backlog')) {
    await admin.config('SET', 'maxmemory', String(SMALL_REDIS))
    const live = {}
    for (const [name, u, channel] of [['owner', owner, G], ['p1', p1, G], ['p2', p2, G], ['owner2', owner2, G2]]) {
      live[name] = await connect(u)
      sockets.push(live[name])
      await emit(live[name], 'channel:join', { channelId: channel })
    }
    const long = (i) => `${P} ${i} ${'A "quoted" line, with a tab\tand words. '.repeat(100)}`.slice(0, 4000)
    const sent = { ok: 0, refused: 0 }
    let n = 0, tick = 0, going = true
    const pace = (name, channel, every, content) => (async () => {
      while (going) {
        const at = Date.now()
        const a = await emit(live[name], 'message:send', { channelId: channel, content: content(), nonce: crypto.randomUUID() })
        if (a?.success) sent.ok++; else sent.refused++
        await sleep(Math.max(0, every - (Date.now() - at)))
      }
    })()
    const t0 = Date.now()
    const first = await info()
    const samples = []
    const loops = [
      pace('owner', G, 500, () => long(++n)), pace('p1', G, 1000, () => long(++n)), pace('p2', G, 1000, () => long(++n)),
      pace('owner2', G2, 1000, () => { tick++; ticks.set(tick, { sent: Date.now() }); return `tick ${tick}` }),
    ]
    let fullAt = null
    while (Date.now() - t0 < BACKLOG_MS) {
      await sleep(10_000)
      const m = await info()
      const due = await admin.zcard('owh:due')
      const waiting = await admin.zcard('owh:waiting')
      const late = [...ticks.values()].filter((x) => x.sent >= Date.now() - 12_000 && x.sent < Date.now() - 2_000)
      const slowest = Math.max(0, ...late.map((x) => (x.arrived ?? Date.now()) - x.sent))
      samples.push({ s: Math.round((Date.now() - t0) / 1000), used: m.used, due, waiting, slowest })
      if (fullAt === null && m.used >= SMALL_REDIS * 0.98) fullAt = Date.now() - t0
      console.log(`  ${samples.at(-1).s} s: Redis ${MB(m.used)} MB, owh:due ${due}, counted waiting ${waiting}, the second server's slowest tick ${slowest} ms (sent ${sent.ok}, refused ${sent.refused}; load ${load()})`)
    }
    going = false
    await Promise.all(loops)
    await sleep(3000)
    const last = samples.at(-1), minuteAgo = samples.find((x) => x.s >= last.s - 60) ?? samples[0]
    const slope = (last.used - first.used) / ((last.s || 1) / 60)
    const lastMinute = (last.used - minuteAgo.used) / Math.max(1, (last.s - minuteAgo.s) / 60)
    const allTicks = [...ticks.values()].filter((x) => x.sent < Date.now() - 2_000)
    const within2 = allTicks.filter((x) => x.arrived && x.arrived - x.sent < 2000).length
    const perHook = await Promise.all(hooks.map((id) => admin.zcard(`owh:waiting:${id}`)))
    console.log(`backlog ${Math.round(BACKLOG_MS / 60_000)} min (load ${load()}): Redis ${MB(first.used)} → ${MB(last.used)} MB (${MB(slope)} MB a minute over the run, ${MB(lastMinute)} in its last minute${fullAt !== null ? `; at 32 MB after ${(fullAt / 60_000).toFixed(1)} min` : last.used > first.used ? `; 32 MB in about ${((SMALL_REDIS - first.used) / Math.max(1, slope)).toFixed(1)} min at that slope` : ''}); owh:due ${last.due}; waiting per tarpit webhook ${Math.min(...perHook)}–${Math.max(...perHook)}; the second server's ticks within 2 s: ${within2} of ${allTicks.length}, slowest ${Math.max(0, ...allTicks.map((x) => (x.arrived ?? Date.now()) - x.sent))} ms; messages sent ${sent.ok}, refused ${sent.refused}`)
    // (fix round 3: and 500 for one server's webhooks together, so the ten fill their server's share, not the instance's)
    const together = perHook.reduce((a, b) => a + b, 0)
    console.log(`backlog: waiting for each tarpit webhook ${perHook.join(', ')}; ${together} for the server's together`)
    check('backlog: at most 100 calls wait for each tarpit webhook, and 500 for its server\'s together', [true, 500], [perHook.every((x) => x <= 100), together])
    check('backlog: Redis levels off (under 1 MB in the last minute)', true, lastMinute < 1024 * 1024 && fullAt === null)
    check('backlog: the second server\'s events arrive within 2 s throughout', allTicks.length, within2)
    const [newest] = (await http(owner.cookie, 'GET', `/api/servers/${S}/outgoing-webhooks/${hooks[0]}/deliveries`)).json.deliveries ?? []
    check('backlog: a tarpit webhook\'s deliveries say what wasn\'t sent, and which limit', true, ['Not sent: too many calls were waiting for this webhook', 'Not sent: too many calls were waiting for this server’s webhooks'].includes(newest?.error))
    for (const s of sockets.splice(0)) s.disconnect()
  }
  // The tarpits gone, their calls with them (each ended as the worker reaches it)
  for (const id of hooks) await http(owner.cookie, 'DELETE', `/api/servers/${S}/outgoing-webhooks/${id}`)
  for (const sock of held) sock.destroy()
  await admin.config('SET', 'maxmemory', maxBefore)
  // (drained before the full phase, or what they free would make room in a Redis it fills)
  for (let i = 0; i < 240 && (await admin.zcard('owh:due')) + (await admin.zcard('owh:running')) > 0; i++) await sleep(500)

  // ------------------------------------------------------------ full
  if (PHASES.includes('full')) {
    await stop(server)
    server = startServer({ RATE_LIMITS: 'on' })
    await up(server)
    const creator = await signIn('creator@test.local')
    const browser = jar()
    const half = browser.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: f.email, password: PASSWORD }))
    check('full: before it fills, a sign-in with 2FA asks for its code', true, half.json?.twoFactorRedirect === true)
    const sock = await connect(owner)
    sockets.push(sock)
    await emit(sock, 'channel:join', { channelId: G })
    const lookHealth = async () => (await http(creator.cookie, 'GET', '/api/instance/host/health?fresh=1')).json
    const redisProblem = (view) => view?.problems?.find((p) => p.kind === 'memory' && p.of === 'redis')

    // (a sign-up's invite and its check's answer, taken while there's room: the sign-up itself goes while full)
    const fullInvite = await fixtureInvite()
    const fullAnswer = await checkAnswer('sign-up')
    // At 85%: Health warns
    let m = await info()
    await admin.config('SET', 'maxmemory', String(Math.ceil(m.used / 0.85)))
    const at85 = await lookHealth()
    const row85 = at85?.services?.find((x) => x.id === 'redis')
    console.log(`full: at 85%, Health's Redis row ${row85 ? `${MB(row85.bytes)} of ${row85.maxBytes ? MB(row85.maxBytes) : '?'} MB` : 'missing'}, problem ${JSON.stringify(redisProblem(at85) ?? null)}`)
    check('full: at 85% Health shows Redis\'s maximum and warns', [true, true], [!!row85?.maxBytes, (redisProblem(at85)?.percent ?? 0) >= 80 && redisProblem(at85).percent < 100])

    // Filled: SETs until Redis refuses one
    m = await info()
    await admin.config('SET', 'maxmemory', String(m.used + 4 * 1024 * 1024))
    // (topped up again before each probe: anything that runs out or is deleted meanwhile makes room)
    let refusedFill = null
    const topUp = async (size = 64 * 1024) => {
      for (const bytes of [size, 4096, 256]) {
        for (let i = 0; i < 1000; i++) {
          const key = `${P}:fill:${fillKeys.length}`
          try { await admin.set(key, 'x'.repeat(bytes)); fillKeys.push(key) } catch (err) { refusedFill = err.message; break }
        }
      }
    }
    await topUp()
    m = await info()
    console.log(`full: filled with ${fillKeys.length} SETs of 64 KB, Redis ${MB(m.used)} of ${MB(m.max)} MB, the next refused: ${refusedFill?.slice(0, 60)} (load ${load()})`)
    const lines0 = server.out.split('\n').filter((l) => FULL_LINE.test(l)).length
    const sock2 = await connect(owner2)
    sockets.push(sock2)
    await emit(sock2, 'channel:join', { channelId: G2 })
    // (and kept full meanwhile: what the server's own keys free as they run out is taken again at once)
    let keepFull = true
    const keeping = (async () => { while (keepFull) { await topUp(1024); await sleep(10) } })()
    const probes = {}
    for (const [name, run] of [
      ['me', () => http(owner.cookie, 'GET', '/api/users/me')],
      ['servers', () => http(owner.cookie, 'GET', '/api/servers')],
      ['messages', () => http(owner.cookie, 'GET', `/api/servers/${S}/channels/${G}/messages?limit=20`)],
      ['send', () => emit(sock, 'message:send', { channelId: G, content: `${P} while full`, nonce: crypto.randomUUID() })],
      ['signIn', () => http(null, 'POST', '/api/auth/sign-in/email', { email: owner.email, password: PASSWORD })],
      ['code', () => http(browser.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })],
      ['password', () => http(owner.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD })],
      // Servers made by one account, 14 tries (its 10 an hour), and a sign-up (fix round 1)
      ['made', async () => { const got = []; for (let i = 0; i < 14; i++) got.push((await http(maker.cookie, 'POST', '/api/servers', { name: `${P} full ${i}` })).json?.server?.id ?? null); return got }],
      ['signUp', () => http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-full-${Date.now()}@test.local`, password: PASSWORD, name: 'Full Sign-up', inviteCode: fullInvite.code, acceptAbout: true }, fullAnswer)],
      // An event for the counter's webhook while full: its delivery says it wasn't sent
      ['event', () => emit(sock2, 'message:send', { channelId: G2, content: `${P} event while full`, nonce: crypto.randomUUID() })],
    ]) {
      await topUp(4096)
      probes[name] = await run()
    }
    const fullSend = probes.event
    await sleep(1500)
    const [notQueued] = (await http(owner2.cookie, 'GET', `/api/servers/${S2}/outgoing-webhooks/${counted}/deliveries`)).json.deliveries ?? []
    // (topped up first: the probes above take a few seconds, in which the server's own keys run out and make room)
    await topUp(256)
    const atFull = await lookHealth()
    keepFull = false
    await keeping
    const said = (r) => (r?.status ? `${r.status}${r.json?.code ? ` ${r.json.code}` : ''}` : r?.success ? 'ok' : `refused ${r?.code ?? r?.error ?? (r?.timeout ? 'no answer' : '')}`)
    console.log(`full: ${Object.entries(probes).map(([k, r]) => `${k} ${said(r)}`).join(', ')}; an event's delivery then: ${notQueued?.error ?? (notQueued?.ok ? 'sent' : 'waiting')}; Health ${JSON.stringify(redisProblem(atFull) ?? null)}`)
    const made = (probes.made ?? []).filter(Boolean)
    for (const id of made) servers.push([maker, id])
    console.log(`full: one account made ${made.length} servers of 14 tries; a sign-up answered ${probes.signUp?.status} ${probes.signUp?.json?.code ?? ''}`)
    check('full: one account makes at most its 10 servers an hour (counted in the server\'s process)', [true, true], [made.length <= 10, made.length >= 1])
    await deleteInvite(fullInvite.id)
    check('full: a sign-up answers 503 STORE_UNAVAILABLE (its check can\'t write down the answer it took)', [503, 'STORE_UNAVAILABLE'], [probes.signUp?.status, probes.signUp?.json?.code])
    if (probes.signUp?.json?.user?.id) users.push({ id: probes.signUp.json.user.id, cookie: cookieOf(probes.signUp) })
    check('full: /api answers (the limits that can\'t count in Redis count in the process)', [200, 200, 200, true], [probes.me.status, probes.servers.status, probes.messages.status, probes.send?.success === true])
    check('full: a password sign-in answers 503 STORE_UNAVAILABLE', [503, 'STORE_UNAVAILABLE'], [probes.signIn.status, probes.signIn.json?.code])
    check('full: a 2FA code answers 503 STORE_UNAVAILABLE', [503, 'STORE_UNAVAILABLE'], [probes.code.status, probes.code.json?.code])
    check('full: a password check answers 503 STORE_UNAVAILABLE', [503, 'STORE_UNAVAILABLE'], [probes.password.status, probes.password.json?.code])
    check('full: Health says Redis is full (from REDIS_FULL_PERCENT, 99)', true, (redisProblem(atFull)?.percent ?? 0) >= 99)
    const fullLines = server.out.split('\n').filter((l) => FULL_LINE.test(l)).length - lines0
    check('full: the limits that let requests through say so once, not once a request', true, fullLines <= 1)

    // Room again: signing in works
    if (fillKeys.length) await admin.del(...fillKeys.splice(0))
    await admin.config('SET', 'maxmemory', maxBefore)
    // An event while full is never lost without a word: queued in a moment Redis had room, it's sent once the worker can
    // take it again; refused, its delivery says it wasn't sent
    for (let i = 0; i < 20 && !heard.has(`${P} event while full`); i++) await sleep(500)
    const [after] = (await http(owner2.cookie, 'GET', `/api/servers/${S2}/outgoing-webhooks/${counted}/deliveries`)).json.deliveries ?? []
    console.log(`full: with room again, the event while full ${heard.has(`${P} event while full`) ? 'arrived' : 'didn\'t arrive'}; its delivery ${JSON.stringify(after)}`)
    check('full: an event while full is sent once there\'s room, or its delivery says it wasn\'t', [true, true],
      [fullSend?.success === true, heard.has(`${P} event while full`) ? after?.ok === true : after?.error === 'Not sent: the server couldn’t queue it just now'])
    const back = await http(null, 'POST', '/api/auth/sign-in/email', { email: owner.email, password: PASSWORD })
    check('full: with room again, a password sign-in works', 200, back.status)
    if (back.status === 200) owner.cookie = cookieOf(back)
  }
} finally {
  for (const s of sockets) s.disconnect()
  if (fillKeys.length) await admin.del(...fillKeys)
  await admin.config('SET', 'maxmemory', maxBefore).catch(() => {})
  for (const [u, id] of servers) await http(u.cookie, 'DELETE', `/api/servers/${id}`).catch(() => {})
  for (const u of users) await deleteAccount(u).catch(() => {})
  for (const sock of held) sock.destroy()
  tarpit.close()
  counter.close()
  await stop(server)
  // (the server's own log, for a failure's why)
  if (process.env.SERVER_LOG) writeFileSync(process.env.SERVER_LOG, server.out)
  admin.disconnect()
  await finish()
}
