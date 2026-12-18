// The video meter's side of the server (0.10.0, K11): what's really sent judged against the step (lib/videoLimits.ts
// sentOverStep, soundStepFor), the meter's requests signed (lib/meter.ts meterSigned) and its tokens (meterToken).
// The honest peaks are k11a's table (browser-video-meter.test.mjs's header; notes-k11b.md has all three engines).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

// config.ts reads the environment once, as it's imported: only what it requires, and the meter's own
process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:1/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-auth-secret-unit-auth-secret-unit'
process.env.LIVEKIT_API_KEY = 'unitkey'
process.env.LIVEKIT_API_SECRET = 'unit-secret-unit-secret-unit-secret-00'
process.env.VIDEO_METER_SECRET = 'meter-secret-meter-secret-meter-secret'
// …turned on: off unless set since 0.10.0's k11f (config.test.mjs has the default)
process.env.VIDEO_METER = 'on'
const { TrackSource } = await import('livekit-server-sdk')
const { CAMERA_STEPS, SCREEN_STEPS, VOICE_STEPS, cameraStep, screenStep, voiceStep } = await import('@slandr/shared')
const { sentOverStep, soundStepFor, recordStep, SENT_MARGIN, SHARE_CEILING, SHARE_SOUND_BITRATE } = await import('../../src/lib/videoLimits.ts')
const { isMeter, withoutMeter, meterSignature, meterSigned, meterToken, meterTokens, meterModeFor, meterWants, peopleIn, meterSilent, meterOn, strangerLine, METER_ATTRIBUTE, METER_LAYERS, METER_SKEW_MS, METER_SILENT_ASK_MS } = await import('../../src/lib/meter.ts')
const { problemsOf } = await import('../../src/lib/hostHealth.ts')

// bytes at the given kbit/s, in near-MTU (1100-byte) packets, as honest media sends: the per-packet charge (B1) leaves
// these unchanged. `b(kbps)` → bytes in a 2-s window; packets at 1100 bytes each.
const b2 = (kbps) => kbps * 250, pk = (bytes) => Math.ceil(bytes / 1100)
const video = (kbps2, kbps4, w = 0, h = 0) => ({ sound: false, bytes2: b2(kbps2), seconds2: 2, packets2: pk(b2(kbps2)), ...(kbps4 != null && { bytes4: b2(kbps4) * 2, seconds4: 4, packets4: pk(b2(kbps4) * 2) }), width: w, height: h })
const sound = (kbps2, kbps4) => ({ ...video(kbps2, kbps4), sound: true })
// a video sending `kbps` in `psize`-byte packets (a tiny-packet flood when psize is small)
const tinyVideo = (kbps, psize) => { const bytes = b2(kbps); const packets = Math.ceil(bytes / psize); return { sound: false, bytes2: bytes, seconds2: 2, packets2: packets, bytes4: bytes * 2, seconds4: 4, packets4: packets * 2, width: 0, height: 0 } }

// The highest an honest app sent, as a multiple of its step's bitrate, in any 2-s window (k11a, three engines)
const HONEST_VIDEO_X2 = 1.09 // Chromium, a portrait camera at 360p
const HONEST_SOUND_X2 = 2.48 // a microphone of noise at 16k, with RED

test('honest video at every step, at its highest 2-s and 4-s rates and its real size: never past', () => {
  for (const step of [...CAMERA_STEPS, ...SCREEN_STEPS]) {
    const kbps = step.bitrate / 1000 * HONEST_VIDEO_X2
    assert.equal(sentOverStep(video(kbps, kbps, step.width, step.height), step), null, step.id)
    // a portrait phone: the step turned
    assert.equal(sentOverStep(video(kbps, kbps, step.height, step.width), step), null, `${step.id} upright`)
    // a keyframe burst: a whole look's first window at twice the honest peak
    assert.equal(sentOverStep(video(kbps * 2, kbps * 1.2), step), null, `${step.id} burst`)
  }
})

test('honest sound at every voice step, RED doubling it: never past', () => {
  for (const v of VOICE_STEPS) {
    const kbps = v.bitrate / 1000 * HONEST_SOUND_X2
    assert.equal(sentOverStep(sound(kbps, kbps), v), null, v.id)
  }
})

