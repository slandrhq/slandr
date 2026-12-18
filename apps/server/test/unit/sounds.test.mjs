// Sounds keep only the sound (0.10.0 F6, S72): a WAV's format, fact and data chunks; an MP3's frames without ID3,
// APE, Lyrics3 or anything before or after them; an Ogg's first stream with its comments emptied, its pages numbered
// again and their CRCs worked out again. The clean file reads the same length as the upload, and cleans to itself.
// The files are made here by hand; S72's probe runs the same checks on ffmpeg's own WAV, MP3, Vorbis and Opus files.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { oggCrc, soundInfo } from '../../src/lib/sounds.ts'

const NOT_KEPT = 'That isn’t a sound Slandr can keep. Use an MP3, Ogg or WAV file.'
const secrets = (b) => [...new Set(b.toString('latin1').match(/SECRET-[A-Z0-9-]+/g) ?? [])]
const tail = (name, n) => Buffer.from(`${name} `.repeat(Math.ceil(n / (name.length + 1)))).subarray(0, n)
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const str = (s) => Buffer.from(s, 'latin1')
const clean = (b) => { const info = soundInfo(b); assert.deepEqual(soundInfo(info.bytes).bytes, info.bytes, 'a clean file cleans to itself'); return info }

// ---------------------------------------------------------------- WAV
const chunk = (id, body) => Buffer.concat([str(id), u32(body.length), body, Buffer.alloc(body.length % 2)])
const fmt = (rate, tag = 1, bits = 8, byteRate = rate * bits / 8) => { const b = Buffer.alloc(16); b.writeUInt16LE(tag, 0); b.writeUInt16LE(1, 2); b.writeUInt32LE(rate, 4); b.writeUInt32LE(byteRate, 8); b.writeUInt16LE(1, 12); b.writeUInt16LE(bits, 14); return b }
const riff = (...chunks) => { const body = Buffer.concat([str('WAVE'), ...chunks]); return Buffer.concat([str('RIFF'), u32(body.length), body]) }
const wavChunks = (b) => { const ids = []; for (let at = 12; at + 8 <= b.length;) { const s = b.readUInt32LE(at + 4); ids.push(b.toString('latin1', at, at + 4)); at += 8 + s + (s % 2) } return ids }

test('a WAV keeps its format and data chunks: LIST, id3, bext and bytes after the data go', () => {
  const data = Buffer.alloc(16000, 0x80)
  const raw = Buffer.concat([riff(chunk('LIST', Buffer.concat([str('INFO'), chunk('INAM', str('SECRET-LIST-NAME\0'))])), chunk('fmt ', fmt(8000)),
    chunk('id3 ', str('ID3\x03\x00\x00\x00\x00\x00\x10TIT2SECRET-ID3')), chunk('bext', str('SECRET-BEXT'.padEnd(602))), chunk('data', data)), tail('SECRET-TAIL', 100 * 1024)])
  assert.equal(secrets(raw).length, 4)
  const info = clean(raw)
  assert.deepEqual([info.type, info.durationMs, secrets(info.bytes), wavChunks(info.bytes), info.bytes.length, info.bytes.readUInt32LE(4)], ['wav', 2000, [], ['fmt ', 'data'], 12 + 24 + 8 + 16000, info.bytes.length - 8])
  assert.ok(info.bytes.subarray(-16000).equals(data), 'the data chunk is the sound as it came')
})

