// Voice channels (0.2.0, part 2): creating them with a member limit, the
// join token and its permission checks (Join voice, Speak, private
// channels, full channels), LiveKit's signed webhooks feeding who is in
// which channel, live join and leave events to those who can see the
// channel, one call at a time, and deleting a channel or server ending its
// call. Needs LiveKit (docker compose up -d livekit) and LIVEKIT_* set.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { BASE, REPO, check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, signUp, sleep, seededRole } from './helpers.mjs'
// A permission set past 2^31 (0.9.11) is beyond JavaScript's 32-bit &: BigInt, sent as a string.
const without = (set, bit) => (BigInt(set) & ~BigInt(bit)).toString()

const P = 'it-voice'
const serverRequire = createRequire(`${REPO}/apps/server/package.json`)
const { AccessToken } = serverRequire('livekit-server-sdk')
// Straight from Redis, where the state lives
const redis = new (serverRequire('ioredis'))(envVar('REDIS_URL') ?? 'redis://localhost:6379')
const KEY = envVar('LIVEKIT_API_KEY'), SECRET = envVar('LIVEKIT_API_SECRET')
const LIVEKIT = envVar('LIVEKIT_HOST') ?? 'http://localhost:7880'
const MOVE_MEMBERS = 1 << 19, CONNECT_VOICE = 1 << 6, SPEAK = 1 << 7

if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !KEY || !SECRET) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))

/** Sends LiveKit's kind of webhook: the body's sha256 in a token signed with the API secret. */
async function webhook(body, { secret = SECRET, headers: more = {} } = {}) {
  const text = JSON.stringify(body)
  const headers = { 'Content-Type': 'application/webhook+json', ...more }
  if (secret) {
    const token = new AccessToken(KEY, secret)
    token.sha256 = createHash('sha256').update(text).digest('base64')
    headers.Authorization = await token.toJwt()
  }
  return (await fetch(`${BASE}/api/voice/webhook`, { method: 'POST', headers, body: text })).status
}
let sids = 0
const joined = (channelId, user, sid = `PA_${++sids}`) =>
  webhook({ event: 'participant_joined', id: `EV_${sids}`, room: { name: channelId }, participant: { sid, identity: user.id, joinedAtMs: String(Date.now()) } }).then((status) => ({ status, sid }))
const left = (channelId, user, sid) => webhook({ event: 'participant_left', id: `EV_L${sid}`, room: { name: channelId }, participant: { sid, identity: user.id } })

const O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'member', 'Mara Member'), U = await signUp(P, 'user', 'Ines User'),
  Q = await signUp(P, 'third', 'Kofi Third'), Mo = await signUp(P, 'mod', 'Priya Mod'), N = await signUp(P, 'chanmod', 'Nadia Chanmod'),
  X = await signUp(P, 'outsider', 'Oskar Out')
