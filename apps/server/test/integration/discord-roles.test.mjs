// 0.9.10: roles that follow people from Discord. A server moved from
// Discord keeps the Discord server's id and each role's; someone who
// signed in with Discord (a stand-in here, as in discord-import) gets the
// matching roles when they join, and can check again from Security.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, setRank, joinByInvite, sleep, envVar, REPO } from './helpers.mjs'

const { symmetricEncrypt } = createRequire(`${REPO}/apps/server/package.json`)('better-auth/crypto')
const P = 'it-droles'
await cleanupLeftovers(P)
const users = [], made = []
const PORT = 4459
const OK = `test:${PORT}:ok`
const mock = { members: { 100: { ok: ['201', '203'] } }, calls: 0 }
const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  mock.calls++
  const m = /^\/api\/users\/@me\/guilds\/(\d+)\/member$/.exec(url.pathname)
  if (!m) return json({ message: '404' }, 404)
  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ')) return json({ message: '401: Unauthorized', code: 0 }, 401)
  const who = auth.slice(7).split(':')[2]
  const guild = mock.members[m[1]]
  if (!guild || !guild[who]) return json({ message: 'Unknown Guild', code: 10004 }, 404)
  return json({ roles: guild[who], nick: null, joined_at: '2021-04-01T00:00:00Z', user: { id: '1' } })
})
await new Promise((r) => server.listen(PORT, r))
const secret = envVar('BETTER_AUTH_SECRET')
/** A connected Discord account, as a sign-in would leave it: the token encrypted with the instance's secret. */
const connect = async (u, token, scope = 'identify,email,guilds.members.read') => {
  const encrypted = await symmetricEncrypt({ key: secret, data: token })
  await query(`insert into account (id, account_id, provider_id, user_id, access_token, scope, access_token_expires_at, created_at, updated_at) values ($1, $2, 'discord', $3, $4, $5, now() + interval '1 day', now(), now())`, [`${P}-${u.id}`, `d-${u.id}`, u.id, encrypted, scope])
}

