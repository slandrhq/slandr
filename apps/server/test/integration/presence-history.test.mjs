// Presence scoping (who sees whom come online, multiple tabs, leaving) and
// paginated message history.
import { randomUUID } from 'node:crypto'
import { check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep } from './helpers.mjs'

const P = 'it-ph'
const saw = (s, userId, status) => s.received.presence.some((p) => p.userId === userId && p.status === status)

await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c'), D = await signUp(P, 'd')
const made = await http(A.cookie, 'POST', '/api/servers', { name: 'Presence Test' })
const S = made.json.server.id, G = made.json.defaultChannelId
const code = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
for (const u of [B, D]) await http(u.cookie, 'POST', `/api/invites/${code}/accept`)

// ---------------- presence
const sb = await connect(B), sc = await connect(C)
const sa1 = await connect(A)
await sleep(300)
check('server-mate sees owner come online', true, saw(sb, A.id, 'online'))
check('outsider sees nothing', 0, sc.received.presence.length)
const members = async () => Object.fromEntries((await http(B.cookie, 'GET', `/api/servers/${S}/members`)).json.members.map((m) => [m.id, m.online]))
check('member list shows current status', { a: true, b: true, d: false }, (({ [A.id]: a, [B.id]: b, [D.id]: d }) => ({ a, b, d }))(await members()))
check('member list has no emails', false, JSON.stringify((await http(B.cookie, 'GET', `/api/servers/${S}/members`)).json).includes('@test.local'))

const sa2 = await connect(A); await sleep(200)   // second tab, fully connected
sb.received.presence.length = 0
sa1.disconnect(); await sleep(300)
check('closing one of two tabs keeps you online', false, saw(sb, A.id, 'offline'))
check('member list still says online', true, (await members())[A.id])
// Race: a new tab connects while another closes. A brief offline/online
// flicker is acceptable; ending up offline while connected is not.
const sa4 = await connect(A); sa2.disconnect(); await sleep(400)
check('race: still online after connect + disconnect overlap', true, (await members())[A.id])
sa4.disconnect(); await sleep(300)
check('closing the last tab sends offline', true, saw(sb, A.id, 'offline'))
check('member list says offline', false, (await members())[A.id])

// ---------------- history
const sa = await connect(A)
await emit(sa, 'channel:join', { channelId: G })
// All at once, so many share a millisecond and the (created_at, id) cursor
// has to break ties correctly. Expected order comes from the database.
await Promise.all(Array.from({ length: 120 }, (_, i) =>
  emit(sa, 'message:send', { nonce: randomUUID(), channelId: G, content: `msg ${String(i).padStart(3, '0')}` })))
const sent = (await query('select id from messages where channel_id = $1 order by created_at, id', [G])).map((r) => r.id)
check('all 120 stored', 120, sent.length)
const sameMs = (await query(`select count(*) from (select date_trunc('milliseconds', created_at) t from messages where channel_id = $1 group by 1 having count(*) > 1) x`, [G]))[0].count
console.log(`(${sameMs} milliseconds held more than one message)`)

const page = (before, limit) => http(B.cookie, 'GET', `/api/servers/${S}/channels/${G}/messages?limit=${limit ?? 50}${before ? `&before=${before}` : ''}`)
const p1 = await page(); const p2 = await page(p1.json.messages[0].id); const p3 = await page(p2.json.messages[0].id)
check('page sizes 50, 50, 20', [50, 50, 20], [p1, p2, p3].map((p) => p.json.messages.length))
check('hasMore true, true, false', [true, true, false], [p1, p2, p3].map((p) => p.json.hasMore))
const all = [...p3.json.messages, ...p2.json.messages, ...p1.json.messages]
check('every message exactly once, in order', sent, all.map((m) => m.id))
check('each page oldest to newest', true, [p1, p2, p3].every((p) => p.json.messages.every((m, i, a) => i === 0 || a[i - 1].createdAt <= m.createdAt)))
check('author is public fields only', ['bot', 'deactivated', 'demo', 'id', 'image', 'name'], Object.keys(p1.json.messages[0].author).sort())
check('a message in history is these fields only, Sensitive (0.9.18) among them', ['attachments', 'author', 'authorId', 'channelId', 'content', 'createdAt', 'deleted', 'editedAt', 'id', 'importedAuthor', 'lastReplyAt', 'mentions', 'pinnedAt',
  'previewsHidden', 'reactions', 'repliesLocked', 'replyCount', 'sensitive', 'threadLocked', 'threadUnread', 'viaAdmin'], Object.keys(p1.json.messages[0]).sort())

check('outsider gets 404', 404, (await http(C.cookie, 'GET', `/api/servers/${S}/channels/${G}/messages`)).status)
check('channel under wrong server is 404', 404, (await http(A.cookie, 'GET', `/api/servers/${randomUUID()}/channels/${G}/messages`)).status)
check('bad cursor is 400', 400, (await page('not-a-uuid')).status)
check('cursor from elsewhere is 400', 400, (await page(randomUUID())).status)
check('limit over 100 is 400', 400, (await page(undefined, 101)).status)

// Deleted author: D posts, then deletes their account
const sd = await connect(D); await emit(sd, 'channel:join', { channelId: G })
await emit(sd, 'message:send', { nonce: randomUUID(), channelId: G, content: 'zz from D' }); sd.disconnect()
await deleteAccount(D)
const last = (await page(undefined, 1)).json.messages[0]
check('deleted author comes back null', { content: 'zz from D', author: null, authorId: null }, { content: last.content, author: last.author, authorId: last.authorId })

// ---------------- leaving stops presence and messages
await emit(sb, 'channel:join', { channelId: G })
check('leave server', 204, (await http(B.cookie, 'DELETE', `/api/servers/${S}/leave`)).status)
await sleep(200)
sb.received.messages.length = 0; sb.received.presence.length = 0
await emit(sa, 'message:send', { nonce: randomUUID(), channelId: G, content: 'after B left' })
const sa3 = await connect(A); sa.disconnect(); sa3.disconnect()   // count 2 -> 0: offline
await sleep(300)
check('left member no longer gets messages', 0, sb.received.messages.length)
check('left member no longer gets presence', 0, sb.received.presence.length)

// ---------------- cleanup
sb.disconnect(); sc.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
let cleaned = 0
for (const u of [A, B, C]) cleaned += (await deleteAccount(u)).status === 200
check('cleanup: test users deleted', 3, cleaned)
await finish()
