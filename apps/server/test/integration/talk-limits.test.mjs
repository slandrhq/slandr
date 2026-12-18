// People talking at once (0.9.18, part seven; slice 7b): the instance's ceiling on people talking in any one voice channel and a
// channel's own lower number (off, or 2 to 10), counted from each person's unmute (voice:state) and LiveKit's track
// events, enforced in the join token's grants (and LiveKit's, through updateParticipant); the line, its order, the
// place kept 15 seconds for the first in line, Pass, a moderator taking someone out; a speaker who leaves or drops
// freeing a place; two people taking the last place at once; moderators never held; stages left alone; a server's
// default for new voice channels. Slice 7b: whoever is held out stays so until they ask (a place freeing gives nobody
// the microphone back), someone arriving while anyone is held out asks too, an unmute said on the way in is answered as
// they arrive; and people in one call: the instance's ceiling, a channel's own under it, the token refusing a full call
// (moderators too), a token's place held for its arrival, LiveKit's join taking out whoever reaches a full call, a move,
// and a stage's room for its speakers. Needs LiveKit and LIVEKIT_* set, like voice.test.mjs (LiveKit's webhooks are
// scripted with lkWebhook, so nobody here is really in LiveKit: a mute is taken at its word). The edge itself, with
// real LiveKit connections, is browser-talk-edge.test.mjs.
import { createRequire } from 'node:module'
import { check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, lkJoined, lkLeft, lkWebhook, query, setRank, signUp, sleep, seededRole } from './helpers.mjs'

const P = 'it-talk'
if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !envVar('LIVEKIT_API_KEY')) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))
const MIC = 'microphone'
const sources = (res) => claims(res.json.token).video.canPublishSources ?? []
const micTrack = (event, channelId, user, sid) =>
  lkWebhook({ event, id: `EV_${event}_mic_${user.id}_${Date.now()}_${Math.random()}`, room: { name: channelId }, participant: { sid, identity: user.id }, track: { sid: `TR_mic_${user.id}`, source: 'MICROPHONE' } })

const O = await signUp(P, 'owner', 'Theo Owner')
const Mo = await signUp(P, 'mod', 'Priya Mod', { host: false })
const [A, B, C, D, E] = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((t, i) => signUp(P, t, ['Mara', 'Jonas', 'Kofi', 'Ines', 'Ash'][i], { host: false })))
const users = [O, Mo, A, B, C, D, E]
await setRank(O.id, 'admin')
const sockets = []
const [before] = await query(`select call_talking, call_channel_people from instance_settings where id = 1`)

