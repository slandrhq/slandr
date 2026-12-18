// 0.9.21: two instances sharing one Redis, each on a database of its own, keep to themselves. Redis pub/sub ignores the
// database number, so the restart channel and the Socket.IO adapter's channels are named with each instance's prefix
// (config.ts's REDIS_PREFIX, slandr:<database>: unless set). The suite starts a second API from the source, on a
// database of its own (made and dropped here) and another Redis database, with uploads on disk in a folder of its own
// (SECOND_API_DIR, else the system's temporary folder), bound to 127.0.0.1. It refuses to run when that Redis database
// isn't empty (SECOND_REDIS_DB picks another), and its database's name is its own run's. Outside CI it needs
// SECOND_REDIS_DB and refuses to start without it, touching nothing (fix round 1 of 0.10.0 k4c, S3: its default, 15 or
// 14, is a development or demo instance's here, which it would run a second API on and empty); CI, whose Redis is its
// own, keeps that default. Restarting either leaves the
// other up, and each one's live events go out on its own channels. It restarts the API under test, which comes back by itself in its
// restart loop (CI: --restart unless-stopped), so it runs alone. With the test plugin loaded in the API under test (CI),
// the second loads it too: a plugin's channels are named for its instance as well (one's publish isn't heard on the
// other) and its keys stay its instance's.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { BASE, REPO, check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep, envVar, redisPrefix } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const pg = createRequire(`${REPO}/apps/server/package.json`)('pg')

// Outside CI, a Redis database for the second API is named, never picked: refuse before anything is touched
if (!process.env.CI && !/^\d{1,2}$/.test(process.env.SECOND_REDIS_DB?.trim() ?? '')) {
  console.error(`redis-instances: set SECOND_REDIS_DB to a Redis database of this run's own (empty, not the API under test's): outside CI it isn't picked for you, since its default (15, or 14) may be another instance's. Nothing was touched.`)
  process.exit(1)
}
const P = 'it-redisinst'
await cleanupLeftovers(P)
const users = []
const sockets = []

