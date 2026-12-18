// 0.9.11: stage rooms. A call with an audience: Manage stage starts it with
// a topic, ends it and brings people on and off; the audience joins to
// listen and raises a hand with Request to speak; a text chat sits beside
// it. Needs voice set up (LiveKit's key and secret; no LiveKit running:
// joins are told to this server the way LiveKit's webhooks tell it).
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, lkJoined, lkLeft, seededRole } from './helpers.mjs'

const P = 'it-stage'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Stage Owner'), M = await signUp(P, 'mod', 'Stage Mod'), A = await signUp(P, 'a', 'Stage Ines'), B = await signUp(P, 'b', 'Stage Bo')
const sockets = []
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
const MIC = 'microphone'
let serverId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Stage Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M, A, B)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.position === 0), moderator = seededRole(roles, 'proctor')
  await http(O.cookie, 'PUT', `${base}/roles/${moderator.id}/members/${M.id}`)
  const enabled = (await http(O.cookie, 'GET', `${base}/voice`)).json.enabled

  const made = await http(O.cookie, 'POST', `${base}/channels`, { name: 'town-hall', type: 'stage' })
  check('a stage is a kind of channel', [201, 'stage'], [made.status, made.json?.channel?.type])
  const stage = made.json.channel.id, s = `${base}/channels/${stage}`
  const os = await connect(O), as = await connect(A)
  sockets.push(os, as)
  const heard = []
  as.on('stage:updated', (e) => heard.push(e))
  const join = (who) => http(who.cookie, 'POST', `${s}/voice`)
  const state = async (who = A) => (await http(who.cookie, 'GET', `${s}/stage`)).json.stage

  check('nothing on: no stage state', [false, [], []], (({ live, speakers, hands }) => [live, speakers, hands])(await state()))
  if (!enabled) {
    check('voice isn’t set up on this instance: the rest needs it', true, true)
  } else {
    // ------------------------------------------------------------ nothing on
    check('with nothing on, a member can’t join', [403, 'stage-off'], (({ status, json }) => [status, json?.reason])(await join(A)))
    // bit: server MANAGE_STAGE refused
    check('…and can’t start it', 403, (await http(A.cookie, 'POST', `${s}/stage`, { topic: 'Mine' })).status)
    check('a topic is needed', 400, (await http(M.cookie, 'POST', `${s}/stage`, {})).status)

    // ------------------------------------------------------------ going live
    const started = await http(M.cookie, 'POST', `${s}/stage`, { topic: 'October shop meeting', speakers: [O.id, 'not-a-member'] })
    // bit: server MANAGE_STAGE granted
    check('a moderator starts it with a topic, and is on stage with who they named', [201, true, 'October shop meeting', [M.id, O.id].sort()],
      [started.status, started.json?.stage?.live, started.json?.stage?.topic, [...(started.json?.stage?.speakers ?? [])].sort()])
    await sleep(150)
    check('everyone who can see the channel hears it’s live', [true, stage, serverId], [heard.at(-1)?.stage.live, heard.at(-1)?.channelId, heard.at(-1)?.serverId])
    check('it can’t be started twice', 409, (await http(M.cookie, 'POST', `${s}/stage`, { topic: 'Again' })).status)
    check('the server’s voice state lists the live stage', 'October shop meeting', (await http(A.cookie, 'GET', `${base}/voice`)).json.stages?.[stage]?.topic)

    // ------------------------------------------------------------ the audience and the stage
    const mj = await join(M)
    check('someone on stage joins with a microphone', [200, true, true], [mj.status, mj.json.canSpeak, claims(mj.json.token).video.canPublishSources.includes(MIC)])
    const aj = await join(A)
    check('the audience joins to listen: nothing to publish', [200, false, false], [aj.status, aj.json.canSpeak, claims(aj.json.token).video.canPublish])
    const mSid = (await lkJoined(stage, M)).sid, aSid = (await lkJoined(stage, A)).sid
    check('who is in the call', [M.id, A.id].sort(), (await http(A.cookie, 'GET', `${base}/voice`)).json.channels[stage].map((p) => p.userId).sort())

    // A hand
    const hand = (who, up) => http(who.cookie, 'PUT', `${s}/stage/hand`, { up })
    check('someone not in the call has no hand to raise', 409, (await hand(B, true)).status)
    // bit: server REQUEST_TO_SPEAK granted
    check('the audience raises a hand', [200, [A.id]], (({ status, json }) => [status, json?.stage?.hands])(await hand(A, true)))
    check('someone on stage doesn’t', 409, (await hand(M, true)).status)
    await http(O.cookie, 'PUT', `${base}/channels/${stage}/permissions/role/${everyone.id}`, { allow: '0', deny: String(2 ** 31) })
    // bit: server REQUEST_TO_SPEAK refused
    check('without Request to speak: no hand', 403, (await hand(A, true)).status)
    await http(O.cookie, 'PUT', `${base}/channels/${stage}/permissions/role/${everyone.id}`, { allow: '0', deny: '0' })

    // Bringing up and taking down
    const up = (who, target) => http(who.cookie, 'PUT', `${s}/stage/speakers/${target.id}`)
    const down = (who, target) => http(who.cookie, 'DELETE', `${s}/stage/speakers/${target.id}`)
    check('a member can’t bring anyone up', 403, (await up(A, A)).status)
    check('someone who isn’t in the call can’t be brought up', 404, (await up(M, B)).status)
    const brought = await up(M, A)
    check('brought up: on stage, hand down', [200, true, []], [brought.status, brought.json?.stage?.speakers.includes(A.id), brought.json?.stage?.hands])
    check('…and a new token would carry a microphone', true, claims((await join(A)).json.token).video.canPublishSources.includes(MIC))
    check('a member can’t take someone else down', 403, (await down(A, M)).status)
    check('anyone steps down themselves', [200, false], (({ status, json }) => [status, json?.stage?.speakers.includes(A.id)])(await down(A, A)))
    check('…and listens again', false, claims((await join(A)).json.token).video.canPublish)
    await hand(A, true)
    check('a moderator lowers a hand', [200, []], (({ status, json }) => [status, json?.stage?.hands])(await http(M.cookie, 'DELETE', `${s}/stage/hands/${A.id}`)))

    // The topic
    check('the topic changes', [200, 'The dust collector quote'], (({ status, json }) => [status, json?.stage?.topic])(await http(M.cookie, 'PATCH', `${s}/stage`, { topic: 'The dust collector quote' })))
    check('…not by a member', 403, (await http(A.cookie, 'PATCH', `${s}/stage`, { topic: 'Mine' })).status)

    // ------------------------------------------------------------ the chat beside it
    await emit(os, 'channel:join', { channelId: stage }); await emit(as, 'channel:join', { channelId: stage })
    const said = await emit(as, 'message:send', { channelId: stage, content: 'Is the quote in the notes?', nonce: crypto.randomUUID() })
    check('the stage has a text chat', true, said.success)
    check('…with history like any channel', ['Is the quote in the notes?'], (await http(O.cookie, 'GET', `${s}/messages`)).json.messages.map((m) => m.content))
    check('…and it doesn’t mark the channel unread in the list', false, (await http(O.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === stage).unread)

    // ------------------------------------------------------------ leaving, and ending
    await up(M, A)
    await lkLeft(stage, A, aSid)
    check('someone who leaves is off the stage', false, (await state()).speakers.includes(A.id))
    check('ending takes Manage stage', 403, (await http(A.cookie, 'DELETE', `${s}/stage`)).status)
    check('ended: nothing on', [204, false], [(await http(M.cookie, 'DELETE', `${s}/stage`)).status, (await state()).live])
    check('…and the chat stays', 1, (await http(O.cookie, 'GET', `${s}/messages`)).json.messages.length)
    check('a member can’t join again; who can start it can', [403, 200], [(await join(A)).status, (await join(M)).status])

    // A stage that empties is over
    await http(M.cookie, 'POST', `${s}/stage`, { topic: 'Second act' })
    await lkLeft(stage, M, mSid)
    await sleep(100)
    check('the last one out ends it', false, (await state()).live)
    check('the audit log has the start and the end', ['stage.end', 'stage.start'], [...new Set((await query(`select action from audit_log where server_id = $1 and action like 'stage.%'`, [serverId])).map((r) => r.action))].sort())
  }
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 400))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, M, A, B]) await deleteAccount(u)
  await finish()
}
