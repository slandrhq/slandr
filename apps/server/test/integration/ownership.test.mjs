// Who may own servers (Users none, Hosts and Admins up to their slots, only
// the Creator without limit), invites that make Hosts, and ownership
// transfer (4.4).
import crypto from 'node:crypto'
import {
  check, finish, http, cookieOf, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, query, sleep,
  fixtureInvite, deleteInvite, PASSWORD, T, setRank, checkAnswer } from './helpers.mjs'

const P = 'it-own'
await cleanupLeftovers(P)

const created = []
const register = async (tag, inviteCode) => {
  const email = `${P}-${tag}-${T}@test.local`
  // Accepting the instance's front page (0.7.2), as helpers.mjs's signUp does: needed once it's written, harmless before
  const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: `Own ${tag}`, inviteCode, acceptAbout: true }, await checkAnswer('sign-up'))
  if (res.status === 200) created.push({ id: res.json.user.id, email, cookie: cookieOf(res) })
  return { status: res.status, id: res.json?.user?.id, email, name: `Own ${tag}`, cookie: cookieOf(res) }
}
// The seeded role an account holds ('admin', 'host', 'user'), or 'creator'.
const roleOf = async (id) => (await query(`select case when u.role = 'creator' then 'creator' else coalesce(r.builtin, 'user') end as rank from "user" u left join instance_roles r on r.id = u.instance_role_id where u.id = $1`, [id]))[0]?.rank
const newServer = (who, name = 'Owned') => http(who.cookie, 'POST', '/api/servers', { name })
const [{ default_server_slots: originalDefault }] = await query(`select default_server_slots from instance_settings`)

