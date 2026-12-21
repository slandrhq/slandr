// Roles: defaults on new servers, the rank rule (only roles below your
// highest, only bits you hold), ordering, role membership, leaving and
// rejoining, and live channel access after permissions change.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep } from './helpers.mjs'

const P = 'it-roles'
await cleanupLeftovers(P)

const PERM = {
  VIEW_CHANNEL: 1, SEND_MESSAGES: 2, READ_HISTORY: 4, MANAGE_MESSAGES: 8, ATTACH_FILES: 16, MENTION_EVERYONE: 32,
  CONNECT_VOICE: 64, SPEAK: 128, MUTE_MEMBERS: 256, DEAFEN_MEMBERS: 512, MANAGE_CHANNELS: 1024, MANAGE_ROLES: 2048,
  MANAGE_SERVER: 4096, KICK_MEMBERS: 8192, BAN_MEMBERS: 16384, ADMINISTRATOR: 32768, CREATE_INVITE: 65536, MANAGE_INVITES: 131072,
}
// Past 2^31 since 0.9.11, so these are sums: JavaScript's | works on 32 bits.
const DEFAULT = (1 | 2 | 4 | 16 | 64 | 128 | 65536 | 1048576 | 4194304 | 16777216) // Create polls (0.7.5), Change nickname (0.7.7)
  + 2 ** 27 + 2 ** 28 + 2 ** 31 + 2 ** 34 // 0.9.11: Add reactions, Send messages in threads, Request to speak, Use soundboard
const MODERATOR = (8 | 256 | 512 | 8192 | 262144 | 524288 | 33554432) // Pin messages, Move members and Manage nicknames (0.7.7) included
  + 2 ** 26 + 2 ** 29 + 2 ** 30 // 0.9.11: Time out members, Manage threads, Manage stage
const MINISTRATOR = MODERATOR + (32 | 16384 | 1024 | 2048 | 131072 | 2097152 | 8388608) // Edit pages (0.7.4), Manage emoji and GIFs (0.7.7)
  + 2 ** 32 + 2 ** 33 // 0.9.11: Create events, Manage events
const ALL = 2 ** 35 - 1

const O = await signUp(P, 'owner'), M = await signUp(P, 'min'), D = await signUp(P, 'mod'), U = await signUp(P, 'user'),
  V = await signUp(P, 'viewer'), X = await signUp(P, 'outsider')
