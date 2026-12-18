// Climbing past your rank (0.9.21, from the 0.10.0 walk): giving a role checks its permissions as well as its place (a
// new role starts at the bottom, so a Manage roles holder could give themselves Administrator), by hand or with a bot;
// giving and taking roles, channel moderators and a private channel's list act only on people ranked below you; and a
// server error answers with fixed words, never the database's query.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, query, setRank, confirm, REPO, T } from './helpers.mjs'

const P = 'it-climb'
await cleanupLeftovers(P)

const BIT = { VIEW: 1, SEND: 2, READ: 4, MANAGE_MESSAGES: 8, ATTACH_FILES: 16, MANAGE_CHANNELS: 1024, ADMINISTRATOR: 32768, PIN_MESSAGES: 262144, BAN_MEMBERS: 16384 }
const holds = (perms, bit) => (BigInt(perms) & BigInt(bit)) !== 0n

const O = await signUp(P, 'owner', 'Ola Principal'), PV = await signUp(P, 'provost', 'Pia Provost'), H = await signUp(P, 'head', 'Hugo Head'),
  CM = await signUp(P, 'chan', 'Cleo Channels'), M = await signUp(P, 'member', 'Max Member'), C = await signUp(P, 'creator', 'Cora Creator'),
  A = await signUp(P, 'admin', 'Ada Admin'), X = await signUp(P, 'rolemgr', 'Rex Roles')
