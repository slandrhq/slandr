// Socket access: joining channels, sending, typing, revoked sessions.
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, http, query, signUp, signIn, deleteAccount, cleanupLeftovers, connect, emit, envVar, joinByInvite, lkJoined, lkLeft, lkWebhook, setRank, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')

const P = 'it-so'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b'), C = await signUp(P, 'c')
const made = await http(A.cookie, 'POST', '/api/servers', { name: 'Socket Test' })
const S = made.json.server.id, G = made.json.defaultChannelId
check('member joins by invite', 200, (await joinByInvite(A, S, B))[0].status)

const sa = await connect(A), sb = await connect(B), sc = await connect(C)

// --- joining
check('outsider cannot join channel', { success: false, error: 'Not found' }, await emit(sc, 'channel:join', { channelId: G }))
check('unknown channel looks the same', { success: false, error: 'Not found' }, await emit(sa, 'channel:join', { channelId: randomUUID() }))
check('malformed channel id rejected', { success: false, error: 'Invalid channel' }, await emit(sa, 'channel:join', { channelId: 'nope' }))
check('owner joins channel', { success: true }, await emit(sa, 'channel:join', { channelId: G }))
check('member joins channel', { success: true }, await emit(sb, 'channel:join', { channelId: G }))

// --- sending
check('outsider cannot send', { success: false, error: 'Not found' },
  await emit(sc, 'message:send', { nonce: randomUUID(), channelId: G, content: 'let me in' }))
const nonceA = randomUUID()
const sent = await emit(sa, 'message:send', { nonce: nonceA, channelId: G, content: 'hello members' })
check('owner sends', true, sent.success)
await sleep(300)
const got = sb.received.messages.find((m) => m.content === 'hello members')
check('member receives message', true, !!got)
check('author payload has no email', ['bot', 'demo', 'id', 'image', 'name'], got ? Object.keys(got.author).sort() : null)
// The message's own fields, every one public: Sensitive (0.9.18) among them
check('message payload is these fields only', ['attachments', 'author', 'authorId', 'channelId', 'content', 'createdAt', 'deletedAt', 'e2eeEpoch', 'editedAt', 'event', 'heldSentAt', 'id', 'importedAuthor', 'mentions', 'nonce', 'parentId',
  'pinnedAt', 'pinnedBy', 'previewsHidden', 'reactions', 'repliesLocked', 'sensitive', 'threadLockedAt', 'threadLockedBy', 'viaAdmin'], got ? Object.keys(got).sort() : null)
check('outsider receives nothing', 0, sc.received.messages.length)
check('nothing stored from outsider', '0', (await query("select count(*) from messages where content = 'let me in'"))[0].count)
const replay = await emit(sb, 'message:send', { nonce: nonceA, channelId: G, content: 'replayed nonce' })
check("replaying someone else's nonce reveals nothing", false, replay.success === true && replay.messageId === sent.messageId)

// --- typing
sc.emit('typing:start', { channelId: G })
sa.emit('typing:start', { channelId: G })
await sleep(300)
check('typing from outsider not relayed', false, sb.received.typing.some((t) => t.userId === C.id))
check('typing from owner relayed', true, sb.received.typing.some((t) => t.userId === A.id && t.typing === true))
sc.emit('typing:start')
sc.emit('typing:stop', null)
await sleep(300)
check('malformed typing payload leaves server up', 200, (await fetch(BASE + '/health')).status)
check('and the socket still connected', true, sc.connected)

// --- a sealed event (0.9.18 to 0.10.2): 1.0.0 takes none (no-e2ee.test.mjs), so no socket hears one
const b64 = (n) => randomBytes(n).toString('base64')
const dmc = (await http(A.cookie, 'POST', '/api/dms', { userId: B.id })).json
const D = dmc.channel?.id ?? dmc.channelId ?? dmc.id
for (const s of [sa, sb]) await emit(s, 'channel:join', { channelId: D })
const sealedHeard = []
for (const s of [sa, sb, sc]) s.on('e2ee:sealed', (e) => sealedHeard.push(e))
const refusedEvent = await http(B.cookie, 'POST', `/api/e2ee/channels/${D}/sealed`, { epoch: 1, content: `3.${b64(540)}` })
await sleep(300)
check('a sealed event is refused (1.0.0), and nobody hears one', [409, 'E2EE_OFF', 0], [refusedEvent.status, refusedEvent.json?.code, sealedHeard.length])

// --- revoked session
check('member signs out over HTTP', 200, (await http(B.cookie, 'POST', '/api/auth/sign-out', {})).status)
const disconnected = new Promise((r) => sb.once('disconnect', () => r(true)))
// (0.10.0 F9a, S112) …by itself, sending nothing: within a second (K3-1 until then: it dropped only on its next message
// or join); socket-leakage measures it with two tabs, twenty times
check('…and its socket drops within a second, sending nothing', true, await Promise.race([disconnected, sleep(1000).then(() => false)]))
const sentAfter = await emit(sb, 'message:send', { nonce: randomUUID(), channelId: G, content: 'after sign-out' })
check('socket of revoked session is disconnected', [true, true], [await Promise.race([disconnected, sleep(2000).then(() => false)]), sentAfter.success !== true])
check('nothing stored after sign-out', '0', (await query("select count(*) from messages where content = 'after sign-out'"))[0].count)

