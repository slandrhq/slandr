// Threads (3.2): replies hang off a top-level message and stay out of the
// channel's history, activity and unread; the thread's participants (the
// starter and repliers) get its replies as notifications and an unseen dot;
// mentions in replies notify as usual; a deleted parent with replies stays
// as a placeholder.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep } from './helpers.mjs'

const P = 'it-threads'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Otto Owner'), A = await signUp(P, 'a', 'Ada Starter'), B = await signUp(P, 'b', 'Bea Replier'), X = await signUp(P, 'x', 'Xan Outside')
const users = [O, A, B, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Thread Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, A, B)
  const other = (await http(O.cookie, 'POST', base, { name: 'other' })).json.channel
  // Otto hears everything in the channel; the others the default (Mentions).
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'all' })

  const [oS, aS, bS] = [await connect(O), await connect(A), await connect(B)]
  sockets.push(oS, aS, bS)
  for (const s of sockets) await emit(s, 'channel:join', { channelId: general })
  const seen = { oActivity: [], oThread: [], notes: { O: [], A: [], B: [] } }
  oS.on('channel:activity', (a) => seen.oActivity.push(a.messageId))
  oS.on('thread:updated', (t) => seen.oThread.push(t))
  oS.on('notification', (n) => seen.notes.O.push(n))
  aS.on('notification', (n) => seen.notes.A.push(n))
  bS.on('notification', (n) => seen.notes.B.push(n))
  const send = (s, content, parentId, channelId = general) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...(parentId && { parentId }) })
  const history = async (who) => (await http(who.cookie, 'GET', `${base}/${general}/messages`)).json.messages

  const parent = await send(aS, 'Can someone take the Thursday walkthrough?')
  await sleep(200)
  await http(O.cookie, 'POST', `${base}/${general}/read`)
  seen.oActivity.length = 0; seen.notes.O.length = 0

  // ------------------------------------------------------------ replying
  const reply = await send(bS, 'I can take it.', parent.messageId)
  await sleep(400)
  check('reply', true, reply.success)
  check('it reaches the channel room, marked as a reply', parent.messageId, oS.received.messages.find((m) => m.id === reply.messageId)?.parentId)
  check('but no channel activity', false, seen.oActivity.includes(reply.messageId))
  check('the thread is announced', [1, [A.id, B.id].sort()], [seen.oThread.at(-1)?.replyCount, [...(seen.oThread.at(-1)?.participantIds ?? [])].sort()])
  check('the channel stays read', false, (await http(O.cookie, 'GET', base)).json.channels.find((c) => c.id === general).unread)
  const top = await history(O)
  check('history keeps replies out, with a count', [false, 1], [top.some((m) => m.id === reply.messageId), top.find((m) => m.id === parent.messageId)?.replyCount])

  // ------------------------------------------------------------ unseen and notifications
  check('the starter hears about it', [1, parent.messageId], [seen.notes.A.length, seen.notes.A[0]?.parentId])
  check('non-participants do not, even on All', 0, seen.notes.O.length)
  const unseen = async (who) => (await history(who)).find((m) => m.id === parent.messageId)?.threadUnread
  check('unseen: the starter yes, the replier no, others no', [true, false, false], [await unseen(A), await unseen(B), await unseen(O)])
  const thread = (await http(A.cookie, 'GET', `${base}/${general}/messages/${parent.messageId}/thread`)).json
  check('the thread', ['Can someone take the Thursday walkthrough?', ['I can take it.']], [thread.parent.content, thread.replies.map((r) => r.content)])
  check('read it', 204, (await http(A.cookie, 'POST', `${base}/${general}/messages/${parent.messageId}/thread/read`)).status)
  check('seen now', false, await unseen(A))
  seen.notes.A.length = 0; seen.notes.B.length = 0
  await send(aS, 'Thanks!', parent.messageId)
  await sleep(400)
  check('the replier hears the next reply', 1, seen.notes.B.length)
  await send(bS, `<@${O.id}> can you book the room?`, parent.messageId)
  await sleep(400)
  check('a mention in a reply reaches whoever it mentions', 1, seen.notes.O.length)

  // ------------------------------------------------------------ what can't be replied to
  check('not a reply of a reply', false, (await send(aS, 'nested', reply.messageId)).success)
  const elsewhere = await send(aS, 'in other', undefined, other.id)
  check('not a message from another channel', false, (await send(aS, 'wrong channel', elsewhere.messageId)).success)
  check('not a thread that is not a message', 404, (await http(A.cookie, 'GET', `${base}/${general}/messages/${reply.messageId}/thread`)).status)

  // ------------------------------------------------------------ the newest replies only (0.10.2: a gallery's viewer)
  {
    // (seven replies in a row: the server's spam limits would hold some back)
    await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { spamLimits: false })
    const top = await send(aS, 'Count off, everyone')
    const n = []
    for (let i = 1; i <= 7; i++) {
      const sent = await send(i % 2 ? aS : bS, `n${i}`, top.messageId)
      if (!sent.success) throw new Error(`reply n${i}: ${sent.error}`)
      n.push(sent.messageId)
      await sleep(40)
    }
    const at = (q) => http(A.cookie, 'GET', `${base}/${general}/messages/${top.messageId}/thread${q}`)
    const got = async (q) => { const r = await at(q); return [r.status, r.json?.replies?.map((x) => x.content), r.json?.earlier] }
    check('a whole thread says none come earlier (0.10.2)', [200, ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'], 0], await got(''))
    check('?replies=3: the newest three, oldest first, and four earlier (0.10.2)', [200, ['n5', 'n6', 'n7'], 4], await got('?replies=3'))
    check('…its parent as a whole thread gives it', 'Count off, everyone', (await at('?replies=3')).json?.parent?.content)
    check('&before= the earliest of them: the three before, and one earlier (0.10.2)', [200, ['n2', 'n3', 'n4'], 1], await got(`?replies=3&before=${n[4]}`))
    check('…and before those: the first, and none earlier (0.10.2)', [200, ['n1'], 0], await got(`?replies=3&before=${n[1]}`))
    check('?replies= more than there are: all of them, none earlier (0.10.2)', [200, 7, 0], (await got('?replies=10')).map((x, i) => (i === 1 ? x?.length : x)))
    check('a deleted reply isn’t counted among the earlier (0.10.2)', 204, (await http(A.cookie, 'DELETE', `${base}/${general}/messages/${n[2]}`)).status)
    check('…the newest three, and three earlier now', [200, ['n5', 'n6', 'n7'], 3], await got('?replies=3'))
    check('…and still marks its place for &before= (0.10.2)', [200, ['n1', 'n2'], 0], await got(`?replies=3&before=${n[2]}`))
    const elsewhere = (await send(aS, 'Another one')).messageId
    const theirs = (await send(bS, 'its reply', elsewhere)).messageId
    check('refused: ?replies=0, 101, not a number; &before= alone, not an id, another thread’s reply, the parent itself (0.10.2)', [400, 400, 400, 400, 400, 400, 400],
      [(await at('?replies=0')).status, (await at('?replies=101')).status, (await at('?replies=many')).status, (await at(`?before=${n[4]}`)).status,
        (await at('?replies=3&before=nope')).status, (await at(`?replies=3&before=${theirs}`)).status, (await at(`?replies=3&before=${top.messageId}`)).status])
    check('someone outside the server: not found, asked for the newest (0.10.2)', 404, (await http(X.cookie, 'GET', `${base}/${general}/messages/${top.messageId}/thread?replies=3`)).status)
  }

  // ------------------------------------------------------------ deleting
  seen.oThread.length = 0
  check('delete a reply', 204, (await http(B.cookie, 'DELETE', `${base}/${general}/messages/${reply.messageId}`)).status)
  await sleep(300)
  check('the count follows', 2, seen.oThread.at(-1)?.replyCount)
  check('delete the parent', 204, (await http(A.cookie, 'DELETE', `${base}/${general}/messages/${parent.messageId}`)).status)
  const placeholder = (await history(O)).find((m) => m.id === parent.messageId)
  check('it stays as a placeholder while it has replies', [true, '', 2], [placeholder?.deleted, placeholder?.content, placeholder?.replyCount])
  check('its thread still opens', 2, (await http(O.cookie, 'GET', `${base}/${general}/messages/${parent.messageId}/thread`)).json.replies.length)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
