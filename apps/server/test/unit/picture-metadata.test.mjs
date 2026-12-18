// Pictures kept without their metadata where sharp can't re-encode them (0.9.19, part eleven, lib/pictureMeta.ts): a
// HEIC's Exif and XMP items zeroed through iinf and iloc, a DNG's GPS IFD emptied and its people, dates, serials, maker
// note and XMP zeroed, the rest byte for byte; raws told from plain TIFFs; a HEIC that doesn't parse refused. 0.9.19,
// part twelve: a DNG's camera blanked, what reading it needs kept, its preview's Exif and XMP gone; older raws, JPEG XL,
// JPEG 2000 and HEIF sequences; a parser's error refused as unreadable.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MetadataNotRemovable, isPsd, otherPicture, otherRaw, tiffKind, zeroHeifMetadata, zeroPsdMetadata, zeroTiffMetadata } from '../../src/lib/pictureMeta.ts'

const PIC = (n) => readFileSync(new URL(`../integration/fixtures/pictures/${n}`, import.meta.url))
const told = ['Our address', 'iPhone 15', 'Mara Lindqvist', 'SN-99887766', '2026:10:20', 'Lightroom', 'GPSLatitude']
const tells = (b) => told.filter((w) => b.includes(Buffer.from(w)))
// Every byte that differs lies inside the metadata: the count of changed bytes is small, the length the same
const changed = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n }

test('a HEIC: its Exif and XMP items zeroed, its structure and picture untouched', () => {
  const before = PIC('gps.heic'), after = zeroHeifMetadata(before)
  assert.ok(tells(before).length >= 3)
  assert.deepEqual(tells(after), [])
  assert.equal(after.length, before.length)
  // The fake picture (64 bytes of 0x11) is still there
  assert.ok(after.includes(Buffer.alloc(64, 0x11)))
  assert.ok(changed(before, after) < 600)
})

test('a HEIC that doesn’t parse is refused, never passed through', () => {
  const broken = Buffer.concat([PIC('gps.heic').subarray(0, 60), Buffer.from([0, 0, 0, 255]), Buffer.from('iloc'), Buffer.alloc(16)])
  assert.throws(() => zeroHeifMetadata(broken), MetadataNotRemovable)
})

test('a DNG: the GPS IFD emptied, people, dates, serials, the maker note and XMP zeroed, and (part twelve) its camera blanked; its picture kept', () => {
  const before = PIC('gps.dng'), after = zeroTiffMetadata(before)
  assert.equal(tiffKind(before, 'x.dng'), 'dng')
  assert.deepEqual(tells(after), [])
  assert.ok(!after.includes(Buffer.from([40, 0, 0, 0, 1, 0, 0, 0, 41, 0, 0, 0, 1, 0, 0, 0])), 'the latitude')
  assert.ok(before.includes(Buffer.from('Canon EOS R5')) && !after.includes(Buffer.from('Canon EOS R5')) && !after.includes(Buffer.from('Canon\0')), 'Make, Model and UniqueCameraModel blanked')
  assert.ok(after.subarray(after.length - 16).equals(before.subarray(before.length - 16)), 'the picture')
})