try {
  const serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, Mo, A, B, C, D, E)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  // The ceiling isn't in the instance's public info: Instance admin's usage says it, and each server's /me
  const ceiling = (await http(O.cookie, 'GET', '/api/instance/voice')).json.callTalking
  check('nobody signed out is told it', undefined, (await http(null, 'GET', '/api/instance')).json.instance.callTalking)

  // ------------------------------------------------------------ the settings
  check('the instance says its ceiling on people talking in one channel', true, Number.isInteger(ceiling) && ceiling >= 1)
  const usage = (await http(O.cookie, 'GET', '/api/instance/voice')).json
  check('Instance admin hears what the load test carried on a machine this size, and the proposal: half of it',
    [true, true], [usage.talkingSize?.carried > 0, usage.talkingSize?.proposed === Math.floor(usage.talkingSize?.carried / 2)])
  check('the ceiling is a whole number from 1 to 500, set with Manage access', [400, 400, 403],
    [(await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 0 })).status, (await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 501 })).status,
      (await http(A.cookie, 'PATCH', '/api/instance', { callTalking: 9 })).status])
  const set = await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 6 })
  check('an Admin sets it, and a member\'s server says it', [200, 6, 6], [set.status, (await http(O.cookie, 'GET', '/api/instance/voice')).json.callTalking,
    (await http(A.cookie, 'GET', `/api/servers/${serverId}/me`)).json.talkingCeiling])

  const shop = (await http(O.cookie, 'POST', base, { name: 'shop-call', type: 'voice' })).json.channel
  const general = (await http(O.cookie, 'GET', base)).json.channels.find((c) => c.type === 'text')
  check('a new voice channel has no number of its own: the ceiling holds', null, shop.talkLimit)
  const setLimit = (n, id = shop.id, who = O) => http(who.cookie, 'PATCH', `${base}/${id}`, { talkLimit: n })
  check('a channel\'s own is 2 to 10, never above the ceiling, voice only, with Manage channels', [400, 400, 400, 400, 403],
    [(await setLimit(1)).status, (await setLimit(11)).status, (await setLimit(7)).status, (await setLimit(3, general.id)).status, (await setLimit(3, shop.id, A)).status])
  const two = await setLimit(2)
  check('a channel lets 2 talk at once', [200, 2], [two.status, two.json.channel?.talkLimit])
  const listed = (await http(A.cookie, 'GET', base)).json.channels.find((c) => c.id === shop.id)
  check('the channel list says it', 2, listed?.talkLimit)
  const safety = await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { talkLimitDefault: 4 })
  check('a server sets what new voice channels start with, beside the new-member wait', [200, 4, 6], [safety.status, safety.json.talkLimitDefault, safety.json.talkingCeiling])
  check('…from 2 to 10, with Manage server', [400, 403], [(await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { talkLimitDefault: 12 })).status,
    (await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { talkLimitDefault: 3 })).status])
  const later = (await http(O.cookie, 'POST', base, { name: 'quiet-room', type: 'voice' })).json.channel
  const stage = (await http(O.cookie, 'POST', base, { name: 'town-hall', type: 'stage' })).json.channel
  check('a new voice channel starts with it; a stage keeps its own speakers and has none', [4, null], [later.talkLimit, stage.talkLimit])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { talkLimitDefault: null })

  // ------------------------------------------------------------ places, and the token
  const socketOf = {}
  for (const u of [Mo, A, B, C, D, E]) { socketOf[u.id] = await connect(u); sockets.push(socketOf[u.id]) }
  const heard = (u, event) => { const got = []; socketOf[u.id].on(event, (e) => got.push(e)); return got }
  const held = Object.fromEntries([A, B, C, D, E].map((u) => [u.id, heard(u, 'voice:held')]))
  const talkHeard = heard(E, 'voice:talk')
  const say = (u, muted) => emit(socketOf[u.id], 'voice:state', { muted, deafened: false })
  const talk = async () => (await http(A.cookie, 'GET', `${base}/${shop.id}/voice/talk`)).json.talk
  const token = (u, id = shop.id) => http(u.cookie, 'POST', `${base}/${id}/voice`, {})
  const sid = {}
  const join = async (u, id = shop.id) => { sid[u.id] = (await lkJoined(id, u)).sid }

  check('the channel\'s places before anyone is in it', { limit: 2, own: 2, instance: 6, talking: [], line: [], kept: null }, await talk().then((t) => t && { limit: t.limit, own: t.own, instance: t.instance, talking: t.talking, line: t.line, kept: t.kept }))
  check('with places free, the token carries a microphone', true, sources(await token(A)).includes(MIC))
  // Video published as the microphone (S39, 0.10.0 K7) is taken down before it's counted: no place to talk
  await join(E)
  await lkWebhook({ event: 'track_published', id: `EV_vidmic_${Date.now()}`, room: { name: shop.id }, participant: { sid: sid[E.id], identity: E.id }, track: { sid: 'TR_vid_mic', source: 'MICROPHONE', type: 'VIDEO', width: 320, height: 180, mimeType: 'video/VP8' } })
  await sleep(300)
  check('video published as the microphone (S39): it takes no place to talk', [], (await talk()).talking)
  await lkLeft(shop.id, E, sid[E.id], 'CLIENT_INITIATED'); delete sid[E.id]
  await join(A); await join(B)
  await say(A, false); await sleep(150)
  await say(B, false); await sleep(300)
  check('unmuting takes a place, first taken first', ['' + A.id, B.id], (await talk()).talking)
  check('everyone who can see the channel hears its places', true, talkHeard.some((t) => t.channelId === shop.id && t.talking.length === 2))
  check('at its number, someone joining gets no microphone in their token', false, sources(await token(C)).includes(MIC))
  check('…but a moderator (Mute members) does: never held', true, sources(await token(Mo)).includes(MIC))
  await join(C)
  await say(C, false); await sleep(300)
  check('unmuting in a full channel: no place, and you\'re told why', [[A.id, B.id], 1, 2], [(await talk()).talking, held[C.id].length, held[C.id][0]?.limit])
  // Push to talk's key asks for a place at once (POST …/voice/talk)
  check('asking for a place with every one taken: held (push to talk offers the line)', [409, 'held'], await http(C.cookie, 'POST', `${base}/${shop.id}/voice/talk`).then((r) => [r.status, r.json.reason]))
  check('…someone with a place, or never held, is fine', [204], [(await http(A.cookie, 'POST', `${base}/${shop.id}/voice/talk`)).status])
  // Sounds in a full channel are for people with a place (or never held)
  const fakeSound = '00000000-0000-4000-8000-000000000000'
  check('a soundboard sound from someone held out: refused', [403, 'NO_PLACE'], await http(C.cookie, 'POST', `${base}/${shop.id}/voice/sound`, { soundId: fakeSound }).then((r) => [r.status, r.json.code]))
  check('…from someone with a place it goes on to the sound itself', 404, (await http(A.cookie, 'POST', `${base}/${shop.id}/voice/sound`, { soundId: fakeSound })).status)
  // Sound sent as a camera (a page naming its voice a video) is taken down, and isn't a camera
  await lkWebhook({ event: 'track_published', id: `EV_cam_audio_${Date.now()}`, room: { name: shop.id }, participant: { sid: sid[C.id], identity: C.id }, track: { sid: 'TR_fake_cam', source: 'CAMERA', type: 'AUDIO' } })
  await sleep(300)
  check('an audio track published as a camera: not taken for a camera', false, (await http(A.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id].find((p) => p.userId === C.id)?.camera)

  // ------------------------------------------------------------ the line
  const line = (u, inLine) => http(u.cookie, 'PUT', `${base}/${shop.id}/voice/line`, { in: inLine })
  check('only people in the call get in line', 409, (await line(D, true)).status)
  await join(D)
  check('someone holding a place has no line to join', 409, (await line(A, true)).status)
  const inLine = await line(C, true)
  await line(D, true)
  check('Let me talk next: in line, in order', [200, [C.id, D.id]], [inLine.status, (await talk()).line.map((l) => l.userId)])
  check('a moderator is never in it', 409, (await join(Mo), await line(Mo, true)).status)
  await say(Mo, false); await sleep(300)
  const withMod = await talk()
  check('a moderator who unmutes talks outside the places', [[A.id, B.id], true, 0], [withMod.talking, withMod.free.includes(Mo.id), held[Mo.id]?.length ?? 0])

  await say(A, true); await sleep(400)
  let now = await talk()
  check('a speaker mutes: the place is kept for the first in line, about 15 seconds', [[B.id], C.id, true],
    [now.talking, now.kept?.userId, Math.abs(new Date(now.kept?.until ?? 0).getTime() - Date.now() - 15_000) < 2000])
  await say(D, false); await sleep(300)
  check('nobody else can take a kept place', [[B.id], 1], [(await talk()).talking, held[D.id].length])
  check('whoever it\'s kept for joins with a microphone; the next in line doesn\'t', [true, false], [sources(await token(C)).includes(MIC), sources(await token(D)).includes(MIC)])
  await say(C, false); await sleep(300)
  now = await talk()
  check('they unmute themselves and have it; they\'re out of the line', [[B.id, C.id], [D.id], null], [now.talking, now.line.map((l) => l.userId), now.kept])

  await lkLeft(shop.id, B, sid[B.id], 'CONNECTION_TIMEOUT'); await sleep(400)
  now = await talk()
  check('a speaker\'s connection drops: the place goes to the next in line', [[C.id], D.id], [now.talking, now.kept?.userId])
  const passed = await http(D.cookie, 'POST', `${base}/${shop.id}/voice/line/pass`)
  now = passed.json.talk
  // Free for whoever asks (slice 7b): people are held out, so someone new joins held out too and asks like them
  check('Pass: the place isn\'t kept, they\'re out of the line, and it\'s free for whoever asks first (no microphone in a newcomer\'s token)', [200, null, [], false], [passed.status, now?.kept, now?.line, sources(await token(E)).includes(MIC)])

  // ------------------------------------------------------------ two at once
  await join(E)
  await Promise.all([say(D, false), say(E, false)])
  await sleep(500)
  now = await talk()
  const winners = now.talking.filter((id) => id === D.id || id === E.id)
  check('two people take the last place at once: one has it, the other is held', [2, 1, 1],
    [now.talking.length, winners.length, (winners[0] === D.id ? held[E.id] : held[D.id]).length - (winners[0] === D.id ? 0 : 1)])
  const loser = winners[0] === D.id ? E : D

  // ------------------------------------------------------------ moderators
  await line(loser, true)
  const refusedOut = await http(A.cookie, 'DELETE', `${base}/${shop.id}/voice/line/${loser.id}`)
  check('a moderator takes someone out of the line, and only a moderator', [403, 'Taking someone out of the line takes Mute others.', 200, []],
    [refusedOut.status, refusedOut.json?.message, (await http(Mo.cookie, 'DELETE', `${base}/${shop.id}/voice/line/${loser.id}`)).status, (await talk()).line])
  await line(loser, true)
  const winner = winners[0] === D.id ? D : E
  await http(Mo.cookie, 'POST', `/api/servers/${serverId}/voice/members/${winner.id}`, { action: 'mute' }); await sleep(400)
  now = await talk()
  check('a moderator\'s Mute frees the place for the first in line', [false, loser.id], [now.talking.includes(winner.id), now.kept?.userId])
  await http(Mo.cookie, 'POST', `/api/servers/${serverId}/voice/members/${winner.id}`, { action: 'unmute' }); await sleep(400)
  check('…their unmute takes no kept place', [false], [(await talk()).talking.includes(winner.id)])
  await say(loser, false); await sleep(300)

  // ------------------------------------------------------------ LiveKit's own view
  await say(A, false); await sleep(300)
  check('a channel at its number again (C and the one who was in line)', 2, (await talk()).talking.length)
  await micTrack('track_published', shop.id, A, sid[A.id]); await sleep(300)
  check('a microphone LiveKit says went out, with no place free, takes none', false, (await talk()).talking.includes(A.id))
  await micTrack('track_unpublished', shop.id, C, sid[C.id]); await sleep(400)
  now = await talk()
  check('a microphone unpublished gives its place back', false, now.talking.includes(C.id))
  await say(A, true); await sleep(300)
  await micTrack('track_published', shop.id, C, sid[C.id]); await sleep(300)
  check('a microphone LiveKit says went out unmuted takes a free place', true, (await talk()).talking.includes(C.id))

  // ------------------------------------------------------------ the kept place runs out
  await say(D, false); await say(E, false); await sleep(300)
  now = await talk()
  const someone = [A, B, D, E].find((u) => !now.talking.includes(u.id) && u !== B)
  const inCall = (await http(A.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id].map((p) => p.userId)
  if (someone && inCall.includes(someone.id)) {
    await line(someone, true)
    const leaving = now.talking[0]
    await say(users.find((u) => u.id === leaving), true); await sleep(400)
    check('a place frees, kept for the one in line', someone.id, (await talk()).kept?.userId)
    await sleep(15_600)
    now = await talk()
    check('15 seconds without unmuting: it goes on (nobody waits, so it\'s free) and they\'re out of the line', [null, []], [now.kept, now.line])
  }

  // ------------------------------------------------------------ the ceiling, and stages
  const lower = await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 1 })
  now = await talk()
  check('the ceiling below a channel\'s own: the lower holds, at once', [200, 1, 2, 1], [lower.status, now.limit, now.own, now.instance])
  await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 6 })
  await http(O.cookie, 'POST', `${base}/${stage.id}/stage`, { topic: 'Q&A' })
  check('a stage has no places: its speakers are chosen', null, (await http(O.cookie, 'GET', `${base}/${stage.id}/voice/talk`)).json.talk)
  const voice = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
  check('the server\'s calls carry each voice channel\'s places', [true, false], [!!voice.talk?.[shop.id], !!voice.talk?.[stage.id]])

  // ------------------------------------------------------------ joining again with more than allowed, and disguised sound
  const inShop = async () => (await http(A.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id]?.map((p) => p.userId) ?? []
  if (!(await inShop()).includes(E.id)) await join(E)
  await http(Mo.cookie, 'POST', `/api/servers/${serverId}/voice/members/${E.id}`, { action: 'mute' }); await sleep(300)
  const rejoin = (u, sources) => lkWebhook({ event: 'participant_joined', id: `EV_rj_${u.id}_${Date.now()}`, room: { name: shop.id },
    participant: { sid: `PA_rj_${u.id}_${Date.now()}`, identity: u.id, joinedAtMs: String(Date.now()), permission: { canPublishSources: sources, canSubscribe: true, canPublish: sources.length > 0 } } })
  await rejoin(E, [])
  await sleep(300)
  check('joining again within the call with no more than allowed: still in it', true, (await inShop()).includes(E.id))
  await rejoin(E, ['MICROPHONE'])
  await sleep(400)
  check('…joining again with a microphone a moderator\'s mute took away (a kept token): out of the call', false, (await inShop()).includes(E.id))
  await http(Mo.cookie, 'POST', `/api/servers/${serverId}/voice/members/${E.id}`, { action: 'unmute' }).catch(() => {})
  if (!(await inShop()).includes(D.id)) await join(D)
  const disguise = (n) => lkWebhook({ event: 'track_published', id: `EV_dis_${n}_${Date.now()}`, room: { name: shop.id }, participant: { sid: sid[D.id], identity: D.id }, track: { sid: `TR_dis_${n}`, source: 'SCREEN_SHARE', type: 'AUDIO' } })
  await disguise(1); await sleep(300)
  check('a first audio track published as a screen: taken down, and they stay', true, (await inShop()).includes(D.id))
  await disguise(2); await sleep(400)
  check('…a second in the same call: out of the call', false, (await inShop()).includes(D.id))
  // …and kept out of it a minute (0.10.0, K7): the token refused, saying why; then the minute is up
  check('…and kept out of that call a minute: the token refused, saying why', [403, 'video-limit'], await token(D).then((r) => [r.status, r.json.reason]))
  const strikes = new (createRequire(import.meta.url)('ioredis'))(envVar('REDIS_URL'))
  await strikes.del(`voicestrikeout:${shop.id}:${D.id}`)
  strikes.disconnect()

  // ------------------------------------------------------------ leaving
  for (const u of [A, B, C, D, E, Mo]) if (sid[u.id]) await lkLeft(shop.id, u, sid[u.id], 'CLIENT_INITIATED')
  await sleep(400)
  check('everyone left: no places, no line', { talking: [], line: [], kept: null }, await talk().then((t) => ({ talking: t.talking, line: t.line, kept: t.kept })))

  // ------------------------------------------------------------ held out until they ask (slice 7b)
  for (const u of [A, B, C]) await join(u)
  await say(A, false); await say(B, false); await sleep(400)
  check('two take the places; the third, there already, is held out (no microphone even in a fresh token)', [[A.id, B.id], false], [(await talk()).talking, sources(await token(C)).includes(MIC)])
  await say(A, true); await sleep(600)
  now = await talk()
  check('a speaker mutes with nobody in line: the place is free', [[B.id], null], [now.talking, now.kept])
  check('…but whoever is held out isn\'t given the microphone back: they ask for it', false, sources(await token(C)).includes(MIC))
  check('…and someone new while anyone is held out joins held out too', false, sources(await token(D)).includes(MIC))
  await say(C, false); await sleep(400)
  check('asking (an unmute) takes the free place, and the microphone comes with it', [[B.id, C.id], true], [(await talk()).talking, sources(await token(C)).includes(MIC)])
  // Said on the way in, before LiveKit says they're here
  const heldBefore = held[D.id].length
  await token(D)
  await say(D, false)
  await join(D); await sleep(500)
  check('an unmute said on the way in, before LiveKit has them: answered as they arrive (every place taken: voice:held)', [1, false], [held[D.id].length - heldBefore, (await talk()).talking.includes(D.id)])
  // A (held out since C took the last place) leaves and comes back unmuted, with a place free
  await lkLeft(shop.id, A, sid[A.id], 'CLIENT_INITIATED')
  await say(B, true); await sleep(600)
  await token(A)
  await say(A, false)
  await join(A); await sleep(500)
  check('…and with a place free, it\'s theirs as they arrive', true, (await talk()).talking.includes(A.id))
  for (const u of [A, B, C, D]) await lkLeft(shop.id, u, sid[u.id], 'CLIENT_INITIATED')
  await sleep(400)

  // ------------------------------------------------------------ people in one call (slice 7b)
  const sized = (await http(O.cookie, 'GET', '/api/instance/voice')).json
  const ps = sized.channelPeopleSize
  check('Instance admin hears the ceiling on people in one call, and how it\'s worked out: budget ÷ talking + 1, to the nearest 5', [true, true, true],
    [Number.isInteger(sized.callChannelPeople) && sized.callChannelPeople >= 2, ps?.budget > 0 && ps?.talking === 6, ps?.proposed === Math.min(2000, Math.max(2, Math.round((ps?.budget / ps?.talking + 1) / 5) * 5))])
  check('…from 2 to 2000, set with Manage access', [400, 400, 403],
    [(await http(O.cookie, 'PATCH', '/api/instance', { callChannelPeople: 1 })).status, (await http(O.cookie, 'PATCH', '/api/instance', { callChannelPeople: 2001 })).status,
      (await http(A.cookie, 'PATCH', '/api/instance', { callChannelPeople: 5 })).status])
  const setPeople = await http(O.cookie, 'PATCH', '/api/instance', { callChannelPeople: 3 })
  check('an Admin sets it; a member\'s server says it; nobody signed out is told it', [200, 3, 3, undefined],
    [setPeople.status, (await http(O.cookie, 'GET', '/api/instance/voice')).json.callChannelPeople, (await http(A.cookie, 'GET', `/api/servers/${serverId}/me`)).json.channelPeopleCeiling,
      (await http(null, 'GET', '/api/instance')).json.instance.callChannelPeople])
  check('…and what the two numbers send at most: talking × (people − 1)', 12, (await http(O.cookie, 'GET', '/api/instance/voice')).json.channelPeopleSize?.budgetNow)
  const limitTo = (n) => http(O.cookie, 'PATCH', `${base}/${shop.id}`, { memberLimit: n })
  check('a channel\'s own number stays under it', [400, 200, 400], [(await limitTo(4)).status, (await limitTo(3)).status,
    (await http(O.cookie, 'POST', base, { name: 'too-big', type: 'voice', memberLimit: 4 })).status])
  await limitTo(null)
  const fullHeard = heard(D, 'voice:full')
  for (const u of [A, B, C]) await join(u)
  check('a call at it: joining says so', [403, 'call-full', true], await token(D).then((r) => [r.status, r.json.reason, /takes 3 people at most/.test(r.json.message)]))
  check('…to a moderator too: it\'s the machine\'s', 403, (await token(Mo)).status)
  check('someone in it joining again is fine', 200, (await token(A)).status)
  const inShopNow = async () => (await http(A.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id]?.map((p) => p.userId) ?? []
  await join(D); await sleep(500)
  check('reaching LiveKit anyway (a token from before it filled): taken out at the join, and told why', [false, 1, 3], [(await inShopNow()).includes(D.id), fullHeard.length, fullHeard[0]?.limit])
  await lkLeft(shop.id, C, sid[C.id], 'CLIENT_INITIATED'); await sleep(300)
  check('someone leaves: room again', 200, (await token(D)).status)
  check('…held a moment for whoever was given it: a second token at once is refused', 403, (await token(E)).status)
  await join(D); await sleep(300)
  check('…and they arrive', true, (await inShopNow()).includes(D.id))
  // Places held for others on their way count at LiveKit's join too; a held place lasts 10 s and asking again doesn't renew it
  await lkLeft(shop.id, B, sid[B.id], 'CLIENT_INITIATED'); await sleep(300)
  check('a place free again: a token holds it', 200, (await token(E)).status)
  await join(C); await sleep(300)
  check('…someone reaching LiveKit without one meanwhile is taken out (the place is held for whoever was given it)', false, (await inShopNow()).includes(C.id))
  await sleep(6000)
  check('…asking again a few seconds later still has it, and doesn\'t renew it', 200, (await token(E)).status)
  await sleep(4800)
  check('…10 s after it was first held, it\'s gone: the place is anyone\'s', 200, (await token(C)).status)
  await join(C); await sleep(300)
  const side = (await http(O.cookie, 'POST', base, { name: 'side-call', type: 'voice' })).json.channel
  await join(E, side.id); await sleep(300)
  check('a moderator can\'t move someone into a full call', [409, 'call-full'], await http(Mo.cookie, 'POST', `/api/servers/${serverId}/voice/members/${E.id}`, { action: 'move', channelId: shop.id }).then((r) => [r.status, r.json.reason]))
  // A stage: what its speakers leave room for. 2 talking × (3 − 1) = 4 voices sent: one on stage to 4 others, two to 2
  await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 2 })
  await http(O.cookie, 'POST', `${base}/${stage.id}/stage`, { topic: 'Q&A' }).catch(() => {})
  for (const u of [O, A, B, D]) await join(u, stage.id)
  await sleep(300)
  const fifth = await token(E, stage.id)
  await join(E, stage.id); await sleep(300)
  const sixth = await token(C, stage.id)
  check('a stage with one on it has room for 5 here (4 voices sent at most): the fifth joins, the sixth is told so', [200, 403, 'call-full', true],
    [fifth.status, sixth.status, sixth.json.reason, /with 1 on stage, it has room for 5/.test(sixth.json.message)])
  check('…and a second speaker with five listening would pass it: refused', [409, 'stage-full'], await http(O.cookie, 'PUT', `${base}/${stage.id}/stage/speakers/${A.id}`).then((r) => [r.status, r.json.reason]))
  await http(O.cookie, 'DELETE', `${base}/${stage.id}/stage`).catch(() => {})
  for (const u of [O, A, B, D, E]) await lkLeft(stage.id, u, sid[u.id], 'CLIENT_INITIATED').catch(() => {})

  // ------------------------------------------------------------ a call too big for everyone to talk within the budget (slice 7b)
  // 2 talking × (4 − 1) = 6 voices: a call of 3 all talking fits (3 × 2), one of 4 doesn't (4 × 3)
  await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 2, callChannelPeople: 4 })
  const crowd = (await http(O.cookie, 'POST', base, { name: 'crowd-call', type: 'voice' })).json.channel
  const crowdTalk = async () => (await http(O.cookie, 'GET', `${base}/${crowd.id}/voice/talk`)).json.talk
  for (const u of [A, B]) await join(u, crowd.id)
  check('a small call (everyone talking would fit): the third joins with a microphone though nobody has asked', true, sources(await token(C, crowd.id)).includes(MIC))
  await join(C, crowd.id); await sleep(300)
  check('…a fourth would make it too big: no microphone without a place', false, sources(await token(D, crowd.id)).includes(MIC))
  await join(D, crowd.id); await sleep(400)
  check('…and once they\'re in, nobody without a place keeps one, so a silent unmute carries nothing: they ask', [[], false, false],
    [(await crowdTalk()).talking, sources(await token(A, crowd.id)).includes(MIC), sources(await token(C, crowd.id)).includes(MIC)])
  await say(A, false); await sleep(400)
  check('asking (an unmute) takes a place and its microphone', [[A.id], true], [(await crowdTalk()).talking, sources(await token(A, crowd.id)).includes(MIC)])
  for (const u of [A, B, C, D]) await lkLeft(crowd.id, u, sid[u.id], 'CLIENT_INITIATED').catch(() => {})
  await http(O.cookie, 'PATCH', '/api/instance', { callTalking: 6, callChannelPeople: null })
  check('"Use this machine\'s proposal": back to the machine\'s number', [null, false], [(await query(`select call_channel_people from instance_settings where id = 1`))[0].call_channel_people,
    (await http(O.cookie, 'GET', '/api/instance/voice')).json.own?.callChannelPeople])
} finally {
  await http(O.cookie, 'PATCH', '/api/instance', { callTalking: before.call_talking ?? undefined }).catch(() => {})
  if (before.call_talking === null) await query(`update instance_settings set call_talking = null where id = 1`)
  await query(`update instance_settings set call_channel_people = $1 where id = 1`, [before.call_channel_people])
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
