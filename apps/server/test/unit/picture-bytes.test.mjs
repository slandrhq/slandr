// What reaches sharp, by a file's first bytes (0.9.21, lib/pictureBytes.ts): only the pictures Slandr keeps, so libvips
// never parses anything else first (an SVG through librsvg above all). Every shape libvips itself hands to librsvg is
// turned away, and every picture format still gets through.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { pictureFormat, webPicture } from '../../src/lib/pictureBytes.ts'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
// Shapes libvips takes for an SVG and hands to librsvg (the last two librsvg then can't parse)
const svgs = {
  plain: Buffer.from(SVG),
  'with an XML declaration': Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${SVG}`),
  'after a byte-order mark and white space': Buffer.from(`\ufeff \n\t${SVG}`),
  'after a comment': Buffer.from(`<!-- a comment -->${SVG}`),
  'with a doctype': Buffer.from(`<!DOCTYPE svg>${SVG}`),
  gzipped: gzipSync(Buffer.from(SVG)),
  'after plain text': Buffer.from(`a long enough line of plain text before it ${SVG}`),
  'after form feeds': Buffer.from(`\f\v${SVG}`),
  // A comment that puts "ftyp" at byte 4: its first four bytes read as a box size of text, not a real one's
  'with ftyp in a comment first': Buffer.from(`<!--ftypheic-->${SVG}`),
}
const others = {
  'UTF-16': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SVG, 'utf16le')]),
  'an HTML page': Buffer.from('<!doctype html><p>hi</p>'),
  'plain text': Buffer.from('hello, not a picture'),
  'nothing': Buffer.alloc(0),
  'a PDF': Buffer.from('%PDF-1.7\n'),
}

test('no SVG, nor anything else that isn’t a picture, gets through', async () => {
  for (const [name, data] of Object.entries(svgs)) {
    // The test's own check that libvips hands these to librsvg: read as an SVG, or librsvg's XML parser's error
    const reached = await sharp(data).metadata().then((m) => m.format === 'svg', (err) => /XML/.test(err.message))
    assert.equal(reached, true, `${name}: libvips should hand it to librsvg`)
    assert.equal(pictureFormat(data), null, name)
    assert.equal(webPicture(data), null, name)
  }
  for (const [name, data] of Object.entries(others)) assert.equal(pictureFormat(data), null, name)
})

test('every picture format still gets through, by its own bytes', async () => {
  const base = sharp({ create: { width: 40, height: 30, channels: 4, background: '#3c3c3c' } })
  const made = {
    jpeg: await base.clone().jpeg().toBuffer(),
    png: await base.clone().png().toBuffer(),
    gif: await base.clone().gif().toBuffer(),
    webp: await base.clone().webp().toBuffer(),
    tiff: await base.clone().tiff().toBuffer(),
    heif: await base.clone().avif().toBuffer(),
  }
  for (const [format, data] of Object.entries(made)) {
    assert.equal(pictureFormat(data), format, format)
    assert.equal(webPicture(data), ['jpeg', 'png', 'gif', 'webp'].includes(format) ? format : null, format)
  }
  const PIC = (n) => readFileSync(new URL(`../integration/fixtures/pictures/${n}`, import.meta.url))
  assert.deepEqual(['gps.heic', 'gps.tif', 'gps.dng'].map((n) => pictureFormat(PIC(n))), ['heif', 'tiff', 'tiff'])
  assert.equal(pictureFormat(Buffer.from('0000000c4a584c200d0a870a', 'hex')), 'jxl')
  assert.equal(pictureFormat(Buffer.from('0000000c6a5020200d0a870a', 'hex')), 'jp2')
})