test('a compressed WAV keeps its fact chunk; a data size of 0 is written as the real one; an odd size gets its pad byte', () => {
  // IMA ADPCM: its format's two extra bytes kept, what's after them (and after the fact chunk's count) not
  const adpcm = chunk('fmt ', Buffer.concat([fmt(8000, 0x11, 4, 4055), Buffer.from([2, 0, 0xf9, 0x01]), str('SECRET-FMT')]))
  const info = clean(riff(adpcm, chunk('fact', Buffer.concat([u32(16000), str('SECRET-FACT')])), chunk('JUNK', Buffer.alloc(30, 0x53)), chunk('data', Buffer.alloc(8111, 7))))
  assert.deepEqual([wavChunks(info.bytes), info.durationMs, secrets(info.bytes), info.bytes.readUInt32LE(16), info.bytes.readUInt32LE(12 + 8 + 20 + 4)], [['fmt ', 'fact', 'data'], 2000, [], 20, 4])
  const pcm = clean(riff(chunk('fmt ', Buffer.concat([fmt(8000), Buffer.from([0, 0]), str('SECRET-PCM')])), chunk('data', Buffer.alloc(800, 0x80))))
  assert.deepEqual([pcm.bytes.readUInt32LE(16), secrets(pcm.bytes)], [16, []], 'PCM’s format is its 16 bytes')
  const zero = riff(chunk('fmt ', fmt(8000)), str('data'), u32(0), Buffer.alloc(8001, 0x80))
  const z = clean(zero)
  assert.deepEqual([z.durationMs, z.bytes.readUInt32LE(z.bytes.indexOf('data', 12, 'latin1') + 4), z.bytes.length % 2, z.bytes.readUInt32LE(4)], [1000, 8001, 0, z.bytes.length - 8])
})

// ---------------------------------------------------------------- MP3
// MPEG 1 Layer III, 128 kbit/s at 44.1 kHz: 417-byte frames of 1152 samples
const frame = (fill = 0) => { const f = Buffer.alloc(417, fill); f.set([0xff, 0xfb, 0x90, 0x00]); return f }
const frames = (n) => { const xing = frame(); xing.write('Xing', 36, 'latin1'); return Buffer.concat([xing, ...Array.from({ length: n - 1 }, () => frame(0x11))]) }
const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f])

test('an MP3 is its frames: ID3v2 and junk before, APE, Lyrics3, ID3v1 and bytes after go; the Xing frame stays', () => {
  const tag = Buffer.concat([str('TXXX'), u32(0), Buffer.alloc(2), str('\x00secret\x00SECRET-TXXX')])
  const id3 = Buffer.concat([str('ID3\x03\x00\x00'), syncsafe(tag.length), tag])
  const ape = Buffer.concat([str('APETAGEX'), Buffer.alloc(24), str('SECRET-APE'), str('APETAGEX'), Buffer.alloc(24)])
  const v1 = Buffer.concat([str('TAGSECRET-V1'), Buffer.alloc(116)])
  const sound = frames(77)
  const raw = Buffer.concat([id3, str('SECRET-JUNK'), sound, ape, str('LYRICSBEGINSECRET-LYRICS000020LYRICS200'), tail('SECRET-TAIL', 100 * 1024), v1])
  assert.equal(secrets(raw).length, 5)
  const info = clean(raw)
  assert.deepEqual([info.type, info.durationMs, secrets(info.bytes), info.bytes.length, info.bytes.toString('latin1', 36, 40)], ['mp3', 2011, [], 77 * 417, 'Xing'])
  assert.ok(info.bytes.equals(sound))
})

test('an MP3 frame cut off by the end of the file is left out, and the length counts only whole frames', () => {
  const info = clean(Buffer.concat([frames(40), frame().subarray(0, 200)]))
  assert.deepEqual([info.bytes.length, info.durationMs], [40 * 417, Math.round(40 * 1152 / 44.1)])
})

