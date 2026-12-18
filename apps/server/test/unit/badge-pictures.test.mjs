// A badge's picture (0.9.19, part nine; lib/media.ts kind 'badge'): kept still (a GIF's first frame), 160 px square,
// cut to a circle with its corners transparent, as WebP.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { processImage, isMediaKey, uploadLimit } from '../../src/lib/media.ts'

const frame = (color, w = 300, h = 200) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer()
const pixel = async (data, x, y) => {
  const { data: raw, info } = await sharp(data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const i = (y * info.width + x) * 4
  return [...raw.subarray(i, i + 4)]
}

test('a moving GIF becomes still: its first frame, one page', async () => {
  const gif = await sharp([await frame('#ff0000'), await frame('#0000ff')], { join: { animated: true } }).gif().toBuffer()
  assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2)
  const out = await processImage(gif, 'badge')
  assert.equal(out.animated, false)
  assert.equal(out.still, null)
  const meta = await sharp(out.data, { animated: true }).metadata()
  assert.deepEqual([meta.format, meta.pages ?? 1, meta.width, meta.height, meta.hasAlpha], ['webp', 1, 160, 160, true])
  const [r, g, b, a] = await pixel(out.data, 80, 80)
  assert.ok(r > 200 && g < 60 && b < 60 && a === 255, `the middle is the first frame's red, opaque: ${[r, g, b, a]}`)
})

test('a picture is cut to a circle: transparent corners, opaque inside', async () => {
  const out = await processImage(await frame('#2f6f5e', 400, 400), 'badge')
  for (const [x, y] of [[0, 0], [159, 0], [0, 159], [159, 159], [12, 12]]) assert.equal((await pixel(out.data, x, y))[3], 0, `corner ${x},${y}`)
  for (const [x, y] of [[80, 80], [80, 4], [4, 80], [155, 80], [80, 155]]) assert.ok((await pixel(out.data, x, y))[3] > 200, `inside ${x},${y}`)
})

test('up to 1 MB, kept under badges/', () => {
  assert.equal(uploadLimit('badge'), 1 << 20)
  assert.equal(isMediaKey(`badges/instance/${'a'.repeat(32)}.webp`), true)
  assert.equal(isMediaKey(`badges/${crypto.randomUUID()}/${'b'.repeat(32)}.webp`), true)
  assert.equal(isMediaKey(`badges/instance/${'a'.repeat(32)}.svg`), false)
})
