// A video track's claim against its step (lib/videoLimits.ts videoOverStep, 0.10.0, K7), and which step a person's
// video is held to (stepFor). The honest claims are k7a's calibration, as LiveKit listed them in Chromium, Firefox and
// WebKit (browser-video-limits.test.mjs's header has the table).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TrackSource, TrackType } from 'livekit-server-sdk'
import { cameraStep, screenStep } from '@slandr/shared'
import { STEP_KEPT_S, holdStep, judgeVideo, letGoStep, recordStep, stepFor, videoOverStep } from '../../src/lib/videoLimits.ts'

const layer = (width, height, kbps) => ({ width, height, bitrate: kbps * 1000 })
const camera = (width, height, layers, more = {}) => ({ type: TrackType.VIDEO, source: TrackSource.CAMERA, width, height, mimeType: 'video/VP8', layers, codecs: [{ mimeType: 'video/VP8', layers: [] }], ...more })
const screen = (width, height, layers, more = {}) => camera(width, height, layers, { source: TrackSource.SCREEN_SHARE, ...more })

// What an honest app claimed, by step (k7a's table)
const HONEST_CAMERAS = {
  '360p': camera(640, 360, [layer(320, 180, 160), layer(640, 360, 450)]),
  '540p': camera(960, 540, [layer(320, 180, 160), layer(640, 360, 450), layer(960, 540, 800)]),
  '720p': camera(1280, 720, [layer(320, 180, 160), layer(640, 360, 450), layer(1280, 720, 1700)]),
  '1080p': camera(1920, 1080, [layer(320, 180, 160), layer(640, 360, 450), layer(1920, 1080, 3000)]),
}
const HONEST_SCREENS = {
  '360p15': screen(640, 360, [layer(320, 180, 150), layer(640, 360, 400)]),
  '720p5': screen(1280, 720, [layer(640, 360, 200), layer(1280, 720, 800)]),
  '720p15': screen(1280, 720, [layer(640, 360, 375), layer(1280, 720, 1500)]),
  '720p30': screen(1280, 720, [layer(640, 360, 500), layer(1280, 720, 2000)]),
  '1080p15': screen(1920, 1080, [layer(960, 540, 625), layer(1920, 1080, 2500)]),
  '1080p30': screen(1920, 1080, [layer(960, 540, 1250), layer(1920, 1080, 5000)]),
  '1080p60': screen(1920, 1080, [layer(960, 540, 2000), layer(1920, 1080, 8000)]),
}

