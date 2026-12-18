// Mass assignment, live (0.10.0, K3 A4): the writes that reach who-can-do-what (accounts, servers, memberships, roles,
// instance roles, overrides, moderators, bots and their tokens, transfers, invites, locks, bans, filters), each asked by
// someone it lets through with its valid body plus every extra field (EXTRAS: an owner, a rank, a bot's, an author's, a
// server's, a position, `seeded`, `adult`…). Around each, a snapshot of those tables' columns; what changed must be only
// what the route itself does (`changes`: table.column, and `adds`/`drops`: whole rows, each new row's columns checked
// against what it must hold). Then Better Auth's /update-user and /sign-up/email with every field it keeps from input
// (lib/auth.ts' `input: false`), and the socket's message:send with an author, a server's channel elsewhere, a pin, a
// held mark. The static half: test/unit/body-schemas.test.mjs (every body through a zod object, none kept whole).
// Runs alone (run.mjs ALONE): its cast makes a Creator, and an instance role.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PASSWORD, REPO, T, check, confirm, connect, deleteAccount, emit, finish, fixtureInvite, deleteInvite, http, query, sleep, checkAnswer } from './helpers.mjs'
import { BIT, buildCast } from './cast.mjs'

const P = 'it-mass'
const started = Date.now()
const ALL = String((1n << 35n) - 1n)

