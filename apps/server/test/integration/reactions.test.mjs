// Reactions (3.17): adding, taking away, counts and "me" in history, who
// reacted, live events, the rules (Add reactions for a new emoji, one emoji, a
// limit per message), private channels and direct messages.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep } from './helpers.mjs'

const P = 'it-react'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'React Owner'), A = await signUp(P, 'a', 'React Alice'), B = await signUp(P, 'b', 'React Bob')
const X = await signUp(P, 'x', 'React Outsider')
const sockets = []
const url = (id, e) => `/api/messages/${id}/reactions/${encodeURIComponent(e)}`
let serverId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'React Server' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, A, B)
  const os = await connect(O); sockets.push(os)
  await emit(os, 'channel:join', { channelId: general })
  const sent = await emit(os, 'message:send', { channelId: general, content: 'react to me', nonce: crypto.randomUUID() })
  const msgId = sent?.message?.id ?? (await query(`select id from messages where channel_id = $1 order by created_at desc limit 1`, [general]))[0].id

  const bs = await connect(B); sockets.push(bs)
  await emit(bs, 'channel:join', { channelId: general })
  const heard = []
  bs.on('message:reaction', (e) => heard.push(e))

  // ------------------------------------------------------------ adding
  check('react', 204, (await http(A.cookie, 'PUT', url(msgId, '👍'))).status)
  check('again is a no-op', 204, (await http(A.cookie, 'PUT', url(msgId, '👍'))).status)
  check('someone else, the same emoji (spelled with a presentation selector: still the same)', 204, (await http(B.cookie, 'PUT', url(msgId, '👍\ufe0f'))).status)
  check('a flag and a skin tone count as one emoji', [204, 204], [(await http(A.cookie, 'PUT', url(msgId, '🇯🇵'))).status, (await http(A.cookie, 'PUT', url(msgId, '👍🏽'))).status])
  await sleep(300)
  check('the channel hears each change once, with the count', [['👍', 1, true], ['👍', 2, true]], heard.filter((e) => e.emoji === '👍').map((e) => [e.emoji, e.count, e.added]))
  check('…and who', A.id, heard[0]?.userId)

  const history = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages
  const mine = history.find((m) => m.id === msgId)?.reactions
  check('history has each reaction with its count and whether it’s yours', [{ emoji: '👍', count: 2, me: true }, { emoji: '🇯🇵', count: 1, me: true }, { emoji: '👍🏽', count: 1, me: true }], mine)
  const theirs = (await http(O.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages.find((m) => m.id === msgId)?.reactions
  check('…and not yours to someone who didn’t react', [false, false, false], theirs?.map((r) => r.me))
  const who = (await http(O.cookie, 'GET', url(msgId, '👍'))).json.people
  check('who reacted, first first', ['React Alice', 'React Bob'], who?.map((p) => p.name))

  // ------------------------------------------------------------ taking away
  check('take yours away', 204, (await http(A.cookie, 'DELETE', url(msgId, '👍'))).status)
  check('…only yours', [{ emoji: '👍', count: 1, me: true }], (await http(B.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages.find((m) => m.id === msgId)?.reactions.filter((r) => r.emoji === '👍'))
  await sleep(200)
  check('the channel hears it', [false, 1], [heard.at(-1)?.added, heard.at(-1)?.count])

  // ------------------------------------------------------------ the rules
  check('not an emoji', [400, 400, 400], [(await http(A.cookie, 'PUT', url(msgId, 'lol'))).status, (await http(A.cookie, 'PUT', url(msgId, '👍👍'))).status, (await http(A.cookie, 'PUT', url(msgId, '<b>'))).status])
  check('someone outside the server', 404, (await http(X.cookie, 'PUT', url(msgId, '👍'))).status)
  check('…can’t see who reacted either', 404, (await http(X.cookie, 'GET', url(msgId, '👍'))).status)
  check('an unknown message', [404, 404], [(await http(A.cookie, 'PUT', url(crypto.randomUUID(), '👍'))).status, (await http(A.cookie, 'PUT', url('nope', '👍'))).status])
  // Without Send messages (the @everyone role loses it): no reacting.
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const everyone = roles.find((r) => r.isDefault || r.name === '@everyone')
  const before = everyone.permissions
  // Add reactions (0.9.11; reacting took Send messages before): without it a new emoji is refused, one already on the message isn't.
  const REACT = 1 << 27 // Permissions.ADD_REACTIONS
  await query(`update roles set permissions = permissions & ~($1::bigint) where id = $2`, [REACT, everyone.id])
  const noSend = await http(B.cookie, 'PUT', url(msgId, '🎉'))
  const onto = await http(B.cookie, 'PUT', url(msgId, '👍'))
  await query(`update roles set permissions = $1 where id = $2`, [before, everyone.id])
  check('without Add reactions you can’t put a new emoji on a message', 403, noSend.status)
  check('…but can add to one that’s there', 204, onto.status)
  // At most 20 different emoji.
  const many = ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗']
  for (const e of many) await http(O.cookie, 'PUT', url(msgId, e))
  const kinds = Number((await query(`select count(distinct emoji) from message_reactions where message_id = $1`, [msgId]))[0].count)
  const over = await http(O.cookie, 'PUT', url(msgId, '🥲'))
  check('at most 20 different emoji on a message', [20, 409], [kinds, over.status])
  // (0.10.0 react-toast: marked, so the app shows these words for it)
  check('…refused TOO_MANY_KINDS, in its own words', ['TOO_MANY_KINDS', 'A message can have 20 different reactions at most.'], [over.json?.code, over.json?.message])
  check('…but more of one already there is fine', 204, (await http(O.cookie, 'PUT', url(msgId, '🇯🇵'))).status)

  // ------------------------------------------------------------ deleted messages
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/messages/${msgId}`)
  check('a deleted message takes no reactions', 404, (await http(A.cookie, 'PUT', url(msgId, '👍'))).status)

  // ------------------------------------------------------------ private channels
  const priv = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'secret', isPrivate: true })).json.channel
  await emit(os, 'channel:join', { channelId: priv.id })
  const secret = await emit(os, 'message:send', { channelId: priv.id, content: 'hush', nonce: crypto.randomUUID() })
  const secretId = secret?.message?.id ?? (await query(`select id from messages where channel_id = $1 limit 1`, [priv.id]))[0].id
  check('a private channel you’re not in: as if it weren’t there', [404, 404], [(await http(A.cookie, 'PUT', url(secretId, '👍'))).status, (await http(A.cookie, 'GET', url(secretId, '👍'))).status])

  // ------------------------------------------------------------ direct messages
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: B.id })).json.channelId
  const as = await connect(A); sockets.push(as)
  await emit(as, 'channel:join', { channelId: dm })
  const dmMsg = await emit(as, 'message:send', { channelId: dm, content: 'hi Bob', nonce: crypto.randomUUID() })
  const dmId = dmMsg?.message?.id ?? (await query(`select id from messages where channel_id = $1 limit 1`, [dm]))[0].id
  check('react in a direct message', 204, (await http(B.cookie, 'PUT', url(dmId, '❤️'))).status)
  check('…shown in its history', [{ emoji: '❤️', count: 1, me: false }], (await http(A.cookie, 'GET', `/api/dms/${dm}/messages`)).json.messages.find((m) => m.id === dmId)?.reactions)
  check('…and nobody else can react there', 404, (await http(O.cookie, 'PUT', url(dmId, '❤️'))).status)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, A, B, X]) await deleteAccount(u)
}
await finish()
