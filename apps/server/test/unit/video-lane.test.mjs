// Videos take turns (0.9.18, lib/imageEncode.ts): ffmpeg copies one and takes its cover at a time (VIDEO_PREPARES),
// one person can't queue more than three, one that waits past its time is turned away to try again, and the lane is
// its own: a PNG's lossless encode isn't held up behind a video. Which files count as videos is by their first bytes.
// With ffmpeg there (FFMPEG_PATH, FFPROBE_PATH): a video past its budget is refused (0.9.19: never kept as it came,
// metadata and all); an import's waits as long as it takes.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LaneFull, VIDEO_WAITING_MAX, VideoUnavailable, losslessLane, processUpload, videoLane, videoPeak } from '../../src/lib/imageEncode.ts'
import { VideoNotReady, prepareVideo, sniffOtherVideo, sniffVideo, videoToolsAvailable } from '../../src/lib/video.ts'
import { existsSync } from 'node:fs'

const FIX = (n) => readFileSync(new URL(`../integration/fixtures/video/${n}`, import.meta.url))
const hold = () => { let free; const busy = videoLane(() => new Promise((r) => { free = r })); return { busy, free: () => free() } }

test('MP4 and WebM by their first bytes; a .mov, a Matroska, an AVI and text are not', () => {
  assert.deepEqual(['gps.mp4', 'portrait.mp4', 'mpeg4.mp4', 'clip.webm', 'av1.webm', 'clip.mov', 'clip.mkv', 'clip.avi', 'fake.mp4'].map((f) => sniffVideo(FIX(f))),
    ['mp4', 'mp4', 'mp4', 'webm', 'webm', null, null, null, null])
  assert.equal(sniffVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), null, 'a header too short to name its kind')
})

test(`one at a time; one person has at most ${VIDEO_WAITING_MAX} waiting, someone else's still queue`, async () => {
  const lane = hold()
  const queued = Array.from({ length: VIDEO_WAITING_MAX }, () => videoLane(async () => 'ok', { owner: 'kofi' }))
  const full = await videoLane(async () => 'ok', { owner: 'kofi' }).catch((e) => e)
  assert.ok(full instanceof LaneFull)
  assert.equal(full.what, 'videos')
  const other = videoLane(async () => 'theirs', { owner: 'mara' })
  lane.free()
  await lane.busy
  assert.deepEqual(await Promise.all(queued), ['ok', 'ok', 'ok'])
  assert.equal(await other, 'theirs')
  assert.deepEqual(videoPeak(), { peak: 1, lanes: 1 })
})

test('waiting past its time, a video is not prepared (null: it is refused)', async () => {
  const lane = hold()
  assert.equal(await videoLane(async () => 'never', { waitMs: 30 }), null)
  lane.free()
  await lane.busy
})

test('a video being prepared doesn’t hold up a lossless encode', async () => {
  const lane = hold()
  assert.equal(await losslessLane(async () => 'png'), 'png')
  lane.free()
  await lane.busy
})

const tools = await videoToolsAvailable()
test('past its budget, a video is refused to try again, never kept as it came (0.9.19)', { skip: !tools && 'no ffmpeg here (FFMPEG_PATH, FFPROBE_PATH)' }, async () => {
  const err = await processUpload(FIX('gps.mp4'), 'late.mp4', 'video/mp4', { budgetMs: 1 }).then(() => null, (e) => e)
  assert.ok(err instanceof VideoUnavailable, String(err))
  assert.deepEqual([err.why, err.message], ['busy', 'Videos can’t be accepted right now: try again in a moment.'])
})