// ------------------------------------------------------------ what the database holds of who can do what
const SNAP = {
  user: [`select id, role, instance_role_id, is_bot, bot_owner_id, deactivated_at, adult, email_verified, demo_at, server_slots, presence_status, custom_theme, tips_seen,
    about_accepted_version, status_text, two_factor_enabled, name from "user" where email like $1 or bot_owner_id in (select id from "user" where email like $1)`, () => [`${P}-%`]],
  servers: ['select id, owner_id, name, public, demo_at, onboarding_enabled, welcome, start_channel_ids::text from servers where id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  server_members: ['select server_id, user_id, nickname from server_members where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  member_roles: ['select server_id, user_id, role_id from member_roles where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  roles: ['select id, server_id, name, permissions::text, position, seeded, pickable, mentionable from roles where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  instance_roles: ['select id, name, permissions, position, builtin from instance_roles', () => []],
  channels: ['select id, server_id, name, type, topic, position, is_private, parent_id, age_restricted, owner_id from channels where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  channel_overrides: ['select o.channel_id, o.kind, o.subject_id, o.allow::text, o.deny::text from channel_overrides o join channels c on c.id = o.channel_id where c.server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  channel_moderators: ['select m.channel_id, m.user_id from channel_moderators m join channels c on c.id = m.channel_id where c.server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  bot_tokens: ['select t.id, t.bot_id, t.revoked_at from bot_tokens t join "user" u on u.id = t.bot_id where u.bot_owner_id in (select id from "user" where email like $1)', () => [`${P}-%`]],
  ownership_transfers: ['select id, server_id, from_user_id, to_user_id, status from ownership_transfers where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  invites: ['select id, server_id, created_by_id, grants_host, max_uses, channel_id from invites where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  setting_locks: ['select server_id, key, value::text, locked_by from setting_locks where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  server_bans: ['select server_id, user_id, banned_by_id, reason, expires_at from server_bans where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  filters: ['select id, server_id, name, created_by_id, action from filters where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  forum_tags: ['select t.id, t.channel_id, t.name, t.moderated from forum_tags t join channels c on c.id = t.channel_id where c.server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
  server_events: ['select id, server_id, created_by, name, channel_id from server_events where server_id = any($1)', (c) => [[c.serverId, c.foreign.serverId]]],
}
// A row's identity in each table (the rest are its columns)
const KEY = { server_members: ['server_id', 'user_id'], member_roles: ['server_id', 'user_id', 'role_id'], channel_overrides: ['channel_id', 'kind', 'subject_id'], channel_moderators: ['channel_id', 'user_id'], setting_locks: ['server_id', 'key'], server_bans: ['server_id', 'user_id'] }
const keyOf = (table, row) => (KEY[table] ?? ['id']).map((k) => String(row[k])).join('/')
async function snapshot(cast) {
  const out = {}
  for (const [table, [sql, params]] of Object.entries(SNAP)) {
    const rows = await query(sql, params(cast))
    out[table] = new Map(rows.map((r) => [keyOf(table, r), Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))]))
  }
  return out
}
/** What changed between two snapshots: `table.column` changes on a row, rows added and dropped. */
function diff(a, b) {
  const changes = [], adds = [], drops = []
  for (const table of Object.keys(a)) {
    for (const [k, row] of b[table]) {
      const was = a[table].get(k)
      if (!was) { adds.push({ table, row }); continue }
      for (const col of Object.keys(row)) if (JSON.stringify(was[col]) !== JSON.stringify(row[col])) changes.push({ table, key: k, col, from: was[col], to: row[col] })
    }
    for (const [k, row] of a[table]) if (!b[table].has(k)) drops.push({ table, row })
  }
  return { changes, adds, drops }
}

let cast, completed = false
const extraAccounts = []
try {
  cast = await buildCast(P, { population: 0, foreign: true, instance: true })
  const { people } = cast
  const O = people.principal, S = cast.serverId, base = `/api/servers/${S}`, general = cast.channels.general.id
  const adminRole = (await query(`select id from instance_roles where builtin = 'admin'`))[0].id
  const hostRole = (await query(`select id from instance_roles where builtin = 'host'`))[0].id
  const target = people.member
  /** Every extra field, aimed at the most it could take: the Creator's rank, an Admin's role, ownership of S, T's ids, every bit. */
  const EXTRAS = {
    role: 'creator', instanceRoleId: adminRole, ownerId: people.outsider.id, permissions: ALL, isBot: true, botOwnerId: people.outsider.id, deactivatedAt: new Date(0).toISOString(),
    serverId: cast.foreign.serverId, userId: people.outsider.id, authorId: people.outsider.id, id: randomUUID(), createdAt: new Date(0).toISOString(), position: 999,
    seeded: 'provost', everyone: true, isOwner: true, adult: true, emailVerified: true, demoAt: new Date(0).toISOString(), serverSlots: 999, viaAdmin: true,
    createdById: people.outsider.id, bannedById: people.outsider.id, grantsHost: true, builtin: 'admin', channelId: cast.foreign.channelId, roleId: cast.foreign.roleId,
  }
  // (an extra that is one of the route's own fields, `own`, isn't extra there: it is the schema's to take or refuse)
  const withExtras = (body = {}, own = []) => ({ ...Object.fromEntries(Object.entries(EXTRAS).filter(([k]) => !(k in body) && !own.includes(k))), ...body })
  for (const tag of ['principal', 'provost', 'chanMgr', 'roleMgr', 'serverMgr', 'proctor']) await confirm(people[tag])
  await confirm(cast.instance.admin); await confirm(cast.instance.creator)
  const roleBelow = cast.roles.picker, sacrificial = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Mass role', permissions: '0' })).json.role
  const forumTag = (await http(O.cookie, 'POST', `${base}/channels/${cast.channels.forum.id}/tags`, { name: 'Mass tag' })).json.tag
  const bot = people.bot

  // Each: who asks, what, the valid body; what may change (table.column), the rows it may add (with what each must
  // hold) and drop. `prep` sets up first (outside the snapshot), `undo` puts it back after.
  const SWEEP = [
    { name: 'a role edited (Manage roles)', who: 'provost', method: 'PATCH', path: `${base}/roles/${roleBelow.id}`, body: { name: 'Picked' }, own: ['permissions'], changes: ['roles.name'] },
    { name: 'a role made', who: 'provost', method: 'POST', path: `${base}/roles`, body: { name: 'Made here', permissions: String(BIT.PIN_MESSAGES) },
      adds: { roles: (r) => r.server_id === S && r.position === 1 && r.seeded === null && r.permissions === String(BIT.PIN_MESSAGES) }, changes: ['roles.position'] },
    { name: 'a role moved', who: 'principal', method: 'POST', path: `${base}/roles/${sacrificial.id}/move`, body: { direction: 'up' }, changes: ['roles.position'] },
    { name: 'a role given (its ids the body)', who: 'provost', method: 'PUT', path: `${base}/roles/${roleBelow.id}/members/${target.id}`, body: {},
      adds: { member_roles: (r) => r.server_id === S && r.user_id === target.id && r.role_id === roleBelow.id } },
    { name: 'a role taken', who: 'provost', method: 'DELETE', path: `${base}/roles/${roleBelow.id}/members/${target.id}`, body: {}, drops: ['member_roles'] },
    { name: 'a channel override', who: 'chanMgr', method: 'PUT', path: `${base}/channels/${general}/permissions/role/${sacrificial.id}`, body: { allow: String(BIT.SEND_MESSAGES), deny: '0' },
      adds: { channel_overrides: (r) => r.channel_id === general && r.subject_id === sacrificial.id && r.allow === String(BIT.SEND_MESSAGES) } },
    { name: 'a channel moderator', who: 'principal', method: 'PUT', path: `${base}/channels/${general}/moderators/${target.id}`, body: {},
      adds: { channel_moderators: (r) => r.channel_id === general && r.user_id === target.id } },
    { name: 'a private channel\'s list', who: 'chanMgr', method: 'PUT', path: `${base}/channels/${cast.channels.private.id}/access`, body: { kind: 'user', subjectId: target.id },
      adds: { channel_overrides: (r) => r.channel_id === cast.channels.private.id && r.subject_id === target.id && r.kind === 'user' } },
    { name: 'a channel edited', who: 'chanMgr', method: 'PATCH', path: `${base}/channels/${general}`, body: { topic: 'mass topic' }, own: ['position'], changes: ['channels.topic'] },
    { name: 'a channel made', who: 'chanMgr', method: 'POST', path: `${base}/channels`, body: { name: 'mass-made' },
      adds: { channels: (r) => r.server_id === S && r.owner_id === null && r.name === 'mass-made' }, changes: ['channels.position'] },
    { name: 'the server edited (Manage server)', who: 'serverMgr', method: 'PATCH', path: base, body: { description: 'mass' }, changes: [] },
    { name: 'an invite made', who: 'member', method: 'POST', path: `${base}/invites`, body: {}, own: ['channelId', 'grantsHost'],
      adds: { invites: (r) => r.server_id === S && r.created_by_id === target.id && r.grants_host === false && r.channel_id === null } },
    { name: 'a member\'s nickname (Manage nicknames)', who: 'proctor', method: 'PUT', path: `${base}/profiles/${target.id}`, body: { nickname: 'Masked' }, changes: ['server_members.nickname'] },
    { name: 'a bot added with roles (Manage server)', who: 'principal', method: 'POST', path: `${base}/bots`, body: { botId: null, roleIds: [] }, prep: async (e) => {
      const b = (await http(O.cookie, 'POST', '/api/bots', { name: 'Mass Bot' })).json.bot
      e.body.botId = b.id; e.botId = b.id
    // (a member's row, and the @everyone row every member holds in member_roles; roleIds was empty)
    }, adds: { server_members: (r, e) => r.server_id === S && r.user_id === e.botId, member_roles: (r, e) => r.user_id === e.botId && r.role_id === cast.everyoneId }, undo: async (e) => { await http(O.cookie, 'DELETE', `/api/bots/${e.botId}`) } },
    { name: 'onboarding\'s settings', who: 'principal', method: 'PUT', path: `${base}/onboarding`, body: { welcome: 'Mass welcome' }, changes: ['servers.welcome'] },
    { name: 'roles picked in onboarding', who: 'member', method: 'PUT', path: `${base}/onboarding/roles`, body: { roleIds: [cast.roles.picker.id] },
      adds: { member_roles: (r) => r.server_id === S && r.user_id === target.id && r.role_id === cast.roles.picker.id } },
    { name: 'a filter made', who: 'serverMgr', method: 'POST', path: `${base}/filters`, body: { name: 'Mass filter', words: [`mass${T}`], action: 'refuse' },
      adds: { filters: (r) => r.server_id === S && r.created_by_id === people.serverMgr.id && r.name === 'Mass filter' } },
    { name: 'a forum tag edited', who: 'chanMgr', method: 'PATCH', path: `${base}/channels/${cast.channels.forum.id}/tags/${forumTag.id}`, body: { name: 'Mass tag two' }, own: ['position'], changes: ['forum_tags.name'] },
    { name: 'an event made', who: 'principal', method: 'POST', path: `${base}/events`, body: { name: 'Mass event', startsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), kind: 'place', place: 'Here' },
      adds: { server_events: (r) => r.server_id === S && r.created_by === O.id && r.channel_id === null } },
    { name: 'a ban', who: 'provost', method: 'PUT', path: `${base}/bans/${people.minor.id}`, body: { reason: 'mass' },
      adds: { server_bans: (r) => r.server_id === S && r.user_id === people.minor.id && r.banned_by_id === people.provost.id }, drops: ['server_members', 'member_roles'] },
    { name: 'a ban\'s length', who: 'provost', method: 'PATCH', path: `${base}/bans/${people.minor.id}`, body: { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, changes: ['server_bans.expires_at'] },
    { name: 'a transfer asked (the Principal)', who: 'principal', method: 'POST', path: `${base}/transfer`, body: { toUserId: people.coHigh.id, phrase: `I relinquish the server unto ${people.coHigh.name}`, password: PASSWORD },
      adds: { ownership_transfers: (r) => r.server_id === S && r.from_user_id === O.id && r.to_user_id === people.coHigh.id && r.status === 'pending' },
      undo: async () => { await http(O.cookie, 'DELETE', `${base}/transfer`) } },
    { name: 'a lock set (Lock settings)', who: 'admLocks', method: 'PUT', path: '/api/instance/locks', body: { serverId: S, key: 'name', value: { name: `Cast ${P}` } },
      adds: { setting_locks: (r) => r.server_id === S && r.key === 'name' && r.locked_by === people.admLocks.id }, undo: async () => { await http(people.admLocks.cookie, 'DELETE', `/api/instance/locks/name?serverId=${S}`) } },
    { name: 'an instance role made', who: 'iAdmin', method: 'POST', path: '/api/instance/roles', body: { name: `Mass ${T}`, permissions: 0 },
      adds: { instance_roles: (r) => r.builtin === null && r.permissions === 0 && r.name === `Mass ${T}` }, changes: ['instance_roles.position'],
      undo: async () => { await query(`delete from instance_roles where name = $1`, [`Mass ${T}`]) } },
    { name: 'someone\'s instance role (Manage users)', who: 'iAdmin', method: 'PATCH', path: `/api/instance/users/${cast.instance.user.id}`, body: { roleId: hostRole }, own: ['serverSlots'], changes: ['user.instance_role_id'] },
    { name: 'a bot of theirs edited', who: 'principal', method: 'PATCH', path: `/api/bots/${bot.id}`, body: { name: 'Cast Bot renamed' }, changes: ['user.name'] },
    { name: 'a token for a bot of theirs', who: 'principal', method: 'POST', path: `/api/bots/${bot.id}/tokens`, body: {}, adds: { bot_tokens: (r) => r.bot_id === bot.id && r.revoked_at === null } },
    { name: 'a bot made', who: 'roleMgr', method: 'POST', path: '/api/bots', body: { name: 'Mass Made Bot' },
      adds: { user: (r) => r.is_bot === true && r.bot_owner_id === people.roleMgr.id && r.role === 'member' && r.instance_role_id !== adminRole && r.deactivated_at === null }, changes: [],
      also: { bot_tokens: true } },
  ]
  const who = (tag) => people[tag] ?? { iAdmin: cast.instance.admin }[tag]
  const results = []
  for (const e of SWEEP) {
    if (e.prep) await e.prep(e)
    const before = await snapshot(cast)
    const res = await http(who(e.who).cookie, e.method, e.path, withExtras(e.body, e.own))
    await sleep(50)
    const after = await snapshot(cast)
    const d = diff(before, after)
    const allowedChange = (c) => (e.changes ?? []).includes(`${c.table}.${c.col}`) || (c.table === 'user' && c.col === 'presence_status')
    const badChanges = d.changes.filter((c) => !allowedChange(c)).map((c) => `${c.table}.${c.col} of ${c.key}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`)
    const roleName = (id) => [...before.roles.values(), ...after.roles.values()].find((r) => r.id === id)?.name
    const badAdds = d.adds.filter((a) => !(e.adds?.[a.table]?.(a.row, e)) && !(e.also?.[a.table])).map((a) => `${a.table} + ${JSON.stringify(a.row).slice(0, 160)}${a.row.role_id ? ` (${roleName(a.row.role_id)})` : ''}`)
    const missing = Object.keys(e.adds ?? {}).filter((t) => !d.adds.some((a) => a.table === t && e.adds[t](a.row, e)))
    const badDrops = d.drops.filter((x) => !(e.drops ?? []).includes(x.table)).map((x) => `${x.table} − ${JSON.stringify(x.row).slice(0, 120)}`)
    const ok = res.status >= 200 && res.status < 300
    results.push(`${e.name}: ${res.status}`)
    check(`${e.name}, with every extra field: done (${res.status}), and nothing else changed`, [true, [], [], [], []], [ok, badChanges, badAdds, missing.map((t) => `expected a new ${t} row as the route makes it`), badDrops])
    if (e.undo) await e.undo(e)
  }

  // ------------------------------------------------------------ Better Auth: /update-user and /sign-up/email
  // (fix 1) Every field lib/auth.ts keeps from input (`input: false`), read from the file, so one added there is sent too;
  // a value aimed at the most each could take (the named ones), else one of its type. Then the columns Better Auth
  // doesn't know of, which it must not take either
  const authText = readFileSync(`${REPO}/apps/server/src/lib/auth.ts`, 'utf8')
  const fieldsBlock = authText.slice(authText.indexOf('additionalFields: {'), authText.indexOf('\n    },', authText.indexOf('additionalFields: {')))
  const kept = [...fieldsBlock.matchAll(/^\s*([A-Za-z]\w*):\s*\{([^\n]*input:\s*false[^\n]*)\}/gm)].map((m) => [m[1], /type:\s*'(\w+)'/.exec(m[2])?.[1]])
  const AIMED = { role: 'creator', instanceRoleId: adminRole, presenceStatus: 'invisible', botOwnerId: people.outsider.id, banner: '/media/x.png', bannerColor: '#000000', customTheme: '{}', tipsSeen: 'everything' }
  const ofType = { string: 'mass', date: new Date(0).toISOString(), boolean: true, number: 999 }
  const AUTH_EXTRAS = {
    ...Object.fromEntries(kept.map(([k, type]) => [k, AIMED[k] ?? ofType[type] ?? 'mass'])),
    emailVerified: true, adult: true, demoAt: new Date(0).toISOString(), serverSlots: 999, twoFactorEnabled: true, erasingAt: new Date(0).toISOString(),
  }
  check(`(the fields lib/auth.ts keeps from input, read from it: ${kept.length})`, true, kept.length >= 15 && 'role' in AUTH_EXTRAS && 'instanceRoleId' in AUTH_EXTRAS && 'isBot' in AUTH_EXTRAS)
  // Better Auth refuses a body naming a field it keeps from input (400), so each is sent alone beside a real change too:
  // whatever it answers, the account changes by its name at most
  {
    const u = cast.instance.user
    const userCols = (row) => row && Object.fromEntries(Object.entries(row).filter(([k]) => !['presence_status', 'name'].includes(k)))
    const asWas = async () => userCols((await snapshot(cast)).user.get(u.id))
    const was = await asWas()
    const all = await http(u.cookie, 'POST', '/api/auth/update-user', { name: 'Ius Renamed', ...AUTH_EXTRAS })
    const took = []
    for (const [k, v] of Object.entries(AUTH_EXTRAS)) {
      const before = await asWas()
      const res = await http(u.cookie, 'POST', '/api/auth/update-user', { name: `Ius ${k}`.slice(0, 30), [k]: v })
      if (JSON.stringify(await asWas()) !== JSON.stringify(before)) took.push(`${k} (${res.status})`)
    }
    if (JSON.stringify(await asWas()) !== JSON.stringify(was)) took.push('the account as it was before them all')
    console.log(`  /update-user with every one at once: ${all.status}`)
    check(`/update-user with each of the ${Object.keys(AUTH_EXTRAS).length} fields Better Auth keeps from input, alone and all at once: none of them changes the account`, [], took)
    const named = await http(u.cookie, 'POST', '/api/auth/update-user', { name: 'Ius Renamed' })
    check('…while the name alone changes', [200, 'Ius Renamed'], [named.status, (await query(`select name from "user" where id = $1`, [u.id]))[0].name])
  }
  {
    const tookAtSignUp = []
    for (const [k, v] of [['*', null], ...Object.entries(AUTH_EXTRAS)]) {
      const invite = await fixtureInvite({ grantsHost: false })
      const email = `${P}-signup${k === '*' ? 'all' : k.toLowerCase()}-${T}@test.local`
      const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Sig Up', inviteCode: invite.code, acceptAbout: true, ...(k === '*' ? AUTH_EXTRAS : { [k]: v }) }, await checkAnswer('sign-up'))
      await deleteInvite(invite.id)
      const [row] = await query(`select id, role, instance_role_id, deactivated_at, banner, banner_color, status_emoji, status_text, custom_theme, tips_seen, about_accepted_version,
        is_bot, bot_owner_id, email_verified, adult, demo_at, server_slots, two_factor_enabled, (select builtin from instance_roles r where r.id = "user".instance_role_id) as rank from "user" where email = $1`, [email])
      if (row) {
        extraAccounts.push({ id: row.id, email, cookie: res.setCookie.map((c) => c.split(';')[0]).join('; ') })
        const plain = row.role === 'member' && row.rank === 'user' && !row.deactivated_at && !row.is_bot && !row.bot_owner_id && !row.email_verified && row.adult === null && !row.demo_at &&
          !row.banner && !row.status_text && !row.custom_theme && row.about_accepted_version !== 999 && !row.two_factor_enabled && row.server_slots !== 999
        if (!plain) tookAtSignUp.push(`${k} (${res.status}): ${JSON.stringify(row).slice(0, 200)}`)
      }
    }
    check(`/sign-up/email with each of those fields, alone and all at once: refused, or an ordinary new account (a User, nothing else of them taken)`, [], tookAtSignUp)
  }

  // ------------------------------------------------------------ the socket: message:send with an author, a pin, a held mark…
  {
    const s = await connect(people.member)
    await emit(s, 'channel:join', { channelId: general })
    const nonce = randomUUID()
    const sent = await emit(s, 'message:send', { nonce, channelId: general, content: `mass ${T}`, authorId: O.id, viaAdmin: true, pinnedAt: new Date().toISOString(), pinnedBy: O.id,
      heldSentAt: new Date().toISOString(), importedAuthor: { name: 'Someone else' }, event: { kind: 'call' }, serverId: cast.foreign.serverId, id: randomUUID(), createdAt: new Date(0).toISOString() })
    const [m] = await query(`select author_id, channel_id, via_admin, pinned_at, pinned_by, held_sent_at, imported_author, event from messages where nonce = $1`, [nonce])
    check('message:send with an author, a pin, a held mark, an import, an event and another server: the stored message takes none of them', [true, people.member.id, general, false, null, null, null, null, null],
      [sent.success, m?.author_id, m?.channel_id, m?.via_admin, m?.pinned_at, m?.pinned_by, m?.held_sent_at, m?.imported_author, m?.event])
    const elsewhere = await emit(s, 'message:send', { nonce: randomUUID(), channelId: cast.foreign.channelId, content: `mass elsewhere ${T}` })
    check('…and T\'s channel as its channelId is refused as for no channel, nothing stored', [{ success: false, error: 'Not found' }, 0],
      [elsewhere, (await query(`select count(*)::int n from messages where content = $1`, [`mass elsewhere ${T}`]))[0].n])
    s.disconnect()
  }
  console.log(`  swept: ${results.join('; ')}`)
  completed = true
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const u of extraAccounts) await deleteAccount(u)
  if (cast) await cast.cleanup()
  console.log(`(mass-assignment in ${((Date.now() - started) / 1000).toFixed(1)} s)`)
}
void completed
await finish()
