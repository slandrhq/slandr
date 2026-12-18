// The cast (0.10.0, K2): one server with every shape the access rules have, and the people who meet them, for the
// suites that ask the rules across the board (access-agree; K3's access matrix). The 0.10.0 walk's cast (W2) as it
// describes it: built through the API as the Principal would, and through the database for the few states the API
// doesn't reach (who has said they're 18, a deactivated account, a demo account, an expired look and one whose holder
// lost what it needs). On top, a population drawn from a seed: more members with random roles of random bits, and
// random overrides on random channels, so the rules meet shapes nobody wrote down. Not a suite (run.mjs runs
// *.test.mjs only); a suite calls buildCast(prefix) and cast.cleanup() in its finally.
import { InstancePermissions } from '@slandr/shared'
import { cleanupLeftovers, confirm, deleteAccount, http, joinByInvite, query, setRank, signUp } from './helpers.mjs'

export const BIT = {
  VIEW_CHANNEL: 1n << 0n, SEND_MESSAGES: 1n << 1n, READ_HISTORY: 1n << 2n, MANAGE_MESSAGES: 1n << 3n, ATTACH_FILES: 1n << 4n,
  MENTION_EVERYONE: 1n << 5n, MANAGE_CHANNELS: 1n << 10n, MANAGE_ROLES: 1n << 11n, MANAGE_SERVER: 1n << 12n, KICK_MEMBERS: 1n << 13n,
  BAN_MEMBERS: 1n << 14n, ADMINISTRATOR: 1n << 15n, CREATE_INVITE: 1n << 16n, PIN_MESSAGES: 1n << 18n, VIDEO: 1n << 20n,
}
// The seeded roles' Provost (Ministrator) and Proctor (Moderator) keep their own bits
const ALL_BITS = (1n << 35n) - 1n

/** A small seeded random (mulberry32), so a seed gives the same population every time. */
export function seeded(seed) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p }
}

/**
 * Build the cast. `seed` draws the population; `population` is how many more members it adds. Returns ids, cookies
 * and a cleanup. Every account is `<prefix>-…@test.local`, so an interrupted run's leftovers go with cleanupLeftovers.
 * Two more parts on request (0.10.0, K3's access matrix; access-agree asks for neither):
 *  - `foreign`: server T, the outsider's, with a channel, a role and a message (`cast.foreign`), for "the same kind of
 *    id from another server" inside S's path;
 *  - `instance`: the instance's side (`cast.instance`): a User, a Host, an Admin, an account holding one narrow instance
 *    role (View audit log alone), a Creator of the run's own (made in the database, put back by cleanup), a
 *    deactivated account; none of them in S.
 */