try {
  const M = await signUp(P, 'm', 'Mara Master')
  const W = await signUp(P, 'w', 'Wren Woodshop', { host: false })   // in Kestrel Makers on Discord, with two roles
  const O = await signUp(P, 'o', 'Olu Outsider', { host: false })    // not in it on Discord
  const N = await signUp(P, 'n', 'Nia NoDiscord', { host: false })   // never connected Discord
  const S = await signUp(P, 's', 'Sol Stale', { host: false })       // connected before 0.9.10: no scope
  users.push(M, W, O, N, S)
  await setRank(M.id, 'admin')
  const serverId = (await http(M.cookie, 'POST', '/api/servers', { name: 'Kestrel Makers' })).json.server.id
  made.push(serverId)
  // As the import leaves it: the Discord server's id on the server, each role's on the role.
  await query(`update servers set discord_guild_id = '100' where id = $1`, [serverId])
  const mkRole = async (name, discordId) => { const r = (await http(M.cookie, 'POST', `/api/servers/${serverId}/roles`, { name, permissions: '3' })).json.role; await query(`update roles set discord_role_id = $2 where id = $1`, [r.id, discordId]); return r }
  const wood = await mkRole('Woodshop', '201'), metal = await mkRole('Metal', '202'), vol = await mkRole('Volunteer', '203')
  await connect(W, OK)
  await connect(O, `test:${PORT}:olu`)   // a token of their own: the stand-in knows no such member
  await connect(S, OK, 'identify,email')
  const rolesOf = async (u) => (await query(`select r.name from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = $1 and mr.server_id = $2 and r.position > 0 order by r.name`, [u.id, serverId])).map((r) => r.name)
  const lookOf = async (u) => (await query(`select discord_roles from server_members where user_id = $1 and server_id = $2`, [u.id, serverId]))[0]?.discord_roles ?? null

  // ------------------------------------------------------------ joining grants what matches
  check('Security knows Discord is connected, and that the instance has an imported server', [true, true, true, []], (({ connected, hasScope, imported, servers }) => [connected, hasScope, imported, servers])((await http(W.cookie, 'GET', '/api/users/me/discord-roles'))?.json))
  await joinByInvite(M, serverId, W)
  for (let i = 0; i < 20 && (await rolesOf(W)).length < 2; i++) await sleep(250)
  check('joining a server that moved from Discord grants the roles held there, by Discord id', ['Volunteer', 'Woodshop'], await rolesOf(W))
  check('…and the look is kept for the welcome page', ['granted', ['Woodshop', 'Volunteer'].sort()], (({ state, roles }) => [state, roles.sort()])(await lookOf(W)))
  const band = (await http(W.cookie, 'GET', `/api/servers/${serverId}/discord-roles`)).json
  check('the welcome page’s band', [true, true, 'granted'], [band.imported, band.connected, band.look?.state])
  check('Metal wasn’t held there, so it wasn’t given', false, (await rolesOf(W)).includes('Metal'))

  await joinByInvite(M, serverId, O)
  for (let i = 0; i < 12 && !(await lookOf(O)); i++) await sleep(250)
  check('someone not in it on Discord: no roles, and the look says so', [[], 'not-member'], [await rolesOf(O), (await lookOf(O))?.state])
  await joinByInvite(M, serverId, N)
  await sleep(600)
  check('someone who never connected Discord: nothing looked at, nothing kept', [[], null], [await rolesOf(N), await lookOf(N)])
  check('…and the band says Discord isn’t connected', [true, false, null], (({ imported, connected, look }) => [imported, connected, look])((await http(N.cookie, 'GET', `/api/servers/${serverId}/discord-roles`)).json))
  await joinByInvite(M, serverId, S)
  for (let i = 0; i < 12 && !(await lookOf(S)); i++) await sleep(250)
  check('connected before the scope existed: Discord isn’t asked, and Security says to connect again', ['needs-scope', false], [(await lookOf(S))?.state, (await http(S.cookie, 'GET', '/api/users/me/discord-roles')).json.hasScope])

  // ------------------------------------------------------------ checking again
  check('checking again without Discord connected', 409, (await http(N.cookie, 'POST', '/api/users/me/discord-roles')).status)
  mock.members[100].ok = ['201', '202', '203']   // promoted on Discord since
  const again = (await http(W.cookie, 'POST', '/api/users/me/discord-roles')).json
  check('Check my Discord roles again: the new role comes over, and the answer names it', [['Metal', 'Volunteer', 'Woodshop'], [{ serverId, name: 'Kestrel Makers', roles: ['Woodshop', 'Metal', 'Volunteer'].sort() }]],
    [await rolesOf(W), again.granted?.map((g) => ({ ...g, roles: g.roles.sort() }))])
  check('…and the look moved on', 3, (await lookOf(W)).roles.length)
  const before = mock.calls
  const nothing = (await http(W.cookie, 'POST', '/api/users/me/discord-roles')).json
  check('nothing new: Discord was asked once, nothing was granted', [1, []], [mock.calls - before, nothing.granted])
  // A role taken away on Discord isn't taken away here: roles are only ever granted.
  mock.members[100].ok = ['201']
  await http(W.cookie, 'POST', '/api/users/me/discord-roles')
  check('a role lost on Discord stays here', ['Metal', 'Volunteer', 'Woodshop'], await rolesOf(W))
  check('the Discord ids never show in the API', false, JSON.stringify((await http(W.cookie, 'GET', `/api/servers/${serverId}/roles`)).json).includes('"201"'))
  check('the stand-in was only ever asked about this person’s own membership', true, mock.calls > 0)

  // ------------------------------------------------------------ a deactivated account is given nothing (0.10.0 F9)
  // Ten members not in it on Discord when they joined; each deactivated by an Admin and signed in again. Then they hold
  // Woodshop on Discord and all ten ask again at once (the sign-in hook and every join go through the same look)
  const quiet = []
  for (let i = 0; i < 10; i++) {
    const u = await signUp(P, `q${i}`, `Quiet ${i}`, { host: false })
    await connect(u, `test:${PORT}:q${i}`)
    quiet.push(u)
  }
  await joinByInvite(M, serverId, ...quiet)
  for (let i = 0; i < 20 && (await Promise.all(quiet.map(lookOf))).some((l) => !l); i++) await sleep(250)
  for (const u of quiet) {
    await http(M.cookie, 'POST', `/api/instance/users/${u.id}/deactivate`, {})
    u.cookie = (await signIn(u.email)).cookie
    users.push(u)
    mock.members[100][`q${u.email.match(/-q(\d)-/)[1]}`] = ['201']
  }
  const looksBefore = await Promise.all(quiet.map(lookOf))
  const callsBefore = mock.calls
  const asked = await Promise.all(quiet.map((u) => http(u.cookie, 'POST', '/api/users/me/discord-roles')))
  check('10 accounts an Admin deactivated check their Discord roles again at once: 200 with nothing granted', Array(10).fill([200, []]), asked.map((r) => [r.status, r.json?.granted]))
  check('…no role given, no look written, and Discord never asked', [Array(10).fill([]), looksBefore, 0],
    [await Promise.all(quiet.map(rolesOf)), await Promise.all(quiet.map(lookOf)), mock.calls - callsBefore])
  // An Admin restores one: it checks again and gets what Discord says
  check('…restored by an Admin', 204, (await http(M.cookie, 'POST', `/api/instance/users/${quiet[0].id}/restore`)).status)
  const back = await http(quiet[0].cookie, 'POST', '/api/users/me/discord-roles')
  check('…then it checks again and gets Woodshop', [200, ['Woodshop']], [back.status, await rolesOf(quiet[0])])
  void wood; void metal; void vol
} finally {
  server.close()
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u)
}
await finish()