test('other containers by their first bytes (0.9.19): an iPhone .mov, a 3GP, other ISO media, a Matroska .mkv, an AVI, a transport stream, a WMV, an FLV; not an MP4, a WebM, a picture, a WAV or text', () => {
  assert.deepEqual(['gps.mov', 'clip.mov', 'clip.mkv', 'gps.mp4', 'clip.webm', 'fake.mp4', 'clip.avi', 'gps.avi', 'xavc.mp4', 'tagged.mts', 'tagged.wmv', 'tagged.flv'].map((f) => sniffOtherVideo(FIX(f))),
    ['mov', 'mov', 'mkv', null, null, null, 'avi', 'avi', 'isobmff', 'ts', 'asf', 'flv'])
  const ftyp = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`, 'latin1'), Buffer.alloc(12)])
  assert.deepEqual(['heic', 'mif1', 'avif', 'crx ', 'XAVC', 'CAEP', 'iso7', 'M4VP', 'f4v '].map((b) => sniffOtherVideo(ftyp(b))), [null, null, null, null, 'isobmff', 'isobmff', 'isobmff', 'isobmff', 'isobmff'])
  // QuickTime with no ftyp, starting with its movie or its data; an .m2ts's packets with their four bytes of time
  assert.equal(sniffOtherVideo(Buffer.concat([Buffer.from([0, 0, 0, 0x10]), Buffer.from('moov', 'latin1'), Buffer.alloc(16)])), 'mov')
  // (five packets at least since 0.9.19, part twelve)
  const m2ts = Buffer.alloc(192 * 6); for (let i = 0; i < 6; i++) m2ts[i * 192 + 4] = 0x47
  assert.equal(sniffOtherVideo(m2ts), 'm2ts')
  const threeGp = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp3gp5', 'latin1'), Buffer.alloc(12)])
  assert.equal(sniffOtherVideo(threeGp), '3gp')
  const wav = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WAVEfmt ', 'latin1'), Buffer.alloc(8)])
  assert.equal(sniffOtherVideo(wav), null)
})

test('an AVI is copied without its INFO tags (title, comment, author, the muxer’s name), its streams kept (0.9.19, part eleven)', { skip: !tools && 'no ffmpeg here (FFMPEG_PATH, FFPROBE_PATH)' }, async () => {
  const original = FIX('gps.avi')
  const out = await processUpload(original, 'workshop.avi', 'video/x-msvideo').then((r) => r, (e) => e)
  // An ffmpeg without the AVI demuxer (older than the image's part-eleven build) refuses it as busy, never keeping it
  if (out instanceof VideoUnavailable) { assert.equal(out.why, 'busy'); return }
  try {
    const kept = readFileSync(out.path)
    assert.ok(['video/x-msvideo', 'video/x-matroska', 'video/quicktime'].includes(out.contentType), out.contentType)
    assert.ok(['workshop.avi', 'workshop.mkv', 'workshop.mov'].includes(out.filename), out.filename)
    for (const tag of ['Our address', 'iPhone 15', '+40.6892', 'Mara Lindqvist', 'Lavf']) assert.ok(!kept.includes(Buffer.from(tag)), tag)
    assert.ok(kept.length > original.length * 0.8, 'its pictures and sound kept')
  } finally { await out.release?.() }
})

const limits = tools && ['/usr/bin/prlimit', '/bin/prlimit'].some((p) => existsSync(p))
test('a copy cut off by a limit (here its output size) is refused as busy, the original never kept (0.9.19)', { skip: !limits && 'no ffmpeg or prlimit here' }, async () => {
  // The output limit is maxBytes and a megabyte: set it under the copy's size
  const err = await prepareVideo(FIX('gps.mp4'), 'mp4', { maxBytes: -(1 << 20) + 2048 }).then(() => null, (e) => e)
  assert.ok(err instanceof VideoNotReady, String(err))
  assert.equal(err.why, 'busy')
})

test('an MP4 ffmpeg can’t read is refused as unreadable, never kept as a file (0.9.19)', { skip: !tools && 'no ffmpeg here' }, async () => {
  const broken = Buffer.concat([FIX('gps.mp4').subarray(0, 32), Buffer.alloc(4096, 7)])
  const err = await processUpload(broken, 'broken.mp4', 'video/mp4').then(() => null, (e) => e)
  assert.equal(err?.constructor?.name, 'VideoUnreadable')
})

test('an import’s video waits for its turn as long as it takes, then is a video', { skip: !tools && 'no ffmpeg here (FFMPEG_PATH, FFPROBE_PATH)' }, async () => {
  const lane = hold()
  let done = false
  const out = processUpload(FIX('clip.webm'), 'imported.webm', 'video/webm', { waitMs: Infinity, budgetMs: Infinity }).then((r) => { done = true; return r })
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(done, false, 'still waiting while the lane is busy')
  lane.free()
  await lane.busy
  const r = await out
  assert.deepEqual([r.contentType, r.durationMs > 1900, !!r.path], ['video/webm', true, true])
  await r.release()
})

// 0.9.19, part twelve (the second reader of part eleven): a transport stream needs five sync bytes in a row of packets,
// and a GIF (whose first byte is the sync byte's 0x47) is never one, whatever its bytes; an audio-only M4A is an ISO
// media file kept with its own extension
test('a GIF with 0x47 every 188 bytes isn’t a transport stream; three packets aren’t enough; a real one still is', () => {
  const gif = Buffer.alloc(188 * 6, 0)
  gif.write('GIF89a', 0, 'latin1')
  for (let at = 188; at < gif.length; at += 188) gif[at] = 0x47
  const short = Buffer.alloc(188 * 3, 0)
  for (let at = 0; at < short.length; at += 188) short[at] = 0x47
  const m4a = readFileSync(new URL('../integration/fixtures/video/voice.m4a', import.meta.url))
  assert.deepEqual([sniffOtherVideo(gif), sniffOtherVideo(short), sniffOtherVideo(readFileSync(new URL('../integration/fixtures/video/tagged.mts', import.meta.url))), sniffOtherVideo(m4a)], [null, null, 'ts', 'isobmff'])
})

// Part twelve's last read: the no-IDR probe runs on one thread; a cut-off (its time, a limit, out of memory) is "busy",
// tried again later, never taken for "no key frame"; only a genuine read error counts as none
test('the key-frame probe: one thread; cut off is busy, a read error is no key frame, a 1 is one', async () => {
  const { startsWithIdr, ToolFailed, VideoNotReady: NotReady } = await import('../../src/lib/video.ts')
  let args = null
  const said = (out) => async (_tool, a) => { args = a; return Buffer.from(out) }
  assert.equal(await startsWithIdr('in.mp4', ['-f', 'mov'], 0, undefined, said('0\n0\n1,\n')), true)
  assert.ok(args.includes('-threads') && args[args.indexOf('-threads') + 1] === '1')
  assert.equal(await startsWithIdr('in.mp4', ['-f', 'mov'], 0, undefined, said('0\n0\n')), false)
  assert.equal(await startsWithIdr('in.mp4', ['-f', 'mov'], 0, undefined, async () => { throw new ToolFailed('ffprobe exited 1: invalid data', false) }), false)
  await assert.rejects(startsWithIdr('in.mp4', ['-f', 'mov'], 0, undefined, async () => { throw new ToolFailed('ffprobe exited SIGKILL', true) }),
    (err) => err instanceof NotReady && err.why === 'busy')
})
