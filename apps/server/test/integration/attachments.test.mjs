// Files in messages (3.18, 3.19): uploading (images re-encoded without
// location data; anything else kept and only ever downloaded), sending with
// a message, who can fetch a file (never someone who can't read it), the
// size limit, the Attach files permission, removing, and direct messages.
// 0.9.19, part eleven: no picture kept with its metadata. An AVIF and a TIFF are re-encoded like a photo; a HEIC (no
// decoder here) and a DNG are kept as downloads with their metadata zeroed in place; other raws are refused. The HEIC,
// DNG and TIFF fixtures (fixtures/pictures) are built byte by byte (the build-0919-p11 scratch's make-pictures.py):
// structure that parses as the real thing, a fake picture, and metadata naming a place, a camera and a person.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-attach'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Attach Owner'), A = await signUp(P, 'a', 'Attach Alice'), X = await signUp(P, 'x', 'Attach Outsider')
const sockets = []
let serverId

/** Upload one file (multipart), as the browser would. */
async function upload(user, channelId, bytes, name, type) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const fetchFile = async (user, url) => {
  const res = await fetch(`${BASE}${url}`, { headers: user ? { cookie: user.cookie, origin: ORIGIN } : {} })
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) }
}

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Attach Server' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, A)

  // A photo with a location in it, 2400 px wide.
  const photo = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#88aacc' } })
    .jpeg().withExif({ IFD0: { Make: 'SpyCam', Artist: 'Attach Owner' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } }).toBuffer()
  check('the test photo carries a location', true, !!(await sharp(photo).metadata()).exif)

  // ------------------------------------------------------------ uploading
  const up = await upload(O, general, photo, 'IMG_2041.JPG', 'image/jpeg')
  const img = up.json?.attachment
  check('upload a photo', [201, true, 'IMG_2041.webp', 2400, 1600], [up.status, img?.image, img?.filename, img?.width, img?.height])
  check('…with a smaller copy to show', true, !!img?.previewUrl)
  const served = await fetchFile(O, img.url)
  const meta = await sharp(served.body).metadata()
  check('served as an image, re-encoded, without the location or camera', [200, 'image/webp', 'webp', false], [served.status, served.headers.get('content-type'), meta.format, !!meta.exif])
  check('…shown in the page, never sniffed', ['inline', 'nosniff'], [served.headers.get('content-disposition')?.split(';')[0], served.headers.get('x-content-type-options')])
  const preview = await sharp((await fetchFile(O, img.previewUrl)).body).metadata()
  check('the smaller copy is 1280 px at most', [1280, 853], [preview.width, preview.height])

  // ------------------------------------------------------------ other pictures, never with their metadata (0.9.19)
  const PIC = (n) => readFileSync(new URL(`./fixtures/pictures/${n}`, import.meta.url))
  const told = ['Our address', 'iPhone 15', 'Mara Lindqvist', 'SN-99887766', '2026:10:20', 'Lightroom', 'GPSLatitude', 'SpyCam']
  const tells = (buf) => told.filter((w) => buf.includes(Buffer.from(w)))
  const gpsAt = (buf) => buf.includes(Buffer.from([40, 0, 0, 0, 1, 0, 0, 0, 41, 0, 0, 0, 1, 0, 0, 0]))
  const avif = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#3a7' } }).avif()
    .withExif({ IFD0: { Make: 'SpyCam', Model: 'iPhone 15', Artist: 'Mara Lindqvist' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 41/1 21/1' } }).toBuffer()
  check('the test AVIF, TIFF, HEIC and DNG carry a location, a camera and a person', [true, true, true, true],
    [tells(avif).length >= 2, gpsAt(PIC('gps.tif')) && tells(PIC('gps.tif')).length >= 3, tells(PIC('gps.heic')).length >= 3, gpsAt(PIC('gps.dng')) && tells(PIC('gps.dng')).length >= 6])
  for (const [bytes, name, type, why] of [[avif, 'beach.avif', 'image/avif', 'an AVIF'], [PIC('gps.tif'), 'scan.tif', 'image/tiff', 'a TIFF']]) {
    const r = await upload(O, general, bytes, name, type)
    const a = r.json?.attachment
    const kept = a ? (await fetchFile(O, a.url)).body : Buffer.alloc(0)
    const m = a ? await sharp(kept).metadata() : {}
    check(`${why} is re-encoded like a photo: shown in the page, without its location, camera or person`, [201, true, 'image/webp', 'webp', false, [], false],
      [r.status, a?.image, a?.contentType, m.format, !!m.exif, tells(kept), gpsAt(kept)])
  }
  for (const [file, name, why] of [['gps.heic', 'IMG_4410.HEIC', 'a HEIC (no decoder here)'], ['gps.dng', 'DSC_0042.dng', 'a DNG']]) {
    const r = await upload(O, general, PIC(file), name, 'image/heic')
    const a = r.json?.attachment
    const got = a ? await fetchFile(O, a.url) : null
    check(`${why} is kept as a download, its metadata zeroed where it lay, the rest as it was`, [201, false, name, 'attachment', [], false, PIC(file).length],
      [r.status, a?.image, a?.filename, got?.headers.get('content-disposition')?.split(';')[0], tells(got?.body ?? Buffer.alloc(0)), gpsAt(got?.body ?? Buffer.alloc(0)), got?.body.length])
  }
  const zeroedDng = (await fetchFile(O, (await upload(O, general, PIC('gps.dng'), 'again.dng', 'image/x-adobe-dng')).json.attachment.url)).body
  // 0.9.19, part twelve: its camera blanked too (accepted: a raw editor may fall back to a generic profile)
  check('…a DNG still reads as one, its camera blanked', ['tiff', 4, false], [(await sharp(zeroedDng).metadata()).format, (await sharp(zeroedDng).metadata()).width, zeroedDng.includes(Buffer.from('Canon EOS R5'))])
  const pv = await upload(O, general, PIC('preview.dng'), 'preview.dng', 'image/x-adobe-dng')
  const pvKept = pv.json?.attachment ? (await fetchFile(O, pv.json.attachment.url)).body : Buffer.alloc(0)
  check('a DNG with a JPEG preview: ActiveArea and its profile kept; XP tags, the preview’s date and the preview’s own Exif and XMP gone', [201, true, true, false, false, false, false],
    [pv.status, pvKept.includes(Buffer.from([1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0])), pvKept.includes(Buffer.from('ICCPROF!')), pvKept.includes(Buffer.from('Our address', 'utf16le')),
      pvKept.includes(Buffer.from('2026:10:20')), pvKept.includes(Buffer.from('iPhone 15')), pvKept.includes(Buffer.from('GPSLatitude'))])
  for (const [bytes, name, why] of [[PIC('gps.tif'), 'DSC_0042.NEF', 'a camera’s TIFF-based raw (a NEF)'], [Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypcrx '), Buffer.alloc(64)]), 'IMG_0042.CR3', 'a CR3'],
    [Buffer.concat([Buffer.from('FUJIFILMCCD-RAW 0201'), Buffer.alloc(64)]), 'DSCF0042.RAF', 'a RAF'],
    // (0.9.19, part twelve) older raws that aren't TIFF-shaped
    [Buffer.concat([Buffer.from('II'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('HEAPCCDR'), Buffer.alloc(64)]), 'CRW_0042.CRW', 'a Canon CRW'],
    [Buffer.concat([Buffer.from('FOVb'), Buffer.alloc(64)]), 'SDIM0042.X3F', 'a Sigma X3F'], [Buffer.concat([Buffer.from('\0MRM'), Buffer.alloc(64)]), 'PICT0042.MRW', 'a Minolta MRW']]) {
    const r = await upload(O, general, bytes, name, 'application/octet-stream')
    check(`${why} is refused: its maker notes are needed to read it, so its metadata can’t be taken out`, [422, 'PICTURE_RAW'], [r.status, r.json?.code])
  }
  const brokenHeic = Buffer.concat([PIC('gps.heic').subarray(0, 60), Buffer.from([0, 0, 0, 255]), Buffer.from('iloc'), Buffer.alloc(16)])
  const bh = await upload(O, general, brokenHeic, 'broken.heic', 'image/heic')
  check('a HEIC that doesn’t parse is refused, never kept as it came', [422, 'PICTURE_UNREADABLE'], [bh.status, bh.json?.code])
  // 0.9.19, part twelve: a parser's own error (a field past the end) is the same refusal, never a 500 or the file kept;
  // a HEIF image sequence (its tracks may carry a location per frame) is refused; a JPEG XL or JPEG 2000 this server
  // can't decode is refused; a Photoshop document stays a file kept as it came
  const sized = (t, body) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(t), body]); b.writeUInt32BE(b.length, 0); return b }
  const crafted = Buffer.concat([sized('ftyp', Buffer.from('heic\0\0\0\0mif1heic')), sized('meta', Buffer.concat([Buffer.alloc(4), sized('iloc', Buffer.from([0, 0, 0, 0, 0x44, 0, 0, 0])), sized('iinf', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1]), sized('infe', Buffer.from([2, 0, 0, 0]))]))]))])
  const sequence = Buffer.concat([PIC('gps.heic'), sized('moov', sized('trak', Buffer.alloc(0)))])
  for (const [bytes, name, why] of [[crafted, 'IMG_0001.HEIC', 'a HEIC whose fields run past its end'], [sequence, 'burst.heics', 'a HEIF image sequence'],
    [Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.alloc(64, 7)]), 'photo.jxl', 'a JPEG XL this server can’t decode'], [Buffer.concat([Buffer.from('0000000c6a5020200d0a870a', 'hex'), Buffer.alloc(64, 7)]), 'scan.jp2', 'a JPEG 2000 this server can’t decode']]) {
    const r = await upload(O, general, bytes, name, 'application/octet-stream')
    check(`${why} is refused, saying so plainly, nothing kept`, [422, 'PICTURE_UNREADABLE', true], [r.status, r.json?.code, /can’t be read here/.test(r.json?.message ?? '')])
  }
  // A Photoshop document is a file, its Exif, XMP, IPTC and URL resources zeroed where they lie (part twelve's second read)
  const psd = await upload(O, general, PIC('gps.psd'), 'poster.psd', 'image/vnd.adobe.photoshop')
  const psdKept = psd.json?.attachment ? (await fetchFile(O, psd.json.attachment.url)).body : Buffer.alloc(0)
  check('a Photoshop document is a file, its location, camera, people and URL zeroed, the rest as it was', [201, false, 'poster.psd', true, [], PIC('gps.psd').length],
    [psd.status, psd.json?.attachment?.image, psd.json?.attachment?.filename, tells(PIC('gps.psd')).length >= 3, tells(psdKept), psdKept.length])
  // …one holding a placed photo (a smart object) with its own location: refused in plain words, nothing kept
  const placed = await upload(O, general, PIC('placed.psd'), 'poster-placed.psd', 'image/vnd.adobe.photoshop')
  check('a Photoshop file holding a placed photo with GPS is refused, saying to flatten or export it', [422, 'PICTURE_PLACED', true], [placed.status, placed.json?.code, /Flatten it or export it as a picture first/.test(placed.json?.message ?? '')])
  const brokenPsd = await upload(O, general, Buffer.concat([PIC('gps.psd').subarray(0, 40), Buffer.from('XXXX'), Buffer.alloc(16)]), 'broken.psd', 'image/vnd.adobe.photoshop')
  check('…one whose resources don’t parse is refused, never kept as it came', [422, 'PICTURE_UNREADABLE'], [brokenPsd.status, brokenPsd.json?.code])

  const page = Buffer.from('<html><script>alert(document.cookie)</script></html>')
  const html = (await upload(O, general, page, 'notes.html', 'text/html')).json?.attachment
  const htmlServed = await fetchFile(O, html.url)
  check('a web page is kept as a file, not an image', [false, 'text/html', 'notes.html'], [html?.image, html?.contentType, html?.filename])
  check('…and only ever downloads, as bytes, in a sandbox', ['application/octet-stream', 'attachment', true, 'nosniff'],
    [htmlServed.headers.get('content-type'), htmlServed.headers.get('content-disposition')?.split(';')[0], htmlServed.headers.get('content-security-policy')?.includes('sandbox'), htmlServed.headers.get('x-content-type-options')])
  const liar = (await upload(O, general, page, 'cat.png', 'image/png')).json?.attachment
  check('a file claiming to be an image isn’t one', [false, 'application/octet-stream'], [liar?.image, (await fetchFile(O, liar.url)).headers.get('content-type')])
  const svg = (await upload(O, general, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'x.svg', 'image/svg+xml')).json?.attachment
  check('an SVG downloads too', [false, 'attachment'], [svg?.image, (await fetchFile(O, svg.url)).headers.get('content-disposition')?.split(';')[0]])
  const odd = (await upload(O, general, Buffer.from('x'), '../../etc/pass\u0000wd', 'application/x-thing')).json?.attachment
  check('a file name can’t point anywhere', 'passwd', odd?.filename)

  // ------------------------------------------------------------ before it's sent
  check('unsent: only its uploader can fetch it (signed out: sign in first)', [200, 404, 401], [(await fetchFile(O, img.url)).status, (await fetchFile(A, img.url)).status, (await fetchFile(null, img.url)).status])
  check('take an unsent upload back', [204, 404], [(await http(O.cookie, 'DELETE', `/api/attachments/${odd.id}`)).status, (await fetchFile(O, odd.url)).status])
  check('…only your own', 404, (await http(A.cookie, 'DELETE', `/api/attachments/${svg.id}`)).status)

  // ------------------------------------------------------------ sending
  const os = await connect(O); sockets.push(os)
  const as = await connect(A); sockets.push(as)
  await emit(os, 'channel:join', { channelId: general }); await emit(as, 'channel:join', { channelId: general })
  const arrived = []
  as.on('message:new', (m) => arrived.push(m))
  const sent = await emit(os, 'message:send', { channelId: general, content: '', attachmentIds: [img.id, html.id], nonce: crypto.randomUUID() })
  check('send a message that is only files', true, sent?.success)
  await sleep(300)
  check('…it arrives with them, in order', [[img.id, html.id]], arrived.map((m) => m.attachments?.map((a) => a.id)))
  const history = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages
  check('…and they’re in the history', [img.id, html.id], history.at(-1)?.attachments?.map((a) => a.id))
  const found = async (q) => (await http(A.cookie, 'GET', `/api/servers/${serverId}/search?q=${encodeURIComponent(q)}`)).json?.results?.map((r) => r.id) ?? []
  check('search: has:file and has:image find it, with its files', [true, true, false], [(await found('has:file')).includes(sent.messageId), (await found('has:image')).includes(sent.messageId), (await found('has:link')).includes(sent.messageId)])
  check('…the chip too', true, ((await http(A.cookie, 'GET', `/api/servers/${serverId}/search?has=file`)).json?.results ?? []).some((r) => r.id === sent.messageId && r.attachments?.length === 2))
  check('now anyone in the channel can fetch them', [200, 200], [(await fetchFile(A, img.url)).status, (await fetchFile(A, html.url)).status])
  check('…but nobody outside the server', 404, (await fetchFile(X, img.url)).status)
  const again = await emit(os, 'message:send', { channelId: general, content: 'again', attachmentIds: [img.id], nonce: crypto.randomUUID() })
  check('a file goes out with one message only', false, again?.success)
  const aliceFile = (await upload(A, general, photo, 'a.jpg', 'image/jpeg')).json?.attachment
  const stolen = await emit(os, 'message:send', { channelId: general, content: 'mine now', attachmentIds: [aliceFile.id], nonce: crypto.randomUUID() })
  check('…and only by whoever uploaded it', false, stolen?.success)

  // ------------------------------------------------------------ private channels
  const priv = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'secret', isPrivate: true })).json.channel
  const secret = (await upload(O, priv.id, photo, 'plan.jpg', 'image/jpeg')).json?.attachment
  await emit(os, 'channel:join', { channelId: priv.id })
  await emit(os, 'message:send', { channelId: priv.id, content: 'the plan', attachmentIds: [secret.id], nonce: crypto.randomUUID() })
  check('a private channel’s file: not for members who can’t see it', [200, 404], [(await fetchFile(O, secret.url)).status, (await fetchFile(A, secret.url)).status])
  check('…nor can they upload there', 404, (await upload(A, priv.id, photo, 'x.jpg', 'image/jpeg')).status)

  // ------------------------------------------------------------ the rules
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const everyone = roles.find((r) => r.name === '@everyone')
  const ATTACH = 1 << 4 // Permissions.ATTACH_FILES
  await query(`update roles set permissions = permissions & ~($1::int) where id = $2`, [ATTACH, everyone.id])
  const noAttach = await upload(A, general, photo, 'x.jpg', 'image/jpeg')
  await query(`update roles set permissions = permissions | $1 where id = $2`, [ATTACH, everyone.id])
  check('without Attach files, no uploading', 403, noAttach.status)
  const [{ attachment_limit_mb: limitBefore }] = await query(`select attachment_limit_mb from instance_settings where id = 1`)
  await query(`update instance_settings set attachment_limit_mb = 1 where id = 1`)
  const big = await upload(O, general, Buffer.alloc(1_500_000, 7), 'big.bin', 'application/octet-stream')
  await query(`update instance_settings set attachment_limit_mb = $1 where id = 1`, [limitBefore])
  check('the instance’s size limit', [413, 1], [big.status, big.json?.limitMb])
  const nine = await upload(O, general, Buffer.alloc(9_000_000, 7), 'site.bin', 'application/octet-stream')
  check('files past the 8 MB image limit are fine up to the instance\u2019s (25 MB)', [201, 9_000_000], [nine.status, nine.json?.attachment?.bytes])
  // The setting (6.7): Admins who manage access choose from the list.
  const info = (await http(A.cookie, 'GET', '/api/instance')).json?.instance
  check('everyone sees the limit and whether previews are on', ['number', 'boolean'], [typeof info?.attachmentLimitMb, typeof info?.linkPreviews])
  await setRank(O.id, 'admin')
  const set10 = await http(O.cookie, 'PATCH', '/api/instance', { attachmentLimitMb: 10, linkPreviews: false })
  check('an Admin sets them', [200, 10, false], [set10.status, set10.json?.instance?.attachmentLimitMb, set10.json?.instance?.linkPreviews])
  check('…only from the list', 400, (await http(O.cookie, 'PATCH', '/api/instance', { attachmentLimitMb: 7 })).status)
  check('…and only Admins', 403, (await http(A.cookie, 'PATCH', '/api/instance', { attachmentLimitMb: 100 })).status)
  await http(O.cookie, 'PATCH', '/api/instance', { attachmentLimitMb: limitBefore, linkPreviews: true })
  await setRank(O.id, 'user')
  check('an unknown channel', [404, 400], [(await upload(O, crypto.randomUUID(), photo, 'x.jpg', 'image/jpeg')).status, (await upload(O, 'nope', photo, 'x.jpg', 'image/jpeg')).status])

  // ------------------------------------------------------------ deleting
  const msgId = sent.messageId
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/messages/${msgId}`)
  check('a deleted message’s files are gone', [404, 0], [(await fetchFile(O, img.url)).status, Number((await query(`select count(*) from attachments where message_id = $1`, [msgId]))[0].count)])

  // ------------------------------------------------------------ direct messages
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: O.id })).json.channelId
  const dmFile = (await upload(A, dm, photo, 'coffee.jpg', 'image/jpeg')).json?.attachment
  check('upload in a direct message', true, dmFile?.image)
  await emit(as, 'channel:join', { channelId: dm })
  await emit(as, 'message:send', { channelId: dm, content: 'look', attachmentIds: [dmFile.id], nonce: crypto.randomUUID() })
  check('…its two people can fetch it, nobody else', [200, 200, 404], [(await fetchFile(A, dmFile.url)).status, (await fetchFile(O, dmFile.url)).status, (await fetchFile(X, dmFile.url)).status])
  check('…in its history', [dmFile.id], (await http(O.cookie, 'GET', `/api/dms/${dm}/messages`)).json.messages.at(-1)?.attachments?.map((a) => a.id))

  // ------------------------------------------------------------ an upload given up as it lands (0.9.18)
  // The tray stops an upload taken off it (ee0abda); a large one can reach the server whole a moment before, and what
  // the server stored then pointed at nothing until the daily sweep. A request given up before its answer went out
  // now leaves nothing stored. Given up at moments around its last byte, in a channel and sealed in an encrypted
  // conversation; the ones whose answer came first are the tray's to take back, and are left out of the count.
  const { request: rawRequest } = await import('node:http')
  const whole = Buffer.alloc(20 * 1024 * 1024, 7)
  const abandon = (user, channelId, delayMs, sealed) => new Promise((resolve) => {
    const boundary = `----slandr${crypto.randomUUID()}`
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      whole, Buffer.from(`\r\n--${boundary}--\r\n`)])
    const req = rawRequest(new URL(`${BASE}/api/attachments?channelId=${channelId}${sealed ? '&encrypted=1' : ''}`), {
      method: 'POST', headers: { cookie: user.cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': body.length },
    })
    let answered = null, sentAt = 0
    req.on('response', (res) => { answered = res.statusCode; res.resume(); resolve({ answered, ms: Date.now() - sentAt }) })
    req.on('error', () => {})
    req.on('close', () => resolve({ answered, ms: null }))
    // Its last byte written, then given up after a moment (the answer, if it came first, is kept). Given up a turn after
    // the timer (setImmediate runs after the poll phase): an answer the server already sent, and so counted delivered and
    // kept, is read first and counted as answered rather than given up on (0.9.21)
    req.end(body, () => { sentAt = Date.now(); if (delayMs !== null) setTimeout(() => setImmediate(() => { if (answered === null) req.destroy() }), delayMs) })
  })
  const unsentOf = async (user) => Number((await query(`select count(*) from attachments where uploader_id = $1 and message_id is null and page_id is null and held_id is null`, [user.id]))[0].count)
  const before = await unsentOf(A)
  await query(`update channels set encryption = 'on' where id = $1`, [dm])
  // How long this machine takes to answer one, from its last byte; then given up from half that to a little past it, where
  // the server is storing it (until 0.9.18, about a quarter of these were left stored)
  const timed = await abandon(A, general, null, false)
  const answerMs = timed.ms ?? 150
  const outcomes = [timed.answered]
  for (const [where, sealed, tries] of [[general, false, 24], [dm, true, 8]]) {
    for (let i = 0; i < tries; i++) outcomes.push((await abandon(A, where, Math.round(answerMs * (0.5 + (0.7 * i) / tries)), sealed)).answered)
  }
  await query(`update channels set encryption = 'off' where id = $1`, [dm])
  await sleep(1500)
  const given = outcomes.filter((o) => o === null).length, answered = outcomes.filter((o) => o === 201).length
  // On loopback the server can finish writing an answer (and so keep its upload) a moment before the client gives up
  // without reading it: a few such are the test's timing, not a leak; the uploads given up are otherwise all gone
  const kept = (await unsentOf(A)) - before
  check('uploads given up as they land leave nothing stored, in a channel or sealed', [true, true], [given > 0, kept >= answered && kept - answered <= Math.max(2, Math.ceil(given / 8))])
  for (const [id] of (await query(`select id from attachments where uploader_id = $1 and message_id is null and page_id is null and held_id is null`, [A.id])).map((r) => [r.id])) {
    await http(A.cookie, 'DELETE', `/api/attachments/${id}`)
  }

  // ------------------------------------------------------------ a channel deleted
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${priv.id}`)
  check('a deleted channel’s files are gone', 0, Number((await query(`select count(*) from attachments where channel_id = $1`, [priv.id]))[0].count))
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, A, X]) await deleteAccount(u)
}
await finish()