// ---------------------------------------------------------------- Ogg
const page = (flags, granule, serial, seq, packets, { open = false } = {}) => {
  // packets laid end to end; open: the last one goes on to the next page
  const lacing = [], body = []
  packets.forEach((p, i) => { for (let n = p.length; ; n -= 255) { if (n >= 255) lacing.push(255); else { if (!(open && i === packets.length - 1 && n === 0)) lacing.push(n); break } } body.push(p) })
  const out = Buffer.concat([str('OggS'), Buffer.from([0, flags]), Buffer.alloc(8), u32(serial), u32(seq), u32(0), Buffer.from([lacing.length]), Buffer.from(lacing), ...body])
  out.writeBigUInt64LE(BigInt(granule), 6)
  out.writeUInt32LE(oggCrc(out), 22)
  return out
}
const oggPages = (b) => {
  const out = []
  for (let at = 0; at + 27 <= b.length;) {
    const n = b[at + 26], lacing = [...b.subarray(at + 27, at + 27 + n)], size = lacing.reduce((s, x) => s + x, 0), p = Buffer.from(b.subarray(at, at + 27 + n + size))
    const crc = p.readUInt32LE(22); p.writeUInt32LE(0, 22)
    out.push({ flags: p[5], granule: p.readBigUInt64LE(6), serial: p.readUInt32LE(14), seq: p.readUInt32LE(18), crcOk: oggCrc(p) === crc, lacing, body: p.subarray(27 + n) })
    at += 27 + n + size
  }
  return out
}
const vorbisId = (rate) => { const b = Buffer.alloc(30); b[0] = 1; b.write('vorbis', 1, 'latin1'); b[11] = 1; b.writeUInt32LE(rate, 12); b[28] = 0xb8; b[29] = 1; return b }
const vorbisComment = Buffer.concat([Buffer.from([3]), str('vorbis'), u32(13), str('SECRET-VENDOR'), u32(1), u32(20), str('ARTIST=SECRET-ARTIST'), Buffer.from([1])])
const vorbisSetup = (n) => Buffer.concat([Buffer.from([5]), str('vorbis'), Buffer.alloc(n, 0x42)])
const audio = (n, fill) => Buffer.alloc(n, fill)

test('an Ogg Vorbis keeps its first stream with an empty comment header: another stream, a chained one and bytes after go', () => {
  const S = 0x1234, X = 0x5ec2e7, rate = 22050
  const raw = Buffer.concat([
    page(2, 0, S, 0, [Buffer.concat([vorbisId(rate), str('SECRET-AFTER-ID')])]),
    page(2, 0, X, 0, [str('fishead\0SECRET-OTHER-STREAM')]),
    page(0, 0, S, 1, [vorbisComment, vorbisSetup(3000)]),
    page(0, 22050, S, 2, [audio(400, 1), audio(300, 2)]),
    page(0, 0, X, 1, [str('SECRET-OTHER-DATA')]),
    page(4, 44100, S, 3, [audio(500, 3)]),
    page(4, 0, X, 2, [str('SECRET-OTHER-END')]),
    page(2, 0, 0x777, 0, [vorbisId(rate)]), page(0, 0, 0x777, 1, [vorbisComment, vorbisSetup(10)]), page(4, 9e6, 0x777, 2, [str('SECRET-CHAINED')]),
    tail('SECRET-TAIL', 4096),
  ])
  assert.equal(secrets(raw).length, 8)
  const info = clean(raw), pages = oggPages(info.bytes)
  assert.deepEqual([info.type, info.durationMs, secrets(info.bytes)], ['ogg', 2000, []])
  assert.deepEqual(pages.map((p) => [p.flags, p.granule, p.serial, p.seq, p.crcOk]), [[2, 0n, S, 0, true], [0, 0n, S, 1, true], [0, 22050n, S, 2, true], [4, 44100n, S, 3, true]])
  assert.deepEqual(pages[1].lacing.slice(0, 1), [16], 'the comment header is empty: no vendor, no comments, its framing bit')
  assert.ok(pages[1].body.subarray(16).equals(vorbisSetup(3000)), 'the setup header as it came')
  assert.ok(pages[0].body.equals(vorbisId(rate)) && pages[3].body.equals(audio(500, 3)))
})