const users = [O, M, D, U, V, X]

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Roles Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/roles`
  await joinByInvite(O, serverId, M, D, U, V)

  const list = async (who = O) => (await http(who.cookie, 'GET', base)).json
  const byName = async (name) => (await list()).roles.find((r) => r.name === name)
  const positions = async () => (await list()).roles.map((r) => [r.name, r.position])

  // ------------------------------------------------------------ defaults
  const initial = await list()
  check('new server: roles highest first', [['Provost', 2], ['Proctor', 1], ['@everyone', 0]], initial.roles.map((r) => [r.name, r.position]))
  check('default permissions (64-bit: sent as strings)', [MINISTRATOR, MODERATOR, DEFAULT].map(String), initial.roles.map((r) => r.permissions))
  check('default colors', ['#5b47b0', '#2f7d70', null], initial.roles.map((r) => r.color))
  check('…each seeded role marked with what it is (0.9.21), @everyone with nothing', ['provost', 'proctor', null], initial.roles.map((r) => r.seeded))
  check('@everyone flagged', [false, false, true], initial.roles.map((r) => r.isEveryone))
  check('@everyone held by all five', 5, initial.roles[2].memberCount)
  check('owner holds no role', 0, initial.roles[0].memberCount + initial.roles[1].memberCount)
  check('owner: me', { isOwner: true, permissions: String(ALL), rank: null }, initial.me)
  check('member: me', { isOwner: false, permissions: String(DEFAULT), rank: 0 }, (await list(U)).me)
  check('outsider: 404', 404, (await http(X.cookie, 'GET', base)).status)

  const ministrator = initial.roles[0], moderator = initial.roles[1], everyone = initial.roles[2]
  const give = (who, role, target) => http(who.cookie, 'PUT', `${base}/${role.id}/members/${target.id}`)
  const take = (who, role, target) => http(who.cookie, 'DELETE', `${base}/${role.id}/members/${target.id}`)
  const patch = (who, role, body) => http(who.cookie, 'PATCH', `${base}/${role.id}`, body)
  const move = (who, role, direction) => http(who.cookie, 'POST', `${base}/${role.id}/move`, { direction })

  // ------------------------------------------------------------ no MANAGE_ROLES
  check('member: create role', 403, (await http(U.cookie, 'POST', base, { name: 'Mine' })).status)
  // bit: server MANAGE_ROLES refused
  check('member: edit role', 403, (await patch(U, moderator, { name: 'x' })).status)
  check('member: give role', 403, (await give(U, moderator, U)).status)
  check('outsider: give role', 404, (await give(X, moderator, X)).status)

  // ------------------------------------------------------------ assigning
  check('owner gives Ministrator', 204, (await give(O, ministrator, M)).status)
  check('owner gives Moderator', 204, (await give(O, moderator, D)).status)
  check('giving twice is fine', 204, (await give(O, moderator, D)).status)
  check('role members listed', [D.id], (await http(U.cookie, 'GET', `${base}/${moderator.id}/members`)).json.members.map((m) => m.id))
  // The member list carries every role each member holds (settings → Members).
  await give(O, moderator, M)
  const rolesOf = async (who) => (await http(U.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === who.id)?.roleIds
  check('member list: all their roles, highest first', [ministrator.id, moderator.id], await rolesOf(M))
  check('member list: none for someone without roles', [], await rolesOf(U))
  await take(O, moderator, M)
  check('ministrator: me', { isOwner: false, permissions: (BigInt(MINISTRATOR) | BigInt(DEFAULT)).toString(), rank: 2 }, (await list(M)).me)
  check('non-member cannot be given a role', 404, (await give(O, moderator, X)).status)
  check('@everyone cannot be given', 400, (await give(O, everyone, X)).status)
  check('@everyone cannot be taken', 400, (await take(O, everyone, U)).status)
  check('moderator (no MANAGE_ROLES): create', 403, (await http(D.cookie, 'POST', base, { name: 'Mine' })).status)

  // ------------------------------------------------------------ rank rule
  check('ministrator: own role is not below them', 403, (await patch(M, ministrator, { name: 'Boss' })).status)
  check('ministrator: give own role', 403, (await give(M, ministrator, U)).status)
  check('ministrator: delete own role', 403, (await http(M.cookie, 'DELETE', `${base}/${ministrator.id}`)).status)
  // bit: server MANAGE_ROLES granted
  check('ministrator: rename and recolor Moderator', 200, (await patch(M, moderator, { name: 'Mods', color: '#3d6fb0' })).status)
  check('ministrator: give BAN (held)', 200, (await patch(M, moderator, { permissions: MODERATOR | PERM.BAN_MEMBERS })).status)
  // bit: server ADMINISTRATOR refused
  check('ministrator: give MANAGE_SERVER (not held)', 403, (await patch(M, moderator, { permissions: MODERATOR | PERM.MANAGE_SERVER })).status)
  check('ministrator: give ADMINISTRATOR (not held)', 403, (await patch(M, moderator, { permissions: MODERATOR | PERM.ADMINISTRATOR })).status)
  check('owner: give MANAGE_SERVER', 200, (await patch(O, moderator, { permissions: MODERATOR | PERM.MANAGE_SERVER })).status)
  check('ministrator: cannot take away a bit they lack', 403, (await patch(M, moderator, { permissions: MODERATOR })).status)
  check('ministrator: can change others around it', 200, (await patch(M, moderator, { permissions: PERM.MANAGE_SERVER | PERM.KICK_MEMBERS })).status)
  check('moderator now', String(PERM.MANAGE_SERVER | PERM.KICK_MEMBERS), (await byName('Mods')).permissions)
  check('…renamed and recolored, it keeps its mark', 'proctor', (await byName('Mods')).seeded)
  // Giving a role checks its bits too (0.9.21): Moderator now holds Manage server, which the ministrator doesn't
  check('ministrator: give Moderator holding a bit they lack (Manage server)', 403, (await give(M, moderator, U)).status)
  check('owner: give Moderator', 204, (await give(O, moderator, U)).status)
  check('ministrator: take Moderator', 204, (await take(M, moderator, U)).status)
  check('ministrator: @everyone permissions (held bit)', 200, (await patch(M, everyone, { permissions: String(DEFAULT + PERM.MENTION_EVERYONE) })).status)
  check('restore @everyone', 200, (await patch(M, everyone, { permissions: DEFAULT })).status)

  // ------------------------------------------------------------ @everyone and validation
  check('@everyone: rename', 400, (await patch(O, everyone, { name: 'All' })).status)
  check('@everyone: color', 400, (await patch(O, everyone, { color: '#123456' })).status)
  check('@everyone: delete', 400, (await http(O.cookie, 'DELETE', `${base}/${everyone.id}`)).status)
  check('@everyone: move', 400, (await move(O, everyone, 'up')).status)
  check('reserved name', 400, (await http(O.cookie, 'POST', base, { name: '@Everyone' })).status)
  check('blank name', 400, (await http(O.cookie, 'POST', base, { name: '   ' })).status)
  check('bad color', 400, (await http(O.cookie, 'POST', base, { name: 'Red', color: 'red' })).status)
  check('unknown permission bit', 400, (await http(O.cookie, 'POST', base, { name: 'Odd', permissions: String(2 ** 40) })).status)
  check('…or past 32 bits, as a string', 400, (await http(O.cookie, 'POST', base, { name: 'Odd', permissions: String(1n << 40n) })).status)
  check('not a number', 400, (await http(O.cookie, 'POST', base, { name: 'Odd', permissions: '12abc' })).status)
  check('empty edit', 400, (await patch(O, moderator, {})).status)
  check('bad direction', 400, (await http(O.cookie, 'POST', `${base}/${moderator.id}/move`, { direction: 'sideways' })).status)
  check('non-uuid role id', 404, (await http(O.cookie, 'PATCH', `${base}/nope`, { name: 'x' })).status)

  // Another server's role through this server's path.
  const other = (await http(U.cookie, 'POST', '/api/servers', { name: 'Other' })).json.server
  const otherRole = (await http(U.cookie, 'GET', `/api/servers/${other.id}/roles`)).json.roles[0]
  check("another server's role", 404, (await patch(O, otherRole, { name: 'x' })).status)
  await http(U.cookie, 'DELETE', `/api/servers/${other.id}`)

  // ------------------------------------------------------------ creating and ordering
  check('ministrator: create with a bit they lack', 403, (await http(M.cookie, 'POST', base, { name: 'Sneaky', permissions: PERM.MANAGE_SERVER })).status)
  const artists = await http(M.cookie, 'POST', base, { name: 'Artists', color: '#b0573a', permissions: PERM.ATTACH_FILES })
  check('ministrator: create', [201, 1], [artists.status, artists.json?.role?.position])
  check('new role goes just above @everyone', [['Provost', 3], ['Mods', 2], ['Artists', 1], ['@everyone', 0]], await positions())
  const art = artists.json.role
  check('move up (below own rank)', 200, (await move(M, art, 'up')).status)
  check('swapped', [['Provost', 3], ['Artists', 2], ['Mods', 1], ['@everyone', 0]], await positions())
  check('move up into own rank', 403, (await move(M, art, 'up')).status)
  check('move own role down', 403, (await move(M, ministrator, 'down')).status)
  check('lowest role cannot go below @everyone', 400, (await move(O, moderator, 'down')).status)
  check('owner: highest cannot go higher', 400, (await move(O, ministrator, 'up')).status)
  check('owner: move Ministrator down', 200, (await move(O, ministrator, 'down')).status)
  check('ministrator now outranks nothing above 2', { rank: 2 }, { rank: (await list(M)).me.rank })
  check('ministrator: Artists now above them', 403, (await patch(M, art, { name: 'Art' })).status)
  check('owner: move it back', 200, (await move(O, ministrator, 'up')).status)

  // Five roles created at once still get distinct, contiguous positions.
  await Promise.all([1, 2, 3, 4, 5].map((i) => http(O.cookie, 'POST', base, { name: `Batch ${i}` })))
  const after = (await list()).roles.map((r) => r.position)
  check('concurrent creates: positions contiguous', after.map((_, i) => after.length - 1 - i), after)

  // Deleting renumbers the roles above it.
  const batch3 = await byName('Batch 3')
  check('delete a middle role', 204, (await http(O.cookie, 'DELETE', `${base}/${batch3.id}`)).status)
  const afterDelete = (await list()).roles.map((r) => r.position)
  check('positions contiguous after delete', afterDelete.map((_, i) => afterDelete.length - 1 - i), afterDelete)
  check('deleted role gone', undefined, await byName('Batch 3'))

  // ------------------------------------------------------------ ADMINISTRATOR is still ranked
  const admins = (await http(O.cookie, 'POST', base, { name: 'Admins', permissions: PERM.ADMINISTRATOR })).json.role
  await give(O, admins, U)
  check('admin role holder: every bit', String(ALL), (await list(U)).me.permissions)
  check('admin role holder: still cannot edit roles above', 403, (await patch(U, ministrator, { name: 'x' })).status)
  // New roles start lowest, so Admins (1) outranks only @everyone.
  check('admin role holder: cannot edit a role above theirs', 403, (await patch(U, await byName('Batch 1'), { name: 'Batch one' })).status)
  // bit: server ADMINISTRATOR granted
  check('admin role holder: can edit below (@everyone), any bit', 200, (await patch(U, everyone, { permissions: String(DEFAULT + PERM.MANAGE_SERVER) })).status)
  await patch(O, everyone, { permissions: DEFAULT })
  await take(O, admins, U)

  // ------------------------------------------------------------ leaving drops roles
  check('moderator holds Mods', true, (await http(D.cookie, 'GET', base)).json.me.rank > 0)
  check('leave', 204, (await http(D.cookie, 'DELETE', `/api/servers/${serverId}/leave`)).status)
  check('role grants removed on leave', 0, Number((await query(`select count(*) from member_roles where user_id = $1 and server_id = $2`, [D.id, serverId]))[0].count))
  await joinByInvite(O, serverId, D)
  check('rejoining starts with @everyone only', 0, (await http(D.cookie, 'GET', base)).json.me.rank)

  // ------------------------------------------------------------ live access
  const vs = await connect(V)
  const events = []
  vs.on('roles:updated', (e) => events.push(e))
  check('viewer joins #chat', true, (await emit(vs, 'channel:join', { channelId: general })).success)
  await sleep(200)
  const os = await connect(O)
  check('owner joins #chat', true, (await emit(os, 'channel:join', { channelId: general })).success)

  await patch(O, everyone, { permissions: String(DEFAULT - PERM.VIEW_CHANNEL) })
  // (roles:updated goes out at most once a second for a server, 0.10.0 F2: a change within a second of the last one told
  // is told at the end of that second, so up to 1 s after the change here, where the role changes above were just before)
  for (let i = 0; i < 30 && !events.some((e) => e.serverId === serverId); i++) await sleep(50)
  check('members hear roles:updated', true, events.some((e) => e.serverId === serverId))
  await emit(os, 'message:send', { channelId: general, content: 'after hiding', nonce: `n-${Date.now()}` })
  await sleep(400)
  check('viewer no longer receives the channel', false, vs.received.messages.some((m) => m.content === 'after hiding'))
  // bit: server VIEW_CHANNEL refused
  check('viewer cannot rejoin', false, (await emit(vs, 'channel:join', { channelId: general })).success)
  check('history hidden too', 404, (await http(V.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).status)

  await patch(O, everyone, { permissions: DEFAULT })
  // bit: server VIEW_CHANNEL granted
  check('viewer can rejoin once restored', true, (await emit(vs, 'channel:join', { channelId: general })).success)
  vs.disconnect(); os.disconnect()

  // ------------------------------------------------------------ at most 250 (1.0.1)
  const full = (await http(O.cookie, 'POST', '/api/servers', { name: 'Roles Full' })).json.server.id
  const rolesIn = async () => Number((await query('select count(*) as n from roles where server_id = $1', [full]))[0].n)
  const make = (name) => http(O.cookie, 'POST', `/api/servers/${full}/roles`, { name })
  // (its own above the seeded two: places stay one apart, as the app writes them)
  const fillTo = async (n) => query(`insert into roles (server_id, name, position, permissions) select $1, 'r' || g, g, 0 from generate_series((select max(position) + 1 from roles where server_id = $1), $2::int - 1) g`, [full, n])
  await fillTo(249)
  const two = await Promise.all([make('one'), make('two')])
  check('two roles made at once in a server of 249: one is made, the other refused', [[201, 409], 'TOO_MANY_ROLES', 250], [two.map((r) => r.status).sort(), two.find((r) => r.status === 409)?.json.code, await rolesIn()])
  check('… and said why', 'A server has at most 250 roles. Delete one first.', (await make('three')).json.message)
  await fillTo(300)
  check('a server that has 300 already keeps them', [409, 300], [(await make('more')).status, await rolesIn()])
  const [any] = await query(`select id from roles where server_id = $1 and name = 'r260'`, [full])
  check('… can change one and delete one', [200, 204, 299], [(await http(O.cookie, 'PATCH', `/api/servers/${full}/roles/${any.id}`, { name: 'renamed' })).status, (await http(O.cookie, 'DELETE', `/api/servers/${full}/roles/${any.id}`)).status, await rolesIn()])
  await query(`delete from roles where server_id = $1 and position >= 249`, [full])
  check('… and makes one again below 250', [249, 201], [await rolesIn(), (await make('again')).status])
  await http(O.cookie, 'DELETE', `/api/servers/${full}`)

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const u of users) await deleteAccount(u)
}
await finish()
