// 0.10.2: a posted message's pictures in a new order (PUT /api/attachments/order { messageId, attachmentIds }). Its
// author's alone, as an edit is (a moderator's no more than another member's); every one of its files once, or nothing
// changes; never an encrypted conversation's. Everyone looking at it hears the new order (message:files) and a
// gallery's list its post's (forum:post); the thread, the gallery's cover, Media, a forward and the server's archive all
// read it. Two tabs sending fifty orders at once leave one of them, never a mix. Counted with edits: slow mode's three
// a message, and (where RATE_LIMITS is on) 30 a minute.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, setRank, sleep, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const need = createRequire(`${REPO}/apps/server/package.json`)
const sharp = need('sharp')
const redis = new (need('ioredis'))(envVar('REDIS_URL'))
const P = 'it-attorder'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Order Owner'), A = await signUp(P, 'a', 'Order Ada'), B = await signUp(P, 'b', 'Order Ben')
const M = await signUp(P, 'mod', 'Order Moe'), C = await signUp(P, 'c', 'Order Cal'), X = await signUp(P, 'x', 'Order Outsider')
const sockets = []
let serverId, admin = false

async function upload(user, channelId, bytes, name, type = 'image/png') {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return (await res.json().catch(() => null))?.attachment
}
const picture = (seed) => sharp({ create: { width: 40 + seed, height: 30 + seed, channels: 3, background: { r: (seed * 53) % 256, g: (seed * 97) % 256, b: (seed * 31) % 256 } } }).png().toBuffer()
const pictures = async (user, channelId, n, from) => { const out = []; for (let i = 0; i < n; i++) out.push(await upload(user, channelId, await picture(from + i), `pic-${from + i}.png`)); return out }
const order = (who, messageId, attachmentIds) => http(who.cookie, 'PUT', '/api/attachments/order', { messageId, attachmentIds })
/** The message's files as every reader reads them: by created_at, then id */
const stored = async (messageId) => (await query(`select id from attachments where message_id = $1 order by created_at, id`, [messageId])).map((r) => r.id)
const ids = (list) => (list ?? []).map((a) => a.id)
/** The next event on a socket that `match` takes, with how long it took from `since`, or null after `ms` */
const next = (s, event, match, since, ms = 3000) => new Promise((resolve) => {
  const on = (e) => { if (match(e)) { clearTimeout(timer); s.off(event, on); resolve({ e, ms: Date.now() - since }) } }
  const timer = setTimeout(() => { s.off(event, on); resolve(null) }, ms)
  s.on(event, on)
})
const shuffled = (list, seed) => { const a = [...list]; let s = seed; for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]] } return a }

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Order Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, A, B, M, C)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  // Manage messages and Manage threads, both
  const modRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Tidy', permissions: String((1n << 3n) | (1n << 29n)) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${modRole.id}/members/${M.id}`)
  const gallery = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'shop-photos', type: 'forum', forumLayout: 'gallery' })).json.channel.id
  const g = `${base}/channels/${gallery}`, ch = `${base}/channels/${general}`
  const as = await connect(A), bs = await connect(B), cs = await connect(C)
  sockets.push(as, bs, cs)
  for (const s of sockets) { await emit(s, 'channel:join', { channelId: gallery }); await emit(s, 'channel:join', { channelId: general }) }
  const send = (s, body, channelId = gallery) => emit(s, 'message:send', { channelId, nonce: crypto.randomUUID(), content: '', ...body })

  // ------------------------------------------------------------ sending keeps the composer's order (as before)
  const q = await pictures(A, general, 3, 1)
  const sentAs = [q[2].id, q[0].id, q[1].id]
  const chat = await send(as, { content: 'Three in chat', attachmentIds: sentAs }, general)
  check('a message keeps the order its files were sent in, not their upload order', sentAs, await stored(chat.messageId))

  // ------------------------------------------------------------ the author rearranges a gallery post's three pictures
  const p = await pictures(A, gallery, 3, 10)
  const post = await send(as, { title: 'Three chairs', content: 'Front, side, back.', attachmentIds: ids(p) })
  check('a gallery post with three pictures', true, post.success)
  const wanted = [p[2].id, p[0].id, p[1].id]
  const t0 = Date.now()
  const heard = [next(bs, 'message:files', (e) => e.id === post.messageId, t0), next(cs, 'message:files', (e) => e.id === post.messageId, t0), next(cs, 'forum:post', (e) => e.postId === post.messageId && e.kind === 'updated', t0)]
  const done = await order(A, post.messageId, wanted)
  check('its author puts them in a new order: 200, with the files in it', [200, wanted], [done.status, ids(done.json?.attachments)])
  const [hb, hc, fc] = await Promise.all(heard)
  check('two other members hear message:files with the new order within a second', [wanted, wanted, true, true], [ids(hb?.e.attachments), ids(hc?.e.attachments), (hb?.ms ?? 9e9) <= 1000, (hc?.ms ?? 9e9) <= 1000])
  console.log(`  (heard after ${hb?.ms} and ${hc?.ms} ms; forum:post after ${fc?.ms} ms)`)
  check('…and a gallery watcher hears forum:post updated', [gallery, true], [fc?.e.channelId, (fc?.ms ?? 9e9) <= 1000])
  check('the stored order is the new one', wanted, await stored(post.messageId))
  const thread = (await http(B.cookie, 'GET', `${g}/messages/${post.messageId}/thread`)).json
  check('the thread reads it', wanted, ids(thread?.parent?.attachments))
  const card = (await http(B.cookie, 'GET', `${g}/posts`)).json.posts.find((x) => x.id === post.messageId)
  check('the gallery’s card: its cover is the new first, its pictures in the new order', [p[2].id, wanted], [card?.cover?.id, ids(card?.shown)])
  const media = (await http(B.cookie, 'GET', `${base}/media?channelId=${gallery}`)).json.items.filter((i) => i.message.id === post.messageId)
  check('Media: the post’s pictures in the new order, each with its new place', [wanted, [0, 1, 2], [3, 3, 3]], [media.map((i) => i.attachment.id), media.map((i) => i.index), media.map((i) => i.pictures)])
  const names = async (messageId) => (await query(`select filename from attachments where message_id = $1 order by created_at, id`, [messageId])).map((r) => r.filename)
  const fwd = await http(A.cookie, 'POST', `/api/messages/${post.messageId}/forward`, { to: [general] })
  const fwdId = fwd.json?.results?.[0]?.messageId
  check('a forward made afterwards carries them in the new order', [200, true, await names(post.messageId)], [fwd.status, !!fwdId, fwdId ? await names(fwdId) : null])
  check('…no “(edited)” mark: its words are as they were', null, (await query(`select edited_at from messages where id = $1`, [post.messageId]))[0].edited_at)

  // ------------------------------------------------------------ the same order again: nothing written, nobody told
  const quiet = next(bs, 'message:files', (e) => e.id === post.messageId, Date.now(), 700)
  const before = await query(`select id, created_at from attachments where message_id = $1 order by id`, [post.messageId])
  const same = await order(A, post.messageId, wanted)
  check('the order it already has: 200, nothing rewritten, no event', [200, wanted, true, null], [same.status, ids(same.json?.attachments), JSON.stringify(before) === JSON.stringify(await query(`select id, created_at from attachments where message_id = $1 order by id`, [post.messageId])), await quiet])

  // ------------------------------------------------------------ refused, nothing changed
  const unchanged = async (name, expected, res, code) => {
    check(name, [expected, ...(code ? [code] : []), wanted], [res.status, ...(code ? [res.json?.code] : []), await stored(post.messageId)])
  }
  const swapped = [p[0].id, p[1].id, p[2].id]
  await unchanged('another member: 403', 403, await order(B, post.messageId, swapped))
  await unchanged('a member with Manage messages and Manage threads: 403 (nobody rearranges anyone else’s)', 403, await order(M, post.messageId, swapped))
  await unchanged('the server’s owner: 403', 403, await order(O, post.messageId, swapped))
  await unchanged('someone outside the server: 404', 404, await order(X, post.messageId, swapped))
  await unchanged('a list missing one: 400', 400, await order(A, post.messageId, [p[0].id, p[1].id]), 'NOT_ITS_FILES')
  await unchanged('a list with an extra: 400', 400, await order(A, post.messageId, [...swapped, q[0].id]), 'NOT_ITS_FILES')
  await unchanged('a list naming one twice: 400', 400, await order(A, post.messageId, [p[0].id, p[1].id, p[1].id]), 'NOT_ITS_FILES')
  await unchanged('a list with another message’s file in one’s place: 400', 400, await order(A, post.messageId, [p[0].id, p[1].id, q[0].id]), 'NOT_ITS_FILES')
  const loose = await upload(A, gallery, await picture(40), 'loose.png')
  await unchanged('…or an upload not sent yet: 400', 400, await order(A, post.messageId, [p[0].id, p[1].id, loose.id]), 'NOT_ITS_FILES')
  await unchanged('an empty list, or one that isn’t ids: 400', 400, await order(A, post.messageId, []))
  await unchanged('…ids that aren’t ids: 400', 400, await order(A, post.messageId, ['nope', 'no']))
  check('a message that isn’t there: 404', 404, (await order(A, crypto.randomUUID(), swapped)).status)
  const gone = await pictures(A, general, 2, 50)
  const doomed = await send(as, { content: 'Going away', attachmentIds: ids(gone) }, general)
  await http(A.cookie, 'DELETE', `${ch}/messages/${doomed.messageId}`)
  check('a deleted message: 404', 404, (await order(A, doomed.messageId, [gone[1].id, gone[0].id])).status)

  // Timed out: reading only
  await http(O.cookie, 'POST', `${base}/members/${A.id}/timeout`, { minutes: 10, reason: 'Testing.' })
  await unchanged('a timed-out author: 403', 403, await order(A, post.messageId, swapped), 'TIMED_OUT')
  await http(O.cookie, 'DELETE', `${base}/members/${A.id}/timeout`)
  // Posting paused by an instance Admin
  await setRank(O.id, 'admin')
  admin = true
  const paused = await http(O.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'posting', value: { paused: true }, reason: 'A quiet afternoon' })
  check('(posting paused)', 200, paused.status)
  await unchanged('an author while posting is paused: 403', 403, await order(A, post.messageId, swapped), 'PAUSED')
  await http(O.cookie, 'DELETE', `/api/instance/locks/posting?serverId=${serverId}`)
  await setRank(O.id, 'host')
  admin = false

  // ------------------------------------------------------------ a picture removed to make room keeps its place
  const r = await pictures(A, general, 3, 60)
  const roomy = await send(as, { content: 'One gets removed', attachmentIds: ids(r) }, general)
  await query(`update attachments set removed_at = now(), removed_reason = 'room' where id = $1`, [r[1].id])
  check('one removed to make room is still one of its files: leaving it out is 400', [400, ids(r)], [(await order(A, roomy.messageId, [r[2].id, r[0].id])).status, await stored(roomy.messageId)])
  const moved = await order(A, roomy.messageId, [r[2].id, r[1].id, r[0].id])
  check('…and it can be moved with the rest, still saying it was removed', [200, [r[2].id, r[1].id, r[0].id], 'room'], [moved.status, ids(moved.json?.attachments), moved.json?.attachments?.[1]?.removed?.reason])

  // ------------------------------------------------------------ a picture's alt text and the order in one save
  const altThen = await order(A, post.messageId, swapped)
  const alt = await http(A.cookie, 'PATCH', `/api/attachments/${p[1].id}`, { altText: 'The side of a chair.' })
  const afterBoth = (await http(B.cookie, 'GET', `${g}/messages/${post.messageId}/thread`)).json?.parent?.attachments
  check('order then alt text, as Save sends them: both stick', [200, 200, swapped, 'The side of a chair.'], [altThen.status, alt.status, ids(afterBoth), afterBoth?.[1]?.altText])

  // ------------------------------------------------------------ a video still being prepared
  await redis.set('slandr:test:video-lane', 'hold', 'EX', 120)
  const clip = await upload(A, gallery, readFileSync(new URL('./fixtures/video/clip.webm', import.meta.url)), 'turning.webm', 'video/webm')
  if (clip?.state === 'preparing') {
    const v = await pictures(A, gallery, 2, 70)
    const vpost = await send(as, { title: 'Turning', attachmentIds: [v[0].id, clip.id, v[1].id] })
    const vOrder = [clip.id, v[1].id, v[0].id]
    const vr = await order(A, vpost.messageId, vOrder)
    check('a post with a video still being prepared: it holds a place and can be moved', [200, vOrder, 'preparing'], [vr.status, ids(vr.json?.attachments), vr.json?.attachments?.[0]?.state])
    const ready = next(cs, 'message:files', (e) => e.id === vpost.messageId && e.attachments.some((a) => a.id === clip.id && a.video), Date.now(), 60_000)
    await redis.del('slandr:test:video-lane')
    const got = await ready
    const vcard = (await http(B.cookie, 'GET', `${g}/posts`)).json.posts.find((x) => x.id === vpost.messageId)
    check('…once ready it is still first: the card’s cover is the video', [true, vOrder, clip.id, true], [!!got, ids(got?.e.attachments), vcard?.cover?.id, !!vcard?.cover?.video])
  } else console.log('  SKIP  a video still being prepared (no ffmpeg, or VIDEO_TEST_ENDPOINTS off)')
  await redis.del('slandr:test:video-lane')

  // ------------------------------------------------------------ a direct message: a plain one reorders, an encrypted conversation's doesn't
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: B.id })).json?.channelId
  await emit(as, 'channel:join', { channelId: dm })
  const d = await pictures(A, dm, 2, 80)
  const dmMsg = await send(as, { content: 'Two for you', attachmentIds: ids(d) }, dm)
  check('a plain direct message: its author reorders it', [200, [d[1].id, d[0].id]], await order(A, dmMsg.messageId, [d[1].id, d[0].id]).then((x) => [x.status, ids(x.json?.attachments)]))
  check('…the other person can’t', [403, [d[1].id, d[0].id]], [(await order(B, dmMsg.messageId, [d[0].id, d[1].id])).status, await stored(dmMsg.messageId)])
  check('…nor someone not in it', 404, (await order(C, dmMsg.messageId, [d[0].id, d[1].id])).status)
  // (a fixture: the conversation turned encrypted, and then one of its files sealed, as a device would send it)
  await query(`update channels set encryption = 'on' where id = $1`, [dm])
  const enc = await order(A, dmMsg.messageId, [d[0].id, d[1].id])
  check('an encrypted conversation’s message: 400, nothing changed', [400, 'ENCRYPTED', [d[1].id, d[0].id]], [enc.status, enc.json?.code, await stored(dmMsg.messageId)])
  await query(`update channels set encryption = 'off' where id = $1`, [dm])
  await query(`update attachments set encrypted = true where id = $1`, [d[0].id])
  const sealed = await order(A, dmMsg.messageId, [d[0].id, d[1].id])
  check('…a message with a sealed file: 400, nothing changed', [400, 'ENCRYPTED', [d[1].id, d[0].id]], [sealed.status, sealed.json?.code, await stored(dmMsg.messageId)])
  await query(`update attachments set encrypted = false where id = $1`, [d[0].id])

  // ------------------------------------------------------------ slow mode: a new order is one of the message's three edits
  const slow = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'slow-one', type: 'text' })).json.channel.id
  await emit(as, 'channel:join', { channelId: slow })
  const sp = await pictures(A, slow, 2, 90)
  const slowMsg = await send(as, { content: 'Slowly', attachmentIds: ids(sp) }, slow)
  await http(O.cookie, 'PATCH', `${base}/channels/${slow}`, { slowModeSeconds: 30 })
  const turns = []
  for (const list of [[sp[1].id, sp[0].id], [sp[0].id, sp[1].id], [sp[1].id, sp[0].id]]) turns.push((await order(A, slowMsg.messageId, list)).status)
  const fourth = await order(A, slowMsg.messageId, [sp[0].id, sp[1].id])
  const words = await http(A.cookie, 'PATCH', `${base}/channels/${slow}/messages/${slowMsg.messageId}`, { content: 'Slowly, then' })
  check('in slow mode three new orders go, a fourth waits, and so does an edit of its words', [[200, 200, 200], 403, 'SLOW_MODE', 403], [turns, fourth.status, fourth.json?.code, words.status])
  check('…the order it already has waits too, saying so (Edit sends no order when the order is unchanged)', [403, 'SLOW_MODE', true], await order(A, slowMsg.messageId, [sp[1].id, sp[0].id]).then((x) => [x.status, x.json?.code, x.json?.limit?.edit]))
  await http(O.cookie, 'PATCH', `${base}/channels/${slow}`, { slowModeSeconds: 0 })

  // ------------------------------------------------------------ two tabs, fifty orders at once: one of them, never a mix
  const six = await pictures(A, general, 6, 100)
  const race = await send(as, { content: 'Six at once', attachmentIds: ids(six) }, general)
  const tab2 = await signIn(A.email)
  const tries = Array.from({ length: 50 }, (_, i) => shuffled(ids(six), i + 7))
  await redis.del(`limit:edit:${A.id}`)
  const answers = await Promise.all(tries.map((list, i) => http(i % 2 ? tab2.cookie : A.cookie, 'PUT', '/api/attachments/order', { messageId: race.messageId, attachmentIds: list })))
  const accepted = tries.filter((_, i) => answers[i].status === 200).map((l) => l.join())
  const finalRows = await query(`select id, extract(epoch from created_at - min(created_at) over ()) * 1000 as ms from attachments where message_id = $1 order by created_at, id`, [race.messageId])
  const final = finalRows.map((x) => x.id)
  const statuses = [...new Set(answers.map((x) => x.status))].sort()
  console.log(`  (fifty at once: ${accepted.length} answered 200; statuses ${statuses.join(', ')})`)
  check('fifty orders at once from two tabs: every answer 200 or 429, none failed', true, answers.every((x) => x.status === 200 || x.status === 429))
  check('…the order left is one of those taken, every file once, a millisecond apart', [true, 6, [0, 1, 2, 3, 4, 5]], [accepted.includes(final.join()), new Set(final).size, finalRows.map((x) => Math.round(Number(x.ms)))])
  await redis.del(`limit:edit:${A.id}`)

  // ------------------------------------------------------------ the limit: 30 a minute, counted with edits (only where RATE_LIMITS is on)
  await redis.set(`limit:edit:${A.id}`, 30, 'EX', 60)
  const probe = await order(A, race.messageId, final)
  await redis.del(`limit:edit:${A.id}`)
  if (probe.status !== 429) console.log('  (rate limits are off on this server: the 30-a-minute checks are skipped)')
  else {
    const flips = []
    for (let i = 0; i < 30; i++) flips.push((await order(i % 2 ? tab2 : A, race.messageId, i % 2 ? ids(six) : [...ids(six)].reverse())).status)
    const thirtyFirst = await order(A, race.messageId, [...ids(six)].reverse())
    check('30 new orders in a minute go (from two tabs), the 31st is 429', [true, 429], [flips.every((x) => x === 200), thirtyFirst.status])
    check('…from the other tab too, and an edit of words shares the limit', [429, 429], [(await order(tab2, race.messageId, ids(six))).status, (await http(A.cookie, 'PATCH', `${ch}/messages/${race.messageId}`, { content: 'Six, edited' })).status])
    const bMsg = await send(bs, { content: 'Ben’s two', attachmentIds: ids(await pictures(B, general, 2, 120)) }, general)
    const bIds = await stored(bMsg.messageId)
    check('…another account has its own', 200, (await order(B, bMsg.messageId, [bIds[1], bIds[0]])).status)
    await redis.del(`limit:edit:${A.id}`, `limit:edit:${B.id}`)
  }

  // ------------------------------------------------------------ the server's archive keeps the new order
  const exp = await http(O.cookie, 'POST', `${base}/export`, { includeFiles: false })
  let job = exp.json?.export
  for (let i = 0; i < 100 && job?.status === 'working'; i++) { await sleep(300); job = (await http(O.cookie, 'GET', `${base}/export`)).json.export }
  const zip = unzipSync(new Uint8Array(await (await fetch(`${BASE}${base}/export/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer()))
  const lines = strFromU8(zip[`channels/${gallery}.jsonl`]).trim().split('\n').map((l) => JSON.parse(l))
  const archived = lines.find((m) => m.content === 'Front, side, back.')
  check('the server’s archive lists the post’s files in its new order', [202, 'ready', await names(post.messageId)], [exp.status, job?.status, archived?.files?.map((f) => f.name)])
} finally {
  for (const s of sockets) s.disconnect()
  await redis.del('slandr:test:video-lane', `limit:edit:${A.id}`, `limit:edit:${B.id}`).catch(() => {})
  await redis.quit()
  if (admin) await setRank(O.id, 'host')
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, A, B, M, C, X]) await deleteAccount(u)
}
await finish()