test('a setup header over two pages, with sound on its last page: the headers laid out again, that sound on a page of its own with its granule', () => {
  const S = 9, setup = vorbisSetup(70_000), rate = 44100
  // The setup header spills over to a second page, which also holds two sound packets
  const raw = Buffer.concat([
    page(2, 0, S, 0, [vorbisId(rate)]),
    page(0, -1n & 0xffffffffffffffffn, S, 1, [vorbisComment, setup.subarray(0, 255 * 254)], { open: true }),
    page(1, 30000, S, 2, [setup.subarray(255 * 254), audio(100, 4), audio(90, 5)]),
    page(4, 88200, S, 3, [audio(700, 6)]),
  ])
  const info = clean(raw), pages = oggPages(info.bytes)
  assert.equal(info.durationMs, 2000)
  assert.ok(pages.every((p, i) => p.crcOk && p.seq === i && p.serial === S))
  const sound = pages.findIndex((p) => p.granule === 30000n)
  assert.deepEqual([pages[sound].lacing, pages[sound].flags, pages[sound - 1].granule, pages.at(-1).granule], [[100, 90], 0, 0n, 88200n])
  const headers = Buffer.concat(pages.slice(1, sound).map((p) => p.body))
  assert.ok(headers.equals(Buffer.concat([Buffer.from([3]), str('vorbis'), Buffer.alloc(8), Buffer.from([1]), setup])), 'an empty comment, then the setup header whole')
})

const opusHead = (preSkip) => { const b = Buffer.alloc(19); b.write('OpusHead', 0, 'latin1'); b[8] = 1; b[9] = 1; b.writeUInt16LE(preSkip, 10); b.writeUInt32LE(48000, 12); return b }
const opusTags = Buffer.concat([str('OpusTags'), u32(13), str('SECRET-VENDOR'), u32(1), u32(20), str('ARTIST=SECRET-ARTIST'), Buffer.alloc(200, 0x53)])

test('an Ogg Opus keeps OpusHead as it came and an empty OpusTags on a page of its own', () => {
  const S = 77
  const raw = Buffer.concat([page(2, 0, S, 0, [Buffer.concat([opusHead(312), str('SECRET-AFTER-HEAD')])]), page(0, 0, S, 1, [opusTags]), page(0, 48312, S, 2, [audio(160, 1), audio(160, 2)]), page(4, 96312, S, 3, [audio(160, 3)]), tail('SECRET-TAIL', 20)])
  const info = clean(raw), pages = oggPages(info.bytes)
  assert.deepEqual([info.durationMs, secrets(info.bytes), pages.length, pages[1].lacing, pages[1].body.toString('latin1', 0, 8), pages[1].body.length], [2000, [], 4, [16], 'OpusTags', 16])
  assert.ok(pages[0].body.equals(opusHead(312)) && pages.every((p) => p.crcOk))
})

test('an OpusHead with a channel mapping table keeps the table: 21 bytes and one a channel', () => {
  const head = opusHead(0); head[9] = 2; head[18] = 1
  const table = Buffer.from([1, 1, 0, 1]) // two streams, one coupled; channels 0 and 1
  const raw = Buffer.concat([page(2, 0, 3, 0, [Buffer.concat([head, table, str('SECRET-X')])]), page(0, 0, 3, 1, [opusTags]), page(4, 96000, 3, 2, [audio(160, 1)])])
  const body = oggPages(clean(raw).bytes)[0].body
  assert.deepEqual([body.length, secrets(body)], [23, []])
  assert.ok(body.equals(Buffer.concat([head, table.subarray(0, 4)])))
})

test('an Ogg whose headers aren’t what Vorbis or Opus needs is refused, not kept as it came', () => {
  const S = 5
  const noComment = Buffer.concat([page(2, 0, S, 0, [vorbisId(8000)]), page(0, 0, S, 1, [audio(20, 3)]), page(0, 0, S, 2, [audio(20, 4)]), page(4, 16000, S, 3, [audio(40, 0)])])
  assert.throws(() => soundInfo(noComment), { message: NOT_KEPT })
  const noTags = Buffer.concat([page(2, 0, S, 0, [opusHead(0)]), page(0, 48000, S, 1, [audio(160, 1)]), page(4, 96000, S, 2, [audio(160, 2)])])
  assert.throws(() => soundInfo(noTags), { message: NOT_KEPT })
})

test('the Ogg CRC is CRC-32 with polynomial 0x04c11db7, unreflected, from 0', () => {
  assert.equal(oggCrc(Buffer.from('123456789')), 0x89a1897f)
})
