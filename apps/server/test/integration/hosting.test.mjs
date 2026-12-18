// 0.9.20, how the Host role spreads: the four ways (each off until an Admin turns it on) and their limits, Instance
// admin → Hosting's permissions (Manage access changes the ways, Manage users answers requests, either opens it), Ask to
// host (one open request, the note's length, approve and decline with a reply, the wait after a decline, withdrawing),
// Hosts invite Hosts (the monthly number, one person an invite, counted when made and given back when it lapses or is
// revoked unused, one generation only), a host invite making an existing User a Host (a Host's and an Admin's), Earned
// automatically (turning it on makes those who meet it Hosts at once, the daily check through its test hook, the check
// when someone makes a server), New accounts start as Hosts (and the Users already here), how each Host was made on
// Users and the chain, taking Host away (they keep it, or become Users too) and its Undo, and the Hosting audit entries.
// After the review (0137): Undo puts back only the role written with the take; who can ask (anyone, or people who meet
// conditions); an open request closes when they become a Host another way; old host invites reach new accounts only;
// an unused host invite whose server is deleted is given back; Earned's count is of grants in force.
// The instance's settings are put back as they were; anything made of the instance's own Users is put back too.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, fixtureInvite, deleteInvite, randomCode, PASSWORD, cookieOf, T, takeOverEmail, restoreEmail, emailOn, waitForMail, checkAnswer } from './helpers.mjs'

const P = 'it-host'
await cleanupLeftovers(P)
const users = [], sockets = [], roles = [], servers = []
const I = { MANAGE_USERS: 1 << 0, OWN_SERVERS: 1 << 6, MANAGE_ACCESS: 1 << 9 }
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const [saved] = await query(`select hosting, default_server_slots from instance_settings where id = 1`)
const roleId = async (builtin) => (await query(`select id from instance_roles where builtin = $1`, [builtin]))[0].id
const HOST = await roleId('host'), USER = await roleId('user')
const rankOf = async (u) => (await query(`select instance_role_id from "user" where id = $1`, [u.id]))[0].instance_role_id
const grantOf = async (u) => (await query(`select how, by_id, by_host_invite, ended_at, ended_chain from host_grants where user_id = $1`, [u.id]))[0] ?? null
const ago = (days) => new Date(Date.now() - days * 86_400_000)
// The instance's own Users before this suite, so whatever a way does to them can be put back
const othersBefore = (await query(`select id from "user" where role = 'member' and (instance_role_id is null or instance_role_id = $1) and email not like 'it-%@test.local'`, [USER])).map((r) => r.id)

/** A Host's host invite, as if made this month (straight in the database: the month's two may be used already) */
async function plantHostInvite(owner, serverId) {
  const [inv] = await query(`insert into invites (code, server_id, created_by_id, max_uses, grants_host, expires_at) values ($1, $2, $3, 1, true, now() + interval '1 hour') returning id, code`, [randomCode(), serverId, owner.id])
  await query(`insert into host_invite_counts (user_id, invite_id) values ($1, $2)`, [owner.id, inv.id])
  return inv
}
/** Sign up with an invite code of our own (signUp's is a fixture) */
async function signUpWith(code, tag, name) {
  const email = `${P}-${process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''}${tag}-${T}@test.local`
  const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name, inviteCode: code, acceptAbout: true }, await checkAnswer('sign-up'))
  const u = { id: res.json?.user?.id, email, name, cookie: cookieOf(res), status: res.status }
  if (u.id) users.push(u)
  return u
}