export async function buildCast(prefix, { seed = 1, population = 10, foreign = false, instance = false } = {}) {
  // An interrupted run's Creator and narrow instance role (instance: true) first: a Creator's account isn't deleted
  await query(`update "user" set role = 'member' where role = 'creator' and email like $1`, [`${prefix}-%@test.local`])
  await query(`update "user" set instance_role_id = (select id from instance_roles where builtin = 'user') where instance_role_id in (select id from instance_roles where name = $1)`, [`Audit ${prefix}`])
  await query(`delete from instance_roles where name = $1 and builtin is null`, [`Audit ${prefix}`])
  await cleanupLeftovers(prefix)
  const rnd = seeded(seed)
  const people = {}, made = []
  const cast = { prefix, seed, people, roles: {}, channels: {}, bots: [], botToken: null, admin: null, serverId: null, everyoneId: null, dm: null, group: null }
  const make = async (tag, name) => { const u = await signUp(prefix, tag, name); made.push(u); people[tag] = u; return u }
  cast.cleanup = async () => {
    if (cast.foreign) await http(people.outsider.cookie, 'DELETE', `/api/servers/${cast.foreign.serverId}`)
    if (cast.instance?.creator) await query(`update "user" set role = 'member' where id = $1`, [cast.instance.creator.id])
    if (cast.instance?.narrowRoleId) {
      await query(`update "user" set instance_role_id = (select id from instance_roles where builtin = 'user') where instance_role_id = $1`, [cast.instance.narrowRoleId])
      await query(`delete from instance_roles where id = $1`, [cast.instance.narrowRoleId])
    }
    if (cast.serverId) {
      await query(`delete from setting_locks where server_id = $1`, [cast.serverId])
      // The cast's joins set off the raid alert, whose audit entry outlives the server (its server_id goes null and its
      // details keep the name): taken with it (round 1's read)
      await query(`delete from audit_log where action like 'server.raid%' and server_id = $1`, [cast.serverId])
      await http(people.principal.cookie, 'DELETE', `/api/servers/${cast.serverId}`)
    }
    for (const id of cast.bots) await http(people.principal.cookie, 'DELETE', `/api/bots/${id}`)
    for (const u of made) await deleteAccount(u)
  }

  try {
    // ------------------------------------------------------------ people
    for (const [tag, name] of [
      ['principal', 'Pru Principal'], ['coHigh', 'Coe High'], ['head', 'Hed Head'], ['provost', 'Pro Provost'], ['roleMgr', 'Rol Manager'],
      ['serverMgr', 'Sev Manager'], ['chanMgr', 'Cha Manager'], ['proctor', 'Proc Proctor'], ['chanMod', 'Cam Moderator'], ['member', 'Mem Member'],
      ['minor', 'Min Minor'], ['muted', 'Mut Muted'], ['listed', 'Lis Listed'], ['demo', 'Dem Demo'], ['deact', 'Dea Deactivated'],
      ['banned', 'Ban Banned'], ['outsider', 'Out Outsider'], ['admViewer', 'Adv Viewer'], ['admMod', 'Adm Moderator'], ['admLocks', 'Adl Locks'],
      ['admExpired', 'Ade Expired'], ['admStale', 'Ads Stale'],
    ]) await make(tag, name)
    for (let i = 0; i < population; i++) await make(`pop${i}`, `Pop ${i}`)
    const O = people.principal

    // ------------------------------------------------------------ the server, its roles
    const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Cast ${prefix}` })).json
    const S = cast.serverId = created.server.id
    const base = `/api/servers/${S}`
    cast.channels.general = { id: created.defaultChannelId, type: 'text' }
    const roleList = async () => (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
    let listed = await roleList()
    cast.everyoneId = listed.find((r) => r.position === 0).id
    cast.roles.provost = listed.find((r) => r.seeded === 'provost')
    cast.roles.proctor = listed.find((r) => r.seeded === 'proctor')
    const newRole = async (key, name, bits) => {
      const r = (await http(O.cookie, 'POST', `${base}/roles`, { name, permissions: String(bits) })).json.role
      cast.roles[key] = r
      return r
    }
    // Made lowest first: each new role starts at position 1, so the last made is lowest
    await newRole('picker', 'Picker', BIT.ATTACH_FILES)
    await newRole('coLow', 'Co-owner (low)', BIT.ADMINISTRATOR)
    await newRole('chanMgr', 'ChanMgr', BIT.MANAGE_CHANNELS)
    await newRole('serverMgr', 'ServerMgr', BIT.MANAGE_SERVER)
    await newRole('roleMgr', 'RoleMgr', BIT.MANAGE_ROLES)
    await newRole('head', 'Head', 0n)
    await newRole('coHigh', 'Co-owner (high)', BIT.ADMINISTRATOR)
    // Head above the Provost, Co-owner (high) at the top; Co-owner (low) and Picker below the Proctor
    const position = async (id) => (await roleList()).find((r) => r.id === id).position
    const moveAbove = async (id, otherId) => {
      for (let i = 0; i < 20 && (await position(id)) <= (await position(otherId)); i++) await http(O.cookie, 'POST', `${base}/roles/${id}/move`, { direction: 'up' })
    }
    const moveBelow = async (id, otherId) => {
      for (let i = 0; i < 20 && (await position(id)) >= (await position(otherId)); i++) await http(O.cookie, 'POST', `${base}/roles/${id}/move`, { direction: 'down' })
    }
    await moveAbove(cast.roles.coHigh.id, cast.roles.provost.id)
    await moveAbove(cast.roles.head.id, cast.roles.provost.id)
    await moveAbove(cast.roles.coHigh.id, cast.roles.head.id)
    await moveBelow(cast.roles.coLow.id, cast.roles.proctor.id)
    await moveBelow(cast.roles.picker.id, cast.roles.coLow.id)
    await http(O.cookie, 'PATCH', `${base}/roles/${cast.roles.picker.id}`, { pickable: true })

    // ------------------------------------------------------------ members and their roles
    const members = Object.keys(people).filter((t) => !['principal', 'outsider', 'admViewer', 'admMod', 'admLocks', 'admExpired', 'admStale'].includes(t))
    await joinByInvite(O, S, ...members.map((t) => people[t]))
    const give = (role, tag) => http(O.cookie, 'PUT', `${base}/roles/${role.id}/members/${people[tag].id}`)
    for (const [role, tag] of [['coHigh', 'coHigh'], ['head', 'head'], ['proctor', 'head'], ['provost', 'provost'], ['roleMgr', 'roleMgr'],
      ['serverMgr', 'serverMgr'], ['chanMgr', 'chanMgr'], ['proctor', 'proctor']]) await give(cast.roles[role], tag)

    // A bot of the Principal's, with the Proctor's role
    await confirm(O)
    const madeBot = (await http(O.cookie, 'POST', '/api/bots', { name: 'Cast Bot' })).json
    const bot = madeBot?.bot
    if (bot) {
      cast.bots.push(bot.id)
      // (its token, for a suite that connects as it: K3's socket-leakage)
      cast.botToken = madeBot.token
      await http(O.cookie, 'POST', `${base}/bots`, { botId: bot.id, roleIds: [cast.roles.proctor.id] })
      people.bot = { id: bot.id, name: 'Cast Bot', bot: true }
    }

    // ------------------------------------------------------------ channels
    const channel = async (key, body) => {
      const res = await http(O.cookie, 'POST', `${base}/channels`, body)
      if (res.status !== 201 && res.status !== 200) throw new Error(`channel ${key}: ${res.status} ${JSON.stringify(res.json)}`)
      cast.channels[key] = { id: res.json.channel.id, type: body.type ?? 'text' }
      return cast.channels[key]
    }
    const put = (key, kind, subjectId, { allow = 0n, deny = 0n }) =>
      http(O.cookie, 'PUT', `${base}/channels/${cast.channels[key].id}/permissions/${kind}/${subjectId}`, { allow: String(allow), deny: String(deny) })
    const V = BIT.VIEW_CHANNEL
    await channel('private', { name: 'private' })
    await put('private', 'role', cast.everyoneId, { deny: V })
    await put('private', 'role', cast.roles.provost.id, { allow: V })
    await put('private', 'user', people.listed.id, { allow: V })
    await http(O.cookie, 'PUT', `${base}/channels/${cast.channels.private.id}/moderators/${people.chanMod.id}`)
    await put('general', 'user', people.muted.id, { deny: BIT.SEND_MESSAGES })
    await channel('staff', { name: 'Staff', type: 'category' })
    await put('staff', 'role', cast.everyoneId, { deny: V })
    await put('staff', 'role', cast.roles.proctor.id, { allow: V })
    await channel('synced', { name: 'synced', parentId: cast.channels.staff.id })
    await channel('unsynced', { name: 'unsynced', parentId: cast.channels.staff.id })
    // (an override of its own takes a copy of the category's first: then these two replace @everyone's and the Proctor's)
    await put('unsynced', 'role', cast.everyoneId, { allow: V })
    await put('unsynced', 'role', cast.roles.proctor.id, { deny: V })
    await channel('roleConflict', { name: 'roleconflict' })
    await put('roleConflict', 'role', cast.roles.proctor.id, { deny: V })
    await put('roleConflict', 'role', cast.roles.head.id, { allow: V })
    await channel('userBeatsRole', { name: 'userbeatsrole' })
    await put('userBeatsRole', 'role', cast.roles.proctor.id, { deny: V })
    await put('userBeatsRole', 'user', people.proctor.id, { allow: V })
    await channel('age', { name: 'age' })
    await http(O.cookie, 'PATCH', `${base}/channels/${cast.channels.age.id}`, { ageRestricted: true })
    cast.channels.age.ageRestricted = true
    await channel('readonly', { name: 'readonly' })
    await put('readonly', 'role', cast.everyoneId, { deny: BIT.SEND_MESSAGES })
    // …and the member may see it but not read back in it (a person's deny of Read history: K2-1's shape, every seed)
    await put('readonly', 'user', people.member.id, { deny: BIT.READ_HISTORY })
    await channel('forum', { name: 'forum', type: 'forum' })
    await channel('pages', { name: 'pages', type: 'pages' })
    await channel('voice', { name: 'voice', type: 'voice' })
    await channel('stage', { name: 'stage', type: 'stage' })

    // ------------------------------------------------------------ the population, from the seed
    // Six roles of random bits (Manage channels and Administrator now and then), each extra member holding some
    const pool = []
    for (let i = 0; i < 6; i++) {
      let bits = 0n
      for (let b = 0n; b < 35n; b++) if (rnd.chance(0.3)) bits |= 1n << b
      bits &= ~(BIT.MANAGE_CHANNELS | BIT.ADMINISTRATOR)
      if (rnd.chance(0.15)) bits |= BIT.MANAGE_CHANNELS
      if (rnd.chance(0.1)) bits |= BIT.ADMINISTRATOR
      pool.push(await newRole(`pop${i}`, `Pop role ${i}`, bits))
    }
    const popTags = Object.keys(people).filter((t) => t.startsWith('pop'))
    for (const tag of popTags) for (const role of pool) if (rnd.chance(0.35)) await give(role, tag)
    // Three more text channels, each in the category or not; synced or not is settled after the overrides
    const extra = []
    for (let i = 0; i < 3; i++) {
      const inStaff = rnd.chance(0.5)
      await channel(`seed${i}`, { name: `seed${i}`, ...(inStaff && { parentId: cast.channels.staff.id }) })
      extra.push({ key: `seed${i}`, inStaff, synced: inStaff && rnd.chance(0.5) })
    }
    // Random overrides: View and three others, allow and deny never the same bit, for a seeded role or person. Not on the
    // channels whose shapes the walk wrote down (#private, Staff and its children, the two conflicts), so each seed keeps
    // them as written; the seeded channels in Staff meet its rules all the same
    const near = [V, BIT.SEND_MESSAGES, BIT.READ_HISTORY, BIT.ATTACH_FILES]
    const ruled = ['general', 'readonly', ...extra.map((e) => e.key)]
    for (let i = 0; i < 14; i++) {
      const key = rnd.pick(ruled)
      // (with no population, `population: 0`, every one goes to a role; the draws stay the same for any other)
      const toRole = rnd.chance(0.6) || !popTags.length
      const subjectId = toRole ? rnd.pick(pool).id : people[rnd.pick(popTags)].id
      let allow = 0n, deny = 0n
      for (const b of near) { const r = rnd.next(); if (r < 0.3) allow |= b; else if (r < 0.55) deny |= b }
      await put(key, toRole ? 'role' : 'user', subjectId, { allow, deny })
    }
    for (const e of extra) if (e.synced) await http(O.cookie, 'POST', `${base}/channels/${cast.channels[e.key].id}/permissions/sync`)
    cast.population = { roles: pool.map((r) => ({ name: r.name, permissions: String(r.permissions) })), extra }

    // ------------------------------------------------------------ what only the database reaches
    const adult = ['principal', 'coHigh', 'head', 'provost', 'roleMgr', 'serverMgr', 'chanMgr', 'proctor', 'chanMod', 'member', 'muted', 'listed', 'demo',
      'deact', 'outsider', 'admViewer', 'admMod', 'admExpired', 'admStale', ...popTags.filter((_, i) => i % 3 !== 2)]
    await query(`update "user" set adult = true where id = any($1)`, [adult.map((t) => people[t].id)])
    await query(`update "user" set adult = false where id = any($1)`, [['minor', ...popTags.filter((_, i) => i % 3 === 2)].map((t) => people[t].id)])
    await query(`update "user" set demo_at = now() where id = $1`, [people.demo.id])
    await http(O.cookie, 'PUT', `${base}/bans/${people.banned.id}`, {})
    // Instance Admins: two looking in (one read-only, one as a moderator), one who locks settings, one whose look ran out,
    // and one whose moderator's look stands in the table though they no longer hold Moderate servers
    for (const tag of ['admViewer', 'admMod', 'admLocks', 'admExpired']) await setRank(people[tag].id, 'admin')
    await setRank(people.admStale.id, 'host')
    await http(people.admViewer.cookie, 'POST', `/api/instance/servers/${S}/view`, { mode: 'view' })
    await http(people.admMod.cookie, 'POST', `/api/instance/servers/${S}/view`, { mode: 'moderate' })
    await query(`insert into admin_views (user_id, server_id, mode, expires_at) values ($1, $2, 'view', now() - interval '1 minute')`, [people.admExpired.id, S])
    await query(`insert into admin_views (user_id, server_id, mode, expires_at) values ($1, $2, 'moderate', now() + interval '1 hour')`, [people.admStale.id, S])
    cast.admin = people.admLocks
    // Deactivated last: the API refuses them from here on
    await query(`update "user" set deactivated_at = now() where id = $1`, [people.deact.id])

    // ------------------------------------------------------------ a DM and a group
    const dm = (await http(people.member.cookie, 'POST', '/api/dms', { userId: people.listed.id })).json
    cast.dm = dm.channel?.id ?? dm.channelId ?? dm.id
    const group = (await http(people.member.cookie, 'POST', '/api/dms/groups', { userIds: [people.listed.id, people.minor.id] })).json
    cast.group = group.channel?.id ?? group.channelId ?? group.id
    cast.adult = new Set([...adult.map((t) => people[t].id), ...(people.bot ? [people.bot.id] : [])])
    cast.members = new Set([...members, 'principal', ...(people.bot ? ['bot'] : [])].filter((t) => t !== 'banned').map((t) => people[t].id))

    // ------------------------------------------------------------ server T, and the instance's side (on request)
    if (foreign) {
      const t = (await http(people.outsider.cookie, 'POST', '/api/servers', { name: `Cast T ${prefix}` })).json
      const role = (await http(people.outsider.cookie, 'POST', `/api/servers/${t.server.id}/roles`, { name: 'T role', permissions: '0' })).json.role
      const [message] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'in T') returning id`, [t.defaultChannelId, people.outsider.id])
      cast.foreign = { serverId: t.server.id, channelId: t.defaultChannelId, roleId: role.id, messageId: message.id, everyoneId: null }
      cast.foreign.everyoneId = (await http(people.outsider.cookie, 'GET', `/api/servers/${t.server.id}/roles`)).json.roles.find((r) => r.position === 0).id
    }
    if (instance) {
      const side = cast.instance = {}
      for (const [tag, name, host] of [['iUser', 'Ius User', false], ['iHost', 'Iho Host', true], ['iAdmin', 'Iad Admin', true], ['iNarrow', 'Ina Narrow', false],
        ['iCreator', 'Icr Creator', true], ['iDeact', 'Ide Deactivated', false]]) {
        const u = await signUp(prefix, tag, name, { host })
        made.push(u); people[tag] = u; side[tag.slice(1).toLowerCase()] = u
      }
      await setRank(people.iAdmin.id, 'admin')
      // (at the top of the list, as Instance admin → Roles would place a new one: nobody's rank changes)
      const [narrow] = await query(`insert into instance_roles (name, permissions, position) values ($1, $2, (select max(position) + 1 from instance_roles)) returning id`,
        [`Audit ${prefix}`, InstancePermissions.VIEW_AUDIT_LOG])
      side.narrowRoleId = narrow.id
      await query(`update "user" set role = 'member', instance_role_id = $2 where id = $1`, [people.iNarrow.id, narrow.id])
      await query(`update "user" set role = 'creator' where id = $1`, [people.iCreator.id])
      await query(`update "user" set deactivated_at = now() where id = $1`, [people.iDeact.id])
      side.creator = people.iCreator
    }
    return cast
  } catch (err) {
    await cast.cleanup()
    throw err
  }
}

export { ALL_BITS }
