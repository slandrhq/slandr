// Full screen fills the screen (0.10.2 fullscreen): with the title strip (Windows) the page sits under it, 30 px down;
// in full screen, the window's own or a page's, the strip is hidden with no height and the page takes the whole window.
// Without a strip (Linux) the page fills the window either way. Plain Node: frame.js has no Electron in it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STRIP, frameOf } from '../src/frame.js'

const SIZES = [[640, 480], [1280, 800], [1080, 1920], [1920, 1080]]

test('with the strip, not full screen: the strip 30 px at the top, the page under it', () => {
  assert.equal(STRIP, 30)
  for (const [width, height] of SIZES) {
    assert.deepEqual(frameOf({ width, height, strip: true, full: false }), {
      strip: { visible: true, bounds: { x: 0, y: 0, width, height: 30 } },
      page: { x: 0, y: 30, width, height: height - 30 },
    }, `${width}x${height}`)
  }
})

test('with the strip, in full screen: the strip hidden with no height, the page over the whole window', () => {
  for (const [width, height] of SIZES) {
    assert.deepEqual(frameOf({ width, height, strip: true, full: true }), {
      strip: { visible: false, bounds: { x: 0, y: 0, width, height: 0 } },
      page: { x: 0, y: 0, width, height },
    }, `${width}x${height}`)
  }
})

test('without a strip (Linux): the page fills the window in both states, as before', () => {
  for (const [width, height] of SIZES) {
    for (const full of [false, true]) {
      const f = frameOf({ width, height, strip: false, full })
      assert.deepEqual(f.page, { x: 0, y: 0, width, height }, `${width}x${height} full=${full}`)
      assert.equal(f.strip.visible, false)
      assert.equal(f.strip.bounds.height, 0)
    }
  }
})

test('odd sizes: whole pixels, never negative, the strip never taller than the window', () => {
  assert.deepEqual(frameOf({ width: 0, height: 0, strip: true, full: false }), { strip: { visible: true, bounds: { x: 0, y: 0, width: 0, height: 0 } }, page: { x: 0, y: 0, width: 0, height: 0 } })
  assert.deepEqual(frameOf({ width: 800, height: 20, strip: true, full: false }).page, { x: 0, y: 20, width: 800, height: 0 })
  assert.deepEqual(frameOf({ width: 800.7, height: 600.5, strip: true, full: true }).page, { x: 0, y: 0, width: 800, height: 600 })
  assert.deepEqual(frameOf({ width: -5, height: Number.NaN, strip: true, full: true }).page, { x: 0, y: 0, width: 0, height: 0 })
})
