// 0.9.18, part six: where you've read to, moved on purpose, and each person's own way with a conversation.
// Mark unread (a channel's message, a thread's reply, a DM's): back to just before it, the unread mark and the
// mention count with it, only for you, your devices told; reading again moves on. Mark as read for a whole server:
// every channel you can see and not the private one you can't, the threads you follow, the pages, for you alone.
// A conversation's mute: the menus' durations and nothing else, running out, no notification or push while it
// lasts, the state on the list for the badge. Closing one: off your list only, back with a new message from either
// side or when you open it.
import http_ from 'node:http'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { REPO, check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep, envVar } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')

const P = 'it-readmarks'
const PORT = 4467
await cleanupLeftovers(P)
const users = []
const sockets = []

// The stand-in push service (as installed-app.test.mjs): what reaches a device, by its path.
const received = []
const service = http_.createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => { received.push({ path: req.url, topic: req.headers.topic }); res.writeHead(201).end() })
})
await new Promise((r) => service.listen(PORT, r))
const b64url = (buf) => Buffer.from(buf).toString('base64url')
function device(name) {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return { endpoint: `http://localhost:${PORT}/push/${name}-${crypto.randomUUID()}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(crypto.randomBytes(16)) } }
}
const pushesTo = (d) => received.filter((r) => d.endpoint.endsWith(r.path))

try {
  const O = await signUp(P, 'owner', 'Olga Owner'), M = await signUp(P, 'member', 'Mika Member'), N = await signUp(P, 'neighbour', 'Nell Neighbour')
  const X = await signUp(P, 'outsider', 'Xan Outsider')
  users.push(O, M, N, X)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Read Marks' })).json
  const S = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${S}`
  await joinByInvite(O, S, M, N)

  const oS = await connect(O), mS1 = await connect(M), mS2 = await connect(M), nS = await connect(N)
  sockets.push(oS, mS1, mS2, nS)
  const heard = { m1: [], m2: [], n: [], mDms: [], mNotes: [], oNotes: [] }
  mS1.on('reads:changed', (e) => heard.m1.push(e))
  mS2.on('reads:changed', (e) => heard.m2.push(e))
  nS.on('reads:changed', (e) => heard.n.push(e))
  mS2.on('dms:changed', () => heard.mDms.push(1))
  mS1.on('notification', (n) => heard.mNotes.push(n))
  oS.on('notification', (n) => heard.oNotes.push(n))
  const quiet = () => { for (const k of Object.keys(heard)) heard[k].length = 0 }
  const send = async (s, channelId, content, extra = {}) => {
    let r = await emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
    // On a server with rate limits on (the limits' checks below), a burst waits its turn
    for (let i = 0; i < 20 && r.code === 'RATE_LIMITED'; i++) { await sleep(1000); r = await emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra }) }
    if (!r.success) throw new Error(`send failed: ${JSON.stringify(r)}`)
    await sleep(30)
    return r.messageId
  }
  await emit(oS, 'channel:join', { channelId: general })
  const channelOf = async (who, id = general) => (await http(who.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === id)
  const serverOf = async (who) => (await http(who.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === S)
  const marks = async (who, id = general) => { const c = await channelOf(who, id); return [c.unread, c.mentioned] }
  const readAt = async (who, id) => (await query(`select last_read_at from channel_reads where user_id = $1 and channel_id = $2`, [who.id, id]))[0]?.last_read_at ?? null
  const createdAt = async (id) => (await query(`select created_at from messages where id = $1`, [id]))[0].created_at

  // ------------------------------------------------------------ mark unread in a channel
  const m1 = await send(oS, general, 'Saw blades arrive Tuesday.')
  const m2 = await send(oS, general, `<@${M.id}> can you take the delivery?`)
  const m3 = await send(oS, general, 'Thanks all.')
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)
  await http(N.cookie, 'POST', `${base}/channels/${general}/read`)
  check('read: nothing unread, no mention', [[false, false], 0], [await marks(M), (await serverOf(M)).mentions])
  quiet()
  const unread1 = await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)
  check('mark unread from the first message', [200, true], [unread1.status, typeof unread1.json?.lastReadAt === 'string'])
  check('…unread again, and the mention in it counts', [[true, true], true, 1], [await marks(M), (await serverOf(M)).unread, (await serverOf(M)).mentions])
  // (In SQL: the driver's Dates keep milliseconds, the database microseconds.) A microsecond before the message's
  // millisecond, so the app, which holds times to the millisecond, sees the place strictly before the message.
  const [place] = await query(`select r.last_read_at < m.created_at as before, date_trunc('milliseconds', m.created_at) - r.last_read_at = interval '1 microsecond' as just,
      to_char(r.last_read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from channel_reads r, messages m where r.user_id = $1 and r.channel_id = $2 and m.id = $3`, [M.id, general, m1])
  check('the place is just before that message’s millisecond', [true, true, place.at], [place.before, place.just, unread1.json?.lastReadAt])
  // As the app sees it: the list's lastReadAt and the history's createdAt, both to the millisecond; the "New" line goes
  // before the first message from someone else after the place (MessageList's firstNewId).
  const history = async (who) => (await http(who.cookie, 'GET', `${base}/channels/${general}/messages?limit=50`)).json.messages
  const firstNew = (list, after) => list.find((m) => m.authorId !== M.id && new Date(m.createdAt) > new Date(after))?.id
  const listed = (await channelOf(M)).lastReadAt
  check('through the list route, the marked message is after the place', [true, m1], [new Date((await history(M)).find((m) => m.id === m1).createdAt) > new Date(listed), firstNew(await history(M), listed)])
  // Two messages in one millisecond (written so here): the place goes before the millisecond, so both count, in SQL
  // and in the app alike, and the line starts at the first of them.
  await query(`update messages set created_at = date_trunc('milliseconds', (select created_at from messages where id = $1)) + interval '100 microseconds' where id = $1`, [m1])
  await query(`update messages set created_at = (select created_at from messages where id = $1) + interval '300 microseconds' where id = $2`, [m1, m2])
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m2}/unread`)
  const sameMs = (await channelOf(M)).lastReadAt
  check('marked from the second of two in one millisecond: the list and the line agree, both from the first', [true, m1, true],
    [(await channelOf(M)).mentioned, firstNew(await history(M), sameMs), new Date((await history(M)).find((m) => m.id === m2).createdAt) > new Date(sameMs)])
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)
  await sleep(150)
  const told = { kind: 'unread', serverId: S, channelIds: [general] }
  check('both of their devices are told, each time', [[told, told, told], [told, told, told]], [heard.m1, heard.m2])
  check('nobody else is', [[], [false, false], 0], [heard.n, await marks(N), (await serverOf(N)).mentions])
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m3}/unread`)
  check('from the last one: unread, but the mention before it is read', [true, false], await marks(M))
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)
  check('it can go back further', [true, true], await marks(M))
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)
  check('reading again moves it forward', [[false, false], 0], [await marks(M), (await serverOf(M)).mentions])
  check('…to the newest message', (await createdAt(m3)).getTime(), (await readAt(M, general)).getTime())
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m2}/unread`)
  const m4 = await send(oS, general, 'One more thing.')
  check('still unread after more arrives', [true, true], await marks(M))
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)
  check('and read again, past it', [(await createdAt(m4)).getTime(), false], [(await readAt(M, general)).getTime(), (await channelOf(M)).unread])
  const own = await send(mS1, general, 'My own note.')
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${own}/unread`)
  check('from your own message, with nothing after it from anyone else: not unread', false, (await channelOf(M)).unread)
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)

  // Refusals
  const secret = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'secret', isPrivate: true })).json.channel.id
  await emit(oS, 'channel:join', { channelId: secret })
  const s1 = await send(oS, secret, 'Only for the owner.')
  const other = (await http(O.cookie, 'POST', '/api/servers', { name: 'Elsewhere' })).json
  const elsewhere = other.defaultChannelId
  await emit(oS, 'channel:join', { channelId: elsewhere })
  const e1 = await send(oS, elsewhere, 'Not in that server.')
  check('not in the server', 404, (await http(X.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)).status)
  check('signed out', 401, (await http(null, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)).status)
  check('a private channel they can’t see', 404, (await http(M.cookie, 'POST', `${base}/channels/${secret}/messages/${s1}/unread`)).status)
  check('a message from another channel', 404, (await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${e1}/unread`)).status)
  check('a server that isn’t the channel’s', 404, (await http(O.cookie, 'POST', `/api/servers/${other.server.id}/channels/${general}/messages/${m1}/unread`)).status)
  check('no such message', 404, (await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${crypto.randomUUID()}/unread`)).status)
  const gone = await send(oS, general, 'Deleted soon.')
  await http(O.cookie, 'DELETE', `${base}/channels/${general}/messages/${gone}`)
  check('a deleted message', 404, (await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${gone}/unread`)).status)
  // A channel for 18 and over (0.9.12), to someone who hasn't said they are
  await query(`update "user" set adult = true where id = $1`, [O.id])
  const adults = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'after-dark' })).json.channel.id
  await http(O.cookie, 'PATCH', `${base}/channels/${adults}`, { ageRestricted: true })
  await emit(oS, 'channel:join', { channelId: adults })
  const a1 = await send(oS, adults, 'Grown-ups only.')
  check('an age-gated channel, to someone who hasn’t said they’re 18', 404, (await http(M.cookie, 'POST', `${base}/channels/${adults}/messages/${a1}/unread`)).status)
  // A public channel with View channel denied to them alone
  const quietRoom = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'quiet-room' })).json.channel.id
  check('View channel denied to them there', 200, (await http(O.cookie, 'PUT', `${base}/channels/${quietRoom}/permissions/user/${M.id}`, { allow: '0', deny: '1' })).status)
  await emit(oS, 'channel:join', { channelId: quietRoom })
  const q1 = await send(oS, quietRoom, 'Not for Mika.')
  check('a public channel they’re denied', 404, (await http(M.cookie, 'POST', `${base}/channels/${quietRoom}/messages/${q1}/unread`)).status)
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)

  // A reply in a thread: its place in the thread moves, not the channel's
  const parent = await send(oS, general, 'Who has the long clamps?')
  await emit(mS1, 'channel:join', { channelId: general })
  await send(mS1, general, 'I think Nell does.', { parentId: parent })
  const r1 = await send(oS, general, 'Nell?', { parentId: parent })
  await send(oS, general, 'Found them.', { parentId: parent })
  await http(M.cookie, 'POST', `${base}/channels/${general}/read`)
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${parent}/thread/read`)
  const threadUnread = async (who) => (await http(who.cookie, 'GET', `${base}/threads`)).json.threads.find((t) => t.parentId === parent)?.unread
  check('the thread is read', false, await threadUnread(M))
  quiet()
  check('mark unread from a reply', 200, (await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${r1}/unread`)).status)
  check('…the thread is unread again, the channel isn’t', [true, false], [await threadUnread(M), (await channelOf(M)).unread])
  await sleep(150)
  check('their devices hear it was a thread', [{ kind: 'unread', serverId: S, channelIds: [general], threads: true }], heard.m1)

  // ------------------------------------------------------------ mark unread in a conversation
  const dm = (await http(O.cookie, 'POST', '/api/dms', { userId: M.id })).json.channelId
  await emit(oS, 'channel:join', { channelId: dm })
  await emit(mS1, 'channel:join', { channelId: dm })
  const d1 = await send(oS, dm, 'About Saturday.')
  await send(oS, dm, 'Can you open up?')
  await http(M.cookie, 'POST', `/api/dms/${dm}/read`)
  await http(O.cookie, 'POST', `/api/dms/${dm}/read`)
  const dmOf = async (who, id = dm) => (await http(who.cookie, 'GET', '/api/dms')).json.conversations.find((c) => c.channelId === id)
  check('the conversation is read', false, (await dmOf(M)).unread)
  quiet()
  check('mark unread from a DM', 200, (await http(M.cookie, 'POST', `/api/dms/${dm}/messages/${d1}/unread`)).status)
  check('…unread for them, not for the other person', [true, false], [(await dmOf(M)).unread, (await dmOf(O)).unread])
  await sleep(150)
  check('their devices are told', [[{ kind: 'unread', serverId: null, channelIds: [dm] }], []], [heard.m2, heard.n])
  check('not someone else’s conversation', 404, (await http(N.cookie, 'POST', `/api/dms/${dm}/messages/${d1}/unread`)).status)
  check('not a message from elsewhere', 404, (await http(M.cookie, 'POST', `/api/dms/${dm}/messages/${m1}/unread`)).status)
  await http(M.cookie, 'POST', `/api/dms/${dm}/read`)
  check('reading it again', false, (await dmOf(M)).unread)

  // ------------------------------------------------------------ mark a whole server as read
  const rooms = []
  for (let i = 1; i <= 24; i++) rooms.push((await http(O.cookie, 'POST', `${base}/channels`, { name: `room-${i}` })).json.channel.id)
  for (const [i, id] of rooms.entries()) {
    await emit(oS, 'channel:join', { channelId: id })
    await send(oS, id, i === 4 ? `<@${M.id}> room five needs you` : `News in room ${i + 1}`)
  }
  await send(oS, secret, 'Still only for the owner.')
  await send(oS, general, 'Back in general.')
  await send(oS, general, 'And in the thread.', { parentId: parent })
  const handbook = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'handbook', type: 'pages' })).json.channel.id
  check('a page in a pages channel', 201, (await http(O.cookie, 'POST', `/api/channels/${handbook}/pages`, { title: 'Shop rules', content: 'Sweep up.' })).status)
  const mList = async (who) => (await http(who.cookie, 'GET', `${base}/channels`)).json.channels
  const unreadIds = async (who) => (await mList(who)).filter((c) => c.unread).map((c) => c.id).sort()
  const expected = [...rooms, general, handbook].sort()
  check('before: every channel they can see is unread, the mention counted, the thread and the page too',
    [expected, true, 1, true], [await unreadIds(M), (await serverOf(M)).unread, (await serverOf(M)).mentions, await threadUnread(M)])
  const nBefore = (await query(`select channel_id, last_read_at from channel_reads where user_id = $1 order by channel_id`, [N.id]))
  quiet()
  const all = await http(M.cookie, 'POST', `${base}/read`)
  check('mark the server as read', 200, all.status)
  // (A page's discussion starts with a message in its channel, so the pages channel has one too.)
  check('…the channels it moved: the ones they can see with messages', expected, [...(all.json?.channelIds ?? [])].sort())
  check('nothing unread now, no mention, the thread and the page read', [[], false, 0, false],
    [await unreadIds(M), (await serverOf(M)).unread, (await serverOf(M)).mentions, await threadUnread(M)])
  check('Home’s mentions are empty', 0, (await http(M.cookie, 'GET', '/api/users/me/mentions?limit=10')).json.total)
  check('the private channel they can’t see is left alone', null, await readAt(M, secret))
  check('so is the age-gated one, and the one denied to them', [null, null], [await readAt(M, adults), await readAt(M, quietRoom)])
  await sleep(150)
  check('both devices are told, nobody else', [1, 1, 0, 'read', S, true], [heard.m1.length, heard.m2.length, heard.n.length, heard.m1[0]?.kind, heard.m1[0]?.serverId, heard.m1[0]?.threads])
  check('the other member’s place is untouched', nBefore, await query(`select channel_id, last_read_at from channel_reads where user_id = $1 order by channel_id`, [N.id]))
  check('…so it’s all still unread for them', true, (await unreadIds(N)).length >= rooms.length)
  check('again: nothing moves', [200, []], await http(M.cookie, 'POST', `${base}/read`).then((r) => [r.status, r.json?.channelIds]))
  await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)
  const allAgain = await http(M.cookie, 'POST', `${base}/read`)
  check('after a mark unread it moves forward again', [[general], false], [allAgain.json?.channelIds, (await channelOf(M)).unread])
  const oAll = await http(O.cookie, 'POST', `${base}/read`)
  check('the Master sees the private channel (and, being 18, the gated one), so theirs covers them', [true, true], [oAll.json?.channelIds?.includes(secret), oAll.json?.channelIds?.includes(adults)])
  check('not in the server', 404, (await http(X.cookie, 'POST', `${base}/read`)).status)
  check('signed out', 401, (await http(null, 'POST', `${base}/read`)).status)

  // ------------------------------------------------------------ muting a conversation
  const mute = (who, duration, id = dm) => http(who.cookie, 'PUT', `/api/dms/${id}/mute`, duration === undefined ? {} : { duration })
  check('a duration the menus don’t offer', 400, (await mute(M, '2h')).status)
  check('a number', 400, (await mute(M, 900000)).status)
  check('no duration at all', 400, (await mute(M)).status)
  check('anything else in it', 400, (await http(M.cookie, 'PUT', `/api/dms/${dm}/mute`, { duration: '1h', mutedUntil: '2030-01-01T00:00:00.000Z' })).status)
  check('not their conversation', 404, (await mute(N, '1h')).status)
  check('signed out', 401, (await http(null, 'PUT', `/api/dms/${dm}/mute`, { duration: '1h' })).status)
  quiet()
  const muted = await mute(M, '1h')
  const until = new Date(muted.json?.mutedUntil).getTime()
  check('muted for an hour', [200, true], [muted.status, Math.abs(until - (Date.now() + 3_600_000)) < 10_000])
  check('on their list, not the other person’s', [muted.json?.mutedUntil, null], [(await dmOf(M)).mutedUntil, (await dmOf(O)).mutedUntil])
  check('the conversation itself says so (a call there rings without sound)', muted.json?.mutedUntil, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.mutedUntil)
  await sleep(150)
  check('their other devices follow', true, heard.mDms.length >= 1)
  for (const [d, ms] of [['15m', 15 * 60_000], ['8h', 8 * 3_600_000], ['24h', 24 * 3_600_000]]) {
    const r = await mute(M, d)
    check(`muted for ${d}`, true, Math.abs(new Date(r.json?.mutedUntil).getTime() - (Date.now() + ms)) < 10_000)
  }
  check('until they turn it back on', '9999-12-31T00:00:00.000Z', (await mute(M, 'forever')).json?.mutedUntil)
  heard.mNotes.length = 0
  await send(oS, dm, 'Muted, so quiet.')
  await sleep(300)
  check('muted: no notification', 0, heard.mNotes.filter((n) => n.channelId === dm).length)
  check('…still unread on the list (the app keeps its dot and count off)', true, (await dmOf(M)).unread)
  await send(mS1, dm, 'Mine still reach you.')
  await sleep(300)
  check('the other person is still told', 1, heard.oNotes.filter((n) => n.channelId === dm).length)
  check('unmute', [200, null], await mute(M, null).then((r) => [r.status, r.json?.mutedUntil]))
  await send(oS, dm, 'Can you hear me now?')
  await sleep(300)
  check('unmuted: told again', 1, heard.mNotes.filter((n) => n.channelId === dm).length)
  await mute(M, '15m')
  await query(`update dm_participants set muted_until = now() - interval '1 second' where channel_id = $1 and user_id = $2`, [dm, M.id])
  heard.mNotes.length = 0
  await send(oS, dm, 'The mute ran out.')
  await sleep(300)
  check('a mute that ran out: told again', 1, heard.mNotes.filter((n) => n.channelId === dm).length)

  // Push, while they're away
  const phone = device('m-phone')
  check('their phone takes push', 204, (await http(M.cookie, 'POST', '/api/push/subscriptions', phone)).status)
  mS1.disconnect()
  mS2.disconnect()
  await sleep(300)
  const topic = dm.replace(/-/g, '').slice(0, 32)
  await send(oS, dm, 'Away, not muted.')
  for (let end = Date.now() + 3000; Date.now() < end && pushesTo(phone).length < 1;) await sleep(50)
  check('away and not muted: a push', [1, topic], [pushesTo(phone).length, pushesTo(phone)[0]?.topic])
  await mute(M, '8h')
  await send(oS, dm, 'Away and muted.')
  await sleep(800)
  check('muted: no push', 1, pushesTo(phone).length)
  await mute(M, null)
  await send(oS, dm, 'Unmuted again.')
  for (let end = Date.now() + 3000; Date.now() < end && pushesTo(phone).length < 2;) await sleep(50)
  check('unmuted: pushes again', 2, pushesTo(phone).length)
  await http(M.cookie, 'DELETE', '/api/push/subscriptions', { endpoint: phone.endpoint })
  const mS3 = await connect(M)
  sockets.push(mS3)
  mS3.on('notification', (n) => heard.mNotes.push(n))
  mS3.on('dms:changed', () => heard.mDms.push(1))

  // A group's mute is each person's own
  const group = (await http(O.cookie, 'POST', '/api/dms/groups', { userIds: [M.id, N.id], name: 'Saturday crew' })).json.channelId
  await emit(nS, 'channel:join', { channelId: group })
  await mute(M, '24h', group)
  heard.mNotes.length = 0
  heard.oNotes.length = 0
  await send(nS, group, 'Group news.')
  await sleep(300)
  check('a muted group: not them, but the others', [0, 1], [heard.mNotes.filter((n) => n.channelId === group).length, heard.oNotes.filter((n) => n.channelId === group).length])
  check('…and only theirs is muted', [true, null], [!!(await dmOf(M, group)).mutedUntil, (await dmOf(N, group)).mutedUntil])

  // ------------------------------------------------------------ closing a conversation
  // Closed ones stay in GET /api/dms with closedAt (forwarding and the open conversation use it); the lists leave them out.
  const shown = async (who, id = dm) => { const c = await dmOf(who, id); return !!c && !c.closedAt }
  await http(M.cookie, 'POST', `/api/dms/${dm}/messages/${d1}/unread`)
  check('not someone else’s to close', 404, (await http(N.cookie, 'POST', `/api/dms/${dm}/close`)).status)
  check('signed out', 401, (await http(null, 'POST', `/api/dms/${dm}/close`)).status)
  heard.mDms.length = 0
  check('close it', 204, (await http(M.cookie, 'POST', `/api/dms/${dm}/close`)).status)
  const closed = await dmOf(M)
  check('closed for them, read as it went', [true, false], [!!closed?.closedAt, closed?.unread])
  check('still listed for the other person', true, await shown(O))
  check('still theirs to open', 200, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).status)
  await sleep(150)
  check('their other devices hear of it', true, heard.mDms.length >= 1)
  await http(M.cookie, 'POST', `/api/dms/${dm}/read`)
  check('reading it (a tab coming back into view) doesn’t reopen it', false, await shown(M))
  const back = await send(oS, dm, 'Hello again.')
  check('a message from the other person brings it back, unread', [true, true], [await shown(M), (await dmOf(M))?.unread])
  await http(O.cookie, 'DELETE', `/api/dms/${dm}/messages/${back}`)
  check('…and it stays back when that message is deleted', true, await shown(M))
  await http(M.cookie, 'POST', `/api/dms/${dm}/close`)
  await emit(mS3, 'channel:join', { channelId: dm })
  await send(mS3, dm, 'Me again.')
  check('so does one of their own', true, await shown(M))
  await http(M.cookie, 'POST', `/api/dms/${dm}/close`)
  const opened = await http(M.cookie, 'POST', '/api/dms', { userId: O.id })
  check('opening it with the person brings it back', [200, dm, true], [opened.status, opened.json?.channelId, await shown(M)])
  await http(M.cookie, 'POST', `/api/dms/${dm}/close`)
  check('going to it on purpose brings it back', [204, true], [(await http(M.cookie, 'POST', `/api/dms/${dm}/open`)).status, await shown(M)])
  check('…and nothing is left closed', null, (await query(`select closed_at from dm_participants where channel_id = $1 and user_id = $2`, [dm, M.id]))[0].closed_at)
  check('not someone else’s to open', 404, (await http(N.cookie, 'POST', `/api/dms/${dm}/open`)).status)
  check('closing a group', 204, (await http(M.cookie, 'POST', `/api/dms/${group}/close`)).status)
  check('…closed for them, still in it, listed for everyone else', [false, 3, true, true],
    [await shown(M, group), (await query(`select 1 from dm_participants where channel_id = $1`, [group])).length, await shown(N, group), await shown(O, group)])
  await send(nS, group, 'Anyone around?')
  check('someone writing brings it back', true, await shown(M, group))
  await http(M.cookie, 'POST', `/api/dms/${group}/close`)
  await http(O.cookie, 'PATCH', `/api/dms/${group}`, { name: 'Sunday crew' })
  check('so does a line the app writes in it (renamed)', true, await shown(M, group))
  check('the mute stayed through it all', true, !!(await dmOf(M, group)).mutedUntil)

  // ------------------------------------------------------------ the limits (only where RATE_LIMITS is on)
  const redis = new Redis(envVar('REDIS_URL'))
  try {
    await redis.set(`limit:readMarks:${M.id}`, 60, 'EX', 60)
    const marks429 = await http(M.cookie, 'POST', `${base}/channels/${general}/messages/${m1}/unread`)
    if (marks429.status === 200) console.log('(rate limits are off on this server: their checks are skipped)')
    else {
      check('Mark unread past its limit', [429, true], [marks429.status, /a lot at once/.test(marks429.json?.message ?? '')])
      check('…and Mark as read, which shares it', 429, (await http(M.cookie, 'POST', `${base}/read`)).status)
      await redis.set(`limit:dmSettings:${M.id}`, 60, 'EX', 60)
      check('mute past its limit', 429, (await mute(M, '1h')).status)
      check('…and close, which shares it', 429, (await http(M.cookie, 'POST', `/api/dms/${dm}/close`)).status)
      check('…and open', 429, (await http(M.cookie, 'POST', `/api/dms/${dm}/open`)).status)
      check('someone else isn’t held up', 200, (await mute(O, '1h')).status)
    }
  } finally {
    await redis.del(`limit:readMarks:${M.id}`, `limit:dmSettings:${M.id}`)
    redis.disconnect()
  }
} catch (err) {
  console.error(err)
  check('the suite ran to the end', true, false)
} finally {
  for (const s of sockets) s.disconnect()
  service.close()
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
  await finish()
}