try {
  // ------------------------------------------------------------ ranks and slots
  const plain = await fixtureInvite()
  const U = await register('user', plain.code)
  await deleteInvite(plain.id)
  check('plain invite: a User', 'user', await roleOf(U.id))
  check('User: ownership', { role: 'User', limit: 0, owned: 0 }, (await http(U.cookie, 'GET', '/api/users/me/ownership')).json)
  const denied = await newServer(U)
  // bit: instance OWN_SERVERS refused
  check("User can't create a server", [403, true], [denied.status, /Your role can't own servers/.test(denied.json?.message ?? '')])

  const hostInvite = await fixtureInvite({ grantsHost: true })
  const H = await register('host', hostInvite.code)
  await deleteInvite(hostInvite.id)
  check('host invite from the Creator: a Host', 'host', await roleOf(H.id))
  await query(`update instance_settings set default_server_slots = 1`)
  check('Host: default slots', { role: 'Host', limit: 1, owned: 0 }, (await http(H.cookie, 'GET', '/api/users/me/ownership')).json)
  const first = await newServer(H, 'Host One')
  // bit: instance OWN_SERVERS granted
  check('Host creates within slots', 201, first.status)
  const second = await newServer(H, 'Host Two')
  check('Host out of slots', [403, true], [second.status, /all 1 of your server slots/.test(second.json?.message ?? '')])
  await query(`update instance_settings set default_server_slots = 3`)
  check('raising the default frees a slot', 201, (await newServer(H, 'Host Two')).status)
  await query(`update "user" set server_slots = 2 where id = $1`, [H.id])
  check('personal slots override the default', 403, (await newServer(H, 'Host Three')).status)

  // Two at once can't both take the last slot.
  await query(`update "user" set server_slots = 3 where id = $1`, [H.id])
  const race = await Promise.all([1, 2, 3].map((i) => newServer(H, `Race ${i}`)))
  check('racing creates: one gets the last slot', 1, race.filter((r) => r.status === 201).length)
  check('owns exactly its slots', 3, Number((await query(`select count(*) from servers where owner_id = $1`, [H.id]))[0].count))

  // A host invite from someone who's no longer an Admin makes a User.
  const A = await signUp(P, 'admin')
  created.push(A)
  // Admins host servers like Hosts: the instance default, or their own number.
  await setRank(A.id, 'admin'); await query(`update "user" set server_slots = null where id = $1`, [A.id])
  // bit: instance UNLIMITED_SERVERS refused
  check('Admin: the instance default, not unlimited', 3, (await http(A.cookie, 'GET', '/api/users/me/ownership')).json.limit)
  await query(`update "user" set server_slots = 5 where id = $1`, [A.id])
  check('Admin: their own number', 5, (await http(A.cookie, 'GET', '/api/users/me/ownership')).json.limit)
  const adminInvite = await http(A.cookie, 'POST', '/api/instance/invites', { grantsHost: true, maxUses: 2 })
  check('Admin makes a host invite', [201, true], [adminInvite.status, adminInvite.json?.invite?.grantsHost])
  check('preview says so', true, (await http(null, 'GET', `/api/invites/${adminInvite.json.invite.code}`)).json?.invite?.grantsHost)
  const viaAdmin = await register('viaadmin', adminInvite.json.invite.code)
  // bit: instance HOST_INVITES granted
  check("Admin's host invite: a Host", 'host', await roleOf(viaAdmin.id))
  await setRank(A.id, 'user')
  const afterDemotion = await register('demoted', adminInvite.json.invite.code)
  // bit: instance HOST_INVITES refused
  check('invite from a demoted Admin: a User', 'user', await roleOf(afterDemotion.id))

  // Only Admins can make host invites, of either kind.
  const hostServer = first.json.server
  check('Host cannot make a server host invite', 403,
    (await http(H.cookie, 'POST', `/api/servers/${hostServer.id}/invites`, { grantsHost: true })).status)
  check('an existing account opening a host invite stays as it is', 'user', await roleOf(U.id))

  // ------------------------------------------------------------ transfer
  const base = `/api/servers/${hostServer.id}/transfer`
  await joinByInvite(H, hostServer.id, U, viaAdmin)
  const cand = (await http(H.cookie, 'GET', `${base}/candidates`)).json.candidates
  const byId = Object.fromEntries(cand.map((c) => [c.id, c]))
  check('candidates: User not eligible', [false, "Users can't own servers"], [byId[U.id].eligible, byId[U.id].reason])
  check('candidates: Host with a free slot eligible', true, byId[viaAdmin.id].eligible)
  check('member cannot see candidates', 403, (await http(U.cookie, 'GET', `${base}/candidates`)).status)
  // Someone not in the server is answered as for a server that doesn't exist (0.10.0 F9a, S114 and S116: requireOwner's
  // 403, and accept's "Not found", told a real server's id from a made-up one)
  const answer = async (method, path) => { const r = await http(afterDemotion.cookie, method, path); return `${r.status} ${JSON.stringify(r.json)}` }
  const nowhere = `/api/servers/${crypto.randomUUID()}/transfer`
  check('…nor can someone not in the server, who is told what a made-up server tells them', [await answer('GET', `${nowhere}/candidates`), await answer('POST', `${nowhere}/accept`), true],
    [await answer('GET', `${base}/candidates`), await answer('POST', `${base}/accept`), (await answer('GET', `${base}/candidates`)).startsWith('404 ')])

  const ask = (body) => http(H.cookie, 'POST', base, body)
  const phrase = `I relinquish the server unto ${viaAdmin.name}`
  check('to a User', 403, (await ask({ toUserId: U.id, phrase: `I relinquish the server unto ${U.name}`, password: PASSWORD })).status)
  check('wrong phrase', 400, (await ask({ toUserId: viaAdmin.id, phrase: 'I give up', password: PASSWORD })).status)
  check('wrong password', 403, (await ask({ toUserId: viaAdmin.id, phrase, password: 'not-my-password' })).status)
  check('member cannot ask', 403, (await http(U.cookie, 'POST', base, { toUserId: viaAdmin.id, phrase, password: PASSWORD })).status)

  const hs = await connect(H), rs = await connect(viaAdmin)
  const heard = { h: [], r: [] }
  hs.on('transfer:updated', (e) => heard.h.push(e.transfer.status))
  rs.on('transfer:updated', (e) => heard.r.push(e.transfer.status))
  await sleep(200)

  const loose = `  i   RELINQUISH the server unto ${viaAdmin.name.toUpperCase()}  `
  const asked = await ask({ toUserId: viaAdmin.id, phrase: loose, password: PASSWORD })
  check('asked (phrase ignores case and spaces)', [201, 'pending'], [asked.status, asked.json?.transfer?.status])
  check('only one pending', 409, (await ask({ toUserId: viaAdmin.id, phrase, password: PASSWORD })).status)
  check('recipient sees it', [hostServer.id], (await http(viaAdmin.cookie, 'GET', '/api/users/me/transfers')).json.transfers.map((t) => t.server.id))
  check('others do not', null, (await http(U.cookie, 'GET', base)).json.transfer)
  check('cancel', 204, (await http(H.cookie, 'DELETE', base)).status)
  check('someone else cannot accept', 404, (await http(U.cookie, 'POST', `${base}/accept`)).status)

  await ask({ toUserId: viaAdmin.id, phrase, password: PASSWORD })
  check('decline', 204, (await http(viaAdmin.cookie, 'POST', `${base}/decline`)).status)

  // An expired request can't be accepted, and doesn't block a new one.
  await ask({ toUserId: viaAdmin.id, phrase, password: PASSWORD })
  await query(`update ownership_transfers set expires_at = now() - interval '1 minute' where server_id = $1 and status = 'pending'`, [hostServer.id])
  check('expired: cannot accept', 410, (await http(viaAdmin.cookie, 'POST', `${base}/accept`)).status)
  check('expired: a new request is fine', 201, (await ask({ toUserId: viaAdmin.id, phrase, password: PASSWORD })).status)

  const accepted = await http(viaAdmin.cookie, 'POST', `${base}/accept`)
  check('accept', [200, viaAdmin.id], [accepted.status, accepted.json?.server?.ownerId])
  await sleep(300)
  check('both heard every step', true,
    ['pending', 'cancelled', 'declined', 'accepted'].every((s) => heard.h.includes(s) && heard.r.includes(s)))
  const oldOwner = (await http(viaAdmin.cookie, 'GET', `/api/servers/${hostServer.id}/members`)).json.members.find((m) => m.id === H.id)
  check('old Principal is now a Provost', [false, 'Provost'], [oldOwner.isOwner, oldOwner.role?.name])
  check('new Master used a slot', 1, (await http(viaAdmin.cookie, 'GET', '/api/users/me/ownership')).json.owned)
  const lastKept = async () => (await query(`select details->>'kept' as kept from audit_log where server_id = $1 and action = 'server.transfer' order by created_at desc limit 1`, [hostServer.id]))[0]?.kept
  check('…asked with no keepRoleId, it kept the Provost (by its mark), and the audit entry names it', [false, 'Provost', 'Provost'],
    [...(await query(`select keep_none, keep_role_name from ownership_transfers where server_id = $1 and status = 'accepted' order by resolved_at desc limit 1`, [hostServer.id])).map((r) => [r.keep_none, r.keep_role_name])[0], await lastKept()])

  // ------------------------------------------------------------ the role you keep (0.9.21, P1c)
  // viaAdmin (now its Principal) hands it back to H, choosing what they keep
  const back = (body) => http(viaAdmin.cookie, 'POST', base, { toUserId: H.id, phrase: `I relinquish the server unto ${H.name}`, password: PASSWORD, ...body })
  const rolesHeld = async (userId) => (await query(`select r.name from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = $1 and mr.server_id = $2 and r.position > 0 order by r.name`, [userId, hostServer.id])).map((r) => r.name)
  const serverRoles = (await http(viaAdmin.cookie, 'GET', `/api/servers/${hostServer.id}/roles`)).json.roles
  const everyone = serverRoles.find((r) => r.isEveryone)
  const coach = (await http(viaAdmin.cookie, 'POST', `/api/servers/${hostServer.id}/roles`, { name: 'Coach', color: '#c2410c' })).json.role
  const [{ id: othersRole }] = await query(`select r.id from roles r join servers s on s.id = r.server_id where s.owner_id = $1 and s.id <> $2 and r.position > 0 limit 1`, [H.id, hostServer.id])
  check('a role that isn\'t one of the server\'s: refused (no such role; @everyone; another server\'s; not an id)', [400, 400, 400, 400], [
    (await back({ keepRoleId: crypto.randomUUID() })).status, (await back({ keepRoleId: everyone.id })).status, (await back({ keepRoleId: othersRole })).status, (await back({ keepRoleId: 'coach' })).status])
  const chose = await back({ keepRoleId: coach.id })
  check('asked keeping Coach: the request says so, to both', [201, { kind: 'role', name: 'Coach' }, { kind: 'role', name: 'Coach' }], [chose.status,
    (({ kind, role }) => ({ kind, name: role?.name }))(chose.json.transfer.keep),
    (({ kind, role }) => ({ kind, name: role?.name }))((await http(H.cookie, 'GET', '/api/users/me/transfers')).json.transfers.find((x) => x.server.id === hostServer.id).keep)])
  check('…a rename shows as it is now', 'Coaches', (await http(viaAdmin.cookie, 'PATCH', `/api/servers/${hostServer.id}/roles/${coach.id}`, { name: 'Coaches' })).status < 300
    ? (await http(viaAdmin.cookie, 'GET', base)).json.transfer.keep.role.name : 'rename failed')
  // The role made Administrator while it waits: the recipient's Review is told (NIT 2, round 2)
  await http(viaAdmin.cookie, 'PATCH', `/api/servers/${hostServer.id}/roles/${coach.id}`, { permissions: String(1n << 15n) })
  check('…a kept role holding Administrator says so to the recipient', true, (await http(H.cookie, 'GET', '/api/users/me/transfers')).json.transfers.find((x) => x.server.id === hostServer.id)?.keep?.role?.administrator)
  await http(viaAdmin.cookie, 'PATCH', `/api/servers/${hostServer.id}/roles/${coach.id}`, { permissions: '0' })
  check('cancelled', 204, (await http(viaAdmin.cookie, 'DELETE', base)).status)

  // None: accepted, the old Principal has no role there
  const outcome = []
  const vs = await connect(viaAdmin)
  vs.on('transfer:updated', (e) => outcome.push(e.transfer))
  await sleep(200)
  // The owner holds roles of their own first (one with Administrator): None takes them all away (SHOULD 1, round 2)
  const admins = (await http(viaAdmin.cookie, 'POST', `/api/servers/${hostServer.id}/roles`, { name: 'Admins', permissions: String(1n << 15n) })).json.role
  for (const r of [admins, coach]) await http(viaAdmin.cookie, 'PUT', `/api/servers/${hostServer.id}/roles/${r.id}/members/${viaAdmin.id}`)
  check('the owner holds Admins and Coaches', ['Admins', 'Coaches'], await rolesHeld(viaAdmin.id))
  check('asked keeping none', [201, 'none', null], await back({ keepRoleId: 'none' }).then((r) => [r.status, r.json.transfer.keep.kind, r.json.transfer.keep.role]))
  check('accepted', 200, (await http(H.cookie, 'POST', `${base}/accept`)).status)
  await sleep(300)
  check('…the old Principal steps back entirely: no role there, the ones they held gone too', [], await rolesHeld(viaAdmin.id))
  check('…named in the audit entry', ['Admins', 'Coaches'], (await query(`select details->'removed' as removed from audit_log where server_id = $1 and action = 'server.transfer' order by created_at desc limit 1`, [hostServer.id]))[0]?.removed?.sort())
  check('…the outcome they heard says none', 'none', outcome.find((x) => x.status === 'accepted')?.keep?.kind)
  check('…the audit entry: kept null', null, await lastKept())

  // A role deleted meanwhile: H (its Principal again) asks keeping Coaches, someone deletes it, then it's accepted
  outcome.length = 0
  const again = await http(H.cookie, 'POST', base, { toUserId: viaAdmin.id, phrase, password: PASSWORD, keepRoleId: coach.id })
  check('asked keeping Coaches', [201, 'Coaches'], [again.status, again.json?.transfer?.keep?.role?.name])
  const hs2 = await connect(H)
  const heardH = []
  hs2.on('transfer:updated', (e) => heardH.push(e.transfer))
  await sleep(200)
  check('the role is deleted before it\'s accepted', 204, (await http(H.cookie, 'DELETE', `/api/servers/${hostServer.id}/roles/${coach.id}`)).status)
  check('…the pending request now says it\'s gone, still naming it', { kind: 'gone', name: 'Coaches' },
    (({ kind, role }) => ({ kind, name: role?.name }))((await http(H.cookie, 'GET', base)).json.transfer.keep))
  const hBefore = await rolesHeld(H.id)
  check('accepted anyway', 200, (await http(viaAdmin.cookie, 'POST', `${base}/accept`)).status)
  await sleep(300)
  check('…the old Principal ends with no role (the Provost they held from the first transfer goes too)', [['Provost'], []], [hBefore, await rolesHeld(H.id)])
  check('…and the notice says the role they chose was deleted', { kind: 'gone', name: 'Coaches' },
    (({ kind, role }) => ({ kind, name: role?.name }))(heardH.find((x) => x.status === 'accepted')?.keep ?? {}))
  vs.disconnect(); hs2.disconnect()
  hs.disconnect(); rs.disconnect()

  for (const s of (await http(H.cookie, 'GET', '/api/servers')).json.servers) {
    const owner = s.ownerId === H.id ? H : viaAdmin
    await http(owner.cookie, 'DELETE', `/api/servers/${s.id}`)
  }
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  await query(`update instance_settings set default_server_slots = $1`, [originalDefault])
  for (const u of created) {
    const s = await signIn(u.email)
    for (const srv of (await http(s.cookie, 'GET', '/api/servers')).json?.servers ?? []) {
      if (srv.ownerId === s.id) await http(s.cookie, 'DELETE', `/api/servers/${srv.id}`)
    }
    await deleteAccount(s)
  }
}
await finish()