// 0.9.19, part twelve (the second reader of part eleven): what reading a DNG needs stays; Windows' XP tags, the preview's
// date and its embedded JPEG preview's own Exif and XMP go. preview.dng: IFD0 a JPEG preview (APP1 Exif naming a phone,
// APP1 XMP with a place), XPTitle and XPAuthor in UTF-16, PreviewDateTime; its raw a SubIFD with ActiveArea,
// AsShotICCProfile and ExtraCameraProfiles
test('a DNG keeps ActiveArea, AsShotICCProfile and ExtraCameraProfiles; its XP tags, preview date and preview’s Exif and XMP go', () => {
  const before = PIC('preview.dng'), after = zeroTiffMetadata(before)
  assert.equal(tiffKind(before, 'x.dng'), 'dng')
  const utf16 = (w) => Buffer.from(w, 'utf16le')
  assert.ok(before.includes(utf16('Our address')) && before.includes(Buffer.from('iPhone 15 at Our address')) && before.includes(Buffer.from('2026:10:20 09:15:00')))
  assert.deepEqual([after.includes(utf16('Our address')), after.includes(utf16('Mara Lindqvist')), after.includes(Buffer.from('2026:10:20')), after.includes(Buffer.from('iPhone 15')), after.includes(Buffer.from('GPSLatitude')), after.includes(Buffer.from('Canon'))],
    [false, false, false, false, false, false])
  // ActiveArea's four longs (1, 2, 3, 4) and the profile, as they were
  assert.ok(after.includes(Buffer.from([1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0])), 'ActiveArea')
  assert.ok(after.includes(Buffer.from('ICCPROF!')), 'AsShotICCProfile')
  // The preview is still a JPEG: its markers where they were, only the APP1 payloads zeroed
  const at = before.indexOf(Buffer.from([0xff, 0xd8, 0xff, 0xe1]))
  assert.ok(at > 0 && after.subarray(at, at + 6).equals(before.subarray(at, at + 6)))
  const sos = before.indexOf(Buffer.from([0xff, 0xda]), at)
  assert.ok(after.subarray(sos).equals(before.subarray(sos)), 'the preview’s picture and everything after it')
  assert.equal(after.length, before.length)
})

test('older raws refused by their first bytes (CRW, X3F, MRW); JPEG XL and JPEG 2000 told apart; a HEIF image sequence refused', () => {
  const crw = Buffer.concat([Buffer.from('II'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('HEAPCCDR'), Buffer.alloc(8)])
  assert.deepEqual([crw, Buffer.from('FOVb\0\0\0\0'), Buffer.from('\0MRM\0\0\0\0'), Buffer.from('GIF89a')].map(otherRaw), [true, true, true, false])
  assert.deepEqual([Buffer.from([0xff, 0x0a, 1, 2]), Buffer.from('0000000c4a584c200d0a870a', 'hex'), Buffer.from('0000000c6a5020200d0a870a', 'hex'), Buffer.from([0xff, 0x4f, 0xff, 0x51]), Buffer.from([0xff, 0xd8, 0xff, 0xe0])].map(otherPicture),
    ['jxl', 'jxl', 'jp2', 'jp2', null])
  const moov = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('moov'), Buffer.from([0, 0, 0, 8]), Buffer.from('trak')])
  assert.throws(() => zeroHeifMetadata(Buffer.concat([PIC('gps.heic'), moov])), MetadataNotRemovable)
})

test('a crafted HEIC that throws in its parser (past its end) is refused as unreadable, never passed through or thrown on', async () => {
  const { processUpload, PictureUnkeepable } = await import('../../src/lib/imageEncode.ts')
  const sized = (t, body) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(t), body]); b.writeUInt32BE(b.length, 0); return b }
  const ftyp = sized('ftyp', Buffer.from('heic\0\0\0\0mif1heic'))
  const iloc = sized('iloc', Buffer.from([0, 0, 0, 0, 0x44, 0, 0, 0]))
  // An infe box (version 2) whose fields run past the end of the file
  const infe = sized('infe', Buffer.from([2, 0, 0, 0]))
  const iinf = sized('iinf', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1]), infe]))
  const meta = sized('meta', Buffer.concat([Buffer.from([0, 0, 0, 0]), iloc, iinf]))
  const crafted = Buffer.concat([ftyp, meta])
  await assert.rejects(processUpload(crafted, 'IMG_0001.HEIC', 'image/heic'), (err) => err instanceof PictureUnkeepable && err.why === 'unreadable')
})

