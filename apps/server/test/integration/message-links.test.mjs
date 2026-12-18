// 0.9.2: message links. Copy link (0.7.4) gives a message's address,
// /channels/<server>/<channel>?message=<id> or /dms/<channel>?message=<id>;
// opening one asks for the history around the message. What that says to
// someone who can't see the message must be the same whether or not it
// exists, so a link never reveals a channel, a conversation or a message.
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, emit, joinByInvite, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-links'
await cleanupLeftovers(P)
const users = []
const sockets = []
const NOWHERE = '0199a1c2-0000-7000-8000-000000000000'

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  const X = await signUp(P, 'x', 'Xan Outsider', { host: false })
  users.push(A, C, X)
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Link Land' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)
  const hush = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hush', type: 'text', isPrivate: true })).json.channel.id
  const as = await connect(A)
  sockets.push(as)
  const say = async (channelId, content) => {
    await emit(as, 'channel:join', { channelId })
    return (await emit(as, 'message:send', { channelId, content, nonce: crypto.randomUUID() })).messageId
  }
  const open = (who, channelId, messageId, server = serverId) => http(who?.cookie ?? null, 'GET', `/api/servers/${server}/channels/${channelId}/messages?limit=50&around=${messageId}`)
  const inGeneral = await say(general, 'The linked one')
  const inHush = await say(hush, 'A private one')

  // ------------------------------------------------------------ who can see it
  const mine = await open(C, general, inGeneral)
  check('a member opens a linked message in place', [200, true], [mine.status, mine.json.messages?.some((m) => m.id === inGeneral)])
  check('the Master opens one in a private channel', true, (await open(A, hush, inHush)).json.messages?.some((m) => m.id === inHush))

  // ------------------------------------------------------------ who can't: the same answer, real or not
  const same = async (who, real, fake) => {
    const [r, f] = [await real(who), await fake(who)]
    return [r.status, f.status, JSON.stringify(r.json) === JSON.stringify(f.json)]
  }
  check('a member who can\'t see the private channel: as if it weren\'t there', [404, 404, true],
    await same(C, (w) => open(w, hush, inHush), (w) => open(w, NOWHERE, NOWHERE)))
  check('someone outside the server: the same for a real message as for none', [404, 404, true],
    await same(X, (w) => open(w, general, inGeneral), (w) => open(w, NOWHERE, NOWHERE, NOWHERE)))
  check('signed out: nothing either way', [401, 401, true],
    await same(null, (w) => open(w, general, inGeneral), (w) => open(w, NOWHERE, NOWHERE, NOWHERE)))
  const cross = await open(C, general, inHush)
  check('a private message\'s id under a channel they can see gives nothing of it', [false, false],
    [JSON.stringify(cross.json).includes('A private one'), (cross.json.messages ?? []).some((m) => m.id === inHush)])
  check('…and reads the same as an id that doesn\'t exist', true,
    await open(C, general, NOWHERE).then((none) => none.status === cross.status && JSON.stringify(none.json) === JSON.stringify(cross.json)))

  // ------------------------------------------------------------ direct messages
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: C.id })).json
  const dmId = dm.channel?.id ?? dm.channelId ?? dm.id
  const inDm = await say(dmId, 'Between two')
  const openDm = (who, channelId, messageId) => http(who?.cookie ?? null, 'GET', `/api/dms/${channelId}/messages?limit=50&around=${messageId}`)
  check('one of the two opens a linked DM message', true, (await openDm(C, dmId, inDm)).json.messages?.some((m) => m.id === inDm))
  check('anyone else: the same for a real conversation as for none', [404, 404, true],
    await same(X, (w) => openDm(w, dmId, inDm), (w) => openDm(w, NOWHERE, NOWHERE)))
  check('signed out', 401, (await fetch(`${BASE}/api/dms/${dmId}/messages?around=${inDm}`, { headers: { Origin: ORIGIN } })).status)
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await finish()
}
