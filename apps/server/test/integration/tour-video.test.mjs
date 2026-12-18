// 0.9.19: a public server's tour video. Set by Manage server (Server settings → Search and sharing), up to 2 minutes and
// 100 MB, MP4 or WebM through the video lane (copied without its metadata, a poster taken); H.265, other kinds, a clip
// over 2:00, one that can't be got ready and one over 100 MB refused, saying why. Served from /media/tours in byte
// ranges; on its card (`tour`) and its plain page ("See inside first", preload="none", a poster, no autoplay, no
// script) while it's public; a "Tour · m:ss" mark on the front page's card; its poster changed; replaced, removed,
// and gone with its server. Skipped when the server has no ffmpeg (FFMPEG_PATH and FFPROBE_PATH, or on its PATH).
// The fixtures: seed-media's pixel-forest-night.mp4 (8 s, H.264), and fixtures/video's tour-2m05.mp4 (2:05 of
// testsrc2, H.264) and hevc.mp4 (2 s, H.265), made with a full ffmpeg 7 build (libx264, libx265).
// 0.9.19, part ten: with ffmpeg missing or too busy (stood in for by VIDEO_TEST_ENDPOINTS), refused, nothing kept.
// 0.9.19, part twelve: accepted at once (202) and waiting its turn: Search and sharing says so (`pending`), the page shows
// nothing new until it's ready; cancelled while it waits, and failed (a step cut off twice), saying why.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, setRank, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const FIX = (n) => readFileSync(new URL(`./fixtures/video/${n}`, import.meta.url))
const FOREST = readFileSync(`${REPO}/apps/server/scripts/seed-media/pixel-forest-night.mp4`)
const P = 'it-p5-tour'
await cleanupLeftovers(P)
const users = []
const [before] = await query(`select public_servers, landing_page from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true, landing_page = true where id = 1`)