test('the liars: past the step by rate, in 2 s or 4 s, or by size', () => {
  const s360 = cameraStep('360p')
  // k7e's hidden liar: 8 Mbit/s under a 360p claim; the 20 Mbit/s one
  assert.equal(sentOverStep(video(8000, 8000), s360)?.why, 'rate')
  assert.equal(sentOverStep(video(20000, null), s360)?.why, 'rate')
  // just past the 4-s margin, and just under it
  const limit4 = 450 * SENT_MARGIN.video.x4 + SENT_MARGIN.video.floor / 1000
  assert.equal(sentOverStep(video(limit4 * 1.01, limit4 * 1.01), s360)?.why, 'rate')
  assert.equal(sentOverStep(video(limit4 * 0.99, limit4 * 0.99), s360), null)
  // a picture past the step at an honest rate (K7's "what nobody catches")
  assert.equal(sentOverStep(video(400, 400, 1920, 1080), s360)?.why, 'size')
  assert.equal(sentOverStep(video(400, 400, 648, 368), s360), null, 'a crop')
  // Firefox's window share dragged larger at 1080p30 (honest: k11a's table): 2364×1330, within SENT_SIZE_MARGIN
  assert.equal(sentOverStep(video(1200, 1200, 2364, 1330), screenStep('1080p30')), null, 'a window dragged larger')
  // 1080p under a 720p step: past it
  assert.equal(sentOverStep(video(1500, 1500, 1920, 1080), cameraStep('720p'))?.why, 'size')
  // a megabit microphone at 48k (k11a: carried to every listener)
  assert.equal(sentOverStep(sound(2000, 2000), voiceStep('48k'))?.why, 'rate')
  assert.equal(sentOverStep(sound(500, 500), voiceStep('48k'))?.why, 'rate')
  // the 1080p60 screen's own step is 8 Mbit/s: 20 Mbit/s held 4 s is past it
  assert.equal(sentOverStep(video(22000, 22000), screenStep('1080p60'))?.why, 'rate')
})

test('B1: a flood of tiny video packets is past the step, though its bytes are under the byte margin', () => {
  const s720 = cameraStep('720p') // step 1700 kbit/s; byte margins 4-s 4450k, 2-s 6150k
  // round 1's liars (they cost LiveKit 82% and 65% of a core): under the byte margin, but caught by the packet charge
  // ('packets': their bytes alone are within it)
  assert.equal(sentOverStep(tinyVideo(2400, 40), s720)?.why, 'packets', '2.4 Mbit/s in 40-byte packets (7500 pps)')
  assert.equal(sentOverStep(tinyVideo(2600, 40), s720)?.why, 'packets', '2.6 Mbit/s in 40-byte packets')
  assert.equal(sentOverStep(tinyVideo(1700, 40), s720)?.why, 'packets', '1.7 Mbit/s in 40-byte packets (5340 pps)')
  assert.equal(sentOverStep(tinyVideo(8000, 40), s720)?.why, 'rate', 'past it by its bytes too: rate')
  // the same bytes in honest near-MTU packets are within the step: the charge is what catches the flood
  assert.equal(sentOverStep(tinyVideo(2400, 1100), s720), null, '2.4 Mbit/s in full packets is honest-shaped')
  // honest video at every step, in near-MTU packets at its highest honest rate: the charge never touches it
  for (const step of [...CAMERA_STEPS, ...SCREEN_STEPS]) {
    assert.equal(sentOverStep(video(step.bitrate / 1000 * 1.6, step.bitrate / 1000 * 1.6, step.width, step.height), step), null, `honest ${step.id}`)
  }
})

test('nothing to judge: no step, a window under a second, a 4-s rate over less than 3 s', () => {
  assert.equal(sentOverStep(video(99999, 99999), null), null)
  assert.equal(sentOverStep({ sound: false, bytes2: 1e9, seconds2: 0.5, width: 0, height: 0 }, cameraStep('360p')), null)
  assert.equal(sentOverStep({ sound: false, bytes2: 100, seconds2: 2, bytes4: 1e9, seconds4: 2.5, width: 0, height: 0 }, cameraStep('360p')), null)
  // a count past any real one is still a number, not Infinity or NaN
  const huge = sentOverStep({ sound: false, bytes2: Number.MAX_SAFE_INTEGER, seconds2: 2, width: 0, height: 0 }, cameraStep('360p'))
  assert.ok(Number.isFinite(huge.bits))
})