test('raws told from plain TIFFs: a DNG, a raw by its name or its mark, a scanner’s TIFF; other raws by their first bytes', () => {
  assert.deepEqual([tiffKind(PIC('gps.dng'), 'a.dng'), tiffKind(PIC('gps.tif'), 'scan.tif'), tiffKind(PIC('gps.tif'), 'DSC_1.NEF'), tiffKind(Buffer.from('not a tiff'), 'x.tif')], ['dng', 'tiff', 'raw', null])
  const cr2 = Buffer.from(PIC('gps.tif')); cr2.write('CR', 8, 'latin1')
  assert.equal(tiffKind(cr2, 'IMG.jpg'), 'raw')
  assert.deepEqual([Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypcrx '), Buffer.alloc(8)]), Buffer.from('FUJIFILMCCD-RAW 0201'), Buffer.from('IIRO\x08\0\0\0'), Buffer.from('IIU\0\x08\0\0\0'), PIC('gps.heic')].map(otherRaw),
    [true, true, true, true, false])
})

// 0.9.19, part twelve's second read: a Photoshop document's metadata resources (IPTC 1028, URL 1035, Exif 1058, XMP 1060)
// zeroed where they lie, its resolution resource and picture as they were; gps.psd is a 1 x 1 RGB document that opens
test('a PSD: its Exif, XMP, IPTC and URL zeroed, its resolution and picture kept, the same length', () => {
  const before = PIC('gps.psd'), after = zeroPsdMetadata(before)
  assert.equal(isPsd(before), true)
  assert.ok(tells(before).length >= 3)
  assert.deepEqual([tells(after), after.includes(Buffer.from('example.com'))], [[], false])
  assert.equal(after.length, before.length)
  assert.ok(after.subarray(-3).equals(Buffer.from([0x9a, 0x6b, 0x45])), 'the picture')
  assert.ok(after.includes(Buffer.concat([Buffer.from('8BIM'), Buffer.from([3, 0xed])])), 'the resolution resource')
  assert.throws(() => zeroPsdMetadata(Buffer.concat([before.subarray(0, 40), Buffer.from('XXXX'), Buffer.alloc(16)])), MetadataNotRemovable)
})

// Part twelve's last read: a PSD holding a placed photo (a smart object's file in its layers, lnk2) with its own Exif and
// GPS is refused ('placed'), never kept with it; a resource cut off right at its name is refused as unreadable
test('a PSD with a placed photo carrying GPS is refused; one cut short at a name is unreadable', () => {
  assert.throws(() => zeroPsdMetadata(PIC('placed.psd')), (err) => err instanceof MetadataNotRemovable && err.why === 'placed')
  const psd = PIC('gps.psd')
  // The resources' length made to end just after the first resource's id: its name's length would be past the end
  const cut = Buffer.from(psd)
  cut.writeUInt32BE(6, 30)
  assert.throws(() => zeroPsdMetadata(cut), (err) => err instanceof MetadataNotRemovable && err.why === 'unreadable')
})

// 0.9.21: the cleaners' work bounded by the file's size (they run on the event loop, so a crafted file held the whole
// server: a 1 MB HEIC 21 s, a 1.1 MB DNG 22 s an IFD). Both shapes, as the uploads walk's probes built them, now finish
// at once: the HEIC's iloc naming more extents than it could hold is refused, the DNG's strips are walked once each
const heifWithExtents = (items, v2) => {
  const box = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]) }
  const full = (v, body) => Buffer.concat([Buffer.from([v, 0, 0, 0]), body])
  const ftyp = box('ftyp', Buffer.from('heic\0\0\0\0mif1heic', 'latin1'))
  const infe = box('infe', full(2, Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('Exif', 'latin1'), Buffer.from([0])])))
  const iinf = box('iinf', full(0, Buffer.concat([Buffer.from([0, 1]), infe])))
  // Every item with 65,535 extents of no stated size (offset, length and index sizes all 0)
  const head = Buffer.alloc(v2 ? 6 : 4)
  if (v2) head.writeUInt32BE(items, 2); else head.writeUInt16BE(items, 2)
  const size = v2 ? 10 : 8, per = Buffer.alloc(items * size)
  for (let i = 0; i < items; i++) { const o = i * size; if (v2) per.writeUInt32BE(2 + i, o); else per.writeUInt16BE(2 + (i % 60000), o); per.writeUInt16BE(0xffff, o + size - 2) }
  const iloc = box('iloc', full(v2 ? 2 : 1, Buffer.concat([head, per])))
  return Buffer.concat([ftyp, box('meta', full(0, Buffer.concat([iinf, iloc])))])
}
const dngWithStrips = (ifds, strips, fill, distinct = false) => {
  const n = 4, ifdSize = 2 + n * 12 + 4
  const offAt = 8 + ifds * ifdSize, lenAt = offAt + strips * 4, jpegAt = lenAt + strips * 4
  const buf = Buffer.alloc(jpegAt + fill, 0xff)
  buf.write('II', 0, 'latin1'); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4)
  for (let k = 0; k < ifds; k++) {
    const at = 8 + k * ifdSize
    buf.writeUInt16LE(n, at)
    const entry = (i, tag, type, count, value) => { const e = at + 2 + i * 12; buf.writeUInt16LE(tag, e); buf.writeUInt16LE(type, e + 2); buf.writeUInt32LE(count, e + 4); buf.writeUInt32LE(value, e + 8) }
    // Compression 7 (a JPEG), every strip at one long run of fill bytes, DNGVersion
    entry(0, 259, 3, 1, 7); entry(1, 273, 4, strips, offAt); entry(2, 279, 4, strips, lenAt); entry(3, 50706, 1, 4, 0x00000401)
    buf.writeUInt32LE(k + 1 < ifds ? at + ifdSize : 0, at + 2 + n * 12)
  }
  for (let i = 0; i < strips; i++) { buf.writeUInt32LE(jpegAt, offAt + i * 4); buf.writeUInt32LE(distinct ? fill - i : fill, lenAt + i * 4) }
  buf[jpegAt] = 0xff; buf[jpegAt + 1] = 0xd8
  return buf
}
const timed = (run) => { const t = performance.now(); let out; try { out = run() } catch (err) { out = err } return { out, ms: performance.now() - t } }