const users = [O, M, U, Q, Mo, N, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, M, U, Q, Mo, N)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const moderator = seededRole(roles, 'proctor'), everyone = roles.find((r) => r.isEveryone)
  check('new servers: the Moderator role can move members', true, (moderator.permissions & MOVE_MEMBERS) !== 0)
  check('…and @everyone cannot', 0, everyone.permissions & MOVE_MEMBERS)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${moderator.id}/members/${Mo.id}`)

  // ------------------------------------------------------------ creating voice channels
  check('a text channel has no member limit', 400, (await http(O.cookie, 'POST', base, { name: 'notes', memberLimit: 4 })).status)
  check('limits go up to 99', 400, (await http(O.cookie, 'POST', base, { name: 'big', type: 'voice', memberLimit: 100 })).status)
  check('members cannot create channels', 403, (await http(M.cookie, 'POST', base, { name: 'mine', type: 'voice' })).status)
  const made = await http(O.cookie, 'POST', base, { name: 'hangout', type: 'voice', memberLimit: 2 })
  const hangout = made.json.channel
  check('create a voice channel with a limit', [201, 'voice', 2], [made.status, hangout?.type, hangout?.memberLimit])
  const lounge = (await http(O.cookie, 'POST', base, { name: 'lounge', type: 'voice' })).json.channel
  check('…or without one', null, lounge.memberLimit)
  const listed = (await http(M.cookie, 'GET', base)).json.channels.find((c) => c.id === hangout.id)
  check('the channel list shows the limit', 2, listed?.memberLimit)
  check('a text channel cannot get a limit later', 400, (await http(O.cookie, 'PATCH', `${base}/${general}`, { memberLimit: 3 })).status)
  check('change the limit', [200, 3], await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { memberLimit: 3 }).then((r) => [r.status, r.json.channel?.memberLimit]))
  check('remove it', null, (await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { memberLimit: null })).json.channel?.memberLimit)
  await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { memberLimit: 2 })

  // ------------------------------------------------------------ the join token
  const join = (who, channelId = hangout.id, server = serverId) => http(who.cookie, 'POST', `/api/servers/${server}/channels/${channelId}/voice`)
  const res = await join(M)
  const grant = claims(res.json.token)
  // bit: server CONNECT_VOICE granted
  // bit: server SPEAK granted
  check('a member gets a token', [200, true], [res.status, res.json.canSpeak])
  check('…for this channel, as themselves', [hangout.id, M.id, 'Mara Member'], [grant.video.room, grant.sub, grant.name])
  check('…to listen and speak (a camera and a screen share each need a place, 0.9.0)', [true, true, true, ['microphone'], false, false],
    [grant.video.roomJoin, grant.video.canSubscribe, grant.video.canPublish, grant.video.canPublishSources, grant.video.canPublishData, grant.video.canUpdateOwnMetadata])
  check('…short-lived', true, grant.exp - Math.floor(Date.now() / 1000) <= 600)
  check('…and where to connect', true, /\/livekit$/.test(res.json.url))
  const validate = async (token) => (await fetch(`${LIVEKIT}/rtc/validate?access_token=${token}`)).status
  check('LiveKit accepts the token', 200, await validate(res.json.token))
  const forged = new AccessToken(KEY, 'not-the-secret-not-the-secret-not-the-secret', { identity: M.id })
  forged.addGrant({ room: hangout.id, roomJoin: true })
  check('…and refuses one signed with another secret', 401, await validate(await forged.toJwt()))
  const textJoin = await join(M, general)
  check('a text channel cannot be joined', [400, 'not-voice'], [textJoin.status, textJoin.json.reason])
  check('someone outside the server gets nothing', 404, (await join(X)).status)
  const other = (await http(X.cookie, 'POST', '/api/servers', { name: 'Elsewhere' })).json.server
  check("a channel through another server's address", 404, (await join(O, hangout.id, other.id)).status)

  const setEveryone = (bits) => http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: bits })
  await setEveryone(without(everyone.permissions, SPEAK))
  const listen = await join(M)
  // bit: server SPEAK refused
  check('without Speak: no microphone (and no camera until a place is taken)', [200, false, false, []], [listen.status, listen.json.canSpeak, claims(listen.json.token).video.canPublish, claims(listen.json.token).video.canPublishSources])
  await setEveryone(without(everyone.permissions, CONNECT_VOICE))
  const refused = await join(M)
  // bit: server CONNECT_VOICE refused
  check('without Join voice: refused', [403, 'no-permission'], [refused.status, refused.json.reason])
  check('the Master still joins', 200, (await join(O)).status)
  await setEveryone(everyone.permissions)

  // ------------------------------------------------------------ webhooks
  const oSocket = await connect(O), uSocket = await connect(U)
  sockets.push(oSocket, uSocket)
  const events = { o: [], u: [] }
  for (const [name, s] of [['o', oSocket], ['u', uSocket]]) {
    s.on('voice:join', (p) => events[name].push(['join', p.channelId, p.userId]))
    s.on('voice:leave', (p) => events[name].push(['leave', p.channelId, p.userId]))
  }
  const inVoice = async (who = O) => {
    const state = (await http(who.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
    return Object.fromEntries(Object.entries(state.channels).map(([id, ps]) => [id, ps.map((p) => p.userId)]))
  }
  const probe = { event: 'participant_joined', room: { name: hangout.id }, participant: { sid: 'PA_x', identity: M.id } }
  check('an unsigned webhook is refused', 401, await webhook(probe, { secret: null }))
  check('…and one signed with another secret', 401, await webhook(probe, { secret: 'not-the-secret-not-the-secret-not-the-secret' }))
  check('nobody is in voice yet', {}, await inVoice())

  const mJoin = await joined(hangout.id, M)
  await sleep(300)
  check('LiveKit says someone joined', 204, mJoin.status)
  check('…everyone sees them in the channel', [{ [hangout.id]: [M.id] }, { [hangout.id]: [M.id] }], [await inVoice(O), await inVoice(U)])
  check('…live', [['join', hangout.id, M.id]], events.u)
  // A server whose @everyone isn't given View channel, and a voice channel that allows it: its call is listed to every
  // member, as the channel itself is (0.10.0 F9a, S110: before, the calls list asked View channel server-wide first)
  const everyoneNow = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles.find((r) => r.isEveryone)
  await http(O.cookie, 'PUT', `${base}/${hangout.id}/permissions/role/${everyoneNow.id}`, { allow: '1', deny: '0' })
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyoneNow.id}`, { permissions: without(everyoneNow.permissions, 1) })
  check('…@everyone without View, the channel allowing it: the call is still listed to a member', { [hangout.id]: [M.id] }, await inVoice(U))
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyoneNow.id}`, { permissions: everyoneNow.permissions })
  await http(O.cookie, 'PUT', `${base}/${hangout.id}/permissions/role/${everyoneNow.id}`, { allow: '0', deny: '0' })
  check('voice is reported as on', true, (await http(U.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.enabled)

  // ------------------------------------------------------------ full channels (limit 2)
  const uJoin = await joined(hangout.id, U)
  check('the channel is full', [403, 'full'], await join(Q).then((r) => [r.status, r.json.reason]))
  check('someone already in it can reconnect', 200, (await join(M)).status)
  check('people who can move members still join', 200, (await join(Mo)).status)
  await http(O.cookie, 'PUT', `${base}/${hangout.id}/moderators/${N.id}`)
  check("so do the channel's moderators", 200, (await join(N)).status)
  check('another voice channel has room', 200, (await join(Q, lounge.id)).status)

  // ------------------------------------------------------------ leaving
  events.u.length = 0
  await left(hangout.id, M, 'PA_old')
  check('a leave about an older connection is ignored', [M.id, U.id], (await inVoice())[hangout.id])
  await left(hangout.id, U, uJoin.sid)
  await sleep(300)
  check('LiveKit says someone left', { [hangout.id]: [M.id] }, await inVoice())
  check('…live', [['leave', hangout.id, U.id]], events.u)
  check('there is room again', 200, (await join(Q)).status)

  // ------------------------------------------------------------ one call at a time
  events.u.length = 0
  await joined(lounge.id, M)
  await sleep(300)
  check('joining another channel leaves the first', { [lounge.id]: [M.id] }, await inVoice())
  check('…live', [['leave', hangout.id, M.id], ['join', lounge.id, M.id]], events.u)
  await left(hangout.id, M, mJoin.sid)
  check("…and the first room's late leave changes nothing", { [lounge.id]: [M.id] }, await inVoice())
  await webhook({ event: 'room_finished', room: { name: lounge.id } })
  check('a room closing empties it', {}, await inVoice())

  // ------------------------------------------------------------ mute and deafen
  const qSocket = await connect(Q)
  sockets.push(qSocket)
  const states = []
  uSocket.on('voice:state_update', (p) => states.push([p.userId, p.muted, p.deafened]))
  const say = (state) => emit(qSocket, 'voice:state', state)
  check('a bad state is refused', false, (await say({ muted: 'yes' })).success)
  check('muting before LiveKit says you joined', true, (await say({ muted: true, deafened: false })).success)
  events.u.length = 0
  let qJoinedAs = null
  uSocket.once('voice:join', (p) => { qJoinedAs = [p.muted, p.deafened] })
  const qJoin = await joined(hangout.id, Q)
  await sleep(300)
  check('…shows once they are in', [true, false], qJoinedAs)
  const qListed = async () => (await http(U.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[hangout.id]?.find((p) => p.userId === Q.id)
  check('…in the list too', [true, false], await qListed().then((p) => [p?.muted, p?.deafened]))
  await say({ muted: false, deafened: true })
  await sleep(300)
  check('deafening: everyone who can see the channel is told, muted too', [[Q.id, true, true]], states)
  check('…and the list says so', [true, true], await qListed().then((p) => [p?.muted, p?.deafened]))
  await say({ muted: false, deafened: false })
  await left(hangout.id, Q, qJoin.sid)
  await sleep(200)
  states.length = 0
  await say({ muted: true, deafened: false })
  await sleep(200)
  check('changes while not in voice tell nobody', [], states)
  await say({ muted: false, deafened: false })

  // ------------------------------------------------------------ private voice channels
  await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { isPrivate: true })
  events.u.length = 0
  check('a private voice channel: members not let in get 404', 404, (await join(U)).status)
  check('…those let in join', 200, (await http(O.cookie, 'PUT', `${base}/${hangout.id}/access`, { kind: 'user', subjectId: M.id }), (await join(M)).status))
  await joined(hangout.id, M)
  await sleep(300)
  check('…and only they see who is in it', [{ [hangout.id]: [M.id] }, {}], [await inVoice(O), await inVoice(U)])
  check('…live too', [[], true], [events.u, events.o.some(([kind, channelId, userId]) => kind === 'join' && channelId === hangout.id && userId === M.id)])
  const secret = (await http(O.cookie, 'POST', base, { name: 'backroom', type: 'voice', isPrivate: true })).json.channel
  check('a voice channel can start private', [true, false], [secret.isPrivate, (await http(U.cookie, 'GET', base)).json.channels.some((c) => c.id === secret.id)])

  // ------------------------------------------------------------ what webhooks can't do
  await joined(general, M)
  await joined('00000000-0000-0000-0000-000000000000', M)
  check('joins in text channels or unknown rooms are ignored', { [hangout.id]: [M.id] }, await inVoice())

  // ------------------------------------------------------------ deleting
  check('delete a voice channel with someone in it', 204, (await http(O.cookie, 'DELETE', `${base}/${hangout.id}`)).status)
  check('…its call is gone', [{}, 0, null], [await inVoice(), await redis.hlen(`voice:channel:${hangout.id}`), await redis.get(`voice:user:${M.id}`)])
  await joined(lounge.id, Q)
  check('deleting the server ends its calls', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)).status)
  check('…nobody is left in them', [0, null], [await redis.hlen(`voice:channel:${lounge.id}`), await redis.get(`voice:user:${Q.id}`)])
  await http(X.cookie, 'DELETE', `/api/servers/${other.id}`)

  // ------------------------------------------------------------ LiveKit's events and the API's ceiling (1.0.0; RATE_LIMITS=on only)
  // LiveKit posts every event from one address (nginx's, in deploy/compose.yml). They counted against that address's
  // signed-out ceiling (API_REQUESTS_PER_ADDRESS), and past it were refused (429) and lost. Now only posts without a
  // token LiveKit signed for an event (it carries the body's sha256; a call's join token doesn't) count, per address
  // (callEventRefused, 60 a minute), and past them only those are refused (429) before their body is read. A post with
  // an event's token is never counted nor refused by it, whatever it's answered.
  if (envVar('RATE_LIMITS') === 'on') {
    const forget = async (pattern) => { const keys = await redis.keys(pattern); if (keys.length) await redis.del(...keys) }
    const tally = (codes) => codes.reduce((t, c) => ({ ...t, [c]: (t[c] ?? 0) + 1 }), {})
    const someRoom = () => ({ name: crypto.randomUUID() })
    await forget('limit:api*'); await forget('limit:callEventRefused*')
    const most = Number(envVar('API_REQUESTS_PER_ADDRESS') ?? 600)
    const calls = []
    for (let i = 0; i < most + 100; i += 100) calls.push(...await Promise.all(Array.from({ length: 100 }, (_, j) => webhook({ event: (i + j) % 2 ? 'track_published' : 'participant_joined', id: `EV_C${i + j}`, room: someRoom() }))))
    console.log(`  ${most + 100} signed call events from one address in a minute: ${JSON.stringify(tally(calls))}`)
    check(`${most + 100} signed call events from one address in a minute: all taken (API_REQUESTS_PER_ADDRESS=${most} refused past it)`, { 204: most + 100 }, tally(calls))
    check('…and they spent none of that address\'s signed-out requests', 200, (await fetch(`${BASE}/api/instance`)).status)
    // Posts the route refuses with LiveKit's token (never counted), then posts without it from one address (counted)
    if (envVar('TRUST_PROXY')) {
      const from = (address) => ({ 'X-Forwarded-For': address })
      // LiveKit's token on a body it didn't sign, and on one sent as plain JSON: refused by the route (401, 415), never counted
      const signedFor = async (text) => {
        const token = new AccessToken(KEY, SECRET)
        token.sha256 = createHash('sha256').update(text).digest('base64')
        return token.toJwt()
      }
      const withToken = []
      for (let i = 0; i < 40; i++) withToken.push((await fetch(`${BASE}/api/voice/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/webhook+json', Authorization: await signedFor(`{"i":${i}}`), ...from('198.51.100.6') }, body: `{"i":${i + 1}}` })).status)
      for (let i = 0; i < 40; i++) withToken.push((await fetch(`${BASE}/api/voice/webhook?x=${i}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: await signedFor('{}'), ...from('198.51.100.6') }, body: '{}' })).status)
      console.log(`  80 posts with LiveKit's token the route refuses, from one address: ${JSON.stringify(tally(withToken))}, counted ${await redis.get('limit:callEventRefused:ip:198.51.100.6')}`)
      check('posts with LiveKit\'s token the route refuses (a body it didn\'t sign, plain JSON): answered by the route (401, 415), none counted, and a signed event from that address taken (204)', [{ 401: 40, 415: 40 }, null, 204], [tally(withToken), await redis.get('limit:callEventRefused:ip:198.51.100.6'),
        await webhook({ event: 'room_started', id: 'EV_T1', room: someRoom() }, { headers: from('198.51.100.6') })])
      // Posts without LiveKit's token from one address (none, the wrong secret): past 60 those are refused, LiveKit's own still taken
      const junk = []
      for (let i = 0; i < 50; i++) junk.push(await webhook({ event: 'room_started', id: `EV_U${i}`, room: someRoom() }, { secret: null, headers: from('198.51.100.7') }))
      for (let i = 0; i < 10; i++) junk.push(await webhook({ event: 'room_started', id: `EV_W${i}`, room: someRoom() }, { secret: 'w'.repeat(48), headers: from('198.51.100.7') }))
      const past = []
      for (let i = 0; i < 5; i++) past.push(await webhook({ event: 'room_started', id: `EV_P${i}`, room: someRoom() }, { secret: null, headers: from('198.51.100.7') }))
      for (let i = 0; i < 5; i++) past.push(await webhook({ event: 'room_started', id: `EV_Q${i}`, room: someRoom() }, { secret: 'w'.repeat(48), headers: from('198.51.100.7') }))
      console.log(`  70 posts without LiveKit's token from one address: the first 60 ${JSON.stringify(tally(junk))}, the next 10 ${JSON.stringify(tally(past))}`)
      check('posts without LiveKit\'s token from one address (none, the wrong secret): 60 a minute answered (401), the next refused (429) before reading', [{ 401: 60 }, { 429: 10 }], [tally(junk), tally(past)])
      const signedPast = []
      for (let i = 0; i < 20; i++) signedPast.push(await webhook({ event: i % 2 ? 'track_published' : 'participant_joined', id: `EV_S${i}`, room: someRoom() }, { headers: from('198.51.100.7') }))
      check('…LiveKit\'s signed events from that address still taken (204), from another address too, from LiveKit\'s own too', [{ 204: 20 }, 204, 204], [tally(signedPast),
        await webhook({ event: 'room_started', id: 'EV_S21', room: someRoom() }, { headers: from('198.51.100.8') }),
        await webhook({ event: 'room_started', id: 'EV_S22', room: someRoom() })])
      check('…a signed event is never counted, nor any of these against the API\'s ceiling', ['60', null, null, null], [await redis.get('limit:callEventRefused:ip:198.51.100.7'), await redis.get('limit:callEventRefused:ip:198.51.100.8'), await redis.get('limit:callEventRefused:ip:127.0.0.1'), await redis.get('limit:api:ip:198.51.100.7')])
      // Many at once: each post without LiveKit's token is counted as it comes, so none pass before the first is counted
      const atOnce = tally(await Promise.all(Array.from({ length: 300 }, (_, i) => webhook({ event: 'room_started', id: `EV_A${i}`, room: someRoom() }, { secret: null, headers: from('198.51.100.9') }))))
      console.log(`  300 posts without a token from one address at once: ${JSON.stringify(atOnce)}`)
      check('…300 at once from one address: 60 answered, the rest refused (429)', { 401: 60, 429: 240 }, atOnce)
      // A call's join token is signed with LiveKit's key too, and any member can get one (a server of their own, a voice
      // channel): it carries no sha256, so it isn't an event's token and its posts are counted like any other
      const mine = (await http(M.cookie, 'POST', '/api/servers', { name: 'Joiners' })).json
      const talk = (await http(M.cookie, 'POST', `/api/servers/${mine.server.id}/channels`, { name: 'talk', type: 'voice' })).json.channel
      const joinToken = (await join(M, talk.id, mine.server.id)).json.token
      const withJoin = []
      for (let i = 0; i < 70; i++) withJoin.push((await fetch(`${BASE}/api/voice/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/webhook+json', Authorization: joinToken, ...from('198.51.100.10') }, body: JSON.stringify({ event: 'room_started', id: `EV_J${i}`, room: someRoom() }) })).status)
      console.log(`  70 posts with a member's join token from one address: ${JSON.stringify(tally(withJoin))}, counted ${await redis.get('limit:callEventRefused:ip:198.51.100.10')}`)
      check('…a member\'s join token (no sha256, a video grant) on 70 posts from one address: 60 answered (401), the next 10 refused (429), counted',
        [undefined, true, { 401: 60, 429: 10 }, '60'], [claims(joinToken).sha256, !!claims(joinToken).video, tally(withJoin), await redis.get('limit:callEventRefused:ip:198.51.100.10')])
      await http(M.cookie, 'DELETE', `/api/servers/${mine.server.id}`)
    } else console.log('  SKIP  refused call events per address: TRUST_PROXY isn\'t set here (the suite sends X-Forwarded-For)')
    await forget('limit:api*'); await forget('limit:callEventRefused*')
  } else console.log('  SKIP  LiveKit\'s events and the API\'s ceiling: RATE_LIMITS isn\'t on here')
} finally {
  for (const s of sockets) s.close()
  for (const u of users) await deleteAccount(u)
  await redis.quit()
}
await finish()