// People are told by email when the instance sends email: through Mailpit, the settings put back after
const mailBefore = await takeOverEmail()
try {
  await emailOn(`Slandr <hosting-${T}@test.local>`)
  await query(`update instance_settings set hosting = '{}'::jsonb, default_server_slots = greatest(default_server_slots, 1) where id = 1`)

  // ------------------------------------------------------------ the people
  // Eric: an Admin (every admin permission, Make host invites). Bram: Manage users only. Ana: Manage access only.
  // Aiko: a Host (an Admin's invite). Wes, Lena, Gus, Rafe: Users.
  const E = await signUp(P, 'eric', 'Eric Admin'), B = await signUp(P, 'bram', 'Bram Answers', { host: false }), An = await signUp(P, 'ana', 'Ana Access', { host: false })
  const A = await signUp(P, 'aiko', 'Aiko Host'), W = await signUp(P, 'wes', 'Wes User', { host: false }), L = await signUp(P, 'lena', 'Lena User', { host: false })
  const G = await signUp(P, 'gus', 'Gus User', { host: false }), R = await signUp(P, 'rafe', 'Rafe User', { host: false })
  users.push(E, B, An, A, W, L, G, R)
  await setRank(E.id, 'admin')
  const usersRole = (await http(E.cookie, 'POST', '/api/instance/roles', { name: `Host P ${T}`, permissions: I.MANAGE_USERS })).json.role
  const accessRole = (await http(E.cookie, 'POST', '/api/instance/roles', { name: `Host A ${T}`, permissions: I.MANAGE_ACCESS })).json.role
  roles.push(usersRole.id, accessRole.id)
  await query(`update "user" set instance_role_id = $2 where id = $1`, [B.id, usersRole.id])
  await query(`update "user" set instance_role_id = $2 where id = $1`, [An.id, accessRole.id])
  check('a Host signed up by an Admin’s host invite is written down so', { how: 'invite', by_host_invite: false }, await grantOf(A).then((g) => g && { how: g.how, by_host_invite: g.by_host_invite }))

  // ------------------------------------------------------------ who opens Hosting
  check('signed out: none of it', [401, 401, 401, 401],
    await Promise.all([['GET', '/api/instance/hosting'], ['PUT', '/api/instance/hosting', {}], ['GET', '/api/users/me/hosting'], ['POST', '/api/users/me/hosting/request', {}]].map(([m, p, b]) => http(null, m, p, b).then((r) => r.status))))
  check('a User or a Host: Hosting is closed to them', [403, 403, 403], [(await http(W.cookie, 'GET', '/api/instance/hosting')).status, (await http(A.cookie, 'GET', '/api/instance/hosting')).status, (await http(W.cookie, 'GET', '/api/instance/hosting/requests')).status])
  let r = await http(E.cookie, 'GET', '/api/instance/hosting')
  check('an Admin: every way off the day it ships', [200, false, false, false, false, true, true], [r.status, r.json.settings.ask.on, r.json.settings.invite.on, r.json.settings.earned.on, r.json.settings.everyone.on, r.json.canChangeWays, r.json.canAnswer])
  check('the defaults: a 30-day wait, 2 host invites a month, one generation only, five conditions (60, 90, 30 days)', [30, 2, true, 60, 90, 30],
    [r.json.settings.ask.waitDays, r.json.settings.invite.perMonth, r.json.settings.invite.oneGeneration, r.json.settings.earned.conditions.age.days, r.json.settings.earned.conditions.clean.days, r.json.settings.earned.conditions.member.days])
  check('who can ask: anyone by default, with its own lighter conditions kept for when it isn’t', ['anyone', 7, false], [r.json.settings.ask.who, r.json.settings.ask.conditions.age.days, r.json.settings.ask.conditions.twoStep.on])
  check('Manage users alone opens it, answering only', [200, false, true], await http(B.cookie, 'GET', '/api/instance/hosting').then((x) => [x.status, x.json.canChangeWays, x.json.canAnswer]))
  check('Manage access alone opens it, changing the ways only', [200, true, false], await http(An.cookie, 'GET', '/api/instance/hosting').then((x) => [x.status, x.json.canChangeWays, x.json.canAnswer]))
  // bit: instance MANAGE_ACCESS refused
  check('only Manage access changes the ways', [403, 403], [(await http(B.cookie, 'PUT', '/api/instance/hosting', { ask: { on: true } })).status, (await http(W.cookie, 'PUT', '/api/instance/hosting', { ask: { on: true } })).status])
  check('the limits are checked', [400, 400, 400], [
    (await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { waitDays: 400 } })).status,
    (await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { perMonth: 0 } })).status,
    (await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { conditions: { age: { on: true, days: 0 } } } })).status])

  // ------------------------------------------------------------ Ask to host
  r = await http(W.cookie, 'GET', '/api/users/me/hosting')
  check('with Ask off, a User may not ask', [200, 'user', false, false], [r.status, r.json.rank, r.json.ways.ask, r.json.canAsk])
  check('…and asking is refused', [403, 'ASK_OFF'], await http(W.cookie, 'POST', '/api/users/me/hosting/request', { note: 'hi' }).then((x) => [x.status, x.json.code]))

  const sE = await connect(E), sB = await connect(B), sW = await connect(W)
  sockets.push(sE, sB, sW)
  const heard = { E: [], B: [], W: [] }
  sE.on('hosting:changed', (m) => heard.E.push(m.open)); sB.on('hosting:changed', (m) => heard.B.push(m.open))
  sW.on('hosting:mine', () => heard.W.push('mine'))

  r = await http(An.cookie, 'PUT', '/api/instance/hosting', { ask: { on: true } })
  // bit: instance MANAGE_ACCESS granted
  check('Manage access turns Ask on', [200, true], [r.status, r.json.settings.ask.on])
  check('a way changed is in the audit log, under Hosting', [{ category: 'hosting', way: 'ask', turned: 'on' }],
    (await query(`select category, details from audit_log where actor_id = $1 and action = 'hosting.way'`, [An.id])).map((x) => ({ category: x.category, way: x.details.way, turned: x.details.turned })))

  check('a note is 300 characters at most', 400, (await http(W.cookie, 'POST', '/api/users/me/hosting/request', { note: 'x'.repeat(301) })).status)
  const NOTE = 'I run a homelab group of about 40 people on Discord and want to move us here.'
  r = await http(W.cookie, 'POST', '/api/users/me/hosting/request', { note: NOTE })
  check('Wes asks, with a note', [201, 'open', NOTE, false], [r.status, r.json.hosting.request.status, r.json.hosting.request.note, r.json.hosting.canAsk])
  check('one open request a person', [409, 'ALREADY_ASKED'], await http(W.cookie, 'POST', '/api/users/me/hosting/request', { note: 'again' }).then((x) => [x.status, x.json.code]))
  check('a Host can’t ask', [409, 'NOT_A_USER'], await http(A.cookie, 'POST', '/api/users/me/hosting/request', {}).then((x) => [x.status, x.json.code]))
  await until(() => heard.E.length && heard.B.length)
  check('whoever answers or sees requests hears the count (Manage users and Manage access)', [true, true], [heard.E.at(-1) >= 1, heard.B.at(-1) >= 1])
  r = await http(B.cookie, 'GET', '/api/instance/hosting/requests')
  const wesReq = r.json.open.find((x) => x.user.id === W.id)
  check('the queue: Wes’s request with his note and the facts Earned would check', [NOTE, true, ['age', 'clean', 'member', 'twoStep'].every((k) => wesReq.facts.conditions.some((c) => c.key === k)), 0],
    [wesReq.note, !!wesReq, true, wesReq.facts.servers])
  check('the queue is oldest first', true, r.json.open.every((x, i, a) => i === 0 || a[i - 1].createdAt <= x.createdAt))
  check('Manage access sees the queue but can’t answer', [200, 403], [(await http(An.cookie, 'GET', '/api/instance/hosting/requests')).status, (await http(An.cookie, 'POST', `/api/instance/hosting/requests/${wesReq.id}/approve`, {})).status])
  check('a reply is 300 characters at most', 400, (await http(B.cookie, 'POST', `/api/instance/hosting/requests/${wesReq.id}/approve`, { reply: 'y'.repeat(301) })).status)
  check('an unknown request is 404', [404, 404], [(await http(B.cookie, 'POST', `/api/instance/hosting/requests/${crypto.randomUUID()}/approve`, {})).status, (await http(B.cookie, 'POST', `/api/instance/hosting/requests/nope/decline`, {})).status])
  heard.W.length = 0
  const REPLY = 'Welcome aboard. Voice on Saturdays is fine.'
  r = await http(B.cookie, 'POST', `/api/instance/hosting/requests/${wesReq.id}/approve`, { reply: REPLY })
  check('Bram approves, with a reply: Wes is a Host at once', [200, HOST], [r.status, await rankOf(W)])
  check('…written down as by asking, Bram said yes', { how: 'request', by_id: B.id }, await grantOf(W).then((g) => ({ how: g.how, by_id: g.by_id })))
  check('an answered request can’t be answered again', 409, (await http(E.cookie, 'POST', `/api/instance/hosting/requests/${wesReq.id}/decline`, {})).status)
  await until(() => heard.W.length)
  check('Wes hears it at once', true, heard.W.length > 0)
  r = await http(W.cookie, 'GET', '/api/users/me/hosting')
  check('his Dashboard’s line: approved, with the reply', ['host', 'approved', REPLY], [r.json.rank, r.json.news?.kind, r.json.news?.reply])
  const wesMail = await waitForMail(W.email)
  check('…and by email, with the reply, from the instance’s Admins', [1, true, true, false], [wesMail.length, /can host servers/.test(wesMail[0]?.subject), wesMail[0]?.text.includes(REPLY), wesMail[0]?.text.includes('Bram')])
  await http(W.cookie, 'POST', '/api/users/me/hosting/seen')
  check('said once', null, (await http(W.cookie, 'GET', '/api/users/me/hosting')).json.news)
  check('approving is in the audit log with the reply', [{ actor: B.id, how: 'request', reply: REPLY }],
    (await query(`select actor_id, details from audit_log where target_user_id = $1 and action = 'hosting.request.approve'`, [W.id])).map((x) => ({ actor: x.actor_id, how: x.details.how, reply: x.details.reply })))

  // Declined: the wait, then withdrawing costs nothing
  await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'A book club for my town library.' })
  const lenaReq = (await http(B.cookie, 'GET', '/api/instance/hosting/requests')).json.open.find((x) => x.user.id === L.id)
  r = await http(B.cookie, 'POST', `/api/instance/hosting/requests/${lenaReq.id}/decline`, { reply: 'Not yet: you’re new.' })
  const waitDays = Math.round((Date.parse(r.json.againAt) - Date.now()) / 86_400_000)
  check('Bram declines Lena, with a reply: she can ask again in 30 days', [200, 30, USER], [r.status, waitDays, await rankOf(L)])
  r = await http(L.cookie, 'GET', '/api/users/me/hosting')
  check('Lena sees the reply and when to ask again; she can’t ask before', ['declined', 'Not yet: you’re new.', false, 'declined'], [r.json.request.status, r.json.request.reply, r.json.canAsk, r.json.news?.kind])
  const lenaMail = await waitForMail(L.email)
  check('Lena is emailed the answer and when she can ask again', [1, true, true], [lenaMail.length, lenaMail[0]?.text.includes('Not yet'), /ask again from/.test(lenaMail[0]?.text)])
  check('asking again before then is refused', [409, 'WAIT'], await http(L.cookie, 'POST', '/api/users/me/hosting/request', {}).then((x) => [x.status, x.json.code]))
  check('declining is in the audit log', 1, (await query(`select 1 from audit_log where target_user_id = $1 and action = 'hosting.request.decline' and actor_id = $2`, [L.id, B.id])).length)
  await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { waitDays: 0 } })
  check('with no wait set, she may ask again', true, (await http(L.cookie, 'GET', '/api/users/me/hosting')).json.canAsk)
  await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Again.' })
  await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { waitDays: 30 } })
  r = await http(L.cookie, 'DELETE', '/api/users/me/hosting/request')
  check('withdrawing: the request goes and she may ask again at once', [200, true, null], [r.status, r.json.hosting.canAsk, (await http(B.cookie, 'GET', '/api/instance/hosting/requests')).json.open.find((x) => x.user.id === L.id) ?? null])
  check('nothing open to withdraw: 404', 404, (await http(L.cookie, 'DELETE', '/api/users/me/hosting/request')).status)
  await query(`insert into host_requests (user_id, status) select $1, 'withdrawn' from generate_series(1, 6)`, [L.id])
  check('no daily limit on asking (one open at a time and the wait after a decline are the limits)', 201, (await http(L.cookie, 'POST', '/api/users/me/hosting/request', {})).status)
  await http(L.cookie, 'DELETE', '/api/users/me/hosting/request')
  await query(`delete from host_requests where user_id = $1 and status = 'withdrawn'`, [L.id])

  // Who can ask: only people who meet the conditions the Admin picks (their own list and values, not Earned's)
  await query(`delete from host_requests where user_id = $1`, [L.id])
  const askConds = { age: { on: true, days: 3650 }, email: { on: false }, twoStep: { on: false }, clean: { on: true, days: 30 }, member: { on: false, days: 7 } }
  check('who can ask is Manage access’s to change', 403, (await http(B.cookie, 'PUT', '/api/instance/hosting', { ask: { who: 'conditions', conditions: askConds } })).status)
  r = await http(E.cookie, 'POST', '/api/instance/hosting/preview', { way: 'ask', conditions: askConds })
  check('its preview: how many could ask now (nobody here is ten years old)', [200, false], [r.status, r.json.people.some((p) => p.id === L.id)])
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { who: 'conditions', conditions: askConds } })
  check('set to “only people who meet these”, Earned’s own conditions untouched', [200, 'conditions', 3650, 60], [r.status, r.json.settings.ask.who, r.json.settings.ask.conditions.age.days, r.json.settings.earned.conditions.age.days])
  r = await http(L.cookie, 'GET', '/api/users/me/hosting')
  const lenaAge = r.json.askConditions?.conditions.find((c) => c.key === 'age')
  check('Lena isn’t qualified: her progress in place of the Ask button, one left', [false, 2, 1, false, true], [r.json.canAsk, r.json.askConditions?.conditions.length, r.json.askConditions?.left, lenaAge?.ok, Date.parse(lenaAge?.on) > Date.now()])
  check('…and the server refuses her request', [403, 'NOT_QUALIFIED'], await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'please' }).then((x) => [x.status, x.json.code]))
  const lenaBorn = (await query(`select created_at from "user" where id = $1`, [L.id]))[0].created_at
  await query(`update "user" set created_at = $2 where id = $1`, [L.id, ago(3700)])
  r = await http(L.cookie, 'GET', '/api/users/me/hosting')
  check('once she meets them she may ask', [true, 0], [r.json.canAsk, r.json.askConditions?.left])
  check('…and asking goes through', 201, (await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Now?' })).status)
  await http(L.cookie, 'DELETE', '/api/users/me/hosting/request')
  await query(`update "user" set created_at = $2 where id = $1`, [L.id, lenaBorn])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { who: 'anyone' } })
  check('anyone again: no conditions shown', [null, true], await http(L.cookie, 'GET', '/api/users/me/hosting').then((x) => [x.json.askConditions, x.json.canAsk]))
  await query(`delete from host_requests where user_id = $1 and status = 'withdrawn'`, [L.id])

  // ------------------------------------------------------------ Hosts invite Hosts
  const quill = (await http(A.cookie, 'POST', '/api/servers', { name: `Quillmoor ${T}` })).json.server
  servers.push([A, quill.id])
  const hostInvite = (u, body = { maxUses: 1, grantsHost: true, expiresInHours: 168 }) => http(u.cookie, 'POST', `/api/servers/${quill.id}/invites`, body)
  check('with the way off, a Host can’t make a host invite', [403, 'HOST_INVITES_OFF'], await hostInvite(A).then((x) => [x.status, x.json.code]))
  check('…and says so in their own view', [false, 'off'], await http(A.cookie, 'GET', '/api/users/me/hosting').then((x) => [x.json.invites.allowed, x.json.invites.why]))
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { on: true, perMonth: 2, oneGeneration: true } })
  check('a host invite is for one person', [400, 'ONE_PERSON'], await hostInvite(A, { maxUses: null, grantsHost: true }).then((x) => [x.status, x.json.code]))
  r = await hostInvite(A)
  const inv1 = r.json.invite
  check('Aiko makes one: counted as it’s made, 1 of 2', [201, 1, 2, true], [r.status, ...(await http(A.cookie, 'GET', '/api/users/me/hosting').then((x) => [x.json.invites.used, x.json.invites.perMonth, x.json.invites.allowed]))])
  check('…in the audit log, under Hosting, with her count', [{ category: 'hosting', code: inv1.code, nth: 1, of: 2 }],
    (await query(`select category, details from audit_log where actor_id = $1 and action = 'hosting.invite'`, [A.id])).map((x) => ({ category: x.category, code: x.details.code, nth: x.details.nth, of: x.details.of })))
  const inv2 = (await hostInvite(A)).json.invite
  r = await hostInvite(A)
  check('the month’s two used: none left', [403, 'NO_HOST_INVITES_LEFT', false, 'none-left'], [r.status, r.json.code, ...(await http(A.cookie, 'GET', '/api/users/me/hosting').then((x) => [x.json.invites.allowed, x.json.invites.why]))])
  check('ordinary invites are unaffected', 201, (await hostInvite(A, { maxUses: 5 })).status)
  await http(A.cookie, 'DELETE', `/api/servers/${quill.id}/invites/${inv2.id}`)
  check('revoked unused: given back', 1, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  const inv3 = (await hostInvite(A)).json.invite
  await query(`update invites set expires_at = now() - interval '1 minute' where id = $1`, [inv3.id])
  check('expired unused: given back', 1, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  await query(`update host_invite_counts set counted_at = now() - interval '40 days' where user_id = $1`, [A.id])
  check('last month’s don’t count', 0, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  await query(`update host_invite_counts set counted_at = now() where user_id = $1 and invite_id = $2`, [A.id, inv1.id])

  // A new account through Aiko's host invite: a Host, by a Host's invite (her month's)
  const D = await signUpWith(inv1.code, 'dex', 'Dex New')
  check('Dex signs up with Aiko’s host invite: a Host', [200, HOST], [D.status, await rankOf(D)])
  check('…made by a Host’s invite, Aiko’s', { how: 'invite', by_id: A.id, by_host_invite: true }, await grantOf(D).then((g) => ({ how: g.how, by_id: g.by_id, by_host_invite: g.by_host_invite })))
  check('…in the audit log as his own doing, through her invite', [{ actor: D.id, how: 'invite', by: 'Aiko Host', code: inv1.code }],
    (await query(`select actor_id, details from audit_log where target_user_id = $1 and action = 'hosting.grant'`, [D.id])).map((x) => ({ actor: x.actor_id, how: x.details.how, by: x.details.by, code: x.details.code })))
  check('a used host invite isn’t given back', 1, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  const dquill = (await http(D.cookie, 'POST', '/api/servers', { name: `Dex ${T}` })).json.server
  servers.push([D, dquill.id])
  r = await http(D.cookie, 'POST', `/api/servers/${dquill.id}/invites`, { maxUses: 1, grantsHost: true })
  check('one generation only: Dex can’t make host invites, and is told why', [403, 'ONE_GENERATION', 'generation'], [r.status, r.json.code, (await http(D.cookie, 'GET', '/api/users/me/hosting')).json.invites.why])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { oneGeneration: false } })
  check('with it off, he can', 201, (await http(D.cookie, 'POST', `/api/servers/${dquill.id}/invites`, { maxUses: 1, grantsHost: true })).status)
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { oneGeneration: true } })

  // An existing User opens a Host's host invite: a Host too
  await query(`delete from host_invite_counts where user_id = $1 and invite_id <> $2`, [A.id, inv1.id])
  const inv4 = (await hostInvite(A)).json.invite
  r = await http(G.cookie, 'GET', `/api/invites/${inv4.code}`)
  check('the invite page tells Gus, a User, it makes him a Host', [200, true, true], [r.status, r.json.invite.grantsHost, r.json.invite.hostForYou])
  check('…and not a Host already one', false, (await http(W.cookie, 'GET', `/api/invites/${inv4.code}`)).json.invite.hostForYou)
  r = await http(G.cookie, 'POST', `/api/invites/${inv4.code}/accept`)
  check('Gus joins and becomes a Host', [200, true, HOST], [r.status, r.json.host, await rankOf(G)])
  check('…by Aiko’s invite', { how: 'invite', by_id: A.id }, await grantOf(G).then((g) => ({ how: g.how, by_id: g.by_id })))
  // An Admin's instance host invite opened by an existing User
  const inst = (await http(E.cookie, 'POST', '/api/instance/invites', { maxUses: 1, grantsHost: true })).json.invite
  r = await http(R.cookie, 'POST', `/api/invites/${inst.code}/accept`)
  check('an Admin’s instance host invite makes Rafe, who has an account, a Host', [200, true, HOST, 'invite', false], [r.status, r.json.host, await rankOf(R), (await grantOf(R)).how, (await grantOf(R)).by_host_invite])
  // A host invite made before 0.9.20 (reaches_users false) keeps its old meaning: a new account only
  const oldInv = (await http(E.cookie, 'POST', '/api/instance/invites', { maxUses: 2, grantsHost: true })).json.invite
  await query(`update invites set reaches_users = false where code = $1`, [oldInv.code])
  check('an old host invite doesn’t make Lena, who has an account, a Host', [false, 409, USER], [(await http(L.cookie, 'GET', `/api/invites/${oldInv.code}`)).json.invite.hostForYou, (await http(L.cookie, 'POST', `/api/invites/${oldInv.code}/accept`)).status, await rankOf(L)])
  const Q = await signUpWith(oldInv.code, 'quinn', 'Quinn Old')
  check('…but still makes a new account a Host', [200, HOST], [Q.status, await rankOf(Q)])
  check('an invite made now reaches Users (the column’s default)', true, (await query(`select reaches_users from invites where code = $1`, [inst.code]))[0].reaches_users)
  check('an ordinary instance invite still isn’t for someone with an account', 409, (await http(L.cookie, 'POST', `/api/invites/${(await http(E.cookie, 'POST', '/api/instance/invites', { maxUses: 1 })).json.invite.code}/accept`)).status)
  // A host invite whose server is deleted: given back if unused, still counted if used
  const temp = (await http(A.cookie, 'POST', '/api/servers', { name: `Temp ${T}` })).json.server
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { perMonth: 10 } })
  await query(`delete from host_invite_counts where user_id = $1 and invite_id <> all($2)`, [A.id, [inv1.id, inv4.id]])
  const usedBefore = (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used
  await hostInvite(A, { maxUses: 1, grantsHost: true, expiresInHours: 168 }).then(() => {})
  const tempInv = (await http(A.cookie, 'POST', `/api/servers/${temp.id}/invites`, { maxUses: 1, grantsHost: true, expiresInHours: 168 })).json.invite
  check('a host invite on another server counts too', usedBefore + 2, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  await http(A.cookie, 'DELETE', `/api/servers/${temp.id}`)
  check('its server deleted with the invite unused: given back', usedBefore + 1, (await http(A.cookie, 'GET', '/api/users/me/hosting')).json.invites.used)
  check('…while a used one (Dex’s) stays counted when its invite goes', true, (await query(`select used_at is not null as used from host_invite_counts where invite_id = $1`, [inv1.id]))[0]?.used)
  void tempInv
  await query(`delete from host_invite_counts where user_id = $1 and invite_id <> all($2)`, [A.id, [inv1.id, inv4.id]])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { perMonth: 2 } })

  // The way turned off: Aiko's unused host invites stop making Hosts
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { on: false } })
  const inv5 = await plantHostInvite(A, quill.id)
  check('with the way off, a Host’s unused host invite no longer makes a Host', [false, USER], [(await http(L.cookie, 'GET', `/api/invites/${inv5.code}`)).json.invite.hostForYou, await http(L.cookie, 'POST', `/api/invites/${inv5.code}/accept`).then(() => rankOf(L))])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { on: true } })

  // ------------------------------------------------------------ Users: how each was made, and the chain
  const row = async (u) => (await http(E.cookie, 'GET', `/api/instance/users/${u.id}`)).json.user
  r = await row(D)
  check('Users: Dex was made a Host by Aiko’s invite, a Host’s', ['invite', A.id, 'Aiko Host', true], [r.hosting.how, r.hosting.by.id, r.hosting.by.name, r.hosting.byHost])
  check('Users: Aiko made 2 Hosts (Dex and Gus)', 2, (await row(A)).hosting.made)
  check('Users: Wes, by asking, Bram said yes', ['request', 'Bram Answers'], await row(W).then((x) => [x.hosting.how, x.hosting.by.name]))
  r = await http(E.cookie, 'GET', `/api/instance/users/${A.id}/hosting-chain`)
  check('Aiko’s chain: down to Dex and Gus, one level', [200, [D.id, G.id].sort(), [1, 1]], [r.status, r.json.down.map((x) => x.id).sort(), r.json.down.map((x) => x.depth)])
  check('…and whom taking Host away reaches (one generation only: her own), from the same list the take uses', [[D.id, G.id].sort(), false], [r.json.takeReaches.map((x) => x.id).sort(), r.json.takeCut])
  const [creator] = await query(`select id from "user" where role = 'creator' order by created_at limit 1`)
  r = await http(E.cookie, 'GET', `/api/instance/users/${D.id}/hosting-chain`)
  check('Dex’s chain climbs to whoever started it: the Creator, then Aiko', [[creator.id, A.id], ['Creator', 'Host'], false], [r.json.up.map((x) => x.id), r.json.up.map((x) => x.rank), r.json.upCut])
  r = await http(E.cookie, 'GET', `/api/instance/users/${G.id}/hosting-chain`)
  check('Gus’s too (an existing User made a Host by Aiko’s invite)', [creator.id, A.id], r.json.up.map((x) => x.id))
  // A chain deeper than the lists go (20 levels): each says so where it's cut off
  const deep = []
  for (let i = 0; i < 22; i++) deep.push(await signUp(P, `deep${i}`, `Deep ${i}`))
  users.push(...deep)
  for (let i = 1; i < deep.length; i++) await query(`update host_grants set how = 'invite', by_id = $2, by_host_invite = true where user_id = $1`, [deep[i].id, deep[i - 1].id])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { oneGeneration: false } })
  r = await http(E.cookie, 'GET', `/api/instance/users/${deep[0].id}/hosting-chain`)
  check('a chain 21 deep: down stops at 20 levels and says there are more; so does whom a take reaches', [20, 20, true, 20, true],
    [r.json.down.length, Math.max(...r.json.down.map((x) => x.depth)), r.json.downCut, r.json.takeReaches.length, r.json.takeCut])
  r = await http(E.cookie, 'GET', `/api/instance/users/${deep[21].id}/hosting-chain`)
  check('…and up from the bottom stops at 20 and says there are more', [20, true], [r.json.up.length, r.json.upCut])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { invite: { oneGeneration: true } })
  r = await http(E.cookie, 'GET', `/api/instance/users/${deep[0].id}/hosting-chain`)
  check('with one generation only, a take reaches only their own Hosts (the chain still shows all)', [1, false, 20], [r.json.takeReaches.length, r.json.takeCut, r.json.down.length])
  for (const u of deep) await query(`delete from host_grants where user_id = $1`, [u.id])

  check('the chain is Instance admin’s', [403, 404], [(await http(W.cookie, 'GET', `/api/instance/users/${A.id}/hosting-chain`)).status, (await http(E.cookie, 'GET', `/api/instance/users/nobody-${T}/hosting-chain`)).status])

  // ------------------------------------------------------------ taking Host away
  const inv6 = await plantHostInvite(A, quill.id)
  check('before: her unused host invite makes a Host', true, (await http(L.cookie, 'GET', `/api/invites/${inv6.code}`)).json.invite.hostForYou)
  r = await http(E.cookie, 'PATCH', `/api/instance/users/${A.id}`, { roleId: USER })
  check('Aiko made a User; the Hosts she made keep it by default', [200, [D.id, G.id].sort(), [], USER, HOST, HOST], [r.status, r.json.kept.map((x) => x.id).sort(), r.json.demoted, await rankOf(A), await rankOf(D), await rankOf(G)])
  check('…her row keeps the history', ['invite', true], await row(A).then((x) => [x.hosting.how, !!x.hosting.ended]))
  const [creatorNow] = await query(`select id from "user" where role = 'creator' order by created_at limit 1`)
  check('Dex’s chain still climbs through Aiko, her Host taken away, to the Creator who started it', [creatorNow.id, A.id], (await http(E.cookie, 'GET', `/api/instance/users/${D.id}/hosting-chain`)).json.up.map((x) => x.id))
  check('…her server stays hers', A.id, (await query(`select owner_id from servers where id = $1`, [quill.id]))[0].owner_id)
  check('…and her unused host invites stop', [200, false], await http(L.cookie, 'GET', `/api/invites/${inv6.code}`).then((x) => [x.status, x.json.invite.hostForYou]))
  check('…in the audit log, with what the Hosts below chose', [{ choice: 'keep', below: ['Dex New', 'Gus User'] }],
    (await query(`select details from audit_log where target_user_id = $1 and action = 'hosting.take'`, [A.id])).map((x) => ({ choice: x.details.choice, below: x.details.below.sort() })))
  const adminRole = await roleId('admin')
  check('Undo can’t give a higher role: one other than the role she had is refused', [400, 'NOT_THAT_ROLE', USER],
    [...(await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { roleId: adminRole, take: r.json.take }).then((x) => [x.status, x.json.code])), await rankOf(A)])
  check('the take wrote down the role she had and the one it gave', [HOST, USER], (await query(`select ended_from_role_id, ended_to_role_id from host_grants where user_id = $1`, [A.id])).map((x) => [x.ended_from_role_id, x.ended_to_role_id])[0])
  check('Undo puts her back (the role from the take, none sent), her invite’s history kept', [204, HOST, 'invite', null], [(await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { take: r.json.take })).status, await rankOf(A), (await grantOf(A)).how, (await grantOf(A)).ended_at])
  check('…with its Roles entry beside the Hosting one', [{ from: 'User', to: 'Host', undo: true }],
    (await query(`select details from audit_log where target_user_id = $1 and action = 'user.role' and details->>'undo' = 'true'`, [A.id])).map((x) => ({ from: x.details.from, to: x.details.to, undo: x.details.undo })))
  // Her rank changed after the take: Undo can't put it back
  r = await http(E.cookie, 'PATCH', `/api/instance/users/${A.id}`, { roleId: USER })
  await query(`update "user" set instance_role_id = $2 where id = $1`, [A.id, (await query(`select id from instance_roles where builtin = 'moderator'`))[0]?.id ?? HOST])
  check('Undo after her rank changed since: refused, nothing changes', [409, 'RANK_CHANGED'], await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { take: r.json.take }).then((x) => [x.status, x.json.code]))
  await query(`update "user" set instance_role_id = $2 where id = $1`, [A.id, USER])
  check('…and once she holds the role the take gave again, it can', [204, HOST], [(await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { take: r.json.take })).status, await rankOf(A)])
  r = await http(E.cookie, 'PATCH', `/api/instance/users/${A.id}`, { roleId: USER, madeHosts: 'demote' })
  check('…or they become Users too, each listed', [200, [D.id, G.id].sort(), USER, USER, true], [r.status, r.json.demoted.map((x) => x.id).sort(), await rankOf(D), await rankOf(G), (await grantOf(D)).ended_chain])
  check('…each demoted has their own Roles entry beside the one Hosting entry', [1, 1, 1],
    [...(await Promise.all([D, G].map(async (u) => (await query(`select 1 from audit_log where target_user_id = $1 and action = 'user.role' and category = 'roles' and details->>'take' = 'Aiko Host'`, [u.id])).length))),
      (await query(`select 1 from audit_log where target_user_id = $1 and action = 'hosting.take' and details->>'choice' = 'demote'`, [A.id])).length])
  const userRoleName = (await query(`select name from instance_roles where id = $1`, [USER]))[0].name
  check('…naming the User role as it’s called here', [userRoleName], (await query(`select details->>'to' as to from audit_log where target_user_id = $1 and action = 'user.role' and details->>'take' = 'Aiko Host'`, [D.id])).map((x) => x.to))
  check('Undo again (its roleId the one she had: allowed): Aiko, Dex and Gus Hosts again', [204, HOST, HOST, HOST], [(await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { roleId: HOST, take: r.json.take })).status, await rankOf(A), await rankOf(D), await rankOf(G)])
  check('Undo only once', 409, (await http(E.cookie, 'POST', `/api/instance/users/${A.id}/hosting/undo-take`, { roleId: HOST, take: r.json.take })).status)
  await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Me too.' })
  const openBefore = (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open
  heard.E.length = 0
  check('making a User a Host on Users is written down as by that Admin, under Hosting too', ['admin', E.id, 1], await (async () => {
    await http(E.cookie, 'PATCH', `/api/instance/users/${L.id}`, { roleId: HOST })
    const g = await grantOf(L)
    return [g.how, g.by_id, (await query(`select 1 from audit_log where target_user_id = $1 and action = 'hosting.grant' and category = 'hosting'`, [L.id])).length]
  })())
  r = await http(E.cookie, 'GET', '/api/instance/hosting/requests')
  const closedReq = r.json.answered.find((x) => x.user.id === L.id)
  check('her open request closed by itself, saying how (by an Admin), and the count went down', ['closed', 'admin', null, openBefore - 1],
    [closedReq?.status, closedReq?.closedReason, r.json.open.find((x) => x.user.id === L.id) ?? null, (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open])
  await until(() => heard.E.length)
  check('…and the count is told at once', openBefore - 1, heard.E.at(-1))
  await http(E.cookie, 'PATCH', `/api/instance/users/${L.id}`, { roleId: USER })
  await query(`delete from host_requests where user_id = $1`, [L.id])

  // An open request closes when they stop being a User another way: a rank other than Host, or deactivation
  await http(L.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Again, please.' })
  let openNow = (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open
  heard.E.length = 0
  const plainRole = (await http(E.cookie, 'POST', '/api/instance/roles', { name: `Host M ${T}`, permissions: 0 })).json.role
  roles.push(plainRole.id)
  r = await http(E.cookie, 'PATCH', `/api/instance/users/${L.id}`, { roleId: plainRole.id })
  check('Lena given another rank (not Host): her open request closes, not a User any more, and the count goes down', [204, 'closed', 'not-a-user', openNow - 1],
    [r.status, ...(await query(`select status, closed_reason from host_requests where user_id = $1 order by created_at desc limit 1`, [L.id])).map((x) => [x.status, x.closed_reason])[0], (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open])
  await until(() => heard.E.length)
  check('…told at once', openNow - 1, heard.E.at(-1))
  await http(E.cookie, 'PATCH', `/api/instance/users/${L.id}`, { roleId: USER })
  await query(`delete from host_requests where user_id = $1`, [L.id])
  const V = await signUp(P, 'vic', 'Vic Leaves', { host: false })
  users.push(V)
  await http(V.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Before I go.' })
  openNow = (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open
  r = await http(E.cookie, 'POST', `/api/instance/users/${V.id}/deactivate`, {})
  check('Vic deactivated: his open request closes the same way', [204, 'closed', 'not-a-user', openNow - 1],
    [r.status, ...(await query(`select status, closed_reason from host_requests where user_id = $1`, [V.id])).map((x) => [x.status, x.closed_reason])[0], (await http(E.cookie, 'GET', '/api/instance/hosting')).json.open])
  // Changing the ways tells every open tab to ask for its own side again (Wes's socket here)
  heard.W.length = 0
  await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { waitDays: 31 } })
  await http(E.cookie, 'PUT', '/api/instance/hosting', { ask: { waitDays: 30 } })
  check('changing the ways tells every tab (hosting:mine)', true, await until(() => heard.W.length > 0))

  // ------------------------------------------------------------ Earned automatically
  // Conditions only this suite's accounts can meet: accounts ten years old, clean for 90 days
  const N = await signUp(P, 'noor', 'Noor Earns', { host: false }), F = await signUp(P, 'fen', 'Fen Trouble', { host: false })
  const O = await signUp(P, 'oskar', 'Oskar Daily', { host: false }), M = await signUp(P, 'mara', 'Mara Makes', { host: false })
  users.push(N, F, O, M)
  for (const u of [N, F]) await query(`update "user" set created_at = $2 where id = $1`, [u.id, ago(3700)])
  await query(`insert into audit_log (actor_id, category, action, target_user_id, details) values ($1, 'moderation', 'member.timeout', $2, '{}')`, [E.id, F.id])
  const conditions = { age: { on: true, days: 3650 }, email: { on: false }, twoStep: { on: false }, clean: { on: true, days: 90 }, member: { on: false, days: 30 } }
  r = await http(E.cookie, 'POST', '/api/instance/hosting/preview', { way: 'earned', conditions })
  check('turning Earned on says who it reaches now: Noor, not Fen (a timeout this month)', [200, true, false], [r.status, r.json.people.some((p) => p.id === N.id), r.json.people.some((p) => p.id === F.id)])
  check('the preview is Manage access’s', 403, (await http(B.cookie, 'POST', '/api/instance/hosting/preview', { way: 'earned', conditions })).status)
  r = await http(L.cookie, 'GET', '/api/users/me/hosting')
  check('with Earned off, a User sees no conditions', null, r.json.earned)
  await http(N.cookie, 'POST', '/api/users/me/hosting/request', { note: 'Before Earned.' })
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { on: true, conditions } })
  check('turned on: they become Hosts at once', [200, true, HOST, USER], [r.status, r.json.madeHosts >= 1, await rankOf(N), await rankOf(F)])
  check('…each written down as earned, and as the instance’s own doing in the audit log', ['earned', null, [{ actor: null, how: 'earned' }]],
    [(await grantOf(N)).how, (await grantOf(N)).by_id, (await query(`select actor_id, details from audit_log where target_user_id = $1 and action = 'hosting.grant'`, [N.id])).map((x) => ({ actor: x.actor_id, how: x.details.how }))])
  check('…and turning it on, with how many it made, in the audit log', true, (await query(`select details from audit_log where actor_id = $1 and action = 'hosting.way' and details->>'way' = 'earned'`, [E.id]))[0]?.details.madeHosts >= 1)
  check('Noor is emailed too', true, /a Host on/.test((await waitForMail(N.email))[0]?.subject))
  check('Noor’s open request closed by itself: earned', ['closed', 'earned'], (await query(`select status, closed_reason from host_requests where user_id = $1`, [N.id])).map((x) => [x.status, x.closed_reason])[0])
  r = await http(N.cookie, 'GET', '/api/users/me/hosting')
  check('Noor’s Dashboard says so, with why', ['earned', true], [r.json.news?.kind, r.json.news?.conditions.every((c) => c.ok)])
  r = await http(F.cookie, 'GET', '/api/users/me/hosting')
  const clean = r.json.earned.conditions.find((c) => c.key === 'clean')
  check('Fen’s Profile: two conditions, one left (the clean one), with the day it will hold', [2, 1, false, true], [r.json.earned.conditions.length, r.json.earned.left, clean.ok, Date.parse(clean.on) > Date.now()])
  // The daily check (its test hook) and the check when someone makes a server
  await query(`update "user" set created_at = $2 where id = $1`, [O.id, ago(3700)])
  check('the daily check is Manage access’s', 403, (await http(W.cookie, 'POST', '/api/instance/hosting/test/earned-check')).status)
  r = await http(E.cookie, 'POST', '/api/instance/hosting/test/earned-check')
  check('the daily check makes Oskar a Host', [200, true, HOST], [r.status, r.json.made.includes(O.id), await rankOf(O)])
  check('a User who doesn’t meet it can’t make a server', 403, (await http(M.cookie, 'POST', '/api/servers', { name: `Mara ${T}` })).status)
  await query(`update "user" set created_at = $2 where id = $1`, [M.id, ago(3700)])
  r = await http(M.cookie, 'POST', '/api/servers', { name: `Mara ${T}` })
  check('trying to make a server checks Earned first: Mara becomes a Host and the server is made', [201, HOST, 'earned'], [r.status, await rankOf(M), (await grantOf(M)).how])
  if (r.json?.server) servers.push([M, r.json.server.id])
  // Loosening the conditions while it's on (the page confirms who meets them now): those who meet them now are Hosts at once
  const K = await signUp(P, 'kai', 'Kai Loosened', { host: false })
  users.push(K)
  await query(`update "user" set created_at = $2 where id = $1`, [K.id, ago(3000)])
  r = await http(E.cookie, 'POST', '/api/instance/hosting/preview', { way: 'earned', conditions: { ...conditions, age: { on: true, days: 2900 } } })
  check('the preview for looser conditions names Kai', true, r.json.people.some((p) => p.id === K.id))
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { conditions: { ...conditions, age: { on: true, days: 2900 } } } })
  check('saved while on: Kai is a Host at once, counted in the answer', [200, true, HOST, 'earned'], [r.status, r.json.madeHosts >= 1, await rankOf(K), (await grantOf(K)).how])
  const earnedNow = r.json.earnedCount
  await http(E.cookie, 'PATCH', `/api/instance/users/${K.id}`, { roleId: USER })
  check('Earned’s count is of the grants still in force: Kai’s taken away, one fewer', earnedNow - 1, (await http(E.cookie, 'GET', '/api/instance/hosting')).json.earnedCount)
  await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { on: false } })
  check('Earned off: the check makes nobody', [], (await http(E.cookie, 'POST', '/api/instance/hosting/test/earned-check')).json.made)

  // ------------------------------------------------------------ New accounts start as Hosts
  r = await http(E.cookie, 'POST', '/api/instance/hosting/preview', { way: 'everyone' })
  check('turning New accounts on says how many Users are here', [200, true], [r.status, r.json.count >= 2 && r.json.people.some((p) => p.id === L.id)])
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { everyone: { on: true } })
  check('on without the Users already here: nobody changes', [200, 0, USER], [r.status, r.json.madeHosts, await rankOf(L)])
  const fresh = await fixtureInvite()
  const Y = await signUpWith(fresh.code, 'yuki', 'Yuki New')
  await deleteInvite(fresh.id)
  check('a new account is a Host, written down at sign-up', [200, HOST, 'new-account'], [Y.status, await rankOf(Y), (await grantOf(Y)).how])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { everyone: { on: false } })
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { everyone: { on: true }, makeUsersHosts: true })
  check('on with “Also make the Users here Hosts”: Lena too, by the Admin, audited', [200, true, HOST, 'admin', E.id], [r.status, r.json.madeHosts >= 1, await rankOf(L), (await grantOf(L)).how, (await grantOf(L)).by_id])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { everyone: { on: false } })
  const fresh2 = await fixtureInvite()
  const N2 = await signUpWith(fresh2.code, 'nils', 'Nils New')
  await deleteInvite(fresh2.id)
  check('off again: new accounts are Users', USER, await rankOf(N2))

  check('Earned’s conditions have their indexes (0137)', ['audit_log_target_idx', 'server_bans_user_idx'],
    (await query(`select indexname from pg_indexes where indexname in ('audit_log_target_idx', 'server_bans_user_idx') order by 1`)).map((x) => x.indexname))

  // ------------------------------------------------------------ a large instance
  // Earned turned on where thousands meet it: the grants, audit entries and closed requests go a thousand rows a
  // statement (one statement takes at most 65,535 bind parameters, about 5,000 grants). Their addresses are .invalid,
  // so nobody is emailed.
  const BULK = 5200
  await query(`insert into "user" (id, name, email, created_at, updated_at, role, instance_role_id)
    select 'it-host-bulk-' || $1 || '-' || g, 'Bulk ' || g, 'it-host-bulk-' || g || '-' || $1 || '@bulk.invalid', $2, $2, 'member', $3
    from generate_series(1, $4::int) g`, [String(T), ago(3640), USER, BULK])
  const bulkIds = (await query(`select id from "user" where email like $1`, [`it-host-bulk-%-${T}@bulk.invalid`])).map((x) => x.id)
  await query(`insert into host_requests (user_id, note) select unnest($1::text[]), 'bulk'`, [bulkIds.slice(0, 1500)])
  r = await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { on: true, conditions: { age: { on: true, days: 3600 }, email: { on: false }, twoStep: { on: false }, clean: { on: true, days: 90 }, member: { on: false, days: 30 } } } })
  check(`${BULK} Users meet Earned as it's turned on: all made Hosts in one go`, [200, BULK, BULK, BULK],
    [r.status, r.json.madeHosts, Number((await query(`select count(*) from "user" where id = any($1) and instance_role_id = $2`, [bulkIds, HOST]))[0].count),
      Number((await query(`select count(*) from host_grants where user_id = any($1) and how = 'earned'`, [bulkIds]))[0].count)])
  check('…an audit entry each, and their 1,500 open requests closed (earned)', [BULK, 1500],
    [Number((await query(`select count(*) from audit_log where target_user_id = any($1) and action = 'hosting.grant'`, [bulkIds]))[0].count),
      Number((await query(`select count(*) from host_requests where user_id = any($1) and status = 'closed' and closed_reason = 'earned'`, [bulkIds]))[0].count)])
  await http(E.cookie, 'PUT', '/api/instance/hosting', { earned: { on: false } })
  await query(`delete from audit_log where target_user_id = any($1)`, [bulkIds])
  await query(`delete from "user" where id = any($1)`, [bulkIds])

  // ------------------------------------------------------------ the summary and the audit log
  r = await http(E.cookie, 'GET', '/api/instance/hosting')
  check('the page counts Hosts by how they were made', true, r.json.hosts >= 8 && r.json.byHow.request >= 1 && r.json.byHow.hostInvite >= 2 && r.json.byHow.earned >= 3 && r.json.byHow.newAccount >= 1)
  r = await http(E.cookie, 'GET', `/api/instance/audit?category=hosting&limit=100`)
  const actions = new Set(r.json.entries.map((e) => e.action))
  check('the audit log’s Hosting filter: grants, answers, takes, invites, the ways', [true, true, true, true, true, true, true],
    ['hosting.grant', 'hosting.request.approve', 'hosting.request.decline', 'hosting.take', 'hosting.take-undone', 'hosting.invite', 'hosting.way'].map((a) => actions.has(a)))
  check('every entry under the filter is a Hosting one', true, r.json.entries.every((e) => e.category === 'hosting'))
} catch (err) {
  console.error(err)
  check('the suite ran to the end', true, false)
} finally {
  for (const s of sockets) s.disconnect()
  const leftBulk = (await query(`select id from "user" where email like 'it-host-bulk-%@bulk.invalid'`)).map((x) => x.id)
  if (leftBulk.length) { await query(`delete from audit_log where target_user_id = any($1)`, [leftBulk]); await query(`delete from "user" where id = any($1)`, [leftBulk]) }
  await query(`update instance_settings set hosting = $1, default_server_slots = $2 where id = 1`, [saved.hosting, saved.default_server_slots])
  await restoreEmail(mailBefore)
  // The instance's own Users that a way made Hosts go back to being Users, and nothing of it is kept
  if (othersBefore.length) {
    const moved = (await query(`select id from "user" where id = any($1) and instance_role_id = $2`, [othersBefore, HOST])).map((x) => x.id)
    if (moved.length) {
      await query(`update "user" set instance_role_id = $2 where id = any($1)`, [moved, USER])
      await query(`delete from host_grants where user_id = any($1)`, [moved])
      await query(`delete from audit_log where action = 'hosting.grant' and target_user_id = any($1)`, [moved])
    }
  }
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of users) if (u.id) await deleteAccount(u)
  for (const id of roles) await query(`delete from instance_roles where id = $1`, [id])
  await query(`delete from audit_log where category = 'roles' and action like 'instance-role.%' and details->>'role' like 'Host % ${T}'`)
  await finish()
}