test('a HEIC whose iloc names billions of empty extents is refused at once', () => {
  for (const file of [heifWithExtents(65_535, false), heifWithExtents(100_000, true)]) {
    const { out, ms } = timed(() => zeroHeifMetadata(file))
    assert.ok(out instanceof MetadataNotRemovable && out.why === 'unreadable', String(out))
    assert.ok(ms < 200, `${file.length} bytes took ${Math.round(ms)} ms`)
  }
})

test('a DNG whose strips all point at one long run is walked once, and a walk past twice its size is refused', () => {
  const many = timed(() => zeroTiffMetadata(dngWithStrips(256, 10_000, 64 * 1024)))
  assert.ok(Buffer.isBuffer(many.out), String(many.out))
  assert.ok(many.ms < 200, `256 IFDs took ${Math.round(many.ms)} ms`)
  const distinct = timed(() => zeroTiffMetadata(dngWithStrips(1, 10_000, 64 * 1024, true)))
  assert.ok(distinct.out instanceof MetadataNotRemovable && distinct.out.why === 'unreadable', String(distinct.out))
  assert.ok(distinct.ms < 200, `distinct strips took ${Math.round(distinct.ms)} ms`)
  // A real DNG is cleaned as before
  assert.ok(Buffer.isBuffer(zeroTiffMetadata(PIC('gps.dng'))))
})

