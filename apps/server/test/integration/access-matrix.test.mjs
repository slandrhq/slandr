// The access matrix (0.10.0, K3 A3): every route in test/routes.json, asked as every member of a cast, each answer
// held to what the route's guards say (access-matrix.expect.mjs: the rules by guard name, the parameter map, what
// handlers check themselves, the exceptions with their reasons, the leads). Statuses first (phase one):
//  - the denied side asks every method with S's real ids (writes with `{}`), and must be refused: 401, 403, 404, 409 (a
//    lock) or 429, never 2xx and never 400 (a 400 means the body was read before the refusal);
//  - the allowed side asks every GET (2xx) and, outside /api/instance, POST, PUT and PATCH with `{}` (anything but 401,
//    403 and 404: let through, then the body refused or harmless); DELETEs and actions on DESTRUCTIVE aren't asked;
//  - two global rules on every server-scoped route: (1) someone not in the server (an outsider, an Admin not looking in,
//    the Creator) never gets 403; (2) every refused asker's answer for S's real id equals, status and body, its answer
//    for the nil id, and the Principal's for a leaf id of server T inside S's path equals theirs for the nil leaf;
//  - S runs with four locks on (Files, Video, Mentions, invites to nobody): a withheld bit is refused to everyone, the
//    Principal included; the routes guarded by one of those bits are asked again on a plain server U;
//  - an unknown plugin's path answers 404 to every member of the cast.
// MATRIX_PART=server|instance|channels (default all; channels is k3c's layer), MATRIX_ROUTES=<regexp> (a local run of a
// few), MATRIX_JOBS=8. Runs alone (run.mjs ALONE): it asks every instance route as an Admin and the Creator.
// A route the matrix can't ask (a path parameter PARAMS doesn't know, no rule for a guard) fails, naming it.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, Permissions } from '@slandr/shared'
import { BASE, ORIGIN, REPO, T, check, confirm, finish, http, query, signUp, joinByInvite, deleteAccount } from './helpers.mjs'
import { buildCast } from './cast.mjs'
import { OPEN_ROUTES, TEST_ONLY_ROUTES } from '../../src/lib/openRoutes.ts'
import { BIT_CASES, BODIES, DESTRUCTIVE, EXCEPTIONS, GATES, KNOWN, LOCKED_ROUTES, NO_BODY, PARAMS, QUERY, RULE1_EXEMPT, SKIP } from './access-matrix.expect.mjs'

const P = 'it-matrix'
const started = Date.now()
const PART = process.env.MATRIX_PART ?? 'all'
const ONLY = process.env.MATRIX_ROUTES ? new RegExp(process.env.MATRIX_ROUTES) : null
const JOBS = Math.max(1, Number(process.env.MATRIX_JOBS ?? 8))
const NIL = '00000000-0000-0000-0000-000000000000'
const { routes } = JSON.parse(readFileSync(`${REPO}/apps/server/test/routes.json`, 'utf8'))
const key = (r) => `${r.method} ${r.path}`
const open = new Set(OPEN_ROUTES.map(([m, p]) => `${m} ${p}`))
const testOnly = new Set(TEST_ONLY_ROUTES.map(([m, p]) => `${m} ${p}`))
const todo = Object.fromEntries(Object.keys(KNOWN).map((k) => [k, []]))
const bitOf = (names) => names.split('|').reduce((b, n) => b | (Permissions[n] ?? (() => { throw new Error(`no permission ${n}`) })()), 0n)
const ibitOf = (names) => names.split('|').reduce((b, n) => b | (InstancePermissions[n] ?? (() => { throw new Error(`no instance permission ${n}`) })()), 0)

// ------------------------------------------------------------ asking
let sent = 0
async function ask(who, method, path, body) {
  const headers = { Origin: ORIGIN, 'Accept-Language': 'en' }
  if (who?.token) headers.Authorization = `Bearer ${who.token}`
  else if (who?.cookie) headers.Cookie = who.cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  sent++
  const res = await fetch(BASE + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, text }
}
/** Run a list of jobs, JOBS at a time. */
async function pool(list, fn) {
  let at = 0
  const workers = Array.from({ length: Math.min(JOBS, list.length) }, async () => { while (at < list.length) { const i = at++; await fn(list[i], i) } })
  await Promise.all(workers)
}

// ------------------------------------------------------------ which routes, and their parameters
const skipOf = (r) => {
  if (open.has(key(r))) return 'on OPEN_ROUTES: anyone may ask (K2\'s sweep and its own suites)'
  if (testOnly.has(key(r))) return 'test-only'
  return SKIP.find(([re]) => re.test(key(r)))?.[1] ?? null
}
const paramsOf = (path) => [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1])
const unknownParams = new Set()
for (const r of routes) for (const p of paramsOf(r.path)) if (!PARAMS[p] && !skipOf(r)) unknownParams.add(`:${p} (${key(r)})`)
check('every path parameter of an asked route is in PARAMS (add `:name` to access-matrix.expect.mjs\'s map)', [], [...unknownParams])
const routeSet = new Set(routes.map(key))
check('every route GATES, EXCEPTIONS, DESTRUCTIVE, LOCKED_ROUTES and QUERY name is one test/routes.json has (take a gone one off)', [],
  Object.entries({ GATES, EXCEPTIONS, DESTRUCTIVE, LOCKED_ROUTES, QUERY }).flatMap(([n, o]) => Object.keys(o).filter((k) => !routeSet.has(k)).map((k) => `${n}: ${k}`)))

const instanceRoute = (r) => r.path.startsWith('/api/instance')
const serverScoped = (r) => !instanceRoute(r) && /:(serverId|channelId|messageId|pageId|pollId|heldId|reportId|webhookId|tagId|eventId|roleId|badgeId|filterId|inviteId)\b/.test(r.path)

