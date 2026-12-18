// 0.9.18, part eight: the Media view. Every picture in a server's channels
// someone can read, newest first, a page at a time: never a channel they can't
// read (private, a person's or a role's override, a category's denial), never
// a deleted or held message's, a page's file, a file removed to make room, an
// age-restricted channel's before its question is answered, or anything
// sealed; a conversation's pictures are in no server's. Filters by channel and
// person, the cursor, the count, a gallery post's and a thread reply's, and
// each person's view (masonry or grid).
import { createRequire } from 'node:module'
import { strFromU8, unzipSync } from 'fflate'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-mediaview' // (0.10.0, K3: its own, so media's cleanup of it-media-… leaves its accounts alone)
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Media Owner'), Mo = await signUp(P, 'mod', 'Media Mod'), Ad = await signUp(P, 'admin', 'Media Admin'), D = await signUp(P, 'chanmod', 'Media Keeper')
const A = await signUp(P, 'a', 'Media Mara'), B = await signUp(P, 'b', 'Media Theo'), C = await signUp(P, 'c', 'Media Priya'), X = await signUp(P, 'x', 'Media Outsider')
const sockets = []
let serverId, otherId

async function upload(user, channelId, bytes, name = 'p.jpg', type = 'image/jpeg') {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return (await res.json().catch(() => null))?.attachment
}
const picture = (w = 60, h = 40, seed = 1) => sharp({ create: { width: w, height: h, channels: 3, background: { r: (seed * 53) % 255, g: (seed * 97) % 255, b: (seed * 31) % 255 } } }).jpeg().toBuffer()
const bits = (n) => String(n)
const VIEW = 1n << 0n, READ = 1n << 2n

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Media Workshop' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, Mo, A, B, C)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.name === '@everyone')
  const mods = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Mods', permissions: bits((1n << 3n) | (1n << 4n) | VIEW | (1n << 1n) | READ) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${mods.id}/members/${Mo.id}`)
  const quiet = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Quiet' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${quiet.id}/members/${C.id}`)

  const make = async (name, body = {}) => (await http(O.cookie, 'POST', `${base}/channels`, { name, ...body })).json.channel
  const backroom = await make('backroom') // made private, for the Mods
  const lounge = await make('lounge') // a person's override shuts C out
  const loud = await make('loud') // a role's override shuts the Quiet out
  const noHistory = await make('no-history') // C sees it but can't read back
  const adults = await make('after-hours') // 18 and over
  const staff = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'Staff', type: 'category' })).json.channel
  const staffRoom = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'staff-room', parentId: staff.id })).json.channel
  const gallery = await make('show-your-work', { type: 'forum', forumLayout: 'gallery' })
  const pagesCh = await make('handbook', { type: 'pages' })

  const os = await connect(O), ms = await connect(Mo), as = await connect(A), bs = await connect(B), cs = await connect(C)
  sockets.push(os, ms, as, bs, cs)
  const send = (s, channelId, body) => emit(s, 'message:send', { channelId, nonce: crypto.randomUUID(), ...body })
  const post = async (user, s, channelId, n = 1, body = {}, seed = 1) => {
    const ids = []
    for (let i = 0; i < n; i++) ids.push((await upload(user, channelId, await picture(60 + i * 10, 40, seed + i))).id)
    const r = await send(s, channelId, { content: body.content ?? '', attachmentIds: ids, ...body })
    return { ...r, ids }
  }

  // ------------------------------------------------------------ an empty server
  const media = (who, qs = '') => http(who.cookie, 'GET', `${base}/media${qs}`)
  let r = await media(A)
  check('a server with no pictures: none, and a count of none', [200, [], false, 0], [r.status, r.json.items, r.json.hasMore, r.json.total])
  check('someone outside the server gets nothing', 404, (await media(X)).status)

  // ------------------------------------------------------------ pictures everywhere
  const g1 = await post(A, as, general, 2, { content: 'New sled’s done. Front and back:', alts: {} }, 1)
  check('a message with two pictures in #general', true, g1.success)
  const textOnly = await send(as, general, { content: 'Words alone' })
  const pdf = await upload(B, general, Buffer.from('%PDF-1.4 cut list'), 'cut-list.pdf', 'application/pdf')
  await send(bs, general, { content: 'A file that isn’t a picture', attachmentIds: [pdf.id] })
  const reply = await post(B, bs, general, 1, { content: 'From the side', parentId: g1.messageId }, 10)
  check('a reply in its thread, with a picture', true, reply.success)
  const bowl = await post(A, as, gallery.id, 1, { title: 'Walnut bowl, first try', content: 'Green walnut from the yard tree.\nFinished last night.' }, 20)
  check('a gallery post', true, bowl.success)
  await send(bs, gallery.id, { content: 'Lovely grain', parentId: bowl.messageId })
  await send(cs, gallery.id, { content: 'Agreed', parentId: bowl.messageId })

  // the shut channels, each with a picture
  await http(O.cookie, 'PATCH', `${base}/channels/${backroom.id}`, { isPrivate: true })
  await http(O.cookie, 'PUT', `${base}/channels/${backroom.id}/access`, { kind: 'role', subjectId: mods.id })
  for (const ch of [lounge, loud, noHistory, adults, staffRoom]) await emit(os, 'channel:join', { channelId: ch.id })
  await emit(os, 'channel:join', { channelId: backroom.id })
  const inBack = await post(O, os, backroom.id, 1, { content: 'mods only' }, 30)
  const inLounge = await post(O, os, lounge.id, 1, {}, 31)
  const inLoud = await post(O, os, loud.id, 1, {}, 32)
  const inNoHistory = await post(O, os, noHistory.id, 1, {}, 33)
  const inStaff = await post(O, os, staffRoom.id, 1, {}, 34)
  check('pictures posted in every channel', [true, true, true, true, true], [inBack.success, inLounge.success, inLoud.success, inNoHistory.success, inStaff.success])
  const put = (ch, kind, id, allow, deny) => http(O.cookie, 'PUT', `${base}/channels/${ch}/permissions/${kind}/${id}`, { allow: bits(allow), deny: bits(deny) })
  check('a person’s override, a role’s, a read-back denial and a category’s', [200, 200, 200, 200],
    [(await put(lounge.id, 'user', C.id, 0n, VIEW)).status, (await put(loud.id, 'role', quiet.id, 0n, VIEW)).status, (await put(noHistory.id, 'user', C.id, 0n, READ)).status, (await put(staff.id, 'role', everyone.id, 0n, VIEW)).status])
  await http(O.cookie, 'PATCH', `${base}/channels/${adults.id}`, { ageRestricted: true })
  await http(O.cookie, 'PUT', '/api/users/me/adult', { adult: true })
  await http(B.cookie, 'PUT', '/api/users/me/adult', { adult: true })
  await emit(os, 'channel:join', { channelId: adults.id })
  const inAdults = await post(O, os, adults.id, 1, {}, 35)
  check('…and in the 18-and-over channel, by someone who said they’re 18 or older', true, inAdults.success)

  const ids = async (who, qs = '') => (await media(who, qs)).json.items.map((i) => i.attachment.id)
  const shut = [inBack.ids[0], inLounge.ids[0], inLoud.ids[0], inNoHistory.ids[0], inStaff.ids[0], inAdults.ids[0]]
  const seen = async (who) => { const mine = await ids(who); return shut.map((id) => mine.includes(id)) }
  // backroom, lounge, loud, no-history, staff-room, after-hours
  check('the Master sees every picture', [true, true, true, true, true, true], await seen(O))
  check('a Mod: the private channel is theirs, the staff room isn’t, and they haven’t answered the age question', [true, true, true, true, false, false], await seen(Mo))
  check('C: no private channel, no override’s, no read-back, no staff room, no question answered', [false, false, false, false, false, false], await seen(C))
  check('B, who said they’re 18: the age-restricted channel’s', [false, true, true, true, false, true], await seen(B))
  check('a filter for a channel they can’t read finds nothing, and isn’t an error', [200, [], 0], await media(C, `?channelId=${backroom.id}`).then((x) => [x.status, x.json.items, x.json.total]))
  check('…nor a channel of another server', [200, 0], await media(A, `?channelId=${crypto.randomUUID()}`).then((x) => [x.status, x.json.total]))

  // ------------------------------------------------------------ what a picture is
  // (A reads the lounge, loud and no-history too: the Master's pictures there are newer than these)
  r = await media(A)
  const items = r.json.items
  const byId = (id) => items.find((i) => i.attachment.id === id)
  check('newest first; a message’s pictures in the order they were attached', [bowl.ids[0], reply.ids[0], g1.ids[0], g1.ids[1]], items.map((i) => i.attachment.id).slice(-4))
  check('…and every one they can read, newest first', [inNoHistory.ids[0], inLoud.ids[0], inLounge.ids[0], bowl.ids[0], reply.ids[0], g1.ids[0], g1.ids[1]], items.map((i) => i.attachment.id))
  check('only pictures: no file, no message without one', [false, false], [items.some((i) => i.attachment.id === pdf.id), items.some((i) => i.message.id === textOnly.messageId)])
  check('the count is pictures, not messages', 7, r.json.total)
  check('an item is its picture, where it is among its message’s and how many it has, and the message', ['attachment', 'index', 'message', 'pictures'], Object.keys(items[0]).sort())
  check('…a picture is the fields a message’s are', ['altText', 'bytes', 'contentType', 'filename', 'height', 'id', 'image', 'previewUrl', 'url', 'width'], Object.keys(items[0].attachment).sort())
  check('…the message: who, where, when, its words, reactions and mentions', ['author', 'authorId', 'channelId', 'channelName', 'content', 'createdAt', 'editedAt', 'id', 'importedAuthor', 'mentions', 'parentId', 'reactions', 'sensitive'], Object.keys(byId(g1.ids[0]).message).sort())
  check('…and its author, the public fields alone (as a message’s, a demo account’s mark among them, 0.9.19)', ['deactivated', 'demo', 'id', 'image', 'name'], Object.keys(byId(g1.ids[0]).message.author).filter((k) => k !== 'bot').sort())
  check('a gallery post’s picture carries the post: title, first line and replies', [{ title: 'Walnut bowl, first try', firstLine: 'Green walnut from the yard tree.', replies: 2 }, 'show-your-work'], [byId(bowl.ids[0]).message.post, byId(bowl.ids[0]).message.channelName])
  check('a thread reply’s carries its parent, and no post', [g1.messageId, false], [byId(reply.ids[0]).message.parentId, 'post' in byId(reply.ids[0]).message])
  check('a chat message’s: two pictures, the first and the second', [[0, 2], [1, 2], false], [[byId(g1.ids[0]).index, byId(g1.ids[0]).pictures], [byId(g1.ids[1]).index, byId(g1.ids[1]).pictures], 'post' in byId(g1.ids[0]).message])
  check('…in the server’s first channel, from Mara, with its words', ['chat', 'Media Mara', 'New sled’s done. Front and back:'], [byId(g1.ids[0]).message.channelName, byId(g1.ids[0]).message.author?.name, byId(g1.ids[0]).message.content])

  // ------------------------------------------------------------ reactions and Sensitive come along
  await http(B.cookie, 'PUT', `/api/messages/${g1.messageId}/reactions/${encodeURIComponent('👍')}`)
  const sens = await post(B, bs, general, 1, { content: 'Splinter out', sensitive: true }, 40)
  r = await media(B)
  const sled = r.json.items.find((i) => i.attachment.id === g1.ids[0])
  check('reactions, with whether you’re among them', [[{ emoji: '👍', count: 1, me: true }], [{ emoji: '👍', count: 1, me: false }]],
    [sled.message.reactions.map(({ emoji, count, me }) => ({ emoji, count, me })), (await media(A)).json.items.find((i) => i.attachment.id === g1.ids[0]).message.reactions.map(({ emoji, count, me }) => ({ emoji, count, me }))])
  check('a Sensitive picture says so (the reader blurs it)', [sens.ids[0], true], [r.json.items[0].attachment.id, r.json.items[0].message.sensitive])

  // ------------------------------------------------------------ the filters, the cursor
  check('From: Mara alone', [g1.ids[0], g1.ids[1], bowl.ids[0]].sort(), (await ids(A, `?authorId=${A.id}`)).sort())
  check('…with its count', 3, (await media(A, `?authorId=${A.id}`)).json.total)
  check('In: #general alone', [sens.ids[0], reply.ids[0], g1.ids[0], g1.ids[1]], await ids(A, `?channelId=${general}`))
  check('From and In together', [g1.ids[0], g1.ids[1]], await ids(A, `?channelId=${general}&authorId=${A.id}`))
  check('nothing from someone with no pictures there', [[], 0], await media(A, `?channelId=${gallery.id}&authorId=${B.id}`).then((x) => [x.json.items, x.json.total]))
  const inGeneral = `?channelId=${general}`
  const all = await ids(A, inGeneral)
  const p1 = (await media(A, `${inGeneral}&limit=2`)).json
  check('a page at a time: two, and more after them, and the count on the first', [all.slice(0, 2), true, 4], [p1.items.map((i) => i.attachment.id), p1.hasMore, p1.total])
  const p2 = (await media(A, `${inGeneral}&limit=2&before=${p1.items[1].attachment.id}`)).json
  check('…the next two, after the last one shown, with no count', [all.slice(2, 4), false, null], [p2.items.map((i) => i.attachment.id), p2.hasMore, p2.total])
  const p3 = (await media(A, `${inGeneral}&limit=2&before=${all[2]}`)).json
  check('…from between a message’s two pictures, the second follows the first', [[g1.ids[1]], false], [p3.items.map((i) => i.attachment.id), p3.hasMore])
  check('a picture of a channel they can’t read is no place to start from', [], await ids(C, `?before=${inBack.ids[0]}`))
  check('a limit of 100 at most, and a channel by its id', [400, 400], [(await media(A, '?limit=500')).status, (await media(A, '?channelId=general')).status])

  // ------------------------------------------------------------ what never shows
  const gone = await post(A, as, general, 1, { content: 'Wrong photo' }, 50)
  check('a picture shows as soon as it’s sent', gone.ids[0], (await ids(B))[0])
  await http(A.cookie, 'DELETE', `${base}/channels/${general}/messages/${gone.messageId}`)
  check('…and goes with its message', false, (await ids(B)).includes(gone.ids[0]))
  // held for a moderator: not there until it's posted
  const scam = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Scam talk', words: ['free nitro'], action: 'hold' })).json.filter
  const heldPic = await upload(A, general, await picture(80, 60, 60))
  const held = await send(as, general, { content: 'free nitro here', attachmentIds: [heldPic.id] })
  check('a held message’s picture isn’t in Media', [true, false, false], [!!held.held?.id, (await ids(B)).includes(heldPic.id), (await ids(O)).includes(heldPic.id)])
  check('…until a moderator posts it', [200, true], [(await http(O.cookie, 'POST', `${base}/held/${held.held.id}/post`)).status, (await ids(B)).includes(heldPic.id)])
  await http(O.cookie, 'DELETE', `${base}/filters/${scam.id}`)
  // a page's picture
  const page = (await http(O.cookie, 'POST', `/api/channels/${pagesCh.id}/pages`, { title: 'Laser cutter', content: 'Rules' })).json.page
  const form = new FormData()
  form.append('file', new Blob([await picture(90, 60, 70)], { type: 'image/jpeg' }), 'laser.jpg')
  const pageFile = await fetch(`${BASE}/api/channels/${pagesCh.id}/pages/${page.id}/files`, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } }).then((x) => x.json())
  const pageFileId = pageFile.attachment?.id ?? pageFile.file?.id ?? pageFile.id
  check('a page’s picture never is', [true, false], [!!pageFileId, (await ids(O)).includes(pageFileId)])
  // removed to make room (the storage page), and anything sealed
  await query(`update attachments set removed_at = now() where id = $1`, [g1.ids[1]])
  check('a picture removed to make room isn’t', [false, 1], [(await ids(A)).includes(g1.ids[1]), (await media(A)).json.items.find((i) => i.attachment.id === g1.ids[0]).pictures])
  await query(`update attachments set removed_at = null where id = $1`, [g1.ids[1]])
  await query(`update attachments set encrypted = true where id = $1`, [reply.ids[0]])
  check('a sealed file never is', false, (await ids(A)).includes(reply.ids[0]))
  await query(`update attachments set encrypted = false where id = $1`, [reply.ids[0]])
  await query(`update messages set e2ee_epoch = 1 where id = $1`, [reply.messageId])
  check('…nor an encrypted message’s', false, (await ids(A)).includes(reply.ids[0]))
  await query(`update messages set e2ee_epoch = null where id = $1`, [reply.messageId])
  // a conversation's pictures are in no server's Media
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: B.id })).json
  const dmChannel = dm.channel?.id ?? dm.channelId ?? dm.id
  await emit(as, 'channel:join', { channelId: dmChannel })
  const dmPic = await post(A, as, dmChannel, 1, { content: 'just for you' }, 80)
  check('a conversation’s picture is in no server’s Media', [true, false, []], [dmPic.success, (await ids(A)).includes(dmPic.ids[0]), await ids(A, `?channelId=${dmChannel}`)])
  // another server's pictures stay there
  otherId = (await http(B.cookie, 'POST', '/api/servers', { name: 'Media Elsewhere' })).json.server.id
  const otherGeneral = (await http(B.cookie, 'GET', `/api/servers/${otherId}/channels`)).json.channels.find((c) => c.type === 'text')
  await emit(bs, 'channel:join', { channelId: otherGeneral.id })
  const elsewhere = await post(B, bs, otherGeneral.id, 1, {}, 90)
  check('another server’s pictures are its own', [false, true], [(await ids(B)).includes(elsewhere.ids[0]), (await ids(B).then(() => http(B.cookie, 'GET', `/api/servers/${otherId}/media`))).json.items.some((i) => i.attachment.id === elsewhere.ids[0])])

  // ------------------------------------------------------------ a forward's pictures are its sender's, from when it was sent
  const fwd = await http(B.cookie, 'POST', `/api/messages/${g1.messageId}/forward`, { to: [general], note: 'Look at this' })
  await sleep(150)
  const top = (await media(A)).json.items[0]
  check('a forward’s copies show, newest first, as the forwarder’s', [true, B.id, general], [fwd.status < 300, top?.message.authorId, top?.message.channelId])
  check('…marked forwarded, from whose message it was', ['Media Mara', undefined], [top?.message.forwardedFrom, (await media(A)).json.items.find((i) => i.message.id === g1.messageId)?.message.forwardedFrom])

  // ------------------------------------------------------------ a channel moderator of a private channel
  await joinByInvite(O, serverId, D)
  check('a member outside the private channel doesn’t see its picture', false, (await ids(D)).includes(inBack.ids[0]))
  check('…made its channel moderator, they do', [204, true], [(await http(O.cookie, 'PUT', `${base}/channels/${backroom.id}/moderators/${D.id}`)).status, (await ids(D)).includes(inBack.ids[0])])

  // ------------------------------------------------------------ an instance Admin looking in
  await setRank(Ad.id, 'admin')
  check('an instance Admin who isn’t a member: nothing', 404, (await media(Ad)).status)
  check('…looking in (View as Admin)', 200, (await http(Ad.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode: 'view' })).status)
  const seenChannels = new Set(((await http(Ad.cookie, 'GET', `${base}/channels`)).json.channels ?? []).filter((c) => c.gated !== 'ask' && c.gated !== 'no').map((c) => c.id))
  const adminItems = (await media(Ad)).json.items
  check('…sees the pictures of the channels the look shows them, and no others', [true, true, false],
    [adminItems.some((i) => i.attachment.id === g1.ids[0]), adminItems.every((i) => seenChannels.has(i.message.channelId)), adminItems.some((i) => i.message.channelId === adults.id)])
  await http(Ad.cookie, 'DELETE', `/api/instance/servers/${serverId}/view`)
  check('…and nothing once the look ends', 404, (await media(Ad)).status)

  // ------------------------------------------------------------ the view each person keeps
  const me = async (who) => (await http(who.cookie, 'GET', '/api/auth/get-session')).json?.user
  check('Media starts as masonry', 'masonry', (await me(A))?.mediaView)
  check('…grid is theirs to choose, in every server', [200, 'grid'], await http(A.cookie, 'POST', '/api/auth/update-user', { mediaView: 'grid' }).then(async (x) => [x.status, (await me(A))?.mediaView]))
  check('…and nothing else', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { mediaView: 'carousel' })).status)
  check('…it isn’t in anyone’s public profile', false, 'mediaView' in ((await http(B.cookie, 'GET', `/api/users/${A.id}`)).json?.user ?? {}))
  // The account's data export carries it, with the rest of the settings
  check('asking for your data', 202, (await http(A.cookie, 'POST', '/api/users/me/export')).status)
  let made = 'making'
  for (let i = 0; i < 60 && made === 'making'; i++) { await sleep(500); made = (await http(A.cookie, 'GET', '/api/users/me/export')).json.export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: A.cookie, Origin: ORIGIN } })
  const profile = JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json']))
  check('…Media’s view is among its settings', ['ready', 'grid'], [made, profile.settings?.mediaView])
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  if (otherId) await http(B.cookie, 'DELETE', `/api/servers/${otherId}`)
  for (const u of [O, Mo, A, B, C, X, Ad, D]) await deleteAccount(u)
}
await finish()