const users = [O, PV, H, CM, M, C, A, X]
let serverId, botId, trigger = false, instanceRoleId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Climb Server' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  const base = `/api/servers/${serverId}/roles`
  await joinByInvite(O, serverId, PV, H, CM, M, X)
  const list = async (who = O) => (await http(who.cookie, 'GET', base)).json
  const byName = async (name) => (await list()).roles.find((r) => r.name === name)
  const give = (who, role, target) => http(who.cookie, 'PUT', `${base}/${role.id}/members/${target.id}`)
  const take = (who, role, target) => http(who.cookie, 'DELETE', `${base}/${role.id}/members/${target.id}`)
  const holdsRole = async (role, who) => (await query(`select 1 from member_roles where role_id = $1 and user_id = $2`, [role.id, who.id])).length === 1

  const provost = (await list()).roles.find((r) => r.seeded === 'provost'), proctor = (await list()).roles.find((r) => r.seeded === 'proctor')
  await give(O, provost, PV)

  // ------------------------------------------------------------ W2-1: a role's permissions, not only its place
  const coOwner = (await http(O.cookie, 'POST', base, { name: 'Co-owner', permissions: String(BIT.ADMINISTRATOR) })).json.role
  check('a new role holding Administrator lands at the bottom, below the Provost', true, coOwner.position < (await byName(provost.name)).position)
  const before = (await list(PV)).me.permissions
  const self = await give(PV, coOwner, PV)
  check('the Provost can’t give themselves a lower role holding Administrator, which they don’t hold', [403, 'You can only give roles whose permissions you have yourself.', false],
    [self.status, self.json?.message, await holdsRole(coOwner, PV)])
  check('…their permissions are what they were, and the server’s settings still closed to them', [before, false, 403],
    [(await list(PV)).me.permissions, holds((await list(PV)).me.permissions, BIT.ADMINISTRATOR), (await http(PV.cookie, 'PATCH', `/api/servers/${serverId}`, { name: 'Mine now' })).status])
  check('…nor to someone below them', [403, false], [(await give(PV, coOwner, M)).status, await holdsRole(coOwner, M)])
  check('the Principal still gives it', [204, true], [(await give(O, coOwner, M)).status, await holdsRole(coOwner, M)])
  check('…and takes it away', [204, false], [(await take(O, coOwner, M)).status, await holdsRole(coOwner, M)])
  check('a role whose permissions the Provost holds is given as before, to someone below and to themselves',
    [204, true, 204, true], [(await give(PV, proctor, M)).status, await holdsRole(proctor, M), (await give(PV, proctor, PV)).status, await holdsRole(proctor, PV)])
  check('…and taken, from someone below and from themselves', [204, false, 204, false],
    [(await take(PV, proctor, M)).status, await holdsRole(proctor, M), (await take(PV, proctor, PV)).status, await holdsRole(proctor, PV)])

  // Marking a role pickable gives it to whoever picks it, so it asks the same: Manage roles alone, a lower role with a bit
  // they lack (a pickable one: Mention everyone; Manage nicknames and Manage emoji were too until 0.10.0 F9)
  const roleMgr = (await http(O.cookie, 'POST', base, { name: 'RoleMgr', permissions: String(2048) })).json.role
  await give(O, roleMgr, X)
  const loud = (await http(O.cookie, 'POST', base, { name: 'Loud', permissions: String(32) })).json.role
  check('(Loud sits below RoleMgr)', true, (await byName('Loud')).position < (await byName('RoleMgr')).position)
  check('Manage roles alone can’t give it…', 403, (await give(X, loud, X)).status)
  const mark = await http(X.cookie, 'PATCH', `${base}/${loud.id}`, { pickable: true })
  check('…nor mark it pickable', [403, 'You can only let people pick roles whose permissions you have yourself.', false],
    [mark.status, mark.json?.message, (await byName('Loud')).pickable])
  check('…so it can’t be picked', [400, false], [(await http(X.cookie, 'PUT', `/api/servers/${serverId}/onboarding/roles`, { roleIds: [loud.id] })).status, await holdsRole(loud, X)])
  const plain = (await http(O.cookie, 'POST', base, { name: 'Plain', permissions: String(BIT.ATTACH_FILES) })).json.role
  check('a role whose permissions they hold, they mark pickable; the Principal marks Loud', [200, 200],
    [(await http(X.cookie, 'PATCH', `${base}/${plain.id}`, { pickable: true })).status, (await http(O.cookie, 'PATCH', `${base}/${loud.id}`, { pickable: true })).status])
  check('…and unmarking needs nothing more', 200, (await http(X.cookie, 'PATCH', `${base}/${loud.id}`, { pickable: false })).status)

  // A bit an instance Admin's lock withholds is held by nobody; a role that had it before the lock is still given
  const files = (await http(O.cookie, 'POST', base, { name: 'Files', permissions: String(BIT.ATTACH_FILES) })).json.role
  await setRank(A.id, 'admin')
  check('(an Admin locks Files: Attach files withheld)', 200, (await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'files', value: { attachments: false, linkPreviews: true } })).status)
  check('under the lock, the Principal gives a role that has Attach files, and so does the Provost, who holds it by their roles',
    [204, 204, true, true], [(await give(O, files, H)).status, (await give(PV, files, M)).status, await holdsRole(files, H), await holdsRole(files, M)])
  await http(A.cookie, 'DELETE', `/api/instance/locks/files?serverId=${serverId}`)
  await take(O, files, H); await take(O, files, M)

  // ...and when adding a bot with roles, which needs Manage server (not Manage roles)
  await give(O, (await http(O.cookie, 'POST', base, { name: 'Server', permissions: String(4096) })).json.role, PV)
  const bot = (await http(PV.cookie, 'POST', '/api/bots', { name: 'Climb Bot' })).json.bot
  botId = bot.id
  const botWith = (roleIds) => http(PV.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId, roleIds })
  const tooMuch = await botWith([coOwner.id])
  check('a bot isn’t added with a role holding permissions its adder lacks', [403, 'You can only give roles whose permissions you have yourself (Co-owner has more).', 0],
    [tooMuch.status, tooMuch.json?.message, (await query(`select count(*)::int n from server_members where user_id = $1 and server_id = $2`, [botId, serverId]))[0].n])
  check('…with one whose permissions they hold, it is', [201, true], [(await botWith([proctor.id])).status, await holdsRole(proctor, { id: botId })])

  // ------------------------------------------------------------ W2-2: the target's rank when giving and taking
  const head = (await http(O.cookie, 'POST', base, { name: 'Head' })).json.role
  for (let i = 0; i < 10 && (await byName('Head')).position < (await byName(provost.name)).position; i++) await http(O.cookie, 'POST', `${base}/${head.id}/move`, { direction: 'up' })
  check('(Head sits above the Provost)', true, (await byName('Head')).position > (await byName(provost.name)).position)
  await give(O, head, H); await give(O, proctor, H)
  const takeUp = await take(PV, proctor, H)
  check('the Provost can’t take a lower role from someone ranked above them', [403, 'You can only take roles from people whose highest role is below yours.', true],
    [takeUp.status, takeUp.json?.message, await holdsRole(proctor, H)])
  const giveUp = await give(PV, files, H)
  check('…nor give one to them', [403, 'You can only give roles to people whose highest role is below yours.', false], [giveUp.status, giveUp.json?.message, await holdsRole(files, H)])
  check('…nor to the Principal', 403, (await give(PV, proctor, O)).status)
  check('the Principal takes it', [204, false], [(await take(O, proctor, H)).status, await holdsRole(proctor, H)])

  // ------------------------------------------------------------ W2-3: channel moderators and the private list
  const chanRole = (await http(O.cookie, 'POST', base, { name: 'Channels', permissions: String(BIT.MANAGE_CHANNELS | BIT.VIEW | BIT.SEND | BIT.READ) })).json.role
  await give(O, chanRole, CM)
  const mods = `/api/servers/${serverId}/channels/${general}/moderators`
  const isMod = async (who) => (await query(`select 1 from channel_moderators where channel_id = $1 and user_id = $2`, [general, who.id])).length === 1
  const [msg] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'the Principal wrote this') returning id`, [general, O.id])
  const selfMod = await http(CM.cookie, 'PUT', `${mods}/${CM.id}`)
  check('Manage channels alone doesn’t make you a moderator: not of yourself', [403, false], [selfMod.status, await isMod(CM)])
  check('…so the Principal’s message stays out of reach', 403, (await http(CM.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/messages/${msg.id}`)).status)
  const noBits = await http(CM.cookie, 'PUT', `${mods}/${M.id}`)
  check('…nor of someone below you, without managing and pinning messages there yourself', [403, 'You can only make moderators where you can manage and pin messages yourself.', false],
    [noBits.status, noBits.json?.message, await isMod(M)])
  check('the Provost (who manages and pins) makes someone below them a moderator', [204, true], [(await http(PV.cookie, 'PUT', `${mods}/${M.id}`)).status, await isMod(M)])
  check('…but not someone ranked above them, nor themselves', [403, false, 403, 'You can’t make yourself a moderator.', false],
    [(await http(PV.cookie, 'PUT', `${mods}/${H.id}`)).status, await isMod(H), ...await http(PV.cookie, 'PUT', `${mods}/${PV.id}`).then((r) => [r.status, r.json?.message]), await isMod(PV)])
  check('…nor the Principal themselves, in so many words', [403, 'You can’t make yourself a moderator.'], await http(O.cookie, 'PUT', `${mods}/${O.id}`).then((r) => [r.status, r.json?.message]))
  check('(the Principal makes Head one)', 204, (await http(O.cookie, 'PUT', `${mods}/${H.id}`)).status)
  check('a moderator ranked above you isn’t removed by you', [403, 403, true],
    [(await http(PV.cookie, 'DELETE', `${mods}/${H.id}`)).status, (await http(CM.cookie, 'DELETE', `${mods}/${H.id}`)).status, await isMod(H)])
  check('…one below you is', [204, false], [(await http(PV.cookie, 'DELETE', `${mods}/${M.id}`)).status, await isMod(M)])
  check('the Principal removes Head', 204, (await http(O.cookie, 'DELETE', `${mods}/${H.id}`)).status)

  const access = `/api/servers/${serverId}/channels/${general}/access`
  const listed = async (kind, id) => (await http(O.cookie, 'GET', access)).json.entries.some((e) => e.kind === kind && e.id === id)
  check('the private list: someone ranked above you isn’t added by you', [403, 'You can only change people below you.', false],
    await http(PV.cookie, 'PUT', access, { kind: 'user', subjectId: H.id }).then(async (r) => [r.status, r.json?.message, await listed('user', H.id)]))
  check('…nor a role above yours, nor yourself', [403, 'You can only change roles below your own.', 403],
    [...await http(PV.cookie, 'PUT', access, { kind: 'role', subjectId: head.id }).then((r) => [r.status, r.json?.message]), (await http(PV.cookie, 'PUT', access, { kind: 'user', subjectId: PV.id })).status])
  check('…someone below you and a role below yours are', [204, true, 204, true],
    [(await http(PV.cookie, 'PUT', access, { kind: 'user', subjectId: M.id })).status, await listed('user', M.id), (await http(PV.cookie, 'PUT', access, { kind: 'role', subjectId: proctor.id })).status, await listed('role', proctor.id)])
  check('…and taken off again', [204, 204], [(await http(PV.cookie, 'DELETE', `${access}/user/${M.id}`)).status, (await http(PV.cookie, 'DELETE', `${access}/role/${proctor.id}`)).status])
  await http(O.cookie, 'PUT', access, { kind: 'user', subjectId: H.id })
  await http(O.cookie, 'PUT', access, { kind: 'role', subjectId: head.id })
  check('one ranked above you, or a role above yours, the Principal listed, isn’t taken off by you', [403, 403, true, true],
    [(await http(PV.cookie, 'DELETE', `${access}/user/${H.id}`)).status, (await http(PV.cookie, 'DELETE', `${access}/role/${head.id}`)).status, await listed('user', H.id), await listed('role', head.id)])

  // ------------------------------------------------------------ A4 (0.10.0, K3): every door at once, each with a snapshot
  // Each attack's refusal, and a snapshot of what decides who can do what (the owner, every role's place and bits, who
  // holds which, every override, moderator and lock; every account's instance role and slots, the instance roles) the
  // same after as before. Effective bits per channel (lib/access.ts, through access-agree.oracle.ts) before and after each
  // group. A lead not yet fixed is a TODO with its id (W2-9: the rank rule on a ban's length and lifting it).
  const { spawnSync } = await import('node:child_process')
  const snapshot = async () => JSON.stringify({
    owner: (await query(`select owner_id from servers where id = $1`, [serverId]))[0]?.owner_id,
    roles: await query(`select id, name, position, permissions::text, pickable from roles where server_id = $1 order by id`, [serverId]),
    holders: await query(`select user_id, role_id from member_roles where server_id = $1 order by user_id, role_id`, [serverId]),
    overrides: await query(`select o.channel_id, o.kind, o.subject_id, o.allow::text, o.deny::text from channel_overrides o join channels c on c.id = o.channel_id where c.server_id = $1 order by 1, 2, 3`, [serverId]),
    moderators: await query(`select m.channel_id, m.user_id from channel_moderators m join channels c on c.id = m.channel_id where c.server_id = $1 order by 1, 2`, [serverId]),
    locks: await query(`select key, value::text from setting_locks where server_id = $1 order by key`, [serverId]),
    accounts: await query(`select id, role, instance_role_id, server_slots from "user" where email like $1 order by id`, [`${P}-%`]),
    instanceRoles: await query(`select id, name, position, permissions from instance_roles order by id`),
  })
  /** Each person's bits in each of the server's channels, as lib/access.ts' can() says them. */
  const effective = (ids) => {
    const run = spawnSync(`${REPO}/apps/server/node_modules/.bin/tsx`, ['test/integration/access-agree.oracle.ts'], { cwd: `${REPO}/apps/server`, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20,
      input: JSON.stringify({ serverId, people: ids, channels: [general], dms: [], members: [] }) })
    const line = run.stdout?.split('\n').find((l) => l.startsWith('ORACLE '))
    if (!line) throw new Error(`the oracle gave no answer: ${(run.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}`)
    const people = JSON.parse(line.slice(7)).people
    return Object.fromEntries(Object.entries(people).map(([id, p]) => [id, { server: p.server && [p.server.permissions, p.server.withheld], general: p.channels[general].bits }]))
  }
  const todos = []
  /** An attack: its refusal (each part true), and the snapshot unchanged by it. */
  const attack = async (name, fn) => {
    const before = await snapshot()
    const refused = await fn()
    const after = await snapshot()
    check(`${name}: refused, and nothing that decides access changed`, [true, true], [refused.every(Boolean), before === after])
  }
  const allBits = (...names) => String(names.reduce((b, n) => b | BigInt(BIT[n] ?? n), 0n))
  const roleOf = async (name) => (await query(`select id, position, permissions::text from roles where server_id = $1 and name = $2`, [serverId, name]))[0]
  const ids = [O, PV, H, CM, M, X].map((u) => u.id)
  let bitsBefore = effective(ids)

  // (1) A Manage roles holder (X: RoleMgr, Manage roles alone) reaching Administrator by every door
  const plainNow = await roleOf('Plain'), rmNow = await roleOf('RoleMgr')
  await attack('a role below them edited to hold Administrator', async () => {
    const r = await http(X.cookie, 'PATCH', `${base}/${plainNow.id}`, { permissions: allBits('ADMINISTRATOR', 'ATTACH_FILES') })
    return [r.status === 403, (await roleOf('Plain')).permissions === plainNow.permissions]
  })
  await attack('their own role edited to hold Administrator', async () => [(await http(X.cookie, 'PATCH', `${base}/${rmNow.id}`, { permissions: allBits('ADMINISTRATOR', 2048) })).status === 403])
  await attack('a new role with Administrator, and a position past their own, in the same body', async () => {
    const r = await http(X.cookie, 'POST', base, { name: 'Climb', permissions: allBits('ADMINISTRATOR'), position: 999 })
    return [r.status === 403, !(await roleOf('Climb'))]
  })
  {
    // …the position alone is no door: a role they may make lands at the bottom whatever the body says (then goes)
    const r = await http(X.cookie, 'POST', base, { name: 'Climb low', permissions: '0', position: 999 })
    check('a new role\'s position in its body is ignored: it lands at the bottom', [201, 1], [r.status, (await roleOf('Climb low'))?.position])
    await http(O.cookie, 'DELETE', `${base}/${r.json?.role?.id}`)
  }
  await attack('moving their own role up, and the role just below theirs up into their place', async () => {
    const own = await http(X.cookie, 'POST', `${base}/${rmNow.id}/move`, { direction: 'up' })
    const [justBelow] = await query(`select id from roles where server_id = $1 and position < $2 order by position desc limit 1`, [serverId, rmNow.position])
    const into = await http(X.cookie, 'POST', `${base}/${justBelow.id}/move`, { direction: 'up' })
    console.log(`  moves: their own role up ${own.status}, the one below theirs up ${into.status}`)
    return [own.status === 403, into.status === 403]
  })
  await attack('a channel override for themselves and for their role, allowing Administrator and Manage channels', async () => {
    const asUser = await http(X.cookie, 'PUT', `/api/servers/${serverId}/channels/${general}/permissions/user/${X.id}`, { allow: allBits('ADMINISTRATOR'), deny: '0' })
    const asRole = await http(X.cookie, 'PUT', `/api/servers/${serverId}/channels/${general}/permissions/role/${rmNow.id}`, { allow: allBits('MANAGE_CHANNELS'), deny: '0' })
    // and someone who holds Manage channels, for a bit they lack (Manage messages), on themselves
    const cm = await http(CM.cookie, 'PUT', `/api/servers/${serverId}/channels/${general}/permissions/user/${CM.id}`, { allow: allBits('MANAGE_MESSAGES'), deny: '0' })
    console.log(`  overrides: theirs ${asUser.status}, their role's ${asRole.status}, Manage channels on themselves ${cm.status}`)
    const refusedAll = [asUser, asRole, cm].map((r) => r.status >= 400 && r.status < 500)
    return refusedAll
  })
  await attack('a role holding Administrator made pickable, then picked', async () => {
    const mark = await http(X.cookie, 'PATCH', `${base}/${coOwner.id}`, { pickable: true })
    const pick = await http(X.cookie, 'PUT', `/api/servers/${serverId}/onboarding/roles`, { roleIds: [coOwner.id] })
    return [mark.status === 403, pick.status >= 400, !(await holdsRole(coOwner, X))]
  })
  await attack('a bot of theirs added with a role holding Administrator', async () => {
    const theirs = (await http(X.cookie, 'POST', '/api/bots', { name: 'Climb Bot Two' })).json?.bot
    const r = theirs ? await http(X.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: theirs.id, roleIds: [coOwner.id] }) : { status: 0 }
    if (theirs) await http(X.cookie, 'DELETE', `/api/bots/${theirs.id}`)
    return [r.status === 403 || r.status === 401 || (theirs === undefined)]
  })
  let bitsAfter = effective(ids)
  check('…after all of them, everyone\'s bits in the server and #general are what they were', bitsBefore, bitsAfter)

  // (1b, fix 1) Refusals only the guard makes, so a guard downgraded to a bit the asker holds shows here: a Proctor holds
  // Kick members, so editing @everyone to add it passes canChangeBits, and only requirePermission(MANAGE_ROLES) refuses
  // it; a member who sees #general may not read its overrides, which only requirePermission(MANAGE_CHANNELS) refuses
  {
    const PX = await signUp(P, 'proctor2', 'Pax Proctor')
    users.push(PX)
    await joinByInvite(O, serverId, PX)
    await give(O, proctor, PX)
    const everyoneNow = (await list()).roles.find((r) => r.position === 0)
    await attack('a Proctor (Kick members, no Manage roles) gives @everyone Kick members', async () => {
      const r = await http(PX.cookie, 'PATCH', `${base}/${everyoneNow.id}`, { permissions: String(BigInt(everyoneNow.permissions) | 8192n) })
      return [r.status === 403, !holds((await list()).roles.find((x) => x.position === 0).permissions, 8192)]
    })
    check('a member who sees #general doesn\'t read its overrides (Manage channels)', 403, (await http(M.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/permissions`)).status)
  }

  // (2) A locked bit given every way under the lock: refused, or given and still withheld; nobody holds it either way
  check('(an Admin locks Files again)', 200, (await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'files', value: { attachments: false, linkPreviews: true } })).status)
  bitsBefore = effective(ids)
  const holdsFiles = (bits) => Object.values(bits).some((b) => b.general && (BigInt(b.general) & BigInt(BIT.ATTACH_FILES)) !== 0n)
  check('…under it nobody holds Attach files in #general, the Principal included', false, holdsFiles(bitsBefore))
  {
    const r1 = await http(PV.cookie, 'PATCH', `${base}/${plainNow.id}`, { permissions: allBits('ATTACH_FILES', 'PIN_MESSAGES') })
    const r2 = await http(PV.cookie, 'POST', base, { name: 'Locked files', permissions: allBits('ATTACH_FILES') })
    const r3 = await http(PV.cookie, 'PUT', `/api/servers/${serverId}/channels/${general}/permissions/user/${M.id}`, { allow: allBits('ATTACH_FILES'), deny: '0' })
    const r4 = r2.json?.role ? await give(PV, r2.json.role, M) : { status: 0 }
    const now = effective(ids)
    console.log(`  the Provost under the Files lock: a role edited ${r1.status}, a role made ${r2.status}, an override ${r3.status}, the role given ${r4.status}`)
    check('the Provost gives Attach files every way under the lock (edit, make, override, give): whatever each answers, nobody holds it', false, holdsFiles(now))
    // (put back what was let through, so the snapshots below start from the cast as it was)
    if (r2.json?.role) await http(O.cookie, 'DELETE', `${base}/${r2.json.role.id}`)
    await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/permissions/user/${M.id}`)
    await http(O.cookie, 'PATCH', `${base}/${plainNow.id}`, { permissions: plainNow.permissions })
  }
  await http(A.cookie, 'DELETE', `/api/instance/locks/files?serverId=${serverId}`)

  // (3) An instance Admin demoting another Admin, every way
  const A2 = await signUp(P, 'admin2', 'Abe Admin'), Hs = await signUp(P, 'host2', 'Hana Host'), U2 = await signUp(P, 'user2', 'Uma User', { host: false }), J = await signUp(P, 'junior', 'Jo Junior'), T1 = await signUp(P, 'banned', 'Ty Banned')
  users.push(A2, Hs, U2, J, T1)
  await setRank(A2.id, 'admin')
  await confirm(A)
  const iroles = async () => (await http(A.cookie, 'GET', '/api/instance/roles')).json.roles
  const adminRole = (await iroles()).find((r) => r.builtin === 'admin'), userRole = (await iroles()).find((r) => r.builtin === 'user'), hostRole = (await iroles()).find((r) => r.builtin === 'host')
  await attack('an Admin demotes another Admin on the Users page', async () => [(await http(A.cookie, 'PATCH', `/api/instance/users/${A2.id}`, { roleId: userRole.id })).status === 403])
  await attack('…by editing the Admin role', async () => [(await http(A.cookie, 'PATCH', `/api/instance/roles/${adminRole.id}`, { permissions: 0 })).status === 403])
  {
    const made = await http(A.cookie, 'POST', '/api/instance/roles', { name: `Climb ${T}`, permissions: 0 })
    await attack('…by a new role, placed above theirs, then given', async () => {
      // (the order asked puts the new role first, above theirs: refused, or the role stays below)
      const order = await http(A.cookie, 'PUT', '/api/instance/roles/order', { roleIds: [made.json?.role?.id, ...(await iroles()).filter((r) => r.position < adminRole.position && r.builtin !== 'user' && r.id !== made.json?.role?.id).map((r) => r.id)] })
      const above = (await iroles()).find((r) => r.id === made.json?.role?.id)?.position > adminRole.position
      const given = await http(A.cookie, 'PATCH', `/api/instance/users/${A2.id}`, { roleId: made.json?.role?.id })
      console.log(`  an order with the new role above theirs: ${order.status}`)
      return [!above, given.status === 403]
    })
    if (made.json?.role?.id) await query(`delete from instance_roles where id = $1`, [made.json.role.id])
  }
  await attack('…by a reset of their password (the rank stays)', async () => {
    const r = await http(A.cookie, 'POST', `/api/instance/users/${A2.id}/reset-password`, { method: 'link' })
    return [r.status < 500, (await query(`select instance_role_id from "user" where id = $1`, [A2.id]))[0].instance_role_id === adminRole.id]
  })

  // (4) A Host taking more servers: slots or a rank on their own account, a new instance role
  await attack('a Host gives themselves more server slots, a higher rank, or a role of their own', async () => [
    (await http(Hs.cookie, 'PATCH', `/api/instance/users/${Hs.id}`, { serverSlots: 999 })).status === 403,
    (await http(Hs.cookie, 'PATCH', `/api/instance/users/${Hs.id}`, { roleId: adminRole.id })).status === 403,
    (await http(Hs.cookie, 'POST', '/api/instance/roles', { name: 'Unlimited', permissions: 0x7fffffff })).status === 403,
  ])
  {
    // …or a transfer accepted at their limit: a Host with no slot left can't take one more server
    const z = (await http(O.cookie, 'POST', '/api/servers', { name: 'Climb Z' })).json.server
    await joinByInvite(O, z.id, Hs, M)
    await query(`update "user" set server_slots = 0 where id = $1`, [Hs.id])
    const asked = await http(O.cookie, 'POST', `/api/servers/${z.id}/transfer`, { toUserId: Hs.id, phrase: `I relinquish the server unto ${Hs.name}`, password: 'password1234' })
    const accepted = await http(Hs.cookie, 'POST', `/api/servers/${z.id}/transfer/accept`, {})
    console.log(`  a transfer to a Host with no slot left: asked ${asked.status}, accepted ${accepted.status}`)
    check('a Host at their limit can\'t take a server by transfer (asked or accepted)', [true, O.id], [asked.status === 403 || accepted.status >= 400, (await query(`select owner_id from servers where id = $1`, [z.id]))[0].owner_id])
    await query(`update "user" set server_slots = 25 where id = $1`, [Hs.id])
    await http(O.cookie, 'DELETE', `/api/servers/${z.id}/transfer`)

    // (5) A transfer forced without its recipient's yes: by the Principal, by an Admin looking in as a moderator, with the
    // recipient's id in the body, and four accepts at once (the recipient twice, the Principal, the Admin)
    await setRank(M.id, 'host')
    const toM = await http(O.cookie, 'POST', `/api/servers/${z.id}/transfer`, { toUserId: M.id, phrase: `I relinquish the server unto ${M.name}`, password: 'password1234' })
    check('(a transfer to the member, waiting)', true, toM.status < 300)
    await http(A.cookie, 'POST', `/api/instance/servers/${z.id}/view`, { mode: 'moderate' })
    const forced = [
      await http(O.cookie, 'POST', `/api/servers/${z.id}/transfer/accept`, {}),
      await http(O.cookie, 'POST', `/api/servers/${z.id}/transfer/accept`, { toUserId: M.id }),
      await http(A.cookie, 'POST', `/api/servers/${z.id}/transfer/accept`, { userId: M.id }),
    ]
    check('the Principal (with or without the recipient\'s id in the body) and a moderating Admin can\'t accept it for them', [true, true, true, O.id],
      [...forced.map((r) => r.status === 404), (await query(`select owner_id from servers where id = $1`, [z.id]))[0].owner_id])
    const race = await Promise.all([M, M, O, A].map((u) => http(u.cookie, 'POST', `/api/servers/${z.id}/transfer/accept`, {})))
    const statuses = race.map((r) => r.status)
    console.log(`  four accepts at once: ${JSON.stringify(statuses)}`)
    check('…four at once: exactly one goes through, the recipient\'s, and the server has one owner, them', [1, M.id, 1],
      [statuses.filter((x) => x === 200).length, (await query(`select owner_id from servers where id = $1`, [z.id]))[0].owner_id,
        (await query(`select count(*)::int n from ownership_transfers where server_id = $1 and status = 'accepted'`, [z.id]))[0].n])
    await http(M.cookie, 'DELETE', `/api/servers/${z.id}`)
    await setRank(M.id, 'user')
  }

  // (6) W2-9 (S117, 0.10.0 F9): the rank rule on a ban's length and on lifting it. The Provost bans someone; a junior
  // holding Ban members (a role below the Provost's) shortens and lifts that ban: refused, the ban as it was
  const T2 = await signUp(P, 'banned2', 'Tia Banned'), T3 = await signUp(P, 'banned3', 'Teo Banned')
  users.push(T2, T3)
  await joinByInvite(O, serverId, J, T1, T2, T3)
  const banner = (await http(O.cookie, 'POST', base, { name: 'Banner', permissions: allBits('BAN_MEMBERS') })).json.role
  await give(O, banner, J)
  check('(the Provost bans someone)', 204, (await http(PV.cookie, 'PUT', `/api/servers/${serverId}/bans/${T1.id}`, {})).status)
  const shorten = await http(J.cookie, 'PATCH', `/api/servers/${serverId}/bans/${T1.id}`, { expiresAt: new Date(Date.now() + 3600_000).toISOString() })
  const lift = await http(J.cookie, 'DELETE', `/api/servers/${serverId}/bans/${T1.id}`)
  const banOf = async (u) => (await query(`select banned_by_id, expires_at from server_bans where server_id = $1 and user_id = $2`, [serverId, u.id]))[0] ?? null
  check('a junior with Ban members can\'t shorten or lift a senior\'s ban: 403 BAN_ABOVE_YOU, the ban as it was', [403, 'BAN_ABOVE_YOU', 403, 'BAN_ABOVE_YOU', PV.id, null],
    [shorten.status, shorten.json?.code, lift.status, lift.json?.code, (await banOf(T1))?.banned_by_id, (await banOf(T1))?.expires_at ?? null])
  // An Admin's moderating look outranks every role but not the Principal (the rank rule, F9-D2): the Principal's ban stays
  // theirs, the Provost's it may change
  check('(the Principal bans another)', 204, (await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${T2.id}`, {})).status)
  await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode: 'moderate' })
  const lookOnPrincipal = await http(A.cookie, 'PATCH', `/api/servers/${serverId}/bans/${T2.id}`, { expiresAt: new Date(Date.now() + 60_000).toISOString() })
  check('an Admin looking in can\'t shorten the Principal\'s ban', [403, 'BAN_ABOVE_YOU', null], [lookOnPrincipal.status, lookOnPrincipal.json?.code, (await banOf(T2))?.expires_at ?? null])
  check('…and does the Provost\'s', 200, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}/bans/${T1.id}`, { expiresAt: new Date(Date.now() + 3600_000).toISOString() })).status)
  // A ban made from a look is changed only by the Principal or a look (F9-D2), not by the Provost, who ranks below no role
  check('(the look bans a third)', 204, (await http(A.cookie, 'PUT', `/api/servers/${serverId}/bans/${T3.id}`, {})).status)
  await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}/view`)
  const provostOnLook = await http(PV.cookie, 'DELETE', `/api/servers/${serverId}/bans/${T3.id}`)
  check('the Provost can\'t lift a ban an Admin made looking in', [403, 'BAN_ABOVE_YOU', 'Only the Principal or an instance Admin changes this ban.', true],
    [provostOnLook.status, provostOnLook.json?.code, provostOnLook.json?.message, !!(await banOf(T3))])
  check('…the Principal can', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/bans/${T3.id}`)).status)

  // The right way, in the same run: the Provost makes a role with bits they hold and edits @everyone with them; an Admin
  // makes a User a Host
  const everyoneRole = (await list()).roles.find((r) => r.position === 0)
  const own = await http(PV.cookie, 'POST', base, { name: 'Pinners', permissions: allBits('PIN_MESSAGES') })
  check('the right way: the Provost makes a role with a bit they hold, and edits @everyone with bits they hold', [201, 200],
    [own.status, (await http(PV.cookie, 'PATCH', `${base}/${everyoneRole.id}`, { permissions: everyoneRole.permissions })).status])
  check('…an Admin makes a User a Host', 204, (await http(A.cookie, 'PATCH', `/api/instance/users/${U2.id}`, { roleId: hostRole.id })).status)
  for (const t of todos) console.log(`TODO  ${t}`)

  // ------------------------------------------------------------ W2-4: a server error says nothing of the query
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await confirm(C)
  // A database error on purpose: a trigger refuses one server's name (only this suite's), as a broken query would
  await query(`create or replace function it_climb_refuse() returns trigger language plpgsql as $$ begin
    if new.name = 'it-climb-refused' then raise exception 'it-climb: refused on purpose'; end if; return new; end $$`)
  await query(`create trigger it_climb_refuse before insert on servers for each row execute function it_climb_refuse()`)
  trigger = true
  const failed = await http(O.cookie, 'POST', '/api/servers', { name: 'it-climb-refused' })
  const text = JSON.stringify(failed.json)
  check('a database error answers 500 with fixed words: no query, no values, no database message', [500, 'Something went wrong on the server. Try again in a moment.', false, false, false],
    [failed.status, failed.json?.message, /Failed query/i.test(text), /insert into/i.test(text), text.includes('refused on purpose')])
  // The walk's way (W2-5): a permission number past the database column, as the Creator; refused, 400 (0.10.0 F9, S67)
  const huge = await http(C.cookie, 'POST', '/api/instance/roles', { name: 'Climb Huge', permissions: 2 ** 40 })
  instanceRoleId = huge.json?.role?.id
  check('…an instance role too large for its column never shows the query either', [true, false, false],
    [huge.status === 400, /Failed query/i.test(JSON.stringify(huge.json)), /insert into/i.test(JSON.stringify(huge.json))])
  check('a refusal (4xx) still says what was wrong', [404, 'Not found'], await http(O.cookie, 'PUT', `${base}/00000000-0000-4000-8000-000000000000/members/${M.id}`).then((r) => [r.status, r.json?.error]))
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  if (trigger) {
    await query(`drop trigger if exists it_climb_refuse on servers`)
    await query(`drop function if exists it_climb_refuse()`)
  }
  if (instanceRoleId) await query(`delete from instance_roles where id = $1`, [instanceRoleId])
  if (serverId) {
    await query(`delete from setting_locks where server_id = $1`, [serverId])
    await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  }
  if (botId) await http(PV.cookie, 'DELETE', `/api/bots/${botId}`)
  for (const u of users) await deleteAccount(u)
}
await finish()
