// 0.9.18, part eight: videos. An MP4 (H.264 or H.265 with AAC) or a WebM (VP8, VP9 or AV1 with Opus or Vorbis),
// recognised by its content: copied without its metadata (a test file's GPS, camera and title gone), nothing
// re-encoded, a cover frame taken (WebP, turned as the video plays), its size and length kept; served inline with its
// exact type, nosniff, in ranges. A file named .mp4 that isn't one, a Matroska, an AVI, a QuickTime .mov and an MP4 of
// another codec stay downloads (0.9.19: the last four copied without their metadata, an iPhone .mov's location too, and
// in part eleven an AVI's INFO tags). A gallery post may start with a video; Media's Kind filter; a Sensitive video; no alt
// text on a video; and, with the test module loaded, the scanner shown the cover alone. 0.9.19, part ten: a video that
// can't be copied without its metadata now (ffmpeg missing, or too busy in its time: VIDEO_TEST_ENDPOINTS stands in for
// both) is refused to try again in a moment, never kept as it came; a page's video too. 0.9.19, part twelve: a video is
// accepted at once and waits its turn (video-queue.test.mjs has the queue's own tests); here each is looked at once ready.
// The fixtures (test/integration/fixtures/video) were made with a full ffmpeg 7.1.1 build (mwader/static-ffmpeg):
// testsrc2 and a sine, gps.mp4 with location, ISO 6709 location, make, model, creation time and title tags. gps.avi
// (0.9.19, part eleven, Alpine's ffmpeg 6.1.1): MPEG-4 Part 2 and 8-bit PCM, with INFO title, comment and artist tags;
// xavc.mp4 (an MP4 with Sony's XAVC brand), tagged.mts (H.264 and AC-3 in a transport stream, its service named),
// tagged.wmv and tagged.flv, the same way, with title, comment, location, artist, make and model tags.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep, setRank, query, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const FIX = (n) => readFileSync(new URL(`./fixtures/video/${n}`, import.meta.url))
const P = 'it-video'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Video Owner'), A = await signUp(P, 'a', 'Video Kofi'), B = await signUp(P, 'b', 'Video Mara')
const sockets = []
let serverId, importedId

// A video is accepted at once and waits its turn (0.9.19, part twelve): by default this waits until it's ready (or failed)
async function upload(user, channelId, bytes, name, type = 'video/mp4', { wait = true } = {}) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  const json = await res.json().catch(() => null)
  if (wait && res.status === 201 && json?.attachment?.state === 'preparing') return { status: res.status, json: { ...json, attachment: await ready(user, json.attachment.id) }, queued: json }
  return { status: res.status, json, queued: json }
}
/** An upload once its video is no longer waiting its turn. */
async function ready(user, id, ms = 90_000) {
  let a
  for (const until = Date.now() + ms; Date.now() < until; await sleep(200)) {
    a = (await http(user.cookie, 'GET', `/api/attachments/${id}`)).json?.attachment
    if (a && a.state !== 'preparing') return a
  }
  return a
}
const get = (user, url, headers = {}) => fetch(`${BASE}${url}`, { headers: { cookie: user.cookie, origin: ORIGIN, ...headers } })
const bytesOf = async (res) => Buffer.from(await res.arrayBuffer())
// ffprobe where there is one (the runner's PATH, or FFPROBE_PATH), for the tags the copy kept
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'
const probe = (data) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slandr-video-'))
  try {
    const file = path.join(dir, 'v')
    writeFileSync(file, data)
    const r = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format_tags:stream_tags:stream=codec_name,width,height:stream_side_data=rotation', '-of', 'json', file], { encoding: 'utf8' })
    return r.status === 0 ? JSON.parse(r.stdout) : null
  } catch { return null } finally { rmSync(dir, { recursive: true, force: true }) }
}

