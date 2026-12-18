// Calls in DMs and groups (0.9.18, part two): who may call (anyone who may message in the conversation now; a block
// either way, a conversation that only opens to read and someone outside it can't; Privacy's Who can ring you),
// ringing every device and stopping everywhere once answered on one, a missed call when the ring runs out, a decline
// that reads to the caller as no answer, a muted conversation ringing silently (and its push with no sound), a block
// ending a call, a group's call, the call's line in the history, tokens only for the conversation's people, and the
// instance's call sizes. LiveKit's side is its signed webhooks (helpers' lkJoined / lkLeft). The ring's length is the
// server's DM_RING_SECONDS: set it short (3) for this suite, or it waits the full 20 seconds three times; likewise
// DM_CALL_ALONE_SECONDS (3) for a DM's call left with one person, and DM_CALL_SWEEP_SECONDS (2) for the sweep.
import http_ from 'node:http'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { REPO, check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, lkJoined, lkLeft, lkWebhook, query, signUp, sleep } from './helpers.mjs'

const P = 'it-dmcall'
const serverRequire = createRequire(`${REPO}/apps/server/package.json`)
const redis = new (serverRequire('ioredis'))(envVar('REDIS_URL') ?? 'redis://localhost:6379')
const ece = createRequire(serverRequire.resolve('web-push'))('http_ece')
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))

if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET)')
  await redis.quit()
  await finish()
}
await cleanupLeftovers(P)