// The API under test (A) and the second one (B): the same Redis server, another database
const REDIS_A = envVar('REDIS_URL') ?? 'redis://localhost:6379'
const dbOf = (url) => { try { return Number(new URL(url).pathname.replace(/^\//, '') || 0) || 0 } catch { return 0 } }
const B_DB = Number(process.env.SECOND_REDIS_DB ?? (dbOf(REDIS_A) === 15 ? 14 : 15))
const REDIS_B = (() => { const u = new URL(REDIS_A); u.pathname = `/${B_DB}`; u.search = ''; return u.toString() })()
const PREFIX_A = redisPrefix(), PREFIX_B = `slandr:${B_DB}:`
// Its own, so two runs (two lanes) never drop each other's
const DB_NAME = `it_redis_instances_${process.pid}_${Date.now()}`
const DB_A = envVar('DATABASE_URL')
const DB_B = (() => { const u = new URL(DB_A); u.pathname = `/${DB_NAME}`; return u.toString() })()
const scratch = mkdtempSync(path.join(process.env.SECOND_API_DIR ?? tmpdir(), 'slandr-redis-'))
// The second database made and dropped as Postgres's superuser when there's one apart from the server's role
// (POSTGRES_SUPERUSER_URL, CI since 0.10.0, S92: the server's role can't make databases), owned by the server's role
const admin = new pg.Client({ connectionString: envVar('POSTGRES_SUPERUSER_URL') || DB_A })
const OWNER = decodeURIComponent(new URL(DB_A).username)
await admin.connect()
const watcher = new Redis(REDIS_A)
const redisB = new Redis(REDIS_B)
let second = null
let emptyAtStart = false
// The test plugin, in both when the API under test has it
const PLUGIN = path.join(REPO, 'apps/server/test/plugin/index.mjs')
const withPlugin = (await http(null, 'GET', '/api/plugins/test-plugin/ping')).status === 200

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const up = async (base) => { try { return (await fetch(`${base}/health`)).ok } catch { return false } }
async function until(fn, ms, every = 250) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return true; await sleep(every) }
  return false
}
const subscribers = async (channel) => (await watcher.pubsub('NUMSUB', channel))[1]

/** The second API from the source (migrated first), nothing of the first's settings carried over. */
const envFor = (port) => ({
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development',
    DATABASE_URL: DB_B, REDIS_URL: REDIS_B, PORT: String(port), HOST: '127.0.0.1',
    BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET'), BETTER_AUTH_URL: `http://127.0.0.1:${port}`, CLIENT_URL: `http://127.0.0.1:${port}`,
    STORAGE_DRIVER: 'disk', UPLOADS_DIR: path.join(scratch, 'uploads'),
    // Set, so the repository's .env can't fill them in: no voice, no plugins, no host helper
    LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', SLANDR_MODULES: '', SLANDR_PLUGINS: withPlugin ? PLUGIN : '', HELPER_DIR: '', REDIS_PREFIX: '',
})
const tsx = path.join(REPO, 'apps/server/node_modules/tsx/dist/cli.mjs')
const cwd = path.join(REPO, 'apps/server')
async function startSecond(port) {
  const env = envFor(port)
  const migrated = await new Promise((resolve) => {
    const m = spawn(process.execPath, [tsx, 'src/db/migrate.ts'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    m.stdout.on('data', (d) => { out += d })
    m.stderr.on('data', (d) => { out += d })
    m.on('exit', (code) => resolve({ code, out }))
  })
  if (migrated.code !== 0) throw new Error(`migrating the second API's database failed:\n${migrated.out}`)
  const child = spawn(process.execPath, [tsx, 'src/app.ts'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))
  const base = `http://127.0.0.1:${port}`
  if (!(await until(() => up(base), 90_000, 500))) throw new Error(`the second API didn't start:\n${out.slice(-3000)}`)
  return { child, base, exited, out: () => out }
}

try {
  check('the two instances use different Redis databases, so their prefixes differ', [true, true], [dbOf(REDIS_A) !== B_DB, PREFIX_A !== PREFIX_B])
  // The second's Redis database must be nobody's: refuse to run (and touch nothing) when anything is in it
  const keysThere = await redisB.dbsize()
  if (keysThere !== 0) {
    check(`Redis database ${B_DB} is empty, for the second API (it holds ${keysThere} keys: someone uses it; set SECOND_REDIS_DB to a free one)`, 0, keysThere)
    throw new Error('stopping before anything is changed')
  }
  emptyAtStart = true
  await admin.query(`create database ${DB_NAME} owner "${OWNER.replaceAll('"', '""')}"`)
  second = await startSecond(await freePort())
  check('the second API is up, on a database of its own', true, await up(second.base))

  // ------------------------------------------------------------ each listens on its own channels
  check('each instance listens for restarts on its own channel', [true, true],
    [await subscribers(`${PREFIX_A}restart`) >= 1, await subscribers(`${PREFIX_B}restart`) >= 1])
  check('…and each one’s Socket.IO adapter on its own key', [true, true],
    [await subscribers(`${PREFIX_A}socket.io-request#/#`) >= 1, await subscribers(`${PREFIX_B}socket.io-request#/#`) >= 1])

  // ------------------------------------------------------------ a plugin's channels and keys stay its instance's
  if (!withPlugin) console.log('SKIP (part): the test plugin isn’t loaded in the API under test, so the plugin checks are left out')
  else {
    const plugin = (base, method, route, body) => fetch(`${base}/api/plugins/test-plugin${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) }).then((r) => r.json())
    for (const base of [BASE, second.base]) await plugin(base, 'POST', '/listen', { channel: 'between' })
    check('the plugin listens on each instance’s own channel', [1, 1],
      [await subscribers(`${PREFIX_A}plugin:test-plugin:between`), await subscribers(`${PREFIX_B}plugin:test-plugin:between`)])
    const fromB = (await plugin(second.base, 'POST', '/say', { channel: 'between', message: 'from the second' })).reached
    const fromA = (await plugin(BASE, 'POST', '/say', { channel: 'between', message: 'from the first' })).reached
    await sleep(300)
    const heardA = (await plugin(BASE, 'GET', '/heard')).heard.filter(([c]) => c === 'between').map(([, m]) => m)
    const heardB = (await plugin(second.base, 'GET', '/heard')).heard.filter(([c]) => c === 'between').map(([, m]) => m)
    check('a plugin’s publish on one instance reaches only its own (each heard by one: itself)', [1, 1], [fromB, fromA])
    check('…the first never hears the second’s, nor the second the first’s', [['from the first'], ['from the second']], [heardA, heardB])
    await plugin(BASE, 'PUT', '/kept', { value: 'kept on the first' })
    await plugin(second.base, 'PUT', '/kept', { value: 'kept on the second' })
    check('…and its keys stay its instance’s (the same name, a value on each)', ['kept on the first', 'kept on the second'],
      [(await plugin(BASE, 'GET', '/kept')).value, (await plugin(second.base, 'GET', '/kept')).value])
  }

  // ------------------------------------------------------------ the first's live events stay on its channel
  const heard = []
  const spy = new Redis(REDIS_A)
  await spy.psubscribe('*socket.io*')
  spy.on('pmessage', (_pattern, channel) => heard.push(channel))
  const O = await signUp(P, 'owner', 'Ola Owner')
  users.push(O)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'One Redis' })).json
  const s = await connect(O)
  sockets.push(s)
  const sent = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'just here', nonce: crypto.randomUUID() })
  await until(() => heard.some((c) => c.startsWith(`${PREFIX_A}socket.io#/#`)), 5000)
  spy.disconnect()
  check('a message on the first instance is sent, and broadcast on its own adapter channel', [true, true],
    [sent?.success, heard.some((c) => c.startsWith(`${PREFIX_A}socket.io#/#`))])
  check('…and nothing on a channel under the second’s key', false, heard.some((c) => c.startsWith(PREFIX_B)))
  s.disconnect()
  sockets.length = 0

  // ------------------------------------------------------------ stopping with people connected, again and again (0.9.21)
  // The second set up (first-run: its own Creator), three sockets open on it, then its restart: each time it must stop
  // cleanly (exit 0, and its clean-up run to the end, "Stopped cleanly.": the database closed after what each socket's
  // leaving wrote), never die on the way down with a command after Redis closed
  const portB = Number(new URL(second.base).port)
  const code = await new Promise((resolve) => {
    let out = ''
    const c = spawn(process.execPath, [tsx, 'src/scripts/setup-code.ts'], { cwd, env: envFor(portB), stdio: ['ignore', 'pipe', 'ignore'] })
    c.stdout.on('data', (d) => { out += d })
    c.on('exit', () => resolve(out.trim()))
  })
  const creatorAt = await fetch(`${second.base}/api/auth/sign-up/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: second.base },
    body: JSON.stringify({ email: `creator-${Date.now()}@test.local`, password: 'password1234', name: 'Second Creator', instanceName: 'Second', setupCode: code }) })
  const creatorCookie = creatorAt.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  check('the second is set up, its Creator signed in', [200, true], [creatorAt.status, creatorCookie.includes('session_token')])
  const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
  const socketTo = (base) => new Promise((resolve, reject) => {
    const s = io(base, { extraHeaders: { Cookie: creatorCookie, Origin: base }, transports: ['websocket'], reconnection: false, forceNew: true })
    s.on('connect', () => resolve(s)); s.on('connect_error', reject)
  })
  const stops = []
  for (let round = 0; round < 3; round++) {
    const open = await Promise.all([0, 1, 2].map(() => socketTo(second.base)))
    await sleep(300)
    await watcher.publish(`${PREFIX_B}restart`, 'the redis-instances suite, with people connected')
    const exited = await Promise.race([second.exited, sleep(15_000).then(() => 'still running')])
    stops.push([exited, /Stopped cleanly\./.test(second.out()), /Connection is closed|Unhandled/i.test(second.out())])
    for (const s of open) s.disconnect()
    second = await startSecond(portB)
  }
  check('stopping with three people connected, three times: each a clean exit, its clean-up run, nothing failing on the way down',
    [[0, true, false], [0, true, false], [0, true, false]], stops)

  // ------------------------------------------------------------ restarting the second leaves the first up
  // (what saving a sign-in provider does: restartSoon publishes on the instance's channel)
  const pidB = second.child.pid
  await watcher.publish(`${PREFIX_B}restart`, 'the redis-instances suite')
  const codeB = await Promise.race([second.exited, sleep(15_000).then(() => 'still running')])
  check('the second instance’s restart stops the second (cleanly)', 0, codeB)
  let aDown = false
  for (let i = 0; i < 12; i++) { if (!(await up(BASE))) aDown = true; await sleep(250) }
  check('…and the first stays up throughout', false, aDown)

  // ------------------------------------------------------------ restarting the first leaves the second up
  second = await startSecond(await freePort())
  const pidB2 = second.child.pid
  await watcher.publish(`${PREFIX_A}restart`, 'the redis-instances suite')
  // The second asked after every look at the first, while the first goes and comes back
  let bDown = 0
  const watch = async (fn) => { const r = await fn(); if (!(await up(second.base))) bDown++; return r }
  const aWent = await until(() => watch(async () => !(await up(BASE))), 15_000)
  check('the first instance’s restart stops the first', true, aWent)
  const aBack = await until(() => watch(() => up(BASE)), 90_000, 500)
  check('…the first comes back by itself (its restart loop)', true, aBack)
  check('…and the second answered every time it was asked meanwhile, the same process', [0, null, true],
    [bDown, second.child.exitCode, second.child.pid === pidB2 && pidB2 !== pidB])
} finally {
  for (const s of sockets) s.disconnect()
  if (second && second.child.exitCode === null) {
    second.child.kill('SIGTERM')
    await Promise.race([second.exited, sleep(12_000)])
    if (second.child.exitCode === null) second.child.kill('SIGKILL')
  }
  await until(() => up(BASE), 90_000, 500)
  for (const u of users) {
    for (const s of (await http(u.cookie, 'GET', '/api/servers')).json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
  await sleep(500)
  await admin.query(`drop database if exists ${DB_NAME} with (force)`).catch((err) => console.log(`(dropping ${DB_NAME} failed: ${err.message})`))
  await admin.end()
  // Emptied only when it was empty to start with (only the second API wrote there)
  if (emptyAtStart) await redisB.flushdb().catch(() => {})
  if (withPlugin) await watcher.del('plugin:test-plugin:kept').catch(() => {})
  redisB.disconnect()
  watcher.disconnect()
  rmSync(scratch, { recursive: true, force: true })
}
await finish()