// The second read of 0.9.21: zeroing bounded too. Extents or tag values that each name (nearly) the whole file, again and
// again, zeroed the same bytes over and over (a 24 MB HEIC held the server 51 s, a DNG 30 s). Each range is now zeroed
// once, and all the zeroing together may not pass twice the file's size: the same range named again finishes at once,
// different ranges past the budget are refused
const heifFills = (mb, extents, distinct) => {
  const box = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]) }
  const full = (v, body) => Buffer.concat([Buffer.from([v, 0, 0, 0]), body])
  const ftyp = box('ftyp', Buffer.from('heic\0\0\0\0mif1heic', 'latin1'))
  const infe = box('infe', full(2, Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('Exif', 'latin1'), Buffer.from([0])])))
  const iinf = box('iinf', full(0, Buffer.concat([Buffer.from([0, 1]), infe])))
  // iloc version 0, 4-byte offsets and lengths: one item (the Exif one) per 65,535 extents, each past the iloc to the end
  const items = Math.ceil(extents / 65_535)
  const head = 24 + 12 + (14 + 21) + 12 + 4 + items * 6 + extents * 8, size = mb * 1024 * 1024
  const parts = []
  for (let left = extents; left > 0;) {
    const k = Math.min(65_535, left); left -= k
    const it = Buffer.alloc(6 + k * 8)
    it.writeUInt16BE(1, 0); it.writeUInt16BE(k, 4)
    for (let e = 0; e < k; e++) { const d = distinct ? e % 1000 : 0; it.writeUInt32BE(head + d, 6 + e * 8); it.writeUInt32BE(size - head - d, 10 + e * 8) }
    parts.push(it)
  }
  const iloc = box('iloc', full(0, Buffer.concat([Buffer.from([0x44, 0, (items >> 8) & 255, items & 255]), ...parts])))
  const start = Buffer.concat([ftyp, box('meta', full(0, Buffer.concat([iinf, iloc])))])
  assert.equal(start.length, head)
  return Buffer.concat([start, Buffer.alloc(size - head)])
}
const dngFills = (mb, ifds, distinct) => {
  const size = mb * 1024 * 1024, file = Buffer.alloc(size), ifdBytes = 2 + 4096 * 12 + 4, first = size - ifds * ifdBytes
  file.write('II', 0, 'latin1'); file.writeUInt16LE(42, 2); file.writeUInt32LE(first, 4)
  for (let k = 0; k < ifds; k++) {
    const at = first + k * ifdBytes
    file.writeUInt16LE(4096, at)
    for (let i = 0; i < 4096; i++) {
      const e = at + 2 + i * 12, dng = k === 0 && i === 0, d = distinct ? i : 0
      // DNGVersion first, then ImageDescription (zeroed) over and over, each most of the file
      file.writeUInt16LE(dng ? 50706 : 270, e); file.writeUInt16LE(dng ? 1 : 7, e + 2)
      file.writeUInt32LE(dng ? 4 : first - 16 - d, e + 4); file.writeUInt32LE(dng ? 0x00000401 : 16 + d, e + 8)
    }
    file.writeUInt32LE(k + 1 < ifds ? at + ifdBytes : 0, at + 2 + 4096 * 12)
  }
  return file
}

test('a HEIC naming one long run in 100,000 extents zeroes it once; different runs past twice its size are refused', () => {
  const same = timed(() => zeroHeifMetadata(heifFills(8, 100_000, false)))
  assert.ok(Buffer.isBuffer(same.out), String(same.out))
  assert.ok(same.ms < 200, `the same run took ${Math.round(same.ms)} ms`)
  const different = timed(() => zeroHeifMetadata(heifFills(8, 100_000, true)))
  assert.ok(different.out instanceof MetadataNotRemovable && different.out.why === 'unreadable', String(different.out))
  assert.ok(different.ms < 200, `different runs took ${Math.round(different.ms)} ms`)
})

