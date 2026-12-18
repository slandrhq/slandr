// Instance roles and the Users page (6.1): roles with permission bits, the
// rank rule (only below you; Add admins gives your own role, Remove admins
// takes it away), slots, avatar removal, restore, resets, handing on the
// Creator, live access updates and audit entries.
//
// The tests don't have the real Creator's password, so a test account is
// made a (second) Creator for the Creator-only steps and deleted after.
import { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, query, connect, sleep, setRank, notConfirmed, confirm } from './helpers.mjs'

const P = 'it-iadmin'
const T0 = Date.now()
await cleanupLeftovers(P)

const B = { MANAGE_USERS: 1, ADD_ADMINS: 2, REMOVE_ADMINS: 4, RESET_PASSWORDS: 8, REMOVE_AVATARS: 16, MANAGE_ROLES: 32, OWN_SERVERS: 64, UNLIMITED_SERVERS: 128, HOST_INVITES: 256, VIEW_AUDIT_LOG: 2048 }

const T = await signUp(P, 'creator', 'Temp Creator'), A = await signUp(P, 'admin', 'Ada Admin'), A2 = await signUp(P, 'admin2', 'Abe Admin'),
  H = await signUp(P, 'host', 'Hal Host'), U = await signUp(P, 'user', 'Uma User', { host: false })
const users = [T, A, A2, H, U]
const sockets = []
let adminRoleId, adminPermsBefore

