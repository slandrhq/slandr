// Call capacity (0.9.0): what one server's calls may take of the machine
// (people in calls at once across its voice channels, cameras on at once,
// screen shares at once) and what the whole instance may, enforced on the
// server like the channel's screen-share places; a server's own limits set
// by an instance Admin; what's in use, live. Needs LiveKit and LIVEKIT_*
// set, like voice.test.mjs.
import { check, cleanupLeftovers, connect, deleteAccount, envVar, finish, http, joinByInvite, lkJoined, lkLeft, lkWebhook, query, setRank, signUp, sleep } from './helpers.mjs'

const P = 'it-capacity'

if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !envVar('LIVEKIT_API_KEY')) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))
const track = (event, channelId, user, sid, source) =>
  lkWebhook({ event, id: `EV_${event}_${source}_${Date.now()}`, room: { name: channelId }, participant: { sid, identity: user.id }, track: { sid: `TR_${source}_${user.id}`, source } })

const O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'm', 'Mara', { host: false }), U = await signUp(P, 'u', 'Umar', { host: false }),
  V = await signUp(P, 'v', 'Vera', { host: false }), W = await signUp(P, 'w', 'Wes', { host: false })
const users = [O, M, U, V, W]
await setRank(O.id, 'admin')
const sockets = []
const [before] = await query(`select call_people_per_server, call_cameras_per_server, call_screens_per_server, call_people, call_cameras, call_screens, screen_shares_per_channel from instance_settings where id = 1`)
const patchInstance = (body) => http(O.cookie, 'PATCH', '/api/instance', body)
const limits = (perServer, instance, screensPerChannel = 1) => patchInstance({
  callPeoplePerServer: perServer[0], callCamerasPerServer: perServer[1], callScreensPerServer: perServer[2],
  callPeople: instance[0], callCameras: instance[1], callScreens: instance[2], screenSharesPerChannel: screensPerChannel,
})

