// Voice invitations (3.13, 3.14) and moderation in calls (3.11, 3.12):
// inviting people who can join (a DM card, a toast, ending when the call
// empties); muting, deafening, disconnecting and moving people, with the
// rank rule and channel moderators, enforced in the join token, told to
// them and audited; and losing access (a kick, a channel going private, a
// role losing Join voice) taking people out of calls at once, and (0.10.0, S14) a token kept from before any of
// those, or a ban or a timeout, not getting them back in when LiveKit says they joined with it.
// Needs LiveKit (docker compose up -d livekit) and LIVEKIT_* set.
import { check, cleanupLeftovers, connect, deleteAccount, finish, http, joinByInvite, lkJoined, lkLeft, query, signUp, sleep, seededRole } from './helpers.mjs'
// A permission set past 2^31 (0.9.11) is beyond JavaScript's 32-bit &: BigInt, sent as a string.
const without = (set, bit) => (BigInt(set) & ~BigInt(bit)).toString()

const P = 'it-voicemod'
if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))
const CONNECT_VOICE = 1 << 6

const O = await signUp(P, 'owner', 'Theo Owner'), Mi = await signUp(P, 'min', 'Jonas Min'), Mo = await signUp(P, 'mod', 'Priya Mod'),
  U = await signUp(P, 'u', 'Nadia User'), V = await signUp(P, 'v', 'Ines User'), N = await signUp(P, 'chanmod', 'Kofi Chanmod'),
  X = await signUp(P, 'outsider', 'Oskar Out'), Bn = await signUp(P, 'banned', 'Bea Banned'), Tm = await signUp(P, 'timedout', 'Tove Timed')
