// A PNG kept lossless (0.9.18, lib/imageEncode.ts): its encode costs several times a photo's, so lossless encodes take
// turns. A JPEG isn't held up behind them; one person can't queue more than three; a picture that waits too long is
// kept lossy instead; and one whose request went away leaves the queue.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { LOSSLESS_WAITING_MAX, LaneAbandoned, LaneFull, losslessLane, losslessPeak, processUpload } from '../../src/lib/imageEncode.ts'

const noise = (w, h, seed) => { const b = Buffer.alloc(w * h * 3); let s = seed; for (let i = 0; i < b.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; b[i] = s >> 16 } return b }
const png = (seed, w = 1600, h = 1200) => sharp(noise(w, h, seed), { raw: { width: w, height: h, channels: 3 } }).png().toBuffer()
const jpeg = (seed) => sharp(noise(400, 300, seed), { raw: { width: 400, height: 300, channels: 3 } }).jpeg().toBuffer()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// A lane held busy until let go
const hold = () => { let free; const busy = losslessLane(() => new Promise((r) => { free = r })); return { busy, free: () => free() } }

test('two big PNGs sent at once are encoded one after the other, every pixel kept', async () => {
  const [a, b] = await Promise.all([png(1), png(2)])
  const [x, y] = await Promise.all([processUpload(a, 'a.png', 'image/png'), processUpload(b, 'b.png', 'image/png')])
  assert.deepEqual(losslessPeak(), { peak: 1, lanes: 1 })
  assert.deepEqual([x.contentType, y.contentType, !!x.lossy], ['image/webp', 'image/webp', false])
  const [want, got] = await Promise.all([sharp(a).raw().toBuffer(), sharp(x.data).removeAlpha().raw().toBuffer()])
  assert.ok(want.equals(got), 'every pixel kept')
})

test('a JPEG sent while PNGs wait their turn is done first, and stays lossy', async () => {
  const [a, b, c] = await Promise.all([png(3, 2000, 1500), png(4, 2000, 1500), jpeg(5)])
  const done = []
  const pngs = [processUpload(a, 'a.png', 'image/png').then(() => done.push('png a')), processUpload(b, 'b.png', 'image/png').then(() => done.push('png b'))]
  await sleep(20) // both PNGs are in: one encoding, one waiting
  const out = await processUpload(c, 'c.jpg', 'image/jpeg')
  done.push('jpeg')
  await Promise.all(pngs)
  assert.equal(done[0], 'jpeg', `finished in the order ${done.join(', ')}`)
  const [want, got] = await Promise.all([sharp(c).raw().toBuffer(), sharp(out.data).removeAlpha().raw().toBuffer()])
  assert.ok(!want.equals(got))
})

test(`one person has at most ${LOSSLESS_WAITING_MAX} waiting; the next is turned away, someone else's isn't`, async () => {
  const lane = hold()
  const queued = Array.from({ length: LOSSLESS_WAITING_MAX }, () => losslessLane(async () => 'ok', { owner: 'mara' }))
  await assert.rejects(losslessLane(async () => 'ok', { owner: 'mara' }), LaneFull)
  const other = losslessLane(async () => 'theirs', { owner: 'theo' })
  lane.free()
  await lane.busy
  assert.deepEqual(await Promise.all(queued), ['ok', 'ok', 'ok'])
  assert.equal(await other, 'theirs')
})

test('waiting too long, a picture is kept lossy instead, and says so', async () => {
  const lane = hold()
  assert.equal(await losslessLane(async () => 'never', { waitMs: 30 }), null)
  const out = await processUpload(await png(6, 300, 200), 'late.png', 'image/png', { waitMs: 30 })
  lane.free()
  await lane.busy
  assert.equal(out.lossy, true)
})

test('an upload given up while it waits leaves the queue without being encoded', async () => {
  const lane = hold()
  const gone = new AbortController()
  let ran = false
  const waitingOne = losslessLane(async () => { ran = true }, { signal: gone.signal })
  gone.abort()
  await assert.rejects(waitingOne, LaneAbandoned)
  lane.free()
  await lane.busy
  await sleep(10)
  assert.equal(ran, false)
})
