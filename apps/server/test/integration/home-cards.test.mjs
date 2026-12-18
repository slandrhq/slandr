// 0.9.14, Home's cards: the four new cards' routes and the account's order.
// Who is in a call in each of your servers, the events coming up, what waits
// for you as a moderator, what needs an instance admin (each row only for
// whoever can answer it), the check for a newer Slandr (an Admin's switch,
// off by default, asking a stand-in for GitHub here), and your order of the
// cards and the ones you pushed away. The second reader's fixes: one server's
// part of each list (?serverId=), names of servers you aren't in kept from a
// Safety-only role, the check's fetch held to https, 1 MB and three
// redirects, age-restricted channels' calls and events, the export.
import crypto from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
import { BASE, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, connect, emit, sleep, query, setRank, envVar, lkJoined, lkLeft } from './helpers.mjs'

const P = 'it-hc'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')
const TEST_URL = 'slandr:test:releases-url'
const users = [], sockets = [], servers = [], instanceRoles = []
const keys = (o) => Object.keys(o ?? {}).sort()
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const B = { VIEW: 1n, KICK: 1n << 13n }
const I = { OWN_SERVERS: 1 << 6, MANAGE_ACCESS: 1 << 9, MANAGE_EMAIL: 1 << 10, MANAGE_SAFETY: 1 << 21 }
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString()
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }

// The instance's own settings this suite changes, put back at the end
const SETTINGS = ['email_enabled', 'email_verification', 'email_last_test_at', 'version_check', 'latest_version', 'version_checked_at', 'version_checked_url']
const [saved] = await query(`select ${SETTINGS.join(', ')} from instance_settings where id = 1`)
const savedTestUrl = await redis.get(TEST_URL)
// The deployers' server's invite, kept from the last answer (0.9.18): this instance's own, put back at the end
const INVITE_KEY = 'slandr:deployers-invite'
const savedInvite = await redis.get(INVITE_KEY)
const [realProposal] = await query(`select p.id from mail_server_proposals p join "user" u on u.id = p.proposed_by_id where u.email not like 'it-%@test.local'`)

// A stand-in for GitHub's releases/latest: what it answers is `releases.mode`; what it was asked is kept. /r/<n>
// redirects n more times, then answers 95.0.0. (It may be asked over plain http on 127.0.0.1 only: lib/versionCheck.)
const releases = { mode: 'newer', asked: [] }
// Over 1 MB once read: as it is, and gzipped (a few KB on the wire)
const HUGE = JSON.stringify({ tag_name: 'v97.0.0', pad: 'x'.repeat(2 * 1024 * 1024) })
const fake = createServer((req, res) => {
  releases.asked.push({ method: req.method, url: req.url, headers: req.headers })
  const port = fake.address().port
  const hop = /^\/r\/(\d+)$/.exec(req.url)
  if (hop) {
    const n = Number(hop[1])
    if (n > 0) return res.writeHead(302, { Location: `/r/${n - 1}` }).end()
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ tag_name: 'v95.0.0' }))
  }
  const redirect = { redirect3: '/r/2', redirect4: '/r/3', 'http-hop': `http://localhost:${port}/r/0` }[releases.mode]
  if (redirect) return res.writeHead(302, { Location: redirect }).end()
  if (releases.mode === 'huge') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(HUGE)
  if (releases.mode === 'bomb' || releases.mode === 'gzip') {
    const body = releases.mode === 'bomb' ? HUGE : JSON.stringify({ tag_name: 'v96.0.0' })
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end(gzipSync(body))
  }
  const answer = { newer: [200, JSON.stringify({ tag_name: 'v99.0.0', name: 'Slandr 99' })], older: [200, JSON.stringify({ tag_name: '0.1.0' })],
    junk: [200, 'this is not a release'], odd: [200, JSON.stringify({ tag_name: 'banana' })], down: [503, JSON.stringify({ tag_name: 'v98.0.0' })],
    // The newest release's notes naming the deployers' server (0.9.18), on its line GitHub shows as nothing; or naming
    // something that isn't an invite's https address
    invite: [200, JSON.stringify({ tag_name: 'v99.0.0', body: 'Fixes.\r\n\r\n<!-- slandr-deployers-server: https://slandr.app/i/AB2CD-EF3GH -->\r\n' })],
    'invite-none': [200, JSON.stringify({ tag_name: 'v99.0.0', body: 'Fixes.\r\n<!-- slandr-deployers-server: none -->' })],
    'invite-odd': [200, JSON.stringify({ tag_name: 'v99.0.0', body: '<!-- slandr-deployers-server: http://slandr.app/i/AB2CD-EF3GH -->\n<!-- slandr-deployers-server: https://slandr.app/i/AB2CD-EF3GH?x=javascript:alert(1) -->' })] }[releases.mode]
  res.writeHead(answer[0], { 'Content-Type': 'application/json' }).end(answer[1])
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const FAKE_URL = `http://127.0.0.1:${fake.address().port}/repos/slandr/slandr/releases/latest`

