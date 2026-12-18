// Threads you follow (3.23): taking part follows a thread, following by hand
// and unfollowing, who gets notified and the unseen dot, and the list of
// followed threads in a server.
import { randomUUID } from 'node:crypto'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep } from './helpers.mjs'

const P = 'it-follow'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c'), D = await signUp(P, 'd')
const made = (await http(A.cookie, 'POST', '/api/servers', { name: 'Follow Test' })).json
const S = made.server.id, G = made.defaultChannelId
const code = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
for (const u of [B, C, D]) await http(u.cookie, 'POST', `/api/invites/${code}/accept`)
// Everyone hears about every message, so only thread rules decide.
for (const u of [A, B, C, D]) await http(u.cookie, 'PUT', `/api/users/me/notifications/${S}`, { level: 'mentions' })

const socks = {}
for (const [k, u] of Object.entries({ A, B, C, D })) {
  const s = await connect(u)
  s.heard = []
  s.on('notification', (n) => s.heard.push(n))
  s.updates = []
  s.on('thread:updated', (t) => s.updates.push(t))
  await emit(s, 'channel:join', { channelId: G })
  socks[k] = s
}
const send = (who, content, parentId) => emit(socks[who], 'message:send', { nonce: randomUUID(), channelId: G, content, ...(parentId ? { parentId } : {}) })
const thread = async (u, id) => (await http(u.cookie, 'GET', `/api/servers/${S}/channels/${G}/messages/${id}/thread`)).json
const follow = (u, id, following) => http(u.cookie, 'PUT', `/api/servers/${S}/channels/${G}/messages/${id}/thread/follow`, { following })
const listed = async (u) => (await http(u.cookie, 'GET', `/api/servers/${S}/threads`)).json.threads
const clear = () => Object.values(socks).forEach((s) => { s.heard.length = 0; s.updates.length = 0 })

const parent = (await send('A', 'Can someone take the Thursday walkthrough?')).messageId
await send('B', 'I can.', parent)
await sleep(300)
check('the starter follows it', [true, 'took part'], (({ following, followWhy }) => [following, followWhy])(await thread(A, parent)))
check('so does whoever replied', true, (await thread(B, parent)).following)
check('others don’t', [false, null], (({ following, followWhy }) => [following, followWhy])(await thread(C, parent)))
check('B’s reply notified A, the starter', 1, socks.A.heard.filter((n) => n.parentId === parent).length)
check('and nobody else', [0, 0], [socks.C.heard.length, socks.D.heard.length])

// ---------------- following by hand, unfollowing
check('following needs true or false', 400, (await follow(C, parent, 'yes')).status)
check('C follows it', true, (await follow(C, parent, true)).json.following)
check('C’s choice shows', [true, 'chose'], (({ following, followWhy }) => [following, followWhy])(await thread(C, parent)))
check('B unfollows', false, (await follow(B, parent, false)).json.following)
check('B no longer follows it', [false, null], (({ following, followWhy }) => [following, followWhy])(await thread(B, parent)))

clear()
await send('A', 'Thanks, B.', parent)
await sleep(400)
check('a reply notifies followers: C, who followed', 1, socks.C.heard.filter((n) => n.parentId === parent).length)
check('not B, who unfollowed', 0, socks.B.heard.length)
check('not D, who never followed', 0, socks.D.heard.length)
check('the unseen dot goes to followers', [A.id, C.id].sort(), [...(socks.C.updates.at(-1)?.participantIds ?? [])].sort())

clear()
await send('A', `<@${B.id}> can you confirm?`, parent)
await sleep(400)
check('a mention still reaches someone who unfollowed', 1, socks.B.heard.filter((n) => n.mentionsYou).length)
check('replying again doesn’t undo unfollowing', false, ((await send('B', 'Confirmed.', parent)), (await thread(B, parent))).following)

// ---------------- the list (3.23)
const second = (await send('D', 'Floor refinish is Monday.')).messageId
await send('C', 'Noted.', second)
await sleep(200)
const cList = await listed(C)
check('C’s list: both threads, latest reply first', [second, parent], cList.map((t) => t.parentId))
check('why each is there', ['replied', 'chose'], cList.map((t) => t.why))
check('with the channel, the starter and a preview', ['chat', D.id, 'Floor refinish is Monday.'], [cList[0].channelName, cList[0].starter.id, cList[0].preview])
check('and whether there’s something new', [false, true], cList.map((t) => t.unread))
check('B’s list leaves out what B unfollowed', [], (await listed(B)).map((t) => t.parentId))
check('A’s list', [parent], (await listed(A)).map((t) => t.parentId))
await http(C.cookie, 'POST', `/api/servers/${S}/channels/${G}/messages/${parent}/thread/read`)
check('reading it clears new', false, (await listed(C)).find((t) => t.parentId === parent).unread)

// ---------------- limits
check('no following threads you can’t see', 404, (await http(A.cookie, 'PUT', `/api/servers/${S}/channels/${G}/messages/${randomUUID()}/thread/follow`, { following: true })).status)
const outsider = await signUp(P, 'x')
check('nor lists for servers you’re not in', 0, ((await http(outsider.cookie, 'GET', `/api/servers/${S}/threads`)).json.threads ?? []).length)

for (const s of Object.values(socks)) s.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
for (const u of [A, B, C, D, outsider]) await deleteAccount(u)
await finish()
