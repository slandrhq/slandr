// Away (5.11): idle tabs, Away by hand, "Active … ago", Invisible hiding it,
// and presence reaching a DM partner who shares no server. A flood of idle and
// active from one tab is held to its limit, and ordinary changes still arrive at
// once; one account holds at most 32 connections open (0.10.0, S8).
import { check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, connect, sleep } from './helpers.mjs'

const P = 'it-away'
const last = (s, userId) => s.received.presence.filter((p) => p.userId === userId).at(-1)
const status = async (viewer, serverId, userId) =>
  (await http(viewer.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === userId)
const setStatus = (user, value) => http(user.cookie, 'PUT', '/api/users/me/status', { status: value })

await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c')
const S = (await http(A.cookie, 'POST', '/api/servers', { name: 'Away Test' })).json.server.id
const code = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
await http(B.cookie, 'POST', `/api/invites/${code}/accept`)

// C shares a second server with A just long enough to start a DM, then leaves.
const S2 = (await http(A.cookie, 'POST', '/api/servers', { name: 'Away DM' })).json.server
const code2 = (await http(A.cookie, 'POST', `/api/servers/${S2.id}/invites`, {})).json.invite.code
await http(C.cookie, 'POST', `/api/invites/${code2}/accept`)
check('DM opens', 201, (await http(C.cookie, 'POST', '/api/dms', { userId: A.id })).status)
await http(C.cookie, 'DELETE', `/api/servers/${S2.id}/leave`)

const sb = await connect(B), sc = await connect(C)
const a1 = await connect(A)
await sleep(300)
check('server-mate sees online', 'online', last(sb, A.id)?.status)
check('DM partner with no server in common sees online', 'online', last(sc, A.id)?.status)

// ---------------- idle
a1.emit('presence:idle'); await sleep(300)
check('an idle only tab shows Away', 'away', last(sb, A.id)?.status)
check('Away says when they were last active', true, typeof last(sb, A.id)?.lastActiveAt === 'string')
check('DM partner sees Away too', 'away', last(sc, A.id)?.status)
const listed = await status(B, S, A.id)
check('member list: Away, still connected', { online: true, status: 'away', hasTime: true }, { online: listed.online, status: listed.status, hasTime: !!listed.lastActiveAt })

const a2 = await connect(A); await sleep(300)
check('a new active tab brings them back', 'online', last(sb, A.id)?.status)
a2.emit('presence:idle'); await sleep(300)
check('Away again once every tab is idle', 'away', last(sb, A.id)?.status)
a1.emit('presence:active'); await sleep(300)
check('activity on any tab: online', 'online', last(sb, A.id)?.status)
check('member list: online, no time', { status: 'online', lastActiveAt: null }, (({ status, lastActiveAt }) => ({ status, lastActiveAt }))(await status(B, S, A.id)))
a2.disconnect(); await sleep(300)
check('closing the idle tab changes nothing', 'online', last(sb, A.id)?.status)

// ---------------- Away by hand
check('bad status refused', 400, (await setStatus(A, 'busy')).status)
check('Away by hand', 200, (await setStatus(A, 'away')).status)
await sleep(300)
check('others see Away', 'away', last(sb, A.id)?.status)
a1.emit('presence:idle'); await sleep(200); a1.emit('presence:active'); await sleep(300)
check('activity doesn’t undo a chosen Away', 'away', (await status(B, S, A.id)).status)

// ---------------- Invisible hides everything
await setStatus(A, 'invisible'); await sleep(300)
check('Invisible shows offline', 'offline', last(sb, A.id)?.status)
sb.received.presence.length = 0
a1.emit('presence:idle'); await sleep(200); a1.emit('presence:active'); await sleep(300)
check('idle and active leak nothing while Invisible', 0, sb.received.presence.filter((p) => p.userId === A.id).length)
check('member list: offline, no time', { online: false, status: 'offline', lastActiveAt: null }, (({ online, status, lastActiveAt }) => ({ online, status, lastActiveAt }))(await status(B, S, A.id)))

await setStatus(A, 'online'); await sleep(300)
check('back online', 'online', last(sb, A.id)?.status)

// ---------------- going offline keeps the time
a1.disconnect(); await sleep(400)
check('last tab closed: offline', 'offline', last(sb, A.id)?.status)
const [row] = await query('select last_active_at from "user" where id = $1', [A.id])
check('last active time saved', true, !!row.last_active_at && Date.now() - new Date(row.last_active_at).getTime() < 60_000)
check('not in the idle count any more', null, (await status(B, S, A.id)).lastActiveAt)

// ---------------- a flood is held to the limit (0.10.0, S8)
const F = await signUp(P, 'flood')
await http(F.cookie, 'POST', `/api/invites/${code}/accept`)
const sf = await connect(F); await sleep(500)
const heard = () => sb.received.presence.filter((p) => p.userId === F.id).length
const before = heard()
const t0 = Date.now()
// An event every 2 ms for a few seconds: a page's script, not a tab (a tab sends one a minute at most)
for (let i = 0; i < 500; i++) { sf.emit('presence:idle'); await sleep(2); sf.emit('presence:active'); await sleep(2) }
const floodMs = Date.now() - t0
await sleep(2500)
const flood = heard() - before
console.log(`      (1000 idle and active in ${floodMs} ms: the server-mate heard ${flood} presence updates)`)
check('a flood of idle and active from one tab reaches a server-mate as a handful of updates', true, flood <= 16)
check('…and the last one says how they look now', (await status(B, S, F.id)).status, last(sb, F.id)?.status)
// After it, an ordinary change still arrives at once (the tab's allowance fills again, one every three seconds)
await sleep(3500)
const was = (await status(B, S, F.id)).status
const asked = Date.now()
sf.emit(was === 'away' ? 'presence:active' : 'presence:idle')
while (last(sb, F.id)?.status === was && Date.now() - asked < 3000) await sleep(50)
check('after the flood, going idle or coming back still reaches them promptly', [was === 'away' ? 'online' : 'away', true], [last(sb, F.id)?.status, Date.now() - asked < 1500])
check('…and so does a status change', 200, (await setStatus(F, 'away')).status)
await sleep(300)
check('…seen at once', 'away', last(sb, F.id)?.status)
sf.disconnect()

// ---------------- one account's connections
const many = []
for (let i = 0; i < 32; i++) many.push(await connect(F))
await sleep(300)
check('32 connections open for one account', 32, many.filter((x) => x.connected).length)
check('…the 33rd is refused', 'Too many connections', await connect(F).then((x) => { x.disconnect(); return 'connected' }, (e) => e.message))
many.pop().disconnect(); await sleep(300)
check('…and with one closed, another connects', true, await connect(F).then((x) => { many.push(x); return true }, () => false))
for (const x of many) x.disconnect()
await deleteAccount(F)

sb.disconnect(); sc.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
await http(A.cookie, 'DELETE', `/api/servers/${S2.id}`)
for (const u of [A, B, C]) await deleteAccount(u)
await finish()