try {
  // ------------------------------------------------------------ the people
  // Theo: the Creator here, Master of Workshop. Ari: an Admin. Nadia: an instance role with Manage safety only, and in
  // Workshop a Kicker who moderates #build-log. Mara: an instance role with Manage email only, Master of Maple Grove, in
  // Workshop with no role but moderating #back-office. Uma: nobody, in Maple Grove only.
  const O = await signUp(P, 'theo', 'Theo Marsh'), A = await signUp(P, 'ari', 'Ari Admin'), N = await signUp(P, 'nadia', 'Nadia Okafor'),
    M = await signUp(P, 'mara', 'Mara Lindqvist'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(O, A, N, M, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [O.id])
  await setRank(A.id, 'admin')
  for (const [who, name, permissions] of [[N, 'HC Safety', I.MANAGE_SAFETY | I.OWN_SERVERS], [M, 'HC Email', I.MANAGE_EMAIL | I.OWN_SERVERS]]) {
    const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `${name} ${Date.now()}`, permissions })).json.role
    instanceRoles.push(role.id)
    await query(`update "user" set instance_role_id = $2 where id = $1`, [who.id, role.id])
  }

  const make = async (owner, name) => { const c = (await http(owner.cookie, 'POST', '/api/servers', { name })).json; servers.push([owner, c.server.id]); return { id: c.server.id, general: c.defaultChannelId, base: `/api/servers/${c.server.id}` } }
  const W = await make(O, 'Workshop HC'), MG = await make(M, 'Maple Grove HC')
  await joinByInvite(O, W.id, N, M)
  await joinByInvite(M, MG.id, U, O)
  const channel = async (s, owner, body) => { const r = await http(owner.cookie, "POST", `${s.base}/channels`, body); if (!r.json?.channel) throw new Error(JSON.stringify(r)); return r.json.channel.id }
  const buildLog = await channel(W, O, { name: 'build-log', type: 'text' })
  const backOffice = await channel(W, O, { name: 'back-office', type: 'text', isPrivate: true })
  const bench = await channel(W, O, { name: 'bench', type: 'voice' })
  const vault = await channel(W, O, { name: 'vault', type: 'voice', isPrivate: true })
  const hall = await channel(W, O, { name: 'town-hall', type: 'stage' })
  const porch = await channel(MG, M, { name: 'porch', type: 'voice' })
  // Marked 18 and over: only Theo has said he is
  const afterDark = await channel(W, O, { name: 'after-dark', type: 'voice' })
  await http(O.cookie, 'PATCH', `${W.base}/channels/${afterDark}`, { ageRestricted: true })
  await query(`update "user" set adult = true where id = $1`, [O.id])
  const kicker = (await http(O.cookie, 'POST', `${W.base}/roles`, { name: 'Kicker', permissions: String(B.KICK) })).json.role
  await http(O.cookie, 'PUT', `${W.base}/roles/${kicker.id}/members/${N.id}`)
  await http(O.cookie, 'PUT', `${W.base}/channels/${buildLog}/moderators/${N.id}`)
  await http(O.cookie, 'PUT', `${W.base}/channels/${backOffice}/moderators/${M.id}`)
  const s = {}
  for (const u of users) { s[u.id] = await connect(u); sockets.push(s[u.id]) }
  const get = async (u, path) => (await http(u.cookie, 'GET', path)).json

  const joins = { [O.id]: [], [N.id]: [], [M.id]: [] }
  for (const id of Object.keys(joins)) s[id].on('voice:join', (p) => joins[id].push(p.channelId))
  const changes = { [O.id]: [], [N.id]: [] }
  for (const id of Object.keys(changes)) s[id].on('events:changed', (e) => changes[id].push(e))

  check('signed out: none of them', [401, 401, 401, 401, 401, 401], await Promise.all(['/api/users/me/voice', '/api/users/me/events', '/api/users/me/held', '/api/users/me/home-cards', '/api/instance/health', '/api/instance/version'].map((p) => http(null, 'GET', p).then((r) => r.status))))

  // ------------------------------------------------------------ GET /api/users/me/voice
  const voice = async (u) => (await get(u, '/api/users/me/voice'))
  const ofServer = (v, id) => v.servers.find((x) => x.serverId === id)
  check('nobody in a call: no servers', { enabled: true, servers: [] }, await voice(N))
  const inVault = await lkJoined(vault, O), inBench = await lkJoined(bench, N), onPorch = await lkJoined(porch, M)
  check('LiveKit said who joined', [204, 204, 204], [inVault.status, inBench.status, onPorch.status])
  await sleep(150)
  let v = await voice(N)
  check('a call in a channel you can see, by server, with its name', [[W.id], [bench], [N.id], { [bench]: { name: 'bench', type: 'voice' } }],
    [v.servers.map((x) => x.serverId), keys(ofServer(v, W.id)?.channels), ofServer(v, W.id)?.channels[bench]?.map((p) => p.userId), ofServer(v, W.id)?.names])
  check('the shape of a server’s calls', [['channels', 'names', 'serverId', 'stages'], ['enabled', 'servers']], [keys(ofServer(v, W.id)), keys(v)])
  check('a private channel’s call never leaks: not its people, not its name', [false, false, false], [JSON.stringify(v).includes(vault), JSON.stringify(v).includes('vault'), JSON.stringify(v).includes(O.id)])
  check('…a server you’re not in neither', undefined, ofServer(v, MG.id))
  const perServer = await get(N, `${W.base}/voice`)
  check('the same people as the server’s own route says', perServer.channels, ofServer(v, W.id)?.channels)
  v = await voice(O)
  check('whoever can see the private one sees its call', [[bench, vault].sort(), 'vault', [MG.id, W.id].sort()], [keys(ofServer(v, W.id)?.channels), ofServer(v, W.id)?.names[vault]?.name, v.servers.map((x) => x.serverId).sort()])
  v = await voice(U)
  check('Uma: only Maple Grove’s', [[MG.id], [porch]], [v.servers.map((x) => x.serverId), keys(ofServer(v, MG.id)?.channels)])
  // One server's part (0.9.14 fixes): a card refreshing what changed in one server asks for that server only
  check('?serverId=: that server’s only', [[W.id], [bench, vault].sort()], (({ servers }) => [servers.map((x) => x.serverId), keys(servers[0]?.channels)])(await get(O, `/api/users/me/voice?serverId=${W.id}`)))
  check('…a server you’re not in: nothing; not an id: refused', [[], 400, 400],
    [(await get(U, `/api/users/me/voice?serverId=${W.id}`)).servers, (await http(U.cookie, 'GET', '/api/users/me/voice?serverId=nope')).status, (await http(U.cookie, 'GET', '/api/users/me/events?serverId=1')).status])
  const live = await http(O.cookie, 'POST', `${W.base}/channels/${hall}/stage`, { topic: 'October shop meeting' })
  check('a stage goes live', true, live.status < 300)
  v = await voice(N)
  check('a live stage, with nobody in its call yet', [true, 'October shop meeting', [O.id], 'stage'],
    [ofServer(v, W.id)?.stages[hall]?.live, ofServer(v, W.id)?.stages[hall]?.topic, ofServer(v, W.id)?.stages[hall]?.speakers, ofServer(v, W.id)?.names[hall]?.type])
  await lkLeft(bench, N, inBench.sid)
  await http(O.cookie, 'DELETE', `${W.base}/channels/${hall}/stage`)
  await sleep(150)
  check('the last one out, and the stage ended: Workshop is gone from Nadia’s', undefined, ofServer(await voice(N), W.id))
  check('…but not from Theo’s (the Vault)', [vault], keys(ofServer(await voice(O), W.id)?.channels))
  await lkLeft(vault, O, inVault.sid)
  await lkLeft(porch, M, onPorch.sid)
  // An age-restricted channel's call: only to those who said they're 18 or older, on Home and as it happens
  const inDark = await lkJoined(afterDark, O)
  await until(() => joins[O.id].includes(afterDark))
  await sleep(200)
  check('a call in an age-restricted channel: heard by Theo, who answered, not by Nadia or Mara, who haven’t', [true, false, false],
    [joins[O.id].includes(afterDark), joins[N.id].includes(afterDark), joins[M.id].includes(afterDark)])
  check('…nor on their Home', [true, false], [!!ofServer(await voice(O), W.id)?.channels[afterDark], JSON.stringify(await voice(N)).includes(afterDark)])
  await lkLeft(afterDark, O, inDark.sid)

  // ------------------------------------------------------------ GET /api/users/me/events
  const ev = (srv) => `${srv.base}/events`
  const event = async (owner, srv, body) => (await http(owner.cookie, 'POST', ev(srv), body)).json.event
  const tomorrow = await event(O, W, { name: 'Saturday work party', startsAt: inHours(20), kind: 'place', place: 'The shop' })
  const secret = await event(O, W, { name: 'Vault inventory', startsAt: inHours(2), kind: 'voice', channelId: vault })
  const soon = await event(M, MG, { name: 'Seed swap', startsAt: inHours(30), kind: 'voice', channelId: porch })
  const later = await event(O, W, { name: 'Next month', startsAt: inHours(24 * 8), kind: 'place', place: 'The shop' })
  const happening = await event(O, W, { name: 'Bandsaw tune-up', startsAt: inHours(1), kind: 'voice', channelId: bench })
  const over = await event(O, W, { name: 'Last night', startsAt: inHours(1), kind: 'place', place: 'The shop' })
  const cancelled = await event(O, W, { name: 'Called off', startsAt: inHours(3), kind: 'place', place: 'The shop' })
  await query(`update server_events set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1`, [happening.id])
  await query(`update server_events set starts_at = now() - interval '5 hours', ends_at = now() - interval '4 hours' where id = $1`, [over.id])
  check('a cancelled event is deleted', 204, (await http(O.cookie, 'DELETE', `${ev(W)}/${cancelled.id}`)).status)
  const events = async (u) => (await get(u, '/api/users/me/events')).events
  let list = await events(M)
  check('live first, then the soonest, across your servers, in the next seven days', [happening.id, tomorrow.id, soon.id], list.map((e) => e.id))
  check('…as the server’s own route says each one, with its serverId', [true, W.id, MG.id, 'bench'], [list[0]?.live, list[0]?.serverId, list[2]?.serverId, list[0]?.channel?.name])
  const page = (await get(M, ev(W))).events
  check('the same event as the Events page has it', page.find((e) => e.id === tomorrow.id), list.find((e) => e.id === tomorrow.id))
  check('the Events page keeps the one that ended; Home doesn’t', [true, false], [page.some((e) => e.id === over.id), list.some((e) => e.id === over.id)])
  check('nothing past seven days, nothing cancelled', [false, false], [list.some((e) => e.id === later.id), list.some((e) => e.id === cancelled.id)])
  check('a private channel’s event never leaks', [false, false], [list.some((e) => e.id === secret.id), JSON.stringify(list).includes('vault')])
  check('…to whoever can see it, it’s there', true, (await events(O)).some((e) => e.id === secret.id))
  check('Uma: only Maple Grove’s', [soon.id], (await events(U)).map((e) => e.id))
  await http(U.cookie, 'PUT', `${ev(MG)}/${soon.id}/interest`, { interested: true })
  check('Interested shows as yours, with the count', [true, 2], (({ mine, interested }) => [mine, interested])((await events(U)).find((e) => e.id === soon.id) ?? {}))
  await until(() => changes[O.id].some((e) => e.eventId === soon.id))
  check('the server hears the new count with it: nothing needs reading again', { serverId: MG.id, eventId: soon.id, interested: 2 }, changes[O.id].find((e) => e.eventId === soon.id))
  changes[N.id].length = 0
  await http(O.cookie, 'PUT', `${ev(W)}/${secret.id}/interest`, { interested: false })
  await until(() => changes[N.id].length > 0)
  check('…but not an event in a private channel: that is said as any change, without the event', [{ serverId: W.id }], changes[N.id])
  check('?serverId=: that server’s only', [soon.id], (await get(M, `/api/users/me/events?serverId=${MG.id}`)).events.map((e) => e.id))
  const darkEvent = await event(O, W, { name: 'Late session', startsAt: inHours(4), kind: 'voice', channelId: afterDark })
  check('an event in an age-restricted channel: to Theo, who answered', true, (await events(O)).some((e) => e.id === darkEvent?.id))
  check('…not to Nadia, who hasn’t: not on Home, not on the Events page, not by its id', [false, false, 404],
    [(await events(N)).some((e) => e.id === darkEvent?.id), (await get(N, ev(W))).events.some((e) => e.id === darkEvent?.id), (await http(N.cookie, 'GET', `${ev(W)}/${darkEvent?.id}`)).status])
  await query(`update "user" set adult = true where id = $1`, [N.id])
  check('…until she says she’s 18 or older', [true, true], [(await events(N)).some((e) => e.id === darkEvent?.id), (await get(N, ev(W))).events.some((e) => e.id === darkEvent?.id)])
  await query(`update "user" set adult = null where id = $1`, [N.id])
  await http(O.cookie, 'DELETE', `${ev(W)}/${darkEvent?.id}`)

  // ------------------------------------------------------------ GET /api/users/me/held
  const scam = (await http(O.cookie, 'POST', `${W.base}/filters`, { name: 'Scam talk', words: ['steam gift*'], action: 'hold' })).json.filter
  check('a filter that holds', 'hold', scam?.action)
  for (const c of [W.general, buildLog, backOffice]) for (const u of [M, O]) await emit(s[u.id], 'channel:join', { channelId: c })
  const post = (u, channelId, content) => emit(s[u.id], 'message:send', { channelId, content, nonce: crypto.randomUUID() })
  const heldIn = {}
  for (const [c, text] of [[W.general, 'a steam gift for everyone'], [buildLog, 'steam gifts here'], [backOffice, 'steam giftcard codes']]) heldIn[c] = (await post(M, c, text)).held?.id
  check('three messages held, in three channels', [true, true, true], Object.values(heldIn).map(Boolean))
  const plain = await post(O, W.general, 'Bring the long clamps')
  await http(M.cookie, 'POST', '/api/reports', { messageId: plain.messageId, reason: 'spam' })
  const held = async (u) => (await get(u, '/api/users/me/held')).servers
  // The report is about the Master's own message: since 0.9.18 (6d) it isn't hers to handle, and others count it
  check('the Master: everything held, not the report about her own message', [{ serverId: W.id, held: 3, reports: 0 }], await held(O))
  const nadia = await held(N)
  check('a Kicker who moderates #build-log: only what is held there, and the report', [{ serverId: W.id, held: 1, reports: 1 }], nadia)
  const reportsPage = await get(N, `${W.base}/reports`)
  check('…exactly as the Reports page counts them for her', [reportsPage.held, reportsPage.open], [nadia[0]?.held, nadia[0]?.reports])
  check('?serverId=: that server’s only (Theo moderates nothing in Maple Grove)', [[{ serverId: W.id, held: 3, reports: 0 }], { servers: [], moderates: false }],
    [(await get(O, `/api/users/me/held?serverId=${W.id}`)).servers, await get(O, `/api/users/me/held?serverId=${MG.id}`)])
  check('no channel is named', [false, false, false], ['back-office', 'build-log', 'general'].map((n) => JSON.stringify(nadia).includes(n)))
  check('Mara moderates #back-office but can’t open Workshop’s Reports page: nothing, as that page would say', [[], 404], [await held(M), (await http(M.cookie, 'GET', `${W.base}/reports`)).status])
  check('a member: nothing; a server where nothing waits isn’t listed', [[], []], [await held(U), (await held(O)).filter((x) => x.serverId === MG.id)])
  check('who moderates somewhere: the Masters (Uma isn’t; Mara is, of Maple Grove), and the Kicker', [true, true, true, false],
    await Promise.all([O, N, M, U].map(async (u) => (await get(u, '/api/users/me/held')).moderates)))
  await http(N.cookie, 'POST', `${W.base}/held/${heldIn[buildLog]}/refuse`, {})
  check('answered, it’s counted no more; at zero held, the report keeps the row', [[{ serverId: W.id, held: 0, reports: 1 }], 2], [await held(N), (await held(O))[0]?.held])

  // ------------------------------------------------------------ GET /api/instance/health
  const health = async (u) => (await http(u.cookie, 'GET', '/api/instance/health'))
  const rows = async (u, kind, serverIds = [W.id, MG.id]) => (await health(u)).json.rows.filter((r) => r.kind === kind && (kind !== 'safety' || serverIds.includes(r.serverId)))
  check('an ordinary member: no rows, not refused', [200, { rows: [] }], (({ status, json }) => [status, json])(await health(U)))
  const heard = { [A.id]: 0, [U.id]: 0, [N.id]: 0, [M.id]: 0 }
  for (const id of Object.keys(heard)) s[id].on('instance:health', () => heard[id]++)
  // Servers elsewhere on this instance may be locked down already: the nameless row is counted from here
  const elsewhere = async (u) => (await health(u)).json.rows.find((x) => x.kind === 'safety-elsewhere') ?? { servers: 0, lockedDown: 0 }
  const before = await elsewhere(N)
  check('a lockdown', 200, (await http(O.cookie, 'PATCH', `${W.base}/safety`, { lockdown: true })).status)
  await until(() => heard[A.id] > 0 && heard[N.id] > 0)
  await sleep(100)
  // Whoever holds Manage safety hears it at once (its own room): the Admin and the Safety-only role; nobody else
  check('Manage safety hears something changed (nothing about what); the Email role and a member don’t', [true, true, 0, 0], [heard[A.id] > 0, heard[N.id] > 0, heard[M.id], heard[U.id]])
  let r = await rows(A, 'safety')
  check('Manage safety: the lockdown, in a server the Admin isn’t in (it holds View servers)', [1, W.id, 'Workshop HC', true, null], [r.length, r[0]?.serverId, r[0]?.serverName, ISO.test(r[0]?.lockedDownAt), r[0]?.raidAt])
  check('…to the Safety role too, by name: she’s a member of it (no View servers)', [1, 'Workshop HC'], (({ length, 0: first }) => [length, first?.serverName])(await rows(N, 'safety')))
  check('…not to the Email role', [[], undefined], [await rows(M, 'safety'), (await health(M)).json.rows.find((x) => x.kind === 'safety-elsewhere')])
  await query(`update servers set raid_at = now(), raid_count = 14 where id = $1`, [MG.id])
  r = await rows(A, 'safety')
  check('a raid alert without a lockdown', [2, null, 14], [r.length, r.find((x) => x.serverId === MG.id)?.lockedDownAt, r.find((x) => x.serverId === MG.id)?.raidCount])
  const nadiaRows = (await health(N)).json.rows
  check('a server the Safety role isn’t in, without View servers: not named, counted', [[W.id], before.servers + 1, before.lockedDown, false, false],
    [nadiaRows.filter((x) => x.kind === 'safety' && [W.id, MG.id].includes(x.serverId)).map((x) => x.serverId), (await elsewhere(N)).servers, (await elsewhere(N)).lockedDown,
      JSON.stringify(nadiaRows).includes(MG.id), JSON.stringify(nadiaRows).includes('Maple Grove')])
  await query(`update servers set locked_down_at = now() where id = $1`, [MG.id])
  check('…locked down too: counted as locked down', [before.servers + 1, before.lockedDown + 1], (({ servers, lockedDown }) => [servers, lockedDown])(await elsewhere(N)))
  await query(`update servers set locked_down_at = null where id = $1`, [MG.id])
  await http(O.cookie, 'PATCH', `${W.base}/safety`, { lockdown: false })
  await query(`update servers set raid_at = null, raid_count = 0 where id = $1`, [MG.id])
  check('lifted, and the alert put away: gone', [[], before.servers], [await rows(A, 'safety'), (await elsewhere(N)).servers])

  await query(`update instance_settings set email_enabled = true, email_verification = 'servers', email_last_test_at = null where id = 1`)
  check('email never tested while sign-up asks for an address: Manage email', [[{ kind: 'email', state: 'untested' }], [{ kind: 'email', state: 'untested' }], [], []],
    [await rows(M, 'email'), await rows(A, 'email'), await rows(N, 'email'), await rows(U, 'email')])
  await query(`update instance_settings set email_last_test_at = now() where id = 1`)
  check('tested: gone', [], await rows(M, 'email'))
  await query(`update instance_settings set email_last_test_at = null, email_verification = 'off' where id = 1`)
  check('sign-up asks for no address: no row', [], await rows(M, 'email'))
  await query(`update instance_settings set email_enabled = false, email_verification = 'servers' where id = 1`)
  check('email off while sign-up asks for an address', [{ kind: 'email', state: 'off' }], await rows(A, 'email'))
  await query(`update instance_settings set email_enabled = $1, email_verification = $2, email_last_test_at = $3 where id = 1`, [saved.email_enabled, saved.email_verification, saved.email_last_test_at])

  if (realProposal) {
    console.log('(a mail server proposal of someone real waits: the Creator’s row is checked without making one)')
    check('the waiting mail server: the Creator only', [1, 0], [(await rows(O, 'mail-server')).length, (await rows(A, 'mail-server')).length])
  } else {
    await query(`insert into mail_server_proposals (smtp_host, smtp_port, smtp_encryption, smtp_from, proposed_by_id) values ('mail.kestrel.test', 587, 'starttls', 'Kestrel <no-reply@kestrel.test>', $1)`, [A.id])
    check('a mail server change waiting: the Creator only', [[{ kind: 'mail-server', proposedBy: 'Ari Admin', host: 'mail.kestrel.test' }], [], []],
      [await rows(O, 'mail-server'), await rows(A, 'mail-server'), await rows(M, 'mail-server')])
    await query(`delete from mail_server_proposals where proposed_by_id = $1`, [A.id])
    check('…answered: gone', [], await rows(O, 'mail-server'))
  }

  // ------------------------------------------------------------ the check for a newer Slandr
  const version = (await http(null, 'GET', '/api/instance')).json.instance.version
  const view = async (u = A) => await http(u.cookie, 'GET', '/api/instance/version')
  const turn = (u, on) => http(u.cookie, 'PATCH', '/api/instance', { versionCheck: on })
  await redis.set(TEST_URL, 'none')
  await query(`update instance_settings set version_check = false, latest_version = null, version_checked_at = null where id = 1`)
  check('the version and the check: the Creator and Manage access only', [200, 200, 403, 403, 403], [(await view(O)).status, (await view(A)).status, (await view(N)).status, (await view(M)).status, (await view(U)).status])
  // (With no address, a host helper that can update would be where it asks: 0.9.18, host-update.test.mjs; none here)
  const v0 = (await view()).json
  check('off by default; while no address is named it can’t be turned on', [{ version, check: { on: false, available: false, source: null, latest: null, checkedAt: null } }, 409],
    [{ version: v0.version, check: v0.check }, (await turn(A, true)).status])
  check('…and nothing was asked', 0, releases.asked.length)
  await redis.set(TEST_URL, FAKE_URL)
  check('the switch is the Creator’s and Manage access’s', [403, 403, 403], [(await turn(M, true)).status, (await turn(N, true)).status, (await turn(U, true)).status])
  check('named, it can', [true, false], [(await view()).json.check.available, (await view()).json.check.on])
  const auditsBefore = (await query(`select count(*)::int as n from audit_log where actor_id = $1 and action = 'instance.settings'`, [A.id]))[0].n
  check('turned on', 200, (await turn(A, true)).status)
  await until(async () => (await view()).json.check.latest !== null)
  const asked = releases.asked[0] ?? { headers: {} }
  check('it asks at once: one GET of the address, saying only which Slandr asks', [1, 'GET', '/repos/slandr/slandr/releases/latest', `Slandr/${version}`],
    [releases.asked.length, asked.method, asked.url, asked.headers['user-agent']])
  check('…nothing of the instance’s: no cookie, no authorization, no name', [false, false, false, false],
    [!!asked.headers.cookie, !!asked.headers.authorization, JSON.stringify(asked.headers).includes('localhost:5173'), Object.keys(asked.headers).some((h) => h.startsWith('x-'))])
  let seen = (await view()).json.check
  check('the newest version is kept, with when', [true, '99.0.0', true], [seen.on, seen.latest, ISO.test(seen.checkedAt)])
  check('Instance health: a newer Slandr, to the Creator and Manage access', [[{ kind: 'version', running: version, latest: '99.0.0' }], [{ kind: 'version', running: version, latest: '99.0.0' }], [], [], []],
    [await rows(O, 'version'), await rows(A, 'version'), await rows(N, 'version'), await rows(M, 'version'), await rows(U, 'version')])
  const audits = await query(`select details from audit_log where actor_id = $1 and action = 'instance.settings' order by created_at`, [A.id])
  check('turning it on is in the audit log', [auditsBefore + 1, true], [audits.length, audits.at(-1)?.details?.versionCheck])
  check('turned off', 200, (await turn(A, false)).status)
  check('…what it was told is forgotten, the card says nothing of versions, and that is in the audit log too', [{ on: false, available: true, source: 'url', latest: null, checkedAt: null }, [], false],
    [(await view()).json.check, await rows(A, 'version'), (await query(`select details from audit_log where actor_id = $1 and action = 'instance.settings' order by created_at desc limit 1`, [A.id]))[0]?.details?.versionCheck])

  releases.mode = 'older'
  await turn(O, true)
  await until(async () => (await view()).json.check.latest !== null)
  check('an older release: kept, and no row (the Creator turned it on this time)', ['0.1.0', []], [(await view()).json.check.latest, await rows(O, 'version')])
  for (const mode of ['junk', 'odd', 'down']) {
    await turn(O, false)
    releases.mode = mode
    const n = releases.asked.length
    await turn(O, true)
    await until(() => releases.asked.length > n)
    await sleep(200)
    check(`an answer it can’t read (${mode}): asked, nothing kept, nothing shown`, [n + 1, null, null, []], [releases.asked.length, (await view()).json.check.latest, (await view()).json.check.checkedAt, await rows(O, 'version')])
  }
  // The fetch itself (0.9.14 fixes): https only, at most three redirects each https, 1 MB read, whatever the compression
  const ask = async (mode, kept) => {
    await turn(O, false)
    releases.mode = mode
    const n = releases.asked.length
    await turn(O, true)
    if (kept) await until(async () => (await view()).json.check.latest !== null)
    else { await until(() => releases.asked.length > n); await sleep(300) }
    return { asks: releases.asked.slice(n), latest: (await view()).json.check.latest }
  }
  let a = await ask('huge')
  check('a body over 1 MB: not read past it, nothing kept', [1, null], [a.asks.length, a.latest])
  a = await ask('bomb')
  check('…nor one that is over 1 MB unpacked (a few KB gzipped)', [1, null], [a.asks.length, a.latest])
  a = await ask('gzip', true)
  check('a small gzipped answer is read', '96.0.0', a.latest)
  a = await ask('redirect3', true)
  check('three redirects are followed', [4, '95.0.0'], [a.asks.length, a.latest])
  a = await ask('redirect4')
  check('a fourth isn’t: where it leads isn’t asked, nothing kept', [4, false, null], [a.asks.length, a.asks.some((x) => x.url === '/r/0'), a.latest])
  a = await ask('http-hop')
  check('a redirect to plain http isn’t followed (the stand-in is asked once, never as localhost), nothing kept', [1, false, null],
    [a.asks.length, releases.asked.some((x) => x.headers.host?.startsWith('localhost')), (await view()).json.check.latest])
  await turn(O, false)
  await redis.set(TEST_URL, FAKE_URL.replace('127.0.0.1', 'localhost'))
  const n0 = releases.asked.length
  await turn(O, true)
  await sleep(500)
  check('an address over plain http (anywhere but the stand-in’s 127.0.0.1) isn’t asked at all', [n0, null], [releases.asked.length, (await view()).json.check.latest])
  await turn(O, false)
  // A kept answer belongs to its address: a change of address (or none) and it's gone, from About and from Home
  await redis.set(TEST_URL, FAKE_URL)
  a = await ask('newer', true)
  check('kept, with the address that said it', ['99.0.0', FAKE_URL, 1], [a.latest, (await query(`select version_checked_url from instance_settings where id = 1`))[0]?.version_checked_url, (await rows(O, 'version')).length])
  await redis.set(TEST_URL, `${FAKE_URL}?moved=1`)
  check('the address changes: About says nothing was answered, Home has no row', [null, null, []], [(await view()).json.check.latest, (await view()).json.check.checkedAt, await rows(O, 'version')])
  await redis.set(TEST_URL, FAKE_URL)
  await turn(O, false)

  // The deployers' server (0.9.18): its invite comes in the same answer, from the newest release's notes
  const themesInvite = async (u = A) => (await http(u.cookie, 'GET', '/api/instance/themes')).json?.deployersInvite
  check('no release names one: none, on Health and on Themes', [null, null], [(await view()).json.deployersInvite, await themesInvite()])
  a = await ask('invite', true)
  const INVITE = 'https://slandr.app/i/AB2CD-EF3GH'
  check('the newest release’s notes name it: the invite, to the Creator and to Manage access, beside the newest version', ['99.0.0', INVITE, INVITE, INVITE],
    [a.latest, (await view(O)).json.deployersInvite, (await view(A)).json.deployersInvite, await themesInvite()])
  check('…Themes is Manage access’s alone, as before', [403, 403], [(await http(N.cookie, 'GET', '/api/instance/themes')).status, (await http(U.cookie, 'GET', '/api/instance/themes')).status])
  await turn(O, false)
  check('the check turned off: none shown', [null, null], [(await view()).json.deployersInvite, await themesInvite()])
  a = await ask('newer', true)
  check('a later release whose notes don’t say keeps the invite known', [INVITE, INVITE], [(await view()).json.deployersInvite, await themesInvite()])
  a = await ask('invite-none', true)
  check('…notes that say “none” take it away', [null, null], [(await view()).json.deployersInvite, await themesInvite()])
  a = await ask('invite-odd', true)
  check('…and only an invite’s https address is taken (not plain http, nothing after the code)', [null, null], [(await view()).json.deployersInvite, await themesInvite()])
  a = await ask('invite', true)
  await redis.set(TEST_URL, `${FAKE_URL}?moved=1`)
  check('an invite belongs to the address that named it: none once the address changes', [null, null], [(await view()).json.deployersInvite, await themesInvite()])
  await redis.set(TEST_URL, FAKE_URL)
  await turn(O, false)

  // ------------------------------------------------------------ Home's cards on the account
  const cards = async (u) => (await get(u, '/api/users/me/home-cards')).homeCards
  const put = (u, body) => http(u.cookie, 'PUT', '/api/users/me/home-cards', body)
  check('Slandr’s order to begin with', null, await cards(O))
  const second = await connect(O); sockets.push(second)
  const told = [], toldOther = []
  second.on('home:cards', (e) => told.push(e)); s[N.id].on('home:cards', (e) => toldOther.push(e))
  const mine = { order: ['live', 'mod', 'health', 'dms', 'my-module-card'], hidden: ['themes', 'coming'] }
  r = await put(O, mine)
  check('saved as sent, an id nobody here knows kept', [200, mine, mine], [r.status, r.json?.homeCards, await cards(O)])
  await until(() => told.length > 0)
  check('your other devices hear it; nobody else does', [[{ homeCards: mine }], []], [told, toldOther])
  check('per account', null, await cards(N))
  check('not one of the session’s fields', false, 'homeCards' in ((await get(O, '/api/auth/get-session'))?.user ?? {}))
  const bad = async (body) => (await put(O, body)).status
  const id40 = `a${'b'.repeat(39)}`, many = (n) => Array.from({ length: n }, (_, i) => `card-${i}`)
  check('ids: lower-case letters, digits and dashes, at most 40', [400, 400, 400, 400, 200],
    [await bad({ order: ['Live'], hidden: [] }), await bad({ order: ['live now'], hidden: [] }), await bad({ order: [`${id40}c`], hidden: [] }), await bad({ order: ['9lives'], hidden: [] }), await bad({ order: [id40], hidden: [] })])
  check('at most 50 of each, each once, nothing else', [400, 400, 200, 400, 400, 400, 400],
    [await bad({ order: many(51), hidden: [] }), await bad({ order: [], hidden: many(51) }), await bad({ order: many(50), hidden: many(50) }),
      await bad({ order: ['dms', 'dms'], hidden: [] }), await bad({ order: [], hidden: [] , extra: 1 }), await bad({ order: 'dms', hidden: [] }), await bad({ hidden: [] })])
  check('the last good one stands', many(50), (await cards(O))?.order)
  r = await put(O, { order: [], hidden: [] })
  check('empty lists: Slandr’s order again', [200, null, null], [r.status, r.json?.homeCards, await cards(O)])
  await http(O.cookie, 'PUT', '/api/users/me/home-cards', mine)
  // The account's data export carries them, with the rest of your settings
  check('asking for your data', 202, (await http(O.cookie, 'POST', '/api/users/me/export')).status)
  let made = 'making'
  for (let i = 0; i < 60 && made === 'making'; i++) { await sleep(500); made = (await get(O, '/api/users/me/export')).export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: O.cookie, Origin: 'http://localhost:5173' } })
  const profile = JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json']))
  check('your data: Home’s cards among your settings, as kept', ['ready', mine], [made, profile.settings?.homeCards])
  await query(`update "user" set home_cards = 'not json' where id = $1`, [O.id])
  check('a value that no longer reads is Slandr’s order', null, await cards(O))
} finally {
  for (const so of sockets) so.disconnect()
  await new Promise((r) => fake.close(r))
  await query(`update instance_settings set ${SETTINGS.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 1`, SETTINGS.map((c) => saved[c]))
  if (savedTestUrl) await redis.set(TEST_URL, savedTestUrl); else await redis.del(TEST_URL)
  if (savedInvite) await redis.set(INVITE_KEY, savedInvite); else await redis.del(INVITE_KEY)
  redis.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  await query(`delete from data_exports where user_id = any($1)`, [users.map((u) => u.id)])
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  for (const id of instanceRoles) await query(`delete from instance_roles where id = $1`, [id])
}
await finish()
