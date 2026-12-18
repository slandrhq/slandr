// Friends, friend links and blocking (2.4–2.10, 5.12): requests and who may
// send them, links that make friends at once, DMs between friends with no
// server in common, and blocks that end all of it without saying so.
import { randomUUID } from 'node:crypto'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep } from './helpers.mjs'

const P = 'it-friends'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c'), D = await signUp(P, 'd'), E = await signUp(P, 'e')
const S = (await http(A.cookie, 'POST', '/api/servers', { name: 'Friends Test' })).json.server.id
const code = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
for (const u of [B, D, E]) await http(u.cookie, 'POST', `/api/invites/${code}/accept`)

const list = async (u) => (await http(u.cookie, 'GET', '/api/friends')).json
const ids = (rows) => rows.map((r) => r.id).sort()
const withThem = async (u, them) => (await http(u.cookie, 'GET', `/api/friends/with/${them.id}`)).json
const ask = (u, them) => http(u.cookie, 'POST', '/api/friends/requests', { userId: them.id })
const setting = (u, requestsFrom) => http(u.cookie, 'PATCH', '/api/friends/settings', { requestsFrom })
const people = async (u, q = '') => (await http(u.cookie, 'GET', `/api/friends/people${q ? `?q=${encodeURIComponent(q)}` : ''}`)).json
const find = async (u, them) => (await people(u)).people.find((p) => p.id === them.id)

// ---------------- requests
check('you can’t add yourself', 400, (await ask(A, A)).status)
check('a request to a server-mate', 201, (await ask(B, A)).status)
check('asking again is harmless', 'sent', (await ask(B, A)).json.state)
const a1 = await list(A)
check('it waits under their incoming', [B.id], ids(a1.incoming))
check('with the server you share', 'Friends Test', a1.incoming[0].sharedServer)
check('and under your outgoing', [A.id], ids((await list(B)).outgoing))
check('where they stand', { A: 'received', B: 'sent' }, { A: (await withThem(A, B)).state, B: (await withThem(B, A)).state })
check('accept', 'friends', (await http(A.cookie, 'POST', `/api/friends/requests/${B.id}/accept`)).json.state)
check('friends both ways', [[B.id], [A.id]], [ids((await list(A)).friends), ids((await list(B)).friends)])
check('with presence', true, 'status' in (await list(A)).friends[0])
check('no requests left', [0, 0], [(await list(A)).incoming.length, (await list(B)).outgoing.length])

check('D asks A, then A asks D: friends at once', 'friends', ((await ask(D, A)), (await ask(A, D))).json.state)
check('decline and cancel both need a request', 404, (await http(A.cookie, 'DELETE', `/api/friends/requests/${D.id}`)).status)
check('remove friend', 204, (await http(A.cookie, 'DELETE', `/api/friends/${D.id}`)).status)
check('gone both ways', [false, false], [ids((await list(A)).friends).includes(D.id), ids((await list(D)).friends).includes(A.id)])

// ---------------- who may ask (5.12)
check('a stranger can’t ask (looks like nobody’s there)', 404, (await ask(C, A)).status)
check('default: People in my servers', 'servers', (await list(A)).requestsFrom)
check('bad setting refused', 400, (await setting(A, 'friends')).status)
await setting(A, 'nobody')
const closed = await ask(D, A)
check('Nobody: server-mates can’t ask', [403, 'They aren’t taking friend requests.'], [closed.status, closed.json.message])
check('and the card says so', false, (await withThem(D, A)).canRequest)
await setting(A, 'servers')
check('back to servers: they can', true, (await withThem(D, A)).canRequest)
check('decline', 204, ((await ask(D, A)), await http(A.cookie, 'DELETE', `/api/friends/requests/${D.id}`)).status)

// ---------------- Add a friend's list: people you already know
const known = await people(A)
check('server-mates who aren’t friends yet; not yourself, a friend or a stranger', [D.id, E.id].sort(), ids(known.people))
check('each with a server in common, and askable', ['Friends Test', 'none', true], [known.people[0].sharedServer, known.people[0].state, known.people[0].canRequest])
check('no email in it', false, JSON.stringify(known).includes('@test.local'))
check('found by name', [D.id], ids((await people(A, `${P} d`)).people))
check('nobody matches', 0, (await people(A, 'zzz-nobody')).people.length)
check('% is a letter, not a wildcard', 0, (await people(A, '%')).people.length)
await ask(D, A)
check('a request to you says so', ['received', false], [(await find(A, D)).state, (await find(A, D)).canRequest])
check('and yours to them', 'sent', (await find(D, A)).state)
await http(A.cookie, 'DELETE', `/api/friends/requests/${D.id}`)
await setting(D, 'nobody')
check('their setting decides', ['none', false], [(await find(A, D)).state, (await find(A, D)).canRequest])
await setting(D, 'servers')

// E starts a DM with A, then leaves the server: a conversation, no server.
check('E starts a DM with A', 201, (await http(E.cookie, 'POST', '/api/dms', { userId: A.id })).status)
await http(E.cookie, 'DELETE', `/api/servers/${S}/leave`)
check('People in my servers: an ex-server-mate can’t ask', 403, (await ask(E, A)).status)
check('a conversation in common puts them in your list, but People in my servers needs a server', [true, false], [!!(await find(E, A)), (await find(E, A))?.canRequest])
await setting(A, 'everyone')
check('with Everyone the list lets them ask', true, (await find(E, A)).canRequest)
check('Everyone: someone in a DM with them can', 201, (await ask(E, A)).status)
await http(A.cookie, 'DELETE', `/api/friends/requests/${E.id}`)
await setting(A, 'nobody')

