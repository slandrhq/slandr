// Registration: the invite-only gate on sign-up, instance and server invites
// used to sign up, first-run setup refusal, instance roles, and the
// /api/instance admin routes.
import {
  check, finish, http, cookieOf, signUp, signIn, deleteAccount, cleanupLeftovers, connect, query, sleep,
  fixtureInvite, deleteInvite, PASSWORD, T, setRank, ORIGIN, checkAnswer } from './helpers.mjs'

const P = 'it-reg'
await cleanupLeftovers(P)

const email = (tag) => `${P}-${tag}-${T}@test.local`
// Accepting the instance's front page (0.7.2), as helpers.mjs's signUp does: needed once it's written, harmless before;
// and the sign-up check answered when the instance asks it (0.10.0 k4c)
const register = async (tag, extra = {}) =>
  http(null, 'POST', '/api/auth/sign-up/email', { email: email(tag), password: PASSWORD, name: `Reg ${tag}`, acceptAbout: true, ...extra }, await checkAnswer('sign-up'))
const useCount = async (id) => (await query(`select use_count from invites where id = $1`, [id]))[0]?.use_count
// 'creator', or the name of the instance role they hold
const roleOf = async (id) => (await query(`select case when u.role = 'creator' then 'creator' else r.name end as rank from "user" u left join instance_roles r on r.id = u.instance_role_id where u.id = $1`, [id]))[0]?.rank
const rankOf = async (cookie) => (await http(cookie, 'GET', '/api/instance/me')).json?.access
const accounts = async (tag) => Number((await query(`select count(*) from "user" where email = $1`, [email(tag)]))[0].count)

const [original] = await query(`select open_registration, server_invites_create_accounts, server_invite_sign_ups from instance_settings where id = 1`)
const created = [] // accounts made outside signUp(), deleted at the end
const fixtures = []
const fixture = async (opts) => { const f = await fixtureInvite(opts); fixtures.push(f.id); return f }

