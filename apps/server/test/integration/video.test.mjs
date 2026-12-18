// Camera and screen sharing (0.5.0, part 3): the Video permission (on for
// @everyone by default) in the join token, the channel's screen-share
// places (the instance's screenSharesPerChannel), LiveKit's track webhooks
// saying whose camera and screen are on, and moderators stopping someone's
// video or screen share until they allow it again (3.45). Needs LiveKit and
// LIVEKIT_* set, like voice.test.mjs.
import { check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, lkJoined, lkLeft, lkWebhook, query, setRank, signUp, sleep, seededRole } from './helpers.mjs'
// A permission set past 2^31 (0.9.11) is beyond JavaScript's 32-bit &: BigInt, sent as a string.
const without = (set, bit) => (BigInt(set) & ~BigInt(bit)).toString()

const P = 'it-video'
const VIDEO = 1 << 20

if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !envVar('LIVEKIT_API_KEY')) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))
const track = (event, channelId, user, sid, source) =>
  lkWebhook({ event, id: `EV_${event}_${source}_${Date.now()}`, room: { name: channelId }, participant: { sid, identity: user.id }, track: { sid: `TR_${source}_${user.id}`, source, type: 'VIDEO', width: 640, height: 360 } })

const O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'member', 'Mara Member'), U = await signUp(P, 'user', 'Ines User'),
  Mo = await signUp(P, 'mod', 'Priya Mod')