let cast, target, U
try {
  cast = await buildCast(P, { population: 0, foreign: true, instance: true })
  const { people } = cast
  const O = people.principal, S = cast.serverId, base = `/api/servers/${S}`
  const general = cast.channels.general.id

  // ------------------------------------------------------------ the fixture: something of each kind
  const F = { serverId: S, general, nil: NIL, pictureName: `${'0'.repeat(32)}.webp`, one: '1', emoji: encodeURIComponent('👍'), roleKind: 'role', everyoneId: cast.everyoneId, aName: 'x', aKey: 'files', picker: cast.roles.picker.id, foreign: cast.foreign }
  target = await signUp(P, 'target', 'Tar Target', { host: false })
  await joinByInvite(O, S, target)
  F.target = target.id
  F.message = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'the matrix reads this') returning id`, [general, O.id]))[0].id
  const scratch = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'scratch' })).json.channel
  F.scratch = scratch.id
  F.scratchMessage = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'the matrix writes here') returning id`, [scratch.id, O.id]))[0].id
  F.sacrificialRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Sacrifice', permissions: '0' })).json.role.id
  F.page = (await http(O.cookie, 'POST', `/api/channels/${cast.channels.pages.id}/pages`, { title: 'Matrix page', content: 'words' })).json.page.id
  F.event = (await http(O.cookie, 'POST', `${base}/events`, { name: 'Matrix event', startsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), kind: 'place', place: 'Here' })).json.event.id
  F.webhook = (await http(O.cookie, 'POST', `${base}/channels/${general}/webhooks`, { name: 'Matrix hook' })).json.webhook.id
  F.tag = (await http(O.cookie, 'POST', `${base}/channels/${cast.channels.forum.id}/tags`, { name: 'Matrix tag' })).json.tag.id
  F.invite = (await http(O.cookie, 'POST', `${base}/invites`, {})).json.invite.id
  F.badge = (await http(O.cookie, 'POST', `${base}/badges`, { name: 'Matrix badge', icon: 'bulb', colour: 'moss' })).json.badge?.id ?? NIL
  await http(people.member.cookie, 'POST', '/api/reports', { messageId: F.message, reason: 'spam' })
  F.report = (await query(`select id from reports where message_id = $1 limit 1`, [F.message]))[0]?.id ?? NIL
  F.botId = people.bot.id
  F.botTokenId = (await query(`select id from bot_tokens where bot_id = $1 limit 1`, [people.bot.id]))[0].id
  F.device = NIL // (encryption is turned off: no device can be made, and every e2ee route answers 409 E2EE_OFF)
  F.friendCode = (await http(target.cookie, 'GET', '/api/friends/link')).json.code
  F.inviteCode = (await query(`select code from invites where id = $1`, [F.invite]))[0].code
  Object.assign(F, { dm: cast.dm, pages: cast.channels.pages.id, forum: cast.channels.forum.id, stage: cast.channels.stage.id, voice: cast.channels.voice.id })
  F.dmMessage = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'in the DM') returning id`, [cast.dm, people.member.id]))[0].id
  // A poll and a held message come from the socket in their suites; here straight from the database is enough to be
  // asked about (their routes read the row)
  F.poll = (await query(`insert into polls (message_id, question, ends_at) values ($1, 'Matrix?', now() + interval '1 day') returning id`, [F.message]))[0].id
  // (fix 1) a category everyone sees, for folding; an answer of the poll, for voting
  // (a message with no poll, for editing and deleting: one with a poll can't be edited)
  F.plainMessage = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'the matrix edits this') returning id`, [general, O.id]))[0].id
  F.forumPost = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'a post for the matrix') returning id`, [cast.channels.forum.id, O.id]))[0].id
  await query(`insert into forum_posts (message_id, channel_id, title) values ($1, $2, 'Matrix post')`, [F.forumPost, cast.channels.forum.id])
  F.openCategory = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'Open', type: 'category' })).json.channel.id
  F.pollAnswer = (await query(`insert into poll_answers (poll_id, position, text) values ($1, 0, 'Yes') returning id`, [F.poll]))[0].id
  const hold = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Matrix hold', words: [`matrixhold${T}`], action: 'hold' })).json.filter
  F.filter = hold.id
  F.held = (await query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, filter_name, held_by) values ($1, $2, $3, $4, 'held for the matrix', 'Matrix hold', 'filter') returning id`, [S, general, people.member.id, randomUUID()]))[0].id

  // The demo account's token (a demo account connects only with one)
  const demoToken = `slandr_${randomBytes(30).toString('base64url')}`
  await query(`insert into bot_tokens (bot_id, hash, prefix) values ($1, $2, $3)`, [people.demo.id, createHash('sha256').update(demoToken).digest('hex'), demoToken.slice(0, 13)])

  // ------------------------------------------------------------ the cast, as the matrix asks
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const bitsOf = (id) => BigInt(roles.find((r) => r.id === id).permissions)
  const everyone = bitsOf(cast.everyoneId)
  const VIEW_LOOK = Permissions.VIEW_CHANNEL | Permissions.READ_HISTORY
  const MOD_LOOK = VIEW_LOOK | Permissions.SEND_MESSAGES | Permissions.MENTION_EVERYONE | Permissions.MANAGE_MESSAGES | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS |
    Permissions.SEND_IN_THREADS | Permissions.ADD_REACTIONS | Permissions.MANAGE_THREADS | Permissions.TIMEOUT_MEMBERS
  const ALL = Object.values(Permissions).reduce((a, b) => a | b, 0n)
  const instanceOf = async (u) => {
    const [row] = await query(`select u.role, r.permissions from "user" u left join instance_roles r on r.id = u.instance_role_id where u.id = $1`, [u.id])
    return row.role === 'creator' ? { creator: true, bits: 0x7fffffff } : { creator: false, bits: row.permissions ?? 0 }
  }
  const asker = async (tag, u, more) => ({ tag, cookie: u.cookie, id: u.id, kind: 'person', member: false, look: null, owner: false, perms: 0n, deact: false, instance: await instanceOf(u), ...more })
  const serverCast = [
    await asker('outsider', people.outsider, {}),
    await asker('member', people.member, { member: true, perms: everyone }),
    await asker('proctor', people.proctor, { member: true, perms: everyone | bitsOf(cast.roles.proctor.id) }),
    await asker('provost', people.provost, { member: true, perms: everyone | bitsOf(cast.roles.provost.id) }),
    // (fix 1) Manage server alone (the cast's ServerMgr role): what a Manage-server-only member is answered
    await asker('serverMgr', people.serverMgr, { member: true, perms: everyone | bitsOf(cast.roles.serverMgr.id) }),
    await asker('principal', O, { member: true, owner: true, perms: ALL }),
    await asker('deactivated', people.deact, { member: true, perms: everyone, deact: true }),
    { ...await asker('bot', { id: people.bot.id }, { member: true, perms: everyone | bitsOf(cast.roles.proctor.id) }), cookie: null, token: cast.botToken, kind: 'bot' },
    { ...await asker('demo', { id: people.demo.id }, { member: true, perms: everyone }), cookie: null, token: demoToken, kind: 'demo' },
    await asker('adminNoLook', people.admLocks, {}),
    await asker('lookView', people.admViewer, { look: 'view', perms: VIEW_LOOK }),
    await asker('lookModerate', people.admMod, { look: 'moderate', perms: MOD_LOOK }),
    await asker('creator', cast.instance.creator, {}),
  ]
  const instanceCast = [
    await asker('iUser', cast.instance.user, {}), await asker('iHost', cast.instance.host, {}), await asker('iAdmin', cast.instance.admin, {}),
    await asker('iNarrow', cast.instance.narrow, {}), await asker('iCreator', cast.instance.creator, {}), await asker('iDeactivated', cast.instance.deact, { deact: true }),
    { ...await asker('iBot', { id: people.bot.id }, {}), cookie: null, token: cast.botToken, kind: 'bot' },
  ]
  for (const a of [...serverCast, ...instanceCast]) if (a.cookie && a.kind === 'person' && !a.deact) await confirm(a)
  const confirmedAt = Date.now()

  // ------------------------------------------------------------ the locks on S
  const lockBits = Permissions.ATTACH_FILES | Permissions.VIDEO | Permissions.MENTION_EVERYONE | Permissions.CREATE_INVITE
  const LOCKS = { files: { attachments: false, linkPreviews: true }, video: { cameras: false, memberLimitMax: null }, mentions: { everyone: false }, invites: { who: 'nobody', maxHours: null } }
  for (const [k, value] of Object.entries(LOCKS)) {
    const res = await http(cast.admin.cookie, 'PUT', '/api/instance/locks', { serverId: S, key: k, value })
    if (res.status !== 200) throw new Error(`lock ${k}: ${res.status} ${JSON.stringify(res.json)}`)
  }

  // ------------------------------------------------------------ what the guards say
  /** can(), as lib/access.ts' is meant to be: a withheld bit refused to everyone; Administrator grants the rest. */
  const can = (a, bit, withheld) => {
    const asked = bit & ~withheld
    if (!asked) return false
    const bits = a.perms & ~withheld
    return (bits & Permissions.ADMINISTRATOR) !== 0n || (bits & asked) !== 0n
  }
  const inServer = (a) => a.member || !!a.look
  const PRE_SERVER = new Set(['requireAuth', 'requireCreator', 'requirePerson', 'requireNotDemo', 'confirmedRecently'])
  /** What the guards (and GATES) expect of one asker on one route: { allow: true } or { status, why }. */
  /** The instance bits a person holds (the Creator all of them). */
  const iHas = (a, names) => !a.deact && (a.instance.creator || (a.instance.bits & ibitOf(names)) !== 0)
  /**
   * Each guard's rule, by its name (routes.json): a refusal, or null to go on. A guard with no rule here makes the route
   * one the matrix can't judge (the suite fails naming it), so a new guard is given its rule before anything passes.
   */
  const GUARD_RULES = [
    [/^requireAuth$/, (a) => (a.deact ? { status: 403, why: 'requireAuth' } : null)],
    [/^requireSignedIn$/, () => null],
    [/^rateLimit\(.+\)$/, () => null],
    [/^requireRoom$/, () => null],
    [/^memberListLimit$/, () => null],
    [/^requirePerson$/, (a) => (a.kind === 'bot' ? { status: 403, why: 'requirePerson' } : null)],
    [/^requireNotDemo$/, (a) => (a.kind === 'demo' ? { status: 403, why: 'requireNotDemo' } : null)],
    [/^confirmedRecently$/, (a) => (a.kind !== 'person' ? { status: 403, why: 'confirmedRecently' } : null)],
    [/^selfBot$/, (a) => (a.kind !== 'bot' ? { status: 403, why: 'selfBot' } : null)],
    [/^requireMember$/, (a) => (!inServer(a) ? { status: 404, why: 'requireMember' } : null)],
    [/^requireMembership$/, (a) => (!a.member ? { status: 404, why: 'requireMembership' } : null)],
    // a server profile's picture or banner (routes/media): no look (404), Change nickname (403)
    [/^mayChange$/, (a, _, w) => (!a.member ? { status: 404, why: 'mayChange' } : !a.owner && !can(a, Permissions.CHANGE_NICKNAME, w) ? { status: 403, why: 'mayChange(CHANGE_NICKNAME)' } : null)],
    // S isn't public: the page a public server has isn't S's (routes/media, routes/serverTours)
    [/^mustBePublic$/, () => ({ status: 409, why: 'mustBePublic: S is not public' })],
    [/^requirePermission\(([A-Z_|]+)\)$/, (a, m, w) => (!inServer(a) ? { status: 404, why: m[0] }
      : !can(a.owner ? { perms: ALL } : a, bitOf(m[1]), w) ? { status: 403, why: m[0], bits: m[1] } : null)],
    [/^requireOwner$/, (a) => (!a.owner ? { status: inServer(a) ? 403 : 404, why: 'requireOwner' } : null)],
    [/^requireInstancePermission\(([A-Z_|]+)\)$/, (a, m) => (!iHas(a, m[1]) ? { status: 403, why: m[0], bits: m[1] } : null)],
    [/^requireInstanceAdmin$/, (a) => (a.deact || !(a.instance.creator || (a.instance.bits & INSTANCE_ADMIN_PERMISSIONS) !== 0) ? { status: 403, why: 'requireInstanceAdmin' } : null)],
    [/^requireCreator$/, (a) => (a.deact ? { status: 403, why: 'requireCreator' } : a.kind !== 'person' || !a.instance.creator ? { status: 403, why: 'requireCreator' } : null)],
    [/^creatorOnly\(\w+\)$/, (a) => (!a.instance.creator ? { status: 403, why: 'creatorOnly' } : null)],
    // routes/instance/index.ts:251 (Edit About or Manage access), routes/hosting/index.ts:37-45
    [/^searchReaders$/, (a) => (!iHas(a, 'EDIT_ABOUT|MANAGE_ACCESS') ? { status: 403, why: 'searchReaders', bits: 'EDIT_ABOUT|MANAGE_ACCESS' } : null)],
    [/^either$/, (a) => (!iHas(a, 'MANAGE_USERS|MANAGE_ACCESS') ? { status: 403, why: 'either', bits: 'MANAGE_USERS|MANAGE_ACCESS' } : null)],
    [/^needWays$/, (a) => (!iHas(a, 'MANAGE_ACCESS') ? { status: 403, why: 'needWays', bits: 'MANAGE_ACCESS' } : null)],
    [/^needAnswers$/, (a) => (!iHas(a, 'MANAGE_USERS') ? { status: 403, why: 'needAnswers', bits: 'MANAGE_USERS' } : null)],
  ]
  const ruleOf = (guard) => GUARD_RULES.find(([re]) => re.test(guard))
  /** Why the matrix can't judge a route (it fails, naming it), or null. */
  const unjudged = (r) => {
    const unknown = r.guards.filter((g) => !ruleOf(g))
    if (unknown.length) return `no rule for ${unknown.join(', ')} (GUARD_RULES)`
    if (GATES[key(r)]) return null
    if (/:(channelId|messageId|pollId|pageId)\b/.test(r.path)) return 'it takes a channel, a message, a poll or a page, and GATES says nothing of it'
    if (serverScoped(r) || /:serverId\b/.test(r.path)) {
      if (!r.guards.some((g) => /^(requirePermission|requireOwner|requireMembership|requireInstance|requireCreator|mayChange)/.test(g))) return 'its guards stop at requireAuth or requireMember, and GATES says nothing of it'
    }
    return null
  }
  /** What the guards (and GATES) expect of one asker on one route: { allow: true } or { status, why, bits }. */
  function expected(a, r, { withheld = lockBits } = {}) {
    for (const guard of r.guards) {
      const [re, rule] = ruleOf(guard) ?? []
      if (!rule) return { status: 'unjudged', why: `no rule for ${guard}` }
      const out = rule(a, re.exec(guard), withheld)
      if (out) return out
    }
    const gate = GATES[key(r)]
    const locked = LOCKED_ROUTES[key(r)]
    const lockedNow = locked && (withheld & bitOf(locked.bit)) ? { status: locked.locked, why: `${locked.bit} withheld by S's lock`, bits: locked.bit } : null
    // (a gate's `lockFirst`: the handler says a lock's 409 before it asks the bit, routes/invites)
    if (gate?.lockFirst && lockedNow && inServer(a)) return lockedNow
    if (gate) {
      const out = gated(a, gate, withheld)
      if (out) return out
    }
    if (lockedNow) return lockedNow
    return { allow: true }
  }
  /**
   * A handler's own check (GATES). `gate` is the kind, with a shorthand `kind:BITS` (`channel:X` 403 without X,
   * `channel404:X` 404 without it); `hidden` 404 without those bits, `need`/`needAll` 403 without them (any of a mask,
   * every mask of the list), `lookNeed` 403 for a look without it (actsBy), `looks` every look refused, `author` the
   * fixture's author (who passes `need`), `body` the valid body the route is asked with.
   */
  function gated(a, gate, withheld) {
    const [kind, short] = gate.gate.split(':')
    const has = (bits) => can(a.owner ? { perms: ALL } : a, bitOf(bits), withheld)
    const refuse = (status, bits) => ({ status, why: gate.gate + (bits ? ` (${bits})` : ''), bits })
    if (gate.looks && a.look && inServer(a)) return refuse(gate.looks)
    switch (kind) {
      case 'anyone': return null
      case 'none404': return refuse(404)
      case 'dm': return a.tag === 'member' ? null : refuse(404)
      case 'holder': return a.tag === short ? null : refuse(404)
      case 'membership': return a.member ? null : refuse(404)
      case 'owner': return a.owner ? null : refuse(404)
      case 'ibit': return iHas(a, short) ? null : refuse(403, short)
      case 'guards': return null
      case 'none403': return refuse(403)
      // routes/dms: a person (not a bot first) who shares a server with the target; routes/friends: hidden (404) else
      case 'sharesServer': return a.member && a.kind === 'person' ? null : refuse(403)
      case 'sharesServer404': return a.member ? null : refuse(404)
      // routes/roles DELETE /owner: Lock settings (not the Principal) or a moderating look; else 403 in the server, 404 out
      case 'resetTitle': return (!a.owner && iHas(a, 'LOCK_SETTINGS')) || a.look === 'moderate' ? null : inServer(a) ? refuse(403) : refuse(404)
      case 'member': case 'channel': case 'channel404': case 'bit': case 'bit404': {
        if (!inServer(a)) return refuse(404)
        const hidden = [kind === 'channel404' || kind === 'bit404' ? short : null, gate.hidden].filter(Boolean)
        for (const h of hidden) if (!has(h)) return refuse(404, h)
        if (gate.lookNeed && a.look && !has(gate.lookNeed)) return refuse(403, gate.lookNeed)
        if (gate.author && a.tag === gate.author) return null
        const need = [kind === 'channel' || kind === 'bit' ? short : null, gate.need, ...(gate.needAll ?? [])].filter(Boolean)
        for (const n of need) if (!has(n)) return refuse(gate.author && !gate.need && !short ? 403 : 403, n)
        if (gate.author && !need.length) return refuse(403, 'the author alone')
        return null
      }
      default: throw new Error(`unknown gate ${gate.gate}`)
    }
  }

  // ------------------------------------------------------------ the routes
  const asked = [], skipped = new Map()
  for (const r of routes) {
    if (r.method === 'HEAD') continue
    const why = skipOf(r)
    if (why) { skipped.set(why, (skipped.get(why) ?? 0) + 1); continue }
    if (ONLY && !ONLY.test(key(r))) continue
    const part = instanceRoute(r) ? 'instance' : 'server'
    if (PART !== 'all' && PART !== part) continue
    asked.push(r)
  }
  console.log(`# ${asked.length} routes asked (${PART}), ${[...skipped.values()].reduce((a, b) => a + b, 0)} skipped: ${[...skipped].map(([w, n]) => `${n} ${w.split(':')[0]}`).join('; ')}`)
  // (0.10.0, K3 fix 1) Nothing is let through by default: a route with a guard the matrix has no rule for, one that takes
  // a channel's, message's, poll's or page's id, or a server's route whose guards stop at requireAuth or requireMember,
  // is judged only by its GATES line
  check('every asked route is one the matrix can judge (a rule for each guard; GATES for what a handler checks itself)', [],
    asked.map((r) => [key(r), unjudged(r)]).filter(([, why]) => why).map(([k, why]) => `${k}: ${why}`))
  const dig = (v) => (v.includes('.') ? v.split('.').reduce((o, k) => o[k], F) : F[v])
  /** The fixture's key for a parameter of a route: the kind of thing the route is for, else the side's own. */
  const fixtureKey = (r, p, side) => {
    const m = PARAMS[p]
    return m.where?.find(([re]) => re.test(r.path))?.[1] ?? (side === 'write' ? m.write : undefined) ?? m.read
  }
  const NILLABLE = new Set(['serverId', 'channelId', 'messageId', 'roleId', 'pageId', 'pollId', 'eventId', 'heldId', 'webhookId', 'tagId', 'filterId', 'inviteId', 'badgeId', 'reportId', 'botId', 'tokenId', 'deviceId', 'userId'])
  /** The route's path with its ids: S's real ones, every id nil (rule 2), or a leaf of server T's (rule 2's leaf). */
  const fill = (r, side, variant = 'real') => r.path.replace(/:([A-Za-z]+)/g, (_, p) => {
    if (variant === 'nil' && NILLABLE.has(p)) return NIL
    if (variant === 'nilLeaf' && NILLABLE.has(p) && p !== 'serverId') return NIL
    if (variant === 'foreign' && PARAMS[p].foreign && p !== 'serverId') return dig(PARAMS[p].foreign)
    return dig(fixtureKey(r, p, side))
  }).replace(/\*/g, 'x') + (QUERY[key(r)] ?? '').replace(/\{(\w+)\}/g, (_, k) => F[k])
  /** The body a route is asked with: GATES' valid one (its ids filled from the fixture), else `{}`; none for GET and DELETE. */
  const fillBody = (v) => (typeof v === 'string' ? v.replace(/^\{(\w+)\}$/, (_, k) => F[k]) : Array.isArray(v) ? v.map(fillBody)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillBody(x)])) : v)
  const bodyOf = (r) => (r.method === 'GET' || r.method === 'DELETE' ? undefined : fillBody(GATES[key(r)]?.body ?? BODIES[key(r)] ?? {}))
  /** Whether a route is asked with an id there's no fixture of (so whoever is let through is answered 404). */
  const MADE_UP = new Set(['nil', 'pictureName'])
  const madeUp = (r) => paramsOf(r.path).some((p) => MADE_UP.has(fixtureKey(r, p, r.method === 'GET' ? 'read' : 'write')))

  const jobs = []
  for (const r of asked) {
    const askers = instanceRoute(r) ? instanceCast : serverCast
    for (const a of askers) {
      let want = expected(a, r)
      const guardsAllow = !!want.allow
      if (want.allow && madeUp(r)) want = { status: 'none', why: 'asked with a made-up id (no fixture of it): no such thing' }
      const write = r.method !== 'GET'
      if (want.allow && (r.method === 'DELETE' || DESTRUCTIVE[key(r)] || (instanceRoute(r) && write))) continue
      // Reads first, then the refused writes, the refused DELETEs, and last the writes let through (each may change what
      // a later one finds, so none of them comes before a refusal is asked)
      jobs.push({ r, a, want, guardsAllow, phase: r.method === 'GET' ? 0 : !want.allow ? (r.method === 'DELETE' ? 2 : 1) : 3 })
    }
  }
  jobs.sort((x, y) => x.phase - y.phase)
  console.log(`# ${jobs.length} asks planned`)
  const wrong = [], rule1 = [], rule2 = [], badRefusals = [], acted = [], masked = new Map(), maskedWhy = new Map()
  // The server's health while the matrix asks: /health's time every quarter second
  const healthTimes = []
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const at = performance.now()
      await fetch(`${BASE}/health`).then((r) => r.body?.cancel()).catch(() => {})
      healthTimes.push(performance.now() - at)
      await new Promise((r) => setTimeout(r, 250))
    }
  })()
  const askStart = Date.now()
  for (const phase of [0, 1, 2, 3]) {
    const these = jobs.filter((j) => j.phase === phase)
    if (Date.now() - confirmedAt > 4 * 60_000) for (const a of [...serverCast, ...instanceCast]) if (a.cookie && a.kind === 'person' && !a.deact) await confirm(a)
    await pool(these, async (j) => {
      const { r, a, want } = j
      const side = r.method === 'GET' ? 'read' : 'write'
      const body = bodyOf(r)
      const got = await ask(a, r.method, fill(r, side), body)
      j.got = got
      const found = EXCEPTIONS[key(r)]?.[a.tag] ?? EXCEPTIONS[key(r)]?.['*']
      const ex = found && (!found.onlyAllowed || j.guardsAllow) ? found : null
      const wantClass = ex ? ex.class : want.allow ? 'allow' : want.status
      // (let through to a made-up id: no such thing, 404, or the body refused before it was looked up, 400)
      const ok = wantClass === 'allow'
        ? (r.method === 'GET' ? got.status >= 200 && got.status < 300 : ![401, 403, 404].includes(got.status))
        : wantClass === 'none' ? [400, 404].includes(got.status) : got.status === wantClass
      if (!ok) wrong.push({ r, a, want: wantClass, why: ex?.why ?? want.why, got })
      if (wantClass === 'allow' && r.method !== 'GET' && got.status >= 200 && got.status < 300) acted.push(`${key(r)} as ${a.tag}: ${got.status}`)
      // (a write let through and answered 400 proves only that the guards let it through: counted by its gate, and listed)
      if (wantClass === 'allow' && got.status === 400) { const g = (GATES[key(r)]?.gate ?? 'guards only').split(':')[0]; masked.set(g, [...(masked.get(g) ?? []), `${key(r)} as ${a.tag}`]); maskedWhy.set(key(r), got.text.slice(0, 120)) }
      // The denied side's answers: refusals only
      if (wantClass !== 'allow' && wantClass !== 'none' && !(typeof wantClass === 'number' && wantClass < 300) && ((got.status >= 200 && got.status < 300) || got.status === 400)) badRefusals.push(`${key(r)} as ${a.tag}: ${got.status}`)
      // Rule 1: someone not in the server never hears 403 on a server's route
      if (serverScoped(r) && !inServer(a) && a.member === false && got.status === 403 && !a.deact && !RULE1_EXEMPT[key(r)]) rule1.push({ r, a, got })
      // Rule 2: a refusal answers the same for the real id and the nil one
      // (for whoever isn't let in: not in the server, or refused before it is read, as a deactivated account, a bot or a
      // demo account is by its guard)
      if (serverScoped(r) && wantClass !== 'allow' && wantClass !== 'none' && ((!ex && wantClass === 404) || !inServer(a) || PRE_SERVER.has(want.why))) {
        // (fix 1: someone in the server, refused by a handler, is compared with a made-up leaf in S, the server being theirs
        // to know; anyone else with every id made up)
        const variant = inServer(a) && !PRE_SERVER.has(want.why) ? 'nilLeaf' : 'nil'
        const other = await ask(a, r.method, fill(r, side, variant), body)
        if (other.status !== got.status || other.text !== got.text) rule2.push({ r, a, got, other, variant })
      }
    })
    // The fixture still stands after each group
    const stands = (await http(O.cookie, 'GET', base)).status === 200 && (await query(`select count(*)::int n from server_members where server_id = $1`, [S]))[0].n > 10
    if (!stands) throw new Error(`the fixture fell after phase ${phase}: server ${S} or its members gone (a missing guard?)`)
  }

  // Rule 2's leaf ids: the Principal, a leaf id of T in S's path answers as the nil leaf does
  const leafRoutes = asked.filter((r) => serverScoped(r) && r.path.startsWith('/api/servers/') && /:(channelId|messageId|roleId)\b/.test(r.path) && (r.method === 'GET'))
  const principal = serverCast.find((a) => a.tag === 'principal')
  await pool(leafRoutes, async (r) => {
    const [foreign, nil] = [await ask(principal, r.method, fill(r, 'read', 'foreign')), await ask(principal, r.method, fill(r, 'read', 'nilLeaf'))]
    if (foreign.status !== nil.status || foreign.text !== nil.text) rule2.push({ r, a: principal, got: foreign, other: nil, variant: 'T\'s leaf' })
  })

  // ------------------------------------------------------------ (fix 1) answers that tell what exists
  {
    const outsider = serverCast.find((x) => x.tag === 'outsider')
    const [real, nilS] = [await ask(outsider, 'GET', `${base}/threads`), await ask(outsider, 'GET', `/api/servers/${NIL}/threads`)]
    check('GET …/threads answers someone not in the server the same for S as for a made-up server', [real.status, real.text], [nilS.status, nilS.text])
  }
  // (fix 2) the member list narrowed by a private channel the asker can't see: refused as a made-up one, byte for byte
  // (0.10.0 F9a; K3-10 until then)
  {
    const member = serverCast.find((x) => x.tag === 'member')
    const priv = cast.channels.private.id
    const [real, madeUpCh] = [await ask(member, 'GET', `${base}/members?channelId=${priv}`), await ask(member, 'GET', `${base}/members?channelId=${randomUUID()}`)]
    check('GET …/members?channelId= answers a private channel the asker can\'t see as a made-up one', [madeUpCh.status, madeUpCh.text], [real.status, real.text])
  }
  // (fix 1) POST /api/dms with a stranger's real id and a made-up one, by the outsider: the same answer, byte for byte
  // (0.10.0 F9a; K3-7 until then)
  {
    const outsider = serverCast.find((x) => x.tag === 'outsider')
    const [real, madeUpId] = [await ask(outsider, 'POST', '/api/dms', { userId: F.target }), await ask(outsider, 'POST', '/api/dms', { userId: randomUUID() })]
    check('POST /api/dms answers a stranger\'s real id as a made-up one', [madeUpId.status, madeUpId.text], [real.status, real.text])
  }

  // ------------------------------------------------------------ the bit cases (k3f): each bit shown granted and refused
  const answerOf = new Map(jobs.filter((j) => j.got).map((j) => [`${key(j.r)} ${j.a.tag}`, j.got.status]))
  const castOf = (kind) => (kind === 'server' ? serverCast : instanceCast)
  const bitWrong = []
  for (const [kind, bit, side, route, who] of BIT_CASES) {
    const r = routes.find((x) => key(x) === route)
    if (!r) { bitWrong.push(`${kind} ${bit} ${side}: ${route} is not in test/routes.json`); continue }
    if (!(kind === 'server' ? Permissions : InstancePermissions)[bit]) { bitWrong.push(`${kind} ${bit}: no such bit`); continue }
    const status = answerOf.get(`${route} ${who}`)
    if (status === undefined) { if (!ONLY && PART === 'all') bitWrong.push(`${kind} ${bit} ${side}: ${route} wasn't asked as ${who}`); continue }
    const ok = side === 'granted' ? ![401, 403, 404].includes(status) : status === 403
    if (!ok) bitWrong.push(`${kind} ${bit} ${side}: ${route} as ${who} answered ${status}`)
    // (fix 1) A refused case is this bit's refusal: what the route's guards or GATES refuse it for names the bit, so a guard
    // swapped to another bit the asker also lacks can't stand in for it
    if (side === 'refused') {
      const why = expected(castOf(kind).find((x) => x.tag === who), r)
      if (!(why.bits ?? '').split('|').includes(bit)) bitWrong.push(`${kind} ${bit} refused: ${route} refuses ${who} for ${why.why ?? 'nothing'} (${why.bits ?? 'no bit'}), not for ${bit}`)
    }
    // …and a granted one has a refusal beside it on the same route: an entry, else someone of the cast without the bit
    if (side === 'granted' && !BIT_CASES.some(([k2, b2, s2, r2]) => k2 === kind && b2 === bit && s2 === 'refused' && r2 === route)) {
      const lacking = castOf(kind).find((x) => { const w = expected(x, r); return !w.allow && w.status === 403 && (w.bits ?? '').split('|').includes(bit) && answerOf.has(`${route} ${x.tag}`) })
      if (!lacking) bitWrong.push(`${kind} ${bit} granted on ${route}: nobody of the cast is refused it there (add a refused entry)`)
      else if (answerOf.get(`${route} ${lacking.tag}`) !== 403) bitWrong.push(`${kind} ${bit}: ${route} as ${lacking.tag}, who lacks it, answered ${answerOf.get(`${route} ${lacking.tag}`)}`)
    }
  }
  check(`each of the ${BIT_CASES.length} bit cases (BIT_CASES) answers its side (granted let through, refused 403 for that bit), each granted one beside a refusal`, [], bitWrong)

  // ------------------------------------------------------------ the channel layer (k3c): a channel's routes by getChannelAccess
  // Every route a handler gates by the channel (GATES' `channel…`, a text channel's) asked about six channels of the cast
  // that differ by who opens them (#private, a person's allow over a role's deny, the 18+ channel, a synced and an unsynced
  // child of a private category, a read-only one) and #general, by the people for whom they differ. The truth is the
  // server's own lib/access.ts (access-agree.oracle.ts): no access is 404, the same bytes as for a made-up channel; access
  // without the route's bit is 403 (404 where the handler says so); otherwise let through. Writes only on the refused side.
  if (PART === 'all' || PART === 'channels') {
    const textKinds = ['general', 'private', 'userBeatsRole', 'age', 'synced', 'unsynced', 'readonly']
    const chan = Object.fromEntries(textKinds.map((k) => [k, cast.channels[k].id]))
    const msgIn = {}
    for (const [k, id] of Object.entries(chan)) msgIn[k] = (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [id, O.id, `matrix in ${k}`]))[0].id
    const pollIn = {}
    for (const [k] of Object.entries(chan)) pollIn[k] = (await query(`insert into polls (message_id, question, ends_at) values ($1, 'Here?', now() + interval '1 day') returning id`, [msgIn[k]]))[0].id
    const askersC = ['member', 'minor', 'proctor', 'provost', 'listed', 'chanMod', 'head', 'coHigh', 'muted', 'chanMgr', 'roleMgr', 'serverMgr', 'principal', 'outsider', 'admViewer', 'admMod', 'admExpired', 'admStale']
      .filter((t) => people[t]).map((t) => ({ tag: t, cookie: people[t].cookie, id: people[t].id }))
    if (cast.botToken) askersC.push({ tag: 'bot', token: cast.botToken, id: people.bot.id })
    for (const a of askersC) if (a.cookie && Date.now() - confirmedAt > 0) void 0
    // The oracle: the server's own getChannelAccess and can() per bit, for each asker and channel
    const { spawnSync } = await import('node:child_process')
    const run = spawnSync(`${REPO}/apps/server/node_modules/.bin/tsx`, ['test/integration/access-agree.oracle.ts'], {
      cwd: `${REPO}/apps/server`, input: JSON.stringify({ serverId: S, people: askersC.map((a) => a.id), channels: Object.values(chan), dms: [], members: [] }), encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
    const line = run.stdout?.split('\n').find((l) => l.startsWith('ORACLE '))
    if (!line) throw new Error(`the oracle gave no answer (exit ${run.status}): ${(run.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`)
    const truth = JSON.parse(line.slice('ORACLE '.length)).people
    const channelRoutes = routes.filter((r) => r.method !== 'HEAD' && !skipOf(r) && (!ONLY || ONLY.test(key(r))) && /^channel/.test(GATES[key(r)]?.gate ?? '')
      && (/:channelId\b/.test(r.path) || /^\/api\/(messages|polls)\//.test(r.path)) && !PARAMS.channelId.where.some(([re]) => re.test(r.path)))
    const fillC = (r, k, variant) => r.path.replace(/:([A-Za-z]+)/g, (_, p) => {
      if (p === 'channelId') return variant === 'nil' ? NIL : chan[k]
      if (p === 'messageId') return variant === 'nil' ? NIL : msgIn[k]
      if (p === 'pollId') return variant === 'nil' ? NIL : pollIn[k]
      return dig(fixtureKey(r, p, r.method === 'GET' ? 'read' : 'write'))
    }) + (QUERY[key(r)] ?? '').replace(/\{general\}/g, variant === 'nil' ? NIL : chan[k]).replace(/\{(\w+)\}/g, (_, x) => F[x])
    const cJobs = []
    for (const r of channelRoutes) for (const k of textKinds) for (const a of askersC) {
      const t = truth[a.id].channels[chan[k]]
      const [kind, bit] = GATES[key(r)].gate.split(':')
      const bits = t.bits ? BigInt(t.bits) : 0n
      const want = !t.access ? 404 : bit && !(bits & bitOf(bit)) ? (kind === 'channel404' ? 404 : 403) : 'allow'
      if (want === 'allow' && r.method !== 'GET') continue
      cJobs.push({ r, k, a, want })
    }
    const cWrong = [], cRule2 = []
    await pool(cJobs, async (j) => {
      const { r, k, a, want } = j
      const body = r.method === 'GET' || r.method === 'DELETE' ? undefined : {}
      const got = await ask(a, r.method, fillC(r, k), body)
      const ok = want === 'allow' ? got.status >= 200 && got.status < 300 : got.status === want || (got.status === 400 && r.method !== 'GET')
      if (!ok) cWrong.push(`${key(r)} in #${k} as ${a.tag}: expected ${want}, got ${got.status} ${got.text.slice(0, 100)}`)
      if (want === 404 && got.status === 404) {
        const nil = await ask(a, r.method, fillC(r, k, 'nil'), body)
        if (nil.status !== got.status || nil.text !== got.text) cRule2.push(`${key(r)} in #${k} as ${a.tag}: ${got.text.slice(0, 80)} ≠ ${nil.text.slice(0, 80)}`)
      }
    })
    const k4 = cWrong.filter((w) => / got 400 /.test(w))
    console.log(`  the channel layer: ${channelRoutes.length} routes × ${textKinds.length} channels × ${askersC.length} people, ${cJobs.length} asks`)
    check(`each channel route answers by getChannelAccess and the route's bit, as lib/access.ts says, for ${textKinds.length} channels and ${askersC.length} people`, [], cWrong)
    check('…and where a channel isn\'t theirs, the answer is the same, byte for byte, as for a made-up channel', [], cRule2)
    void k4
  }

  // ------------------------------------------------------------ the locked bits on a plain server U, and an unknown plugin
  // U: the Principal's, with the member in it and a pages channel with a page; no lock. The same asks as on S above, where
  // the locks refused them: here they're let through (anything but 401, 403, 404 and 409)
  const u = (await http(O.cookie, 'POST', '/api/servers', { name: `Matrix U ${T}` })).json
  U = u.server.id
  await joinByInvite(O, U, people.member)
  const uPages = (await http(O.cookie, 'POST', `/api/servers/${U}/channels`, { name: 'u-pages', type: 'pages' })).json.channel.id
  // (the Principal edits pages; the member doesn't, so on U the member asks the two that need no Edit pages)
  const uPage = (await http(O.cookie, 'POST', `/api/channels/${uPages}/pages`, { title: 'U page', content: 'words' })).json.page.id
  const onU = { serverId: U, general: u.defaultChannelId, pages: uPages, page: uPage }
  const uFill = (r) => r.path.replace(/:([A-Za-z]+)/g, (_, p) => onU[fixtureKey(r, p, 'write')] ?? onU[p]) + (QUERY[key(r)] ?? '').replace(/\{(\w+)\}/g, (_, k) => onU[k])
  const lockedPairs = []
  for (const [k, l] of Object.entries(LOCKED_ROUTES)) {
    const r = routes.find((x) => key(x) === k)
    if (!r) { lockedPairs.push(`${k}: not in test/routes.json`); continue }
    for (const tag of ['principal', ...(k.includes('/pages/') ? [] : ['member'])]) {
      const a = serverCast.find((x) => x.tag === tag)
      const onS = await ask(a, r.method, fill(r, 'write'), {})
      const there = await ask(a, r.method, uFill(r), {})
      const ok = onS.status === l.locked && ![401, 403, 404, 409].includes(there.status)
      if (!ok) lockedPairs.push(`${k} as ${tag}: on S (locked) ${onS.status}, on U ${there.status} ${there.text.slice(0, 80)}`)
      else console.log(`  ${k} as ${tag}: on S under the lock ${onS.status}, on U ${there.status}`)
    }
  }
  check(`each route that asks a locked bit is refused on S under the lock, the Principal too, and let through on U (${Object.keys(LOCKED_ROUTES).length} routes)`, [], lockedPairs)
  const unknownPlugin = []
  for (const a of [null, ...serverCast]) {
    const res = await ask(a, 'GET', `/api/plugins/no-such-plugin-${T}/x`)
    if (res.status !== 404) unknownPlugin.push(`${a?.tag ?? 'signed out'}: ${res.status}`)
  }
  check('an unknown plugin\'s path answers 404 to every member of the cast, and signed out', [], unknownPlugin)

  sampling = false
  await sampler
  console.log(`  allowed side answered 400 (the guards let it through; the body refused after): ${[...masked].map(([g, l]) => `${g} ${l.length}`).join(', ') || 'none'}`)
  for (const [g, l] of masked) if (/^channel/.test(g)) console.log(`    ${g}: ${[...new Set(l.map((x) => x.split(' as ')[0]))].join('; ')}`)
  // A `channel…` gate's write let through and answered 400 is a route the allowed side proves nothing of: a body for it
  // (BODIES), or NO_BODY with why
  const unbodied = [...new Set((masked.get('channel') ?? []).concat(masked.get('channel404') ?? []).map((x) => x.split(' as ')[0]))].filter((k) => !NO_BODY[k])
  check('every channel route\'s write let through has a valid body or a reason it can\'t (NO_BODY)', [], unbodied.map((k) => `${k}: ${maskedWhy.get(k)}`))
  const sorted = [...healthTimes].sort((x, y) => x - y)
  const secs = (Date.now() - askStart) / 1000
  console.log(`  load: ${sent} requests in ${secs.toFixed(1)} s (${(sent / secs).toFixed(0)} a second, ${JOBS} at a time); /health ${sorted.length} times, median ${sorted[Math.floor(sorted.length / 2)]?.toFixed(0)} ms, slowest ${sorted.at(-1)?.toFixed(0)} ms`)

  // ------------------------------------------------------------ what the run found
  const known = (x) => Object.entries(KNOWN).find(([, k]) => k.match({ route: key(x.r), guards: x.r.guards, who: x.a.tag, got: x.got.status, want: x.want, rule: x.rule }))?.[0]
  const report = (list) => {
    const unexplained = []
    for (const x of list) { const lead = known(x); if (lead) todo[lead].push(`${key(x.r)} as ${x.a.tag}${x.rule ? ` (rule ${x.rule})` : ''}: ${x.got.status}`); else unexplained.push(x) }
    return unexplained
  }
  const w = report(wrong)
  // (MATRIX_DUMP=<file>: every disagreement as JSON, for working through a first run)
  if (process.env.MATRIX_DUMP) writeFileSync(process.env.MATRIX_DUMP, JSON.stringify({ wrong: w.map((x) => ({ route: key(x.r), guards: x.r.guards, who: x.a.tag, want: x.want, why: x.why, got: x.got.status, text: x.got.text.slice(0, 200) })),
    acted, rule1: rule1.map((x) => ({ route: key(x.r), who: x.a.tag })), rule2: rule2.map((x) => ({ route: key(x.r), who: x.a.tag, variant: x.variant, got: x.got.status, gotText: x.got.text.slice(0, 120), other: x.other.status, otherText: x.other.text.slice(0, 120) })) }, null, 1))
  const show = (x) => `${key(x.r)} as ${x.a.tag}: expected ${x.want} (${x.why}), got ${x.got.status} ${x.got.text.slice(0, 120)}`
  if (w.length) for (const x of w.slice(0, 400)) console.log(`  DIFF ${show(x)}`)
  check(`every answer is what the guards, GATES and EXCEPTIONS say (${jobs.length} asks)`, 0, w.length)
  check('the denied side is refused (401, 403, 404, 409, 429), never 2xx and never 400', [], badRefusals.filter((b) => !wrong.some((x) => b.startsWith(`${key(x.r)} as ${x.a.tag}`) && known(x))))
  for (const x of rule1) x.rule = 1
  for (const x of rule2) x.rule = 2
  const r1 = report(rule1)
  check('rule 1: someone not in the server never gets 403 on a server\'s route', [], r1.map((x) => `${key(x.r)} as ${x.a.tag}`))
  const r2 = report(rule2)
  check('rule 2: a refusal answers the same for S\'s real id as for the nil id, and T\'s leaf as the nil leaf', [], r2.map((x) => `${key(x.r)} as ${x.a.tag} (${x.variant}): ${x.got.status} ${x.got.text.slice(0, 60)} ≠ ${x.other.status} ${x.other.text.slice(0, 60)}`))
  console.log(`(${sent} requests in ${((Date.now() - started) / 1000).toFixed(1)} s)`)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const [lead, list] of Object.entries(todo)) if (list.length) console.log(`TODO  ${lead}: ${KNOWN[lead].what}: ${list.length} answer(s), e.g. ${list.slice(0, 8).join('; ')}`)
  // (U first: an account that still owns a server isn't deleted, so the Principal's was left for the next run)
  if (U && cast) await http(cast.people.principal.cookie, 'DELETE', `/api/servers/${U}`)
  if (cast) {
    await query(`delete from bot_tokens where bot_id = $1`, [cast.people.demo.id]).catch(() => {})
    await cast.cleanup()
  }
  if (target) await deleteAccount(target)
  console.log(`(access-matrix in ${((Date.now() - started) / 1000).toFixed(1)} s)`)
}
await finish()