const fakeRedis = () => {
  const m = new Map()
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v, ...rest) => { if (rest.includes('NX') && m.has(k)) return null; m.set(k, v); return 'OK' },
    persist: async () => 1, expire: async () => 1,
    map: m,
  }
}

test('a sound is held to the voice step noted at the join or now’s if higher; a share’s sound at least 48k', async () => {
  const fastify = { redis: fakeRedis() }
  const now = { camera: '720p', screen: '1080p30', voice: '24k' }
  assert.equal((await soundStepFor(fastify, 'c', 'u', TrackSource.MICROPHONE, now)).bitrate, 24_000)
  await recordStep(fastify, 'c', 'u', { camera: '720p', screen: '1080p30', voice: '96k' })
  assert.equal((await soundStepFor(fastify, 'c', 'u', TrackSource.MICROPHONE, now)).bitrate, 96_000)
  assert.equal((await soundStepFor(fastify, 'c', 'v', TrackSource.SCREEN_SHARE_AUDIO, now)).bitrate, SHARE_SOUND_BITRATE)
  assert.equal(await soundStepFor(fastify, 'c', 'u', TrackSource.CAMERA, now), null)
})

test('the meter’s requests: signed over this body, in time, once', async () => {
  const fastify = { redis: fakeRedis() }
  const body = '{"in":[],"reports":[]}'
  const t = Date.now()
  const headers = (time, nonce, b = body, secret = process.env.VIDEO_METER_SECRET) => ({
    'x-slandr-meter-time': String(time), 'x-slandr-meter-nonce': nonce, 'x-slandr-meter-signature': meterSignature(secret, String(time), nonce, b),
  })
  assert.equal(await meterSigned(fastify, headers(t, 'nonce-aaaaaaaaaaaaaaaa'), body, t), true)
  assert.equal(await meterSigned(fastify, headers(t, 'nonce-aaaaaaaaaaaaaaaa'), body, t), false, 'replayed')
  assert.equal(await meterSigned(fastify, headers(t, 'nonce-bbbbbbbbbbbbbbbb'), body + ' ', t), false, 'body changed after signing')
  assert.equal(await meterSigned(fastify, headers(t, 'nonce-cccccccccccccccc', body, 'another-secret-another-secret-00000'), body, t), false, 'wrong secret')
  assert.equal(await meterSigned(fastify, headers(t - METER_SKEW_MS - 1000, 'nonce-dddddddddddddddd'), body, t), false, 'stale')
  assert.equal(await meterSigned(fastify, headers(t + METER_SKEW_MS + 1000, 'nonce-eeeeeeeeeeeeeeee'), body, t), false, 'from the future')
  // exactly at the skew edge is refused (round 1, N4); just inside passes
  assert.equal(await meterSigned(fastify, headers(t + METER_SKEW_MS, 'nonce-gggggggggggggggg'), body, t), false, 'exactly at the edge')
  assert.equal(await meterSigned(fastify, headers(t + METER_SKEW_MS - 1, 'nonce-hhhhhhhhhhhhhhhh'), body, t), true, 'just inside the edge')
  assert.equal(await meterSigned(fastify, {}, body, t), false, 'unsigned')
  assert.equal(await meterSigned(fastify, { ...headers(t, 'short'), 'x-slandr-meter-nonce': 'short' }, body, t), false, 'a short nonce')
  assert.equal(await meterSigned(fastify, { ...headers(t, 'nonce-ffffffffffffffff'), 'x-slandr-meter-signature': 'zz' }, body, t), false, 'not hex')
  // refused requests leave no nonce; the two good requests (the first, and the just-inside-the-edge one) each kept one
  assert.deepEqual([...fastify.redis.map.keys()].sort(), ['voicemeter:nonce:nonce-aaaaaaaaaaaaaaaa', 'voicemeter:nonce:nonce-hhhhhhhhhhhhhhhh'])
})

