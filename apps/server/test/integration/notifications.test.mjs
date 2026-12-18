// Mentions (3.3) and notifications (5.6): mentions stored as <@id> and
// resolved to names only for server members; the "@" channel flag; per-server
// levels (all, mentions, nothing) deciding who gets a notification; the
// account's desktop, sound and digest switches.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep } from './helpers.mjs'

const P = 'it-notif'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Notif A'), B = await signUp(P, 'b', 'Notif B'), C = await signUp(P, 'c', 'Notif C')
const X = await signUp(P, 'x', 'Notif Outsider'), G = await signUp(P, 'g', 'Notif Gone')
const sockets = []

try {
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Notif Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, B, C, G)

  const as = await connect(A), bs = await connect(B), cs = await connect(C)
  sockets.push(as, bs, cs)
  const got = { A: [], B: [], C: [] }
  as.on('notification', (n) => got.A.push(n))
  bs.on('notification', (n) => got.B.push(n))
  cs.on('notification', (n) => got.C.push(n))
  await emit(as, 'channel:join', { channelId: general })
  const newMessages = []
  as.on('message:new', (m) => newMessages.push(m))
  await sleep(200)
  const send = async (content) => { const r = await emit(as, 'message:send', { channelId: general, content, nonce: crypto.randomUUID() }); await sleep(400); return r }
  const reset = () => { got.A.length = 0; got.B.length = 0; got.C.length = 0 }

  // ------------------------------------------------------------ levels
  check('default level is mentions', { [serverId]: 'mentions' }, (await http(C.cookie, 'GET', '/api/users/me/notifications')).json.levels)
  await send('quiet by default')
  check('default: nobody is told about a plain message', [0, 0, 0], [got.A.length, got.B.length, got.C.length])

  check('B chooses all', 200, (await http(B.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'all' })).status)
  await send('hello everyone')
  check('all: told about everything', [1, 0], [got.B.length, got.C.length])
  check('notification carries where and who', ['Notif Server', 'chat', 'Notif A', 'hello everyone', false],
    [got.B[0]?.serverName, got.B[0]?.channelName, got.B[0]?.author?.name, got.B[0]?.preview, got.B[0]?.mentionsYou])

  reset()
  await send('just chatting')
  check('mentions level: not told about plain messages', [1, 0], [got.B.length, got.C.length])
  reset()
  await send(`hey <@${C.id}>, look`)
  check('mentions level: told when mentioned', [1, true, 'hey @Notif C, look'], [got.C.length, got.C[0]?.mentionsYou, got.C[0]?.preview])
  check('others see it as a plain message', false, got.B[0]?.mentionsYou)

  reset()
  await http(B.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'nothing' })
  await send(`<@${B.id}> are you there?`)
  check('nothing level: not even mentions', 0, got.B.length)
  check('unknown level refused', 400, (await http(B.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'loud' })).status)
  check('not your server', 404, (await http(X.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'all' })).status)

  // ------------------------------------------------------------ mentions resolved
  check('message:new carries mentions', [{ id: B.id, name: 'Notif B', deleted: false }], newMessages.at(-1)?.mentions)
  await send(`asking <@${X.id}> who isn't here`)
  await deleteAccount(G)
  await send(`and <@${G.id}> who left for good`)
  const history = (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages
  const find = (text) => history.find((m) => m.content.includes(text))?.mentions
  check('a member is named', [{ id: C.id, name: 'Notif C', deleted: false }], find('hey <@'))
  check("a non-member isn't named (no probing names by id)", [{ id: X.id, name: null, deleted: false }], find('asking'))
  check('a deleted account is marked deleted', [{ id: G.id, name: null, deleted: true }], find('left for good'))

  // ------------------------------------------------------------ the "@" flag
  const channelOf = async (who) => (await http(who.cookie, 'GET', `/api/servers/${serverId}/channels`)).json.channels.find((c) => c.id === general)
  check('mentioned since last read', [true, true], [(await channelOf(C)).unread, (await channelOf(C)).mentioned])
  // Someone you blocked (0.9.13): no "@" from them, as the server list and Home count none; their message is still unread there.
  await http(C.cookie, 'PUT', `/api/friends/blocks/${A.id}`)
  check('from someone you blocked: unread, but no "@"', [true, false], [(await channelOf(C)).unread, (await channelOf(C)).mentioned])
  await http(C.cookie, 'DELETE', `/api/friends/blocks/${A.id}`)
  check('unblocked: the "@" is back', [true, true], [(await channelOf(C)).unread, (await channelOf(C)).mentioned])
  await http(C.cookie, 'POST', `/api/servers/${serverId}/channels/${general}/read`)
  check('reading clears it', [false, false], [(await channelOf(C)).unread, (await channelOf(C)).mentioned])

  // ------------------------------------------------------------ account switches
  const fresh = (await http(B.cookie, 'GET', '/api/auth/me')).json.user
  check('desktop notifications and the sound start on', [true, true], [fresh.notifyDesktop, fresh.notifySound])
  check('switches saved', 200, (await http(C.cookie, 'POST', '/api/auth/update-user', { notifyDesktop: false, notifySound: true })).status)
  let me = (await http(C.cookie, 'GET', '/api/auth/me')).json.user
  check('in the session', [false, true], [me.notifyDesktop, me.notifySound])
  await http(C.cookie, 'POST', '/api/auth/update-user', { notifySound: false })
  me = (await http(C.cookie, 'GET', '/api/auth/me')).json.user
  check('…and one at a time', [false, false], [me.notifyDesktop, me.notifySound])
  // The note that offers to turn them on is shown once: the account remembers it was (a one-time hint).
  check('the offer is marked on the account', [200, true], await http(C.cookie, 'POST', '/api/users/me/tips', { tip: 'notifications' }).then((r) => [r.status, r.json?.tipsSeen.split(',').includes('notifications')]))

  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of [A, B, C, X]) await deleteAccount(u)
}
await finish()