try {
  // ------------------------------------------------------------ the settings
  const info = (await http(null, 'GET', '/api/instance')).json.instance
  check('the instance says its call limits: each server\'s defaults and its own', { perServer: { people: 30, cameras: 5, screens: 3 }, instance: { people: 150, cameras: 25, screens: 15 } },
    info.callLimits && { perServer: info.callLimits.perServer, instance: info.callLimits.instance })
  check('a limit is a whole number from 0 to 10,000', [400, 400, 400], [(await patchInstance({ callPeople: -1 })).status, (await patchInstance({ callCameras: 10001 })).status, (await patchInstance({ callScreens: 1.5 })).status])
  check('only Manage access changes them', 403, (await http(M.cookie, 'PATCH', '/api/instance', { callPeople: 5 })).status)
  const set = await limits([2, 1, 1], [3, 1, 1], 2)
  check('an Admin sets them', [200, { people: 2, cameras: 1, screens: 1 }, { people: 3, cameras: 1, screens: 1 }], [set.status, set.json.instance?.callLimits?.perServer, set.json.instance?.callLimits?.instance])

  // Two servers: Workshop (hangout, studio) and Annex (lobby).
  const a = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json, b = (await http(O.cookie, 'POST', '/api/servers', { name: 'Annex' })).json
  const A = a.server.id, B = b.server.id
  await joinByInvite(O, A, M, U, V)
  await joinByInvite(O, B, W)
  const hangout = (await http(O.cookie, 'POST', `/api/servers/${A}/channels`, { name: 'hangout', type: 'voice' })).json.channel
  const studio = (await http(O.cookie, 'POST', `/api/servers/${A}/channels`, { name: 'studio', type: 'voice' })).json.channel
  const lobby = (await http(O.cookie, 'POST', `/api/servers/${B}/channels`, { name: 'lobby', type: 'voice' })).json.channel
  const join = (who, serverId, channel) => http(who.cookie, 'POST', `/api/servers/${serverId}/channels/${channel.id}/voice`)
  const capacity = async (who, serverId) => (await http(who.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.capacity
  const camera = (who, serverId, channel, method = 'POST') => http(who.cookie, method, `/api/servers/${serverId}/channels/${channel.id}/voice/camera`)
  const screen = (who, serverId, channel, method = 'POST') => http(who.cookie, method, `/api/servers/${serverId}/channels/${channel.id}/voice/screen`)

  // ------------------------------------------------------------ people in calls, per server
  check('before anyone joins: nothing in use, the server\'s limits are the defaults', { people: { used: 0, limit: 2 }, cameras: { used: 0, limit: 1 }, screens: { used: 0, limit: 1 } },
    await capacity(M, A).then((c) => ({ people: c.people, cameras: c.cameras, screens: c.screens })))
  const uSocket = await connect(U)
  sockets.push(uSocket)
  const told = []
  uSocket.on('voice:capacity', (c) => told.push([c.serverId === A ? 'A' : 'B', c.people.used, c.cameras.used, c.screens.used]))
  const mIn = await lkJoined(hangout.id, M), uIn = await lkJoined(studio.id, U)
  check('two in the server\'s calls, across its channels', { used: 2, limit: 2 }, (await capacity(M, A)).people)
  const refused = await join(V, A, hangout)
  check('a third is told the server\'s calls are full', [403, 'server-full'], [refused.status, refused.json.reason])
  check('someone already in them may rejoin', 200, (await join(M, A, studio)).status)
  await sleep(300)
  check('the server\'s members hear what\'s in use, live', [['A', 1, 0, 0], ['A', 2, 0, 0]], told.slice(0, 2))
  await lkLeft(hangout.id, M, mIn.sid)
  check('…and when someone leaves there\'s room again', [200, ['A', 1, 0, 0]], [(await join(V, A, hangout)).status, told.at(-1)])
  const vIn = await lkJoined(hangout.id, V)

  // ------------------------------------------------------------ the whole instance
  await limits([10, 5, 5], [3, 1, 1], 2)
  const oIn = await lkJoined(lobby.id, O)
  check('three in calls on the instance', 3, (await capacity(W, B)).instance.people.used)
  const noRoom = await join(W, B, lobby)
  check('a fourth anywhere is told the instance\'s calls are full', [403, 'instance-full'], [noRoom.status, noRoom.json.reason])
  check('…though the server itself has room', { used: 1, limit: 10 }, (await capacity(W, B)).people)

  // ------------------------------------------------------------ cameras
  check('a camera needs you in the call', [409, 'not-in-call'], await camera(M, A, hangout).then((r) => [r.status, r.json.reason]))
  await limits([10, 1, 5], [3, 5, 5], 2)
  check('a camera place, then LiveKit may take the camera', [204, true], [(await camera(V, A, hangout)).status, claims((await join(V, A, hangout)).json.token).video.canPublishSources.includes('camera')])
  check('…asking again keeps it', 204, (await camera(V, A, hangout)).status)
  const camFull = await camera(U, A, studio)
  check('one camera per server: the next is told', [409, 'server-full', { used: 1, limit: 1 }], [camFull.status, camFull.json.reason, (await capacity(U, A)).cameras])
  await limits([10, 5, 5], [3, 1, 5], 2)
  const camInst = await camera(O, B, lobby)
  check('one camera on the instance: another server is told so', [409, 'instance-full'], [camInst.status, camInst.json.reason])
  check('turning it off gives the place back', [204, 204], [(await camera(V, A, hangout, 'DELETE')).status, (await camera(O, B, lobby)).status])
  await track('track_unpublished', lobby.id, O, oIn.sid, 'CAMERA')
  check('…so does LiveKit saying the camera went off', { used: 0, limit: 1 }, (await capacity(W, B)).instance.cameras)

  // ------------------------------------------------------------ screen shares, within the channel's places
  await limits([10, 5, 1], [3, 5, 5], 2)
  check('a screen-share place in the channel, the server and the instance', 204, (await screen(V, A, hangout)).status)
  const scrFull = await screen(U, A, studio)
  check('the channel allows two, the server one: the next is told the server\'s', [409, 'server-full'], [scrFull.status, scrFull.json.reason])
  await limits([10, 5, 5], [3, 5, 1], 2)
  const scrInst = await screen(O, B, lobby)
  check('…or the instance\'s', [409, 'instance-full'], [scrInst.status, scrInst.json.reason])
  check('giving it back frees all three', [204, 204], [(await screen(V, A, hangout, 'DELETE')).status, (await screen(O, B, lobby)).status])
  await screen(O, B, lobby, 'DELETE')

  // ------------------------------------------------------------ a moderator, leaving
  await limits([10, 1, 1], [3, 5, 5], 2)
  check('a camera and a share', [204, 204], [(await camera(V, A, hangout)).status, (await screen(V, A, hangout)).status])
  const act = (target, action) => http(O.cookie, 'POST', `/api/servers/${A}/voice/members/${target.id}`, { action })
  check('a moderator stopping their video frees the camera place', [204, 204], [(await act(V, 'stop-video')).status, (await camera(U, A, studio)).status])
  check('…and their screen share, its place', [204, 204], [(await act(V, 'stop-screen')).status, (await screen(U, A, studio)).status])
  await act(V, 'allow-video')
  await act(V, 'allow-screen')
  await lkLeft(studio.id, U, uIn.sid)
  check('leaving gives every place back', { people: 1, cameras: 0, screens: 0 }, await capacity(M, A).then((c) => ({ people: c.people.used, cameras: c.cameras.used, screens: c.screens.used })))

  // ------------------------------------------------------------ a server's own limits
  const setOwn = (who, serverId, body) => http(who.cookie, 'PUT', `/api/instance/servers/${serverId}/call-limits`, body)
  check('only Manage access sets a server\'s own limits', 403, (await setOwn(M, A, { people: 5 })).status)
  check('…for a server that exists', 404, (await setOwn(O, '00000000-0000-0000-0000-000000000000', { people: 5 })).status)
  check('…as whole numbers', 400, (await setOwn(O, A, { people: -1 })).status)
  const own = await setOwn(O, A, { people: 1, cameras: 0 })
  check('an Admin sets some; the rest stay the instance\'s', [200, { people: 1, cameras: 0, screens: null, cameraQuality: null, screenQuality: null, voiceQuality: null }], [own.status, own.json.callLimits])
  check('…and the server\'s capacity shows them', { people: { used: 1, limit: 1 }, cameras: { used: 0, limit: 0 }, screens: { used: 0, limit: 1 } },
    await capacity(M, A).then((c) => ({ people: c.people, cameras: c.cameras, screens: c.screens })))
  check('…the members were told', ['A', 1, 0, 0], told.at(-1))
  check('a camera limit of 0: nobody turns one on there', [409, 'server-full'], await camera(V, A, hangout).then((r) => [r.status, r.json.reason]))
  check('…and one more person is one too many', [403, 'server-full'], await join(M, A, hangout).then((r) => [r.status, r.json.reason]))
  const listed = (await http(O.cookie, 'GET', '/api/instance/servers')).json.servers.find((s) => s.id === A)
  check('the Servers page lists each server\'s own limits', { people: 1, cameras: 0, screens: null, cameraQuality: null, screenQuality: null, voiceQuality: null }, listed.callLimits)
  check('in the audit log', 'instance.server-call-limits', (await query(`select action from audit_log where action = 'instance.server-call-limits' order by created_at desc limit 1`))[0]?.action)
  check('null takes the instance\'s default again', [200, 10], [(await setOwn(O, A, { people: null, cameras: null })).status, (await capacity(M, A)).people.limit])

  // ------------------------------------------------------------ what's in use now
  const usage = (await http(O.cookie, 'GET', '/api/instance/voice')).json
  check('Voice and video shows the instance and each server with a call', [{ used: 2, limit: 3 }, ['Annex', 'Workshop'], { used: 1, limit: 10 }],
    [usage.instance.people, usage.servers.map((s) => s.name).filter((n) => ['Annex', 'Workshop'].includes(n)).sort(), usage.servers.find((s) => s.name === 'Workshop')?.people])
  check('…only for Admins', 403, (await http(M.cookie, 'GET', '/api/instance/voice')).status)

  // ------------------------------------------------------------ deleting a channel, a server
  await camera(V, A, hangout)
  check('deleting the channel forgets everyone in it', [204, { people: 0, cameras: 0 }],
    [(await http(O.cookie, 'DELETE', `/api/servers/${A}/channels/${hangout.id}`)).status, await capacity(M, A).then((c) => ({ people: c.people.used, cameras: c.cameras.used }))])
  check('deleting a server forgets its calls on the instance too', [204, 0], [(await http(O.cookie, 'DELETE', `/api/servers/${B}`)).status, (await capacity(M, A)).instance.people.used])
  void vIn
  await http(O.cookie, 'DELETE', `/api/servers/${A}`)
} finally {
  await patchInstance({
    callPeoplePerServer: before.call_people_per_server, callCamerasPerServer: before.call_cameras_per_server, callScreensPerServer: before.call_screens_per_server,
    callPeople: before.call_people, callCameras: before.call_cameras, callScreens: before.call_screens, screenSharesPerChannel: before.screen_shares_per_channel,
  })
  for (const s of sockets) s.close()
  for (const u of users) await deleteAccount(u)
}
await finish()
