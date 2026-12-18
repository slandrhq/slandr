// 0.10.2 (D4, lib/pictureSize.ts): the viewer opens on a picture's 1280 px copy and fetches the stored file only when
// the picture is shown over 1.25 times the copy's long edge in device pixels; its frame is sized before it loads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { COPY_SIDE, PAST_COPY, copySide, firstUrl, frameSize, needsFile } from '../../src/lib/pictureSize.ts'

const photo = { stored: 4032, copy: copySide(4032, 3024) }
test('the copy is 1280 px on its long edge, made only past it', () => {
  assert.equal(COPY_SIDE, 1280)
  assert.equal(copySide(4032, 3024), 1280)
  assert.equal(copySide(3024, 4032), 1280)
  assert.equal(copySide(900, 600), 900)
  assert.equal(copySide(null, null), null)
})
test('opens on the copy, or the file when there is none', () => {
  assert.equal(firstUrl({ url: '/a/x.webp', previewUrl: '/a/x.webp?preview=1' }), '/a/x.webp?preview=1')
  assert.equal(firstUrl({ url: '/a/x.webp', previewUrl: null }), '/a/x.webp')
})
test('a phone at 3x and a 1080 x 1920 window keep the copy; a large picture at 2x gets the file', () => {
  // A phone: 374 CSS px wide at DPR 3 is 1122 device px, a 4:3 photo's long edge
  assert.equal(needsFile({ ...photo, shown: 374 * 3 }), false)
  // 1080 x 1920, a portrait photo at 872 x 1163 CSS px, DPR 1
  assert.equal(needsFile({ ...photo, shown: 1163 }), false)
  // 1440 x 900 at DPR 1: 920 px
  assert.equal(needsFile({ ...photo, shown: 920 }), false)
  // The same window at DPR 2: 1840 device px
  assert.equal(needsFile({ ...photo, shown: 920 * 2 }), true)
})
test('the line is 1.25 times the copy: 1600 px for a 1280 px copy', () => {
  assert.equal(PAST_COPY, 1.25)
  assert.equal(needsFile({ ...photo, shown: 1600 }), false)
  assert.equal(needsFile({ ...photo, shown: 1601 }), true)
})
test('nothing to fetch when the copy is the whole picture', () => {
  // Stored at 1400 px: its copy is 1280, so the file can help only past 1600 shown, which a 1400 px frame never is at 1x
  assert.equal(needsFile({ stored: 1400, copy: 1280, shown: 1400 }), false)
  assert.equal(needsFile({ stored: 1400, copy: 1280, shown: 2800 }), true)
  // No copy made (1280 px or less): the copy's size equals the stored one
  assert.equal(needsFile({ stored: 900, copy: 900, shown: 5000 }), false)
  // Size not stored: the loaded copy's own size says; smaller than 1280 means it is the picture itself
  assert.equal(needsFile({ stored: null, copy: 800, shown: 5000 }), false)
  assert.equal(needsFile({ stored: null, copy: 1280, shown: 2000 }), true)
  // Not known yet, or not on screen
  assert.equal(needsFile({ stored: null, copy: null, shown: 2000 }), false)
  assert.equal(needsFile({ ...photo, shown: 0 }), false)
  assert.equal(needsFile({ ...photo, shown: NaN }), false)
})
test('the frame: the picture\'s ratio, as large as fits the stage, never past its own size', () => {
  assert.deepEqual(frameSize(4032, 3024), { aspectRatio: '4032 / 3024', width: 'min(4032px, 100cqw - var(--viewer-nav, 0px), 100cqh * 1.3333)' })
  assert.deepEqual(frameSize(600, 800), { aspectRatio: '600 / 800', width: 'min(600px, 100cqw - var(--viewer-nav, 0px), 100cqh * 0.75)' })
  assert.equal(frameSize(null, 300), null)
  assert.equal(frameSize(300, 0), null)
})
