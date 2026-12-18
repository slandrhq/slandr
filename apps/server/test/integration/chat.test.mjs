// Chat essentials: unread state and marking read, channel activity events,
// editing and deleting messages, live channel create/update/delete, and the
// /me permissions route.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep, seededRole } from './helpers.mjs'

const P = 'it-chat'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Chat A'), B = await signUp(P, 'b', 'Chat B'), X = await signUp(P, 'x', 'Chat X')
const sockets = []

try {
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Chat Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(A, serverId, B)

  const unreadOf = async (who, channelId = general) =>
    (await http(who.cookie, 'GET', base)).json.channels.find((c) => c.id === channelId)?.unread
  const markRead = (who, channelId = general) => http(who.cookie, 'POST', `${base}/${channelId}/read`)
  const history = async (who) => (await http(who.cookie, 'GET', `${base}/${general}/messages`)).json.messages
  let n = 0
  const send = async (socket, content, channelId = general) =>
    emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID?.() ?? `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` })

  const as = await connect(A), bs = await connect(B)
  sockets.push(as, bs)
  const bEvents = { activity: [], edited: [], deleted: [], created: [], updated: [], removed: [] }
  bs.on('channel:activity', (e) => bEvents.activity.push(e))
  bs.on('message:edited', (e) => bEvents.edited.push(e))
  bs.on('message:deleted', (e) => bEvents.deleted.push(e))
  bs.on('channel:created', (e) => bEvents.created.push(e))
  bs.on('channel:updated', (e) => bEvents.updated.push(e))
  bs.on('channel:deleted', (e) => bEvents.removed.push(e))
  await sleep(300)

  // ------------------------------------------------------------ /me
  // The talking and channel-people ceilings (0.9.18) depend on the machine: their keys are checked, not their numbers.
  const meShape = (me) => ({ ...me, talkingCeiling: typeof me?.talkingCeiling, channelPeopleCeiling: typeof me?.channelPeopleCeiling })
  const ceilings = { talkingCeiling: 'number', channelPeopleCeiling: 'number' }
  check('/me as owner', { isOwner: true, permissions: String(2 ** 35 - 1), rank: null, adminView: null, locks: {}, ...ceilings }, meShape((await http(A.cookie, 'GET', `/api/servers/${serverId}/me`)).json))
  check('/me as member', { isOwner: false, permissions: String(22085847 + 2 ** 27 + 2 ** 28 + 2 ** 31 + 2 ** 34), rank: 0, adminView: null, locks: {}, ...ceilings }, meShape((await http(B.cookie, 'GET', `/api/servers/${serverId}/me`)).json))
  check('/me as outsider', 404, (await http(X.cookie, 'GET', `/api/servers/${serverId}/me`)).status)

  // ------------------------------------------------------------ unread
  check('nothing unread right after joining', false, await unreadOf(B))
  const first = await send(as, 'hello unread')
  check('send', true, first.success)
  await sleep(300)
  check('member: unread after someone posts', true, await unreadOf(B))
  check('author: own message is not unread', false, await unreadOf(A))
  check('activity event reaches the server room', [general], bEvents.activity.map((e) => e.channelId))
  check('activity event carries no content', false, 'content' in (bEvents.activity[0] ?? {}))
  check('mark read', 204, (await markRead(B)).status)
  check('read after marking', false, await unreadOf(B))
  check('marking read again is fine', 204, (await markRead(B)).status)
  check('outsider cannot mark read', 404, (await markRead(X)).status)
  check('mark read through another server path', 404, (await http(B.cookie, 'POST', `/api/servers/${crypto.randomUUID()}/channels/${general}/read`)).status)

  // ------------------------------------------------------------ editing
  check('member joins #chat', true, (await emit(bs, 'channel:join', { channelId: general })).success)
  const msg = `${base}/${general}/messages/${first.messageId}`
  const edited = await http(A.cookie, 'PATCH', msg, { content: 'hello, edited' })
  check('author edits', [200, 'hello, edited', true], [edited.status, edited.json?.message?.content, !!edited.json?.message?.editedAt])
  await sleep(300)
  check('edit is live', [first.messageId], bEvents.edited.map((e) => e.id))
  check('history shows the edit', ['hello, edited', true], (await history(B)).map((m) => [m.content, !!m.editedAt])[0])
  check('an edit does not make it unread', false, await unreadOf(B))
  check('someone else cannot edit', 403, (await http(B.cookie, 'PATCH', msg, { content: 'mine now' })).status)
  check('whitespace-only send refused', false, (await send(as, '    ')).success)
  check('empty edit refused', 400, (await http(A.cookie, 'PATCH', msg, { content: '   ' })).status)
  check('non-uuid message id', 404, (await http(A.cookie, 'PATCH', `${base}/${general}/messages/nope`, { content: 'x' })).status)
  check('outsider cannot edit', 404, (await http(X.cookie, 'PATCH', msg, { content: 'x' })).status)

  // ------------------------------------------------------------ deleting
  // bit: server MANAGE_MESSAGES refused
  check('member cannot delete others', 403, (await http(B.cookie, 'DELETE', msg)).status)
  const roles = (await http(A.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const moderator = seededRole(roles, 'proctor')
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${moderator.id}/members/${B.id}`)
  // bit: server MANAGE_MESSAGES granted
  check('moderator deletes others', 204, (await http(B.cookie, 'DELETE', msg)).status)
  await sleep(300)
  check('delete is live', [first.messageId], bEvents.deleted.map((e) => e.id))
  check('history drops it', 0, (await history(B)).length)
  check('deleting again', 404, (await http(B.cookie, 'DELETE', msg)).status)
  check('editing a deleted message', 404, (await http(A.cookie, 'PATCH', msg, { content: 'back' })).status)

  const own = await send(bs, 'my own')
  check('author deletes own', 204, (await http(B.cookie, 'DELETE', `${base}/${general}/messages/${own.messageId}`)).status)

  // A deleted message doesn't leave the channel unread.
  await markRead(B)
  const gone = await send(as, 'posted then deleted')
  await http(A.cookie, 'DELETE', `${base}/${general}/messages/${gone.messageId}`)
  check('only deleted messages since: not unread', false, await unreadOf(B))

  // ------------------------------------------------------------ channel events
  const made = await http(A.cookie, 'POST', base, { name: 'plans', topic: 'What we build next' })
  await sleep(300)
  check('channel:created is live', ['plans'], bEvents.created.map((e) => e.channel.name))
  const plans = made.json.channel
  check('new channel: nothing unread', false, await unreadOf(B, plans.id))
  await send(as, 'first plan', plans.id)
  await sleep(200)
  check('unread in the other channel', true, await unreadOf(B, plans.id))
  check('general still read', false, await unreadOf(B))
  await http(A.cookie, 'PATCH', `${base}/${plans.id}`, { name: 'roadmap', topic: null })
  await sleep(300)
  check('channel:updated is live', [['roadmap', null]], bEvents.updated.map((e) => [e.channel.name, e.channel.topic]))
  check('member joins the channel', true, (await emit(bs, 'channel:join', { channelId: plans.id })).success)
  await http(A.cookie, 'DELETE', `${base}/${plans.id}`)
  await sleep(300)
  check('channel:deleted is live', [plans.id], bEvents.removed.map((e) => e.channelId))

  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of [A, B, X]) await deleteAccount(u)
}
await finish()