const users = [O, M, U, Mo]
// The Admin changes the instance's setting (6.8).
await setRank(O.id, 'admin')
const sockets = []
const before = (await http(O.cookie, 'GET', '/api/instance')).json.instance.screenSharesPerChannel

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, M, U, Mo)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const everyone = roles.find((r) => r.isEveryone), moderator = seededRole(roles, 'proctor')
  check('new servers: @everyone has Video', VIDEO, everyone.permissions & VIDEO)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${moderator.id}/members/${Mo.id}`)
  const hangout = (await http(O.cookie, 'POST', base, { name: 'hangout', type: 'voice' })).json.channel

  // ------------------------------------------------------------ the join token
  const join = (who) => http(who.cookie, 'POST', `${base}/${hangout.id}/voice`)
  const res = await join(M)
  // bit: server VIDEO granted
  check('with Video: the microphone; a camera and a screen share each need a place (0.9.0)', [true, ['microphone']], [res.json.canVideo, claims(res.json.token).video.canPublishSources])
  const setEveryone = (bits) => http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: bits })
  await setEveryone(without(everyone.permissions, VIDEO))
  const noVideo = await join(M)
  // bit: server VIDEO refused
  check('without Video: the microphone only', [false, ['microphone']], [noVideo.json.canVideo, claims(noVideo.json.token).video.canPublishSources])
  await setEveryone(everyone.permissions)

  // ------------------------------------------------------------ screen-share places
  const screen = (who, method = 'POST') => http(who.cookie, method, `${base}/${hangout.id}/voice/screen`)
  const notIn = await screen(M)
  check('sharing needs you in the call', [409, 'not-in-call'], [notIn.status, notIn.json.reason])
  const mIn = await lkJoined(hangout.id, M), uIn = await lkJoined(hangout.id, U), oIn = await lkJoined(hangout.id, O)
  await sleep(300)
  check('someone in the call takes the place', 204, (await screen(M)).status)
  check('…asking again keeps it', 204, (await screen(M)).status)
  const taken = await screen(U)
  check('one screen share per channel by default: the next is told who is sharing', [409, 'taken', [M.id]], [taken.status, taken.json.reason, taken.json.sharing])
  check('holding the place: LiveKit may take the screen too', ['microphone', 'screen_share', 'screen_share_audio'], claims((await join(M)).json.token).video.canPublishSources)
  const camera = (who, method = 'POST') => http(who.cookie, method, `${base}/${hangout.id}/voice/camera`)
  check('a camera place too (0.9.0): LiveKit may take the camera', [204, ['microphone', 'camera', 'screen_share', 'screen_share_audio']], [(await camera(M)).status, claims((await join(M)).json.token).video.canPublishSources])
  check('giving the camera place back', [204, ['microphone', 'screen_share', 'screen_share_audio']], [(await camera(M, 'DELETE')).status, claims((await join(M)).json.token).video.canPublishSources])

  const uSocket = await connect(U)
  sockets.push(uSocket)
  const updates = []
  uSocket.on('voice:state_update', (p) => updates.push([p.userId, p.camera, p.screen]))
  const listed = async (who) => (await http(U.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[hangout.id]?.find((p) => p.userId === who.id)
  await track('track_published', hangout.id, M, mIn.sid, 'SCREEN_SHARE')
  await track('track_published', hangout.id, M, mIn.sid, 'CAMERA')
  await sleep(300)
  check('LiveKit says the camera and screen are on: everyone sees it', [true, true], await listed(M).then((p) => [p?.camera, p?.screen]))
  check('…live', [[M.id, false, true], [M.id, true, true]], updates)
  // 0.5.1: the first camera or share on the server made everyone's look on
  const neither = async (who) => listed(who).then((p) => [p?.camera, p?.screen])
  check('…and only theirs: the others still show neither', [[false, false], [false, false]], [await neither(U), await neither(O)])
  await track('track_unpublished', hangout.id, M, mIn.sid, 'SCREEN_SHARE')
  await sleep(300)
  check('the share ends: its place is free again', [false, true, 204], [(await listed(M))?.screen, (await listed(M))?.camera, (await screen(U)).status])
  check('giving it back by hand', 204, (await screen(U, 'DELETE')).status)
  check('…and someone else takes it', 204, (await screen(M)).status)

  // ------------------------------------------------------------ a share's name, and who is watching it
  const named = await http(M.cookie, 'POST', `${base}/${hangout.id}/voice/screen`, { name: '  Hollow   Knight\n' + 'x'.repeat(90), echo: true })
  await track('track_published', hangout.id, M, mIn.sid, 'SCREEN_SHARE')
  await sleep(300)
  const said = await listed(M)
  check('a share says what it is (one line, 60 characters at most) and whether its sound carries the call', [204, 60, true, true],
    [named.status, said?.screenName.length, said?.screenName.startsWith('Hollow Knight x'), said?.screenEcho])
  check('…and someone not sharing says nothing', ['', false], await listed(U).then((p) => [p?.screenName, p?.screenEcho]))
  const sharerSocket = await connect(M), otherSocket = await connect(O)
  sockets.push(sharerSocket, otherSocket)
  const watchers = [], overheard = []
  sharerSocket.on('voice:watchers', (e) => watchers.push(e))
  otherSocket.on('voice:watchers', (e) => overheard.push(e))
  check('watching someone who isn\'t sharing is refused', false, (await emit(uSocket, 'voice:watch', { userId: O.id })).success)
  check('…and so is watching your own', false, (await emit(sharerSocket, 'voice:watch', { userId: M.id })).success)
  check('choosing to watch a share', true, (await emit(uSocket, 'voice:watch', { userId: M.id })).success)
  await sleep(200)
  check('the person sharing is told who is watching', { channelId: hangout.id, userId: M.id, watchers: [U.id] }, watchers.at(-1))
  check('…and nobody else is', 0, overheard.length)
  await emit(otherSocket, 'voice:watch', { userId: M.id })
  await sleep(200)
  check('a second watcher', [O.id, U.id].sort(), [...(watchers.at(-1)?.watchers ?? [])].sort())
  await emit(uSocket, 'voice:watch', { userId: null })
  await sleep(200)
  check('someone stops watching', [O.id], watchers.at(-1)?.watchers)
  await track('track_unpublished', hangout.id, M, mIn.sid, 'SCREEN_SHARE')
  await sleep(300)
  check('the share ends: what it said goes with it', ['', false], await listed(M).then((p) => [p?.screenName, p?.screenEcho]))
  check('…and its next one starts with a plain name and nobody watching', [204, true], [(await screen(M)).status, (await emit(uSocket, 'voice:watch', { userId: M.id })).success])
  await sleep(200)
  check('…only the new watcher', [U.id], watchers.at(-1)?.watchers)
  await emit(uSocket, 'voice:watch', { userId: null })

  const patchInstance = (body) => http(O.cookie, 'PATCH', '/api/instance', body)
  check('the instance allows only 1, 2, 3, 5 or 10', 400, (await patchInstance({ screenSharesPerChannel: 4 })).status)
  check('two at once', [200, 2], await patchInstance({ screenSharesPerChannel: 2 }).then((r) => [r.status, r.json.instance?.screenSharesPerChannel]))
  check('…so a second person shares too', 204, (await screen(U)).status)
  const third = await screen(O)
  check('…but not a third', [409, 2], [third.status, third.json.sharing?.length])
  await screen(U, 'DELETE')
  await patchInstance({ screenSharesPerChannel: 1 })

  // ------------------------------------------------------------ moderators (3.45)
  const act = (who, target, action) => http(who.cookie, 'POST', `/api/servers/${serverId}/voice/members/${target.id}`, { action })
  check('without Mute others: no stopping video', 403, (await act(U, M, 'stop-video')).status)
  const mSocket = await connect(M)
  sockets.push(mSocket)
  const told = []
  mSocket.on('voice:moderated', (e) => told.push([e.action, e.by?.name]))
  check('a moderator stops their video', 204, (await act(Mo, M, 'stop-video')).status)
  await sleep(300)
  check('…everyone sees it', true, (await listed(M))?.serverVideoOff)
  check('…they are told', [['stop-video', 'Priya Mod']], told)
  check('…and they get no camera place until allowed', [403, 'moderated'], await camera(M).then((r) => [r.status, r.json.reason]))
  check('allowing it again', [204, 204, true], [(await act(Mo, M, 'allow-video')).status, (await camera(M)).status, claims((await join(M)).json.token).video.canPublishSources.includes('camera')])
  await camera(M, 'DELETE')
  check('a moderator stops a screen share', 204, (await act(Mo, M, 'stop-screen')).status)
  const stopped = await screen(M)
  check('…and they cannot share again until allowed', [403, 'moderated'], [stopped.status, stopped.json.reason])
  check('…and its place is free for others', 204, (await screen(O)).status)
  await screen(O, 'DELETE')
  check('allow screen sharing again', [204, 204], [(await act(Mo, M, 'allow-screen')).status, (await screen(M)).status])
  // Only the share's sound (the person sharing forgot what's playing): the picture carries on.
  check('without Mute others: no turning off a share\'s sound', 403, (await act(U, M, 'stop-screen-sound')).status)
  check('a moderator turns off a share\'s sound: LiveKit takes the screen without it', [204, ['microphone', 'screen_share']],
    [(await act(Mo, M, 'stop-screen-sound')).status, claims((await join(M)).json.token).video.canPublishSources])
  check('…they keep their place, and everyone sees the sound is off', [true, 204], [(await listed(M))?.serverScreenSoundOff, (await screen(M)).status])
  check('…it lasts across leaving and coming back, like a moderator\'s mute', ['microphone', 'screen_share'], claims((await join(M)).json.token).video.canPublishSources)
  check('…and stopping the whole share still works with its sound off', [204, 403], [(await act(Mo, M, 'stop-screen')).status, (await screen(M)).status])
  check('…allowing the share leaves the sound off', [204, 204, ['microphone', 'screen_share']],
    [(await act(Mo, M, 'allow-screen')).status, (await screen(M)).status, claims((await join(M)).json.token).video.canPublishSources])
  check('allowing the sound again', [204, ['microphone', 'screen_share', 'screen_share_audio'], false],
    [(await act(Mo, M, 'allow-screen-sound')).status, claims((await join(M)).json.token).video.canPublishSources, (await listed(M))?.serverScreenSoundOff])
  const audited = await query(`select action from audit_log where server_id = $1 and action like 'voice.%' order by created_at`, [serverId])
  check('in the audit log', ['voice.stop-video', 'voice.allow-video', 'voice.stop-screen', 'voice.allow-screen', 'voice.stop-screen-sound', 'voice.stop-screen', 'voice.allow-screen', 'voice.allow-screen-sound'], audited.map((r) => r.action))

  // ------------------------------------------------------------ a full reconnect (0.9.18)
  // LiveKit gives up on a dropped connection (its leave gives the places back), then the page's own full reconnect
  // comes in as a new session with the token it had and republishes the camera and the share: the places are taken
  // again, so the grants put on at the join keep them (the release run: part seven's grants took the camera down)
  const sources = async () => claims((await join(M)).json.token).video.canPublishSources
  const inCall = async () => !!(await listed(M))
  let mSid = mIn.sid, back = 0
  const drop = async () => { await lkLeft(hangout.id, M, mSid, 'CONNECTION_TIMEOUT'); await sleep(300) }
  const backWith = async (list) => {
    mSid = `PA_back_${++back}_${Date.now()}`
    await lkWebhook({ event: 'participant_joined', id: `EV_${mSid}`, room: { name: hangout.id },
      participant: { sid: mSid, identity: M.id, joinedAtMs: String(Date.now()), permission: { canSubscribe: true, canPublish: true, canPublishSources: list } } })
    await sleep(300)
  }
  const everything = ['MICROPHONE', 'CAMERA', 'SCREEN_SHARE', 'SCREEN_SHARE_AUDIO']
  const namedShare = () => http(M.cookie, 'POST', `${base}/${hangout.id}/voice/screen`, { name: 'Lathe cam', echo: true })
  check('a camera and a share on before the drop', [204, 204, ['microphone', 'camera', 'screen_share', 'screen_share_audio']], [(await camera(M)).status, (await namedShare()).status, await sources()])
  await drop()
  check('the dropped connection\'s leave gives the places back', [false, ['microphone']], [await inCall(), await sources()])
  await backWith(everything)
  check('back in with the camera and the share it had: both places taken again', [true, ['microphone', 'camera', 'screen_share', 'screen_share_audio']], [await inCall(), await sources()])
  check('…the share\'s place is theirs, not free for the next', 409, (await screen(U)).status)
  // (the reconnect republishes the share: LiveKit says so)
  await track('track_published', hangout.id, M, mSid, 'SCREEN_SHARE')
  await sleep(300)
  check('…and the share keeps its name and its sound note', ['Lathe cam', true], await listed(M).then((p) => [p?.screenName, p?.screenEcho]))
  // Not past a moderator's stop, nor a place someone else took meanwhile, nor a token from before Video was taken away
  check('a moderator stops their video', 204, (await act(Mo, M, 'stop-video')).status)
  await drop()
  check('…a share taken by someone else while they were gone', 204, (await screen(U)).status)
  await backWith(everything)
  check('back in with a token that still says camera and share: neither place, so neither in the grants', [true, ['microphone']], [await inCall(), await sources()])
  check('…the other person keeps the share', 409, (await screen(M)).status)
  await screen(U, 'DELETE')
  check('allowing video again', 204, (await act(Mo, M, 'allow-video')).status)
  await setEveryone(without(everyone.permissions, VIDEO))
  await drop()
  await backWith(everything)
  check('without Video now: a token from before takes no place back', [true, false, ['microphone']], [await inCall(), (await listed(M))?.camera ?? false, await sources()])
  await setEveryone(everyone.permissions)
  // A second connection while the first is still in (no leave between): its places are its own already
  check('in again with both', [204, 204], [(await camera(M)).status, (await screen(M)).status])
  const first = mSid
  await backWith(everything)
  await lkLeft(hangout.id, M, first, 'CONNECTION_TIMEOUT')
  await sleep(300)
  check('a quick reconnect overtaking the old leave keeps both', [true, ['microphone', 'camera', 'screen_share', 'screen_share_audio']], [await inCall(), await sources()])
  await camera(M, 'DELETE')

  // ------------------------------------------------------------ losing Video, leaving
  await setEveryone(without(everyone.permissions, VIDEO))
  check('losing Video: no share place', 403, (await screen(U)).status)
  await setEveryone(everyone.permissions)
  await lkLeft(hangout.id, M, mSid)
  await sleep(300)
  check('leaving gives the place back', 204, (await screen(U)).status)
  await lkLeft(hangout.id, U, uIn.sid)
  await lkLeft(hangout.id, O, oIn.sid)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  await http(O.cookie, 'PATCH', '/api/instance', { screenSharesPerChannel: before ?? 1 })
  for (const s of sockets) s.close()
  for (const u of users) await deleteAccount(u)
}
await finish()
