// 0.7.0 polish on the server: the one-time pointer at Home (tips), the
// dot on the Threads button (thread:activity), Admin and Moderator views
// that update live, and opening any message however old (history around a
// message, then newer pages).
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, joinByInvite, connect, emit, sleep, setRank } from './helpers.mjs'

const P = 'it-polish'
await cleanupLeftovers(P)
const users = []
const sockets = []
let serverId

try {
  const O = await signUp(P, 'owner', 'Olive Owner', { tips: true }), M = await signUp(P, 'member', 'Milo Member'), X = await signUp(P, 'other', 'Xia Other'),
    A = await signUp(P, 'admin', 'Ada Admin'), J = await signUp(P, 'joiner', 'Jo Joiner')
  users.push(O, M, X, A, J)
  await setRank(A.id, 'admin')
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Polish' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, M, X)

  // ------------------------------------------------------------ tips (finding Home)
  const session = async (u) => (await http(u.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json?.user
  check('a new account hasn’t seen the Home pointer', '', (await session(O)).tipsSeen)
  check('signed out: no', 401, (await http(null, 'POST', '/api/users/me/tips', { tip: 'home' })).status)
  check('an unknown tip is refused', 400, (await http(O.cookie, 'POST', '/api/users/me/tips', { tip: 'nope' })).status)
  const seen = await http(O.cookie, 'POST', '/api/users/me/tips', { tip: 'home' })
  check('dismissing it is remembered', [200, 'home'], [seen.status, seen.json?.tipsSeen])
  check('again changes nothing', 'home', (await http(O.cookie, 'POST', '/api/users/me/tips', { tip: 'home' })).json?.tipsSeen)
  check('the session carries it, for every device', 'home', (await session(O)).tipsSeen)
  check('no one can set it through update-user', 400 <= (await http(M.cookie, 'POST', '/api/auth/update-user', { tipsSeen: 'x' })).status, true)

  // ------------------------------------------------------------ the Threads button's dot
  const [oS, mS, xS] = [await connect(O), await connect(M), await connect(X)]
  sockets.push(oS, mS, xS)
  const activity = { [O.id]: [], [M.id]: [], [X.id]: [] }
  for (const [u, s] of [[O, oS], [M, mS], [X, xS]]) s.on('thread:activity', (e) => activity[u.id].push(e))
  await emit(oS, 'channel:join', { channelId: general })
  const parent = await emit(oS, 'message:send', { channelId: general, content: 'Start of a thread', nonce: crypto.randomUUID() })
  // X is in the server but not the channel's room: the dot must reach them wherever they are.
  await emit(mS, 'message:send', { channelId: general, content: 'A reply', parentId: parent.messageId, nonce: crypto.randomUUID() })
  await sleep(400)
  check('a reply reaches its follower anywhere in the server', [1, serverId, general, parent.messageId],
    [activity[O.id].length, activity[O.id][0]?.serverId, activity[O.id][0]?.channelId, activity[O.id][0]?.parentId])
  check('not its author', 0, activity[M.id].length)
  check('not someone who doesn’t follow it', 0, activity[X.id].length)
  const threads = async (u) => (await http(u.cookie, 'GET', `/api/servers/${serverId}/threads`)).json.threads
  check('it shows unread in the list', true, (await threads(O)).some((t) => t.parentId === parent.messageId && t.unread))
  await http(O.cookie, 'POST', `/api/servers/${serverId}/channels/${general}/messages/${parent.messageId}/thread/read`)
  check('reading it clears it', false, (await threads(O)).some((t) => t.unread))
  await emit(oS, 'message:send', { channelId: general, content: 'My own reply', parentId: parent.messageId, nonce: crypto.randomUUID() })
  await sleep(300)
  check('your own reply doesn’t light it', 1, activity[O.id].length)
  check('…and reaches the others who follow', 1, activity[M.id].length)

  // ------------------------------------------------------------ Admin and Moderator views, live
  const aS = await connect(A)
  sockets.push(aS)
  const joined = []
  aS.on('member:joined', (e) => joined.push(e))
  const view = await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode: 'view' })
  check('an Admin looks in', 200, view.status)
  await sleep(200)
  await joinByInvite(O, serverId, J)
  await sleep(400)
  check('someone joining shows in the open view, live', [1, J.id], [joined.length, joined[0]?.userId ?? joined[0]?.member?.id])
  const jS = await connect(J)
  sockets.push(jS)
  await sleep(400)
  check('presence too', true, aS.received.presence.some((p) => p.userId === J.id))
  // A reconnect keeps it while the view lasts.
  aS.disconnect()
  const aS2 = await connect(A)
  sockets.push(aS2)
  // The socket says it's connected before the server has put it in the rooms of the servers it looks into
  // (that waits on the look's permission being read): give it that moment before the change it should hear.
  await sleep(400)
  jS.disconnect()
  await sleep(500)
  check('after reconnecting, still live', true, aS2.received.presence.some((p) => p.userId === J.id))
  check('leaving the view', 204, (await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}/view`)).status)
  const jS2 = await connect(J)
  sockets.push(jS2)
  await sleep(400)
  check('…stops it', 0, aS2.received.presence.filter((p) => p.userId === J.id && p.online !== false && p.status !== 'offline').length)

  // ------------------------------------------------------------ any message, however old
  // 300 messages, a second apart, older than everything above.
  await query(`insert into messages (channel_id, author_id, content, created_at)
    select $1, $2, 'old ' || g, now() - interval '1 day' + (g || ' seconds')::interval from generate_series(1, 300) g`, [general, M.id])
  const history = (q) => http(O.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?${q}`)
  const [old] = await query(`select id from messages where channel_id = $1 and content = 'old 20'`, [general])
  const around = await history(`around=${old.id}&limit=50`)
  const contents = around.json.messages.map((m) => m.content)
  check('around an old message: it and its neighbours', [200, 50, true, 'old 20'], [around.status, contents.length, contents.includes('old 20'), contents[19]])
  check('oldest first, from the very first, with newer ones to load', ['old 1', 'old 50', false, true], [contents[0], contents[49], around.json.hasMore, around.json.hasNewer])
  const [mid] = await query(`select id from messages where channel_id = $1 and content = 'old 150'`, [general])
  const middle = await history(`around=${mid.id}&limit=50`)
  check('further in: older and newer both still to load', ['old 126', 'old 175', true, true],
    [middle.json.messages[0]?.content, middle.json.messages[49]?.content, middle.json.hasMore, middle.json.hasNewer])
  const next = await history(`after=${around.json.messages[49].id}&limit=50`)
  check('after: the next ones on, oldest first', ['old 51', 'old 100', true], [next.json.messages[0]?.content, next.json.messages[49]?.content, next.json.hasNewer])
  // Catch up to the end: the last page says there's nothing newer.
  let last = next.json, guard = 0
  while (last.hasNewer && guard++ < 20) last = (await history(`after=${last.messages[last.messages.length - 1].id}&limit=100`)).json
  check('catching up ends at the present', [false, true], [last.hasNewer, last.messages.some((m) => m.content === 'Start of a thread')])
  check('before still pages back', 'old 19', (await history(`before=${old.id}&limit=1`)).json.messages[0]?.content)
  check('only one of before, after or around', 400, (await history(`before=${old.id}&around=${old.id}`)).status)
  // Opening where you'd read up to (0.9.13): since= is a time, and the page is the one around the first message from someone else after it.
  const [{ at: readTo }] = await query(`select to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at from messages where channel_id = $1 and content = 'old 100'`, [general])
  const since = await history(`since=${readTo}&limit=50`)
  check('since a time: the page around the first message after it', [200, 'old 77', 'old 126', true, true],
    [since.status, since.json.messages[0]?.content, since.json.messages[49]?.content, since.json.hasMore, since.json.hasNewer])
  check('…the same page around= gives for that message', (await history(`around=${since.json.messages[24]?.id}&limit=50`)).json.messages.map((m) => m.id), since.json.messages.map((m) => m.id))
  const ownSince = await http(M.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?since=${readTo}&limit=50`)
  check('your own messages aren’t what you left off at', [200, false], [ownSince.status, ownSince.json.messages.some((m) => m.content === 'old 101')])
  const none = await history(`since=${new Date(Date.now() + 60_000).toISOString()}&limit=50`)
  check('nothing after that time: the newest page, as with no cursor', [200, undefined, (await history('limit=50')).json.messages.at(-1)?.id], [none.status, none.json.hasNewer, none.json.messages.at(-1)?.id])
  check('since is a time, and the only cursor', [400, 400], [(await history('since=yesterday')).status, (await history(`since=${readTo}&around=${old.id}`)).status])
  const [{ at: lately }] = await query(`select to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at from (select created_at from messages where channel_id = $1 and parent_id is null and deleted_at is null order by created_at desc, id desc offset 10 limit 1) t`, [general])
  const near = await history(`since=${lately}&limit=50`)
  check('a few after that time: still the newest page, with nothing newer to load', [200, undefined, (await history('limit=50')).json.messages.at(-1)?.id], [near.status, near.json.hasNewer, near.json.messages.at(-1)?.id])
  const outsider = await signUp(P, 'outsider', 'Uma Outsider')
  users.push(outsider)
  check('someone outside the server can’t', 404, (await http(outsider.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?around=${old.id}`)).status)

  // In a DM too.
  const dm = (await http(O.cookie, 'POST', '/api/dms', { userId: M.id })).json.channelId
  await query(`insert into messages (channel_id, author_id, content, created_at)
    select $1, $2, 'dm ' || g, now() - interval '1 day' + (g || ' seconds')::interval from generate_series(1, 120) g`, [dm, M.id])
  const [dmOld] = await query(`select id from messages where channel_id = $1 and content = 'dm 60'`, [dm])
  const dmAround = await http(O.cookie, 'GET', `/api/dms/${dm}/messages?around=${dmOld.id}&limit=20`)
  check('a DM opens around an old message too', [200, 'dm 51', 'dm 70', true, true],
    [dmAround.status, dmAround.json.messages[0]?.content, dmAround.json.messages[19]?.content, dmAround.json.hasMore, dmAround.json.hasNewer])
  const dmAfter = await http(O.cookie, 'GET', `/api/dms/${dm}/messages?after=${dmAround.json.messages[19].id}&limit=100`)
  check('…and catches up', [50, false], [dmAfter.json.messages.length, dmAfter.json.hasNewer])
  check('a message from another conversation is refused', 400, (await history(`around=${dmOld.id}`)).status)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0].slice(0, 160)})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  const [owner] = users
  if (serverId && owner) await http(owner.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of users) await deleteAccount({ ...u, cookie: (await signIn(u.email)).cookie })
  await finish()
}
