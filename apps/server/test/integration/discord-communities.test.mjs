// 0.9.10: Find my communities from Discord. With the `guilds` scope
// (asked for on a button), Discord's list of someone's servers is
// compared with the servers that moved here, and each is theirs to join,
// public or not; the list is never kept.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, setRank, envVar, REPO, PASSWORD } from './helpers.mjs'

const { symmetricEncrypt } = createRequire(`${REPO}/apps/server/package.json`)('better-auth/crypto')
const P = 'it-dcomm'
await cleanupLeftovers(P)
const users = [], made = []
const PORT = 4460
const mock = { guilds: { ok: ['100', '200', '999'], olu: ['999'] }, members: { 100: ['ok'], 200: ['ok'] }, asked: [] }
const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ')) return json({ message: '401' }, 401)
  const who = auth.slice(7).split(':')[2]
  if (url.pathname === '/api/users/@me/guilds') return json((mock.guilds[who] ?? []).map((id) => ({ id, name: `Guild ${id}`, icon: null, owner: false, permissions: '0' })))
  const m = /^\/api\/users\/@me\/guilds\/(\d+)\/member$/.exec(url.pathname)
  if (m) mock.asked.push(who)
  if (m) return mock.members[m[1]]?.includes(who) ? json({ roles: [], user: { id: '1' } }) : json({ message: 'Unknown Guild', code: 10004 }, 404)
  return json({ message: '404' }, 404)
})
await new Promise((r) => server.listen(PORT, r))
const secret = envVar('BETTER_AUTH_SECRET')
const connect = async (u, who, scope) => {
  const encrypted = await symmetricEncrypt({ key: secret, data: `test:${PORT}:${who}` })
  await query(`insert into account (id, account_id, provider_id, user_id, access_token, scope, access_token_expires_at, created_at, updated_at) values ($1, $2, 'discord', $3, $4, $5, now() + interval '1 day', now(), now())`, [`${P}-${u.id}`, `d-${u.id}`, u.id, encrypted, scope])
}
const [before] = await query(`select public_servers from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true where id = 1`)
try {
  const M = await signUp(P, 'm', 'Mara Master')
  const W = await signUp(P, 'w', 'Wren', { host: false })
  const O = await signUp(P, 'o', 'Olu', { host: false })
  const N = await signUp(P, 'n', 'Nia', { host: false })
  users.push(M, W, O, N)
  await setRank(M.id, 'admin')
  const mk = async (name, guild, isPublic) => {
    const id = (await http(M.cookie, 'POST', '/api/servers', { name })).json.server.id
    made.push(id)
    await query(`update servers set discord_guild_id = $2 where id = $1`, [id, guild])
    if (isPublic) await http(M.cookie, 'PUT', `/api/servers/${id}/public`, { action: 'on' })
    return id
  }
  const makers = await mk('Kestrel Makers', '100', true)
  const garden = await mk('Garden Club', '200', false)
  await mk('Chess Nights', '300', true)
  await connect(W, 'ok', 'identify,email,guilds.members.read,guilds')
  await connect(O, 'olu', 'identify,email,guilds.members.read')
  check('Security knows whether Discord may list your servers', [true, false], [(await http(W.cookie, 'GET', '/api/users/me/discord-roles')).json.hasGuilds, (await http(O.cookie, 'GET', '/api/users/me/discord-roles')).json.hasGuilds])
  check('without Discord connected', [409, 'NOT_CONNECTED'], (({ status, json }) => [status, json?.code])(await http(N.cookie, 'POST', '/api/users/me/discord-communities')))
  check('without the scope: Discord has to be asked first', [409, 'NEEDS_SCOPE'], (({ status, json }) => [status, json?.code])(await http(O.cookie, 'POST', '/api/users/me/discord-communities')))
  const found = (await http(W.cookie, 'POST', '/api/users/me/discord-communities')).json
  check('the servers here that came from Discord servers you’re in, public or not; the rest counted', [['Garden Club', 'Kestrel Makers'], [false, true], 1], [found.communities.map((c) => c.name), found.communities.map((c) => c.public), found.elsewhere])
  check('…and whether you’re in each already', [false, false], found.communities.map((c) => c.member))
  check('nothing of Discord’s list is kept: looking wrote nothing about Wren', [0, 0], [(await query(`select count(*)::int as n from server_members where user_id = $1`, [W.id]))[0].n, (await query(`select count(*)::int as n from audit_log where actor_id = $1`, [W.id]).catch(() => [{ n: 0 }]))[0].n])

  // ------------------------------------------------------------ joining a server that isn't public, because you're in it on Discord
  const joined = (await http(W.cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)).json
  check('joining Garden Club, which isn’t public, from the list', [garden, true, false], [joined.serverId, !!joined.channelId, joined.alreadyMember])
  check('…as a member', 1, (await query(`select count(*)::int as n from server_members where server_id = $1 and user_id = $2`, [garden, W.id]))[0].n)
  check('joining again says so', true, (await http(W.cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)).json.alreadyMember)
  check('someone Discord doesn’t place in it can’t join that way', 403, (await http(O.cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)).status)
  check('nor a server that didn’t come from Discord they’re in', 403, (await http(W.cookie, 'POST', `/api/users/me/discord-communities/${makers.replace(/.$/, (c) => (c === '0' ? '1' : '0'))}/join`)).status)
  const again = (await http(W.cookie, 'POST', '/api/users/me/discord-communities')).json
  check('the list now says you’re in Garden Club', [true, false], [again.communities.find((c) => c.name === 'Garden Club').member, again.communities.find((c) => c.name === 'Kestrel Makers').member])

  // ------------------------------------------------------------ an account an Admin deactivated (0.10.0 F9, S58)
  // Ten accounts in Garden Club on Discord, each deactivated by an Admin and signed in again (the Reactivate page's
  // session), join at once: refused before Discord is asked, as an invite and a public server refuse them
  const benched = []
  for (let i = 0; i < 10; i++) {
    const u = await signUp(P, `x${i}`, `Benched ${i}`, { host: false })
    await connect(u, `x${i}`, 'identify,email,guilds.members.read,guilds'); mock.members[200].push(`x${i}`)
    check(`…an Admin deactivates benched ${i}`, 204, (await http(M.cookie, 'POST', `/api/instance/users/${u.id}/deactivate`, { forAbuse: false })).status)
    benched.push({ ...u, cookie: (await signIn(u.email)).cookie }); users.push(benched.at(-1))
  }
  // …and five active accounts in it on Discord join beside them, at once
  const active = []
  for (let i = 0; i < 5; i++) {
    const u = await signUp(P, `a${i}`, `Active ${i}`, { host: false }); users.push(u); active.push(u)
    await connect(u, `a${i}`, 'identify,email,guilds.members.read,guilds'); mock.members[200].push(`a${i}`)
  }
  mock.asked.length = 0
  const answers = await Promise.all([...benched, ...active].map((u) => http(u.cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)))
  check('10 accounts an Admin deactivated join through Discord at once: 10 × 403 DEACTIVATED_BY_ADMIN, in the invite’s words',
    Array(10).fill([403, 'DEACTIVATED_BY_ADMIN', 'An Admin deactivated your account. Only an Admin can bring it back.']),
    answers.slice(0, 10).map((r) => [r.status, r.json?.code, r.json?.message]))
  check('…none of them is a member, and Discord was never asked about them', [0, []],
    [(await query(`select count(*)::int as n from server_members where server_id = $1 and user_id = any($2)`, [garden, benched.map((u) => u.id)]))[0].n, mock.asked.filter((w) => w.startsWith('x'))])
  check('…and still deactivated', 10, (await query(`select count(*)::int as n from "user" where id = any($1) and deactivated_at is not null`, [benched.map((u) => u.id)]))[0].n)
  check('the five active accounts beside them joined', [[200, 200, 200, 200, 200], 5],
    [answers.slice(10).map((r) => r.status), (await query(`select count(*)::int as n from server_members where server_id = $1 and user_id = any($2)`, [garden, active.map((u) => u.id)]))[0].n])
  // Someone who deactivated their own account comes back by joining, as an invite brings them back
  const self = await signUp(P, 'self', 'Selma Self', { host: false }); users.push(self)
  await connect(self, 'self', 'identify,email,guilds.members.read,guilds'); mock.members[200].push('self')
  check('…a deactivation of one’s own', 200, (await http(self.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })).status)
  self.cookie = (await signIn(self.email)).cookie
  const selfJoin = await http(self.cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)
  check('a self-deactivated account joins through Discord, and is back', [200, 1, null],
    [selfJoin.status, (await query(`select count(*)::int as n from server_members where server_id = $1 and user_id = $2`, [garden, self.id]))[0].n,
      (await query(`select deactivated_at from "user" where id = $1`, [self.id]))[0].deactivated_at])
  check('…and reaches the rest of the API again', 200, (await http(self.cookie, 'GET', '/api/servers')).status)
  // One person joining in 8 tabs at the same moment (1.0.1): one join, the others told they're in already
  await query(`delete from server_members where server_id = $1 and user_id = $2`, [garden, active[0].id])
  const tabs = await Promise.all(Array.from({ length: 8 }, () => http(active[0].cookie, 'POST', `/api/users/me/discord-communities/${garden}/join`)))
  check('joining in 8 tabs at once: every tab lands, one of them joined', [8, 1], [tabs.filter((r) => r.status === 200).length, tabs.filter((r) => r.json?.alreadyMember === false).length])
} finally {
  server.close()
  await query(`update instance_settings set public_servers = $1 where id = 1`, [before.public_servers])
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u)
}
await finish()
