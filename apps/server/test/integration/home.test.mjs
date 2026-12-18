// 0.9.13, Home as cards: the two lists a card can't read a server at a time.
// The messages that mention you (who, what, where, when) and the threads you
// follow, across all your servers, each in one request.
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, connect, emit, sleep } from './helpers.mjs'

const P = 'it-hm'
await cleanupLeftovers(P)
const users = []
const sockets = []
const servers = []
const say = async (socket, channelId, content, parentId) => {
  await emit(socket, 'channel:join', { channelId })
  const sent = await emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...(parentId && { parentId }) })
  await sleep(80) // one after another, so "newest first" has an order to keep
  return sent.messageId
}
const keys = (o) => Object.keys(o ?? {}).sort()
const READ_HISTORY = 1n << 2n
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/

try {
  const T = await signUp(P, 'theo', 'Theo Marsh'), M = await signUp(P, 'mara', 'Mara Lindqvist'), N = await signUp(P, 'priya', 'Priya Nair'), X = await signUp(P, 'sam', 'Sam Ortiz')
  users.push(T, M, N, X)
  const make = async (owner, name) => { const c = (await http(owner.cookie, 'POST', '/api/servers', { name })).json; servers.push([owner, c.server.id]); return { id: c.server.id, general: c.defaultChannelId, base: `/api/servers/${c.server.id}/channels` } }
  const workshop = await make(M, 'Workshop'), maple = await make(N, 'Maple Grove')
  await joinByInvite(M, workshop.id, T)
  await joinByInvite(N, maple.id, T, M)
  const tS = await connect(T), mS = await connect(M), nS = await connect(N)
  sockets.push(tS, mS, nS)
  const chat = (await http(T.cookie, 'GET', workshop.base)).json.channels.find((c) => c.id === workshop.general).name
  const mentions = async (u, q = '') => (await http(u.cookie, 'GET', `/api/users/me/mentions${q}`)).json
  const threads = async (u, q = '') => (await http(u.cookie, 'GET', `/api/users/me/threads${q}`)).json
  const counted = async (u) => (await http(u.cookie, 'GET', '/api/servers')).json.servers.reduce((n, s) => n + (s.mentions ?? 0), 0)
  // The list, its total and the server list's count, which one piece of SQL answers: the same in every state.
  const agree = async (name, ids, u = T) => { const l = await mentions(u); check(name, [ids, ids.length, ids.length], [l.mentions.map((m) => m.messageId), l.total, await counted(u)]) }

  // ------------------------------------------------------------ who may ask, and how much
  check('signed out: neither list', [401, 401], [(await http(null, 'GET', '/api/users/me/mentions')).status, (await http(null, 'GET', '/api/users/me/threads')).status])
  check('nothing yet', [{ mentions: [], total: 0 }, { threads: [], total: 0, unread: 0 }], [await mentions(T), await threads(T)])
  check('limit: 1 to 50', [400, 400, 400, 200, 200], [
    (await http(T.cookie, 'GET', '/api/users/me/mentions?limit=0')).status, (await http(T.cookie, 'GET', '/api/users/me/mentions?limit=51')).status,
    (await http(T.cookie, 'GET', '/api/users/me/threads?limit=some')).status, (await http(T.cookie, 'GET', '/api/users/me/mentions?limit=50')).status,
    (await http(T.cookie, 'GET', '/api/users/me/threads?limit=1')).status,
  ])
  check('…and a whole number', [400, 400, 400, 400], [
    (await http(T.cookie, 'GET', '/api/users/me/mentions?limit=1.5')).status, (await http(T.cookie, 'GET', '/api/users/me/mentions?limit=')).status,
    (await http(T.cookie, 'GET', '/api/users/me/threads?limit=-3')).status, (await http(T.cookie, 'GET', '/api/users/me/threads?limit=51')).status,
  ])
  check('nobody can ask for someone else’s', [404, 404], [(await http(N.cookie, 'GET', `/api/users/${T.id}/mentions`)).status, (await http(N.cookie, 'GET', `/api/users/${T.id}/threads`)).status])

  // ------------------------------------------------------------ the world: Theo's own posts first, then everyone else's
  const tables = await say(nS, maple.general, 'Seed swap: who brings tables?')
  await say(tS, maple.general, 'I have two.', tables)
  const party = await say(tS, workshop.general, 'Saturday work party: who is in? We are building the lumber rack.')
  await say(tS, workshop.general, `<@${T.id}> note to self: sharpen the chisels`)
  await http(T.cookie, 'POST', `${workshop.base}/${workshop.general}/read`)
  await http(T.cookie, 'POST', `${maple.base}/${maple.general}/read`)
  check('mentioning yourself is not a mention', [{ mentions: [], total: 0 }, 0], [await mentions(T), await counted(T)])

  const drill = await say(mS, workshop.general, `<@${T.id}> bring the second **drill**?`)
  await say(mS, workshop.general, `<@${T.id}> I am in. I can bring the long clamps.`, party)
  await say(mS, workshop.general, 'After ten, though.', party)
  const shift = await say(nS, maple.general, `<@${T.id}> can you take the Saturday shift at the seed swap?`)
  const hall = await say(nS, maple.general, '<!everyone> the hall is booked from nine on Saturday.')
  await say(mS, maple.general, '<!everyone> see you all there') // Mara can't mention everyone there: sent as plain text
  await sleep(300)

  // ------------------------------------------------------------ mentions
  const list = await mentions(T)
  check('the messages that mention you, newest first', [3, [hall, shift, drill]], [list.total, list.mentions.map((m) => m.messageId)])
  check('what a mention carries', [['author', 'channelId', 'channelName', 'createdAt', 'messageId', 'preview', 'serverId', 'serverName'], ['id', 'image', 'name']], [keys(list.mentions[0]), keys(list.mentions[0]?.author)])
  check('who, what and where', [M.id, 'Mara Lindqvist', '@Theo Marsh bring the second drill?', workshop.id, 'Workshop', workshop.general, chat],
    (({ author, preview, serverId, serverName, channelId, channelName }) => [author?.id, author?.name, preview, serverId, serverName, channelId, channelName])(list.mentions[2] ?? {}))
  check('when', [true, true], [ISO.test(list.mentions[0]?.createdAt), Math.abs(Date.now() - new Date(list.mentions[0]?.createdAt).getTime()) < 60_000])
  check('@everyone from someone who may', [maple.id, 'Priya Nair', '@everyone the hall is booked from nine on Saturday.'], [list.mentions[0]?.serverId, list.mentions[0]?.author?.name, list.mentions[0]?.preview])
  check('exactly the ones the server list counts', [3, 3], [list.total, await counted(T)])
  check('a limit shortens the list, not the total', [1, [hall], 3], (({ mentions: m, total }) => [m.length, m.map((x) => x.messageId), total])(await mentions(T, '?limit=1')))
  check('a mention in a thread reply is the thread’s news, not a mention', false, list.mentions.some((m) => m.preview.includes('long clamps')))
  check('someone in no server', { mentions: [], total: 0 }, await mentions(X))
  check('your mentions are yours alone', 0, (await mentions(N)).total)

  await http(T.cookie, 'PUT', `/api/users/me/notifications/${maple.id}`, { ignoreEveryone: true })
  check('ignoring @everyone there', [2, [shift, drill], 2], [(await mentions(T)).total, (await mentions(T)).mentions.map((m) => m.messageId), await counted(T)])
  await http(T.cookie, 'PUT', `/api/users/me/notifications/${maple.id}`, { ignoreEveryone: false })

  // A channel you can't see
  const staff = (await http(M.cookie, 'POST', workshop.base, { name: 'staff', type: 'text' })).json.channel.id
  await http(M.cookie, 'PATCH', `${workshop.base}/${staff}`, { isPrivate: true })
  await say(mS, staff, `<@${T.id}> you can't read this`)
  await sleep(200)
  check('not from a channel you can’t see', [3, 3], [(await mentions(T)).total, await counted(T)])

  await http(T.cookie, 'POST', `${maple.base}/${maple.general}/read`)
  check('read the channel and they’re gone', [1, [drill], 1], [(await mentions(T)).total, (await mentions(T)).mentions.map((m) => m.messageId), await counted(T)])

  // ------------------------------------------------------------ threads you follow
  let mine = await threads(T)
  check('every thread you follow, those with news first', [2, 1, [party, tables]], [mine.total, mine.unread, mine.threads.map((t) => t.parentId)])
  check('what a thread carries', ['channelId', 'channelName', 'lastReplier', 'lastReplyAt', 'newReplies', 'pageId', 'parentId', 'preview', 'replyCount', 'serverId', 'serverName', 'starter', 'unread', 'why'], keys(mine.threads[0]))
  check('one with news', ['Workshop', workshop.id, chat, 'Saturday work party: who is in? We are building the lumber rack.', 2, 'Mara Lindqvist', true, 2, 'started'],
    (({ serverName, serverId, channelName, preview, replyCount, lastReplier, unread, newReplies, why }) => [serverName, serverId, channelName, preview, replyCount, lastReplier, unread, newReplies, why])(mine.threads[0] ?? {}))
  check('one without', ['Maple Grove', 'Seed swap: who brings tables?', 1, 'Theo Marsh', false, 0, 'replied'],
    (({ serverName, preview, replyCount, lastReplier, unread, newReplies, why }) => [serverName, preview, replyCount, lastReplier, unread, newReplies, why])(mine.threads[1] ?? {}))
  const own = (await http(T.cookie, 'GET', `/api/servers/${workshop.id}/threads`)).json.threads
  check('a server’s own list keeps its shape', ['channelId', 'channelName', 'lastReplier', 'lastReplyAt', 'pageId', 'parentId', 'preview', 'replyCount', 'starter', 'unread', 'why'], keys(own[0]))
  check('when the last reply came, in both lists', [true, true, true], [ISO.test(mine.threads[0]?.lastReplyAt), ISO.test(own[0]?.lastReplyAt), Math.abs(Date.now() - new Date(mine.threads[0]?.lastReplyAt).getTime()) < 60_000])

  await say(nS, maple.general, 'Bring both.', tables)
  await sleep(200)
  mine = await threads(T)
  check('both with news: the latest reply first', [2, 2, [tables, party]], [mine.total, mine.unread, mine.threads.map((t) => t.parentId)])
  check('a limit shortens the list, not the counts', [[tables], 2, 2], (({ threads: t, total, unread }) => [t.map((x) => x.parentId), total, unread])(await threads(T, '?limit=1')))

  check('read one', 204, (await http(T.cookie, 'POST', `${workshop.base}/${workshop.general}/messages/${party}/thread/read`)).status)
  mine = await threads(T)
  check('…and it has no news', [1, [false, 0]], [mine.unread, (({ unread, newReplies }) => [unread, newReplies])(mine.threads.find((t) => t.parentId === party) ?? {})])
  await http(T.cookie, 'PUT', `${maple.base}/${maple.general}/messages/${tables}/thread/follow`, { following: false })
  mine = await threads(T)
  check('unfollow one and it’s gone', [1, 0, [party]], [mine.total, mine.unread, mine.threads.map((t) => t.parentId)])
  check('someone in no server', { threads: [], total: 0, unread: 0 }, await threads(X))
  check('your threads are yours alone', false, (await threads(N)).threads.some((t) => t.parentId === party))

  // ------------------------------------------------------------ what becomes of a message afterwards
  await agree('as things stand', [drill])
  const key = await say(nS, maple.general, 'Who has the hall key?')
  await agree('a message that mentions nobody', [drill])
  await http(N.cookie, 'PATCH', `${maple.base}/${maple.general}/messages/${key}`, { content: `<@${T.id}> do you have the hall key?` })
  await agree('edited to mention you', [key, drill])
  await http(N.cookie, 'DELETE', `${maple.base}/${maple.general}/messages/${key}`)
  await agree('deleted', [drill])

  // Held for a moderator (0.9.12): a mention once it's posted, not before
  await http(N.cookie, 'PATCH', `/api/servers/${maple.id}/safety`, { spamLimits: false })
  await http(N.cookie, 'POST', `/api/servers/${maple.id}/filters`, { name: 'Giveaways', words: ['free nitro'], action: 'hold' })
  const waiting = await emit(mS, 'message:send', { channelId: maple.general, content: `<@${T.id}> free nitro at the swap`, nonce: crypto.randomUUID() })
  check('a message is held', [true, undefined], [!!waiting.held?.id, waiting.messageId])
  await agree('held: not a mention yet', [drill])
  const posted = (await http(N.cookie, 'POST', `/api/servers/${maple.id}/held/${waiting.held?.id}/post`)).json?.messageId
  await agree('posted by a moderator', [posted, drill])

  // One of your roles, unless you ignore those there
  const crew = (await http(N.cookie, 'POST', `/api/servers/${maple.id}/roles`, { name: 'Swap crew', color: '#8a4b2d' })).json.role
  await http(N.cookie, 'PUT', `/api/servers/${maple.id}/roles/${crew.id}/members/${T.id}`)
  const call = await say(nS, maple.general, `<@&${crew.id}> tables at eight`)
  await agree('one of your roles', [call, posted, drill])
  check('…named', '@Swap crew tables at eight', (await mentions(T)).mentions[0]?.preview)
  await http(T.cookie, 'PUT', `/api/users/me/notifications/${maple.id}`, { ignoreRoles: true })
  await agree('ignoring role mentions there', [posted, drill])
  await http(T.cookie, 'PUT', `/api/users/me/notifications/${maple.id}`, { ignoreRoles: false })

  // Someone you blocked: nobody hears from them (2.10), so their mention is no count on
  // the server list and no row here (mentionsYouSql). Their message is still news there.
  const workshopSays = async () => (({ unread, mentions: n }) => [unread, n])((await http(T.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === workshop.id) ?? {})
  check('before blocking: Workshop has news and a mention', [true, 1], await workshopSays())
  check('blocking', 204, (await http(T.cookie, 'PUT', `/api/friends/blocks/${M.id}`)).status)
  await agree('from someone you blocked: left out, of the list and the count', [call])
  check('…their message is still news in its server, without the mention', [true, 0], await workshopSays())
  check('unblocking', 204, (await http(T.cookie, 'DELETE', `/api/friends/blocks/${M.id}`)).status)
  await agree('unblocked: theirs are back', [call, posted, drill])
  // The other way round changes nothing for you: it is your block that quiets them.
  await http(M.cookie, 'PUT', `/api/friends/blocks/${T.id}`)
  await agree('someone who blocked you: theirs stay', [call, posted, drill])
  await http(M.cookie, 'DELETE', `/api/friends/blocks/${T.id}`)

  await http(M.cookie, 'PUT', `/api/servers/${workshop.id}/profiles/me`, { nickname: 'Mara the Joiner' })
  check('who, by the name they go by there', ['Mara the Joiner', 'Mara Lindqvist'],
    (({ mentions: m }) => [m.find((x) => x.messageId === drill)?.author?.name, m.find((x) => x.messageId === posted)?.author?.name])(await mentions(T)))

  // ------------------------------------------------------------ channels that close to you
  const shed = (await http(M.cookie, 'POST', workshop.base, { name: 'shed', type: 'text' })).json.channel.id
  const rack = await say(tS, shed, 'Where does the lumber rack go?')
  await say(mS, shed, 'Along the north wall.', rack)
  const saw = await say(mS, shed, `<@${T.id}> the saw is back`)
  const follows = async (parentId) => (await threads(T)).threads.some((t) => t.parentId === parentId)
  await agree('a mention in another channel', [saw, call, posted, drill])
  check('…and a thread there', true, await follows(rack))
  // You can see it but not read its history: the mention still counts, without its words; the thread is not listed.
  const everyone = (await http(M.cookie, 'GET', `/api/servers/${workshop.id}/roles`)).json.roles.find((r) => r.isEveryone)
  await http(M.cookie, 'PUT', `${workshop.base}/${shed}/permissions/role/${everyone.id}`, { allow: '0', deny: String(READ_HISTORY) })
  await agree('a channel whose history you can’t read: counted still', [saw, call, posted, drill])
  // bit: server READ_HISTORY refused
  check('…who and where, not what', ['', 'Mara the Joiner', 'shed'], (({ preview, author, channelName }) => [preview, author?.name, channelName])((await mentions(T)).mentions[0] ?? {}))
  check('…and its thread is not listed', false, await follows(rack))
  await http(M.cookie, 'PUT', `${workshop.base}/${shed}/permissions/role/${everyone.id}`, { allow: '0', deny: '0' })
  // bit: server READ_HISTORY granted
  check('readable again', ['@Theo Marsh the saw is back', true], [(await mentions(T)).mentions[0]?.preview, await follows(rack)])
  await http(M.cookie, 'PATCH', `${workshop.base}/${shed}`, { isPrivate: true })
  await agree('a channel made private: its mention is gone', [call, posted, drill])
  check('…and its thread', false, await follows(rack))
  await http(M.cookie, 'PATCH', `${workshop.base}/${shed}`, { isPrivate: false })
  await agree('open again', [saw, call, posted, drill])
  check('…with its thread', true, await follows(rack))

  // ------------------------------------------------------------ a server you leave
  await http(T.cookie, 'PUT', `${maple.base}/${maple.general}/messages/${tables}/thread/follow`, { following: true })
  check('following a thread there again', true, await follows(tables))
  await http(T.cookie, 'DELETE', `/api/servers/${maple.id}/leave`)
  await agree('a server you left: its mentions are gone', [saw, drill])
  check('…and its threads', [false, [workshop.id]], [await follows(tables), [...new Set((await threads(T)).threads.map((t) => t.serverId))]])
  await agree('…and whoever stays keeps theirs', [], N)

  await http(T.cookie, 'DELETE', `${workshop.base}/${workshop.general}/messages/${party}`)
  check('a thread whose first message was deleted stays, without its words', ['', 2], (({ preview, replyCount }) => [preview, replyCount])((await threads(T)).threads.find((t) => t.parentId === party) ?? {}))
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of users) await deleteAccount(u)
}
await finish()