try {
  // ------------------------------------------------------------ public info
  const info = await http(null, 'GET', '/api/instance')
  check('instance info is public', 200, info.status)
  check('instance info shape', ['about', 'attachmentLimitMb', 'botsPerAccount', 'callLimits', 'defaultServerSlots', 'e2eeEnabled', 'emailEnabled', 'emailVerification', 'gifSearch', 'hasPublicServers', 'landingPage', 'language', 'languages', 'linkPreviews', 'loosePreviews', 'name', 'openRegistration', 'privacy', 'publicServers', 'screenSharesPerChannel', 'serverGroupInvites', 'serverInviteSignUps', 'serverInvitesCreateAccounts', 'setupComplete', 'signInProviders', 'signUpCheck', 'turnDomain', 'version', 'videoQuality', 'visitorPage', 'voiceEnabled', 'voiceQuality', 'whoRunsLine'], Object.keys(info.json.instance).sort())
  check('instance is set up', true, info.json.instance.setupComplete)

  // Registration must be closed for the gate checks; the admin section
  // below opens it briefly and it's restored at the end.
  await query(`update instance_settings set open_registration = false where id = 1`)

  // ------------------------------------------------------------ the gate
  const closed = await register('closed')
  check('sign-up without an invite is refused', 403, closed.status)
  check('refusal says invite-only', true, /invite-only/i.test(closed.json?.message ?? ''))
  check('no account created', 0, await accounts('closed'))

  check('setup sign-up refused once set up', 409, (await register('setup', { instanceName: 'Hijack' })).status)
  check('instance name unchanged', info.json.instance.name, (await http(null, 'GET', '/api/instance')).json.instance.name)
  check('unknown invite code', 404, (await register('unknown', { inviteCode: 'aaaaa-aaaaa' })).status)
  check('malformed invite code', 400, (await register('malformed', { inviteCode: 'no way!' })).status)
  // A word could be a server's own link (0.9.2), so it's looked up like a code.
  check('a word nobody took', 404, (await register('word', { inviteCode: 'nope' })).status)

  const expired = await fixture({ expiresAt: new Date(Date.now() - 1000) })
  const expiredRes = await register('expired', { inviteCode: expired.code })
  check('expired invite refused', 410, expiredRes.status)
  check('expired invite: message', 'This invite has expired', expiredRes.json?.message)
  check('expired invite: no use taken', 0, await useCount(expired.id))

  // ------------------------------------------------------------ instance invite
  const two = await fixture({ maxUses: 2 })
  const preview = await http(null, 'GET', `/api/invites/${two.code}`)
  check('instance invite preview', ['instance', null], [preview.json?.kind, preview.json?.server])
  check('instance invite preview names the instance', info.json.instance.name, preview.json?.instance?.name)

  // A key no page sends is refused at the door, 400 Validation failed, with no account made and no invite use taken
  // (0.10.0 F9a: SignUpSchema is strict; before, role and the rest were left out and the account made)
  const strays = []
  for (const extra of [{ role: 'creator' }, { isAdmin: true }, { emailVerified: true }]) {
    const r = await register('x', { inviteCode: two.code, ...extra })
    strays.push([Object.keys(extra)[0], r.status, r.json?.message])
  }
  check('a sign-up naming role, isAdmin or emailVerified is refused, and makes no account', [[['role', 400, 'Validation failed'], ['isAdmin', 400, 'Validation failed'], ['emailVerified', 400, 'Validation failed']], 0, 0],
    [strays, await accounts('x'), await useCount(two.id)])
  const X = await register('x', { inviteCode: two.code })
  check('sign-up with an instance invite', 200, X.status)
  const xUser = { id: X.json.user.id, email: email('x'), cookie: cookieOf(X) }
  created.push(xUser)
  check('invite use taken', 1, await useCount(two.id))
  check('a User, as the invite makes', 'User', await roleOf(xUser.id))
  check('instance access reports the role', [false, 'User', 0], await rankOf(xUser.cookie).then((a) => [a?.isCreator, a?.role?.name, a?.permissions]))
  check('instance invite joins no server', [], (await http(xUser.cookie, 'GET', '/api/servers')).json.servers)
  check('update-user cannot set role', 400, (await http(xUser.cookie, 'POST', '/api/auth/update-user', { role: 'creator' })).status)
  check('nor the instance role', 400, (await http(xUser.cookie, 'POST', '/api/auth/update-user', { instanceRoleId: (await query(`select id from instance_roles where builtin = 'admin'`))[0].id })).status)
  // …nor any key update-user doesn't take (0.10.0 F9a: before, 200 with the key left out), beside a real change or alone
  check('nor a key update-user doesn\'t take, alone or beside a real change (isAdmin, emailVerified)', [400, 400, 400],
    [(await http(xUser.cookie, 'POST', '/api/auth/update-user', { isAdmin: true })).status, (await http(xUser.cookie, 'POST', '/api/auth/update-user', { emailVerified: true })).status,
      (await http(xUser.cookie, 'POST', '/api/auth/update-user', { bio: 'mine', isAdmin: true })).status])
  check('role still User', 'User', await roleOf(xUser.id))
  check('accepting an instance invite while signed in', 409, (await http(xUser.cookie, 'POST', `/api/invites/${two.code}/accept`)).status)

  // A sign-up that fails after the gate (email taken) gives its use back.
  const dup = await register('x', { inviteCode: two.code })
  check('duplicate email refused', 422, dup.status)
  check('failed sign-up released the use', 1, await useCount(two.id))

  // Five people race for one use.
  const single = await fixture({ maxUses: 1 })
  const race = await Promise.all([0, 1, 2, 3, 4].map((i) => register(`race${i}`, { inviteCode: single.code })))
  const winners = race.filter((r) => r.status === 200)
  check('single-use invite: exactly one sign-up wins', 1, winners.length)
  check('single-use invite: losers get 410', 4, race.filter((r) => r.status === 410).length)
  check('single-use invite: used once', 1, await useCount(single.id))
  for (const w of winners) created.push({ id: w.json.user.id, email: w.json.user.email, cookie: cookieOf(w) })

  // ------------------------------------------------------------ server invite
  const A = await signUp(P, 'owner')
  const server = (await http(A.cookie, 'POST', '/api/servers', { name: 'Reg Server' })).json
  const serverId = server.server.id
  const code = (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, { maxUses: 5 })).json.invite.code
  const [serverInvite] = await query(`select id from invites where code = $1`, [code])

  const sock = await connect(A)
  const joinedEvents = []
  sock.on('member:joined', (e) => joinedEvents.push(e))
  await sleep(300)

  const S = await register('s', { inviteCode: code })
  check('sign-up with a server invite', 200, S.status)
  const sUser = { id: S.json.user.id, email: email('s'), cookie: cookieOf(S) }
  created.push(sUser)
  await sleep(500)
  check('server invite: joined the server', [serverId], (await http(sUser.cookie, 'GET', '/api/servers')).json.servers.map((s) => s.id))
  check('server invite: holds @everyone', 1, Number((await query(
    `select count(*) from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = $1 and r.name = '@everyone'`, [sUser.id]))[0].count))
  check('server invite: members hear member:joined', [sUser.id], joinedEvents.map((e) => e.member.id))
  const landing = await http(sUser.cookie, 'POST', `/api/invites/${code}/accept`)
  check('accept after signing up finds the landing channel', [true, server.defaultChannelId], [landing.json?.alreadyMember, landing.json?.channelId])
  check('accept after signing up takes no extra use', 1, await useCount(serverInvite.id))
  sock.disconnect()

  // ------------------------------------------------------------ admin routes
  check('signed out: settings', 401, (await http(null, 'PATCH', '/api/instance', { openRegistration: true })).status)
  check('signed out: instance invites', 401, (await http(null, 'GET', '/api/instance/invites')).status)
  check('user: settings', 403, (await http(A.cookie, 'PATCH', '/api/instance', { openRegistration: true })).status)
  check('user: list instance invites', 403, (await http(A.cookie, 'GET', '/api/instance/invites')).status)
  check('user: create instance invite', 403, (await http(A.cookie, 'POST', '/api/instance/invites', {})).status)
  check('registration still closed', false, (await http(null, 'GET', '/api/instance')).json.instance.openRegistration)

  // No Users page yet to promote someone, so make the admin in the database.
  const admin = await signUp(P, 'admin')
  await setRank(admin.id, 'admin')
  check('admin: instance access reports the role', 'Admin', (await rankOf(admin.cookie))?.role?.name)

  const made = await http(admin.cookie, 'POST', '/api/instance/invites', { maxUses: 3, expiresInHours: 24 })
  check('admin: create instance invite', [201, null, 3], [made.status, made.json?.invite?.serverId, made.json?.invite?.maxUses])
  check('admin: bad expiry refused', 400, (await http(admin.cookie, 'POST', '/api/instance/invites', { expiresInHours: 5 })).status)
  const list = (await http(admin.cookie, 'GET', '/api/instance/invites')).json.invites
  check('admin: list has the new invite', true, list.some((i) => i.code === made.json.invite.code && i.creator.id === admin.id))
  check('admin: list holds instance invites only', false, list.some((i) => i.code === code))
  check('admin: server invite not deletable here', 404, (await http(admin.cookie, 'DELETE', `/api/instance/invites/${serverInvite.id}`)).status)

  const viaAdmin = await register('viaadmin', { inviteCode: made.json.invite.code })
  check('sign-up with the admin\'s invite', 200, viaAdmin.status)
  created.push({ id: viaAdmin.json.user.id, email: email('viaadmin'), cookie: cookieOf(viaAdmin) })
  check('admin: revoke', 204, (await http(admin.cookie, 'DELETE', `/api/instance/invites/${made.json.invite.id}`)).status)
  check('revoked invite no longer signs up', 404, (await register('revoked', { inviteCode: made.json.invite.code })).status)

  // The name is the domain (CLIENT_URL's host), not a setting.
  const renamed = await http(admin.cookie, 'PATCH', '/api/instance', { name: 'Elsewhere' })
  check('admin: the name can\'t be changed', [200, new URL(ORIGIN).hostname], [renamed.status, renamed.json?.instance?.name])
  check('the instance is named for its domain', new URL(ORIGIN).hostname, (await http(null, 'GET', '/api/instance')).json.instance.name)
  const opened = await http(admin.cookie, 'PATCH', '/api/instance', { openRegistration: true })
  check('admin: open registration', [200, true], [opened.status, opened.json?.instance?.openRegistration])
  const open = await register('open')
  check('open registration: sign-up without invite', 200, open.status)
  if (open.status === 200) created.push({ id: open.json.user.id, email: email('open'), cookie: cookieOf(open) })
  check('open registration: still no setup sign-up', 409, (await register('setup2', { instanceName: 'Hijack' })).status)
  check('admin: close registration', false, (await http(admin.cookie, 'PATCH', '/api/instance', { openRegistration: false })).json?.instance?.openRegistration)
  check('closed again', 403, (await register('closed2')).status)

  // ------------------------------------------------------------ server invites and accounts (0.10.0, S80)
  // Instance admin → Access: whether a server's invite (or a public server's Join link) makes an account while
  // registration is invite-only, and how many each one may. On with no limit by default, as before.
  check('by default server invites create accounts, with no limit', [true, null], [(await http(null, 'GET', '/api/instance')).json.instance.serverInvitesCreateAccounts, (await http(null, 'GET', '/api/instance')).json.instance.serverInviteSignUps])
  check('a member can’t change it', 403, (await http(sUser.cookie, 'PATCH', '/api/instance', { serverInvitesCreateAccounts: false })).status)
  check('only the limits Access offers', 400, (await http(admin.cookie, 'PATCH', '/api/instance', { serverInviteSignUps: 7 })).status)
  const off = await http(admin.cookie, 'PATCH', '/api/instance', { serverInvitesCreateAccounts: false })
  check('turned off, and everyone is told', [200, false], [off.status, off.json?.instance?.serverInvitesCreateAccounts])
  const sInvite = (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite
  const [sRow] = await query(`select id from invites where code = $1`, [sInvite.code])
  const refusedS = await register('noacct', { inviteCode: sInvite.code })
  check('then a server invite makes no account, and says so', [403, 'SERVER_INVITE_NO_ACCOUNTS', true], [refusedS.status, refusedS.json?.code, /sign in to join/.test(refusedS.json?.message ?? '')])
  check('…no account, no use taken', [0, 0], [await accounts('noacct'), await useCount(sRow.id)])
  check('…and its page says so to someone signed out', true, (await http(null, 'GET', `/api/invites/${sInvite.code}`)).json?.noNewAccounts)
  check('…but not to someone signed in, who joins with it', [false, 200], [(await http(xUser.cookie, 'GET', `/api/invites/${sInvite.code}`)).json?.noNewAccounts, (await http(xUser.cookie, 'POST', `/api/invites/${sInvite.code}/accept`)).status])
  const inst = await fixture({ maxUses: 1 })
  const viaInstance = await register('viainst', { inviteCode: inst.code })
  check('an instance invite still makes one', 200, viaInstance.status)
  if (viaInstance.status === 200) created.push({ id: viaInstance.json.user.id, email: email('viainst'), cookie: cookieOf(viaInstance) })
  // A host invite in a server isn't held back by the switch (the Admins' own way to new Hosts)
  const hostInvite = await fixture({ serverId, maxUses: 3, grantsHost: true })
  const viaHost = await register('viahost', { inviteCode: hostInvite.code })
  check('a host invite in a server still makes one, a Host', [200, 'Host'], [viaHost.status, viaHost.status === 200 ? await roleOf(viaHost.json.user.id) : null])
  if (viaHost.status === 200) created.push({ id: viaHost.json.user.id, email: email('viahost'), cookie: cookieOf(viaHost) })
  // …but only while it still makes a Host: a Host's host invite, made while Hosts invite Hosts was on, is an ordinary
  // invite once that's off, and the switch holds it back
  const hostingWas = (await http(admin.cookie, 'GET', '/api/instance/hosting')).json.settings.invite
  await http(admin.cookie, 'PUT', '/api/instance/hosting', { invite: { on: true, perMonth: 2, oneGeneration: false } })
  const hostsOwn = await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, { maxUses: 1, grantsHost: true, expiresInHours: 168 })
  await http(admin.cookie, 'PUT', '/api/instance/hosting', { invite: { on: false } })
  const viaHostsOwn = await register('viahostsown', { inviteCode: hostsOwn.json?.invite?.code })
  check('a Host’s host invite made while Hosts invite Hosts was on, then that turned off: refused like any server invite', [201, 403, 'SERVER_INVITE_NO_ACCOUNTS'], [hostsOwn.status, viaHostsOwn.status, viaHostsOwn.json?.code])
  if (viaHostsOwn.status === 200) created.push({ id: viaHostsOwn.json.user.id, email: email('viahostsown'), cookie: cookieOf(viaHostsOwn) })
  await http(admin.cookie, 'PUT', '/api/instance/hosting', { invite: { on: hostingWas.on, perMonth: hostingWas.perMonth, oneGeneration: hostingWas.oneGeneration } })
  await http(admin.cookie, 'PATCH', '/api/instance', { openRegistration: true })
  const whileOpen = await register('whileopen', { inviteCode: sInvite.code })
  check('with registration open, a server invite makes one anyway (anyone may then)', 200, whileOpen.status)
  if (whileOpen.status === 200) created.push({ id: whileOpen.json.user.id, email: email('whileopen'), cookie: cookieOf(whileOpen) })
  await http(admin.cookie, 'PATCH', '/api/instance', { openRegistration: false })
  // a limit on each
  const capped = await http(admin.cookie, 'PATCH', '/api/instance', { serverInvitesCreateAccounts: true, serverInviteSignUps: 1 })
  check('each server invite may make one account', [200, true, 1], [capped.status, capped.json?.instance?.serverInvitesCreateAccounts, capped.json?.instance?.serverInviteSignUps])
  const fresh = (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite
  const [freshRow] = await query(`select id from invites where code = $1`, [fresh.code])
  const rush = await Promise.all([0, 1, 2, 3].map((i) => register(`cap${i}`, { inviteCode: fresh.code })))
  const made1 = rush.filter((r) => r.status === 200)
  for (const w of made1) created.push({ id: w.json.user.id, email: w.json.user.email, cookie: cookieOf(w) })
  check('four at once through it: one account, three told it has made all it may', [1, 3], [made1.length, rush.filter((r) => r.json?.code === 'INVITE_SIGN_UPS_USED').length])
  check('…one use taken, one sign-up counted', [1, 1], [await useCount(freshRow.id), (await query(`select sign_ups from invites where id = $1`, [freshRow.id]))[0].sign_ups])
  check('…its page says so to someone signed out', true, (await http(null, 'GET', `/api/invites/${fresh.code}`)).json?.noNewAccounts)
  check('…and someone with an account still joins with it', 200, (await http(xUser.cookie, 'POST', `/api/invites/${fresh.code}/accept`)).status)
  const dupCap = await register('x', { inviteCode: (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code })
  check('a sign-up that fails after the gate gives its sign-up back', [422, 0], [dupCap.status, (await query(`select sign_ups from invites where server_id = $1 order by created_at desc limit 1`, [serverId]))[0].sign_ups])
  // …and a host invite counts towards the limit like any server invite (it made one above, from 0.10.0 on)
  const hostCapped = await register('hostcap', { inviteCode: hostInvite.code })
  check('a host invite past the limit makes no more accounts', [403, 'INVITE_SIGN_UPS_USED'], [hostCapped.status, hostCapped.json?.code])
  const audited = await query(`select details from audit_log where action = 'instance.settings' and actor_id = $1 order by created_at`, [admin.id])
  check('changes are in the audit log', true, audited.some((a) => a.details?.serverInvitesCreateAccounts === false) && audited.some((a) => a.details?.serverInviteSignUps === 1))
  await http(admin.cookie, 'PATCH', '/api/instance', { serverInvitesCreateAccounts: true, serverInviteSignUps: null })

  // ------------------------------------------------------------ cleanup
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [...created, A, admin]) {
    const res = await deleteAccount(u.cookie ? u : await signIn(u.email))
    if (res.status !== 200) console.log(`(could not delete ${u.email}: ${res.status})`)
  }
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  await query(`update instance_settings set open_registration = $1, server_invites_create_accounts = $2, server_invite_sign_ups = $3 where id = 1`,
    [original.open_registration, original.server_invites_create_accounts, original.server_invite_sign_ups])
  for (const id of fixtures) await deleteInvite(id)
}
await finish()
