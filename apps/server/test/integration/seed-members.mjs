// A large server for measuring (0.9.0): one owner made through the API, a
// server, and N accounts written straight into the database as its members
// (a fifth with a role, a tenth with a nickname). Prints the server's id and
// how long the members route takes for each kind of request.
//
//   node seed-members.mjs [count]     make it (default 20000) and measure
//   node seed-members.mjs measure     measure the one made before
//   node seed-members.mjs clean       remove it all
//
// The owner is it-seed-owner-<run>@test.local; the members are it-seed-m-*.
import { cleanupLeftovers, finish, http, query, signUp } from './helpers.mjs'

const P = 'it-seed'
const mode = process.argv[2] ?? '20000'
const FIRST = ['Mara', 'Theo', 'Priya', 'Jonas', 'Nadia', 'Oskar', 'Ines', 'Felix', 'Lena', 'Ravi', 'Sofia', 'Emil', 'Aisha', 'Noor', 'Kai', 'Zoe', 'Luca', 'Hana', 'Omar', 'Tess']
const LAST = ['Berg', 'Okafor', 'Lind', 'Rao', 'Vance', 'Moreau', 'Sato', 'Idris', 'Novak', 'Quinn']

if (mode === 'clean') {
  await query(`delete from "user" where email like 'it-seed-m-%@test.local'`)
  await cleanupLeftovers(P)
  console.log('cleaned')
  await finish()
}

const owners = await query(`select id, email from "user" where email like 'it-seed-owner-%@test.local' order by created_at desc limit 1`)
let O, serverId
if (mode === 'measure') {
  if (!owners.length) { console.log('nothing seeded yet'); await finish() }
  const { signIn } = await import('./helpers.mjs')
  O = await signIn(owners[0].email)
  serverId = (await query(`select id from servers where owner_id = $1 limit 1`, [O.id]))[0].id
} else {
  const count = Number(mode)
  if (!Number.isInteger(count) || count < 1) { console.log('usage: node seed-members.mjs [count|measure|clean]'); process.exit(2) }
  await cleanupLeftovers(P)
  await query(`delete from "user" where email like 'it-seed-m-%@test.local'`)
  O = await signUp(P, 'owner', 'Seed Owner')
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Big Server' })).json
  serverId = created.server.id
  const [{ id: userRole }] = await query(`select id from instance_roles where builtin = 'user'`)
  const roles = await query(`select id from roles where server_id = $1 and position > 0 order by position`, [serverId])
  const t0 = Date.now()
  // In batches of 1,000 rows: the users, their memberships, some roles and nicknames.
  for (let start = 0; start < count; start += 1000) {
    const n = Math.min(1000, count - start)
    const ids = [], names = [], emails = []
    for (let i = 0; i < n; i++) {
      const k = start + i
      ids.push(`seed-${k}-${O.id.slice(0, 8)}`)
      names.push(`${FIRST[k % FIRST.length]} ${LAST[Math.floor(k / FIRST.length) % LAST.length]} ${k}`)
      emails.push(`it-seed-m-${k}-${O.id.slice(0, 8)}@test.local`)
    }
    await query(`insert into "user" (id, name, email, email_verified, role, instance_role_id, created_at, updated_at, tips_seen)
      select u.id, u.name, u.email, true, 'member', $4, now(), now(), 'home' from unnest($1::text[], $2::text[], $3::text[]) as u(id, name, email)`, [ids, names, emails, userRole])
    await query(`insert into server_members (user_id, server_id, joined_at, onboarded_at, nickname)
      select id, $2, now() - (ord * interval '1 minute'), now(), case when ord % 10 = 0 then 'Nick ' || ord else null end
      from unnest($1::text[]) with ordinality as u(id, ord)`, [ids, serverId])
    if (roles.length) {
      await query(`insert into member_roles (user_id, server_id, role_id)
        select id, $2, ($3::uuid[])[1 + (ord::int % $4)] from unnest($1::text[]) with ordinality as u(id, ord) where ord % 5 = 0`,
        [ids, serverId, roles.map((r) => r.id), roles.length])
    }
  }
  console.log(`seeded ${count} members of ${serverId} in ${Date.now() - t0} ms`)
}

// ---------------------------------------------------------------- measure
const base = `/api/servers/${serverId}`
const [{ n: total }] = await query(`select count(*)::int as n from server_members where server_id = $1`, [serverId])
const privateChannel = (await http(O.cookie, 'POST', `${base}/channels`, { name: `private-${Date.now()}`, type: 'text', isPrivate: true })).json.channel
const some = (await query(`select user_id from server_members where server_id = $1 order by joined_at desc limit 100`, [serverId])).map((r) => r.user_id)
const timed = async (label, path) => {
  const t = Date.now()
  const res = await http(O.cookie, 'GET', path)
  const ms = Date.now() - t
  const got = res.json?.members?.length
  console.log(`${String(ms).padStart(6)} ms  ${label}: ${res.status}, ${got} of ${res.json?.total ?? '?'}${res.json?.next ? ', more' : ''}`)
  return res.json
}
console.log(`${total} members:`)
const page = await timed('first page (500)', `${base}/members`)
if (page?.next) await timed('next page', `${base}/members?after=${page.next}&limit=100`)
await timed('online only', `${base}/members?online=1`)
await timed('offline, 100', `${base}/members?online=0&limit=100`)
await timed('search "ma"', `${base}/members?q=ma`)
await timed('search "nick 1"', `${base}/members?q=nick%201`)
await timed('100 by id', `${base}/members?ids=${some.join(',')}`)
await timed('a role', `${base}/members?roleId=${(await query(`select id from roles where server_id = $1 and position > 0 limit 1`, [serverId]))[0]?.id}&limit=100`)
await timed('no role', `${base}/members?roleId=none&limit=100`)
await timed('a private channel', `${base}/members?channelId=${privateChannel.id}`)
const t = Date.now()
const ch = await http(O.cookie, 'GET', `${base}/channels`)
console.log(`${String(Date.now() - t).padStart(6)} ms  channel list: ${ch.status}, ${ch.json?.channels?.length}`)
await http(O.cookie, 'DELETE', `${base}/channels/${privateChannel.id}`)
if (mode === 'measure') { /* keep it */ } else console.log(`kept; run with "clean" to remove, or "measure" to time again`)
await finish()