// ---------------- friend links (2.5, 2.6)
const link = (await http(A.cookie, 'GET', '/api/friends/link')).json
check('a friend link, made on first ask', true, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/.test(link.code))
check('the same link next time', link.code, (await http(A.cookie, 'GET', '/api/friends/link')).json.code)
const preview = await http(C.cookie, 'GET', `/api/friends/links/${link.code}`)
check('whose link it is', [A.id, 'none'], [preview.json.user?.id, preview.json.state])
check('no email in it', false, JSON.stringify(preview.json).includes('@test.local'))
check('your own link says so', 'self', (await http(A.cookie, 'GET', `/api/friends/links/${link.code}`)).json.state)
check('using it works even with requests set to Nobody', 'friends', (await http(C.cookie, 'POST', `/api/friends/links/${link.code}`)).json.state)
check('C and A are friends', true, ids((await list(A)).friends).includes(C.id))
check('friends with no server in common can DM', 201, (await http(C.cookie, 'POST', '/api/dms', { userId: A.id })).status)
check('and see each other’s profile', 200, (await http(C.cookie, 'GET', `/api/users/${A.id}`)).status)
check('the DM people list has the friend', true, (await http(A.cookie, 'GET', '/api/dms/people')).json.people.some((p) => p.id === C.id && p.friend))

const reset = (await http(A.cookie, 'POST', '/api/friends/link/reset')).json
check('reset makes a new link', true, reset.code !== link.code)
check('the old link stops working', 404, (await http(D.cookie, 'GET', `/api/friends/links/${link.code}`)).status)
check('a made-up link too', 404, (await http(D.cookie, 'GET', '/api/friends/links/abcd-efgh')).status)

// ---------------- blocking (2.10)
const dm = (await http(C.cookie, 'POST', '/api/dms', { userId: A.id })).json.channelId
const sc = await connect(C), sa = await connect(A)
const say = (s, content) => emit(s, 'message:send', { nonce: randomUUID(), channelId: dm, content })
check('before a block, messages go', true, (await say(sc, 'hi A')).success)
check('you can’t block yourself', 400, (await http(A.cookie, 'PUT', `/api/friends/blocks/${A.id}`)).status)
check('A blocks C', 204, (await http(A.cookie, 'PUT', `/api/friends/blocks/${C.id}`)).status)
check('the friendship ends', [false, false], [ids((await list(A)).friends).includes(C.id), ids((await list(C)).friends).includes(A.id)])
check('A’s Blocked list', [C.id], ids((await list(A)).blocked))
check('C isn’t told', 0, (await list(C)).blocked.length)
check('C can’t message A', 'You can’t message them.', (await say(sc, 'still there?')).error)
check('nor A message C', false, (await say(sa, 'hmm')).success)
check('the history is still readable', 200, (await http(C.cookie, 'GET', `/api/dms/${dm}/messages`)).status)
check('C can’t send a request', 404, (await ask(C, A)).status)
check('nor use A’s link', 404, (await http(C.cookie, 'POST', `/api/friends/links/${reset.code}`)).status)
check('nor Add a friend’s list, either way (a DM in common)', [false, false], [!!(await find(A, C)), !!(await find(C, A))])
check('A’s DM people list leaves C out', false, (await http(A.cookie, 'GET', '/api/dms/people')).json.people.some((p) => p.id === C.id))

// A blocked server-mate's mentions don't notify.
const heard = []
const sbNotify = await connect(B)
sbNotify.on('notification', (n) => heard.push(n))
await http(B.cookie, 'PUT', `/api/friends/blocks/${D.id}`)
check('a block stops a new DM, even with a server in common', 403, (await http(D.cookie, 'POST', '/api/dms', { userId: B.id })).status)
const sd = await connect(D)
const general = (await http(D.cookie, 'GET', `/api/servers/${S}/channels`)).json.channels.find((c) => c.type === 'text').id
await emit(sd, 'channel:join', { channelId: general })
await emit(sd, 'message:send', { nonce: randomUUID(), channelId: general, content: `<@${B.id}> ping` })
await emit(sa, 'channel:join', { channelId: general })
await emit(sa, 'message:send', { nonce: randomUUID(), channelId: general, content: `<@${B.id}> ping from A` })
await sleep(500)
check('someone you blocked doesn’t notify you; others still do', [A.id], heard.map((n) => n.author.id))

check('unblock', 204, (await http(A.cookie, 'DELETE', `/api/friends/blocks/${C.id}`)).status)
// 0.9.18: a block you don't have answers as one you do, so unblocking doesn't tell whether an account exists
check('unblocking twice: answered the same', 204, (await http(A.cookie, 'DELETE', `/api/friends/blocks/${C.id}`)).status)
check('the conversation goes on', true, (await say(sc, 'hello again')).success)

for (const s of [sc, sa, sbNotify, sd]) s.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
for (const u of [A, B, C, D, E]) await deleteAccount(u)
await finish()