const users = [O, Mi, Mo, U, V, N, X, Bn, Tm]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, Mi, Mo, U, V, N, Bn, Tm)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const role = (kind) => seededRole(roles, kind)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${role('provost').id}/members/${Mi.id}`)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${role('proctor').id}/members/${Mo.id}`)
  const hangout = (await http(O.cookie, 'POST', base, { name: 'hangout', type: 'voice' })).json.channel
  const standup = (await http(O.cookie, 'POST', base, { name: 'standup', type: 'voice', memberLimit: 1 })).json.channel
  const backroom = (await http(O.cookie, 'POST', base, { name: 'backroom', type: 'voice', isPrivate: true })).json.channel

  const socketOf = {}
  for (const u of [O, U, V, N]) { socketOf[u.id] = await connect(u); sockets.push(socketOf[u.id]) }
  const heard = (u, event) => { const got = []; socketOf[u.id].on(event, (e) => got.push(e)); return got }
  const vInvites = heard(V, 'voice:invite'), vNotes = heard(V, 'notification'), vEnded = heard(V, 'voice:invites_ended')
  const uModerated = heard(U, 'voice:moderated'), vModerated = heard(V, 'voice:moderated'), oStates = heard(O, 'voice:state_update')
  const inVoice = async (who = O) => {
    const state = (await http(who.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels
    return Object.fromEntries(Object.entries(state).map(([id, ps]) => [id, ps.map((p) => p.userId)]))
  }
  const person = async (userId, channelId = hangout.id) => (await http(O.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[channelId]?.find((p) => p.userId === userId)

  // ------------------------------------------------------------ invitations (3.13)
  const invite = (who, userId, channelId = hangout.id) => http(who.cookie, 'POST', `${base}/${channelId}/voice/invite`, { userId })
  check('only people in the call invite to it', 409, (await invite(U, V.id)).status)
  const uJoin = await lkJoined(hangout.id, U)
  const invitable = (await http(U.cookie, 'GET', `${base}/${hangout.id}/voice/invitable`)).json.userIds
  check('who could be invited: members who can join, not you', [true, false, false], [invitable.includes(V.id), invitable.includes(U.id), invitable.includes(X.id)])
  check('…not someone outside the server', 404, (await invite(U, X.id)).status)
  check('…not yourself', 400, (await invite(U, U.id)).status)
  const sent = await invite(U, V.id)
  await sleep(400)
  check('invite someone', 201, sent.status)
  check('they get a toast with the call', [1, 'hangout', 'Workshop', 'Nadia User'],
    [vInvites.length, vInvites[0]?.channelName, vInvites[0]?.serverName, vInvites[0]?.from.name])
  check('…and a direct message notification', [true], vNotes.filter((n) => n.dm && n.messageId === sent.json.messageId).map((n) => n.dm))
  const card = async () => (await http(V.cookie, 'GET', `/api/dms/${sent.json.dmChannelId}/messages`)).json.messages.find((m) => m.id === sent.json.messageId)?.voiceInvite
  check('the DM from them carries the card', { serverId, serverName: 'Workshop', channelId: hangout.id, channelName: 'hangout', endedAt: null }, await card())
  const again = await invite(U, V.id)
  check('inviting again while it is open sends nothing new', [200, sent.json.messageId], [again.status, again.json.messageId])
  await lkLeft(hangout.id, U, uJoin.sid)
  await sleep(400)
  check('the call emptied: the invitation ended, live', [hangout.id], vEnded.map((e) => e.channelId))
  check('…and for good on the card', true, !!(await card())?.endedAt)
  const u2 = await lkJoined(hangout.id, U)
  const fresh = await invite(U, V.id)
  check('a new call, a new invitation', [201, true], [fresh.status, fresh.json.messageId !== sent.json.messageId])
  check('people who cannot join a private channel cannot be invited to it', 404, (await lkJoined(backroom.id, O), await invite(O, V.id, backroom.id)).status)

  // ------------------------------------------------------------ moderation (3.11)
  await lkJoined(hangout.id, V)
  await lkJoined(hangout.id, Mi)
  await lkJoined(hangout.id, Mo)
  await sleep(300)
  const act = (who, target, body) => http(who.cookie, 'POST', `/api/servers/${serverId}/voice/members/${target.id}`, body)
  // bit: server MUTE_MEMBERS refused
  check('members cannot mute others', 403, (await act(V, U, { action: 'mute' })).status)
  check('nobody acts on themselves this way', 400, (await act(Mo, Mo, { action: 'mute' })).status)
  // bit: server MUTE_MEMBERS granted
  check('a Moderator mutes someone', 204, (await act(Mo, U, { action: 'mute' })).status)
  await sleep(300)
  check('…for everyone: the channel is told', true, oStates.some((s) => s.userId === U.id && s.serverMuted))
  check('…and they are told who', [['mute', 'Priya Mod', 'hangout']], uModerated.map((m) => [m.action, m.by?.name, m.channelName]))
  check('…the list says so', [true, false], await person(U.id).then((p) => [p?.serverMuted, p?.serverDeafened]))
  const token = (who, channelId = hangout.id) => http(who.cookie, 'POST', `${base}/${channelId}/voice`).then((r) => claims(r.json.token).video)
  check('…and their join token cannot send audio (a camera is separate: Stop video)', [false, true], await token(U).then((g) => [g.canPublishSources.includes('microphone'), g.canSubscribe]))
  const [audit] = await query(`select action, target_user_id, details from audit_log where server_id = $1 and action like 'voice.%' order by created_at desc limit 1`, [serverId])
  check('…audited', ['voice.mute', U.id, 'hangout'], [audit?.action, audit?.target_user_id, audit?.details?.channel])
  await lkLeft(hangout.id, U, u2.sid)
  await lkJoined(hangout.id, U)
  check('a moderator mute lasts when they rejoin', true, (await person(U.id))?.serverMuted)
  check('the rank rule: not someone ranked above you', 403, (await act(Mo, Mi, { action: 'mute' })).status)
  await lkJoined(hangout.id, O)
  check('…nor the Master', 403, (await act(Mi, O, { action: 'mute' })).status)
  check('unmute them', [204, false], [(await act(Mo, U, { action: 'unmute' })).status, (await person(U.id))?.serverMuted])
  // Deafening is its own permission (0.10.0, K2): Mute members alone mutes, and doesn't deafen
  const muter = (await http(O.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Muter', permissions: String(1 << 8) })).json.role
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${muter.id}/members/${V.id}`)
  // bit: server DEAFEN_MEMBERS refused
  check('with Mute members alone, no deafening', [403, false], [(await act(V, U, { action: 'deafen' })).status, (await person(U.id))?.serverDeafened])
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${muter.id}`)
  // bit: server DEAFEN_MEMBERS granted
  check('deafen them: muted too, for everyone', [204, true, true], [(await act(Mo, U, { action: 'deafen' })).status, (await person(U.id))?.serverDeafened, (await person(U.id))?.serverMuted])
  check('…and their token hears nothing', [false, false], await token(U).then((g) => [g.canPublishSources.includes('microphone'), g.canSubscribe]))
  check('undeafen: back to normal', [204, false, false], [(await act(Mo, U, { action: 'undeafen' })).status, (await person(U.id))?.serverDeafened, (await person(U.id))?.serverMuted])
  check('someone not in a call here', 404, (await act(Mo, X, { action: 'mute' })).status)

  // Channel moderators (4.6): the people in their channel who don't hold the permission.
  await http(O.cookie, 'PUT', `${base}/${hangout.id}/moderators/${N.id}`)
  await lkJoined(hangout.id, N)
  check('a channel moderator mutes someone in their channel', 204, (await act(N, V, { action: 'mute' })).status)
  check('…not someone who could mute them back', 403, (await act(N, Mo, { action: 'mute' })).status)
  await act(N, V, { action: 'unmute' })

  // Moving: where to must be a voice channel they (and you) can join.
  check('moving to where they are', 400, (await act(Mo, V, { action: 'move', channelId: hangout.id })).status)
  check('…to a text channel', 404, (await act(Mo, V, { action: 'move', channelId: created.defaultChannelId })).status)
  check('…to a private channel they cannot see', 403, (await act(O, V, { action: 'move', channelId: backroom.id })).status)
  // bit: server MOVE_MEMBERS refused
  check('members cannot move people', 403, (await act(V, U, { action: 'move', channelId: standup.id })).status)
  // standup takes one person: someone's already there.
  await lkJoined(standup.id, N)
  check('a member cannot get into the full channel', 403, (await http(U.cookie, 'POST', `${base}/${standup.id}/voice`)).status)
  uModerated.length = 0
  // bit: server MOVE_MEMBERS granted
  check('move someone', 204, (await act(Mo, U, { action: 'move', channelId: standup.id })).status)
  await sleep(300)
  check('…their app is told where to', [['move', standup.id, 'standup', 'Priya Mod']], uModerated.map((m) => [m.action, m.toChannelId, m.toChannelName, m.by?.name]))
  check('…and may join it though it is full', 200, (await http(U.cookie, 'POST', `${base}/${standup.id}/voice`)).status)
  await lkJoined(standup.id, U)
  check('…once they do, they are there and not in the old call', [true, false],
    [((await inVoice())[standup.id] ?? []).includes(U.id), ((await inVoice())[hangout.id] ?? []).includes(U.id)])
  await lkJoined(hangout.id, U)
  await lkJoined(hangout.id, N)

  check('disconnect someone', 204, (await act(Mo, V, { action: 'disconnect' })).status)
  await sleep(300)
  check('…they are out of the call', false, ((await inVoice())[hangout.id] ?? []).includes(V.id))
  check('…and told who did it', true, vModerated.some((m) => m.action === 'disconnect' && m.by?.name === 'Priya Mod'))
  const logged = (await query(`select action from audit_log where server_id = $1 and action like 'voice.%' order by created_at`, [serverId])).map((r) => r.action)
  check('every action is audited', ['voice.mute', 'voice.unmute', 'voice.deafen', 'voice.undeafen', 'voice.mute', 'voice.unmute', 'voice.move', 'voice.disconnect'], logged)

  // ------------------------------------------------------------ losing access (part 4)
  vModerated.length = 0
  await lkJoined(hangout.id, V)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${V.id}`)
  await sleep(300)
  check('a kick takes them out of the call at once', [false, 'removed'], [((await inVoice())[hangout.id] ?? []).includes(V.id), vModerated[0]?.action])
  // A token kept doesn't run out (LiveKit hands each connection a fresh one as it joins): LiveKit saying they joined again with the one
  // they had is checked as the token route checks (0.10.0, S14)
  await lkJoined(hangout.id, V)
  check('…and joining again with the token they had gets them nothing', false, ((await inVoice())[hangout.id] ?? []).includes(V.id))
  await lkJoined(hangout.id, X)
  check('…nor does someone who was never a member', false, ((await inVoice())[hangout.id] ?? []).includes(X.id))
  await lkJoined(hangout.id, Bn)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${Bn.id}`, { reason: 'voice' })
  await sleep(300)
  await lkJoined(hangout.id, Bn)
  check('a ban: joining again with a token from before gets them nothing', false, ((await inVoice())[hangout.id] ?? []).includes(Bn.id))
  await lkJoined(hangout.id, Tm)
  check('(someone in the call)', true, ((await inVoice())[hangout.id] ?? []).includes(Tm.id))
  await http(O.cookie, 'POST', `/api/servers/${serverId}/members/${Tm.id}/timeout`, { minutes: 10 })
  await sleep(300)
  check('a timeout takes them out', false, ((await inVoice())[hangout.id] ?? []).includes(Tm.id))
  await lkJoined(hangout.id, Tm)
  check('…and a token from before gets them nothing while it lasts', false, ((await inVoice())[hangout.id] ?? []).includes(Tm.id))
  uModerated.length = 0
  await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { isPrivate: true })
  await sleep(300)
  check('the channel going private: those not let in leave the call', [false, true, 'removed'],
    [((await inVoice())[hangout.id] ?? []).includes(U.id), ((await inVoice())[hangout.id] ?? []).includes(Mo.id) || ((await inVoice())[hangout.id] ?? []).includes(O.id), uModerated[0]?.action])
  await lkJoined(hangout.id, U)
  check('…and back with a token from before, they are turned away', false, ((await inVoice())[hangout.id] ?? []).includes(U.id))
  await http(O.cookie, 'PATCH', `${base}/${hangout.id}`, { isPrivate: false })
  await lkJoined(standup.id, U)
  const everyone = roles.find((r) => r.isEveryone)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: without(everyone.permissions, CONNECT_VOICE) })
  await sleep(300)
  check('@everyone losing Join voice: they leave the call', false, ((await inVoice())[standup.id] ?? []).includes(U.id))
  await lkJoined(standup.id, U)
  check('…and back with a token from before, they are turned away', false, ((await inVoice())[standup.id] ?? []).includes(U.id))
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: everyone.permissions })
  check('the Master stays', true, ((await inVoice())[hangout.id] ?? []).includes(O.id))

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.close()
  for (const u of users) await deleteAccount(u)
}
await finish()