test('an honest camera at each step is within it', () => {
  for (const [id, t] of Object.entries(HONEST_CAMERAS)) assert.equal(videoOverStep(t, cameraStep(id)), null, id)
})
test('an honest screen share at each step is within it (Firefox: one layer)', () => {
  for (const [id, t] of Object.entries(HONEST_SCREENS)) assert.equal(videoOverStep(t, screenStep(id)), null, id)
  assert.equal(videoOverStep(screen(1920, 1080, [layer(1920, 1080, 5000)]), screenStep('1080p30')), null)
})
test('a portrait phone counts as landscape; a 4:3 camera at 720p’s height is within 720p', () => {
  assert.equal(videoOverStep(camera(720, 1280, [layer(180, 320, 160), layer(360, 640, 450), layer(720, 1280, 1700)]), cameraStep('720p')), null)
  assert.equal(videoOverStep(camera(360, 640, [layer(180, 320, 160), layer(360, 640, 450)]), cameraStep('360p')), null)
  assert.equal(videoOverStep(camera(960, 720, [layer(480, 360, 450), layer(960, 720, 1700)]), cameraStep('720p')), null)
  assert.equal(videoOverStep(camera(1920, 804, [layer(960, 402, 1250), layer(1920, 804, 3000)]), cameraStep('1080p')), null)
})
test('a few pixels over (an odd crop) are taken; the next step is not', () => {
  assert.equal(videoOverStep(camera(648, 368, [layer(648, 368, 450)]), cameraStep('360p')), null)
  assert.equal(videoOverStep(camera(649, 360, [layer(649, 360, 450)]), cameraStep('360p')), 'size')
  assert.equal(videoOverStep(HONEST_CAMERAS['540p'], cameraStep('360p')), 'size')
  assert.equal(videoOverStep(HONEST_CAMERAS['1080p'], cameraStep('720p')), 'size')
  assert.equal(videoOverStep(camera(720, 1280, [layer(720, 1280, 450)]), cameraStep('360p')), 'size')
})
test('a camera claiming 1080p at a 360p step: size, whether the track or only a layer says it', () => {
  assert.equal(videoOverStep(camera(1920, 1080, [layer(1920, 1080, 450)]), cameraStep('360p')), 'size')
  assert.equal(videoOverStep(camera(640, 360, [layer(320, 180, 160), layer(1920, 1080, 450)]), cameraStep('360p')), 'size')
  // …in a second codec's layers too
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 450)], { codecs: [{ mimeType: 'video/VP8', layers: [layer(1920, 1080, 450)] }] }), cameraStep('360p')), 'size')
  // A video with no size claimed has nothing to hold to the step
  assert.equal(videoOverStep(camera(0, 0, []), cameraStep('360p')), 'size')
})
test('four layers, or a layer bigger than its track', () => {
  assert.equal(videoOverStep(camera(640, 360, [layer(160, 90, 80), layer(320, 180, 160), layer(480, 270, 300), layer(640, 360, 450)]), cameraStep('360p')), 'layers')
  assert.equal(videoOverStep(camera(320, 180, [layer(320, 180, 160), layer(640, 360, 450)]), cameraStep('360p')), 'layers')
})
test('a 10 Mbps claim at a 360p step: bitrate; a little over is taken', () => {
  assert.equal(videoOverStep(camera(640, 360, [layer(320, 180, 160), layer(640, 360, 10_000)]), cameraStep('360p')), 'bitrate')
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 495)]), cameraStep('360p')), null)
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 496)]), cameraStep('360p')), 'bitrate')
})
test('VP9 or AV1 (layers inside one stream): codec; H.264 is taken; case doesn’t matter', () => {
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 450)], { mimeType: 'video/VP9', codecs: [{ mimeType: 'video/VP9', layers: [] }] }), cameraStep('360p')), 'codec')
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 450)], { codecs: [{ mimeType: 'video/vp8' }, { mimeType: 'video/AV1' }] }), cameraStep('360p')), 'codec')
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 450)], { mimeType: 'video/H264', codecs: [{ mimeType: 'video/H264' }] }), cameraStep('360p')), null)
  assert.equal(videoOverStep(camera(640, 360, [layer(640, 360, 450)], { mimeType: '', codecs: [] }), cameraStep('360p')), null)
})
test('video as the microphone, a share’s sound or no source: over at once, whatever its size (S39)', () => {
  for (const source of [TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE_AUDIO, TrackSource.UNKNOWN]) {
    assert.equal(videoOverStep(camera(320, 180, [layer(320, 180, 100)], { source }), cameraStep('1080p')), 'source', String(source))
    assert.equal(videoOverStep(camera(320, 180, [], { source }), null), 'source', String(source))
  }
})
test('audio is never judged here (audio named as video is lib/voice’s)', () => {
  assert.equal(videoOverStep({ type: TrackType.AUDIO, source: TrackSource.CAMERA, width: 0, height: 0 }, cameraStep('360p')), null)
  assert.equal(videoOverStep({ type: TrackType.AUDIO, source: TrackSource.MICROPHONE, width: 0, height: 0 }, cameraStep('360p')), null)
})

// A Redis with get and set alone, for stepFor's note
const fakeRedis = () => {
  const m = new Map(), ttl = new Map()
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v, ex, s) => { m.set(k, v); ttl.set(k, ex === 'EX' ? s : -1); return 'OK' },
    persist: async (k) => { if (!m.has(k)) return 0; ttl.set(k, -1); return 1 },
    expire: async (k, s) => { if (!m.has(k)) return 0; ttl.set(k, s); return 1 },
    ttl: (k) => (m.has(k) ? ttl.get(k) : -2),
    map: m,
  }
}