test('the meter’s token: one room, subscribe only, hidden, nothing to publish, ten minutes', async () => {
  const jwt = await meterToken('0b7c6a52-3a56-4f5e-9d0e-4a0c6c1e2d3f')
  const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())
  const META_SUB_LAST = JSON.parse(Buffer.from((await meterToken('0b7c6a52-3a56-4f5e-9d0e-4a0c6c1e2d3f')).split('.')[1], 'base64url').toString()).sub
  assert.match(claims.sub, /^slandr-meter-[A-Za-z0-9_-]+$/, 'a fresh identity per token (N2)')
  assert.notEqual(claims.sub, META_SUB_LAST, 'each token a different identity')
  assert.equal(claims.exp - claims.nbf, 600)
  assert.deepEqual(claims.video, { room: '0b7c6a52-3a56-4f5e-9d0e-4a0c6c1e2d3f', roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: false, hidden: true })
  assert.equal(claims.name, undefined)
  assert.deepEqual(claims.attributes, { [METER_ATTRIBUTE]: '1' }, 'the attribute Slandr’s LiveKit knows the meter by (k11d-lk)')
  assert.equal(METER_ATTRIBUTE, 'slandr.meter', 'as docker/livekit/meter.patch reads it')
})

test('k11d-lk: which calls the meter is in, by which LiveKit it found', () => {
  // Slandr's LiveKit: anything published, a lone person's too (its listeners cost no upload)
  assert.equal(meterWants('slandr', 1, 1), true)
  assert.equal(meterWants('slandr', 3, 0), false, 'nothing published: nothing to watch')
  // another LiveKit (or not known yet): two people or more, trimmed
  for (const lk of ['stock', null]) {
    assert.equal(meterWants(lk, 1, 1), false, `${lk}: a camera alone`)
    assert.equal(meterWants(lk, 2, 1), true, `${lk}: a call of two`)
    assert.equal(meterWants(lk, 5, 0), false, `${lk}: nothing published`)
  }
  // LiveKit's count less the meter's own listeners where it is
  const metered = new Set(['a'])
  assert.equal(peopleIn({ name: 'a', numParticipants: 1 + METER_LAYERS }, metered), 1)
  assert.equal(peopleIn({ name: 'b', numParticipants: 2 }, metered), 2)
  assert.equal(peopleIn({ name: 'a', numParticipants: 1 }, metered), 0, 'never below none')
})

test('R2-B1: a token a layer the meter holds, each its own identity', async () => {
  const subs = (await meterTokens('0b7c6a52-3a56-4f5e-9d0e-4a0c6c1e2d3f')).map((t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).sub)
  assert.equal(METER_LAYERS, 3)
  assert.equal(subs.length, 3)
  assert.equal(new Set(subs).size, 3, 'three identities')
  for (const s of subs) assert.ok(isMeter(s), s)
})

