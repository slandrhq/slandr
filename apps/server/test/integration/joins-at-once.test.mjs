// Joins at the same moment (1.0.1): one person accepting an invite in several tabs uses it once and is announced once;
// several people after its last use: one gets in, and the others aren't members; and a burst of joins raises one raid
// alert, with one lockdown, however many of them pass the number together.
//
// API_URL_2: a second API on the same database and Redis. With it, every other request goes there.
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, query, sleep, T, BASE, ORIGIN, REPO, envVar, seededRole, fixtureInvite, deleteInvite } from './helpers.mjs'

const P = 'it-atonce'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const bases = [BASE, process.env.API_URL_2 ?? BASE]
const post = async (i, u, path) => {
  const r = await fetch(bases[i % 2] + path, { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN, 'Accept-Language': 'en' } })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const accept = (i, u, code) => post(i, u, `/api/invites/${code}/accept`)

const [instanceBefore] = await query(`select public_servers from instance_settings where id = 1`)
const O = await signUp(P, 'owner', 'Once Owner'), Mo = await signUp(P, 'mod', 'Once Mod')
const people = []
for (let i = 0; i < 25; i++) people.push(await signUp(P, `p${i}`, `Once ${i}`, { host: false }))
let serverId, socket
try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Once ${T}` })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  const invite = async (body = {}) => (await http(O.cookie, 'POST', `${base}/invites`, body)).json.invite
  const uses = async (id) => (await query(`select use_count from invites where id = $1`, [id]))[0].use_count
  const members = async (who) => Number((await query(`select count(*) from server_members where server_id = $1 and user_id = any($2::text[])`, [serverId, who.map((u) => u.id)]))[0].count)
  const everyoneRole = async (who) => Number((await query(`select count(*) from member_roles where server_id = $1 and user_id = any($2::text[])`, [serverId, who.map((u) => u.id)]))[0].count)
  const leave = async (...who) => { for (const u of who) await http(u.cookie, 'DELETE', `${base}/leave`) }
  const quiet = async (...who) => { await redis.del(`raid:joiners:${serverId}`, ...who.map((u) => `limit:rejoin:${serverId}:${u.id}`)); await query(`update servers set raid_at = null, raid_count = 0, locked_down_at = null, locked_down_until = null where id = $1`, [serverId]) }
  await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { joins: 50, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  socket = await connect(O)
  const joined = []
  socket.on('member:joined', (e) => { if (e.serverId === serverId) joined.push(e.member.id) })
  const told = async () => { await sleep(300); return joined.splice(0) }

  // ------------------------------------------------------------ one person, eight tabs
  const one = people[0]
  let answered = [], used = [], announced = [], landed = []
  for (let round = 0; round < 3; round++) {
    const limited = await invite({ maxUses: 10 })
    const r = await Promise.all(Array.from({ length: 8 }, (_, i) => accept(i, one, limited.code)))
    answered.push([r.filter((x) => x.status === 200).length, r.filter((x) => x.json?.alreadyMember === false).length])
    landed.push(r.every((x) => x.json?.serverId === serverId && x.json?.channelId === created.defaultChannelId))
    used.push(await uses(limited.id))
    announced.push((await told()).length)
    await leave(one); await quiet(one)
  }
  check('one person accepting in 8 tabs at once, three times: every tab lands, one joined', [[[8, 1], [8, 1], [8, 1]], [true, true, true]], [answered, landed])
  check('…one use of the invite each time', [1, 1, 1], used)
  check('…announced once each time', [1, 1, 1], announced)

  const single = await invite({ maxUses: 1 })
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => accept(i, one, single.code)))
  check('…with one use in all, every tab still lands', [8, 1, 1], [all.filter((x) => x.status === 200).length, await uses(single.id), (await told()).length])
  await leave(one); await quiet(one)

  // ------------------------------------------------------------ the last use, eight people
  const eight = people.slice(0, 8)
  const last = await invite({ maxUses: 2 })
  await accept(0, people[20], last.code)
  await told()
  const race = await Promise.all(eight.map((u, i) => accept(i, u, last.code)))
  check('eight people after an invite’s last use: one gets in', [1, 7], [race.filter((x) => x.status === 200).length, race.filter((x) => x.status === 410).length])
  check('…the seven turned away aren’t members, and hold no role there', [1, 1, 2], [await members(eight), await everyoneRole(eight), await uses(last.id)])
  check('…and only the one is announced', 1, (await told()).length)
  check('…who’s turned away is told why', 'This invite has been used up', race.find((x) => x.status === 410)?.json.error)
  await leave(...eight, people[20]); await quiet(...eight, people[20])

  // ------------------------------------------------------------ an invite that makes a Host
  for (const [name, inServer] of [['a server’s', true], ['the instance’s', false]]) {
    const who = people[inServer ? 10 : 11]
    const host = await fixtureInvite({ serverId: inServer ? serverId : null, maxUses: 5, grantsHost: true })
    await query(`update invites set reaches_users = true where id = $1`, [host.id])
    const r = await Promise.all(Array.from({ length: 8 }, (_, i) => accept(i, who, host.code)))
    const grants = Number((await query(`select count(*) from audit_log where target_user_id = $1 and action = 'hosting.grant'`, [who.id]))[0].count)
    check(`${name} host invite in 8 tabs at once: one use, a Host once`, [8, 1, 1], [r.filter((x) => x.status === 200).length, await uses(host.id), grants])
    await deleteInvite(host.id)
  }
  await leave(people[10]); await quiet(people[10]); await told()

  // ------------------------------------------------------------ a public server's Join button
  await query(`update instance_settings set public_servers = true where id = 1`)
  await query(`update servers set public = true, public_since = now() where id = $1`, [serverId])
  const pub = await Promise.all(Array.from({ length: 8 }, (_, i) => post(i, one, `/api/public-servers/${serverId}/join`)))
  check('a public server joined in 8 tabs at once: every tab lands, one joined, announced once', [8, 1, 1],
    [pub.filter((x) => x.status === 200).length, pub.filter((x) => x.json?.alreadyMember === false).length, (await told()).length])
  await query(`update servers set public = false, public_since = null where id = $1`, [serverId])
  await leave(one); await quiet(one)

  // ------------------------------------------------------------ a raid's alert
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const open = await invite()
  await accept(0, Mo, open.code)
  await http(O.cookie, 'PUT', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  const entries = async (action) => Number((await query(`select count(*) from audit_log where server_id = $1 and action = $2`, [serverId, action]))[0].count)
  const notices = async () => Number((await query(`select count(*) from user_notices where user_id = $1 and kind = 'raid'`, [Mo.id]))[0].count)
  const state = async () => (await query(`select raid_count, locked_down_at is not null as locked from servers where id = $1`, [serverId]))[0]
  await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { joins: 5, seconds: 60, autoLockdown: true, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  await quiet()
  const burst = await Promise.all(people.map((u, i) => accept(i, u, open.code)))
  await sleep(1500)
  const inNow = burst.filter((x) => x.status === 200).length
  check('a burst of 25 joins at a number of 5: the alert once, and one lockdown', [1, 1], [await entries('server.raid'), await entries('server.lockdown')])
  check('…one notice to a moderator', 1, await notices())
  check('…counting everyone who got in', [inNow, true], Object.values(await state()))

  // A second burst while the first's alert is up raises its count alone; once its time is past, it's an alert again
  const more = async () => { await leave(...people); await redis.del(`raid:joiners:${serverId}`, ...people.map((u) => `limit:rejoin:${serverId}:${u.id}`)); await query(`update servers set locked_down_at = null, locked_down_until = null where id = $1`, [serverId]) }
  await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { joins: 5, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  await more()
  await Promise.all(people.slice(0, 10).map((u, i) => accept(i, u, open.code)))
  await sleep(800)
  check('a second burst while the alert is up raises no other', 1, await entries('server.raid'))
  await more()
  await query(`update servers set raid_at = now() - interval '11 minutes' where id = $1`, [serverId])
  await Promise.all(people.slice(0, 10).map((u, i) => accept(i, u, open.code)))
  await sleep(800)
  check('…and one after its window does, with its own count and no lockdown', [2, 1, 10, false], [await entries('server.raid'), await entries('server.lockdown'), ...Object.values(await state())])

  // A moderator locks the server down as the burst is being counted: it stays theirs, with no end of its own. (Their
  // change is written here and committed once the joins are in, so the alert waits for it)
  await more()
  await query(`update servers set raid_at = null, raid_count = 0 where id = $1`, [serverId])
  await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { joins: 5, seconds: 60, autoLockdown: true, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  await query('begin')
  await query(`update servers set locked_down_at = now(), locked_down_by = $2 where id = $1`, [serverId, Mo.id])
  const during = await Promise.all(people.slice(0, 8).map((u, i) => accept(i, u, open.code)))
  await sleep(300)
  await query('commit')
  await sleep(800)
  const [held] = await query(`select raid_count, locked_down_by, locked_down_until from servers where id = $1`, [serverId])
  check('a lockdown a moderator turns on as a burst is counted stays theirs', [true, during.filter((x) => x.status === 200).length, Mo.id, null, 3, 1],
    [held.raid_count >= 5, held.raid_count, held.locked_down_by, held.locked_down_until, await entries('server.raid'), await entries('server.lockdown')])
} finally {
  await query(`update instance_settings set public_servers = $1 where id = 1`, [instanceBefore.public_servers])
  socket?.close()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, Mo, ...people]) await deleteAccount(u)
  redis.disconnect()
}
await finish()
