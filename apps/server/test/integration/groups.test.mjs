// Group DMs (2.7, 2.8): starting one with people you may message, events in
// the conversation, renaming and removing (the manager), adding (anyone),
// the 10-person cap, leaving and handing over, and the last one out.
import { randomUUID } from 'node:crypto'
import { check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep } from './helpers.mjs'

const P = 'it-groups'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c'), D = await signUp(P, 'd'), E = await signUp(P, 'e'), F = await signUp(P, 'f')
const more = []
for (let i = 0; i < 6; i++) more.push(await signUp(P, `m${i}`))
const S = (await http(A.cookie, 'POST', '/api/servers', { name: 'Groups Test' })).json.server.id
const code = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
for (const u of [B, C, D, ...more]) await http(u.cookie, 'POST', `/api/invites/${code}/accept`)
// E is A's friend only; F shares nothing with anyone.
const link = (await http(E.cookie, 'GET', '/api/friends/link')).json.code
await http(A.cookie, 'POST', `/api/friends/links/${link}`)

const start = (u, userIds, name) => http(u.cookie, 'POST', '/api/dms/groups', { userIds, ...(name ? { name } : {}) })
const groupIn = async (u, id) => (await http(u.cookie, 'GET', '/api/dms')).json.conversations.find((c) => c.channelId === id)
const history = async (u, id) => (await http(u.cookie, 'GET', `/api/dms/${id}/messages`)).json.messages ?? []
const events = async (u, id) => (await history(u, id)).filter((m) => m.event).map((m) => m.event.kind)

// ---------------- starting one
check('a group needs two others', 400, (await start(A, [B.id])).status)
check('not with someone you can’t message', 403, (await start(A, [B.id, F.id])).status)
const made = await start(A, [B.id, C.id])
check('started', 201, made.status)
const G = made.json.channelId
const seenByB = await groupIn(B, G)
check('in their list as a group', { person: null, count: 3, owner: A.id, people: [A.id, C.id].sort() },
  { person: seenByB?.person, count: seenByB?.group.count, owner: seenByB?.group.ownerId, people: seenByB?.group.people.map((p) => p.id).sort() })
check('unnamed until someone names it', '', seenByB?.group.name)
check('with a line saying who started it', ['started'], await events(B, G))
check('the conversation says it’s a group', [null, 3], await (async () => { const r = (await http(C.cookie, 'GET', `/api/dms/${G}`)).json; return [r.person, r.group?.people.length] })())
check('outsiders see nothing', 404, (await http(F.cookie, 'GET', `/api/dms/${G}`)).status)

const sb = await connect(B), sc = await connect(C)
for (const s of [sb, sc]) await emit(s, 'channel:join', { channelId: G })
sc.received.messages.length = 0
check('anyone in it can write', true, (await emit(sb, 'message:send', { nonce: randomUUID(), channelId: G, content: 'Prints at the shop?' })).success)
await sleep(200)
check('and everyone gets it', ['Prints at the shop?'], sc.received.messages.map((m) => m.content))
check('no threads in groups', false, (await emit(sb, 'message:send', { nonce: randomUUID(), channelId: G, content: 'x', parentId: sc.received.messages[0]?.id })).success)

// ---------------- renaming
check('only the manager renames', 403, (await http(B.cookie, 'PATCH', `/api/dms/${G}`, { name: 'Crew' })).status)
check('the manager does', 'Drawings crew', (await http(A.cookie, 'PATCH', `/api/dms/${G}`, { name: '  Drawings crew ' })).json.name)
check('everyone sees the name', 'Drawings crew', (await groupIn(C, G))?.group.name)
check('a line for it', ['started', 'renamed'], await events(C, G))

// ---------------- adding
check('anyone adds people they may message', [D.id], (await http(B.cookie, 'POST', `/api/dms/${G}/members`, { userIds: [D.id] })).json.added)
check('but not someone they can’t (E is only A’s friend)', 403, (await http(B.cookie, 'POST', `/api/dms/${G}/members`, { userIds: [E.id] })).status)
check('A can add E', [E.id], (await http(A.cookie, 'POST', `/api/dms/${G}/members`, { userIds: [E.id] })).json.added)
check('E sees it with no server in common', 5, (await groupIn(E, G))?.group.count)
check('adding someone already in it does nothing', [], (await http(A.cookie, 'POST', `/api/dms/${G}/members`, { userIds: [B.id] })).json.added)
const full = await http(A.cookie, 'POST', `/api/dms/${G}/members`, { userIds: more.map((m) => m.id) })
check('at most 10 people', [409, 'A group has at most 10 people.'], [full.status, full.json.message])
check('up to the cap is fine', 5, (await http(A.cookie, 'POST', `/api/dms/${G}/members`, { userIds: more.slice(0, 5).map((m) => m.id) })).json.added.length)
check('10 now', 10, (await groupIn(A, G))?.group.count)
check('the eleventh', 409, (await http(A.cookie, 'POST', `/api/dms/${G}/members`, { userIds: [more[5].id] })).status)

// ---------------- removing and leaving
check('only the manager removes others', 403, (await http(B.cookie, 'DELETE', `/api/dms/${G}/members/${C.id}`)).status)
check('the manager removes C', 200, (await http(A.cookie, 'DELETE', `/api/dms/${G}/members/${C.id}`)).status)
check('C can’t read it any more', 404, (await http(C.cookie, 'GET', `/api/dms/${G}/messages`)).status)
check('nor write in it', false, (await emit(sc, 'message:send', { nonce: randomUUID(), channelId: G, content: 'still here?' })).success)
check('it leaves C’s list', undefined, await groupIn(C, G))
check('a line for it', 'removed', (await events(B, G)).at(-1))
check('the manager leaves: the longest-standing takes over', B.id, (await http(A.cookie, 'DELETE', `/api/dms/${G}/members/me`)).json.ownerId)
check('everyone sees who manages it now', B.id, (await groupIn(D, G))?.group.ownerId)
check('a line: A left', 'left', (await events(B, G)).at(-1))
check('and B can rename it now', 200, (await http(B.cookie, 'PATCH', `/api/dms/${G}`, { name: '' })).status)

for (const u of [B, D, E, ...more.slice(0, 5)]) await http(u.cookie, 'DELETE', `/api/dms/${G}/members/me`)
check('the last one out deletes it', 0, (await query('select 1 from channels where id = $1', [G])).length)

for (const s of [sb, sc]) s.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
for (const u of [A, B, C, D, E, F, ...more]) await deleteAccount(u)
await finish()