async function upload(user, serverId, bytes, name, path = 'tour', fields = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  form.append('file', new Blob([bytes]), name)
  const res = await fetch(`${BASE}/api/servers/${serverId}/${path}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
/**
 * A tour video waits its turn after it's sent (0.9.19, part twelve): POST answers 202 with `pending`; this waits until it's
 * no longer waiting or being prepared, and answers with the settings then (and the POST's status)
 */
async function added(user, serverId, bytes, name) {
  const up = await upload(user, serverId, bytes, name)
  if (up.status !== 202) return up
  let now
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    now = (await http(user.cookie, 'GET', `/api/servers/${serverId}/tour`)).json
    if (!now?.pending || now.pending.state === 'failed') break
  }
  return { status: up.status, json: now, queued: up.json }
}
const get = (url, headers = {}) => fetch(`${BASE}${url}`, { headers: { origin: ORIGIN, ...headers } })
const page = async (path) => { const r = await get(path); return { status: r.status, text: await r.text() } }
/** An upload whose file is held back until release(): the request is in, and its handler waits on the body */
function heldUpload(user, serverId, name) {
  const boundary = `----it${Date.now()}${Math.random().toString(36).slice(2)}`
  let release
  const held = new Promise((r) => { release = r })
  const body = new ReadableStream({
    async start(c) {
      c.enqueue(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: video/mp4\r\n\r\n`))
      await held
      c.enqueue(FOREST)
      c.enqueue(Buffer.from(`\r\n--${boundary}--\r\n`))
      c.close()
    },
  })
  const done = fetch(`${BASE}/api/servers/${serverId}/tour`, { method: 'POST', body, duplex: 'half', headers: { cookie: user.cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${boundary}` } })
    .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
  return { release, done }
}
const NO_FFMPEG = Symbol('no ffmpeg')

try {
  const O = await signUp(P, 'o', 'Ola Owner'), M = await signUp(P, 'm', 'Max Member', { host: false })
  users.push(O, M)
  const made = (await http(O.cookie, 'POST', '/api/servers', { name: `Tour Club ${Date.now()}` })).json
  const serverId = made.server.id
  await joinByInvite(O, serverId, M)

  // ------------------------------------------------------------ who, and where
  check('not public yet: a tour video is for a public server’s page', 409, (await upload(O, serverId, FOREST, 'tour.mp4')).status)
  await setRank(O.id, 'admin')
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })
  await setRank(O.id, 'host')
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/invites/vanity`, { slug: `tour-${Date.now().toString(36)}` })
  const slug = (await http(O.cookie, 'GET', `/api/servers/${serverId}/invites/vanity`)).json.vanity.slug
  check('a member without Manage server can’t add one', 403, (await upload(M, serverId, FOREST, 'tour.mp4')).status)
  check('…nor see its settings', 403, (await http(M.cookie, 'GET', `/api/servers/${serverId}/tour`)).status)
  check('none yet', null, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour)
  check('…and its card has none', null, (await http(null, 'GET', `/api/public-servers/${slug}`)).json.server.tour)

  // ------------------------------------------------------------ added
  // Accepted at once and waiting its turn (0.9.19, part twelve): Search and sharing says Preparing, its page nothing yet
  const lane = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
  const LANE = 'slandr:test:video-lane'
  await lane.set(LANE, 'hold', 'EX', 120)
  const queued = await upload(O, serverId, FOREST, 'pixel-forest-night.mp4')
  if (queued.status === 503 && queued.json?.code === 'NO_VIDEO_TOOLS') throw NO_FFMPEG
  if (queued.json?.pending?.state === 'waiting') {
    check('the Master adds an MP4: accepted at once, waiting its turn, no tour yet', [202, null, 'waiting', 0, 'pixel-forest-night.mp4'],
      [queued.status, queued.json?.tour, queued.json?.pending?.state, queued.json?.pending?.ahead, queued.json?.pending?.fileName])
    check('…its card and page show nothing until it’s ready', [null, false], [(await http(null, 'GET', `/api/public-servers/${slug}`)).json.server.tour, (await page(`/s/${slug}`)).text.includes('See inside first')])
    check('…a second while it waits: 409', [409, 'TOUR_BUSY'], await upload(O, serverId, FOREST, 'again.mp4').then((r) => [r.status, r.json?.code]))
    const [job] = await query(`select original from video_jobs where server_id = $1 and state = 'waiting'`, [serverId])
    check('Cancel while it waits: gone, its original with it', [204, null, 0], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)).status,
      (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.pending, (await query(`select count(*)::int n from video_jobs where original = $1`, [job.original]))[0].n])
    // Remove takes a replacement still waiting its turn with it (part twelve's second read)
    await upload(O, serverId, FOREST, 'waiting.mp4')
    check('Remove while one waits its turn: it goes too, its original with it', [204, null, 0], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour`)).status,
      (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.pending, (await query(`select count(*)::int n from video_jobs where server_id = $1 and state in ('waiting', 'preparing')`, [serverId]))[0].n])
    // A video with no key frame near its start (part twelve's last read): failed in its own words
    await lane.del(LANE)
    const noKey = await added(O, serverId, FIX('no-idr.mp4'), 'broadcast.mp4')
    check('a tour video with no key frame at its start: failed, saying it can’t be played in a browser as it is', [202, 'failed', 'no-keyframe', null],
      [noKey.status, noKey.json?.pending?.state, noKey.json?.pending?.reason, noKey.json?.tour])
    await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)
    // Cut off twice: failed, saying why, until it's dismissed or another is added
    await lane.set(LANE, 'cutoff', 'EX', 120)
    const broken = await added(O, serverId, FOREST, 'cut.mp4')
    check('a tour video that couldn’t be prepared: failed, saying why, no tour', [202, 'failed', 'cut-off', null], [broken.status, broken.json?.pending?.state, broken.json?.pending?.reason, broken.json?.tour])
    check('…dismissed', [204, null], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)).status, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.pending])
  } else console.log('  SKIP  the queue’s stand-ins (VIDEO_TEST_ENDPOINTS is off on this server)')
  await lane.del(LANE)
  const addedNow = await added(O, serverId, FOREST, 'pixel-forest-night.mp4')
  const t = addedNow.json?.tour
  check('…then ready and saved, with its length, size, kind, poster and who added it', [202, null, 8000, 960, 640, 'video/mp4', 'h264', 'pixel-forest-night.mp4', true, true, O.id, null],
    [addedNow.status, addedNow.json?.pending, t?.durationMs, t?.width, t?.height, t?.contentType, t?.codec, t?.fileName, /^\/media\/tours\/[0-9a-f-]{36}\/[0-9a-f]{32}\.mp4$/.test(t?.url ?? ''), /^\/media\/tours\/[0-9a-f-]{36}\/[0-9a-f]{32}\.webp$/.test(t?.posterUrl ?? ''), t?.uploadedBy?.id, t?.posterAtMs])
  check('in the audit log', [['server.tour', '0:08', false]], await query(`select action, details from audit_log where server_id = $1 and action like 'server.tour%'`, [serverId]).then((rows) => rows.map((r) => [r.action, r.details.length, r.details.replaced])))
  check('the tour isn’t on the server’s row', false, Object.keys((await query(`select * from servers where id = $1`, [serverId]))[0]).some((k) => k.includes('tour')))

  // ------------------------------------------------------------ never kept as it came (0.9.19, part ten)
  await lane.set(LANE, 'off', 'EX', 120)
  const noTools = await upload(O, serverId, FOREST, 'again.mp4')
  if (noTools.status === 201) console.log('  SKIP  ffmpeg missing or busy, stood in for (VIDEO_TEST_ENDPOINTS is off on this server)')
  else {
    check('ffmpeg missing: refused, saying so, and the tour as it was', [503, 'NO_VIDEO_TOOLS', t.url], [noTools.status, noTools.json?.code, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url])
    await lane.set(LANE, 'busy', 'EX', 120)
    const busy = await upload(O, serverId, FOREST, 'again.mp4')
    check('too many videos waiting their turn (the room they take used up): refused to try again, and the tour as it was', [503, 'VIDEO_BUSY', t.url], [busy.status, busy.json?.code, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url])
  }
  await lane.del(LANE)
  await lane.quit()

  // ------------------------------------------------------------ served in ranges
  let res = await get(t.url)
  const whole = Buffer.from(await res.arrayBuffer())
  check('served whole: its type, nosniff, ranges offered, its length', [200, 'video/mp4', 'nosniff', 'bytes', String(t.bytes), t.bytes],
    [res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options'), res.headers.get('accept-ranges'), res.headers.get('content-length'), whole.length])
  check('…copied without its metadata, nothing re-encoded (smaller or the same, still an MP4 that starts with its index)', [true, true], [whole.length <= FOREST.length + 4096, whole.includes(Buffer.from('moov')) && whole.indexOf(Buffer.from('moov')) < whole.indexOf(Buffer.from('mdat'))])
  res = await get(t.url, { range: 'bytes=0-99' })
  const first = Buffer.from(await res.arrayBuffer())
  check('a range: 206 with its Content-Range and only those bytes', [206, `bytes 0-99/${t.bytes}`, '100', true], [res.status, res.headers.get('content-range'), res.headers.get('content-length'), first.equals(whole.subarray(0, 100))])
  // 0.10.0 (S71, S105): as every /media/ file, a range too
  check('…cached for a day, opened on its own it runs nothing, and only this site’s pages may load it', ['public, max-age=86400, s-maxage=600', "default-src 'none'; sandbox", 'same-origin'],
    ['cache-control', 'content-security-policy', 'cross-origin-resource-policy'].map((h) => res.headers.get(h)))
  res = await get(t.url, { range: 'bytes=-10' })
  check('…the last 10 bytes', [206, true], [res.status, Buffer.from(await res.arrayBuffer()).equals(whole.subarray(-10))])
  res = await get(t.url, { range: `bytes=${t.bytes}-` })
  check('…one past the end: 416', [416, `bytes */${t.bytes}`], [res.status, res.headers.get('content-range')])
  res = await get(t.posterUrl)
  check('its poster: a WebP picture', [200, 'image/webp'], [res.status, res.headers.get('content-type')])
  check('a tour address that isn’t one: 404', 404, (await get(t.url.replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status)

  // ------------------------------------------------------------ its card and its pages
  const card = (await http(null, 'GET', `/api/public-servers/${slug}`)).json.server
  check('its card: the tour’s address, poster, length and size, and nothing else', [['durationMs', 'height', 'posterUrl', 'url', 'width'], t.url, 8000], [Object.keys(card.tour ?? {}).sort(), card.tour?.url, card.tour?.durationMs])
  check('…Find a server’s card too', t.url, (await http(M.cookie, 'GET', '/api/public-servers')).json.servers.find((s) => s.id === serverId)?.tour?.url)
  const html = (await page(`/s/${slug}`)).text
  const join = html.indexOf('class="join"'), see = html.indexOf('See inside first')
  check('its page: "See inside first" under Join, with its length', [true, true], [join > 0 && see > join, html.includes('A tour of its channels · 0:08')])
  check('…a video with controls that loads nothing until pressed, its poster and size, its source and type', [true, true, true, true],
    [/<video controls preload="none" playsinline poster="[^"]+\.webp" width="960" height="640"/.test(html), html.includes(`<source src="${t.url}" type="video/mp4">`), html.includes('Plays only when you press play.'), html.includes(`poster="${t.posterUrl}"`)])
  check('…no autoplay and nothing that runs', [false, false], [/autoplay/i.test(html), /<script/i.test(html)])
  const front = (await page('/landing')).text
  const ours = front.split('<li class="card">').slice(1).find((c) => c.includes(`/s/${slug}`)) ?? ''
  check('the front page’s card: a "Tour · 0:08" mark that opens its page', true, new RegExp(`<a class="tm" href="/s/${slug}" aria-label="A tour of [^"]+, 0:08">.*Tour · 0:08</a>`).test(ours))

  // ------------------------------------------------------------ refused, saying why, and the tour kept
  let r = await upload(O, serverId, FIX('clip.mov'), 'IMG_2210.mov')
  check('a QuickTime .mov: a kind it can’t play', [415, 'NOT_VIDEO', true], [r.status, r.json?.code, /QuickTime \.mov/.test(r.json?.message ?? '')])
  r = await upload(O, serverId, FIX('clip.mkv'), 'clip.mkv')
  check('…a Matroska', [415, 'NOT_VIDEO'], [r.status, r.json?.code])
  r = await upload(O, serverId, FIX('fake.mp4'), 'fake.mp4')
  check('…a file named .mp4 that isn’t one', [415, 'NOT_VIDEO'], [r.status, r.json?.code])
  r = await upload(O, serverId, await sharp({ create: { width: 20, height: 20, channels: 3, background: '#7b1b4e' } }).png().toBuffer(), 'poster.png')
  check('…a picture', [415, 'NOT_VIDEO'], [r.status, r.json?.code])
  r = await upload(O, serverId, FIX('hevc.mp4'), 'iphone.mp4')
  check('H.265: refused, saying it plays only in some browsers', [415, 'NOT_VIDEO', 'hevc', true], [r.status, r.json?.code, r.json?.codec, /Safari and Edge/.test(r.json?.message ?? '')])
  r = await upload(O, serverId, FIX('tour-2m05.mp4'), 'tour-full.mp4')
  check('2:05: too long, with its length', [422, 'TOO_LONG', 125000, true], [r.status, r.json?.code, r.json?.durationMs, (r.json?.message ?? '').startsWith('It’s 2:05 long.')])
  r = await upload(O, serverId, FIX('mpeg4.mp4'), 'old-camera.mp4')
  check('an MP4 of a codec browsers don’t play: it couldn’t be got ready', [422, 'VIDEO_FAILED'], [r.status, r.json?.code])
  r = await upload(O, serverId, Buffer.alloc(100 * 1024 * 1024 + 1), 'huge.mp4')
  check('over 100 MB', [413, 'TOO_LARGE', 100], [r.status, r.json?.code, r.json?.limitMb])
  check('…and after all of them, the tour is the one it was', t.url, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url)
  // One at a time: a second upload while the first is on its way (here its body held back) is refused, and the first goes on
  const firstHeld = heldUpload(O, serverId, 'first.mp4')
  const firstUp = firstHeld.done
  const release = firstHeld.release
  await new Promise((r) => setTimeout(r, 400))
  const second = await upload(O, serverId, FOREST, 'second.mp4')
  const posterMeanwhile = await upload(O, serverId, await sharp({ create: { width: 64, height: 36, channels: 3, background: '#000' } }).png().toBuffer(), 'p.png', 'tour/poster')
  release()
  const firstUpDone = await firstUp
  // …then waits its turn, and is saved
  let firstDone = firstUpDone
  for (let i = 0; i < 300 && firstDone.json?.pending; i++) { await new Promise((r) => setTimeout(r, 200)); firstDone = { status: firstUpDone.status, json: (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json } }
  check('a second upload while one is on its way: 409, and the first is saved', [409, 'TOUR_BUSY', 202, 'first.mp4'], [second.status, second.json?.code, firstDone.status, firstDone.json?.tour?.fileName])
  check('…a poster meanwhile waits for it: 409', [409, 'TOUR_BUSY'], [posterMeanwhile.status, posterMeanwhile.json?.code])
  const t2 = firstDone.json.tour
  check('…the replaced files gone', [404, 404], [(await get(t.url)).status, (await get(t.posterUrl)).status])
  Object.assign(t, { url: t2.url, posterUrl: t2.posterUrl, bytes: t2.bytes })
  // Cancel while it's on its way: nothing kept, the tour as it was
  const cancelHeld = heldUpload(O, serverId, 'cancelled.mp4')
  await new Promise((r) => setTimeout(r, 400))
  const cancel = await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)
  cancelHeld.release()
  const cancelledUp = await cancelHeld.done
  check('Cancel while one is on its way: 400 CANCELLED, and the tour is the one it was', [204, 400, 'CANCELLED', t2.url], [cancel.status, cancelledUp.status, cancelledUp.json?.code, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url])

  // ------------------------------------------------------------ its poster
  const frame = await sharp({ create: { width: 960, height: 640, channels: 3, background: '#2f6fa8' } }).jpeg().toBuffer()
  r = await upload(O, serverId, frame, 'frame.jpg', 'tour/poster', { atMs: '3000' })
  check('a frame chosen as its poster: a new WebP, the frame’s time kept', [200, true, 3000], [r.status, r.json?.tour?.posterUrl !== t.posterUrl && r.json?.tour?.posterUrl?.endsWith('.webp'), r.json?.tour?.posterAtMs])
  check('…the old poster gone', 404, (await get(t.posterUrl)).status)
  const posterNow = r.json.tour.posterUrl
  r = await upload(O, serverId, Buffer.from('not a picture'), 'x.png', 'tour/poster')
  check('…a poster that isn’t a picture', [400, posterNow], [r.status, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.posterUrl])
  // An SVG never reaches sharp (0.9.21, lib/pictureBytes.ts)
  r = await upload(O, serverId, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64"/></svg>'), 'poster.svg', 'tour/poster')
  check('…nor an SVG', [400, posterNow], [r.status, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.posterUrl])
  r = await upload(M, serverId, frame, 'frame.jpg', 'tour/poster')
  check('…and only Manage server changes it', 403, r.status)

  // ------------------------------------------------------------ replaced
  r = await added(O, serverId, FIX('clip.webm'), 'tour-october.webm')
  check('replaced by a WebM: its own address and type, the poster Slandr took', [202, 'video/webm', true, null], [r.status, r.json?.tour?.contentType, r.json?.tour?.url?.endsWith('.webm'), r.json?.tour?.posterAtMs])
  check('…the old video and poster gone', [404, 404], [(await get(t.url)).status, (await get(posterNow)).status])
  check('…audited as replaced', true, (await query(`select details from audit_log where server_id = $1 and action = 'server.tour' order by created_at desc limit 1`, [serverId]))[0]?.details?.replaced)
  const webmPage = (await page(`/s/${slug}`)).text
  check('…its page names its type', true, webmPage.includes(`<source src="${r.json.tour.url}" type="video/webm">`))
  const webm = r.json.tour

  // ------------------------------------------------------------ only while public
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'off' })
  check('not public: no card, no page, no front-page mark; the tour is kept for later', [404, 404, false, webm.url],
    [(await http(null, 'GET', `/api/public-servers/${slug}`)).status, (await page(`/s/${slug}`)).status, (await page('/landing')).text.includes(`/s/${slug}"`), (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url])
  await setRank(O.id, 'admin')
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })
  await setRank(O.id, 'host')
  check('public again: the tour is back on its card', webm.url, (await http(null, 'GET', `/api/public-servers/${slug}`)).json.server.tour?.url)

  // ------------------------------------------------------------ removed
  check('Cancel with nothing getting ready changes nothing; only Manage server may', [204, 403, webm.url], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)).status, (await http(M.cookie, 'DELETE', `/api/servers/${serverId}/tour/upload`)).status, (await http(O.cookie, 'GET', `/api/servers/${serverId}/tour`)).json.tour?.url])
  check('a member can’t remove it', 403, (await http(M.cookie, 'DELETE', `/api/servers/${serverId}/tour`)).status)
  check('removed: 204, and its files go', [204, 404, 404], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/tour`)).status, (await get(webm.url)).status, (await get(webm.posterUrl)).status])
  check('…its card, its page and the front page show none', [null, false, false], [(await http(null, 'GET', `/api/public-servers/${slug}`)).json.server.tour, (await page(`/s/${slug}`)).text.includes('See inside first'), (await page('/landing')).text.includes('class="tm"') && (await page('/landing')).text.split('<li class="card">').slice(1).some((c) => c.includes(`/s/${slug}"`) && c.includes('class="tm"'))])
  check('…audited', 1, (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'server.tour-removed'`, [serverId]))[0].n)

  // ------------------------------------------------------------ gone with its server
  const last = (await added(O, serverId, FOREST, 'tour.mp4')).json?.tour
  // …and one on its way as it goes: answered 404, nothing written
  const lateHeld = heldUpload(O, serverId, 'late.mp4')
  await new Promise((r) => setTimeout(r, 400))
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  lateHeld.release()
  const late = await lateHeld.done
  check('the server deleted: its tour row and files go with it', [0, 404, 404], [(await query(`select count(*)::int n from server_tours where server_id = $1`, [serverId]))[0].n, (await get(last.url)).status, (await get(last.posterUrl)).status])
  check('…an upload on its way as it went: 404, and no row', [404, 0], [late.status, (await query(`select count(*)::int n from server_tours where server_id = $1`, [serverId]))[0].n])
  check('…nor a job waiting its turn', 0, (await query(`select count(*)::int n from video_jobs where server_id = $1`, [serverId]))[0].n)
} catch (err) {
  if (err !== NO_FFMPEG) throw err
  console.log('SKIP  the server has no ffmpeg and ffprobe (FFMPEG_PATH and FFPROBE_PATH, or on its PATH): tour videos can’t be got ready')
  // Where videos must be prepared (CI's, VIDEO_REQUIRED=on: the server image hands them to the video service, 0.10.0),
  // a server that can't is a failure, not a skip
  if (process.env.VIDEO_REQUIRED === 'on') check('videos can be prepared here (VIDEO_REQUIRED=on)', true, false)
} finally {
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const x of mine.json?.servers ?? []) if (x.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${x.id}`)
    await deleteAccount(u)
  }
  await query(`update instance_settings set public_servers = $1, landing_page = $2 where id = 1`, [before.public_servers, before.landing_page])
}
await finish()
