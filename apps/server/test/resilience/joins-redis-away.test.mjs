// Joining a server while Redis is away (1.0.1), with rate limits on, as every production instance has them. The join
// asked Redis how often this person had joined, and then how they look to others, and answered 503 when it didn't
// answer. Now it goes on, as every rate limit lets a request through then; and with Redis up, what those reads are for
// still holds.
//
//  - Redis up: 60 people behind one address join at once, and one person's sixth join within the hour is refused;
//  - Redis stopped, then stalled (the connections open, nothing moving): 30 joins at once, each a member with
//    @everyone, each heard by the server's members; a ban still holds; a public server's Join too;
//  - Redis back: the sixth join is refused again, and a burst still raises the raid alert.
//
// Lane-level, like redis-away.test.mjs: it starts its own API from the source on a free port, on the lane's database,
// with the lane's Redis behind a proxy it can stop (storeProxy.mjs).
//   node apps/server/test/resilience/joins-redis-away.test.mjs
//   SERVER_ENTRY=dist/app.js (what to start, from apps/server; default src/app.ts)   SERVER_LOG=<a file for its log>
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProxy, freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const UPSTREAM = process.env.REDIS_URL
if (!UPSTREAM) throw new Error('REDIS_URL (the lane’s own Redis, behind the proxy) is needed')
const up = new URL(UPSTREAM)
const proxy = await startProxy({ host: up.hostname, port: Number(up.port || 6379) })
const viaProxy = `redis://${up.username || up.password ? `${up.username}:${up.password}@` : ''}127.0.0.1:${proxy.port}${up.pathname}`
const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, sleep, query, T } = await import('../integration/helpers.mjs')

const child = spawn(process.execPath, [tsx, process.env.SERVER_ENTRY ?? 'src/app.ts'], {
  cwd: serverDir, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', REDIS_URL: viaProxy, RATE_LIMITS: 'on', BETTER_AUTH_URL: `http://127.0.0.1:${PORT}`, SLANDR_PLUGINS: '' },
})
let out = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { out += d })
const health = () => fetch(`${process.env.API_URL}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0)
for (let i = 0; i < 180 && (await health()) !== 200; i++) await sleep(500)

const P = 'it-joinaway'
const redis = new (createRequire(path.join(serverDir, 'package.json'))('ioredis'))(UPSTREAM)
let O, serverId, socket
const people = []
const [instanceBefore] = await query(`select public_servers from instance_settings where id = 1`)
try {
  await cleanupLeftovers(P)
  O = await signUp(P, 'owner', 'Away Owner')
  for (let i = 0; i < 60; i++) people.push(await signUp(P, `p${i}`, `Away ${i}`, { host: false }))
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Away ${T}` })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  const rules = (joins) => http(O.cookie, 'PATCH', `${base}/safety`, { raid: { joins, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  await rules(100)
  const invite = (await http(O.cookie, 'POST', `${base}/invites`, {})).json.invite
  const accept = (u) => http(u.cookie, 'POST', `/api/invites/${invite.code}/accept`)
  const gone = (who) => query(`delete from server_members where server_id = $1 and user_id = any($2::text[])`, [serverId, who.map((u) => u.id)])
  const whole = async (who) => (await query(`select count(distinct m.user_id)::int members, count(distinct r.user_id)::int roles from server_members m
    left join member_roles r on r.server_id = m.server_id and r.user_id = m.user_id where m.server_id = $1 and m.user_id = any($2::text[])`, [serverId, who.map((u) => u.id)]))[0]
  const counts = (rs) => rs.reduce((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {})
  socket = await connect(O)
  const heard = []
  socket.on('member:joined', (e) => heard.push(e.member.id))

  // ------------------------------------------------------------ Redis up
  check('Redis up: 60 people behind one address join at once', { 200: 60 }, counts(await Promise.all(people.map(accept))))
  const often = people[0]
  const again = []
  for (let i = 0; i < 5; i++) { await gone([often]); await sleep(100); again.push((await accept(often)).status) }
  check('…one person’s sixth join within the hour is refused', [200, 200, 200, 200, 429], again)

  // ------------------------------------------------------------ Redis stopped, then stalled
  const alerts = async () => Number((await query(`select count(*) from audit_log where server_id = $1 and action = 'server.raid'`, [serverId]))[0].count)
  await gone(people)
  await redis.del(`raid:joiners:${serverId}`)
  await rules(20)
  for (const [name, stop, start] of [['stopped', () => proxy.down(), () => proxy.up()], ['stalled', () => proxy.pause(), () => proxy.resume()]]) {
    const thirty = people.slice(0, 30)
    await gone(people)
    await redis.del(`raid:joiners:${serverId}`)
    heard.length = 0
    const before = await alerts()
    await stop()
    await sleep(500)
    const from = Date.now()
    const rs = await Promise.all(thirty.map(accept))
    const took = Date.now() - from
    console.log(`(Redis ${name}: 30 joins ${JSON.stringify(counts(rs))} in ${took} ms)`)
    check(`Redis ${name}: 30 joins at once, all in`, { 200: 30 }, counts(rs))
    check('…each a member, with @everyone', { members: 30, roles: 30 }, await whole(thirty))
    await sleep(300)
    check('…each heard by the server’s members', 30, new Set(heard).size)
    await query(`insert into server_bans (server_id, user_id) values ($1, $2)`, [serverId, people[40].id])
    check('…a ban still holds', 403, (await accept(people[40])).status)
    await query(`delete from server_bans where server_id = $1 and user_id = $2`, [serverId, people[40].id])
    await query(`update instance_settings set public_servers = true where id = 1`)
    await query(`update servers set public = true, public_since = now() where id = $1`, [serverId])
    check('…and a public server’s Join works', 200, (await http(people[41].cookie, 'POST', `/api/public-servers/${serverId}/join`)).status)
    await query(`update servers set public = false, public_since = null where id = $1`, [serverId])
    // (what Slandr tells people of a time like this: docs/self-hosting/troubleshooting.md. Redis back soon enough, the
    // joins waiting to be counted are, and the alert comes then)
    check('…and no raid alert meanwhile, though 30 is past its number', before, await alerts())
    await start()
    for (let i = 0; i < 60 && !(await fetch(`${process.env.API_URL}/health`).then((r) => r.json()).then((h) => JSON.stringify(h).includes('"ok"'), () => false)); i++) await sleep(500)
    await sleep(6000)
  }

  // ------------------------------------------------------------ Redis back
  await gone([often])
  check('Redis back: the join that was refused is refused again', 429, (await accept(often)).status)
  await rules(5)
  await gone(people)
  // (the joins above are in the window still)
  await redis.del(`raid:joiners:${serverId}`)
  await query(`update servers set raid_at = null, raid_count = 0 where id = $1`, [serverId])
  const earlier = await alerts()
  await Promise.all(people.slice(45, 55).map(accept))
  await sleep(1000)
  check('…and a burst raises the raid alert once', [10, 1], [(await query(`select raid_count from servers where id = $1`, [serverId]))[0].raid_count, (await alerts()) - earlier])
  check('the same server process throughout', [null, null], [child.exitCode, child.signalCode])
} finally {
  proxy.resume()
  await proxy.up()
  await query(`update instance_settings set public_servers = $1 where id = 1`, [instanceBefore.public_servers])
  socket?.close()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, ...people].filter(Boolean)) await deleteAccount(u)
  if (process.env.SERVER_LOG) writeFileSync(process.env.SERVER_LOG, out)
  redis.disconnect()
  child.kill()
  await proxy.close()
}
await finish()
