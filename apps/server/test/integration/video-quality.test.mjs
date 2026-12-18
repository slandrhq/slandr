// Video quality for the whole instance (0.9.0): the steps cameras and
// screen shares are published at, set in Instance admin → Voice and video
// for every server and, per server, from Servers → Call limits; carried in
// the join token for the app to publish at. Needs LiveKit and LIVEKIT_*
// set, like voice.test.mjs.
import { createRequire } from 'node:module'
import { check, cleanupLeftovers, connect, deleteAccount, envVar, finish, http, joinByInvite, lkJoined, lkLeft, lkWebhook, query, setRank, signUp, sleep } from './helpers.mjs'

const P = 'it-quality'
if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !envVar('LIVEKIT_API_KEY')) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'm', 'Mara', { host: false })
const users = [O, M]
await setRank(O.id, 'admin')
const [before] = await query(`select camera_quality, screen_quality, voice_quality from instance_settings where id = 1`)
const patchInstance = (body) => http(O.cookie, 'PATCH', '/api/instance', body)

try {
  const info = (await http(null, 'GET', '/api/instance')).json.instance
  check('the instance says its video quality: 720p cameras, 1080p30 screens by default', { camera: '720p', screen: '1080p30' }, info.videoQuality)
  check('only the steps are accepted', [400, 400], [(await patchInstance({ cameraQuality: '4k' })).status, (await patchInstance({ screenQuality: '720p' })).status])
  check('only Manage access changes them', 403, (await http(M.cookie, 'PATCH', '/api/instance', { cameraQuality: '360p' })).status)
  // Voice quality: one step for microphones, beside the two for video. 48 kbps is what calls always sent.
  check('the instance says its voice quality: 48 kbps by default', '48k', info.voiceQuality)
  check('only its steps are accepted, from an Admin', [400, 400, 403], [(await patchInstance({ voiceQuality: '128k' })).status, (await patchInstance({ voiceQuality: 48 })).status, (await http(M.cookie, 'PATCH', '/api/instance', { voiceQuality: '16k' })).status])
  const quieter = await patchInstance({ voiceQuality: '24k' })
  check('an Admin turns voices down', [200, '24k'], [quieter.status, quieter.json.instance?.voiceQuality])
  const set = await patchInstance({ cameraQuality: '360p', screenQuality: '720p5' })
  check('an Admin turns them down', [200, { camera: '360p', screen: '720p5' }], [set.status, set.json.instance?.videoQuality])

  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id
  await joinByInvite(O, serverId, M)
  const hangout = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hangout', type: 'voice' })).json.channel
  const join = (who) => http(who.cookie, 'POST', `/api/servers/${serverId}/channels/${hangout.id}/voice`)
  const grant = (await join(M)).json
  check('the join token carries the steps to publish at', [{ id: '360p', width: 640, height: 360, fps: 20, bitrate: 450000 }, { id: '720p5', width: 1280, height: 720, fps: 5, bitrate: 800000 }],
    [grant.video?.camera && { id: grant.video.camera.id, width: grant.video.camera.width, height: grant.video.camera.height, fps: grant.video.camera.fps, bitrate: grant.video.camera.bitrate },
      grant.video?.screen && { id: grant.video.screen.id, width: grant.video.screen.width, height: grant.video.screen.height, fps: grant.video.screen.fps, bitrate: grant.video.screen.bitrate }])

  check('…and the step for its microphone', { id: '24k', bitrate: 24000 }, grant.voice && { id: grant.voice.id, bitrate: grant.voice.bitrate })
  const setOwn = (body) => http(O.cookie, 'PUT', `/api/instance/servers/${serverId}/call-limits`, body)
  check('a server\'s own voice step is checked', 400, (await setOwn({ voiceQuality: 'studio' })).status)
  const ownVoice = await setOwn({ voiceQuality: '96k' })
  check('a server gets its own voice quality, and its calls send at it', [200, '96k', 96000, '360p'], [ownVoice.status, ownVoice.json.callLimits?.voiceQuality, (await join(M)).json.voice?.bitrate, (await join(M)).json.video?.camera?.id])
  check('null takes the instance\'s voice quality again', [200, '24k'], [(await setOwn({ voiceQuality: null })).status, (await join(M)).json.voice?.id])
  check('a server\'s own steps are checked too', 400, (await setOwn({ cameraQuality: 'best' })).status)
  const own = await setOwn({ cameraQuality: '1080p', screenQuality: '1080p60' })
  check('a server gets its own', [200, '1080p', '1080p60'], [own.status, own.json.callLimits?.cameraQuality, own.json.callLimits?.screenQuality])
  const g2 = (await join(M)).json
  check('…and its calls publish at them', ['1080p', 1920, 60, 8000000], [g2.video?.camera?.id, g2.video?.screen?.width, g2.video?.screen?.fps, g2.video?.screen?.bitrate])
  // The steps a token was given with are noted for the server's video checks (0.10.0, K7: lib/videoLimits): 24 hours
  const redis = new (createRequire(import.meta.url)('ioredis'))(envVar('REDIS_URL'))
  const noted = async (who) => [await redis.get(`voicestep:${hangout.id}:${who.id}`).then((v) => v && JSON.parse(v)), await redis.ttl(`voicestep:${hangout.id}:${who.id}`)]
  const [steps, ttl] = await noted(M)
  const video = (n) => n && { camera: n.camera, screen: n.screen }
  check('…and the steps the token was given with are noted for the call, a day', [{ camera: '1080p', screen: '1080p60' }, true], [video(steps), ttl > 86000 && ttl <= 86400])
  // …the voice step too, for the meter's check of what a microphone really sends (0.10.0, K11)
  check('…the voice step with them', true, /^\d+k$/.test(steps?.voice ?? ''))
  check('…for the one who asked alone', null, (await noted(O))[0])
  const listed = (await http(O.cookie, 'GET', '/api/instance/servers')).json.servers.find((s) => s.id === serverId)
  check('the Servers page lists them', ['1080p', '1080p60'], [listed.callLimits.cameraQuality, listed.callLimits.screenQuality])
  check('in the audit log', { cameraQuality: '1080p', screenQuality: '1080p60' }, (await query(`select details from audit_log where action = 'instance.server-call-limits' order by created_at desc limit 1`))[0]?.details
    && (({ cameraQuality, screenQuality }) => ({ cameraQuality, screenQuality }))((await query(`select details from audit_log where action = 'instance.server-call-limits' order by created_at desc limit 1`))[0].details))
  check('null takes the instance\'s again', [200, '360p'], [(await setOwn({ cameraQuality: null, screenQuality: null })).status, (await join(M)).json.video?.camera?.id])
  check('…and a new token notes the steps then', { camera: '360p', screen: '720p5' }, video((await noted(M))[0]))

  // ------------------------------------------------------------ video held to the steps by the server (0.10.0, K7)
  // LiveKit's webhooks are scripted (nobody is really in LiveKit): what a track claims as it's published, judged against
  // the step its sender joined with; taken down (they're told), a second in the call takes them out
  await setOwn({ cameraQuality: '360p', screenQuality: '720p5' })
  const ten = await Promise.all([...Array(12)].map((_, i) => signUp(P, `t${i}`, `Ten ${i}`, { host: false })))
  const St = await signUp(P, 'step', 'Stella Step', { host: false })
  users.push(...ten, St)
  await joinByInvite(O, serverId, ...ten, St)
  const sockets = new Map()
  for (const u of [O, M, St, ...ten]) {
    const s = await connect(u)
    s.limits = []
    s.on('voice:video_limit', (e) => s.limits.push(e))
    sockets.set(u.id, s)
  }
  const told = (u) => sockets.get(u.id).limits
  const sids = {}
  let published = 0
  const leave = (u) => lkLeft(hangout.id, u, sids[u.id], 'CLIENT_INITIATED')
  const enter = async (u) => { await join(u); sids[u.id] = (await lkJoined(hangout.id, u)).sid; await sleep(100) }
  const kbps = (layers) => layers.map(([width, height, k]) => ({ width, height, bitrate: k * 1000 }))
  const publish = (u, track, { sid = sids[u.id], event = 'track_published' } = {}) => lkWebhook({ event, id: `EV_k7_${event}_${u.id}_${Date.now()}_${Math.random()}`, room: { name: hangout.id },
    participant: { sid, identity: u.id }, track: { sid: `TR_k7_${u.id}_${track.source}_${++published}`, type: 'VIDEO', mimeType: 'video/VP8', ...track, layers: kbps(track.layers ?? []) } })
  const cam = (width, height, layers, more = {}) => ({ source: 'CAMERA', width, height, layers, ...more })
  const people = async () => (await http(O.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[hangout.id] ?? []
  const camOn = async (u) => (await people()).find((p) => p.userId === u.id)?.camera ?? null
  const inCall = async (u) => (await people()).some((p) => p.userId === u.id)
  const settle = () => sleep(300)
  const AT_360 = [[320, 180, 160], [640, 360, 450]]

  // Honest use first: a camera at exactly the step (livekit-client's layers), upright, a screen at its step, ten times on and off
  await enter(O)
  check('a camera at exactly its step (640×360 with livekit-client’s layers) is carried', 204, (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels/${hangout.id}/voice/camera`)).status)
  await publish(O, cam(640, 360, AT_360)); await settle()
  check('…a camera, and nobody told anything', [true, 0], [await camOn(O), told(O).length])
  await publish(O, cam(360, 640, [[180, 320, 160], [360, 640, 450]])); await settle()
  check('…a phone held upright at the step (360×640) too', [true, 0], [await camOn(O), told(O).length])
  await publish(O, { source: 'SCREEN_SHARE', width: 1280, height: 720, layers: [[640, 360, 200], [1280, 720, 800]] }); await settle()
  check('…and a screen at its step (720p5, two layers)', [true, 0], [(await people()).find((p) => p.userId === O.id)?.screen, told(O).length])
  for (let i = 0; i < 10; i++) {
    await publish(O, cam(640, 360, AT_360), { event: 'track_unpublished' })
    await publish(O, cam(640, 360, AT_360))
  }
  await settle()
  check('…the camera turned off and on ten times: never taken down, still in the call', [true, 0, true], [await camOn(O), told(O).length, await inCall(O)])

  // (1) A camera claiming 1080p at a 360p step
  await enter(M)
  check('a camera place for the camera that follows', 204, (await http(M.cookie, 'POST', `/api/servers/${serverId}/channels/${hangout.id}/voice/camera`)).status)
  await publish(M, cam(1920, 1080, [[320, 180, 160], [640, 360, 450], [1920, 1080, 450]])); await settle()
  check('a camera claiming 1920×1080 at a 360p step: taken down, not a camera', [false, true], [await camOn(M), await inCall(M)])
  check('…its camera place given back', 0, await redis.sismember(`voice:camera:${serverId}`, M.id))
  check('…and they’re told: the camera, the step, still in the call', [{ channelId: hangout.id, serverId, source: 'camera', out: false, step: { label: '360p' } }], told(M))
  // (2) A second in the same call
  await publish(M, cam(640, 360, [[640, 360, 10_000]])); await settle()
  check('…a second in the same call (a 10 Mbps claim): out of the call, told so', [false, true], [await inCall(M), told(M)[1]?.out])
  // (6) Out, then kept out a minute whichever way they come back; the strike lasts the hour, whatever they do meanwhile
  check('…kept out of the call a minute: the join route refuses, saying why', [403, 'video-limit'], await join(M).then((r) => [r.status, r.json.reason]))
  const kept = await lkJoined(hangout.id, M); await settle()
  check('…and LiveKit’s join on a token it kept: out again at once, told so', [false, true], [await inCall(M), told(M).at(-1)?.out])
  await redis.del(`voicestrikeout:${hangout.id}:${M.id}`) // the minute is up
  await enter(M)
  await publish(M, cam(1920, 1080, [[1920, 1080, 450]])); await settle()
  check('…the minute up, joining again and the same again within the hour: out at once (the strike outlives the join)', [false, true], [await inCall(M), told(M).at(-1)?.out])
  // …and that was the third within the hour (0.10.0, K11-D4): out for the rest of the hour, the join refused saying so
  const third = await join(M)
  check('…a third within the hour: told so, kept out for the rest of the hour, the join refused with the hour’s words', [true, 403, 'video-limit', 'Your app sent more than this call allows again. You can join again in an hour.', true],
    [told(M).at(-1)?.hour, third.status, third.json?.reason, third.json?.message ?? third.json?.error, (await redis.pttl(`voicestrikeout:${hangout.id}:${M.id}`)) > 50 * 60_000])
  await redis.del(`voicestrikeout:${hangout.id}:${M.id}`) // the rest of the hour, here
  void kept
  // A dropped connection back on its kept token, between takedowns (video as the microphone needs no place): the second
  // takes them out, the drop forgets nothing
  const R = ten.pop()
  await enter(R)
  for (let i = 0; i < 2; i++) {
    await publish(R, cam(3840, 2160, [[3840, 2160, 20_000]], { source: 'MICROPHONE' })); await settle()
    if (i === 0) {
      await lkLeft(hangout.id, R, sids[R.id], 'CONNECTION_TIMEOUT')
      sids[R.id] = (await lkJoined(hangout.id, R)).sid; await sleep(100)
    }
  }
  check('video as the microphone, the connection dropped and back between: the second takes them out', [false, true, false], [told(R)[0]?.out, told(R)[1]?.out, await inCall(R)])

  // One incident, one strike (0.10.0 K11 fix 2): a camera and a screen past the limits at once are both taken down and
  // count once; the camera again later is the second
  const I = ten.pop()
  await enter(I)
  await Promise.all([publish(I, cam(1920, 1080, [[1920, 1080, 450]])), publish(I, { source: 'SCREEN_SHARE', width: 1920, height: 1080, layers: [[960, 540, 400], [1920, 1080, 800]] })])
  await sleep(800)
  check('a camera and a screen past the limits at once: both taken down, one strike, still in the call', [2, [false, false], '1', true],
    [told(I).length, told(I).map((e) => e.out), await redis.get(`voicestrike:${hangout.id}:${I.id}`), await inCall(I)])
  await sleep(2100)
  await publish(I, cam(1920, 1080, [[1920, 1080, 450]])); await settle()
  check('…the camera again after it came back: the second strike, out of the call', [true, false], [told(I).at(-1)?.out, await inCall(I)])

  // (4) and (5) Ten accounts, once each, for each reason: ten takedowns, none out
  for (const u of ten) await enter(u)
  const ways = [
    ['four layers', cam(640, 360, [[160, 90, 80], [320, 180, 160], [480, 270, 300], [640, 360, 450]])],
    ['a 10 Mbps top layer', cam(640, 360, [[320, 180, 160], [640, 360, 10_000]])],
    ['VP9', cam(640, 360, AT_360, { mimeType: 'video/VP9', codecs: [{ mimeType: 'video/VP9' }] })],
    ['video as the microphone', cam(320, 180, [[320, 180, 100]], { source: 'MICROPHONE' })],
    ['video as a share’s sound', cam(320, 180, [[320, 180, 100]], { source: 'SCREEN_SHARE_AUDIO' })],
    ['a screen at 1080p at a 720p5 step', { source: 'SCREEN_SHARE', width: 1920, height: 1080, layers: [[960, 540, 400], [1920, 1080, 800]] }],
    ['a camera a layer bigger than itself', cam(320, 180, [[320, 180, 160], [640, 360, 450]])],
    ['a camera that claims no size', cam(0, 0, [])],
    ['540p at 360p', cam(960, 540, [[320, 180, 160], [640, 360, 450], [960, 540, 450]])],
    ['1080p at 360p', cam(1920, 1080, [[1920, 1080, 450]])],
  ]
  await Promise.all(ten.map((u, i) => publish(u, ways[i][1])))
  await sleep(800)
  check('ten accounts, each publishing past the limits once (each way): ten takedowns, each told once', ways.map(() => 1), ten.map((u) => told(u).length))
  check('…by what each was', ['camera', 'camera', 'camera', 'camera', 'screen', 'screen', 'camera', 'camera', 'camera', 'camera'], ten.map((u) => told(u)[0]?.source))
  check('…none out of the call', ten.map(() => true), await Promise.all(ten.map(inCall)))
  // One account in two tabs, each publishing once: the account is the one counted, so the second is the repeat
  await publish(ten[9], cam(1920, 1080, [[1920, 1080, 450]]), { sid: 'PA_k7_tab2' }); await settle()
  check('one account’s second tab publishing past the limits: the repeat, out of the call', [false, true], [await inCall(ten[9]), told(ten[9])[1]?.out])

  // An Admin lowering the step mid-call: nobody in the call is taken down, however long the call goes on; the next join
  // is held to the new step
  await setOwn({ cameraQuality: '720p' })
  await enter(St)
  await publish(St, cam(960, 720, [[320, 240, 160], [640, 480, 450], [960, 720, 1700]])); await settle()
  check('a 4:3 camera at 720p’s height (960×720) at 720p: carried', [true, 0], [await camOn(St), told(St).length])
  await setOwn({ cameraQuality: '360p' })
  await publish(St, cam(1280, 720, [[320, 180, 160], [640, 360, 450], [1280, 720, 1700]])); await settle()
  check('…the step lowered to 360p mid-call: their 720p camera is still carried, nobody told', [true, 0], [await camOn(St), told(St).length])
  check('…the step noted at their join doesn’t run out while they’re in the call (a day-long call keeps it)', -1, await redis.ttl(`voicestep:${hangout.id}:${St.id}`))
  await leave(St)
  check('…left: kept a day, for a token LiveKit kept', true, await redis.ttl(`voicestep:${hangout.id}:${St.id}`).then((t) => t > 86000 && t <= 86400))
  await enter(St)
  await publish(St, cam(1280, 720, [[1280, 720, 1700]])); await settle()
  check('…joining again, held to 360p: the same camera is taken down', [false, false, '360p'], [await camOn(St), told(St)[0]?.out, told(St)[0]?.step.label])
  await setOwn({ cameraQuality: '1080p' })
  await publish(ten[1], cam(1920, 1080, [[1920, 1080, 3000]])); await settle()
  check('the step raised mid-call: a camera at the new step is carried at once', [true, 1], [await camOn(ten[1]), told(ten[1]).length])

  for (const u of [O, St, ...ten]) if (await inCall(u)) await leave(u)
  for (const s of sockets.values()) s.disconnect()
  redis.disconnect()
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  await patchInstance({ cameraQuality: before.camera_quality, screenQuality: before.screen_quality, voiceQuality: before.voice_quality })
  for (const u of users) await deleteAccount(u)
}
await finish()