try {
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [T.id])
  await setRank(A.id, 'admin'); await setRank(A2.id, 'admin'); await setRank(H.id, 'host')
  const roles = async (who = A) => (await http(who.cookie, 'GET', '/api/instance/roles')).json.roles
  const byName = async (name) => (await roles()).find((r) => r.name === name)
  const me = async (who) => (await http(who.cookie, 'GET', '/api/instance/me')).json.access
  const patchUser = (who, target, body) => http(who.cookie, 'PATCH', `/api/instance/users/${target.id}`, body)
  const admin = await byName('Admin'), host = await byName('Host'), usr = await byName('User')
  adminRoleId = admin.id; adminPermsBefore = admin.permissions

  // ------------------------------------------------------------ roles
  check('seeded roles, highest first', ['Admin', 'Host', 'User'], (await roles()).filter((r) => r.builtin).map((r) => r.name))
  check('Admins can promote but not demote Admins by default', [true, false], [(admin.permissions & B.ADD_ADMINS) !== 0, (admin.permissions & B.REMOVE_ADMINS) !== 0])
  check('users see no roles', 403, (await http(U.cookie, 'GET', '/api/instance/roles')).status)
  check('a role needs a name', 400, (await http(A.cookie, 'POST', '/api/instance/roles', { name: ' ', permissions: 0 })).status)
  check('only permissions you hold', 403, (await http(A.cookie, 'POST', '/api/instance/roles', { name: 'Too much', permissions: B.REMOVE_ADMINS })).status)
  const made = await http(A.cookie, 'POST', '/api/instance/roles', { name: 'Support', permissions: B.RESET_PASSWORDS | B.VIEW_AUDIT_LOG })
  // bit: instance MANAGE_ROLES granted
  check('an Admin creates a role', 201, made.status)
  const order = (await roles()).map((r) => r.name)
  check('placed just below theirs', ['Admin', 'Support', 'Host', 'User'], order.filter((n) => ['Admin', 'Support', 'Host', 'User'].includes(n)))
  const support = made.json.role
  check('not their own role', 403, (await http(A.cookie, 'PATCH', `/api/instance/roles/${admin.id}`, { name: 'Boss' })).status)
  check('roles below them', 200, (await http(A.cookie, 'PATCH', `/api/instance/roles/${support.id}`, { name: 'Helpdesk' })).status)
  const adminNow = await byName('Admin')
  const movable = (await roles()).filter((r) => r.position < adminNow.position && r.builtin !== 'user')
  const newOrder = [host.id, support.id, ...movable.map((r) => r.id).filter((id) => id !== host.id && id !== support.id)]
  check('reorder below them', 204, (await http(A.cookie, 'PUT', '/api/instance/roles/order', { roleIds: newOrder })).status)
  check('every role below them, once', 400, (await http(A.cookie, 'PUT', '/api/instance/roles/order', { roleIds: [host.id] })).status)
  check('Host above Helpdesk now', true, (await byName('Host')).position > (await byName('Helpdesk')).position)
  check('seeded roles stay', 400, (await http(A.cookie, 'DELETE', `/api/instance/roles/${host.id}`)).status)
  // bit: instance MANAGE_ROLES refused
  check('Hosts cannot manage roles', 403, (await http(H.cookie, 'POST', '/api/instance/roles', { name: 'Nope' })).status)

  // ------------------------------------------------------------ users
  const list = await http(A.cookie, 'GET', '/api/instance/users')
  const row = (u) => list.json.users.find((x) => x.id === u.id)
  check('the Users list', [200, 'Hal Host', 'Host', 25], [list.status, row(H).name, row(H).role.name, row(H).serverLimit])
  check('the Creator has no role and no limit', [true, null, null], [row(T).isCreator, row(T).role, row(T).serverLimit])
  check('Users see no user list', 403, (await http(U.cookie, 'GET', '/api/instance/users')).status)

  const uSocket = await connect(U)
  sockets.push(uSocket)
  let told = 0
  uSocket.on('instance:access', () => told++)
  // bit: instance MANAGE_USERS granted
  check('an Admin makes a User a Host', 204, (await patchUser(A, U, { roleId: host.id })).status)
  await sleep(300)
  check('their access follows, live', ['Host', 1], [(await me(U)).role.name, told])
  check('into the custom role', 204, (await patchUser(A, U, { roleId: support.id })).status)
  // Without Add admins (0.10.0, K2: the Creator takes it off the Admin role a moment), not your own role
  check('(the Creator takes Add admins off the Admin role)', 200, (await http(T.cookie, 'PATCH', `/api/instance/roles/${admin.id}`, { permissions: admin.permissions & ~B.ADD_ADMINS })).status)
  // bit: instance ADD_ADMINS refused
  check('Add admins off: cannot give your own role', [403, 'Helpdesk'], [(await patchUser(A, U, { roleId: admin.id })).status, (await me(U)).role?.name])
  await http(T.cookie, 'PATCH', `/api/instance/roles/${admin.id}`, { permissions: adminPermsBefore })
  // bit: instance ADD_ADMINS granted
  check('Add admins: give your own role', 204, (await patchUser(A, U, { roleId: admin.id })).status)
  // bit: instance REMOVE_ADMINS refused
  check('Remove admins off: cannot demote an Admin', 403, (await patchUser(A, U, { roleId: usr.id })).status)
  check('not your own role', 400, (await patchUser(A, A, { roleId: usr.id })).status)
  check('not the Creator', 403, (await patchUser(A, T, { roleId: usr.id })).status)
  // bit: instance MANAGE_USERS refused
  check('no permission, no change', 403, (await patchUser(H, U, { roleId: usr.id })).status)

  // The Creator gives Admins Remove admins; now an Admin can demote one.
  check('the Creator edits the Admin role', 200, (await http(T.cookie, 'PATCH', `/api/instance/roles/${admin.id}`, { permissions: admin.permissions | B.REMOVE_ADMINS })).status)
  // bit: instance REMOVE_ADMINS granted
  check('with Remove admins: demote an Admin', 204, (await patchUser(A, U, { roleId: usr.id })).status)
  check('but never to above their own', 403, (await patchUser(U, A, { roleId: usr.id })).status)
  await http(T.cookie, 'PATCH', `/api/instance/roles/${admin.id}`, { permissions: adminPermsBefore })

  // Slots.
  check('set slots', 204, (await patchUser(A, H, { serverSlots: 3 })).status)
  check('they apply', 3, (await http(H.cookie, 'GET', '/api/users/me/ownership')).json.limit)
  check('back to the default', 204, (await patchUser(A, H, { serverSlots: null })).status)
  check('slots are limited', 400, (await patchUser(A, H, { serverSlots: 1000 })).status)
  // Unlimited servers in a role of its own (0.10.0, K2), not the Creator's: no limit
  const unlimited = (await http(T.cookie, 'POST', '/api/instance/roles', { name: 'Unlimited', permissions: B.OWN_SERVERS | B.UNLIMITED_SERVERS })).json.role
  await patchUser(T, H, { roleId: unlimited.id })
  // bit: instance UNLIMITED_SERVERS granted
  check('a role with Unlimited servers: no limit', [null, 'Unlimited'], await http(H.cookie, 'GET', '/api/users/me/ownership').then((r) => [r.json.limit, r.json.role]))
  await patchUser(T, H, { roleId: host.id })
  await http(T.cookie, 'DELETE', `/api/instance/roles/${unlimited.id}`)

  // ------------------------------------------------------------ a role's permissions (0.10.0 F9, S67)
  // The Creator, 20 at once of each: past the column (a signed 32-bit integer), not an integer, negative. Each was a
  // 500 ("integer out of range") for the large ones
  const ALL = (1 << 23) - 1   // bits 0–22, every instance permission there is (packages/interface)
  const rolesBefore = (await query(`select count(*)::int as n from instance_roles`))[0].n
  const bad = [2 ** 31, 2 ** 40, 2 ** 53 - 1, -1, 1.5]
  const scratch = (await http(T.cookie, 'POST', '/api/instance/roles', { name: 'S67 scratch', permissions: B.OWN_SERVERS })).json.role
  const flood = await Promise.all([
    ...bad.flatMap((p) => Array.from({ length: 20 }, (_, i) => http(T.cookie, 'POST', '/api/instance/roles', { name: `S67 ${i}`, permissions: p }))),
    ...Array.from({ length: 20 }, () => http(T.cookie, 'PATCH', `/api/instance/roles/${scratch.id}`, { permissions: 2 ** 31 })),
  ])
  check('120 roles at once with permissions past 2^31 - 1, negative or not whole, as the Creator: 120 × 400, no 500',
    { 400: 120 }, flood.reduce((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {}))
  check('…no role made, the one changed as it was', [rolesBefore + 1, B.OWN_SERVERS],
    [(await query(`select count(*)::int as n from instance_roles`))[0].n, (await query(`select permissions from instance_roles where id = $1`, [scratch.id]))[0].permissions])
  const unknown = await Promise.all([1 << 23, 1 << 24, 1 << 30].map((p) => http(T.cookie, 'POST', '/api/instance/roles', { name: `S67 bit ${p}`, permissions: p })))
  check('a bit that is no permission (23, and Candr’s 24–30): 400 UNKNOWN_PERMISSION, nothing made',
    [Array(3).fill([400, 'UNKNOWN_PERMISSION', 'That permission doesn’t exist here.']), 0],
    [unknown.map((r) => [r.status, r.json?.code, r.json?.message]), (await query(`select count(*)::int as n from instance_roles where name like 'S67 bit %'`))[0].n])
  check('…nor added by a change', [400, 'UNKNOWN_PERMISSION'], (({ status, json }) => [status, json?.code])(await http(T.cookie, 'PATCH', `/api/instance/roles/${scratch.id}`, { permissions: B.OWN_SERVERS | (1 << 23) })))
  // Honest use: every permission there is; and a stray bit already stored (only the Creator could have) stays through the
  // Roles page's PATCH, which sends the whole value back
  const everything = await http(T.cookie, 'POST', '/api/instance/roles', { name: 'S67 all', permissions: ALL })
  check('a role with every instance permission is made', [201, ALL], [everything.status, everything.json?.role?.permissions])
  await query(`update instance_roles set permissions = $2 where id = $1`, [scratch.id, B.OWN_SERVERS | (1 << 23)])
  const kept = await http(T.cookie, 'PATCH', `/api/instance/roles/${scratch.id}`, { name: 'S67 renamed', permissions: B.OWN_SERVERS | (1 << 23) | B.VIEW_AUDIT_LOG })
  check('a stray bit already on a role stays when the page saves it renamed with one more permission', [200, B.OWN_SERVERS | (1 << 23) | B.VIEW_AUDIT_LOG], [kept.status, kept.json?.role?.permissions])
  for (const r of [scratch, everything.json?.role]) if (r) await http(T.cookie, 'DELETE', `/api/instance/roles/${r.id}`)

  // Avatar, restore, reset.
  await query(`update "user" set image = '/media/avatars/${H.id}/${'a'.repeat(32)}.webp' where id = $1`, [H.id])
  // bit: instance REMOVE_AVATARS refused
  check('without Remove avatars, no removing one', [403, true], [(await http(U.cookie, 'DELETE', `/api/instance/users/${H.id}/avatar`)).status, !!(await query(`select image from "user" where id = $1`, [H.id]))[0].image])
  // bit: instance REMOVE_AVATARS granted
  check('remove an avatar', 204, (await http(A.cookie, 'DELETE', `/api/instance/users/${H.id}/avatar`)).status)
  check('gone', null, (await query(`select image from "user" where id = $1`, [H.id]))[0].image)
  check('nothing left to remove', 404, (await http(A.cookie, 'DELETE', `/api/instance/users/${H.id}/avatar`)).status)
  await query(`update "user" set deactivated_at = now() - interval '60 days' where id = $1`, [U.id])
  check('restore a deactivated account', 204, (await http(A.cookie, 'POST', `/api/instance/users/${U.id}/restore`)).status)
  check('restored', null, (await query(`select deactivated_at from "user" where id = $1`, [U.id]))[0].deactivated_at)
  check('only deactivated ones', 409, (await http(A.cookie, 'POST', `/api/instance/users/${U.id}/restore`)).status)
  const [{ email_enabled: emailOn }] = await query(`select email_enabled from instance_settings`)
  const link = await http(A.cookie, 'POST', `/api/instance/users/${H.id}/reset-password`, { method: 'link' })
  check('a reset link to hand over', [200, true], [link.status, /\/reset-password\?token=/.test(link.json?.url ?? '')])
  check('it works', 'Hal Host', (await http(null, 'GET', `/api/password-resets/token?token=${encodeURIComponent(new URL(link.json.url).searchParams.get('token'))}`)).json?.name)
  if (!emailOn) check('no emailed link without email', 409, (await http(A.cookie, 'POST', `/api/instance/users/${H.id}/reset-password`, { method: 'email' })).status)
  check('never the Creator', 403, (await http(A.cookie, 'POST', `/api/instance/users/${T.id}/reset-password`, {})).status)
  check('never yourself', 400, (await http(A.cookie, 'POST', `/api/instance/users/${A.id}/reset-password`, {})).status)
  check('not an Admin at your own level', 403, (await http(A.cookie, 'POST', `/api/instance/users/${A2.id}/reset-password`, {})).status)

  // ------------------------------------------------------------ Confirm it's you before admin power (0.9.18)
  // A borrowed Admin session could give a role below its own the admin permissions it holds, and that role to an
  // account the borrower controls: a way in that outlasts the session. Each asks Confirm it's you first; what gives
  // no admin power is as before.
  await notConfirmed(A)
  const refused = (r) => [r.status, r.json?.code]
  const CONFIRM = [403, 'CONFIRM_FIRST']
  check('a new role with an admin permission asks Confirm it’s you first, and none is made', [CONFIRM, 0],
    [refused(await http(A.cookie, 'POST', '/api/instance/roles', { name: 'Nope', permissions: B.RESET_PASSWORDS })), (await query(`select 1 from instance_roles where name = 'Nope'`)).length])
  check('…one without any is made as before', 201, (await http(A.cookie, 'POST', '/api/instance/roles', { name: 'Too much', permissions: B.OWN_SERVERS })).status)
  const helpdesk = await byName('Helpdesk')
  check('adding an admin permission to a role asks first, and nothing changes', [CONFIRM, helpdesk.permissions],
    [refused(await http(A.cookie, 'PATCH', `/api/instance/roles/${support.id}`, { permissions: helpdesk.permissions | B.MANAGE_USERS })), (await byName('Helpdesk')).permissions])
  check('…taking one away does not ask', 200, (await http(A.cookie, 'PATCH', `/api/instance/roles/${support.id}`, { permissions: B.RESET_PASSWORDS })).status)
  check('giving someone a role that runs the instance asks first', [CONFIRM, 'User'], [refused(await patchUser(A, U, { roleId: support.id })), (await me(U)).role.name])
  check('…giving one that doesn’t is as before', 204, (await patchUser(A, U, { roleId: host.id })).status)
  check('a reset link for someone asks first too', CONFIRM, refused(await http(A.cookie, 'POST', `/api/instance/users/${H.id}/reset-password`, { method: 'link' })))
  check('(confirmed, with the password)', 204, (await confirm(A)).status)
  check('…then it goes through', [204, 'Helpdesk'], [(await patchUser(A, U, { roleId: support.id })).status, (await me(U)).role.name])

  // ------------------------------------------------------------ E5: two-factor authentication asked for (0.9.18)
  const advised = async (who) => (await http(who.cookie, 'GET', '/api/instance/me')).json?.twoFactorAdvised === true
  check('Instance admin asks an Admin, and someone whose role opens it, to turn on 2FA; a Host isn’t asked', [true, true, false], [await advised(A), await advised(U), await advised(H)])
  await query(`update "user" set two_factor_enabled = true where id = $1`, [A.id])
  check('…and stops once it is on', false, await advised(A))
  await query(`update "user" set two_factor_enabled = false where id = $1`, [A.id])

  // Deleting a role: its holders become Users.
  await patchUser(A, U, { roleId: support.id })
  check('delete a role', 204, (await http(A.cookie, 'DELETE', `/api/instance/roles/${support.id}`)).status)
  check('its holders are Users', 'User', (await me(U)).role.name)

  // ------------------------------------------------------------ who sees emails (0.10.0 F9, S68; F9-D4)
  // Four roles that open Instance admin and act on no account by its address (View audit log, Manage access, Lock server
  // settings, Manage safety), and the three that do (Manage users, Reset passwords, Handle reports), one account in each;
  // 200 accounts besides, 3 deactivated for abuse and 2 flagged, and one open request to host. Each asks, 10 at once,
  // what the Users page, a member card, a badge's page and Hosting read
  await confirm(T)
  const crowdIds = Array.from({ length: 200 }, (_, i) => `${P}-crowd-${T0}-${i}`)
  await query(`insert into "user" (id, name, email, adult) select id, 'Crowd ' || n, $2 || n || '-' || $3 || '@test.local', n % 2 = 0 from unnest($1::text[]) with ordinality as c(id, n)`, [crowdIds, `${P}-crowd`, T0])
  const abusers = crowdIds.slice(0, 3), flaggedIds = crowdIds.slice(3, 5)
  await query(`update "user" set deactivated_at = now(), deactivated_by = $2 where id = any($1)`, [abusers, T.id])
  await query(`insert into instance_bans (user_id, reason, banned_by_id) select unnest($1::text[]), 'spam', $2`, [abusers, T.id])
  await query(`insert into ban_matches (user_id, banned_user_id, strength) select unnest($1::text[]), $2, 'strong'`, [flaggedIds, abusers[0]])
  await query(`insert into host_requests (user_id, note) values ($1, 'S68: may I host?')`, [crowdIds[10]])
  const KINDS = [['audit', B.VIEW_AUDIT_LOG], ['access', 512], ['locks', 1 << 18], ['safety', 1 << 21], ['users', B.MANAGE_USERS], ['resets', B.RESET_PASSWORDS], ['reports', 1 << 15]]
  const viewers = {}, seeRoles = []
  for (const [kind, bits] of KINDS) {
    const role = (await http(T.cookie, 'POST', '/api/instance/roles', { name: `S68 ${kind}`, permissions: bits })).json.role
    seeRoles.push(role)
    const v = await signUp(P, `see-${kind}`, `Viewer ${kind}`, { host: false })
    users.push(v)
    check(`(a role with ${kind} alone, given)`, 204, (await patchUser(T, v, { roleId: role.id })).status)
    viewers[kind] = v
  }
  viewers.creator = T
  const staffBadge = (await http(T.cookie, 'GET', '/api/instance/badges')).json.badges.find((b) => b.builtin === 'staff').id
  const asks = (v) => [
    http(v.cookie, 'GET', '/api/instance/users'), http(v.cookie, 'GET', `/api/instance/users/${abusers[0]}`),
    http(v.cookie, 'GET', `/api/instance/badges/${staffBadge}`), http(v.cookie, 'GET', '/api/instance/hosting/requests'),
  ]
  const seen = {}
  for (const kind of Object.keys(viewers)) {
    const answers = await Promise.all(Array.from({ length: 10 }, () => asks(viewers[kind])).flat())
    const [list, one, badge, hosting] = answers.slice(0, 4)
    const crowd = list.json.users.filter((u) => u.id.startsWith(`${P}-crowd-${T0}-`))
    seen[kind] = {
      statuses: [...new Set(answers.map((r) => r.status))].sort(),
      hits: answers.reduce((n, r) => n + (JSON.stringify(r.json ?? {}).match(/@test\.local/g)?.length ?? 0), 0),
      emails: crowd.filter((u) => u.email?.endsWith('@test.local')).length,
      hidden: crowd.filter((u) => u.email === null && u.emailHidden === true).length,
      forAbuse: crowd.filter((u) => u.forAbuse).length, flagged: crowd.filter((u) => u.flagged).length,
      adultKeys: crowd.filter((u) => 'adult' in u).length, oneAbuser: [one.json?.user?.forAbuse, 'adult' in (one.json?.user ?? {})],
      badgeEmails: (badge.json?.holders ?? []).filter((h) => h.email).length, hostingEmail: hosting.status === 200 ? hosting.json.open.find((r) => r.user.id === crowdIds[10])?.user.email ?? null : hosting.status,
    }
  }
  for (const kind of ['audit', 'access', 'locks', 'safety']) {
    check(`${kind} alone, 40 asks: no address anywhere, every email hidden, no abuse flags${kind === 'safety' ? ', the 18-or-older answer kept' : ' nor the 18-or-older answer'}`,
      { hits: 0, emails: 0, hidden: 200, forAbuse: 0, flagged: 0, adultKeys: kind === 'safety' ? 200 : 0, oneAbuser: [undefined, kind === 'safety'], badgeEmails: 0 },
      (({ hits, emails, hidden, forAbuse, flagged, adultKeys, oneAbuser, badgeEmails }) => ({ hits, emails, hidden, forAbuse, flagged, adultKeys, oneAbuser, badgeEmails }))(seen[kind]))
  }
  check('…and Hosting’s requests, which Manage access reads, name the asker without the address', [null, 403, 403, 403], [seen.access.hostingEmail, seen.audit.hostingEmail, seen.locks.hostingEmail, seen.safety.hostingEmail])
  for (const kind of ['users', 'resets', 'reports', 'creator']) {
    check(`${kind === 'creator' ? 'the Creator' : `${kind} alone`}: all 200 addresses, the 3 deactivated for abuse, the 2 flagged and every 18-or-older answer, as before`,
      { emails: 200, hidden: 0, forAbuse: 3, flagged: 2, adultKeys: 200, oneAbuser: [true, true] },
      (({ emails, hidden, forAbuse, flagged, adultKeys, oneAbuser }) => ({ emails, hidden, forAbuse, flagged, adultKeys, oneAbuser }))(seen[kind]))
  }
  check('…the badge page’s holders with their addresses, and (Manage users) the request’s', [true, true, true, `${P}-crowd11-${T0}@test.local`],
    [seen.users.badgeEmails > 0, seen.resets.badgeEmails > 0, seen.creator.badgeEmails > 0, seen.users.hostingEmail])
  check('every one of the 320 asks answered 200 (Hosting: 403 where it doesn’t open, as before)', true,
    Object.entries(seen).every(([kind, v]) => JSON.stringify(v.statuses) === JSON.stringify(['audit', 'locks', 'safety', 'resets', 'reports'].includes(kind) ? [200, 403] : [200])))
  // (the roles go again, their holders Users: a role the Creator makes goes to the top, and the Creator hands on only to that)
  for (const r of seeRoles) await http(T.cookie, 'DELETE', `/api/instance/roles/${r.id}`)
  await query(`delete from "user" where id = any($1)`, [crowdIds])

  // ------------------------------------------------------------ lifting the instance's ban follows the rank rule (0.10.0 F9, F9-D5)
  // As Restore does: any Manage users holder lifted any account's, their own rank's or a higher one's
  check('(the Creator deactivates an Admin for abuse)', 204, (await http(T.cookie, 'POST', `/api/instance/users/${A2.id}/deactivate`, { forAbuse: true, reason: 'F9-D5' })).status)
  const sameRank = await http(A.cookie, 'DELETE', `/api/instance/bans/${A2.id}`)
  check('an Admin can’t lift the instance’s ban of someone of their own rank', [403, 'You can only manage people whose role is below yours.', 1],
    [sameRank.status, sameRank.json?.message, (await query(`select count(*)::int as n from instance_bans where user_id = $1`, [A2.id]))[0].n])
  check('…the Creator can', [204, 0], [(await http(T.cookie, 'DELETE', `/api/instance/bans/${A2.id}`)).status, (await query(`select count(*)::int as n from instance_bans where user_id = $1`, [A2.id]))[0].n])
  check('(and restores them)', 204, (await http(T.cookie, 'POST', `/api/instance/users/${A2.id}/restore`)).status)
  A2.cookie = (await signIn(A2.email)).cookie

  // …and so does a deleted account's (a kept ban), on the ban's maker: any Manage users holder lifted any
  const keptBy = async (maker, n, tag) => (await query(
    `insert into kept_bans (server_id, name, reason, banned_by_id, banned_at) select null, $1 || '-' || g, 'F9-D5', $2, now() from generate_series(1, $3) g returning id`,
    [`${P}-kept-${tag}-${T0}`, maker, n])).map((r) => r.id)
  const keptLeft = async (ids) => (await query(`select count(*)::int as n from kept_bans where id = any($1)`, [ids]))[0].n
  const aboveA = [...await keptBy(T.id, 10, 'creator'), ...await keptBy(A2.id, 10, 'same')]
  const tries = await Promise.all(aboveA.map((id) => http(A.cookie, 'DELETE', `/api/instance/kept-bans/${id}`)))
  check('an Admin lifting 20 kept bans at once, 10 the Creator’s and 10 another Admin’s of their rank: 20 × 403, all 20 still there',
    [20, 'BAN_ABOVE_YOU', 'Only for bans made by someone whose role is below yours.', 20],
    [tries.filter((r) => r.status === 403).length, tries[0].json?.code, tries[0].json?.message, await keptLeft(aboveA)])
  const [byHost] = await keptBy(H.id, 1, 'host'), [byOwn] = await keptBy(A.id, 1, 'own'), [byGone] = await keptBy(null, 1, 'gone')
  check('…a Host’s, their own and one whose maker is gone they lift', [204, 204, 204],
    [(await http(A.cookie, 'DELETE', `/api/instance/kept-bans/${byHost}`)).status, (await http(A.cookie, 'DELETE', `/api/instance/kept-bans/${byOwn}`)).status,
      (await http(A.cookie, 'DELETE', `/api/instance/kept-bans/${byGone}`)).status])
  check('…its maker lifts their own, and the Creator lifts the Creator’s and an Admin’s', [204, 204, 204, 17],
    [(await http(A2.cookie, 'DELETE', `/api/instance/kept-bans/${aboveA[10]}`)).status, (await http(T.cookie, 'DELETE', `/api/instance/kept-bans/${aboveA[0]}`)).status,
      (await http(T.cookie, 'DELETE', `/api/instance/kept-bans/${aboveA[11]}`)).status, await keptLeft(aboveA)])
  await query(`delete from kept_bans where id = any($1)`, [aboveA])

  // …and everywhere a ban ends, it's the maker's rank that counts (decided 2026-11-05): lifting, Restore and
  // Not them. Accounts below an Admin, deactivated for abuse by the Creator (10) and by another Admin (10), each with a
  // new account flagged on its device, and a kept ban the Creator made with one too
  const madeIds = []
  const accounts = async (tag, n, { off = true } = {}) => {
    const ids = Array.from({ length: n }, (_, i) => `${P}-${tag}-${T0}-${i}`)
    await query(`insert into "user" (id, name, email, deactivated_at) select id, $2 || ' ' || n, $3 || n || '-' || $4 || '@test.local', case when $5 then now() end from unnest($1::text[]) with ordinality as c(id, n)`,
      [ids, tag, `${P}-${tag}`, T0, off])
    madeIds.push(...ids)
    return ids
  }
  const banBy = (ids, maker) => query(`insert into instance_bans (user_id, reason, banned_by_id) select unnest($1::text[]), 'F9 maker', $2`, [ids, maker])
  const flagFor = async (ids) => {
    const on = await accounts(`flag-${ids[0].split('-').at(-3)}`, ids.length, { off: false })
    return (await query(`insert into ban_matches (server_id, user_id, banned_user_id, strength) select null, u, b, 'strong' from unnest($1::text[], $2::text[]) as x(u, b) returning id`, [on, ids])).map((r) => r.id)
  }
  try {
    const byCreator = await accounts('bc', 10), byPeer = await accounts('bp', 10)
    await banBy(byCreator, T.id); await banBy(byPeer, A2.id)
    await query(`update instance_bans set review_due_at = now() - interval '1 day' where user_id = any($1)`, [[byCreator[0], byPeer[0]]])
    const above = [...byCreator, ...byPeer]
    const flags = [...await flagFor(byCreator), ...await flagFor(byPeer)]
    const [keptC] = (await query(`insert into kept_bans (server_id, name, reason, banned_by_id, banned_at) values (null, $1, 'F9 maker', $2, now()) returning id`, [`${P}-keptc-${T0}`, T.id])).map((r) => r.id)
    const [keptOn] = await accounts('kf', 1, { off: false })
    flags.push((await query(`insert into ban_matches (server_id, user_id, kept_ban_id, strength) values (null, $1, $2, 'strong') returning id`, [keptOn, keptC]))[0].id)
    const banned = async (ids) => (await query(`select count(*)::int as n from instance_bans where user_id = any($1)`, [ids]))[0].n
    const off = async (ids) => (await query(`select count(*)::int as n from "user" where id = any($1) and deactivated_at is not null`, [ids]))[0].n
    const waiting = async (ids) => (await query(`select count(*)::int as n from ban_matches where id = any($1) and status = 'waiting'`, [ids]))[0].n
    const words = 'Only for bans made by someone whose role is below yours.'
    const shape = (rs) => [rs.filter((r) => r.status === 403 && r.json?.code === 'BAN_ABOVE_YOU').length, rs[0].json?.message]

    const listed = async (who) => {
      const j = (await http(who.cookie, 'GET', '/api/instance/flagged')).json
      const f = j.flagged.filter((x) => flags.includes(x.id)), k = j.kept.filter((x) => x.id === keptC), r = j.review.filter((x) => above.includes(x.user.id))
      return [f.length, f.filter((x) => x.canChange).length, k.length, k.filter((x) => x.canChange).length, r.length, r.filter((x) => x.canChange).length, f[0]?.cantChange ?? null]
    }
    check('Reports → Flagged says so: for the Admin none of the 21 flags, the kept ban nor the 2 up for review, with the reason', [21, 0, 1, 0, 2, 0, words], await listed(A))
    check('…for the Creator all of them', [21, 21, 1, 1, 2, 2, null], await listed(T))
    const notThem = await Promise.all(flags.map((id) => http(A.cookie, 'POST', `/api/instance/flagged/${id}/dismiss`)))
    check('an Admin answers Not them to 21 flags at once, on the Creator’s and another Admin’s bans: 21 × 403, all 21 still waiting', [21, words, 21], [...shape(notThem), await waiting(flags)])
    const lifts = await Promise.all(above.map((id) => http(A.cookie, 'DELETE', `/api/instance/bans/${id}`)))
    check('…lifts the 20 bans at once: 20 × 403, all 20 still there', [20, words, 20], [...shape(lifts), await banned(above)])
    const restores = await Promise.all(above.map((id) => http(A.cookie, 'POST', `/api/instance/users/${id}/restore`)))
    check('…restores the 20 accounts at once: 20 × 403, refused whole (all 20 still deactivated and banned)', [20, words, 20, 20], [...shape(restores), await off(above), await banned(above)])

    // Honest use: its maker, the Creator, an Admin on a Host's ban, and anyone on one whose maker is gone
    const byHost = await accounts('bh', 2), byGone = await accounts('bg', 2)
    await banBy(byHost, H.id); await banBy(byGone, null)
    const [hostFlag] = await flagFor([byHost[0]]), [goneFlag] = await flagFor([byGone[0]])
    const honest = async (who, flag, liftId, restoreId) => [
      (await http(who.cookie, 'POST', `/api/instance/flagged/${flag}/dismiss`)).status, (await http(who.cookie, 'DELETE', `/api/instance/bans/${liftId}`)).status,
      (await http(who.cookie, 'POST', `/api/instance/users/${restoreId}/restore`)).status, await banned([liftId, restoreId]), await off([restoreId])]
    check('its maker answers Not them, lifts and restores (the ban and the account’s deactivation gone)', [204, 204, 204, 0, 0], await honest(A2, flags[11], byPeer[1], byPeer[2]))
    check('…the Creator, on the Creator’s', [204, 204, 204, 0, 0], await honest(T, flags[1], byCreator[1], byCreator[2]))
    check('…an Admin, on a Host’s', [204, 204, 204, 0, 0], await honest(A, hostFlag, byHost[0], byHost[1]))
    check('…an Admin, on one whose maker’s account is gone', [204, 204, 204, 0, 0], await honest(A, goneFlag, byGone[0], byGone[1]))
    check('…and the Creator answers Not them on the Creator’s kept ban', 204, (await http(T.cookie, 'POST', `/api/instance/flagged/${flags[20]}/dismiss`)).status)

    // Restore lifts the ban and reactivates in one transaction (F9b read, NIT 1): a reactivation that fails (forced here,
    // on this one account, by a trigger) leaves the ban, and an Admin below its maker is still refused after it
    const failing = byCreator[3]
    const fn = `f9b_fail_${T0}`
    await query(`create or replace function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'forced: reactivation fails'; end $$`)
    await query(`create trigger ${fn} before update of deactivated_at on "user" for each row when (old.id = '${failing}' and new.deactivated_at is null) execute function ${fn}()`)
    try {
      check('a Restore whose reactivation fails leaves the ban and the deactivation (500, 1 ban, still deactivated)', [500, 1, 1],
        [(await http(T.cookie, 'POST', `/api/instance/users/${failing}/restore`)).status, await banned([failing]), await off([failing])])
    } finally {
      await query(`drop trigger if exists ${fn} on "user"`); await query(`drop function if exists ${fn}()`)
    }
    check('…so an Admin below the ban’s maker is still refused it after', [403, 1, 1],
      [(await http(A.cookie, 'POST', `/api/instance/users/${failing}/restore`)).status, await banned([failing]), await off([failing])])
  } finally {
    await query(`delete from kept_bans where name = $1`, [`${P}-keptc-${T0}`])
    await query(`delete from "user" where id = any($1)`, [madeIds])
  }

  // ------------------------------------------------------------ the Creator
  check('only the Creator hands it on', 403, (await http(A.cookie, 'POST', `/api/instance/users/${A2.id}/make-creator`)).status)
  check('only to the top role', 400, (await http(T.cookie, 'POST', `/api/instance/users/${H.id}/make-creator`)).status)
  // Handing the whole instance on asks Confirm it's you first (0.9.18)
  await notConfirmed(T)
  check('handing it on asks the Creator to confirm it’s them first', [403, 'CONFIRM_FIRST', false],
    [...(({ status, json }) => [status, json?.code])(await http(T.cookie, 'POST', `/api/instance/users/${A.id}/make-creator`)), (await me(A)).isCreator])
  check('(confirmed)', 204, (await confirm(T)).status)
  check('hand it on to an Admin', 204, (await http(T.cookie, 'POST', `/api/instance/users/${A.id}/make-creator`)).status)
  check('they are the Creator; you take their role', [true, 'Admin'], [(await me(A)).isCreator, (await me(T)).role.name])

  // ------------------------------------------------------------ audit
  const log = await query(`select action from audit_log where actor_id = any($1) order by created_at`, [[A.id, T.id]])
  const actions = new Set(log.map((l) => l.action))
  check('everything is logged', true, ['instance-role.create', 'instance-role.update', 'instance-role.reorder', 'instance-role.delete', 'user.role', 'user.slots', 'user.avatar-removed', 'user.restore', 'user.password-reset', 'instance.creator'].every((a) => actions.has(a)))
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (adminRoleId) await query(`update instance_roles set name = 'Admin', permissions = $2 where id = $1`, [adminRoleId, adminPermsBefore])
  await query(`delete from instance_roles where builtin is null and name in ('Support', 'Helpdesk', 'Too much', 'Nope')`)
  await query(`delete from instance_roles where builtin is null and name like 'S67 %'`)
  await query(`delete from "user" where id like $1`, [`${P}-crowd-%`])
  await query(`delete from instance_roles where builtin is null and name like 'S68 %'`)
  // Put the seeded roles back in their order.
  await query(`update instance_roles set position = case builtin when 'admin' then 2 when 'host' then 1 else 0 end where builtin is not null`)
  for (const u of users) {
    await query(`update "user" set role = 'member' where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
