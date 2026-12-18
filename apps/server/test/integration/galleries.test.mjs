// 0.9.18, part eight: galleries with pictures. A forum's layout (List or
// Gallery) and where a gallery's view starts; Create a channel's Gallery card;
// a gallery's post carries pictures and may go without a title; alt text on a
// picture, in chat and in a post, its sender's to change; Sensitive, the
// poster's switch and afterwards a moderator's; Most reactions; the view each
// person keeps in a gallery; and a PNG kept lossless where a JPEG stays lossy.
import { createRequire } from 'node:module'
import { unzipSync } from 'fflate'
import { readFileSync } from 'node:fs'
import { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, setRank, sleep, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-gallery'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Gallery Owner'), M = await signUp(P, 'mod', 'Gallery Mod'), T = await signUp(P, 'tidy', 'Gallery Tidy')
const A = await signUp(P, 'a', 'Gallery Mara'), B = await signUp(P, 'b', 'Gallery Theo'), X = await signUp(P, 'x', 'Gallery Outsider')
const sockets = []
let serverId
const imported = []

/** Upload one file (multipart), as the browser would. */
async function upload(user, channelId, bytes, name, type) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return (await res.json().catch(() => null))?.attachment
}
const fetchFile = async (user, url) => Buffer.from(await (await fetch(`${BASE}${url}`, { headers: { cookie: user.cookie, origin: ORIGIN } })).arrayBuffer())
// A picture of noise (nothing a lossy encoder could keep exactly), as PNG or JPEG
const noise = (w, h, seed = 1) => { const b = Buffer.alloc(w * h * 3); let s = seed; for (let i = 0; i < b.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; b[i] = s >> 16 } return b }
const picture = (format, w = 64, h = 48, seed = 1) => sharp(noise(w, h, seed), { raw: { width: w, height: h, channels: 3 } })[format]().toBuffer()
const pixels = async (bytes) => (await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true }))

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Gallery Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, M, T, A, B)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  // Manage threads alone, and Manage messages alone
  const threadsRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Threads', permissions: String(1n << 29n) })).json.role
  const tidyRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Tidy', permissions: String(1n << 3n) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${threadsRole.id}/members/${M.id}`)
  await http(O.cookie, 'PUT', `${base}/roles/${tidyRole.id}/members/${T.id}`)

  // ------------------------------------------------------------ a forum's layout, and the Gallery card
  const card = await http(O.cookie, 'POST', `${base}/channels`, { name: 'show-your-work', type: 'forum', forumLayout: 'gallery', topic: 'One post per project, every post with a picture.' })
  check('Create a channel’s Gallery card makes a forum with the Gallery layout', [201, 'forum', 'gallery', 'masonry'], [card.status, card.json?.channel?.type, card.json?.channel?.forumLayout, card.json?.channel?.forumGalleryView])
  check('…a layout is a forum’s only', 400, (await http(O.cookie, 'POST', `${base}/channels`, { name: 'nope', type: 'text', forumLayout: 'gallery' })).status)
  const plain = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'forum' })).json.channel
  check('a forum starts as a list', 'list', plain.forumLayout)
  const gallery = card.json.channel.id, g = `${base}/channels/${gallery}`, h = `${base}/channels/${plain.id}`
  const listed = (await http(A.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === gallery)
  check('the channel list carries the layout and where the view starts', ['gallery', 'masonry'], [listed.forumLayout, listed.forumGalleryView])
  check('a member can’t change the layout', 403, (await http(A.cookie, 'PATCH', h, { forumLayout: 'gallery' })).status)
  check('Tags and posts: layout, gallery view and Most reactions are a forum’s settings', [200, 'grid', 'reactions'], await http(O.cookie, 'PATCH', g, { forumGalleryView: 'grid', forumSort: 'reactions' }).then((r) => [r.status, r.json?.channel?.forumGalleryView, r.json?.channel?.forumSort]))
  check('…and not a text channel’s', [400, 400], [(await http(O.cookie, 'PATCH', `${base}/channels/${general}`, { forumLayout: 'gallery' })).status, (await http(O.cookie, 'PATCH', `${base}/channels/${general}`, { forumGalleryView: 'grid' })).status])
  check('…an unknown view is refused', 400, (await http(O.cookie, 'PATCH', g, { forumGalleryView: 'carousel' })).status)
  await http(O.cookie, 'PATCH', g, { forumGalleryView: 'masonry', forumSort: 'activity' })

  // ------------------------------------------------------------ posting in a gallery
  const os = await connect(O), ms = await connect(M), ts = await connect(T), as = await connect(A), bs = await connect(B)
  sockets.push(os, ms, ts, as, bs)
  for (const s of sockets) { await emit(s, 'channel:join', { channelId: gallery }); await emit(s, 'channel:join', { channelId: general }) }
  const files = []
  bs.on('message:files', (e) => files.push(e))
  const send = (s, body, channelId = gallery) => emit(s, 'message:send', { channelId, nonce: crypto.randomUUID(), ...body })
  check('a gallery refuses a post without a picture', [false, 'PICTURE_NEEDED'], (({ success, code }) => [success, code])(await send(as, { title: 'Bench plans?', content: 'Thinking of a split-top bench.' })))
  const pdf = await upload(A, gallery, Buffer.from('%PDF-1.4 plans'), 'plans.pdf', 'application/pdf')
  check('…or with only a file that isn’t a picture', [false, 'PICTURE_NEEDED'], (({ success, code }) => [success, code])(await send(as, { title: 'Bench plans', attachmentIds: [pdf.id] })))
  // A post may start with a video still waiting its turn (0.9.19, part twelve): sent at once, its card filling in when
  // it's ready (message:files, and the post updated)
  const lane = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
  await lane.set('slandr:test:video-lane', 'hold', 'EX', 120)
  const lathe = await upload(A, gallery, readFileSync(new URL('./fixtures/video/clip.webm', import.meta.url)), 'lathe.webm', 'video/webm')
  if (lathe?.state === 'preparing') {
    const latheSent = await send(as, { title: 'Lathe, first cut', attachmentIds: [lathe.id] })
    const latheCard = (await http(B.cookie, 'GET', `${g}/posts?state=all`)).json.posts.find((p) => p.id === latheSent.messageId)
    check('a post may start with a video still being prepared: sent at once, its card the video preparing', [true, lathe.id, 'preparing'], [latheSent.success, latheCard?.cover?.id, latheCard?.cover?.state])
    check('…and its row’s pictures say so too (0.10.2)', [[lathe.id], 'preparing'], [latheCard?.shown?.map((a) => a.id), latheCard?.shown?.[0]?.state])
    await lane.del('slandr:test:video-lane')
    // The worker's next look (every ten seconds) takes it
    for (let i = 0; i < 300 && !files.some((f) => f.id === latheSent.messageId && f.attachments?.[0]?.video); i++) await sleep(200)
    const latheReady = (await http(B.cookie, 'GET', `${g}/posts?state=all`)).json.posts.find((p) => p.id === latheSent.messageId)
    check('…then ready: everyone hears of it, and its card is the video’s cover', [true, undefined, true, true], [files.some((f) => f.id === latheSent.messageId && f.attachments?.[0]?.video), latheReady?.cover?.state, !!latheReady?.cover?.video, !!latheReady?.cover?.previewUrl])
    check('…as its row’s pictures are (0.10.2)', [undefined, true], [latheReady?.shown?.[0]?.state, !!latheReady?.shown?.[0]?.video])
    await http(A.cookie, 'DELETE', `${g}/messages/${latheSent.messageId}`)
  } else console.log('  SKIP  a gallery post with a video waiting its turn (no ffmpeg, or VIDEO_TEST_ENDPOINTS off)')
  await lane.del('slandr:test:video-lane')
  await lane.quit()
  const bowl = await upload(A, gallery, await picture('jpeg', 640, 480, 2), 'bowl.jpg', 'image/jpeg')
  check('…or with a picture and a file that isn’t one: that goes in a reply', [false, 'PICTURES_ONLY'], (({ success, code }) => [success, code])(await send(as, { title: 'Bench plans', attachmentIds: [bowl.id, pdf.id] })))
  const rings = await upload(A, gallery, await picture('jpeg', 300, 300, 3), 'rings.jpg', 'image/jpeg')
  const long = 'x'.repeat(1001)
  check('alt text is 1,000 characters at most', false, (await send(as, { title: 'Walnut bowl, first try', attachmentIds: [bowl.id, rings.id], alts: { [bowl.id]: long } })).success)
  const first = await send(as, { title: 'Walnut bowl, first try', content: 'Green walnut from the yard tree.', attachmentIds: [bowl.id, rings.id], alts: { [bowl.id]: '  A dark walnut bowl on a workbench.  ' }, sensitive: false })
  check('a post with pictures, the first described', true, first.success)
  const p1 = first.messageId
  const window = await upload(B, gallery, await picture('jpeg', 400, 600, 4), 'window.jpg', 'image/jpeg')
  const untitled = await send(bs, { content: 'Morning light in the shop before anyone’s in\nThe window over the bench, 7:10.', attachmentIds: [window.id] })
  check('a gallery’s post may go without a title', true, untitled.success)
  const p2 = untitled.messageId
  const splinter = await upload(B, gallery, await picture('jpeg', 500, 400, 5), 'splinter.jpg', 'image/jpeg')
  const marked = await send(bs, { title: 'Splinter out, finally', content: 'Don’t look if you’re squeamish.', attachmentIds: [splinter.id], sensitive: true })
  check('…and may be marked Sensitive by its poster', true, marked.success)
  const p3 = marked.messageId
  // The order they're attached in is the order they're read back in, whatever order they were uploaded in: the first is the card's
  const later = await upload(B, gallery, await picture('jpeg', 120, 90, 11), 'later.jpg', 'image/jpeg')
  const earlier = await upload(B, gallery, await picture('jpeg', 90, 120, 12), 'earlier.jpg', 'image/jpeg')
  const reordered = await send(bs, { content: 'Picked in another order', attachmentIds: [earlier.id, later.id] })
  const readBack = (await http(B.cookie, 'GET', `${g}/messages/${reordered.messageId}/thread`)).json.parent.attachments.map((a) => a.id)
  check('pictures keep the order they were attached in, not uploaded in', [earlier.id, later.id], readBack)
  // 0.10.2: a gallery's list carries each post's pictures, so the viewer steps without waiting for each post's thread
  const reorderedRow = (await http(A.cookie, 'GET', `${g}/posts?state=all`)).json.posts.find((p) => p.id === reordered.messageId)
  check('…and the gallery’s list has them in that order too, the first its cover (0.10.2)', [[earlier.id, later.id], earlier.id], [reorderedRow?.shown?.map((a) => a.id), reorderedRow?.cover?.id])
  await http(B.cookie, 'DELETE', `${g}/messages/${reordered.messageId}`)
  check('a list forum still asks for a title', [false, 'TITLE_NEEDED'], (({ success, code }) => [success, code])(await send(as, { content: 'no title' }, plain.id)))

  const posts = async (who, qs = '') => (await http(who.cookie, 'GET', `${g}/posts${qs}`)).json
  let list = await posts(A, '?state=all')
  const row = (id) => list.posts.find((p) => p.id === id)
  check('the gallery’s list: layout, its view, and each post’s first picture with how many it has', ['gallery', 'masonry', 'masonry', 2, bowl.id, 'A dark walnut bowl on a workbench.', 640, 480],
    [list.layout, list.galleryView, list.view, row(p1)?.pictures, row(p1)?.cover?.id, row(p1)?.cover?.altText, row(p1)?.cover?.width, row(p1)?.cover?.height])
  check('…a post without a title has none, and its first line in its place', ['', 'Morning light in the shop before anyone’s in'], [row(p2)?.title, row(p2)?.firstLine])
  check('…and Sensitive says so', [true, false], [row(p3)?.sensitive, row(p1)?.sensitive])
  const thread = (await http(B.cookie, 'GET', `${g}/messages/${p1}/thread`)).json
  check('alt text round-trips on the post’s pictures, in order', ['A dark walnut bowl on a workbench.', null], thread.parent.attachments.map((a) => a.altText))
  check('a picture is these fields only, alt text among them', ['altText', 'bytes', 'contentType', 'filename', 'height', 'id', 'image', 'previewUrl', 'url', 'width'], Object.keys(thread.parent.attachments[0]).sort())
  check('the gallery’s list carries a post’s pictures as its thread does: the same files, fields and order (0.10.2)', JSON.stringify(thread.parent.attachments), JSON.stringify(row(p1)?.shown))
  check('…the first of them its cover, and how many it says it has', [JSON.stringify(row(p1)?.cover), 2], [JSON.stringify(row(p1)?.shown?.[0]), row(p1)?.pictures])
  // One removed to make room isn't one the viewer steps to: it's left out, as the cover and the count leave it out
  await query(`update attachments set removed_at = now() where id = $1`, [rings.id])
  const roomed = (await posts(A, '?state=all')).posts.find((p) => p.id === p1)
  await query(`update attachments set removed_at = null where id = $1`, [rings.id])
  check('…a picture removed to make room isn’t among them', [[bowl.id], 1], [roomed?.shown?.map((a) => a.id), roomed?.pictures])
  check('…and Sensitive on its message', [false, true], [thread.parent.sensitive, (await http(A.cookie, 'GET', `${g}/messages/${p3}/thread`)).json.parent.sensitive])
  const reply = await upload(B, gallery, Buffer.from('%PDF-1.4 cut list'), 'cut-list.pdf', 'application/pdf')
  check('files that aren’t pictures go in a reply', true, (await send(bs, { content: 'My cut list', parentId: p1, attachmentIds: [reply.id] })).success)

  // ------------------------------------------------------------ alt text, later: the author's through Edit
  const altOf = (id, who = A, body) => http(who.cookie, 'PATCH', `/api/attachments/${id}`, body)
  check('someone else can’t change alt text', 404, (await altOf(rings.id, B, { altText: 'Mine now' })).status)
  check('…nor can a moderator', 404, (await altOf(rings.id, M, { altText: 'Mine now' })).status)
  files.length = 0
  const changed = await altOf(rings.id, A, { altText: 'The bowl from above: rings of light and dark wood.' })
  await sleep(200)
  check('its author describes the second picture later', [200, 'The bowl from above: rings of light and dark wood.'], [changed.status, changed.json?.attachment?.altText])
  check('…and everyone looking hears it', [p1, [true, true], false], [files[0]?.id, files[0]?.attachments.map((a) => !!a.altText), files[0]?.sensitive])
  check('…1,000 characters at most', 400, (await altOf(rings.id, A, { altText: long })).status)
  check('…only a picture has alt text', 400, (await altOf(reply.id, B, { altText: 'A PDF' })).status)
  check('…and taking it away leaves none', [200, null], await altOf(rings.id, A, { altText: '' }).then((r) => [r.status, r.json?.attachment?.altText]))
  const draft = await upload(A, general, await picture('png', 40, 30, 6), 'jig-front.png', 'image/png')
  check('in the tray, before sending, its uploader writes it', [200, 'A plywood crosscut sled.'], await altOf(draft.id, A, { altText: 'A plywood crosscut sled.' }).then((r) => [r.status, r.json?.attachment?.altText]))

  // ------------------------------------------------------------ in chat: alt text from the tray, and Sensitive
  const back = await upload(A, general, await picture('jpeg', 300, 200, 7), 'jig-back.jpg', 'image/jpeg')
  const chat = await send(as, { content: 'New sled’s done. Front and back:', attachmentIds: [draft.id, back.id], alts: { [back.id]: 'The sled from behind.' }, sensitive: true }, general)
  check('in chat, a message carries its pictures’ alt text and Sensitive', true, chat.success)
  const history = (await http(B.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages
  const sent = history.find((m) => m.id === chat.messageId)
  check('…round-tripped in the channel’s history', [true, ['A plywood crosscut sled.', 'The sled from behind.']], [sent?.sensitive, sent?.attachments.map((a) => a.altText)])
  check('Sensitive needs pictures: words alone aren’t marked', false, await send(as, { content: 'just words', sensitive: true }, general).then(async (r) => (await query(`select sensitive from messages where id = $1`, [r.messageId]))[0].sensitive))

  // ------------------------------------------------------------ Sensitive afterwards: Manage threads or Manage messages
  const mark = (who, id, sensitive, channelId = gallery) => http(who.cookie, 'PUT', `${base}/channels/${channelId}/messages/${id}/sensitive`, { sensitive })
  check('a member can’t mark someone’s pictures Sensitive', 403, (await mark(B, p1, true)).status)
  check('…nor take it off their own: that’s a moderator’s', 403, (await mark(B, p3, false)).status)
  files.length = 0
  check('Manage threads sets it on a post', [200, true], await mark(M, p1, true).then(async (r) => [r.status, (await query(`select sensitive from messages where id = $1`, [p1]))[0].sensitive]))
  await sleep(200)
  check('…everyone looking hears it', [p1, true], [files[0]?.id, files[0]?.sensitive])
  check('…Manage messages clears it, in chat too', [200, 200, false], [(await mark(T, p1, false)).status, (await mark(T, chat.messageId, false, general)).status, (await query(`select sensitive from messages where id = $1`, [chat.messageId]))[0].sensitive])
  const audit = await query(`select action from audit_log where server_id = $1 and action like 'message.%sensitive' order by created_at`, [serverId])
  check('…and each is on the record', ['message.sensitive', 'message.not-sensitive', 'message.not-sensitive'], audit.map((a) => a.action))
  const words = (await send(as, { content: 'only words here' }, general)).messageId
  check('a message without pictures isn’t marked', 400, (await mark(M, words, true, general)).status)
  check('a message that isn’t there: none', 404, (await mark(M, crypto.randomUUID(), true)).status)

  // ------------------------------------------------------------ Most reactions: the first message's, all time
  const react = (who, id, emoji) => http(who.cookie, 'PUT', `/api/messages/${id}/reactions/${encodeURIComponent(emoji)}`)
  for (const who of [O, M, T]) await react(who, p2, '☀️')
  await react(O, p2, '👏')
  await react(O, p3, '😬')
  // A reaction on a reply doesn't count for its post
  const r1 = (await http(A.cookie, 'GET', `${g}/messages/${p1}/thread`)).json.replies[0]
  for (const who of [O, M, T, A]) await react(who, r1.id, '👍')
  list = await posts(A, '?state=all&sort=reactions')
  check('Most reactions: the posts by the reactions on their first message', [[p2, 4], [p3, 1], [p1, 0]], list.posts.map((p) => [p.id, p.reactions]))
  check('…with the emoji most given', ['☀️', '😬', null], list.posts.map((p) => p.topReaction))
  check('…and a forum can start there', 'reactions', (await http(O.cookie, 'PATCH', g, { forumSort: 'reactions' }).then(() => posts(A))).sort)
  await http(O.cookie, 'PATCH', g, { forumSort: 'activity' })

  // ------------------------------------------------------------ open and closed: a gallery shows every post
  await http(M.cookie, 'PATCH', `${g}/posts/${p3}`, { closed: true })
  check('a gallery lists every post, open or closed, with state=all', [3, 2], [(await posts(A, '?state=all')).posts.length, (await posts(A)).posts.length])
  await http(M.cookie, 'PATCH', `${g}/posts/${p3}`, { closed: false })
  check('a gallery post’s title can be taken away by its author', [200, ''], await http(A.cookie, 'PATCH', `${g}/posts/${p1}`, { title: '' }).then((r) => [r.status, r.json?.post?.title]))
  const helpPost = (await send(as, { title: 'A list post', content: 'words' }, plain.id)).messageId
  check('…not a list post’s', 400, (await http(A.cookie, 'PATCH', `${h}/posts/${helpPost}`, { title: '' })).status)
  check('a list forum’s rows don’t carry the pictures, only a gallery’s (0.10.2)', [true, false], await http(A.cookie, 'GET', `${h}/posts`).then((r) => [r.json.layout === 'list' && r.json.posts.length > 0, r.json.posts.some((p) => 'shown' in p)]))

  // ------------------------------------------------------------ the view each person keeps
  check('the view starts where the forum says', 'masonry', (await posts(B)).view)
  await http(O.cookie, 'PATCH', g, { forumGalleryView: 'grid' })
  check('…and follows it while you haven’t chosen', ['grid', 'grid'], await posts(B).then((l) => [l.galleryView, l.view]))
  check('your own choice is kept', [200, 'large'], await http(B.cookie, 'PUT', `${g}/gallery-view`, { view: 'large' }).then((r) => [r.status, r.json?.view]))
  check('…remembered for you in this gallery, nobody else', ['large', 'grid'], [(await posts(B)).view, (await posts(A)).view])
  check('…List is one of the four', 'list', (await http(B.cookie, 'PUT', `${g}/gallery-view`, { view: 'list' }), (await posts(B)).view))
  check('…an unknown view is refused', 400, (await http(B.cookie, 'PUT', `${g}/gallery-view`, { view: 'carousel' })).status)
  check('…and only in a forum', 404, (await http(B.cookie, 'PUT', `${base}/channels/${general}/gallery-view`, { view: 'grid' })).status)

  // ------------------------------------------------------------ a list switched to a gallery keeps its posts
  check('a list forum switches to Gallery', 200, (await http(O.cookie, 'PATCH', h, { forumLayout: 'gallery' })).status)
  const switched = (await http(A.cookie, 'GET', `${h}/posts?state=all`)).json
  check('…its posts without a picture stay, as title cards', ['gallery', 1, 'A list post', null, 0], [switched.layout, switched.posts.length, switched.posts[0]?.title, switched.posts[0]?.cover, switched.posts[0]?.pictures])
  check('…with no pictures to step through (0.10.2)', '[]', JSON.stringify(switched.posts[0]?.shown))
  check('…and a new one there needs a picture', 'PICTURE_NEEDED', (await send(as, { title: 'More words', content: 'no picture' }, plain.id)).code)

  // ------------------------------------------------------------ held for a moderator, it keeps its alt text and Sensitive
  const scam = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Hold this', words: ['zebrawood'], action: 'hold' })).json.filter
  const zebra = await upload(A, gallery, await picture('jpeg', 200, 200, 8), 'zebra.jpg', 'image/jpeg')
  const held = await send(as, { content: 'zebrawood offcuts', attachmentIds: [zebra.id], alts: { [zebra.id]: 'Striped offcuts.' }, sensitive: true })
  check('a gallery post held by a filter', [true, true], [held.success, !!held.held?.id])
  const posted = await http(O.cookie, 'POST', `${base}/held/${held.held.id}/post`)
  const kept = posted.json?.messageId ? (await http(A.cookie, 'GET', `${g}/messages/${posted.json.messageId}/thread`)).json.parent : null
  check('…posted, it keeps its alt text, its Sensitive, and no title', [200, 'Striped offcuts.', true, ''], [posted.status, kept?.attachments[0]?.altText, kept?.sensitive, kept?.post?.title])
  await http(O.cookie, 'DELETE', `${base}/filters/${scam.id}`)

  // ------------------------------------------------------------ a webhook sends no picture, so a gallery takes none of its messages
  const hook = (await http(O.cookie, 'POST', `${g}/webhooks`, { name: 'Feed' })).json.webhook
  const hooked = await fetch(hook.url.replace(ORIGIN, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'hello' }) })
  check('a webhook’s message into a gallery is refused', [409, 'PICTURE_NEEDED'], [hooked.status, (await hooked.json()).code])

  // ------------------------------------------------------------ a PNG kept lossless, a JPEG lossy
  const png = await picture('png', 97, 61, 9)
  const storedPng = await upload(A, general, png, 'pixel-art.png', 'image/png')
  const back1 = await fetchFile(A, storedPng.url)
  const [want, got] = [await pixels(png), await pixels(back1)]
  check('a PNG comes back as WebP, every pixel as it was', ['webp', 97, 61, true], [(await sharp(back1).metadata()).format, got.info.width, got.info.height, want.data.equals(got.data)])
  const jpeg = await picture('jpeg', 97, 61, 9)
  const storedJpeg = await upload(A, general, jpeg, 'photo.jpg', 'image/jpeg')
  const [jw, jg] = [await pixels(jpeg), await pixels(await fetchFile(A, storedJpeg.url))]
  check('a JPEG stays lossy (quality 85): its pixels move', [97, false], [jg.info.width, jw.data.equals(jg.data)])
  const bigSource = await picture('png', 1600, 900, 10)
  const bigPng = await upload(A, general, bigSource, 'screenshot.png', 'image/png')
  const preview = await fetchFile(A, bigPng.previewUrl)
  const full = await fetchFile(A, bigPng.url)
  // Lossless, the copy would be exactly the source made 1280 px wide; lossy, its pixels move
  const exact = await sharp(bigSource).resize({ width: 1280, height: 1280, fit: 'inside' }).raw().toBuffer()
  check('a large PNG’s 1280 px copy is lossy, the whole lossless', [1280, false, true],
    [(await sharp(preview).metadata()).width, (await pixels(preview)).data.equals(exact), (await pixels(full)).data.equals((await pixels(bigSource)).data)])
  const [{ bytes }] = await query(`select bytes from attachments where id = $1`, [bigPng.id])
  check('…and the size counted is the stored file’s, lossless and all', full.length, bytes)

  // ------------------------------------------------------------ alt text and the filters: judged before anything is kept
  const refuse = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'No zebrawood', words: ['zebrawood'] })).json.filter
  const plank = await upload(A, general, await picture('jpeg', 120, 90, 21), 'plank.jpg', 'image/jpeg')
  const refused = await send(as, { content: 'A plank', attachmentIds: [plank.id], alts: { [plank.id]: 'A zebrawood plank' } }, general)
  check('alt text with a filtered word refuses the message', [false, 'WORD_FILTER'], [refused.success, refused.code])
  check('…and leaves nothing on the picture', null, (await query(`select alt_text from attachments where id = $1`, [plank.id]))[0].alt_text)
  const again = await send(as, { content: 'A plank', attachmentIds: [plank.id] }, general)
  check('…so sending again without it posts no alt text', [true, null], [again.success, (await query(`select alt_text from attachments where id = $1`, [plank.id]))[0].alt_text])
  check('PATCH with a filtered word is refused too', [403, 'WORD_FILTER'], await http(A.cookie, 'PATCH', `/api/attachments/${plank.id}`, { altText: 'zebrawood after all' }).then((r) => [r.status, r.json?.code]))
  const early = await upload(A, general, await picture('jpeg', 120, 90, 22), 'early.jpg', 'image/jpeg')
  await http(A.cookie, 'PATCH', `/api/attachments/${early.id}`, { altText: 'A cocobolo offcut' })
  const lateFilter = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'No cocobolo', words: ['cocobolo'] })).json.filter
  check('alt text written in the tray before a filter came is read when it’s sent', [false, 'WORD_FILTER'], (({ success, code }) => [success, code])(await send(as, { content: 'Offcut', attachmentIds: [early.id] }, general)))
  for (const f of [refuse, lateFilter]) await http(O.cookie, 'DELETE', `${base}/filters/${f.id}`)
  // Held: the alt text waits with it, and the moderator reads it
  const holds = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Hold padauk', words: ['padauk'], action: 'hold' })).json.filter
  const red = await upload(A, general, await picture('jpeg', 120, 90, 23), 'red.jpg', 'image/jpeg')
  const heldAlt = await send(as, { content: 'Red wood', attachmentIds: [red.id], alts: { [red.id]: 'A padauk board, bright red' } }, general)
  const queue = (await http(O.cookie, 'GET', `${base}/held`)).json.held
  check('held for its alt text: the moderator sees the alt text with it', [true, ['A padauk board, bright red']], [!!heldAlt.held, queue.find((h) => h.id === heldAlt.held?.id)?.alts])
  await http(O.cookie, 'DELETE', `${base}/filters/${holds.id}`)
  // Let through and reported: the report holds the alt text
  const reports = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Report wenge', words: ['wenge'], action: 'report' })).json.filter
  const dark = await upload(A, general, await picture('jpeg', 120, 90, 24), 'dark.jpg', 'image/jpeg')
  const reported = await send(as, { content: 'Dark wood', attachmentIds: [dark.id], alts: { [dark.id]: 'A wenge drawer front' } }, general)
  await sleep(200)
  const [report] = await query(`select snapshot::text as s from reports where message_id = $1`, [reported.messageId])
  check('reported for its alt text: posted, and the report holds the alt text', [true, true], [reported.success, !!report?.s.includes('A wenge drawer front')])
  await http(O.cookie, 'DELETE', `${base}/filters/${reports.id}`)

  // A forward carries its pictures' alt text: the server's filters read it there too
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: B.id })).json.channelId
  await emit(as, 'channel:join', { channelId: dm })
  const dmPic = await upload(A, dm, await picture('jpeg', 120, 90, 26), 'dm.jpg', 'image/jpeg')
  const dmSent = await send(as, { content: '', attachmentIds: [dmPic.id], alts: { [dmPic.id]: 'An ebony offcut' } }, dm)
  const ebony = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'No ebony', words: ['ebony'] })).json.filter
  const fwd = await http(A.cookie, 'POST', `/api/messages/${dmSent.messageId}/forward`, { to: [general] })
  check('a forward whose alt text has a word the server blocks is refused there', [true, 'WORD_FILTER'], [dmSent.success, fwd.json?.results?.[0]?.code])
  await http(O.cookie, 'PUT', `${base}/filters/${ebony.id}`, { name: 'No ebony', words: ['ebony'], action: 'hold' })
  const fwdHeld = await http(A.cookie, 'POST', `/api/messages/${dmSent.messageId}/forward`, { to: [general] })
  check('…and where the filter would hold it: a forward can’t wait, so it’s refused', [true, false], [!!fwdHeld.json?.results?.[0]?.code, !!fwdHeld.json?.results?.[0]?.messageId])
  await http(O.cookie, 'DELETE', `${base}/filters/${ebony.id}`)

  // ------------------------------------------------------------ Sensitive counts pictures
  const pdfOnly = await upload(A, general, Buffer.from('%PDF-1.4 only'), 'only.pdf', 'application/pdf')
  const notSensitive = await send(as, { content: 'Just a PDF', attachmentIds: [pdfOnly.id], sensitive: true }, general)
  check('a message of other files alone isn’t marked Sensitive', false, (await query(`select sensitive from messages where id = $1`, [notSensitive.messageId]))[0].sensitive)

  // ------------------------------------------------------------ who can't see a gallery's posts, or their pictures
  const xs = await connect(X)
  sockets.push(xs)
  const heardByX = []
  xs.on('message:files', (e) => heardByX.push(e))
  await emit(xs, 'channel:join', { channelId: gallery })
  check('an outsider gets nothing: the posts and a cover', [404, 404], [(await http(X.cookie, 'GET', `${g}/posts?state=all`)).status, (await fetch(`${BASE}${row(p1).cover.url}`, { headers: { cookie: X.cookie, origin: ORIGIN } })).status])
  await http(A.cookie, 'PATCH', `/api/attachments/${bowl.id}`, { altText: 'Heard by members only' })
  await http(M.cookie, 'PUT', `${g}/messages/${p1}/sensitive`, { sensitive: true })
  await sleep(300)
  check('message:files reaches no one outside the channel', 0, heardByX.length)
  const hidden = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'private-work', type: 'forum', forumLayout: 'gallery', isPrivate: true })).json.channel
  const hp = await upload(O, hidden.id, await picture('jpeg', 120, 90, 25), 'hidden.jpg', 'image/jpeg')
  const os2 = await connect(O); sockets.push(os2); await emit(os2, 'channel:join', { channelId: hidden.id })
  const hpost = await send(os2, { attachmentIds: [hp.id] }, hidden.id)
  const hrow = (await http(O.cookie, 'GET', `${base}/channels/${hidden.id}/posts?state=all`)).json.posts.find((x) => x.id === hpost.messageId)
  check('a private gallery: a member not let in gets nothing, the posts or a cover', [404, 404], [(await http(B.cookie, 'GET', `${base}/channels/${hidden.id}/posts?state=all`)).status, (await fetch(`${BASE}${hrow.cover.url}`, { headers: { cookie: B.cookie, origin: ORIGIN } })).status])
  await http(O.cookie, 'PATCH', g, { ageRestricted: true })
  await query(`update "user" set adult = null where id = $1`, [B.id])
  check('an age-restricted gallery, before someone has said they’re 18: nothing, the posts or a cover', [404, 404], [(await http(B.cookie, 'GET', `${g}/posts?state=all`)).status, (await fetch(`${BASE}${row(p1).cover.url}`, { headers: { cookie: B.cookie, origin: ORIGIN } })).status])
  await http(O.cookie, 'PATCH', g, { ageRestricted: false })

  // ------------------------------------------------------------ an archive round trip: layout, view, Sensitive, alt text, '' titles, picture order
  await http(O.cookie, 'PATCH', g, { forumGalleryView: 'large' })
  const ordered = await (async () => { const a = await upload(B, gallery, await picture('jpeg', 90, 60, 31), 'second.jpg', 'image/jpeg'); const b = await upload(B, gallery, await picture('jpeg', 60, 90, 32), 'first.jpg', 'image/jpeg'); return [b, a] })()
  await send(bs, { attachmentIds: ordered.map((a) => a.id), alts: { [ordered[0].id]: 'Put first, uploaded second' }, sensitive: true })
  const exp = `${base}/export`
  await http(O.cookie, 'POST', exp, { includeFiles: true })
  let job
  for (let i = 0; i < 100; i++) { job = (await http(O.cookie, 'GET', exp)).json.export; if (job?.status !== 'working') break; await sleep(300) }
  const zip = new Uint8Array(await (await fetch(`${BASE}${exp}/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  const entries = unzipSync(zip)
  const manifest = JSON.parse(new TextDecoder().decode(entries['archive.json']))
  check('an archive is version 4 (0.9.21: the banner)', 4, manifest.version)
  const form = new FormData()
  form.append('file', new Blob([zip], { type: 'application/zip' }), 'archive.zip')
  // Imported by an Admin with a server slot to spare (importing takes Import servers)
  await setRank(M.id, 'admin')
  M.cookie = (await signIn(M.email)).cookie
  const up = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: M.cookie, origin: ORIGIN } })).json()
  await http(M.cookie, 'POST', `/api/server-imports/${up.import?.id}/start`, { confirm: true })
  let imp
  for (let i = 0; i < 150; i++) { imp = (await http(M.cookie, 'GET', '/api/server-imports')).json.import; if (imp?.status !== 'working') break; await sleep(300) }
  if (imp?.serverId) imported.push(imp.serverId)
  const [copy] = await query(`select id, forum_layout, forum_gallery_view from channels where server_id = $1 and name = 'show-your-work'`, [imp?.serverId])
  check('…imported: the gallery keeps its layout and view', ['gallery', 'large'], [copy?.forum_layout, copy?.forum_gallery_view])
  const copied = await query(`select m.id, m.sensitive, fp.title, (select json_agg(json_build_object('alt', a.alt_text, 'name', a.filename) order by a.created_at, a.id) from attachments a where a.message_id = m.id) as files
    from messages m join forum_posts fp on fp.message_id = m.id where m.channel_id = $1 order by m.created_at`, [copy?.id])
  const last = copied[copied.length - 1]
  check('…its last post: no title, Sensitive, and its pictures in their order with their alt text', ['', true, ['first.webp', 'second.webp'], 'Put first, uploaded second'],
    [last?.title, last?.sensitive, last?.files?.map((f) => f.name), last?.files?.[0]?.alt])
  check('…an untitled post stays untitled, and alt text comes along', [true, true], [copied.some((c) => c.title === '' && c.files?.length === 1), copied.some((c) => c.files?.some((f) => f.alt === 'Heard by members only'))])

  // ------------------------------------------------------------ the person's setting: off until they turn it on
  const me = async (who) => (await http(who.cookie, 'GET', '/api/auth/get-session')).json?.user
  check('“Always show sensitive pictures” is off to start', false, (await me(A))?.showSensitive)
  check('…and theirs to turn on', [200, true], await http(A.cookie, 'POST', '/api/auth/update-user', { showSensitive: true }).then(async (r) => [r.status, (await me(A))?.showSensitive]))
  check('…it isn’t in anyone’s public profile', false, 'showSensitive' in ((await http(B.cookie, 'GET', `/api/users/${A.id}`)).json?.user ?? {}))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const id of imported) await http(M.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of [O, M, T, A, B, X]) await deleteAccount(u)
}
await finish()