test('the step a person is held to: the one at their join, or now’s if higher', async () => {
  const fastify = { redis: fakeRedis() }
  // Nothing noted: now's
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.CAMERA, { camera: '360p', screen: '720p5' })).id, '360p')
  await recordStep(fastify, 'c', 'u', { camera: '720p', screen: '1080p30' })
  // An Admin lowered the steps mid-call: still the join's
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.CAMERA, { camera: '360p', screen: '720p5' })).id, '720p')
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.SCREEN_SHARE, { camera: '360p', screen: '720p5' })).id, '1080p30')
  // …raised: now's
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.CAMERA, { camera: '1080p', screen: '1080p60' })).id, '1080p')
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.SCREEN_SHARE, { camera: '1080p', screen: '1080p60' })).id, '1080p60')
  // Someone else, another call: their own
  assert.equal((await stepFor(fastify, 'c', 'v', TrackSource.CAMERA, { camera: '360p', screen: '720p5' })).id, '360p')
  assert.equal((await stepFor(fastify, 'd', 'u', TrackSource.CAMERA, { camera: '360p', screen: '720p5' })).id, '360p')
  // No step for a source that takes no video; a broken note is no note
  assert.equal(await stepFor(fastify, 'c', 'u', TrackSource.MICROPHONE, { camera: '360p', screen: '720p5' }), null)
  fastify.redis.map.set('voicestep:c:u', '{')
  assert.equal((await stepFor(fastify, 'c', 'u', TrackSource.CAMERA, { camera: '360p', screen: '720p5' })).id, '360p')
})

test('judging a track: within the noted step needs nothing else; past it, now’s step is asked for, and the higher holds', async () => {
  const fastify = { redis: fakeRedis() }
  let asked = 0
  const now = (q) => async () => { asked++; return q }
  await recordStep(fastify, 'c', 'u', { camera: '720p', screen: '1080p30' })
  assert.equal(await judgeVideo(fastify, 'c', 'u', HONEST_CAMERAS['720p'], now({ camera: '360p', screen: '720p5' })), null)
  assert.equal(asked, 0)
  // Past the noted step, and now's is higher still: within now's (an Admin raised it mid-call)
  assert.equal(await judgeVideo(fastify, 'c', 'u', HONEST_CAMERAS['1080p'], now({ camera: '1080p', screen: '1080p30' })), null)
  assert.equal(asked, 1)
  // Past both: why, and the step it was judged by
  const got = await judgeVideo(fastify, 'c', 'u', HONEST_CAMERAS['1080p'], now({ camera: '360p', screen: '720p5' }))
  assert.deepEqual([got.why, got.step.id], ['size', '720p'])
  // Nothing noted: now's
  assert.deepEqual(await judgeVideo(fastify, 'c', 'v', HONEST_CAMERAS['540p'], now({ camera: '360p', screen: '720p5' })).then((r) => [r.why, r.step.id]), ['size', '360p'])
  // A screen by the screen's step; video as a microphone is over with no step; audio isn't judged
  assert.equal(await judgeVideo(fastify, 'c', 'u', HONEST_SCREENS['1080p30'], now({ camera: '360p', screen: '360p15' })), null)
  assert.deepEqual(await judgeVideo(fastify, 'c', 'u', camera(320, 180, [], { source: TrackSource.MICROPHONE }), now({ camera: '360p', screen: '360p15' })), { why: 'source', step: null })
  assert.equal(await judgeVideo(fastify, 'c', 'u', { type: TrackType.AUDIO, source: TrackSource.CAMERA, width: 0, height: 0 }, now({ camera: '360p', screen: '360p15' })), null)
})

test('the step noted at a token: a day until they join, no end while they’re in the call, a day again once they leave', async () => {
  const fastify = { redis: fakeRedis() }
  await recordStep(fastify, 'c', 'u', { camera: '720p', screen: '1080p30' })
  assert.equal(fastify.redis.ttl('voicestep:c:u'), STEP_KEPT_S)
  await holdStep(fastify, 'c', 'u')
  assert.equal(fastify.redis.ttl('voicestep:c:u'), -1)
  await letGoStep(fastify, 'c', 'u')
  assert.equal(fastify.redis.ttl('voicestep:c:u'), STEP_KEPT_S)
})