// --- a connection that never signs in (0.10.0, S29): Socket.IO waited 45 seconds for one to ask for the namespace (where
// the sign-in is read), so one address could hold many open for nothing; now ten
const raw = new WebSocket(`${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`)
const opened = await new Promise((r) => { raw.onopen = () => r(Date.now()); raw.onerror = () => r(null) })
const closedAfter = await new Promise((r) => { raw.onclose = () => r(Date.now() - opened); setTimeout(() => r(null), 20_000) })
check('a raw connection that never asks for the namespace is closed after about ten seconds', [true, true], [!!opened, closedAfter !== null && closedAfter >= 9_000 && closedAfter <= 13_000])
if (closedAfter === null) raw.close()

// --- an event sent the moment a connection opens (0.10.0, K1a): the app joins the channel it has open as soon as it's
// connected. An instance Admin's connection waited on Redis and the database (their rooms, the reset requests' count)
// before it listened for anything, so that first join went unanswered
const rush = [], rushAccounts = []
for (let i = 0; i < 6; i++) rushAccounts.push(await signUp(P, `ad${i}`, `So Admin ${i}`), await signUp(P, `me${i}`, `So Member ${i}`))
await joinByInvite(A, S, ...rushAccounts)
for (const [i, u] of rushAccounts.entries()) if (i % 2 === 0) await setRank(u.id, 'admin')
const joinAtOnce = (u) => new Promise((resolve) => {
  const s = io(BASE, { extraHeaders: { Cookie: u.cookie, Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
  rush.push(s)
  s.on('connect', () => s.timeout(2000).emitWithAck('channel:join', { channelId: G }).then((a) => resolve(a?.success ? 'joined' : 'refused'), () => resolve('no answer')))
  s.on('connect_error', () => resolve('not connected'))
})
const tally = (xs) => xs.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})
const answers = await Promise.all(rushAccounts.flatMap((u, i) => Array.from({ length: 5 }, () => joinAtOnce(u).then((a) => `${i % 2 === 0 ? 'admin' : 'member'} ${a}`))))
console.log(`  30 Admin and 30 member connections, each joining a channel as it connects: ${JSON.stringify(tally(answers))}`)
check('30 Admin and 30 member connections joining a channel as each connects: all 60 answered', 60, answers.filter((a) => a.endsWith(' joined')).length)
check('…and an Admin still hears the open reset requests on connecting', true, await new Promise((resolve) => {
  const s = io(BASE, { extraHeaders: { Cookie: rushAccounts[0].cookie, Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
  rush.push(s)
  s.on('resetRequests:changed', (e) => resolve(typeof e?.open === 'number'))
  setTimeout(() => resolve(false), 3000)
}))
for (const s of rush) s.disconnect()
for (const u of rushAccounts) await deleteAccount(u)

// --- voice:video_limit (0.10.0, K7): a camera past the call's step taken down, to its sender alone, these fields only
if ((await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled && envVar('LIVEKIT_API_KEY')) {
  const room = (await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'video', type: 'voice' })).json.channel
  // B signed in again (their first session was revoked above)
  const Bv = await signIn(B.email), sbv = await connect(Bv)
  await http(Bv.cookie, 'POST', `/api/servers/${S}/channels/${room.id}/voice`)
  const { sid } = await lkJoined(room.id, B)
  const heardA = [], heardB = []
  sa.on('voice:video_limit', (e) => heardA.push(e))
  sbv.on('voice:video_limit', (e) => heardB.push(e))
  await lkWebhook({ event: 'track_published', id: `EV_so_big_${Date.now()}`, room: { name: room.id }, participant: { sid, identity: B.id }, track: { sid: 'TR_so_big', source: 'CAMERA', type: 'VIDEO', width: 3840, height: 2160, mimeType: 'video/VP8' } })
  for (let i = 0; i < 30 && !heardB.length; i++) await sleep(100)
  check('voice:video_limit payload is these fields only', ['channelId', 'out', 'serverId', 'source', 'step'], heardB[0] ? Object.keys(heardB[0]).sort() : null)
  check('…its step, the label alone', ['label'], heardB[0] ? Object.keys(heardB[0].step).sort() : null)
  check('…to the person whose camera it was alone', 0, heardA.length)
  await lkLeft(room.id, B, sid, 'CLIENT_INITIATED')
  sbv.disconnect()
}

// --- cleanup
for (const s of [sa, sb, sc]) s.disconnect()
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
const bAgain = await signIn(B.email)
check('cleanup', [200, 200, 200], [(await deleteAccount(A)).status, (await deleteAccount(bAgain)).status, (await deleteAccount(C)).status])
await finish()