test('a DNG naming one long run in 4,096 tags of 15 IFDs zeroes it once; different runs past twice its size are refused', () => {
  const same = timed(() => zeroTiffMetadata(dngFills(8, 15, false)))
  assert.ok(Buffer.isBuffer(same.out), String(same.out))
  assert.ok(same.ms < 200, `the same run took ${Math.round(same.ms)} ms`)
  const different = timed(() => zeroTiffMetadata(dngFills(8, 15, true)))
  assert.ok(different.out instanceof MetadataNotRemovable && different.out.why === 'unreadable', String(different.out))
  assert.ok(different.ms < 200, `different runs took ${Math.round(different.ms)} ms`)
})

// The third read of 0.9.21: the IFDs' queue. Every Exif, SubIFDs, Interop and GPS entry queued up to 64 pointers, and an
// IFD already read was only passed over when taken off the queue, so 4,096 entries each pointing at IFD0 queued 262,144
// of them an IFD (a 1 MB file held the server 28 s). An IFD is now queued once, each pointer costs four bytes of the
// budget, and past 65,536 entries in all (no real DNG has more than a few hundred) the file is refused
const dngPointers = (ifds, kind) => {
  const ifdBytes = 2 + 4096 * 12 + 4, size = Math.max(1 << 20, 512 + ifds * ifdBytes), file = Buffer.alloc(size)
  const first = size - ifds * ifdBytes, poolAt = 16
  file.write('II', 0, 'latin1'); file.writeUInt16LE(42, 2); file.writeUInt32LE(first, 4)
  // 64 pointers, all to IFD0
  for (let i = 0; i < 64; i++) file.writeUInt32LE(first, poolAt + i * 4)
  for (let k = 0; k < ifds; k++) {
    const at = first + k * ifdBytes
    file.writeUInt16LE(4096, at)
    for (let i = 0; i < 4096; i++) {
      const e = at + 2 + i * 12
      if (k === 0 && i === 0) { file.writeUInt16LE(50706, e); file.writeUInt16LE(1, e + 2); file.writeUInt32LE(4, e + 4); file.writeUInt32LE(0x00000401, e + 8); continue }
      // An Exif IFD pointer listing those 64, or a tiny ImageDescription of its own
      if (kind === 'pointers') { file.writeUInt16LE(34665, e); file.writeUInt16LE(4, e + 2); file.writeUInt32LE(64, e + 4); file.writeUInt32LE(poolAt, e + 8) }
      else { file.writeUInt16LE(270, e); file.writeUInt16LE(7, e + 2); file.writeUInt32LE(4, e + 4); file.writeUInt32LE(0x41414141, e + 8) }
    }
    file.writeUInt32LE(k + 1 < ifds ? at + ifdBytes : 0, at + 2 + 4096 * 12)
  }
  return file
}

test('an IFD whose 4,096 entries each point 64 times at itself is read once, at once', () => {
  const one = timed(() => zeroTiffMetadata(dngPointers(1, 'pointers')))
  assert.ok(Buffer.isBuffer(one.out), String(one.out))
  assert.ok(one.ms < 200, `took ${Math.round(one.ms)} ms`)
  // Eight such IFDs ask for more pointers than twice the file: refused, at once
  const eight = timed(() => zeroTiffMetadata(dngPointers(8, 'pointers')))
  assert.ok(eight.out instanceof MetadataNotRemovable && eight.out.why === 'unreadable', String(eight.out))
  assert.ok(eight.ms < 200, `eight took ${Math.round(eight.ms)} ms`)
})

test('a DNG with more than 65,536 entries in all is refused', () => {
  const capped = timed(() => zeroTiffMetadata(dngPointers(17, 'tiny')))
  assert.ok(capped.out instanceof MetadataNotRemovable && capped.out.why === 'unreadable', String(capped.out))
  assert.ok(capped.ms < 200, `took ${Math.round(capped.ms)} ms`)
  // 16 full IFDs (65,536 entries) are still read
  assert.ok(Buffer.isBuffer(zeroTiffMetadata(dngPointers(16, 'tiny'))))
})