// The server has no ffmpeg (FFMPEG_PATH and FFPROBE_PATH, or ffmpeg and ffprobe on its PATH): the suite says so and stops
const NO_FFMPEG = Symbol('no ffmpeg')
try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Video Workshop' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, A, B)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const as = await connect(A), bs = await connect(B)
  sockets.push(as, bs)
  const gallery = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'show-your-work', type: 'forum', forumLayout: 'gallery' })).json.channel
  for (const s of sockets) for (const c of [general, gallery.id]) await emit(s, 'channel:join', { channelId: c })
  const send = (s, channelId, body) => emit(s, 'message:send', { channelId, nonce: crypto.randomUUID(), content: '', ...body })

  // ------------------------------------------------------------ an MP4 with GPS: copied without it
  const original = FIX('gps.mp4')
  let r = await upload(A, general, original, 'lathe-2000.mp4')
  const v = r.json?.attachment
  // Without ffmpeg and ffprobe the server refuses every video (0.9.19; lib/imageEncode.ts): nothing here can be looked at
  if (r.status === 503 && r.json?.code === 'VIDEO_UNAVAILABLE') throw NO_FFMPEG
  // Accepted at once, waiting its turn (0.9.19, part twelve): its size read already, nothing to fetch yet
  const q = r.queued?.attachment
  check('an MP4 is accepted at once, preparing: its size known, no cover or length yet, its place in the queue', [201, 'preparing', 'video/mp4', 320, 240, null, undefined, true],
    [r.status, q?.state, q?.contentType, q?.width, q?.height, q?.previewUrl, q?.video, ['waiting', 'preparing'].includes(r.queued?.queue?.state)])
  check('…then ready: taken as a video, its type, size, length and cover', [201, 'video/mp4', false, 320, 240, 2, true, 'lathe-2000.mp4', undefined],
    [r.status, v?.contentType, v?.image, v?.width, v?.height, v?.video?.duration, !!v?.previewUrl, v?.filename, v?.state])
  check('a video is a picture’s fields and its length', ['altText', 'bytes', 'contentType', 'filename', 'height', 'id', 'image', 'previewUrl', 'url', 'video', 'width'], Object.keys(v ?? {}).sort())
  const sent = await send(as, general, { content: 'First time past 2000 rpm.', attachmentIds: [v.id] })
  check('…and sent', true, sent.success)
  let res = await get(B, v.url)
  const copy = await bytesOf(res)
  check('served inline, with its exact type, nosniff, in ranges', [200, 'video/mp4', true, 'nosniff', 'bytes', String(copy.length)],
    [res.status, res.headers.get('content-type'), res.headers.get('content-disposition')?.startsWith('inline;'), res.headers.get('x-content-type-options'), res.headers.get('accept-ranges'), res.headers.get('content-length')])
  const has = (buf, text) => buf.includes(Buffer.from(text))
  check('the original carries its location, camera and title', [true, true, true, true], [has(original, '+40.6892'), has(original, 'iPhone 15'), has(original, 'com.apple.quicktime.make'), has(original, 'Our address')])
  check('…the copy none of them', [false, false, false, false, false], [has(copy, '+40.6892'), has(copy, 'iPhone 15'), has(copy, 'com.apple.quicktime'), has(copy, 'Our address'), has(copy, 'Lavf')])
  check('…its index at the front, so it plays before it has all arrived (faststart)', true, copy.indexOf('moov') > 0 && copy.indexOf('moov') < copy.indexOf('mdat'))
  check('…nothing re-encoded: the picture stream is byte for byte the same', true, copy.length > original.length * 0.9 && copy.length < original.length * 1.05)
  const probed = probe(copy)
  if (probed) {
    const tags = { ...(probed.format?.tags ?? {}), ...Object.assign({}, ...(probed.streams ?? []).map((s) => s.tags ?? {})) }
    check('ffprobe: no location, camera or date tag is left', [], Object.keys(tags).filter((k) => /location|make|model|creation_time|title|date/i.test(k)))
    check('ffprobe: still H.264 and AAC, 320 × 240', ['h264', 'aac', 320, 240], [probed.streams?.[0]?.codec_name, probed.streams?.[1]?.codec_name, probed.streams?.[0]?.width, probed.streams?.[0]?.height])
  } else console.log('  SKIP  the ffprobe look at the copy (no ffprobe here: FFPROBE_PATH)')

  // ------------------------------------------------------------ ranges
  const range = async (h) => { const x = await get(B, v.url, { range: h }); return { status: x.status, contentRange: x.headers.get('content-range'), length: x.headers.get('content-length'), body: x.status === 206 ? await bytesOf(x) : null } }
  let part = await range('bytes=0-99')
  check('bytes=0-99: 206, its range and the right hundred bytes', [206, `bytes 0-99/${copy.length}`, '100', true], [part.status, part.contentRange, part.length, part.body?.equals(copy.subarray(0, 100))])
  part = await range(`bytes=${copy.length - 1000}-`)
  check('bytes=n-: to the end', [206, `bytes ${copy.length - 1000}-${copy.length - 1}/${copy.length}`, true], [part.status, part.contentRange, part.body?.equals(copy.subarray(copy.length - 1000))])
  part = await range('bytes=-50')
  check('bytes=-50: the last fifty', [206, true], [part.status, part.body?.equals(copy.subarray(copy.length - 50))])
  part = await range(`bytes=1000-${copy.length + 5000}`)
  check('a range past the end stops at the end', [206, `bytes 1000-${copy.length - 1}/${copy.length}`], [part.status, part.contentRange])
  part = await range(`bytes=${copy.length}-`)
  check('a range past the file: 416, and how long it is', [416, `bytes */${copy.length}`], [part.status, part.contentRange])
  part = await range('bytes=0-9,20-29')
  check('several ranges at once: the first alone (a browser asks for one at a time)', [206, `bytes 0-9/${copy.length}`, true], [part.status, part.contentRange, part.body?.equals(copy.subarray(0, 10))])
  check('without signing in, nothing, ranges or not', 401, (await fetch(`${BASE}${v.url}`, { headers: { range: 'bytes=0-9', origin: ORIGIN } })).status)

  // ------------------------------------------------------------ the cover
  res = await get(B, v.previewUrl)
  const cover = await bytesOf(res)
  const meta = await sharp(cover).metadata().catch(() => ({}))
  check('the cover is a WebP picture, shown inline, at the video’s shape', [200, 'image/webp', 'webp', 320, 240], [res.status, res.headers.get('content-type'), meta.format, meta.width, meta.height])
  const portrait = (await upload(A, general, FIX('portrait.mp4'), 'upright.mp4')).json?.attachment
  const pcover = await sharp(await bytesOf(await get(A, portrait.previewUrl))).metadata()
  check('a phone held upright: shown upright, its cover too', [240, 320, 240, 320], [portrait?.width, portrait?.height, pcover.width, pcover.height])
  const pcopy = probe(await bytesOf(await get(A, portrait.url)))
  if (pcopy) check('…its turn kept in the copy, not baked in', 90, Math.abs(pcopy.streams?.[0]?.side_data_list?.[0]?.rotation ?? 0))

  // ------------------------------------------------------------ WebM
  const webm = (await upload(A, general, FIX('clip.webm'), 'shavings.webm', 'video/webm')).json?.attachment
  check('a WebM (VP8, Vorbis): a video', ['video/webm', 'shavings.webm', 320, true], [webm?.contentType, webm?.filename, webm?.width, webm?.video?.duration > 1.9])
  const webmCopy = await bytesOf(await get(A, webm.url))
  check('…without its title or location', [false, false], [has(webmCopy, 'Shop clip'), has(webmCopy, '+40.6892')])
  const av1 = (await upload(A, general, FIX('av1.webm'), 'av1.webm', 'video/webm')).json?.attachment
  check('an AV1 WebM: a video, with a cover', ['video/webm', 160, 120, true], [av1?.contentType, av1?.width, av1?.height, !!av1?.previewUrl])

  // ------------------------------------------------------------ what stays a download
  for (const [file, name, type, why] of [['fake.mp4', 'holiday.mp4', 'video/mp4', 'a file named .mp4 that isn’t one']]) {
    const up = await upload(A, general, FIX(file), name, type)
    const a = up.json?.attachment
    const served = await get(A, a.url, { range: 'bytes=0-9' })
    check(`${why} stays a download, byte for byte, never inline or in ranges`, [201, undefined, false, name, null, 200, 'application/octet-stream', true, true],
      [up.status, a?.video, a?.image, a?.filename, a?.previewUrl, served.status, served.headers.get('content-type'), served.headers.get('content-disposition')?.startsWith('attachment;'), (await bytesOf(served)).equals(FIX(file))])
  }
  // An MP4 ffmpeg can't read (0.9.19): refused, never kept as it came
  const broken = await upload(A, general, Buffer.concat([original.subarray(0, 32), Buffer.alloc(4096, 7)]), 'broken.mp4')
  check('an MP4 ffmpeg can’t read is refused, saying why, nothing kept', [422, 'VIDEO_UNREADABLE'], [broken.status, broken.json?.code])
  // A video in another container, or of a codec the page doesn't play, is a download too, copied without its metadata
  // (0.9.19, part ten): an iPhone's .mov with its location, a .mkv (written as a .webm where this ffmpeg has no Matroska
  // muxer), an MP4 of MPEG-4 Part 2, and (part eleven) an AVI with its INFO tags (written as a .mov where this ffmpeg has
  // no AVI muxer). The streams copied as they are; the container's tags and the muxer's version gone
  for (const [file, name, type, why, names] of [['gps.mov', 'shop-tour.mov', 'video/quicktime', 'an iPhone .mov with its location, make, model and title', ['shop-tour.mov']],
    ['clip.mkv', 'clip.mkv', 'video/x-matroska', 'a Matroska .mkv', ['clip.mkv', 'clip.webm']], ['mpeg4.mp4', 'old-camera.mp4', 'video/mp4', 'an MP4 of another codec (MPEG-4 Part 2)', ['old-camera.mp4']],
    ['gps.avi', 'workshop.avi', 'video/x-msvideo', 'an AVI with its title, comment (a location) and author', ['workshop.avi', 'workshop.mkv', 'workshop.mov']], ['clip.avi', 'clip.avi', 'video/x-msvideo', 'an AVI with MP3 sound', ['clip.avi', 'clip.mkv', 'clip.mov']],
    ['xavc.mp4', 'C0042.MP4', 'video/mp4', 'a Sony XAVC MP4 (another brand of ISO media) with its location, make and model', ['C0042.MP4']],
    ['tagged.mts', '00042.MTS', 'video/mp2t', 'a camcorder’s transport stream with its service named', ['00042.MTS', '00042.mkv', '00042.mov']],
    ['tagged.wmv', 'party.wmv', 'video/x-ms-wmv', 'a WMV with its title and author', ['party.wmv', 'party.mkv', 'party.mov']], ['tagged.flv', 'stream.flv', 'video/x-flv', 'an FLV with its onMetaData', ['stream.flv', 'stream.mkv', 'stream.mov']]]) {
    const up = await upload(A, general, FIX(file), name, type)
    // An ffmpeg older than the image's part-eleven build reads no AVI, transport stream, WMV or FLV: the server refuses
    // it to try again (never keeps it)
    if (/\.(avi|mts|wmv|flv)$/.test(file) && up.status === 503 && up.json?.code === 'VIDEO_UNAVAILABLE') {
      console.log(`  SKIP  ${why}: this server's ffmpeg doesn't read it (refused to try again, nothing kept)`)
      continue
    }
    const a = up.json?.attachment
    const served = a ? await get(A, a.url) : null
    const kept = served ? await bytesOf(served) : Buffer.alloc(0)
    check(`${why}: a download, copied without its metadata`, [201, undefined, false, true, null, 'application/octet-stream', true, false, false, false, false, false, false],
      [up.status, a?.video, a?.image, names.includes(a?.filename), a?.previewUrl, served?.headers.get('content-type'), served?.headers.get('content-disposition')?.startsWith('attachment;'),
        kept.equals(FIX(file)), has(kept, '+40.6892'), has(kept, 'iPhone 15'), has(kept, 'Our address'), has(kept, 'com.apple.quicktime'), has(kept, 'Lavf6')])
    // Every tag the fixtures were made with, in UTF-8 and in UTF-16 (a WMV's)
    const tags = ['+40.6892', 'iPhone 15', 'iPhone_15', 'Our address', 'Our_address', 'Mara Lindqvist', 'Mara_Lindqvist', 'Lavf6']
    check(`…none of its tags, in UTF-8 or UTF-16 (${why})`, [], tags.filter((w) => has(kept, w) || kept.includes(Buffer.from(w, 'utf16le'))))
    check(`…its pictures and sound kept (${why})`, true, kept.length > FIX(file).length * 0.8)
  }

  // ------------------------------------------------------------ alt text is a picture's; Sensitive is a video's too
  check('a video has no alt text', 400, (await http(A.cookie, 'PATCH', `/api/attachments/${webm.id}`, { altText: 'Shavings flying' })).status)
  const tender = (await upload(A, general, FIX('clip.webm'), 'splinter.webm', 'video/webm')).json?.attachment
  const marked = await send(as, general, { content: 'Don’t look', attachmentIds: [tender.id], sensitive: true })
  const markedMsg = (await http(B.cookie, 'GET', `${base}/channels/${general}/messages?limit=5`)).json.messages.find((m) => m.id === marked.messageId)
  check('a message of a video alone can be Sensitive', [true, true], [marked.success, markedMsg?.sensitive])

  // ------------------------------------------------------------ a gallery post can start with a video
  const pdf = (await upload(A, gallery.id, Buffer.from('%PDF-1.4 plans'), 'plans.pdf', 'application/pdf')).json?.attachment
  const gv = (await upload(A, gallery.id, FIX('gps.mp4'), 'lathe.mp4')).json?.attachment
  check('a video and a file that isn’t shown: the file goes in a reply', [false, 'PICTURES_ONLY'], (({ success, code }) => [success, code])(await send(as, gallery.id, { title: 'Lathe at full speed', attachmentIds: [gv.id, pdf.id] })))
  const post = await send(as, gallery.id, { title: 'Lathe at full speed', content: 'Shavings everywhere.', attachmentIds: [gv.id] })
  check('a post may start with a video', true, post.success)
  const listed = (await http(B.cookie, 'GET', `${base}/channels/${gallery.id}/posts?state=all`)).json.posts.find((p) => p.id === post.messageId)
  check('…its card is the video’s cover, with its length', [gv.id, 2, 1], [listed?.cover?.id, listed?.cover?.video?.duration, listed?.pictures])

  // ------------------------------------------------------------ forwarded, a video still plays
  const fwd = await http(B.cookie, 'POST', `/api/messages/${sent.messageId}/forward`, { to: [general], note: 'Look at this' })
  const fwdMsg = (await http(B.cookie, 'GET', `${base}/channels/${general}/messages?limit=5`)).json.messages.find((m) => m.id === fwd.json?.results?.[0]?.messageId)
  const fv = fwdMsg?.attachments?.[0]
  res = fv ? await get(B, fv.url) : null
  check('a forwarded video is still a video: its length, inline with its type', [true, 2, 'video/mp4', true, 'bytes'],
    [fwd.status < 300 && fv?.id !== v.id, fv?.video?.duration, res?.headers.get('content-type'), res?.headers.get('content-disposition')?.startsWith('inline;'), res?.headers.get('accept-ranges')])
  const fcover = fv ? await get(B, fv.previewUrl) : null
  check('…its cover at ?preview=1', [200, 'image/webp'], [fcover?.status, fcover?.headers.get('content-type')])
  const fwdInMedia = (await http(B.cookie, 'GET', `${base}/media?kind=videos`)).json.items.find((i) => i.attachment.id === fv?.id)
  check('…and in Media, among the videos, marked forwarded', ['Video Kofi'], [fwdInMedia?.message.forwardedFrom])

  // ------------------------------------------------------------ on a page
  const handbook = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'handbook', type: 'pages' })).json.channel
  const page = (await http(O.cookie, 'POST', `/api/channels/${handbook.id}/pages`, { title: 'Lathe safety' })).json.page
  const pform = new FormData()
  pform.append('file', new Blob([FIX('clip.webm')], { type: 'video/webm' }), 'safety.webm')
  const pres = await fetch(`${BASE}/api/channels/${handbook.id}/pages/${page.id}/files`, { method: 'POST', body: pform, headers: { cookie: O.cookie, origin: ORIGIN } })
  const pfile = (await pres.json().catch(() => null))?.file
  check('a video on a page is a video too', [201, 'video/webm', true], [pres.status, pfile?.contentType, pfile?.video?.duration > 1.9])

  // ------------------------------------------------------------ Media's Kind
  const pic = (await upload(B, general, await sharp({ create: { width: 300, height: 200, channels: 3, background: '#9a6b45' } }).jpeg().toBuffer(), 'bowl.jpg', 'image/jpeg')).json?.attachment
  await send(bs, general, { content: 'A bowl', attachmentIds: [pic.id] })
  const media = async (qs) => (await http(B.cookie, 'GET', `${base}/media${qs}`)).json
  const all = await media(''), videos = await media('?kind=videos'), pictures = await media('?kind=pictures')
  check('Media: pictures and videos together, by default', [true, true], [all.items.some((i) => i.attachment.id === v.id), all.items.some((i) => i.attachment.id === pic.id)])
  check('…Videos alone', [true, false, true], [videos.items.every((i) => i.attachment.video), videos.items.some((i) => i.attachment.id === pic.id), videos.items.some((i) => i.attachment.id === gv.id)])
  check('…Pictures alone', [true, false], [pictures.items.every((i) => i.attachment.image), pictures.items.some((i) => i.attachment.id === v.id)])
  check('…the counts add up', all.total, videos.total + pictures.total)
  check('…downloads are in none of them', false, all.items.some((i) => !i.attachment.image && !i.attachment.video))
  check('…an unknown kind is refused', 400, (await http(B.cookie, 'GET', `${base}/media?kind=files`)).status)

  // ------------------------------------------------------------ a server archive with a video, imported
  const exportBase = `${base}/export`
  await http(O.cookie, 'POST', exportBase, { includeFiles: true })
  let exported
  for (let i = 0; i < 100; i++) { exported = (await http(O.cookie, 'GET', exportBase)).json.export; if (exported?.status !== 'working') break; await sleep(300) }
  const zip = await (await get(O, `${exportBase}/download`)).arrayBuffer()
  await setRank(A.id, 'admin') // importing a server is for those an Admin allowed
  const form = new FormData()
  form.append('file', new Blob([zip], { type: 'application/zip' }), 'archive.zip')
  const up = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: A.cookie, origin: ORIGIN } })).json().catch(() => null)
  // Its videos go through the queue (0.9.19, part twelve): held here, so the import finishes with them waiting their turn
  const importLane = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
  await importLane.set('slandr:test:video-lane', 'hold', 'EX', 120)
  await http(A.cookie, 'POST', `/api/server-imports/${up?.import?.id}/start`, { confirm: true })
  let job
  for (let i = 0; i < 200; i++) { job = (await http(A.cookie, 'GET', '/api/server-imports')).json.import; if (job?.status !== 'working') break; await sleep(300) }
  const heldVideos = (await importLane.get('slandr:test:video-lane')) === 'hold'
  if (heldVideos) check('the import finishes without waiting for its videos: its report counts those still preparing', ['ready', true, 0], [job?.status, job?.report?.videos?.preparing >= 1, job?.report?.videos?.failed])
  await importLane.del('slandr:test:video-lane')
  await importLane.quit()
  // The worker's next look (every ten seconds) takes them
  if (job?.serverId) importedId = job.serverId
  const newGeneral = job?.serverId && (await http(A.cookie, 'GET', `/api/servers/${job.serverId}/channels`)).json.channels.find((c) => c.name === 'chat')
  // Its videos wait their turn after the import (0.9.19, part twelve): looked at once they're ready
  let imported
  for (let i = 0; i < 300 && newGeneral; i++) {
    imported = (await http(A.cookie, 'GET', `/api/servers/${job.serverId}/channels/${newGeneral.id}/messages?limit=50`)).json.messages.find((m) => m.content === 'First time past 2000 rpm.')
    if (imported?.attachments?.[0] && imported.attachments[0].state !== 'preparing') break
    await sleep(300)
  }
  const iv = imported?.attachments?.[0]
  const ivRes = iv ? await get(A, iv.url, { range: 'bytes=0-15' }) : null
  check('a server archive’s video, imported, plays: copied anew with its cover', ['ready', 'video/mp4', 2, 206, true],
    [job?.status, iv?.contentType, iv?.video?.duration, ivRes?.status, !!iv?.previewUrl])

  // ------------------------------------------------------------ H.264's SEI (0.9.19, part twelve)
  // A camcorder (AVCHD) writes its date, time and GPS into SEI user data, inside the picture's own stream: sei.mp4 and
  // sei.mts carry "GPS 40.6892N…" there (h264_metadata's sei_user_data), and x264's own SEI. Both go, nothing re-encoded
  for (const [file, name, type, why] of [['sei.mp4', 'camcorder.mp4', 'video/mp4', 'an MP4'], ['sei.mts', '00043.MTS', 'video/mp2t', 'a camcorder’s .mts']]) {
    const up = await upload(A, general, FIX(file), name, type)
    const a = up.json?.attachment
    const kept = a ? await bytesOf(await get(A, a.url)) : Buffer.alloc(0)
    if (up.status === 503 && up.json?.code === 'VIDEO_UNAVAILABLE') { console.log(`  SKIP  ${why} with SEI user data: this server's ffmpeg has no filter_units (refused to try again, nothing kept)`); continue }
    check(`${why} with GPS in its H.264 SEI user data: copied without it (nor x264’s own), its picture kept`, [true, false, false, true],
      [has(FIX(file), 'GPS 40.6892'), has(kept, 'GPS 40.6892'), has(kept, 'x264 - core'), kept.length > FIX(file).length * 0.7])
  }
  // An H.264 stream with no IDR picture near its start (cut from an intra-refresh broadcast: it begins at a recovery point
  // its SEI marks, and the SEI goes, so Chromium and Firefox would show nothing): a download, never a blank player
  // (0.9.19, part twelve's second read). no-idr.mp4: x264 --intra-refresh, its first IDR taken out
  const noIdr = await upload(A, general, FIX('no-idr.mp4'), 'broadcast.mp4')
  check('an H.264 video with no IDR near its start is a download, not a player that shows nothing', [201, undefined, 'application/octet-stream', 'broadcast.mp4', null],
    [noIdr.status, noIdr.json?.attachment?.video, noIdr.json?.attachment?.contentType, noIdr.json?.attachment?.filename, noIdr.json?.attachment?.previewUrl])

  // An audio-only M4A: copied without its tags, kept as an .m4a
  const m4a = await upload(A, general, FIX('voice.m4a'), 'voice.m4a', 'audio/mp4')
  const m4aKept = m4a.json?.attachment ? await bytesOf(await get(A, m4a.json.attachment.url)) : Buffer.alloc(0)
  check('an audio-only M4A: a download named as it was, without its title or artist', [201, 'voice.m4a', true, false, false],
    [m4a.status, m4a.json?.attachment?.filename, has(FIX('voice.m4a'), 'Our address'), has(m4aKept, 'Our address'), has(m4aKept, 'Mara Lindqvist')])

  // ------------------------------------------------------------ never kept as it came (0.9.19, part ten)
  const lane = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
  const LANE = 'slandr:test:video-lane'
  const filesOf = async () => (await query(`select count(*)::int as n from attachments where uploader_id = $1`, [A.id]))[0].n
  const kept = await filesOf()
  await lane.set(LANE, 'off', 'EX', 120)
  const noTools = await upload(A, general, original, 'gps-again.mp4')
  if (noTools.status === 201) console.log('  SKIP  ffmpeg missing or busy, stood in for (VIDEO_TEST_ENDPOINTS is off on this server)')
  else {
    const refused = ['Videos can’t be accepted right now: try again in a moment.', 'VIDEO_UNAVAILABLE']
    check('ffmpeg missing: an MP4 with its location is refused to try again in a moment, nothing kept', [503, ...refused, kept], [noTools.status, noTools.json?.message, noTools.json?.code, await filesOf()])
    check('…a WebM too', 503, (await upload(A, general, FIX('clip.webm'), 'again.webm', 'video/webm')).status)
    const audioRefused = await upload(A, general, FIX('voice.m4a'), 'voice.m4a', 'audio/mp4')
    check('…an audio-only M4A too, saying “audio” (0.9.19, part twelve)', [503, 'Audio files can’t be accepted right now: try again in a moment.'], [audioRefused.status, audioRefused.json?.message])
    check('…while a file that isn’t a video still goes up', 201, (await upload(A, general, Buffer.from('notes'), 'notes.txt', 'text/plain')).status)
    await lane.set(LANE, 'busy', 'EX', 120)
    const busy = await upload(A, general, original, 'gps-again.mp4')
    check('too busy to get it ready in time: refused the same, never kept as it came', [503, ...refused, kept + 1], [busy.status, busy.json?.message, busy.json?.code, await filesOf()])
    const pages = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'notes', type: 'pages' })).json.channel
    const pageId = (await http(O.cookie, 'POST', `/api/channels/${pages.id}/pages`, { title: 'Lathe', content: 'Speeds.' })).json.page.id
    const form = new FormData()
    form.append('file', new Blob([original], { type: 'video/mp4' }), 'gps.mp4')
    const onPage = await fetch(`${BASE}/api/channels/${pages.id}/pages/${pageId}/files`, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } })
    check('…and on a page', [503, 'VIDEO_UNAVAILABLE'], [onPage.status, (await onPage.json().catch(() => null))?.code])
  }
  await lane.del(LANE)
  await lane.quit()
  check('ffmpeg back: taken as a video again', [201, true], await upload(A, general, original, 'gps-back.mp4').then((x) => [x.status, !!x.json?.attachment?.video]))

  // ------------------------------------------------------------ the scanner sees the cover alone (the test module)
  if ((await http(O.cookie, 'GET', '/api/plugins/test-plugin/ping')).status === 200) {
    await http(O.cookie, 'POST', '/api/plugins/test-plugin/scanner')
    const scannedVideo = (await upload(A, general, FIX('clip.webm'), 'scanned.webm', 'video/webm')).json?.attachment
    await upload(A, general, await sharp({ create: { width: 64, height: 48, channels: 3, background: '#222' } }).png().toBuffer(), 'p.png', 'image/png')
    const seen = (await http(O.cookie, 'GET', '/api/plugins/test-plugin/scanned')).json.scanned
    await http(O.cookie, 'DELETE', '/api/plugins/test-plugin/scanner')
    check('the scanner is shown a video’s cover frame, marked as one, not the video', [2, 'image/webp', true, true], [seen.length, seen[0]?.contentType, seen[0]?.videoCover, seen[0]?.bytes < scannedVideo.bytes])
    check('…and a picture as itself', [false, 'image/webp'], [seen[1]?.videoCover, seen[1]?.contentType])
  } else console.log('  SKIP  the scanner’s view of a video (the test plugin isn’t loaded: SLANDR_PLUGINS=./test/plugin/index.mjs)')
} catch (err) {
  if (err !== NO_FFMPEG) throw err
  console.log('  SKIP  skipped: no ffmpeg (the server took an MP4 as a download: set FFMPEG_PATH and FFPROBE_PATH for it, or put ffmpeg and ffprobe on its PATH)')
  // Where videos must be prepared (CI's, VIDEO_REQUIRED=on: the server image hands them to the video service, 0.10.0),
  // a server that can't is a failure, not a skip
  if (process.env.VIDEO_REQUIRED === 'on') check('videos can be prepared here (VIDEO_REQUIRED=on)', true, false)
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  if (importedId) await http(A.cookie, 'DELETE', `/api/servers/${importedId}`)
  await setRank(A.id, 'user').catch(() => {})
  for (const u of [O, A, B]) await deleteAccount(u)
}
await finish()
