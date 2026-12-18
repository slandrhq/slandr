// Plugins (0.9.21, the Plugin API, version 1; server modules since 0.9.1): every part of the context a plugin gets,
// exercised through the test plugin in test/plugin (SLANDR_PLUGINS=<repo>/apps/server/test/plugin/index.mjs; CI mounts
// the folder into the container). Without it loaded, the suite skips. Each fixture in test/plugin/fixtures is a plugin
// Slandr must not start with: the suite starts a server of its own from the source for each (it stops before listening,
// so it shares the API's database and touches nothing) and checks it exits saying which plugin and why. It restarts
// the API under test once (the plugin's lifecycle.onClose), so that must come back by itself (a loop, or Docker), and it
// runs alone.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, connect, emit, sleep, joinByInvite, cookieOf, signIn, setRank, confirm, envVar, fixtureInvite, deleteInvite, T, BASE, ORIGIN, PASSWORD, REPO, RESTART_CHANNEL, redisPrefix, checkAnswer } from './helpers.mjs'
// Slandr's own permission checks, from the built shared package (CI builds it before the suites; the source can't be
// loaded by Node alone since it imports its i18n with .js paths, 0.9.20)
const { Permissions, hasPermission, InstancePermissions } = await import('@slandr/shared')

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const serverRequire = createRequire(`${REPO}/apps/server/package.json`)
const Redis = serverRequire('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const VERSION = JSON.parse(readFileSync(`${REPO}/apps/server/package.json`, 'utf8')).version

const P = 'it-plugins'
await cleanupLeftovers(P)

// The signed-event receiver (0.9.2) exists without any plugin, and says nothing.
check('with no source by that name, the event receiver answers 404', 404,
  (await fetch(`${BASE}/api/events/nobody`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status)

const ping = await http(null, 'GET', '/api/plugins/test-plugin/ping')
if (ping.status !== 200) {
  console.log('SKIP plugins: the test plugin isn’t loaded (start the server with SLANDR_PLUGINS=<repo>/apps/server/test/plugin/index.mjs)')
  await finish()
}

const [savedSettings] = await query(`select public_servers, landing_page from instance_settings where id = 1`)
const O = await signUp(P, 'owner', 'Mo Dular')
const users = [O]
let socket
const send = (channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

// Slandr's events about what people do (0.9.19), as the test plugin heard them. They're told after the reply, without
// being waited for: each check waits a moment for its event.
const told = async () => (await http(null, 'GET', '/api/plugins/test-plugin/told')).json.told
async function toldOf(name, match, { atLeast = 1, ms = 4000 } = {}) {
  const until = Date.now() + ms
  for (;;) {
    const found = (await told()).filter((e) => e.name === name && match(e.payload)).map((e) => e.payload)
    if (found.length >= atLeast || Date.now() > until) return found
    await sleep(100)
  }
}
// Each event's fields, exactly: ids, flags and kinds, never content, an address, a user agent or a referrer
const FIELDS = {
  'page.served': ['crawler', 'page', 'serverId'],
  'page.pressed': ['button', 'crawler', 'page', 'serverId'],
  'account.created': ['bot', 'demo', 'from', 'invite', 'userId', 'via'],
  'account.gone': ['bot', 'demo', 'how', 'userId'],
  'member.joined': ['atSignUp', 'bot', 'demo', 'serverId', 'userId', 'via'],
  'member.left': ['bot', 'demo', 'how', 'serverId', 'userId'],
  'person.connected': ['bot', 'demo', 'lastActiveAt', 'userId'],
  'message.posted': ['bot', 'channelId', 'demo', 'serverId', 'userId'],
  'reaction.added': ['bot', 'channelId', 'demo', 'serverId', 'userId'],
  'poll.voted': ['bot', 'channelId', 'demo', 'serverId', 'userId'],
  'call.joined': ['bot', 'channelId', 'demo', 'serverId', 'userId'],
}
// A public server's Join link: the public_join invite its going public made
const publicJoinInvite = async (serverId) => (await query(`select id, code from invites where server_id = $1 and public_join = true`, [serverId]))[0]

try {
  check('a plugin registers its own routes', { plugin: 'test-plugin' }, ping.json)

  // ------------------------------------------------------------ its own migrations
  const notes = await http(null, 'GET', '/api/plugins/test-plugin/notes')
  // Drizzle keeps journal tables in its own schema: Slandr's is drizzle.__drizzle_migrations.
  check('its migrations ran, in its own journal table', [1, 'made by the test plugin’s own migration'],
    [(await query(`select 1 from drizzle.plugin_test_plugin__migrations`)).length, notes.json.notes[0]?.note.replace("'", '’')])
  check('…and Slandr’s journal doesn’t know them', 0, (await query(`select 1 from drizzle.__drizzle_migrations where hash in (select hash from drizzle.plugin_test_plugin__migrations)`)).length)

  // ------------------------------------------------------------ the Plugin API's own parts (0.9.21)
  check('its routes are under /api/plugins/<name>, and nowhere else (the modules’ old place is gone)', [200, 404],
    [ping.status, (await http(null, 'GET', '/api/test-module/ping')).status])
  const signedOut = await http(null, 'GET', '/api/plugins/test-plugin/viewer')
  const viewer = (await http(O.cookie, 'GET', '/api/plugins/test-plugin/viewer')).json.viewer
  check('request.viewer: null signed out; signed in, the public shape and nothing more', [null, ['bot', 'deactivated', 'demo', 'id', 'instance'], O.id, false, false, false, 'boolean'],
    [signedOut.json.viewer, Object.keys(viewer ?? {}).sort(), viewer?.id, viewer?.deactivated, viewer?.demo, viewer?.bot, typeof viewer?.instance?.isCreator])
  const info = (await http(null, 'GET', '/api/plugins/test-plugin/info')).json.info
  const instanceName = (await http(null, 'GET', '/api/instance')).json.instance.name
  check('instance.info: its name, its address, Slandr’s version and the Plugin API’s', [instanceName, ORIGIN.replace(/\/+$/, ''), VERSION, '1.0.0'],
    [info?.name, info?.url, info?.version, info?.pluginApi])
  const keptValue = `kept-${T}`
  check('its Redis: what it sets is kept under plugin:test-plugin: in Slandr’s Redis, nothing outside it', [true, keptValue, keptValue, null],
    [(await http(null, 'PUT', '/api/plugins/test-plugin/kept', { value: keptValue })).json?.ok, (await http(null, 'GET', '/api/plugins/test-plugin/kept')).json?.value,
      await redis.get('plugin:test-plugin:kept'), await redis.get('kept')])
  const wrote = (await http(null, 'POST', '/api/plugins/test-plugin/audit', { actorId: O.id, action: 'test-plugin.wrote' })).json.entry
  check('audit.write: the entry in the interface’s shape, written as Slandr writes one (the actor’s name kept)',
    [['action', 'actorId', 'at', 'category', 'details', 'id', 'serverId', 'targetId'], 'test-plugin.wrote', O.id, 'access', 1],
    [Object.keys(wrote ?? {}).sort(), wrote?.action, wrote?.actorId, wrote?.category,
      (await query(`select 1 from audit_log where id = $1 and details->>'by' = 'test-plugin' and details->>'actorName' = $2`, [wrote?.id, O.name])).length])
  const heardAudit = (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.find((e) => e.event === 'audit' && e.id === wrote?.id)
  check('…and heard on the bus in that shape (targetId and at, none of Slandr’s column names)', [true, true, false, false],
    [!!heardAudit, typeof heardAudit?.at === 'string', 'targetUserId' in (heardAudit ?? {}), 'createdAt' in (heardAudit ?? {})])
  const ownEvent = await http(null, 'POST', '/api/plugins/test-plugin/emit', { event: 'test-plugin:hello' })
  const othersEvent = await http(null, 'POST', '/api/plugins/test-plugin/emit', { event: 'candr-insights:hello' })
  check('events.emit: under its own name, told and heard; under another’s, refused', [200, true, 400, false, true],
    [ownEvent.status, !!ownEvent.json?.echoed?.some((e) => e.said === 'test-plugin:hello'), othersEvent.status, othersEvent.json?.emitted, /own events/.test(othersEvent.json?.error ?? '')])

  // ------------------------------------------------------------ the event bus: audit
  const name = `Modular ${T}`
  const server = (await http(O.cookie, 'POST', '/api/servers', { name })).json.server
  const base = `/api/servers/${server.id}/channels`
  const channel = (await http(O.cookie, 'POST', base, { name: 'held' })).json.channel
  await http(O.cookie, 'PATCH', `/api/servers/${server.id}`, { name: `${name} 2` })
  let events = (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events
  check('audit entries reach the bus as they’re written', true, events.some((e) => e.event === 'audit' && e.action === 'server.rename' && e.actorId === O.id && e.serverId === server.id))

  // ------------------------------------------------------------ a say before deleting
  socket = await connect(O)
  const first = { id: (await send(channel.id, 'keep me')).messageId }
  const second = { id: (await send(channel.id, 'let me go')).messageId }
  await http(null, 'POST', '/api/plugins/test-plugin/hold', { channelId: channel.id })
  const held = await http(O.cookie, 'DELETE', `${base}/${channel.id}/messages/${first.id}`)
  check('a guard holds a deletion: 423 with the reason', [423, 'DELETION_HELD', 'This channel is on legal hold.'], [held.status, held.json.code, held.json.message])
  check('…and the message is still there', 1, (await query(`select 1 from messages where id = $1 and deleted_at is null`, [first.id])).length)
  const heldChannel = await http(O.cookie, 'DELETE', `${base}/${channel.id}`)
  check('the channel can’t go either', 423, heldChannel.status)
  const asking = { kind: 'message', ids: [first.id], channelId: channel.id, serverId: server.id, actorId: O.id, reason: 'deleted' }
  check('deletions.heldFor: the reason a guard gives', 'This channel is on legal hold.', (await http(null, 'POST', '/api/plugins/test-plugin/held', { deletion: asking })).json?.reason)
  await http(null, 'DELETE', `/api/plugins/test-plugin/hold/${channel.id}`)
  check('…and none once it’s lifted', null, (await http(null, 'POST', '/api/plugins/test-plugin/held', { deletion: asking })).json?.reason)
  const gone = await http(O.cookie, 'DELETE', `${base}/${channel.id}/messages/${second.id}`)
  check('with the hold lifted, deleting works', 204, gone.status)
  events = (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events
  const deleting = events.find((e) => e.event === 'deleting' && e.ids?.includes(second.id))
  check('…and the bus heard what went, whose, and why', ['message', channel.id, O.id, 'deleted'], [deleting?.kind, deleting?.channelId, deleting?.actorId, deleting?.reason])
  check('the held one was never announced', false, events.some((e) => e.event === 'deleting' && e.ids?.includes(first.id)))

  // ------------------------------------------------------------ entitlements
  const limitOf = async (id) => (await http(O.cookie, 'GET', `/api/servers/${id}/emoji`)).json.limit
  const plain = await limitOf(server.id)
  const [{ emoji_limit: instanceLimit }] = await query(`select emoji_limit from instance_settings`)
  check('a server reads the instance’s limit', instanceLimit, plain)
  const entitled = (await http(O.cookie, 'POST', '/api/servers', { name: `Entitled ${T}` })).json.server
  check('a plugin raises it for a server it grants', instanceLimit + 3, await limitOf(entitled.id))
  const lapsed = (await http(O.cookie, 'POST', '/api/servers', { name: `Lapsed ${T}` })).json.server
  check('a grant past its valid-until date doesn’t count', instanceLimit, await limitOf(lapsed.id))
  const entitledNow = (await http(null, 'GET', `/api/plugins/test-plugin/entitled?serverId=${entitled.id}`)).json
  check('entitlements.get and getMany: the value with where it came from', [instanceLimit + 3, 'test-plugin', instanceLimit + 3, 'instance'],
    [entitledNow.one?.value, entitledNow.one?.source, entitledNow.many?.['server.emoji']?.value, entitledNow.many?.['server.gifs']?.source])
  // How many badges a server may make (0.9.19, part nine): the same seam, server.badges
  const badgeLimitOf = async (id) => (await http(O.cookie, 'GET', `/api/servers/${id}/badges`)).json.limit
  const [{ server_badge_limit: badgeLimit }] = await query(`select server_badge_limit from instance_settings`)
  check('a plugin raises how many badges a server may make', [badgeLimit, badgeLimit + 3, badgeLimit], [await badgeLimitOf(server.id), await badgeLimitOf(entitled.id), await badgeLimitOf(lapsed.id)])

  for (const id of [server.id, entitled.id, lapsed.id]) await http(O.cookie, 'DELETE', `/api/servers/${id}`)
  // ------------------------------------------------------------ the signed-event receiver (0.9.2)
  const deliver = (body, { secret = 'test-plugin-secret', at = Math.floor(Date.now() / 1000), source = 'test-source', sig } = {}) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    return fetch(`${BASE}/api/events/${source}`, { method: 'POST', body: raw, headers: {
      'Content-Type': 'application/json', 'X-Slandr-Timestamp': String(at),
      'X-Slandr-Signature': sig ?? `v1=${crypto.createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex')}`,
    } }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
  }
  const eventId = `evt-${T}`
  check('a signed event is taken', [202, true], await deliver({ id: eventId, event: 'paid', data: { until: '2027-01-01' } }).then((r) => [r.status, r.json?.received]))
  events = (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events
  check('…and reaches the plugin on the bus, under its own name', [{ until: '2027-01-01' }, 'test-source'],
    (({ data, source } = {}) => [data, source])(events.find((e) => e.event === 'received' && e.id === eventId)))
  check('the same event again is acknowledged and dropped', [200, true, 1],
    await deliver({ id: eventId, event: 'paid', data: { until: '2099-01-01' } }).then(async (r) =>
      [r.status, r.json?.duplicate, (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.filter((e) => e.id === eventId).length]))
  check('a wrong secret is refused', 401, (await deliver({ id: `${eventId}-b`, event: 'paid' }, { secret: 'not-it' })).status)
  check('no signature is refused', 401, (await deliver({ id: `${eventId}-c`, event: 'paid' }, { sig: '' })).status)
  check('an old timestamp is refused, signed or not', 401, (await deliver({ id: `${eventId}-d`, event: 'paid' }, { at: Math.floor(Date.now() / 1000) - 3600 })).status)
  check('a body changed after signing is refused', 401, await (async () => {
    const at = Math.floor(Date.now() / 1000), signedBody = JSON.stringify({ id: `${eventId}-e`, event: 'paid', data: { amount: 1 } })
    const sig = `v1=${crypto.createHmac('sha256', 'test-plugin-secret').update(`${at}.${signedBody}`).digest('hex')}`
    return (await deliver(signedBody.replace('1', '9'), { at, sig })).status
  })())
  check('a signed body that isn’t an event is refused', 400, (await deliver({ hello: 'there' })).status)
  check('a source nobody registered says the same as no receiver at all', 404, (await deliver({ id: 'x', event: 'paid' }, { source: 'other-source' })).status)
  check('none of the refused ones reached the plugin', 1, (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.filter((e) => e.event === 'received' && e.id?.startsWith(eventId)).length)

  // ------------------------------------------------------------ accounts and membership (0.9.19)
  const hall = (await http(O.cookie, 'POST', '/api/servers', { name: `Told ${T}` })).json.server
  // A public server (its Join link works only while it is one, and the instance shows public servers), made public the
  // way its Master does, holding Public servers (an Admin): the server keeps whether any server is public in memory, so
  // one made public straight in the database is a front page it doesn't know about (a fresh instance, as CI's, has none)
  await query(`update instance_settings set public_servers = true, landing_page = true where id = 1`)
  await setRank(O.id, 'admin')
  check('its Master makes it public', [200, true], await http(O.cookie, 'PUT', `/api/servers/${hall.id}/public`, { action: 'on' }).then((r) => [r.status, r.json?.public?.public]))
  const joinLink = await publicJoinInvite(hall.id)
  // Signing up through a public server's Join link: a new account, then a member at signing up
  const email = `${P}-${process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''}newcomer-${T}@test.local`
  const made = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Nia Newcomer', inviteCode: joinLink.code, acceptAbout: true }, await checkAnswer('sign-up'))
  const N = { id: made.json?.user?.id, email, name: 'Nia Newcomer', cookie: cookieOf(made) }
  users.push(N)
  check('signing up through a Join link works', 200, made.status)
  check('account.created: by email, with the invite’s kind and server', [[{ userId: N.id, via: 'email', invite: { kind: 'public_join', serverId: hall.id }, from: null, demo: false, bot: false }]],
    [await toldOf('account.created', (e) => e.userId === N.id)])
  check('member.joined: through the Join link, at signing up', [[{ userId: N.id, serverId: hall.id, via: 'public_join', atSignUp: true, demo: false, bot: false }]],
    [await toldOf('member.joined', (e) => e.userId === N.id && e.serverId === hall.id)])
  // An account that already exists, through the same link
  const E = await signUp(P, 'existing', 'Eli Existing', { host: false })
  users.push(E)
  check('an existing account joins through /i/', 200, (await http(E.cookie, 'POST', `/api/invites/${joinLink.code}/accept`)).status)
  check('…member.joined: through the Join link, not at signing up', [['public_join', false]],
    (await toldOf('member.joined', (e) => e.userId === E.id && e.serverId === hall.id)).map((e) => [e.via, e.atSignUp]))
  check('an ordinary signup told its instance invite', 'instance', (await toldOf('account.created', (e) => e.userId === E.id))[0]?.invite?.kind)
  // A server's ordinary invite
  const K = await signUp(P, 'kicked', 'Kit Kicked'), B = await signUp(P, 'banned', 'Bo Banned'), L = await signUp(P, 'leaver', 'Lu Leaver')
  users.push(K, B, L)
  await joinByInvite(O, hall.id, K, B, L)
  check('member.joined through a server invite says invite', [['invite'], ['invite'], ['invite']],
    await Promise.all([K, B, L].map(async (u) => (await toldOf('member.joined', (e) => e.userId === u.id && e.serverId === hall.id)).map((e) => e.via))))
  // Leaving, removed, banned
  check('leaving, a kick and a ban work', [204, 204, 204], [
    (await http(L.cookie, 'DELETE', `/api/servers/${hall.id}/leave`)).status,
    (await http(O.cookie, 'DELETE', `/api/servers/${hall.id}/members/${K.id}`)).status,
    (await http(O.cookie, 'PUT', `/api/servers/${hall.id}/bans/${B.id}`, {})).status])
  check('member.left says how each went', [['left'], ['removed'], ['banned']],
    await Promise.all([L, K, B].map(async (u) => (await toldOf('member.left', (e) => e.userId === u.id && e.serverId === hall.id)).map((e) => e.how))))
  // Connecting: never active before (null), then when they last were
  const C = await signUp(P, 'connects', 'Cy Connects')
  users.push(C)
  const firstTab = await connect(C)
  check('person.connected on a first connection: never active before', [null], (await toldOf('person.connected', (e) => e.userId === C.id)).map((e) => e.lastActiveAt))
  firstTab.disconnect()
  await sleep(600)
  const saved = (await query(`select last_active_at from "user" where id = $1`, [C.id]))[0]?.last_active_at
  const again = await connect(C)
  const twice = await toldOf('person.connected', (e) => e.userId === C.id, { atLeast: 2 })
  check('…and on the next: when they were last active, as saved at the disconnect', [2, true, saved?.toISOString()],
    [twice.length, !!saved, twice[1]?.lastActiveAt])
  // Another tab while one is open: the open one's stamp, which is now
  const tab = await connect(C)
  const third = (await toldOf('person.connected', (e) => e.userId === C.id, { atLeast: 3 }))[2]
  check('…a second tab says the first one’s stamp (moments ago)', true, !!third?.lastActiveAt && Date.now() - Date.parse(third.lastActiveAt) < 10_000)
  again.disconnect(); tab.disconnect()
  // Deactivated, then deleted
  const D = await signUp(P, 'deactivates', 'Di Deactivates')
  users.push(D)
  check('deactivating works', 200, (await http(D.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })).status)
  check('account.gone: deactivated', [[{ userId: D.id, how: 'deactivated', demo: false, bot: false }]], [await toldOf('account.gone', (e) => e.userId === D.id)])
  D.cookie = (await signIn(D.email)).cookie
  const X = await signUp(P, 'deletes', 'Xu Deletes')
  check('deleting an account works', 200, (await deleteAccount(X)).status)
  check('account.gone: deleted', [[{ userId: X.id, how: 'deleted', demo: false, bot: false }]], [await toldOf('account.gone', (e) => e.userId === X.id)])
  // ------------------------------------------------------------ the public pages and their buttons (0.9.19)
  const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0'
  const GOOGLE = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
  const visit = (path, ua, method = 'GET') => fetch(`${BASE}${path}`, { method, redirect: 'manual', headers: { 'user-agent': ua } })
  const count = async (name, match) => (await told()).filter((e) => e.name === name && match(e.payload)).length
  const front = (e) => e.page === 'front' && e.serverId === null
  const ofHall = (e) => e.page === 'server' && e.serverId === hall.id
  let n0 = await count('page.served', front)
  check('the front page is served', [200, 200], [(await visit('/landing', BROWSER)).status, (await visit('/landing', GOOGLE)).status])
  const fronts = await toldOf('page.served', front, { atLeast: n0 + 2 })
  check('page.served: the front page, once a person and once a crawler', [{ page: 'front', serverId: null, crawler: false }, { page: 'front', serverId: null, crawler: true }], fronts.slice(n0))
  check('the server’s page is served', [200, 200], [(await visit(`/s/${hall.id}`, BROWSER)).status, (await visit(`/s/${hall.id}`, GOOGLE)).status])
  check('page.served: the server’s page, with its id', [{ page: 'server', serverId: hall.id, crawler: false }, { page: 'server', serverId: hall.id, crawler: true }],
    await toldOf('page.served', ofHall, { atLeast: 2 }))
  n0 = await count('page.served', (e) => front(e) || ofHall(e))
  const heads = [(await visit('/landing', BROWSER, 'HEAD')).status, (await visit(`/s/${hall.id}`, BROWSER, 'HEAD')).status, (await visit('/s/nobody-here', BROWSER)).status]
  await sleep(500)
  check('a HEAD, and a page that isn’t there, tell nothing', [[200, 200, 404], n0], [heads, await count('page.served', (e) => front(e) || ofHall(e))])
  const joined = await visit(`/api/public/press/join/${hall.id}`, BROWSER)
  // The page pressed on rides in the address, and is read while a plugin listens for account.created (this one does) (0.9.19)
  check('Join pressed: 303 on to the Join link, the server’s page in the address', [303, `/i/${joinLink.code}?from=${hall.id}`], [joined.status, joined.headers.get('location')])
  check('…page.pressed, once', [{ page: 'server', serverId: hall.id, button: 'join', crawler: false }], await toldOf('page.pressed', (e) => e.serverId === hall.id && e.button === 'join'))
  const fromFront = await visit('/api/public/press/register?from=front', GOOGLE)
  const fromHall = await visit(`/api/public/press/register?from=${hall.id}`, BROWSER)
  check('Create an account pressed: 303 on to /register, the page pressed on in the address', [[303, '/register?from=front'], [303, `/register?from=${hall.id}`]], [[fromFront.status, fromFront.headers.get('location')], [fromHall.status, fromHall.headers.get('location')]])
  check('…page.pressed from the front page (a crawler here) and from the server’s page', [[{ page: 'front', serverId: null, button: 'register', crawler: true }], [{ page: 'server', serverId: hall.id, button: 'register', crawler: false }]],
    [(await toldOf('page.pressed', (e) => e.page === 'front' && e.button === 'register' && e.crawler)).slice(-1), await toldOf('page.pressed', (e) => e.serverId === hall.id && e.button === 'register')])
  // Where an account came from (0.9.19): the press puts its page in the address, the page sends it with the sign-up,
  // and the server reads it back: the front page, or a server that's public; anything else names nothing. No cookie.
  check('no press sets a cookie', [[], [], []], [fromFront, fromHall, joined].map((r) => r.headers.getSetCookie()))
  const hidden = (await http(O.cookie, 'POST', '/api/servers', { name: `Not public ${T}` })).json.server
  const signUpWith = async (tag, from) => {
    const invite = await fixtureInvite()
    const email = `${P}-${process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''}${tag}-${T}@test.local`
    const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: `From ${tag}`, inviteCode: invite.code, acceptAbout: true, ...(from !== undefined && { from }) }, await checkAnswer('sign-up'))
    await deleteInvite(invite.id)
    const u = { id: res.json?.user?.id, email, cookie: cookieOf(res) }
    users.push(u)
    return { u, status: res.status }
  }
  const tried = [
    await signUpWith('from-front', 'front'), await signUpWith('from-hall', hall.id.toUpperCase()), await signUpWith('from-hidden', hidden.id),
    await signUpWith('from-nowhere', crypto.randomUUID()), await signUpWith('from-junk', '%E0%A4%A'), await signUpWith('from-long', 'x'.repeat(500)),
    await signUpWith('from-number', 7), await signUpWith('from-nothing', undefined),
  ]
  await http(O.cookie, 'DELETE', `/api/servers/${hidden.id}`)
  check('sign-ups carrying any `from` work: a made-up or malformed one is dropped, never refused', tried.map(() => 200), tried.map((r) => r.status))
  check('account.created says where each came from: the front page, the public server (by its id, however it was written); a server not public, none, junk or nothing: nothing',
    ['front', { serverId: hall.id }, null, null, null, null, null, null],
    await Promise.all(tried.map(async (r) => ((heard) => (heard.length ? heard[0].from : 'not told'))(await toldOf('account.created', (e) => e.userId === r.u.id)))))
  const pressedBefore = await count('page.pressed', () => true)
  const junk = await visit('/api/public/press/register?from=nothing-of-the-sort', BROWSER)
  await sleep(500)
  check('Create an account from a page that isn’t one: still on to /register (with nothing in the address), but not told', [303, '/register', pressedBefore],
    [junk.status, junk.headers.get('location'), await count('page.pressed', () => true)])
  await http(O.cookie, 'DELETE', `/api/servers/${hall.id}`)

  // ------------------------------------------------------------ taking part in a server's channel (0.9.19)
  const start = new Date(Date.now() - 1000)
  const made2 = (await http(O.cookie, 'POST', '/api/servers', { name: `Taking part ${T}` })).json
  const club = made2.server, general = made2.defaultChannelId
  const M = await signUp(P, 'member', 'Mae Member')
  users.push(M)
  await joinByInvite(O, club.id, M)
  const ms = await connect(M)
  await emit(ms, 'channel:join', { channelId: general })
  const sent = await emit(ms, 'message:send', { channelId: general, content: 'hello, all', nonce: crypto.randomUUID() })
  const dmId = await http(M.cookie, 'POST', '/api/dms', { userId: O.id }).then((r) => r.json.channelId ?? r.json.dm?.channelId ?? r.json.channel?.id)
  const dmSent = await emit(ms, 'message:send', { channelId: dmId, content: 'just us', nonce: crypto.randomUUID() })
  check('a message in a channel and one in a DM are sent', [true, true], [!!sent.messageId, !!dmSent.messageId])
  await sleep(500)
  check('message.posted: the channel’s message, never the DM', [[{ userId: M.id, serverId: club.id, channelId: general, demo: false, bot: false }], 0],
    [await toldOf('message.posted', (e) => e.userId === M.id), (await told()).filter((e) => e.name === 'message.posted' && e.payload.channelId === dmId).length])
  await http(null, 'POST', '/api/plugins/test-plugin/misbehave', { on: true })
  const unrulySent = await emit(ms, 'message:send', { channelId: general, content: 'said anyway', nonce: crypto.randomUUID() })
  await http(null, 'POST', '/api/plugins/test-plugin/misbehave', { on: false })
  check('a listener that throws and one that rejects on message.posted: the message is still sent, and still told to the rest', [true, 2],
    [!!unrulySent.messageId, (await toldOf('message.posted', (e) => e.userId === M.id, { atLeast: 2 })).length])
  const react = () => http(M.cookie, 'PUT', `/api/messages/${sent.messageId}/reactions/${encodeURIComponent('👍')}`)
  check('reacting twice with the same emoji', [204, 204], [(await react()).status, (await react()).status])
  await sleep(500)
  check('reaction.added: once', [{ userId: M.id, serverId: club.id, channelId: general, demo: false, bot: false }], await toldOf('reaction.added', (e) => e.userId === M.id))
  const os = await connect(O)
  await emit(os, 'channel:join', { channelId: general })
  const asked = await emit(os, 'message:send', { channelId: general, content: '', nonce: crypto.randomUUID(), poll: { question: 'Pizza or tacos?', answers: [{ text: 'Pizza' }, { text: 'Tacos' }], hours: 24 } })
  const poll = (await http(M.cookie, 'GET', `/api/servers/${club.id}/channels/${general}/messages`)).json.messages.find((m) => m.id === asked.messageId)?.poll
  check('a vote is cast', 200, (await http(M.cookie, 'PUT', `/api/polls/${poll?.id}/votes`, { answerIds: [poll?.answers[1].id] })).status)
  check('poll.voted: once', [{ userId: M.id, serverId: club.id, channelId: general, demo: false, bot: false }], await toldOf('poll.voted', (e) => e.userId === M.id))
  // A bot's message, and a demo account's (posted with its token); O is an Admin since its server went public
  await confirm(O)
  const bot = (await http(O.cookie, 'POST', '/api/bots', { name: 'Tally Bot' })).json
  const demo = (await http(O.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Dee Demo' })).json
  const extra = [bot?.bot?.id, demo?.user?.id].filter(Boolean)
  const byToken = (token) => new Promise((resolve, reject) => {
    const sock = io(BASE, { auth: { token }, extraHeaders: { Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
    sock.on('connect', () => resolve(sock)); sock.on('connect_error', (e) => reject(new Error(e.message)))
  })
  try {
    check('a bot is added to the server', 201, (await http(O.cookie, 'POST', `/api/servers/${club.id}/bots`, { botId: bot.bot.id })).status)
    check('member.joined: a bot added', [{ userId: bot.bot.id, serverId: club.id, via: 'bot', atSignUp: false, demo: false, bot: true }], await toldOf('member.joined', (e) => e.userId === bot.bot.id))
    const demoCode = (await http(O.cookie, 'POST', `/api/servers/${club.id}/invites`, {})).json.invite.code
    check('account.created: a demo account an Admin made', [{ userId: demo.user.id, via: 'admin', invite: null, from: null, demo: true, bot: false }], await toldOf('account.created', (e) => e.userId === demo.user.id))
    check('the demo account joins with its token', 200, (await fetch(`${BASE}/api/invites/${demoCode}/accept`, { method: 'POST', headers: { Origin: ORIGIN, Authorization: `Bearer ${demo.token}` } })).status)
    for (const [token, words] of [[bot.token, 'tallied'], [demo.token, 'scrim night is Friday']]) {
      const sock = await byToken(token)
      await emit(sock, 'channel:join', { channelId: general })
      await emit(sock, 'message:send', { channelId: general, content: words, nonce: crypto.randomUUID() })
      sock.disconnect()
    }
    check('message.posted says bot for a bot’s message and demo for a demo account’s', [[{ demo: false, bot: true }], [{ demo: true, bot: false }]],
      [(await toldOf('message.posted', (e) => e.userId === bot.bot.id)).map(({ demo, bot }) => ({ demo, bot })), (await toldOf('message.posted', (e) => e.userId === demo.user.id)).map(({ demo, bot }) => ({ demo, bot }))])
    // A call: LiveKit's signed webhook saying someone joined (the voice suite's signing)
    const KEY = envVar('LIVEKIT_API_KEY'), SECRET = envVar('LIVEKIT_API_SECRET')
    if (KEY && SECRET && (await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled) {
      const { AccessToken } = serverRequire('livekit-server-sdk')
      const room = (await http(O.cookie, 'POST', `/api/servers/${club.id}/channels`, { name: 'hangout', type: 'voice' })).json.channel
      const webhook = async (body) => {
        const text = JSON.stringify(body)
        const token = new AccessToken(KEY, SECRET)
        token.sha256 = crypto.createHash('sha256').update(text).digest('base64')
        return (await fetch(`${BASE}/api/voice/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/webhook+json', Authorization: await token.toJwt() }, body: text })).status
      }
      const sid = `PA_mod${T}`
      check('a signed participant_joined is taken', 204, await webhook({ event: 'participant_joined', id: `EV_mod${T}`, room: { name: room.id }, participant: { sid, identity: M.id, joinedAtMs: String(Date.now()) } }))
      check('call.joined: once', [{ userId: M.id, serverId: club.id, channelId: room.id, demo: false, bot: false }], await toldOf('call.joined', (e) => e.userId === M.id))
      await webhook({ event: 'participant_left', id: `EV_modL${T}`, room: { name: room.id }, participant: { sid, identity: M.id } })
    } else console.log('(call.joined not checked: voice is off here)')

    // ------------------------------------------------------------ what a plugin can ask (0.9.19)
    const ask = async (path) => (await http(null, 'GET', `/api/plugins/test-plugin/ask/${path}`)).json
    check('access.server: the Master, a member, and someone not in it', [{ isOwner: true, rank: 'top' }, false, null], [
      (({ isOwner, rank } = {}) => ({ isOwner, rank }))((await ask(`access?userId=${O.id}&serverId=${club.id}`)).access ?? undefined),
      (await ask(`access?userId=${M.id}&serverId=${club.id}`)).access?.isOwner, (await ask(`access?userId=${E.id}&serverId=${club.id}`)).access])
    check('people.countedSql refuses an alias that isn’t lower case', 500, (await http(null, 'GET', '/api/plugins/test-plugin/ask/counted-alias?alias=U')).status)
    check('directory.serverNames: name, public (since: none while not), demo, icon; an id that isn’t a server left out',
      [{ id: club.id, name: `Taking part ${T}`, public: false, publicSince: null, demo: false, iconUrl: null, iconColor: null, iconLabel: null }],
      (await ask(`servers?ids=${club.id},${crypto.randomUUID()}`)).servers)
    check('directory.channelNames: a server’s channel by name and kind, a DM without a name', [{ id: general, name: 'chat', type: 'text', serverId: club.id }, { id: dmId, name: null, type: 'text', serverId: null }],
      (await ask(`channels?ids=${general},${dmId}`)).channels.sort((a) => (a.id === general ? -1 : 1)))
    check('people.isDemo', [true, false], [(await ask(`demo?userId=${demo.user.id}`)).demo, (await ask(`demo?userId=${M.id}`)).demo])
    check('people.countedSql in a plugin’s own query: a demo account left out, a person kept', [0, 1, '("u".demo_at is null and not "u".is_bot)'],
      [(await ask(`counted?prefix=${demo.user.id}`)).counted, (await ask(`counted?prefix=${M.email.split('@')[0]}`)).counted, (await ask('counted?prefix=x')).sql])
    const counts = await ask(`counts?since=${start.toISOString()}&serverId=${club.id}&byChannel=1`)
    const [{ n: accounts }] = await query(`select count(*)::int n from "user" where demo_at is null and not is_bot and deactivated_at is null`)
    check('counts.accountsNow: accounts not deactivated, demo accounts and bots left out', accounts, counts.accountsNow)
    check('counts.membersNow: the Master and the member (the bot and the demo account left out)', 2, counts.membersNow)
    check('counts.senders by channel: three messages from two people (the bot’s and the demo account’s left out)', [{ id: general, messages: 3, senders: 2 }], counts.senders)
    check('counts.tookPart: the two who posted, reacted and voted', [2, true], [counts.tookPart, counts.tookPartEverywhere >= 2])
    const everywhere = await ask(`counts?since=${start.toISOString()}`)
    check('counts.senders per server: this one among them', { id: club.id, messages: 3, senders: 2 }, everywhere.senders.find((r) => r.id === club.id))
    // ---------------- the channels someone can see (0.9.19): a private channel's id reaches only those who see it
    const inClub = `/api/servers/${club.id}`
    const backroom = (await http(O.cookie, 'POST', `${inClub}/channels`, { name: 'back-room', isPrivate: true })).json.channel.id
    const helpForum = (await http(O.cookie, 'POST', `${inClub}/channels`, { name: 'help', type: 'forum' })).json.channel.id
    await emit(os, 'channel:join', { channelId: backroom })
    check('the Master posts in the private channel', true, !!(await emit(os, 'message:send', { channelId: backroom, content: 'just the keepers', nonce: crypto.randomUUID() })).messageId)
    // A role that manages the server, without Manage channels or a way into the private channel
    const helpers = (await http(O.cookie, 'POST', `${inClub}/roles`, { name: 'Helpers', permissions: String(Permissions.MANAGE_SERVER) })).json.role
    check('the member is given it', 204, (await http(O.cookie, 'PUT', `${inClub}/roles/${helpers.id}/members/${M.id}`)).status)
    const seen = async (userId) => (await ask(`channels-seen?userId=${userId}&serverId=${club.id}`)).channels
    const mSees = await seen(M.id)
    check('access.channels: a role without View on the private channel never gets its id; the rest it sees', [false, true, true],
      [mSees.includes(backroom), mSees.includes(general), mSees.includes(helpForum)])
    check('…the Master sees all of them; someone not in the server, none', ['all', []], [await seen(O.id), await seen(E.id)])
    const sendersFor = async (viewer) => (await ask(`senders?since=${start.toISOString()}&serverId=${club.id}${viewer ? `&viewer=${viewer}` : ''}`)).senders
    check('counts.senders with a viewer: the private channel left out for the member, there for the Master and with no viewer; none for someone not in it',
      [[general], [backroom, general], [backroom, general], []],
      [(await sendersFor(M.id)).map((r) => r.id).sort(), (await sendersFor(O.id)).map((r) => r.id).sort((a, b) => (a === backroom ? -1 : b === backroom ? 1 : 0)),
        (await sendersFor()).map((r) => r.id).sort((a, b) => (a === backroom ? -1 : b === backroom ? 1 : 0)), await sendersFor(E.id)])
    // An age-restricted channel's count is something of its contents (0.9.19): only for a viewer who may open it, whether
    // they see every channel (the Master) or some (the member)
    const adultWas = await query(`select id, adult from "user" where id = any($1)`, [[M.id, O.id]])
    await query(`update channels set age_restricted = true where id = $1`, [general])
    try {
      await query(`update "user" set adult = false where id = any($1)`, [[M.id, O.id]])
      const minors = [(await sendersFor(M.id)).map((r) => r.id), (await sendersFor(O.id)).map((r) => r.id)]
      await query(`update "user" set adult = true where id = any($1)`, [[M.id, O.id]])
      const adults = [(await sendersFor(M.id)).map((r) => r.id).sort(), (await sendersFor(O.id)).map((r) => r.id).sort((a, b) => (a === backroom ? -1 : b === backroom ? 1 : 0))]
      check('counts.senders with a viewer: an age-restricted channel counted only for one who may open it', [[[], [backroom]], [[general], [backroom, general]]], [minors, adults])
    } finally {
      await query(`update channels set age_restricted = false where id = $1`, [general])
      for (const r of adultWas) await query(`update "user" set adult = $2 where id = $1`, [r.id, r.adult])
    }
    // An instance Admin looking in, read-only: every channel, as Slandr shows them
    await setRank(E.id, 'admin')
    await confirm(E)
    const look = await http(E.cookie, 'POST', `/api/instance/servers/${club.id}/view`, { mode: 'view' })
    check('an Admin looking in sees every channel, and is told the private one’s messages', [true, 'all', true],
      [look.status < 300, await seen(E.id), (await sendersFor(E.id)).some((r) => r.id === backroom)])
    await http(E.cookie, 'DELETE', `/api/instance/servers/${club.id}/view`)
    await setRank(E.id, 'user')
    // Manage channels on the role: then every channel
    await http(O.cookie, 'PATCH', `${inClub}/roles/${helpers.id}`, { permissions: String(Permissions.MANAGE_SERVER | Permissions.MANAGE_CHANNELS) })
    check('…and with Manage channels on their role, the member sees all of them', 'all', await seen(M.id))
    // ---------------- Slandr's own checks and bits, through the context (0.9.19)
    const VIEW = InstancePermissions.VIEW_SERVERS, OWN = InstancePermissions.OWN_SERVERS
    const role = { id: 'r', name: 'Role', position: 1 }
    const instanceCases = [
      [null, 'VIEW_SERVERS', false],
      [{ isCreator: true, permissions: 0, role: null, rank: null }, 'VIEW_SERVERS', true],
      [{ isCreator: true, permissions: 0, role: null, rank: null, passwordFirst: true }, 'VIEW_SERVERS', false],
      [{ isCreator: false, permissions: VIEW, role, rank: 1 }, 'VIEW_SERVERS', true],
      [{ isCreator: false, permissions: VIEW, role, rank: 1 }, 'MODERATE_SERVERS', false],
      [{ isCreator: false, permissions: VIEW | OWN, role, rank: 1, passwordFirst: true }, 'VIEW_SERVERS', false],
      [{ isCreator: false, permissions: VIEW | OWN, role, rank: 1, passwordFirst: true }, 'OWN_SERVERS', true],
    ]
    const P_ = Permissions
    const accesses = [
      { isOwner: true, permissions: String(P_.MANAGE_SERVER | P_.MANAGE_CHANNELS | P_.ADMINISTRATOR), rank: 0 },
      { isOwner: true, permissions: String(P_.MANAGE_SERVER | P_.MANAGE_CHANNELS), rank: 0, withheld: String(P_.MANAGE_CHANNELS) },
      { isOwner: false, permissions: String(P_.ADMINISTRATOR), rank: 3 },
      { isOwner: false, permissions: String(P_.MANAGE_SERVER), rank: 2 },
      { isOwner: false, permissions: String(P_.MANAGE_CHANNELS), rank: 2, withheld: String(P_.MANAGE_CHANNELS) },
      { isOwner: false, permissions: String(P_.VIEW_CHANNEL | P_.READ_HISTORY), rank: 9, adminView: 'view' },
      { isOwner: false, permissions: '0', rank: 0 },
    ]
    const serverCases = accesses.flatMap((access) => ['MANAGE_SERVER', 'MANAGE_CHANNELS', 'VIEW_CHANNEL'].map((permission) => ({ access, permission })))
    const answered = (await http(null, 'POST', '/api/plugins/test-plugin/ask/checks', { instance: instanceCases.map(([access, permission]) => ({ access, permission })), server: serverCases })).json
    const bitsOf = (a) => BigInt(a.permissions) & ~BigInt(a.withheld ?? 0)
    check('access.instance: as Slandr checks an instance permission (the Creator, a role, an account still to set a password)', instanceCases.map((c) => c[2]), answered.instance)
    check('access.can: as Slandr’s hasPermission, less what’s withheld', serverCases.map((c) => hasPermission(bitsOf(c.access), P_[c.permission])), answered.can)
    check('access.seesEveryChannel: the Master, an Admin looking in, or Manage channels (Administrator holds it), less what’s withheld',
      serverCases.map((c) => c.access.isOwner || !!c.access.adminView || hasPermission(bitsOf(c.access), P_.MANAGE_CHANNELS)), answered.seesEveryChannel)
    check('permissions on the context are Slandr’s bits, instance and server', [InstancePermissions, Object.fromEntries(Object.entries(Permissions).map(([k, v]) => [k, String(v)]))],
      [answered.bits?.instance, answered.bits?.server])
    // ---------------- more from the directory (0.9.19): a public server's icon, since when, the list; a channel's kind
    await http(O.cookie, 'PATCH', inClub, { iconColor: 'ocean', iconLabel: 'TP' })
    await query(`update servers set public = true, public_since = now() - interval '1 day' where id = $1`, [club.id])
    const [{ public_since: since }] = await query(`select public_since from servers where id = $1`, [club.id])
    check('directory.serverNames: since when it’s public, and its icon', [{ public: true, publicSince: since.toISOString(), iconUrl: null, iconColor: 'ocean', iconLabel: 'TP' }],
      (await ask(`servers?ids=${club.id}`)).servers.map(({ public: p, publicSince, iconUrl, iconColor, iconLabel }) => ({ public: p, publicSince, iconUrl, iconColor, iconLabel })))
    const listed = (await ask('public-servers')).servers
    const [{ n: publicNow }] = await query(`select count(*)::int n from servers where public`)
    check('directory.publicServers: every public server, this one with its name, since when, and that it’s neither age-restricted nor a demo server', [publicNow, { id: club.id, name: `Taking part ${T}`, publicSince: since.toISOString(), ageRestricted: false, demo: false }],
      [listed.length, listed.find((r) => r.id === club.id)])
    check('directory.channelNames: each channel’s kind', [['back-room', 'text'], ['help', 'forum']],
      (await ask(`channels?ids=${backroom},${helpForum}`)).channels.sort((a) => (a.id === backroom ? -1 : 1)).map((c) => [c.name, c.type]))
    await query(`update servers set age_restricted = true where id = $1`, [club.id])
    check('…an age-restricted one listed too, and said to be', true, (await ask('public-servers')).servers.find((r) => r.id === club.id)?.ageRestricted)
    await query(`update servers set age_restricted = false where id = $1`, [club.id])
    const [{ public_servers: publicWas }] = await query(`select public_servers from instance_settings where id = 1`)
    await query(`update instance_settings set public_servers = false where id = 1`)
    try {
      check('…and none while the instance has public servers off', [], (await ask('public-servers')).servers)
    } finally {
      await query(`update instance_settings set public_servers = $1 where id = 1`, [publicWas])
    }
    await query(`update servers set public = false, public_since = null where id = $1`, [club.id])

    const Z = await signUp(P, 'active', 'Zed Active')
    users.push(Z)
    const t0 = new Date()
    const before = (await ask(`counts?since=${t0.toISOString()}`)).activeSince
    const zs = await connect(Z)
    await sleep(300)
    const after = (await ask(`counts?since=${t0.toISOString()}`)).activeSince
    zs.disconnect()
    await sleep(600)
    const saved = (await ask(`counts?since=${t0.toISOString()}`)).activeSince
    check('counts.activeSince: someone connecting counts, and still counts once gone (from the saved time)', [before + 1, before + 1], [after, saved])
    check('…and nobody is active since a moment to come', 0, (await ask(`counts?since=${new Date(Date.now() + 3_600_000).toISOString()}`)).activeSince)
    // A reaction and a vote count as taking part on their own: someone who only reacted
    const R = await signUp(P, 'reacts', 'Rue Reacts')
    users.push(R)
    await joinByInvite(O, club.id, R)
    await http(R.cookie, 'PUT', `/api/messages/${sent.messageId}/reactions/${encodeURIComponent('🎉')}`)
    check('…someone who only reacted takes part too', 3, (await ask(`counts?since=${start.toISOString()}&serverId=${club.id}`)).tookPart)
  } finally {
    ms.disconnect(); os.disconnect()
    await http(O.cookie, 'DELETE', `/api/servers/${club.id}`)
    if (bot?.bot?.id) await http(O.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)
    if (demo?.user?.id) { await confirm(O); await http(O.cookie, 'DELETE', `/api/instance/demo-accounts/${demo.user.id}`) }
    for (const id of extra) users.push({ id, gone: true })
  }

  // ------------------------------------------------------------ no content: every payload's fields, exactly
  const mine = new Set(users.map((u) => u.id).concat([X.id, hall.id]))
  const ours = (await told()).filter((e) => mine.has(e.payload.userId) || mine.has(e.payload.serverId))
  const odd = ours.filter((e) => JSON.stringify(Object.keys(e.payload).sort()) !== JSON.stringify(FIELDS[e.name]))
  check('every event told has exactly its own fields (ids, flags and kinds)', [], odd.map((e) => `${e.name}: ${Object.keys(e.payload).sort().join(',')}`))
  // ------------------------------------------------------------ a listener that throws or rejects (0.9.19)
  const bootBefore = (await http(null, 'GET', '/api/plugins/test-plugin/pid')).json.boot
  const unruly = (await http(O.cookie, 'POST', '/api/servers', { name: `Unruly ${T}` })).json.server
  await http(null, 'POST', '/api/plugins/test-plugin/misbehave', { on: true })
  const renamed = await http(O.cookie, 'PATCH', `/api/servers/${unruly.id}`, { name: `Unruly ${T} again` })
  await new Promise((r) => setTimeout(r, 500))
  await http(null, 'POST', '/api/plugins/test-plugin/misbehave', { on: false })
  check('a listener that throws and one that rejects on audit: the request still answers', 200, renamed.status)
  check('…the listeners after them still hear it', true, (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.some((e) => e.event === 'audit' && e.action === 'server.rename' && e.serverId === unruly.id))
  check('…and the server lives (the same process answers)', [200, bootBefore], await http(null, 'GET', '/api/plugins/test-plugin/pid').then((r) => [r.status, r.json?.boot]))
  await http(O.cookie, 'DELETE', `/api/servers/${unruly.id}`)

  // ------------------------------------------------------------ its Redis, narrowed (0.9.21)
  const probe = (await http(null, 'GET', '/api/plugins/test-plugin/redis')).json
  check('its Redis refuses what reaches past its own keys: FLUSHDB, FLUSHALL, EVAL, CONFIG, SELECT, SORT, another connection, a raw command, in a transaction too',
    { flushdb: true, flushall: true, eval: true, config: true, select: true, sort: true, duplicate: true, sendCommand: true, inMulti: true }, probe?.refused)
  check('…KEYS and SCAN see only its own keys, named without the prefix', [true, false, true],
    [probe?.keys?.includes('kept'), probe?.keys?.some((k) => k.startsWith('plugin:') || k.startsWith('slandr:') || k.startsWith('auth:')), probe?.scanned?.every((k) => k.startsWith('k'))])
  check('…a transaction runs its own commands', ['OK', '1'], probe?.multi)
  check('…and it publishes and hears only on its own channels', [1, [['hello', 'hi']]], [probe?.reached, probe?.heardOwn])
  check('…the database still has Slandr’s keys (FLUSHDB never ran)', true, (await redis.dbsize()) > 0)
  // Its channels on the wire: the instance's prefix, then its own (pub/sub ignores the database number)
  const wire = `${redisPrefix()}plugin:test-plugin:hello-wire`
  await http(null, 'POST', '/api/plugins/test-plugin/listen', { channel: 'hello-wire' })
  check('…its channel on the wire starts with the instance’s prefix (and nothing listens on the bare plugin:<name>: one)', [1, 0],
    [(await redis.pubsub('NUMSUB', wire))[1], (await redis.pubsub('NUMSUB', 'plugin:test-plugin:hello-wire'))[1]])
  await redis.publish(wire, 'from outside')
  await sleep(200)
  check('…and it hears what arrives there, named without either prefix', true,
    (await http(null, 'GET', '/api/plugins/test-plugin/heard')).json.heard.some(([c, m]) => c === 'hello-wire' && m === 'from outside'))

  // ------------------------------------------------------------ no credentials (Plugin API 1.0.0)
  const withCredentials = await fetch(`${BASE}/api/plugins/test-plugin/headers`, { headers: { Cookie: O.cookie, Authorization: 'Bot not-a-real-token', 'Proxy-Authorization': 'Basic eDp5', 'X-Plugin-Test': 'kept', Origin: ORIGIN } })
  const given = (await withCredentials.json()).headers ?? {}
  check('a plugin’s request carries no cookie, Authorization or Proxy-Authorization header; the others are there, lower case', [false, false, false, 'kept'],
    ['cookie' in given, 'authorization' in given, 'proxy-authorization' in given, given['x-plugin-test']])
  check('…and who’s asking is request.viewer (the cookie still signed them in)', O.id, (await (await fetch(`${BASE}/api/plugins/test-plugin/viewer`, { headers: { Cookie: O.cookie } })).json()).viewer?.id)
  const cookieTry = await fetch(`${BASE}/api/plugins/test-plugin/set-cookie`, { headers: { Cookie: O.cookie } })
  const tries = (await cookieTry.json()).tries ?? {}
  check('a plugin’s reply can’t set a cookie, however Set-Cookie is spelled: it throws, saying why', [true, true, true],
    Object.values(tries).map((t) => /can't set a cookie \(Set-Cookie\).*request\.viewer/.test(t)))
  check('…the answer carries no Set-Cookie, and the headers it may set', [[], 'answered'], [cookieTry.headers.getSetCookie(), cookieTry.headers.get('x-test-plugin')])
  const viaResponse = await fetch(`${BASE}/api/plugins/test-plugin/response-cookie`)
  check('…nor through a web Response it returns: refused, an error with no cookie of the plugin’s', [500, false],
    [viaResponse.status, viaResponse.headers.getSetCookie().some((c) => c.startsWith('plugin='))])

  // ------------------------------------------------------------ a plugin that fails a check: Slandr won't start (0.9.21)
  // A server of its own from the source with one fixture named: it stops while it loads (before listening, before any
  // migration), so it shares this API's database and Redis and changes nothing
  const fixtures = path.join(REPO, 'apps/server/test/plugin/fixtures')
  const starting = (env) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(REPO, 'apps/server/node_modules/tsx/dist/cli.mjs'), 'src/app.ts'], {
      cwd: path.join(REPO, 'apps/server'), stdio: ['ignore', 'pipe', 'pipe'],
      // Uploads on disk in a folder of its own: a fixture that gets as far as register() has the storage set up
      // (0.10.0: an unset NODE_ENV is production, test hooks off and limits on; this API is a test's)
      env: { ...process.env, NODE_ENV: envVar('NODE_ENV') ?? 'test', PORT: '0', HOST: '127.0.0.1', DATABASE_URL: envVar('DATABASE_URL'), REDIS_URL: envVar('REDIS_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET'), SLANDR_PLUGINS: '', SLANDR_MODULES: '',
        STORAGE_DRIVER: 'disk', UPLOADS_DIR: path.join(process.env.SECOND_API_DIR ?? tmpdir(), `it-plugins-uploads-${process.pid}`), LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', ...env },
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }) })
  })
  const refusedWith = async (file, env = { SLANDR_PLUGINS: path.join(fixtures, file) }) => {
    const { code, out } = await starting(env)
    return { stopped: code !== 0 && code !== null, line: out.split('\n').find((l) => / can't be loaded: /.test(l))?.trim() ?? out.slice(-400) }
  }
  const wrongApi = await refusedWith('wrong-api.mjs')
  check('a plugin written for another Plugin API: Slandr doesn’t start, naming it and why', [true, true],
    [wrongApi.stopped, /^Plugin test-wrong-api \(.*wrong-api\.mjs\) can't be loaded: it was written for Plugin API 2; this Slandr offers 1\.0\.0\. Slandr won't start with it/.test(wrongApi.line)])
  const outside = await refusedWith('outside-prefix.mjs')
  check('a migration outside the plugin’s own: Slandr doesn’t start, saying which, and none of it ran', [true, true, 0, 0],
    [outside.stopped, /Plugin test-outside .*its migrations may touch only its own tables, indexes, sequences and types \(plugin_test_outside__…\) and the rows in them: 0000_outside\.sql creates the table "elsewhere_notes"/.test(outside.line),
      (await query(`select 1 from pg_tables where tablename in ('elsewhere_notes', 'plugin_test_outside__ok')`)).length,
      (await query(`select 1 from pg_tables where schemaname = 'drizzle' and tablename = 'plugin_test_outside__migrations'`)).length])
  const escape = await refusedWith('journal-escape.mjs')
  check('a journal naming a file outside the folder (what Drizzle would run, unread by the lint): refused, Slandr doesn’t start', [true, true, 1],
    [escape.stopped, /Plugin test-escape .*sub\/0001_hidden is a journal entry naming a file outside its folder/.test(escape.line), (await query(`select 1 from pg_tables where tablename = 'user'`)).length])
  const reserved = await refusedWith('reserved-name.mjs'), badName = await refusedWith('bad-name.mjs'), noFolder = await refusedWith('no-folder.mjs')
  check('a name of Slandr’s own, a name with two dashes together, a migrations folder that isn’t there: each stops Slandr, saying why', [true, true, true, true, true, true],
    [reserved.stopped, /Plugin plugin .*is one of Slandr's own/.test(reserved.line), badName.stopped, /Plugin test--double .*isn't lower-case letters and digits in words joined by single dashes/.test(badName.line),
      noFolder.stopped, /Plugin test-no-folder .*is its migrations folder, which isn’t there/.test(noFolder.line)])
  const hiddenAfter = await refusedWith('hidden-statement.mjs')
  check('statements hidden after a string that looks like a comment: read, named, Slandr doesn’t start, nothing run', [true, true, 0],
    [hiddenAfter.stopped, /Plugin test-hidden .*0000_hidden\.sql drops the table "it_plugins_hidden_target"; 0000_hidden\.sql runs "SET search_path TO nowhere", which a plugin's migration may not/.test(hiddenAfter.line),
      (await query(`select 1 from pg_tables where tablename like 'plugin_test_hidden__%'`)).length])
  // These two get past the checks: the server is built (its storage on disk, above) and stops before listening
  const throws = await refusedWith('register-throws.mjs')
  check('a plugin whose register() throws: the same one line, naming it and why', [true, true],
    [throws.stopped, /^Plugin test-throws \(.*register-throws\.mjs\) can't be loaded: its register\(\) failed \(the test plugin’s register\(\) gave up\)\. Slandr won't start with it/.test(throws.line)])
  const failing = await refusedWith('migration-fails.mjs')
  check('a plugin whose migration fails as it runs: the same one line, and nothing of that migration kept', [true, true, 0],
    [failing.stopped, /^Plugin test-failing \(.*migration-fails\.mjs\) can't be loaded: one of its migrations failed \(.*plugin_test_failing__missing.*\), so none of its new ones were kept\./.test(failing.line),
      (await query(`select 1 from pg_tables where tablename = 'plugin_test_failing__made'`)).length])
  await query(`drop table if exists drizzle.plugin_test_failing__migrations`)
  rmSync(path.join(process.env.SECOND_API_DIR ?? tmpdir(), `it-plugins-uploads-${process.pid}`), { recursive: true, force: true })
  const old = await starting({ SLANDR_MODULES: path.join(fixtures, 'old-module.mjs') })
  check('a 0.9.20 module named in SLANDR_MODULES: read, with the warning, then refused (no api), and Slandr doesn’t start', [true, true, true],
    [old.code !== 0 && old.code !== null, /SLANDR_MODULES is now SLANDR_PLUGINS/.test(old.out), /Plugin test-old-module .*says no Plugin API version/.test(old.out)])

  // ------------------------------------------------------------ as the server stops, and starts (0.9.21)
  // A restart, as saving a sign-in provider asks for one: the plugin's lifecycle.onClose writes to its Redis on the way out
  const askedAt = Date.now()
  await redis.publish(RESTART_CHANNEL, 'the plugins suite')
  const wentDown = await (async () => { for (let i = 0; i < 60; i++) { try { await fetch(`${BASE}/health`) } catch { return true } await sleep(250) } return false })()
  let back = false
  for (let i = 0; i < 180 && !back; i++) { try { back = (await fetch(`${BASE}/health`)).ok } catch { /* starting */ } if (!back) await sleep(500) }
  if (!wentDown || !back) check('the server restarted and came back (run it in a restart loop, or Docker)', [true, true], [wentDown, back])
  else {
    const after = (await http(null, 'GET', '/api/plugins/test-plugin/kept')).json
    check('lifecycle.onClose ran as the server stopped (it wrote to the plugin’s Redis), and what it kept is still there', [true, keptValue],
      [Date.parse(after?.closed ?? '') >= askedAt - 1000, after?.value])
    check('…a new process answers', true, (await http(null, 'GET', '/api/plugins/test-plugin/pid')).json?.boot !== bootBefore)
  }
} catch (err) {
  // finish() exits, which would hide a crash: record it as a failure instead.
  check('the suite ran to the end', null, String(err))
} finally {
  socket?.disconnect()
  await query(`update instance_settings set public_servers = $1, landing_page = $2 where id = 1`, [savedSettings.public_servers, savedSettings.landing_page])
  await query(`delete from audit_log where action like 'test-plugin.%'`)
  await redis.del('plugin:test-plugin:kept')
  redis.disconnect()
  for (const u of users) if (!u.gone) await deleteAccount(u)
  await finish()
}