test('the meter is nobody: left out of a listing; no account id is its identity', () => {
  assert.equal(isMeter('slandr-meter'), true)
  assert.equal(isMeter('slandr-meter-AbCd_1234'), true, 'a per-token identity is the meter (N2)')
  assert.equal(isMeter('0b7c6a52-3a56-4f5e-9d0e-4a0c6c1e2d3f'), false)
  assert.equal(isMeter('slandr-metering'), false)
  assert.equal(isMeter('notslandr-meter'), false)
  assert.equal(isMeter(undefined), false)
  assert.deepEqual(withoutMeter([{ identity: 'a' }, { identity: 'slandr-meter' }, { identity: 'slandr-meter-xyz' }, { identity: 'b' }]).map((p) => p.identity), ['a', 'b'])
  // Better Auth's ids are letters and digits; the server's own are UUIDs: neither has "slandr-meter"'s shape
  assert.doesNotMatch('slandr-meter', /^[A-Za-z0-9]+$/)
  assert.doesNotMatch('slandr-meter', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
})

test('what the meter does with what it finds (VIDEO_METER=on, VIDEO_METER_SHARES=ceiling unless set)', () => {
  assert.equal(meterOn(), true, 'voice, a secret and VIDEO_METER=on')
  assert.equal(meterModeFor(TrackSource.CAMERA), 'on')
  assert.equal(meterModeFor(TrackSource.MICROPHONE), 'on')
  assert.equal(meterModeFor(TrackSource.SCREEN_SHARE_AUDIO), 'on', 'a share’s sound is sound: taken down')
  assert.equal(meterModeFor(TrackSource.SCREEN_SHARE), 'ceiling', 'a share’s video: taken down past the shares’ ceiling (fix 2, S1)')
})

test('S1: the shares’ ceiling sits above WebKit’s honest worst; tiny packets and a picture past its size are past it at any rate', () => {
  const s1080 = screenStep('1080p30') // 5000 kbit/s: the ceiling 60.2 Mbit/s over 2 s and 4 s
  const k = s1080.bitrate / 1000
  assert.equal(SHARE_CEILING.x2, 12)
  // WebKit's honest noise share, 8.62× its step (k11a's table): past the margin, under the ceiling
  assert.equal(sentOverStep(video(k * 8.62, k * 8.62), s1080)?.why, 'rate', 'past the margin (logged)')
  assert.equal(sentOverStep(video(k * 8.62, k * 8.62), s1080, SHARE_CEILING), null, 'under the ceiling (carried)')
  // round 2's share liar, 20 Mbit/s in full packets: logged, not taken down; past the ceiling: taken down
  assert.equal(sentOverStep(video(20000, 20000), s1080, SHARE_CEILING), null)
  assert.equal(sentOverStep(video(61000, 61000), s1080, SHARE_CEILING)?.why, 'rate')
  // what the ceiling takes down at any rate under it (the route: anything but 'rate' at the margin)
  assert.equal(sentOverStep(tinyVideo(4000, 40), s1080)?.why, 'packets', 'a tiny-packet flood under the byte margin')
  assert.equal(sentOverStep(video(3000, 3000, 3840, 2160), s1080)?.why, 'size', '2160p sent under 1080p30')
  // an honest share at the size and rate of its step: within both
  assert.equal(sentOverStep(video(k * 1.6, k * 1.6, 1920, 1080), s1080), null)
})

test('k11d: Health says the meter isn\u2019t answering only during a call it should watch, a minute on, within about 70 s of its last ask', () => {
  const now = 1_000_000_000
  // expected, a call for a minute and more, no ask for over 50 s: said
  assert.equal(meterSilent(now, true, now - 51_000, now - 61_000), true)
  assert.equal(meterSilent(now, true, null, now - 61_000), true, 'never asked since that call began')
  // asking (every 2 s): not said
  assert.equal(meterSilent(now, true, now - 2_000, now - 600_000), false)
  // the call not a minute old yet, or none at all: not said
  assert.equal(meterSilent(now, true, null, now - 30_000), false)
  assert.equal(meterSilent(now, true, null, null), false)
  // not expected (voice off, no secret, VIDEO_METER=off): never
  assert.equal(meterSilent(now, false, null, now - 600_000), false)
  // stopped mid-call: its last ask 2 s before; said once METER_SILENT_ASK_MS has passed, and Health looks every 15 s at most,
  // so within 50 + 15 + 2 = 67 s
  assert.ok(METER_SILENT_ASK_MS + 15_000 + 2_000 <= 70_000)
  // ranked with the video service; not beside a meter row whose container is stopped (that problem says it)
  const view = (services = []) => ({ helper: 'missing', answeredAt: null, services, certificate: null, memory: { machine: null, server: { used: 1, limit: null } } })
  assert.deepEqual(problemsOf(view(), [], new Set(), 0, null, true), [{ kind: 'video-meter' }])
  assert.deepEqual(problemsOf(view(), [], new Set(), 0, null, false), [])
  const stopped = { id: 'meter', state: 'stopped', ms: null, docker: { text: 'exited', at: new Date(now).toISOString() }, restart: true, logs: true }
  assert.deepEqual(problemsOf(view([stopped]), [], new Set(), 0, null, true).map((p) => p.kind), ['service'])
})

test('k11f finding 8: a meter identity taken out is said as the meter\u2019s own earlier listener (info) or as a stranger (warn)', () => {
  assert.deepEqual(strangerLine(true).level, 'info')
  assert.match(strangerLine(true).msg, /its own earlier listeners came back into the call \(LiveKit restarted\?\)/)
  assert.deepEqual(strangerLine(false).level, 'warn')
  assert.match(strangerLine(false).msg, /doesn't name as its own was taken out of the call/)
})
