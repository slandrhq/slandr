// Videos waiting their turn (0.9.19, part twelve): the tray's line, where an upload stands, and Health's line for the
// queue (src/lib/videoQueue.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { queueLine, uploadStage, waitedFor, healthQueueLine } = await import('../../src/lib/videoQueue.ts')
const video = (state) => ({ id: 'a', filename: 'lathe.mp4', contentType: 'video/mp4', bytes: 1, image: false, width: 320, height: 240, url: '/x', previewUrl: null, altText: null, ...(state && { state }) })

test('the tray’s line: how many are ahead, next, then preparing', () => {
  assert.equal(queueLine({ state: 'waiting', ahead: 2 }), 'Waiting its turn · 2 ahead')
  assert.equal(queueLine({ state: 'waiting', ahead: 0 }), 'Waiting its turn · next')
  assert.equal(queueLine({ state: 'waiting' }), 'Waiting its turn · next')
  assert.equal(queueLine({ state: 'preparing', ahead: 0 }), 'Preparing…')
})

test('where an upload stands: what the answer said, then what was heard since', () => {
  assert.equal(uploadStage(video('preparing')), 'waiting')
  assert.equal(uploadStage(video('preparing'), { state: 'preparing' }), 'waiting')
  assert.equal(uploadStage(video('preparing'), { state: 'ready' }), 'ready')
  assert.equal(uploadStage(video('preparing'), { state: 'failed' }), 'failed')
  assert.equal(uploadStage(video('failed')), 'failed')
  assert.equal(uploadStage(video()), 'ready')
})

test('how long the oldest has waited', () => {
  const now = Date.parse('2026-10-26T12:00:00Z')
  assert.equal(waitedFor('2026-10-26T11:59:40Z', now), 'under a minute')
  assert.equal(waitedFor('2026-10-26T11:59:00Z', now), '1 minute')
  assert.equal(waitedFor('2026-10-26T11:48:00Z', now), '12 minutes')
  assert.equal(waitedFor('2026-10-26T09:00:00Z', now), '3 hours')
})

test('Health’s line for the queue', () => {
  const now = Date.parse('2026-10-26T12:00:00Z')
  assert.equal(healthQueueLine({ waiting: 0, preparing: 0, oldestAt: null, bytes: 0, capBytes: 1, lanes: 1, failedToday: 0 }, now), 'None waiting · 1 at a time')
  assert.equal(healthQueueLine({ waiting: 3, preparing: 1, oldestAt: '2026-10-26T11:48:00Z', bytes: 5, capBytes: 10, lanes: 2, failedToday: 1 }, now),
    '3 waiting, 1 being prepared · the oldest for 12 minutes · 2 at a time · 1 couldn’t be prepared in the last day')
})