// ------------------------------------------------------------ the stand-in push service (as installed-app's)
const PUSH_PORT = 4467
const received = []
const service = http_.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => { received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201).end() })
})
await new Promise((r) => service.listen(PUSH_PORT, r))
const b64url = (buf) => Buffer.from(buf).toString('base64url')
function device(name) {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = crypto.randomBytes(16)
  return { ecdh, auth, sub: { endpoint: `http://localhost:${PUSH_PORT}/push/${name}-${crypto.randomUUID()}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } } }
}
const opened = (d) => received.filter((r) => d.sub.endpoint.endsWith(r.path)).map((r) => ({ ...JSON.parse(ece.decrypt(r.body, { version: 'aes128gcm', privateKey: d.ecdh, authSecret: b64url(d.auth) }).toString('utf8')), ttl: Number(r.headers.ttl) }))

// ------------------------------------------------------------ sockets that keep what calls send them
const EVENTS = ['dmcall:ring', 'dmcall:ring_ended', 'dmcall:state', 'notification', 'message:edited', 'voice:join', 'voice:leave', 'friends:call', 'voice:video_limit']
async function listen(user) {
  const s = await connect(user)
  s.got = Object.fromEntries(EVENTS.map((e) => [e, []]))
  for (const e of EVENTS) s.on(e, (data) => s.got[e].push(data))
  s.clear = () => { for (const e of EVENTS) s.got[e] = [] }
  return s
}
async function until(test, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (test()) return true; await sleep(40) }
  return !!test()
}
const last = (list) => list[list.length - 1]

const M = await signUp(P, 'mara', 'Mara Caller'), T = await signUp(P, 'theo', 'Theo Called'), J = await signUp(P, 'jonas', 'Jonas Friend'),
  Pr = await signUp(P, 'priya', 'Priya Quiet'), X = await signUp(P, 'out', 'Oskar Outside'), D = await signUp(P, 'gone', 'Dee Gone')
const users = [M, T, J, Pr, X, D]
const sockets = []
// Each start counts toward five in ten minutes per conversation: cleared between the sections that aren't about that,
// for this suite's own people only (another suite's or a person's limits beside it are left alone)
async function scanDel(pattern) {
  let cursor = '0'
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500)
    if (keys.length) await redis.del(...keys)
    cursor = next
  } while (cursor !== '0')
}
async function clearLimits() {
  for (const u of users) {
    await scanDel(`limit:dmcall-start:${u.id}:*`)
    await scanDel(`limit:dmcall-ring:*:${u.id}`)
    await scanDel(`dmcall-cool:*:${u.id}`)
  }
}
const call = async (who, channelId, body, { limited = false } = {}) => {
  if (!limited) await clearLimits()
  return http(who.cookie, 'POST', `/api/dms/${channelId}/call`, body)
}
const messagesOf = async (who, channelId) => (await http(who.cookie, 'GET', `/api/dms/${channelId}/messages`)).json.messages
const lineOf = async (who, channelId) => (await messagesOf(who, channelId)).filter((m) => m.event?.kind === 'call').at(-1)
const inVoice = (user) => redis.get(`voice:user:${user.id}`)
let serverId

try {
  serverId = (await http(M.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  await joinByInvite(M, serverId, T, J, Pr, D)
  const dm = (await http(M.cookie, 'POST', '/api/dms', { userId: T.id })).json.channelId
  const [mS, tA, tB, jS, prS, xS] = [await listen(M), await listen(T), await listen(T), await listen(J), await listen(Pr), await listen(X)]
  sockets.push(mS, tA, tB, jS, prS, xS)
  // Theo has the conversation open on one device: its lines change live there
  await emit(tA, 'channel:join', { channelId: dm })
  const phone = device('theo-phone')
  check('Theo turns push on for his phone', 204, (await http(T.cookie, 'POST', '/api/push/subscriptions', phone.sub)).status)
  // Jonas and Theo are friends: Jonas's Friends card hears when Theo is in a call, never with whom
  const link = (await http(T.cookie, 'GET', '/api/friends/link')).json.code
  await http(J.cookie, 'POST', `/api/friends/links/${link}`)

  // ------------------------------------------------------------ Privacy: who can ring you
  const friendsOf = (who) => http(who.cookie, 'GET', '/api/friends')
  check('everyone you share a conversation with rings you, unless you say otherwise', 'everyone', (await friendsOf(T)).json.ringFrom)
  check('the setting takes friends', [200, 'friends', 'servers'], await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'friends' }).then((r) => [r.status, r.json.ringFrom, r.json.requestsFrom]))
  check('…and nothing else', 400, (await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'servers' })).status)
  check('…and a change needs something to change', 400, (await http(T.cookie, 'PATCH', '/api/friends/settings', {})).status)
  check('friend requests are saved as before', [200, 'everyone', 'friends'], await http(T.cookie, 'PATCH', '/api/friends/settings', { requestsFrom: 'everyone' }).then((r) => [r.status, r.json.requestsFrom, r.json.ringFrom]))
  const head = await http(M.cookie, 'GET', `/api/dms/${dm}`)
  check('the conversation says Theo takes calls from friends only, and nothing runs', ['friends', null], [head.json.ring, head.json.call])
  const refused = await call(M, dm)
  check('so Mara can’t call him, and is told why', [403, 'cannot-ring', 'Theo Called takes calls from friends only'], [refused.status, refused.json.reason, refused.json.message])
  check('…and nothing rang', 0, tA.got['dmcall:ring'].length)
  await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'nobody' })
  check('Nobody: nobody rings him', [403, 'Theo Called doesn’t take calls'], await call(M, dm).then((r) => [r.status, r.json.message]))
  check('…but a friend is told the same under Nobody', 403, (await call(J, (await http(J.cookie, 'POST', '/api/dms', { userId: T.id })).json.channelId)).status)
  await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'everyone' })
  check('back to everyone, the conversation says he does', null, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.ring)

  // ------------------------------------------------------------ who may call
  check('someone outside the conversation can’t call in it', 404, (await call(X, dm)).status)
  check('…or decline in it', 404, (await http(X.cookie, 'POST', `/api/dms/${dm}/call/decline`)).status)
  check('there’s no call to join yet', [409, 'call-ended'], await call(M, dm, { join: true }).then((r) => [r.status, r.json.reason]))
  check('a token needs a sign-in', 401, (await http(null, 'POST', `/api/dms/${dm}/call`)).status)
  await http(M.cookie, 'PUT', `/api/friends/blocks/${T.id}`)
  check('a block stops a call one way…', [403, 'blocked'], await call(M, dm).then((r) => [r.status, r.json.reason]))
  check('…and the other', [403, 'blocked'], await call(T, dm).then((r) => [r.status, r.json.reason]))
  check('the blocked person’s conversation says so', 'blocked', (await http(T.cookie, 'GET', `/api/dms/${dm}`)).json.ring)
  await http(M.cookie, 'DELETE', `/api/friends/blocks/${T.id}`)
  await query(`update channels set encryption = 'on' where id = $1`, [dm])
  // (1.0.0: an encrypted conversation has no calls, from any app, until someone in it continues without encryption; one
  // waiting for its keys calls as one that's off: no-e2ee.test.mjs)
  check('no call in an encrypted conversation, from an app that encrypts or one that doesn’t', [[403, 'encrypted'], [403, 'encrypted']],
    [await call(M, dm).then((r) => [r.status, r.json.reason]), await call(M, dm, { e2ee: true }).then((r) => [r.status, r.json.reason])])
  await query(`update channels set encryption = 'off' where id = $1`, [dm])
  const goneDm = (await http(M.cookie, 'POST', '/api/dms', { userId: D.id })).json.channelId
  await query(`update "user" set deactivated_at = now() where id = $1`, [D.id])
  check('a conversation with someone gone opens to read and nobody calls in it', 404, (await call(M, goneDm)).status)
  await query(`update "user" set deactivated_at = null where id = $1`, [D.id])
  await query(`update "user" set is_bot = true where id = $1`, [D.id])
  check('a bot takes no calls', [403, 'bot'], await call(M, goneDm).then((r) => [r.status, r.json.reason]))
  await query(`update "user" set is_bot = false where id = $1`, [D.id])
  check('nothing rang through any of that', [0, 0], [tA.got['dmcall:ring'].length, opened(phone).length])

  // ------------------------------------------------------------ ringing every device, answered on one
  const started = await call(M, dm, { device: 'computer' })
  const grant = claims(started.json.token ?? 'x.e30.x')
  check('the caller gets a token for the conversation’s room, as herself', [200, dm, M.id, true], [started.status, grant.video?.room, grant.sub, grant.video?.roomJoin])
  check('…and the call, ringing', [dm, M.id, false, true], [started.json.call?.channelId, started.json.call?.startedBy, started.json.call?.video, !!started.json.call?.ringingUntil])
  check('…which in a DM never says who is being rung', [[], []], [started.json.call?.ringing, started.json.call?.declined])
  await until(() => tA.got['dmcall:ring'].length && tB.got['dmcall:ring'].length)
  const ring = tA.got['dmcall:ring'][0]
  check('it rings on both of Theo’s devices', [1, 1], [tA.got['dmcall:ring'].length, tB.got['dmcall:ring'].length])
  check('…from Mara, a voice call, in a DM, not muted', [dm, 'Mara Caller', false, null, false], [ring?.channelId, ring?.from.name, ring?.video, ring?.group, ring?.silent])
  const ringSeconds = (new Date(ring.until) - Date.now()) / 1000
  check('…for the ring’s length', true, ringSeconds > 0 && ringSeconds <= 21)
  check('nobody outside the conversation hears of it', [0, 0], [xS.got['dmcall:ring'].length, xS.got['dmcall:state'].length])
  await until(() => opened(phone).length >= 1)
  const ringPush = opened(phone)[0]
  check('the phone gets a push that rings, with its sound', ['ring', 'Mara Caller is calling', 'Tap to answer in Slandr', false, `/dms/${dm}`, `call-${dm}`],
    [ringPush?.kind, ringPush?.title, ringPush?.body, ringPush?.silent, ringPush?.url, ringPush?.tag])
  check('…with a one-time token for its Answer, and whose ring it is', [true, T.id], [/^[A-Za-z0-9_-]{16,64}$/.test(ringPush?.answerToken ?? ''), ringPush?.userId])
  check('someone else can’t use the token', 409, (await call(M, dm, { answerToken: ringPush.answerToken })).status)
  check('…nor a made-up one', 409, (await call(T, dm, { answerToken: 'x'.repeat(24) })).status)
  check('a notification’s Decline for another account is refused', 403, (await http(M.cookie, 'POST', `/api/dms/${dm}/call/decline`, { userId: T.id })).status)
  check('…kept only as long as it rings', true, ringPush?.ttl > 0 && ringPush?.ttl <= Math.ceil(ringSeconds) + 1)
  check('both of them hear the call started', true, await until(() => mS.got['dmcall:state'].length > 0 && tA.got['dmcall:state'].length > 0))
  const startedLine = await lineOf(T, dm)
  check('the history has its line, by Mara, running', ['call', M.id, null, false], [startedLine?.event.kind, startedLine?.authorId, startedLine?.event.call.endedAt, startedLine?.event.call.video])
  const calls = (await http(T.cookie, 'GET', '/api/dms/calls')).json
  check('GET /api/dms/calls: the call, and what rings for Theo', [[dm], [dm]], [calls.calls.map((c) => c.channelId), calls.rings.map((r) => r.channelId)])
  check('…and nothing for someone outside it', [[], []], await http(X.cookie, 'GET', '/api/dms/calls').then((r) => [r.json.calls, r.json.rings]))
  check('the caller is already in the call, alone', 204, (await lkJoined(dm, M)).status)
  const answer = await call(T, dm, { device: 'phone', answerToken: ringPush.answerToken })
  check('Theo answers on his phone: a token for the same room', [200, dm, T.id], [answer.status, claims(answer.json.token).video?.room, claims(answer.json.token).sub])
  await until(() => tA.got['dmcall:ring_ended'].length && tB.got['dmcall:ring_ended'].length)
  check('it stops ringing on both devices, saying where it was answered', [{ channelId: dm, why: 'answered', device: 'phone' }, { channelId: dm, why: 'answered', device: 'phone' }],
    [tA.got['dmcall:ring_ended'][0], tB.got['dmcall:ring_ended'][0]])
  await until(() => opened(phone).length >= 2)
  check('…and the ring’s push says the same, quietly', ['ring-end', 'Answered on your phone', true, `call-${dm}`], [opened(phone)[1]?.kind, opened(phone)[1]?.title, opened(phone)[1]?.silent, opened(phone)[1]?.tag])
  check('it no longer rings for him', [], (await http(T.cookie, 'GET', '/api/dms/calls')).json.rings)
  await until(() => !last(mS.got['dmcall:state'])?.call?.ringingUntil)
  check('…and Mara’s side stops saying Calling', null, last(mS.got['dmcall:state'])?.call?.ringingUntil)
  const { sid: tSid } = await lkJoined(dm, T)
  await until(() => mS.got['voice:join'].length >= 2)
  check('both in it are told who joined', [[M.id, T.id], [M.id, T.id]], [mS.got['voice:join'].map((p) => p.userId), tA.got['voice:join'].map((p) => p.userId)])
  check('…and nobody else', 0, xS.got['voice:join'].length + jS.got['voice:join'].length)
  check('the token was used up', 409, (await call(T, dm, { answerToken: ringPush.answerToken })).status)
  // A webhook join from someone outside the conversation (a token they shouldn't have): turned away, not counted
  await lkJoined(dm, X)
  check('an outsider’s join to the room isn’t taken', [null, 0], [await inVoice(X), await redis.sismember('voice:people:all', X.id)])
  check('the call line counts as read for Theo, who joined (nothing else waited)', false, (await http(T.cookie, 'GET', '/api/dms')).json.conversations.find((c) => c.channelId === dm)?.unread)
  const line = await lineOf(M, dm)
  check('a call’s line can’t be edited by its author', 403, (await http(M.cookie, 'PATCH', `/api/dms/${dm}/messages/${line.id}`, { content: 'edited' })).status)
  check('…nor deleted', 403, (await http(M.cookie, 'DELETE', `/api/dms/${dm}/messages/${line.id}`)).status)
  check('…and search doesn’t find lines', 0, (await http(M.cookie, 'GET', `/api/dms/${dm}/search?q=call`)).json.results?.length ?? 0)
  // The instance's call sizes (0.9.0): a call in a DM counts there, in no server
  check('counted in the instance’s calls', [1, 1], [await redis.sismember('voice:people:all', M.id), await redis.sismember('voice:people:all', T.id)])
  check('…and in no server’s', 0, await redis.sismember(`voice:people:${serverId}`, M.id))
  await until(() => jS.got['friends:call'].length > 0)
  check('Theo’s friend hears he’s in a call, never with whom', [{ userId: T.id, inCall: true }], jS.got['friends:call'].filter((e) => e.userId === T.id))
  check('…and sees it on his Friends list', true, (await friendsOf(J)).json.friends.find((f) => f.id === T.id)?.inCall)
  check('a camera place in the call', 204, (await http(T.cookie, 'POST', `/api/dms/${dm}/call/camera`)).status)
  check('…held in the instance’s cameras', 1, await redis.sismember('voice:camera:all', T.id))
  check('…given back', [204, 0], [(await http(T.cookie, 'DELETE', `/api/dms/${dm}/call/camera`)).status, await redis.sismember('voice:camera:all', T.id)])
  check('a screen share place', 204, (await http(M.cookie, 'POST', `/api/dms/${dm}/call/screen`, { name: 'The jig' })).status)
  check('…one at a time in a conversation', [409, 'taken'], await http(T.cookie, 'POST', `/api/dms/${dm}/call/screen`).then((r) => [r.status, r.json.reason]))
  check('…held in the instance’s screens', 1, await redis.sismember('voice:screen:all', M.id))
  await http(M.cookie, 'DELETE', `/api/dms/${dm}/call/screen`)
  check('…and given back there too', 0, await redis.sismember('voice:screen:all', M.id))
  await http(M.cookie, 'POST', `/api/dms/${dm}/call/screen`, { name: 'Again' })
  await lkWebhook({ event: 'track_published', id: `EV_tp_${Date.now()}`, room: { name: dm }, participant: { sid: 'x', identity: M.id }, track: { sid: 'TR_1', source: 3, type: 'VIDEO', width: 1280, height: 720 } })
  await lkWebhook({ event: 'track_unpublished', id: `EV_tu_${Date.now()}`, room: { name: dm }, participant: { sid: 'x', identity: M.id }, track: { sid: 'TR_1', source: 3, type: 'VIDEO', width: 1280, height: 720 } })
  await sleep(300)
  check('a share that ends (LiveKit says so) gives the instance’s place back', [0, 0], [await redis.sismember('voice:screen:all', M.id), await redis.scard(`voice:screen:${dm}`)])
  // Video past the instance's step in a DM's call (0.10.0, K7; W8 N3): taken down as in a server's, its sender told; a
  // second in the call takes them out of it
  const pastStep = (room, who, n, more = {}) => lkWebhook({ event: 'track_published', id: `EV_k7dm_${n}_${Date.now()}`, room: { name: room }, participant: { sid: 'x', identity: who.id },
    track: { sid: `TR_k7dm_${n}`, source: 'CAMERA', type: 'VIDEO', width: 3840, height: 2160, mimeType: 'video/VP8', ...more } })
  mS.clear()
  await pastStep(dm, M, 1)
  await until(() => mS.got['voice:video_limit'].length > 0)
  check('a DM’s call: a camera claiming 3840×2160 is taken down, its sender told the instance’s step', [{ channelId: dm, serverId: null, source: 'camera', out: false, step: { label: '720p' } }, dm],
    [mS.got['voice:video_limit'][0], await inVoice(M)])
  await pastStep(dm, M, 2, { mimeType: 'video/VP9', width: 640, height: 360 })
  for (let i = 0; i < 50 && (await inVoice(M)); i++) await sleep(60)
  check('…a second in the call (VP9): out of it, told so', [null, true], [await inVoice(M), mS.got['voice:video_limit'][1]?.out])
  check('…and kept out of it a minute: joining is refused, saying why', [403, 'video-limit'], await call(M, dm, { join: true }).then((r) => [r.status, r.json.reason]))
  await redis.del(`voicestrikeout:${dm}:${M.id}`) // the minute is up
  await lkJoined(dm, M)
  check('nobody outside it takes a place', 404, (await http(X.cookie, 'POST', `/api/dms/${dm}/call/camera`)).status)
  const participants = (await http(M.cookie, 'GET', '/api/dms/calls')).json.participants[dm]?.map((p) => p.userId).sort()
  check('GET /api/dms/calls says who is in it', [M.id, T.id].sort(), participants)
  // Theo drops out: a DM's call waits three minutes alone for him (DM_CALL_ALONE_SECONDS here), saying so
  mS.clear(); tA.clear()
  await lkLeft(dm, T, tSid)
  await until(() => !!last(mS.got['dmcall:state'])?.call?.aloneUntil)
  check('one left in a DM’s call: it waits for the other, saying until when', true, !!last(mS.got['dmcall:state'])?.call?.aloneUntil)
  const back = await lkJoined(dm, T)
  await until(() => last(mS.got['dmcall:state'])?.call?.aloneUntil === null)
  check('…he comes back: it no longer ends', null, last(mS.got['dmcall:state'])?.call?.aloneUntil)
  await lkLeft(dm, T, back.sid)
  mS.clear(); tA.clear()
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 9000)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null))
  check('…alone past the wait, it ends', [{ channelId: dm, call: null }], mS.got['dmcall:state'].filter((e) => e.call === null))
  check('…and she’s taken out of it', null, await inVoice(M))
  check('…and its line becomes "Call · N min", with who was in it', true, await until(() => tA.got['message:edited'].some((e) => e.event?.call?.endedAt)))
  const ended = await lineOf(T, dm)
  check('the history keeps it: ended, Theo in it, Theo rung', [true, [T.id], [T.id]], [!!ended?.event.call.endedAt, ended?.event.call.joined, ended?.event.call.rung])
  check('nobody’s in voice now', [null, null], [await inVoice(M), await inVoice(T)])
  await until(() => jS.got['friends:call'].some((e) => e.userId === T.id && !e.inCall))
  check('Theo’s friend hears he’s out of it', false, (await friendsOf(J)).json.friends.find((f) => f.id === T.id)?.inCall)

  // ------------------------------------------------------------ a missed call
  mS.clear(); tA.clear(); tB.clear()
  const pushesBefore = opened(phone).length
  check('Mara calls again', 200, (await call(M, dm)).status)
  await lkJoined(dm, M)
  await until(() => tA.got['dmcall:ring'].length > 0)
  const missWait = new Date(tA.got['dmcall:ring'][0].until) - Date.now() + 1500
  await until(() => tA.got['dmcall:ring_ended'].length > 0 && mS.got['dmcall:state'].some((e) => e.call === null), missWait + 2000)
  check('nobody answers: it stops ringing, a missed call', { channelId: dm, why: 'missed' }, tA.got['dmcall:ring_ended'][0])
  check('…Theo is told of a missed call', [true, 'Missed call', true, 'Mara Caller'], [tA.got.notification[0]?.missedCall, tA.got.notification[0]?.preview, tA.got.notification[0]?.dm, tA.got.notification[0]?.author.name])
  check('…and Mara that he didn’t answer', [{ channelId: dm, call: null, unanswered: true }], mS.got['dmcall:state'].filter((e) => e.call === null))
  check('…she’s out of the call', null, await inVoice(M))
  await until(() => opened(phone).length >= pushesBefore + 2)
  const missedPush = opened(phone).at(-1)
  check('the phone’s ring becomes a missed call', ['ring-end', 'Missed call from Mara Caller', `call-${dm}`, undefined], [missedPush?.kind, missedPush?.title, missedPush?.tag, missedPush?.silent])
  const missedLine = await lineOf(M, dm)
  check('the line is a missed call: ended, nobody in it, Theo rung', [true, [], [T.id]], [!!missedLine?.event.call.endedAt, missedLine?.event.call.joined, missedLine?.event.call.rung])

  // ------------------------------------------------------------ a ring's end isn't lost to another node's look at the call
  mS.clear(); tA.clear()
  await call(M, dm)
  await lkJoined(dm, M)
  const timed = JSON.parse(await redis.get(`dmcall:${dm}`))
  await sleep(Math.max(0, timed.ringUntil - Date.now() - 200))
  await redis.set(`dmcall:${dm}:sweep`, 'another-node', 'PX', 1000)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 4000)
  check('the ring ends on time even while another node is looking the call over', true, mS.got['dmcall:state'].some((e) => e.call === null) && Date.now() - timed.ringUntil < 1900)

  // ------------------------------------------------------------ a decline reads as no answer
  mS.clear(); tA.clear(); tB.clear()
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0)
  const declineWait = new Date(tA.got['dmcall:ring'][0].until) - Date.now() + 1500
  check('Theo declines', 204, (await http(T.cookie, 'POST', `/api/dms/${dm}/call/decline`)).status)
  await until(() => tA.got['dmcall:ring_ended'].length && tB.got['dmcall:ring_ended'].length)
  check('it stops on both his devices', [{ channelId: dm, why: 'declined' }, { channelId: dm, why: 'declined' }], [tA.got['dmcall:ring_ended'][0], tB.got['dmcall:ring_ended'][0]])
  check('Mara isn’t told: she still sees it ringing', [true, []], [!!(await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.call?.ringingUntil, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.call?.declined])
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), declineWait + 2000)
  check('…until it runs out, like no answer', [{ channelId: dm, call: null, unanswered: true }], mS.got['dmcall:state'].filter((e) => e.call === null))
  check('…and Theo isn’t told of a missed call he declined', 0, tA.got.notification.filter((n) => n.missedCall).length)

  // ------------------------------------------------------------ a muted conversation rings silently
  mS.clear(); tA.clear()
  await http(T.cookie, 'PUT', `/api/dms/${dm}/mute`, { duration: '1h' })
  const mutedPushes = opened(phone).length
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0 && opened(phone).length > mutedPushes)
  check('it still rings his devices, quietly', true, tA.got['dmcall:ring'][0]?.silent)
  const quiet = opened(phone)[mutedPushes]
  check('…its push has no sound', ['ring', true], [quiet?.kind, quiet?.silent])
  const mutedWait = new Date(tA.got['dmcall:ring'][0].until) - Date.now() + 1500
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), mutedWait + 2000)
  check('a missed call there doesn’t notify', 0, tA.got.notification.length)
  await until(() => opened(phone).length >= mutedPushes + 2)
  check('…and the ring’s push becomes a quiet note that goes by itself (a push always shows something)', ['ring-end', 'Missed call', true, true],
    [opened(phone).at(-1)?.kind, opened(phone).at(-1)?.title, opened(phone).at(-1)?.brief, opened(phone).at(-1)?.silent])
  await http(T.cookie, 'PUT', `/api/dms/${dm}/mute`, { duration: null })

  // ------------------------------------------------------------ hanging up from outside the call
  mS.clear(); tA.clear()
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0)
  check('only the caller cancels a call', 409, (await http(T.cookie, 'POST', `/api/dms/${dm}/call/cancel`)).status)
  check('someone outside the conversation can’t', 404, (await http(X.cookie, 'POST', `/api/dms/${dm}/call/cancel`)).status)
  check('the caller whose app couldn’t get in hangs up', 204, (await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)).status)
  await until(() => tA.got['dmcall:ring_ended'].length > 0 && mS.got['dmcall:state'].some((e) => e.call === null))
  check('…it stops ringing: she hung up', { channelId: dm, why: 'cancelled' }, tA.got['dmcall:ring_ended'][0])
  check('…and the call is gone', null, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.call)
  check('nothing left to cancel', 409, (await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)).status)

  // ------------------------------------------------------------ a block mid-call
  mS.clear(); tA.clear()
  await call(M, dm)
  await call(T, dm)
  await lkJoined(dm, M)
  await lkJoined(dm, T)
  check('both in a call again', [dm, dm], [await inVoice(M), await inVoice(T)])
  await http(T.cookie, 'PUT', `/api/friends/blocks/${M.id}`)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null) && tA.got['dmcall:state'].some((e) => e.call === null))
  check('a block ends the call for both', [true, true], [mS.got['dmcall:state'].some((e) => e.call === null), tA.got['dmcall:state'].some((e) => e.call === null)])
  check('…and takes them out of it', [null, null], [await inVoice(M), await inVoice(T)])
  check('…nor can it start again', 403, (await call(M, dm)).status)
  await http(T.cookie, 'DELETE', `/api/friends/blocks/${M.id}`)

  // ------------------------------------------------------------ a group's call
  const group = (await http(M.cookie, 'POST', '/api/dms/groups', { userIds: [T.id, J.id, Pr.id] })).json.channelId
  await http(Pr.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'nobody' })
  for (const s of [mS, tA, tB, jS, prS]) s.clear()
  const gStart = await call(M, group, { video: true })
  check('a group call starts even with someone who takes no calls in it', [200, true], [gStart.status, gStart.json.call?.video])
  await until(() => tA.got['dmcall:ring'].length && jS.got['dmcall:ring'].length)
  const gRing = jS.got['dmcall:ring'][0]
  check('it rings everyone in the group who takes calls from Mara, as a video call', [true, true, true, ''], [tA.got['dmcall:ring'].length > 0, jS.got['dmcall:ring'].length > 0, gRing?.video, gRing?.group?.name])
  check('…naming the group’s other people for the card', ['Mara Caller', 'Priya Quiet', 'Theo Called'], [...(gRing?.group?.people ?? [])].sort())
  check('…but not Priya, whose Privacy says nobody', 0, prS.got['dmcall:ring'].length)
  check('everyone in the group hears it started, Priya too', true, await until(() => prS.got['dmcall:state'].length > 0))
  check('a group’s call says who it rings', [J.id, T.id].sort(), [...last(mS.got['dmcall:state'])?.call?.ringing ?? []].sort())
  await http(J.cookie, 'POST', `/api/dms/${group}/call/decline`)
  await until(() => last(mS.got['dmcall:state'])?.call?.declined?.length === 1)
  check('…and, in a group, who declined', [[J.id], [T.id]], [last(mS.got['dmcall:state'])?.call?.declined, last(mS.got['dmcall:state'])?.call?.ringing])
  await call(T, group)
  await lkJoined(group, M)
  await lkJoined(group, T)
  const prJoin = await call(Pr, group, { join: true })
  check('anyone in the group can join while it runs, unrung', [200, group], [prJoin.status, claims(prJoin.json.token).video?.room])
  await lkJoined(group, Pr)
  // A group's call too (0.10.0, K7): video sent as the microphone (S39) is taken down; Priya stays in the call
  prS.clear()
  await pastStep(group, Pr, 3, { source: 'MICROPHONE', width: 320, height: 180 })
  await until(() => prS.got['voice:video_limit'].length > 0)
  check('a group’s call: video sent as the microphone is taken down, its sender told, still in the call', [{ channelId: group, serverId: null, source: 'camera', out: false, step: { label: '720p' } }, group],
    [prS.got['voice:video_limit'][0], await inVoice(Pr)])
  check('Ringing someone again needs you in the call', 409, (await http(J.cookie, 'POST', `/api/dms/${group}/call/ring`, { userId: T.id })).status)
  jS.clear()
  check('Mara rings Jonas again from the call', 204, (await http(M.cookie, 'POST', `/api/dms/${group}/call/ring`, { userId: J.id })).status)
  await until(() => jS.got['dmcall:ring'].length > 0)
  check('…it rings him, from her', ['Mara Caller'], jS.got['dmcall:ring'].map((r) => r.from.name))
  await until(() => last(mS.got['dmcall:state'])?.call?.ringing?.includes(J.id))
  check('…no longer declined', [], last(mS.got['dmcall:state'])?.call?.declined)
  check('someone outside the group can’t be rung', 404, (await http(M.cookie, 'POST', `/api/dms/${group}/call/ring`, { userId: X.id })).status)
  check('…nor ring', 404, (await http(X.cookie, 'POST', `/api/dms/${group}/call/ring`, { userId: J.id })).status)
  check('a DM has no Ring', 400, (await http(M.cookie, 'POST', `/api/dms/${dm}/call/ring`, { userId: T.id })).status)
  jS.clear()
  await http(J.cookie, 'DELETE', `/api/dms/${group}/members/me`)
  await until(() => jS.got['dmcall:ring_ended'].length > 0)
  check('leaving the group stops it ringing you', { channelId: group, why: 'ended' }, jS.got['dmcall:ring_ended'][0])
  mS.clear()
  for (const who of [M, T, Pr]) { const j = await lkJoined(group, who); await lkLeft(group, who, j.sid) }
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null))
  const gLine = await lineOf(M, group)
  check('the group’s line: ended, with who was in it', [true, [Pr.id, T.id].sort()], [!!gLine?.event.call.endedAt, [...(gLine?.event.call.joined ?? [])].sort()])
  check('…a video call', true, gLine?.event.call.video)

  // ------------------------------------------------------------ everyone's connection going at once
  // LiveKit's network or LiveKit itself went: everyone drops out together, and the call waits for them (as a DM's
  // call waits for one person alone, DM_CALL_ALONE_SECONDS here) rather than ending
  mS.clear()
  const dropCall = (await call(M, group)).json.call
  await call(T, group)
  const dm1 = await lkJoined(group, M), dt1 = await lkJoined(group, T)
  await lkLeft(group, M, dm1.sid, 'CONNECTION_TIMEOUT')
  await lkLeft(group, T, dt1.sid, 'CONNECTION_TIMEOUT')
  await sleep(1200)
  check('everyone’s connection goes at once: the call carries on, waiting for them', dropCall?.id, (await http(M.cookie, 'GET', `/api/dms/${group}`)).json.call?.id)
  check('…its room empty meanwhile', undefined, (await http(M.cookie, 'GET', '/api/dms/calls')).json.participants[group])
  const back1 = await call(M, group, { join: true })
  check('…and they join it again with fresh tokens', [200, dropCall?.id], [back1.status, back1.json.call?.id])
  const dm2 = await lkJoined(group, M)
  await sleep(4500)
  check('back in it: it no longer ends', dropCall?.id, (await http(M.cookie, 'GET', `/api/dms/${group}`)).json.call?.id)
  mS.clear()
  const lastWent = Date.now()
  await lkLeft(group, M, dm2.sid, 'CONNECTION_TIMEOUT')
  await sleep(1000)
  check('dropped again, and nobody comes back: still waiting a moment on', dropCall?.id, (await http(M.cookie, 'GET', `/api/dms/${group}`)).json.call?.id)
  check('…then it ends', true, await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 9000))
  const dropLine = await lineOf(M, group)
  check('…its line an ended call, with who was in it', [true, [T.id]], [!!dropLine?.event.call.endedAt, dropLine?.event.call.joined])
  check('…lasting until the last one went, not through the wait', true, Math.abs(new Date(dropLine?.event.call.endedAt).getTime() - lastWent) < 1500)
  // The last one leaving on purpose (a Leave) ends it at once, as before
  mS.clear()
  await call(M, group)
  const dm3 = await lkJoined(group, M)
  await lkLeft(group, M, dm3.sid, 'CLIENT_INITIATED')
  check('the last one out leaving with Leave: the call ends at once', true, await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 1500))
  await http(Pr.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'everyone' })

  // ------------------------------------------------------------ two devices answering at once
  for (const so of [mS, tA, tB]) so.clear()
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0)
  const both = await Promise.all([call(T, dm, { device: 'phone' }), call(T, dm, { device: 'computer' })])
  check('two of Theo’s devices answer at once: both get in', [200, 200], both.map((r) => r.status))
  await sleep(400)
  check('…the ring stops once on each device, not twice', [1, 1], [tA.got['dmcall:ring_ended'].length, tB.got['dmcall:ring_ended'].length])
  check('…and there’s one call', 1, (await http(M.cookie, 'GET', '/api/dms/calls')).json.calls.filter((c) => c.channelId === dm).length)
  await call(M, dm, undefined)
  await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)
  { const a = await lkJoined(dm, M); const b = await lkJoined(dm, T); await lkLeft(dm, M, a.sid); await lkLeft(dm, T, b.sid) }
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 5000)

  // ------------------------------------------------------------ two people calling each other at once
  for (const so of [mS, tA, tB]) so.clear()
  const linesBefore = (await messagesOf(M, dm)).filter((m) => m.event?.kind === 'call').length
  const crossed = await Promise.all([call(M, dm), call(T, dm)])
  check('Mara and Theo call each other at once: both in the one call', [200, 200, crossed[0].json.call?.startedBy], [crossed[0].status, crossed[1].status, crossed[1].json.call?.startedBy])
  check('…one line for it', linesBefore + 1, (await messagesOf(M, dm)).filter((m) => m.event?.kind === 'call').length)
  await sleep(400)
  const starter = crossed[0].json.call?.startedBy
  const other = starter === M.id ? tA : mS
  check('…and nobody is left ringing', 0, (await http((starter === M.id ? T : M).cookie, 'GET', '/api/dms/calls')).json.rings.length)
  void other
  { const a = await lkJoined(dm, M); const b = await lkJoined(dm, T); await lkLeft(dm, M, a.sid); await lkLeft(dm, T, b.sid) }
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 5000)

  // ------------------------------------------------------------ everyone leaving before they connect (the 0.9.18 release run, WebKit)
  // Join, then Leave before LiveKit has them: nobody reached the room, so no leave of LiveKit's ends the call. Each app
  // says it left, and a call nobody is in or on the way into ends at once: the next Start rings, rather than joining it
  for (const so of [mS, tA, tB]) so.clear()
  const callsHere = async () => (await http(M.cookie, 'GET', '/api/dms/calls')).json.calls.filter((c) => c.channelId === dm).length
  const leaveCall = (who) => http(who.cookie, 'POST', `/api/dms/${dm}/call/leave`)
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0)
  check('Mara calls, Theo answers with Join', 200, (await call(T, dm, { join: true })).status)
  check('someone outside the conversation can’t say they left it', 404, (await http(X.cookie, 'POST', `/api/dms/${dm}/call/leave`)).status)
  check('Theo leaves before he connects: the call runs on, Mara on her way in', [204, 1], [(await leaveCall(T)).status, await callsHere()])
  check('Mara leaves too, before she connects', 204, (await leaveCall(M)).status)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 5000)
  check('…nobody in it or on the way into it: the call is over at once', [true, 0], [mS.got['dmcall:state'].some((e) => e.call === null), await callsHere()])
  tA.clear(); tB.clear()
  const again = await call(M, dm)
  check('Mara starts again right away: a new call, which rings both of Theo’s devices', [200, true],
    [again.status, await until(() => tA.got['dmcall:ring'].length > 0 && tB.got['dmcall:ring'].length > 0)])
  // Someone in the room: an app's leave leaves the end to LiveKit's
  await call(T, dm, { join: true })
  const inM = await lkJoined(dm, M), inT = await lkJoined(dm, T)
  check('both in it now; Mara’s app says she left before LiveKit does: the call runs on', [204, 1], [(await leaveCall(M)).status, await callsHere()])
  mS.clear()
  await lkLeft(dm, M, inM.sid)
  await lkLeft(dm, T, inT.sid)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null), 5000)
  check('…and ends with LiveKit’s leaves', 0, await callsHere())
  check('nothing left to leave: still 204', 204, (await leaveCall(M)).status)

  // ------------------------------------------------------------ ringing isn't a way to harass someone
  await clearLimits()
  const starts = []
  for (let i = 0; i < 6; i++) {
    starts.push((await call(M, dm, undefined, { limited: true })).status)
    await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)
  }
  check('five calls in ten minutes in one conversation, then no', [200, 200, 200, 200, 200, 429], starts)
  await clearLimits()

  // ------------------------------------------------------------ a group's call runs while anyone is in it
  const g2 = (await http(M.cookie, 'POST', '/api/dms/groups', { userIds: [T.id, J.id, Pr.id] })).json.channelId
  for (const so of [mS, tA, jS, prS]) so.clear()
  await call(M, g2)
  const gm = await lkJoined(g2, M)
  await until(() => jS.got['dmcall:ring'].length > 0)
  const gWait = new Date(jS.got['dmcall:ring'][0].until) - Date.now() + 2500
  await until(() => jS.got['dmcall:ring_ended'].length > 0, gWait + 2000)
  check('nobody answers a group’s call: each ring ends as missed', { channelId: g2, why: 'missed' }, jS.got['dmcall:ring_ended'][0])
  await sleep(2500)
  check('…but the call runs on with the caller in it', [true, g2], [!!(await http(M.cookie, 'GET', `/api/dms/${g2}`)).json.call, await inVoice(M)])
  // Ring again: refused by a block, by the setting, and limited per person
  await http(J.cookie, 'PUT', `/api/friends/blocks/${M.id}`)
  jS.clear(); prS.clear()
  check('Ring again with a block between them: said the same, rings nothing', 204, (await http(M.cookie, 'POST', `/api/dms/${g2}/call/ring`, { userId: J.id })).status)
  await http(J.cookie, 'DELETE', `/api/friends/blocks/${M.id}`)
  await http(Pr.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'nobody' })
  check('…or Privacy saying nobody: the same', 204, (await http(M.cookie, 'POST', `/api/dms/${g2}/call/ring`, { userId: Pr.id })).status)
  await sleep(500)
  check('…neither rang', [0, 0], [jS.got['dmcall:ring'].length, prS.got['dmcall:ring'].length])
  await http(Pr.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'everyone' })
  await clearLimits()
  check('Ring again rings Jonas', 204, (await http(M.cookie, 'POST', `/api/dms/${g2}/call/ring`, { userId: J.id })).status)
  await until(() => jS.got['dmcall:ring'].length > 0)
  await http(J.cookie, 'POST', `/api/dms/${g2}/call/decline`)
  check('…declined: not again for two minutes', 429, (await http(M.cookie, 'POST', `/api/dms/${g2}/call/ring`, { userId: J.id })).status)
  await redis.del(`dmcall-cool:${g2}:${J.id}`)
  const rings3 = []
  for (let i = 0; i < 4; i++) { rings3.push((await http(M.cookie, 'POST', `/api/dms/${g2}/call/ring`, { userId: T.id })).status); await http(T.cookie, 'POST', `/api/dms/${g2}/call/decline`); await redis.del(`dmcall-cool:${g2}:${T.id}`) }
  check('three rings for one person in ten minutes, then no', [204, 204, 204, 429], rings3)
  // Someone taken out of the group: out of its call, and their token gets them nowhere
  const gp = await lkJoined(g2, Pr)
  check('Priya joins the group’s call', g2, await inVoice(Pr))
  await http(M.cookie, 'DELETE', `/api/dms/${g2}/members/${Pr.id}`)
  await sleep(300)
  check('removed from the group: out of its call', null, await inVoice(Pr))
  await lkJoined(g2, Pr)
  check('…and a join with a token kept is turned away', null, await inVoice(Pr))
  void gp
  mS.clear()
  await lkLeft(g2, M, gm.sid)
  await until(() => mS.got['dmcall:state'].some((e) => e.channelId === g2 && e.call === null))
  check('the caller alone leaves: the group’s call ends', null, (await http(M.cookie, 'GET', `/api/dms/${g2}`)).json.call)
  const g2Line = await lineOf(M, g2)
  check('…its line: who came (Priya, before she was taken out)', [true, [Pr.id]], [!!g2Line?.event.call.endedAt, g2Line?.event.call.joined])

  // ------------------------------------------------------------ the Friends setting lets a friend through; Invisible
  await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'friends' })
  const jt = (await http(J.cookie, 'POST', '/api/dms', { userId: T.id })).json.channelId
  for (const so of [tA, jS, mS]) so.clear()
  check('Theo takes calls from friends only: his friend Jonas rings him', 200, (await call(J, jt)).status)
  await until(() => tA.got['dmcall:ring'].length > 0)
  check('…it rings', 'Jonas Friend', tA.got['dmcall:ring'][0]?.from.name)
  await http(J.cookie, 'POST', `/api/dms/${jt}/call/cancel`)
  await http(T.cookie, 'PATCH', '/api/friends/settings', { ringFrom: 'everyone' })
  await http(T.cookie, 'PUT', '/api/users/me/status', { status: 'invisible' })
  tA.clear(); jS.clear()
  await call(M, dm)
  await until(() => tA.got['dmcall:ring'].length > 0)
  check('Invisible still rings', 1, tA.got['dmcall:ring'].length)
  const ti = await lkJoined(dm, T)
  await sleep(400)
  check('…and in the call, friends aren’t told (it would show you’re online)', 0, jS.got['friends:call'].filter((e) => e.userId === T.id).length)
  check('…nor does their list say so', false, (await friendsOf(J)).json.friends.find((f) => f.id === T.id)?.inCall)
  await lkLeft(dm, T, ti.sid)
  await sleep(300)
  check('…nor that they left', 0, jS.got['friends:call'].filter((e) => e.userId === T.id).length)
  await http(T.cookie, 'PUT', '/api/users/me/status', { status: 'online' })
  await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)

  // ------------------------------------------------------------ after a restart: a call whose room has nobody in it ends
  mS.clear()
  const g3 = (await http(M.cookie, 'POST', '/api/dms/groups', { userIds: [T.id, J.id] })).json.channelId
  await call(M, g3)
  const g3m = await lkJoined(g3, M)
  // As a restart leaves it: LiveKit's room gone (nobody in voice there), the call's record still in Redis, its ring long past
  await redis.multi().del(`voice:channel:${g3}`).del(`voice:user:${M.id}`).srem('voice:people:all', M.id).exec()
  const stored = JSON.parse(await redis.get(`dmcall:${g3}`))
  await redis.set(`dmcall:${g3}`, JSON.stringify({ ...stored, ringUntil: Date.now() - 60_000, startedAt: new Date(Date.now() - 120_000).toISOString() }), 'KEEPTTL')
  await redis.del(`dmcall:${g3}:ringing`)
  await until(() => mS.got['dmcall:state'].some((e) => e.channelId === g3 && e.call === null), 8000)
  check('a call left behind with an empty room ends at the next look (every node looks every few seconds)', null, (await http(M.cookie, 'GET', `/api/dms/${g3}`)).json.call)
  check('…its keys expire within a day while they last', true, (await redis.ttl(`dmcall:${dm}`)) <= 86400)
  void g3m

  // ------------------------------------------------------------ an encrypted call from before 1.0.0
  // (0.9.18 to 0.10.2 started encrypted calls in encrypted conversations; 1.0.0 starts none and gives no key in a grant.
  // One stored before the update, in a conversation continued without encryption since, isn't joined: it has ended)
  for (const so of [mS, tA]) so.clear()
  await redis.set(`dmcall:${dm}`, JSON.stringify({ id: crypto.randomUUID(), startedBy: M.id, startedAt: new Date().toISOString(), video: false, messageId: crypto.randomUUID(), group: false, ringUntil: Date.now() - 1000, encrypted: true }), 'EX', 600)
  check('an encrypted call from before the update isn’t joined, from any app: it has ended', [[409, 'call-ended'], [409, 'call-ended']],
    [await call(T, dm, { join: true, e2ee: true }).then((r) => [r.status, r.json.reason]), await call(T, dm, { join: true }).then((r) => [r.status, r.json.reason])])
  await redis.del(`dmcall:${dm}`)
  const plain = await call(M, dm, { e2ee: true })
  check('a call there is an ordinary one: nothing encrypted in it, its grant or its token', [200, false, undefined, undefined], [plain.status, plain.json.call?.encrypted, plain.json.e2ee, claims(plain.json.token).attributes?.e2ee])
  mS.clear()
  await http(M.cookie, 'POST', `/api/dms/${dm}/call/cancel`)
  await until(() => mS.got['dmcall:state'].some((e) => e.channelId === dm && e.call === null), 3000)

  // ------------------------------------------------------------ the instance's call sizes
  const [{ call_people: before }] = await query(`select call_people from instance_settings where id = 1`)
  const inCalls = await redis.scard('voice:people:all')
  await query(`update instance_settings set call_people = $1 where id = 1`, [inCalls])
  check('a call in a DM is refused when the instance’s calls are full', [403, 'instance-full'], await call(M, dm).then((r) => [r.status, r.json.reason]))
  await query(`update instance_settings set call_people = $1 where id = 1`, [before])
  mS.clear()
  const pushedBefore = opened(phone).length
  check('…and goes once there’s room', 200, (await call(M, dm)).status)
  await until(() => tA.got['dmcall:ring'].length > 0 && opened(phone).length > pushedBefore)
  const sizesToken = opened(phone).filter((p) => p.kind === 'ring').at(-1)?.answerToken
  check('a token made for an earlier call there (never used) does nothing', 409, (await call(T, dm, { answerToken: opened(phone).filter((p) => p.kind === 'ring')[1].answerToken })).status)
  await query(`update instance_settings set call_people = $1 where id = 1`, [await redis.scard('voice:people:all')])
  check('the instance full: Answer is refused…', [403, 'instance-full'], await call(T, dm, { answerToken: sizesToken }).then((r) => [r.status, r.json.reason]))
  await query(`update instance_settings set call_people = $1 where id = 1`, [before])
  check('…without using up its token', 200, (await call(T, dm, { answerToken: sizesToken })).status)
  const endM = await lkJoined(dm, M)
  await lkLeft(dm, M, endM.sid)
  await until(() => mS.got['dmcall:state'].some((e) => e.call === null))
  check('hanging up alone ends it', null, (await http(M.cookie, 'GET', `/api/dms/${dm}`)).json.call)
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(M.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of users) await deleteAccount(u)
  service.close()
  await redis.quit()
}
await finish()
