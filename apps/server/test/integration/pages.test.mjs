// 0.7.4, pages: a channel of Markdown pages. Who reads and who writes them
// (Edit pages, or a moderator of the channel); one editor at a time, and a
// save over a newer version refused with both texts; every version kept and
// restorable; the "Updated" mark; a discussion under each page; search;
// deleting.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, sleep, BASE, ORIGIN, REPO, seededRole } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')

const P = 'it-pages'
await cleanupLeftovers(P)
const users = []
const sockets = []
const reply = (socket, channelId, parentId, content) => emit(socket, 'message:send', { channelId, content, parentId, nonce: crypto.randomUUID() })

try {
  const O = await signUp(P, 'owner', 'Olive Owner'), E = await signUp(P, 'editor', 'Eli Editor'), R = await signUp(P, 'reader', 'Rae Reader'),
    C = await signUp(P, 'chanmod', 'Cal Chanmod'), X = await signUp(P, 'outsider', 'Xan Outsider')
  users.push(O, E, R, C, X)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Pages Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, E, R, C)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost')
  check('a new server’s Ministrators can edit pages', 2097152, ministrator.permissions & 2097152)
  await http(O.cookie, 'PUT', `${base}/roles/${ministrator.id}/members/${E.id}`)

  // ------------------------------------------------------------ the channel
  const made = await http(O.cookie, 'POST', `${base}/channels`, { name: 'handbook', type: 'pages' })
  check('a pages channel', [201, 'pages'], [made.status, made.json.channel?.type])
  const handbook = made.json.channel.id
  const pagesOf = (ch) => `/api/channels/${ch}/pages`
  const hb = pagesOf(handbook)
  check('the channel list says so', 'pages', (await http(R.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === handbook)?.type)
  const empty = await http(R.cookie, 'GET', hb)
  check('empty, and members can’t write', [200, 0, false], [empty.status, empty.json.pages.length, empty.json.canEdit])
  check('editors can', true, (await http(E.cookie, 'GET', hb)).json.canEdit)
  check('not in the server: not found', 404, (await http(X.cookie, 'GET', hb)).status)
  check('a text channel has no pages', 404, (await http(O.cookie, 'GET', pagesOf(general))).status)
  const sR = await connect(R), sE = await connect(E)
  sockets.push(sR, sE)
  const heard = { updated: [], lock: [], deleted: [], reordered: [] }
  sR.on('page:updated', (e) => heard.updated.push(e))
  sR.on('page:lock', (e) => heard.lock.push(e))
  sR.on('page:deleted', (e) => heard.deleted.push(e))
  sR.on('pages:reordered', (e) => heard.reordered.push(e))
  const top = await reply(sR, handbook, undefined, 'Hello?')
  check('no messages of its own', false, top.success)

  // ------------------------------------------------------------ writing pages
  // bit: server EDIT_PAGES refused
  check('a member can’t create one', 403, (await http(R.cookie, 'POST', hb, { title: 'Mine' })).status)
  check('a title is needed', 400, (await http(E.cookie, 'POST', hb, { title: '  ' })).status)
  const laserText = '# Laser cutter\n\nCast acrylic only, never extruded.\n\n- [ ] Fume extractor on'
  const first = await http(E.cookie, 'POST', hb, { title: 'Laser cutter', content: laserText })
  // bit: server EDIT_PAGES granted
  check('an editor creates one', [201, 1, 'Laser cutter', laserText], [first.status, first.json.page?.version, first.json.page?.title, first.json.page?.content])
  const laser = first.json.page
  const rules = (await http(O.cookie, 'POST', hb, { title: 'Shop rules', content: 'Clean up after yourself.' })).json.page
  const who = (await http(O.cookie, 'POST', hb, { title: 'Who to ask' })).json.page
  await sleep(200)
  check('everyone who can see the channel hears', true, heard.updated.some((e) => e.page.id === laser.id && e.channelId === handbook && e.page.updatedBy?.name === 'Eli Editor'))
  const listed = (await http(R.cookie, 'GET', hb)).json.pages
  check('listed in order, new ones marked', [['Laser cutter', 'Shop rules', 'Who to ask'], [true, true, true]], [listed.map((p) => p.title), listed.map((p) => p.updated)])
  check('the root message carries the title', 'Laser cutter', (await query(`select content from messages where id = $1`, [laser.threadRootId]))[0]?.content)

  // ------------------------------------------------------------ order
  check('members can’t reorder', 403, (await http(R.cookie, 'PUT', `${hb}/order`, { pageIds: [who.id, laser.id, rules.id] })).status)
  check('every page, once', 400, (await http(E.cookie, 'PUT', `${hb}/order`, { pageIds: [who.id, laser.id] })).status)
  check('editors reorder', 200, (await http(E.cookie, 'PUT', `${hb}/order`, { pageIds: [rules.id, laser.id, who.id] })).status)
  await sleep(150)
  check('the new order', [['Shop rules', 'Laser cutter', 'Who to ask'], true], [(await http(R.cookie, 'GET', hb)).json.pages.map((p) => p.title), heard.reordered.length === 1])

  // ------------------------------------------------------------ one editor at a time
  const page = (who, id = laser.id) => http(who.cookie, 'GET', `${hb}/${id}`)
  const save = (who, body, id = laser.id) => http(who.cookie, 'PUT', `${hb}/${id}`, body)
  const lockE = await http(E.cookie, 'POST', `${hb}/${laser.id}/lock`)
  check('Eli starts editing', [200, E.id, 1], [lockE.status, lockE.json.lock?.userId, lockE.json.version])
  const lockO = await http(O.cookie, 'POST', `${hb}/${laser.id}/lock`)
  check('then nobody else can', [423, 'Eli Editor'], [lockO.status, lockO.json.lock?.name])
  check('nor save over him', 423, (await save(O, { title: 'Laser cutter', content: 'Mine', baseVersion: 1 })).status)
  check('nor restore', 423, (await http(O.cookie, 'POST', `${hb}/${laser.id}/versions/1/restore`)).status)
  check('readers see who’s editing', 'Eli Editor', (await page(R)).json.page.lock?.name)
  await sleep(150)
  check('and hear it', true, heard.lock.some((e) => e.pageId === laser.id && e.lock?.userId === E.id))
  check('renewing is fine', 200, (await http(E.cookie, 'POST', `${hb}/${laser.id}/lock`)).status)
  const v2text = laserText + '\n\n| Material | Thickness |\n|:--|:--|\n| Cork | 4 mm |'
  const saved = await save(E, { title: 'Laser cutter', content: v2text, baseVersion: 1, note: 'Added cork' })
  check('Eli saves: version 2, and he lets go', [200, 2, null], [saved.status, saved.json.page?.version, saved.json.page?.lock])
  check('then Olive can edit', 200, (await http(O.cookie, 'POST', `${hb}/${laser.id}/lock`)).status)
  await http(O.cookie, 'DELETE', `${hb}/${laser.id}/lock`)
  check('and letting go clears it', null, (await page(R)).json.page.lock)

  // ------------------------------------------------------------ if two still end up editing
  check('Olive saves from version 2', 2, (await save(O, { title: 'Laser cutter', content: v2text + '\n\nWear goggles.', baseVersion: 2 })).json.page?.version - 1)
  const stale = await save(E, { title: 'Laser cutter', content: v2text + '\n\nMDF up to 6 mm.', baseVersion: 2 })
  check('Eli’s save from version 2 is refused, with the page as it is', [409, 3, true], [stale.status, stale.json.current?.version, stale.json.current?.content.endsWith('Wear goggles.')])
  // A lock that stopped being renewed lets go by itself.
  await http(E.cookie, 'POST', `${hb}/${laser.id}/lock`)
  await query(`update pages set locked_until = now() - interval '1 second' where id = $1`, [laser.id])
  check('a lock that ran out doesn’t hold anyone up', [null, 200], [(await page(R)).json.page.lock, (await http(O.cookie, 'POST', `${hb}/${laser.id}/lock`)).status])
  await http(O.cookie, 'DELETE', `${hb}/${laser.id}/lock`)
  check('a member can’t save', 403, (await save(R, { title: 'x', content: 'x', baseVersion: 3 })).status)

  // ------------------------------------------------------------ Updated
  const marks = async () => Object.fromEntries((await http(R.cookie, 'GET', hb)).json.pages.map((p) => [p.title, p.updated]))
  const unreadChannel = async () => (await http(R.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === handbook).unread
  check('the channel is unread for Rae', true, await unreadChannel())
  const opened = (await page(R)).json
  check('opening a page reads it', [3, false, false], [opened.page.version, opened.canEdit, (await marks())['Laser cutter']])
  await page(R, rules.id)
  await page(R, who.id)
  check('all read: the channel isn’t unread', false, await unreadChannel())
  await save(E, { title: 'Shop rules', content: 'Clean up after yourself. Sweep the floor.', baseVersion: 1 }, rules.id)
  check('a change marks it again', [true, true], [(await marks())['Shop rules'], await unreadChannel()])
  check('but not for whoever saved it', false, Object.fromEntries((await http(E.cookie, 'GET', hb)).json.pages.map((p) => [p.title, p.updated]))['Shop rules'])
  check('Home’s server dot ignores pages', false, (await http(R.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === serverId)?.unread)

  // ------------------------------------------------------------ History
  const history = await http(R.cookie, 'GET', `${hb}/${laser.id}/versions`)
  check('everyone who reads it sees History', [200, [3, 2, 1], 'Added cork', 'Eli Editor', false],
    [history.status, history.json.versions.map((v) => v.version), history.json.versions[1].note, history.json.versions[1].author?.name, history.json.canEdit])
  check('and each version', [laserText, 1], await http(R.cookie, 'GET', `${hb}/${laser.id}/versions/1`).then((r) => [r.json.version?.content, r.json.version?.version]))
  check('no such version', 404, (await http(R.cookie, 'GET', `${hb}/${laser.id}/versions/9`)).status)
  check('a member can’t restore', 403, (await http(R.cookie, 'POST', `${hb}/${laser.id}/versions/1/restore`)).status)
  check('not the current one', 400, (await http(E.cookie, 'POST', `${hb}/${laser.id}/versions/3/restore`)).status)
  const restored = await http(E.cookie, 'POST', `${hb}/${laser.id}/versions/1/restore`)
  check('restoring saves it as a new version', [200, 4, laserText], [restored.status, restored.json.page?.version, restored.json.page?.content])
  check('so the newer text stays in History', [4, 1, true], await http(R.cookie, 'GET', `${hb}/${laser.id}/versions`).then((r) => [r.json.versions.length, r.json.versions[0].restoredFrom, r.json.versions.some((v) => v.version === 3)]))

  // ------------------------------------------------------------ the discussion
  const root = laser.threadRootId
  const said = await reply(sR, handbook, root, 'Is cork OK to cut?')
  check('anyone who can post replies under a page', true, said.success)
  check('the page counts its replies', 1, (await page(E)).json.page.replyCount)
  const threads = (await http(R.cookie, 'GET', `${base}/threads`)).json.threads
  check('it’s in Threads, named by the page and pointing to it', [true, 'Laser cutter'], [threads.some((t) => t.pageId === laser.id), threads.find((t) => t.pageId === laser.id)?.preview])
  check('Eli follows it: he made the page', true, (await query(`select 1 from messages where id = $1 and author_id = $2`, [root, E.id])).length === 1)
  const msgs = `${base}/channels/${handbook}/messages/${root}`
  check('the root can’t be edited as a message', 404, (await http(E.cookie, 'PATCH', msgs, { content: 'x' })).status)
  check('nor deleted', 404, (await http(O.cookie, 'DELETE', msgs)).status)
  check('nor pinned', 404, (await http(O.cookie, 'PUT', `${msgs}/pin`, {})).status)
  check('nor reported', 404, (await http(R.cookie, 'POST', '/api/reports', { messageId: root, reason: 'spam' })).status)

  // ------------------------------------------------------------ search
  const found = (await http(R.cookie, 'GET', `${base}/search?q=extruded`)).json
  check('search finds pages by their text', [['Laser cutter'], 'handbook', true], [found.pages.map((p) => p.title), found.pages[0]?.channelName, found.pages[0]?.snippet.includes('extruded')])
  const byTitle = (await http(R.cookie, 'GET', `${base}/search?q=laser`)).json
  check('and title, without the hidden root among messages', [true, false], [byTitle.pages.some((p) => p.id === laser.id), byTitle.results.some((m) => m.id === root)])
  check('replies are found as messages', true, (await http(R.cookie, 'GET', `${base}/search?q=cork`)).json.results.some((m) => m.parentId === root))
  check('from: leaves pages out', 0, (await http(R.cookie, 'GET', `${base}/search?q=extruded%20from:Eli`)).json.pages.length)

  // ------------------------------------------------------------ private pages, channel moderators
  const wiki = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'mod-wiki', type: 'pages', isPrivate: true })).json.channel.id
  check('a private pages channel is hidden from members', 404, (await http(R.cookie, 'GET', pagesOf(wiki))).status)
  check('Ministrators see it', 200, (await http(E.cookie, 'GET', pagesOf(wiki))).status)
  await http(O.cookie, 'PUT', `${base}/channels/${handbook}/moderators/${C.id}`)
  check('a moderator of the pages channel can write there', [true, 201], [(await http(C.cookie, 'GET', hb)).json.canEdit, (await http(C.cookie, 'POST', hb, { title: 'Cal’s page' })).status])
  check('Edit pages can’t be picked', 400, (await http(O.cookie, 'PATCH', `${base}/roles/${(await http(O.cookie, 'POST', `${base}/roles`, { name: 'Writers', permissions: 2097152 })).json.role.id}`, { pickable: true })).status)

  // ------------------------------------------------------------ pictures and files (0.9.6)
  const upload = async (u, pageId, data, name, type) => {
    const form = new FormData()
    form.append('file', new Blob([data], { type }), name)
    const res = await fetch(`${BASE}${hb}/${pageId}/files`, { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN }, body: form })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  const fetchFile = (u, url) => fetch(BASE + url, { headers: { Cookie: u.cookie, Origin: ORIGIN } })
  const rowsOf = async (pageId) => (await query(`select id from attachments where page_id = $1 order by created_at`, [pageId])).map((r) => r.id)
  const saveText = async (u, pageId, content) => {
    const { page } = (await http(u.cookie, 'GET', `${hb}/${pageId}`)).json
    return http(u.cookie, 'PUT', `${hb}/${pageId}`, { title: page.title, content, baseVersion: page.version })
  }
  const png = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#2f6f5e' } }).png().toBuffer()
  check('a member can’t add a picture to a page', 403, (await upload(R, laser.id, png, 'bench.png', 'image/png')).status)
  const pic = await upload(E, laser.id, png, 'bench.png', 'image/png')
  check('an editor can: re-encoded, like a message’s', [201, true, 'bench.webp', true], [pic.status, pic.json?.file.image, pic.json?.file.filename, /^\/api\/attachments\/[0-9a-f-]{36}\/bench\.webp$/.test(pic.json?.file.url ?? '')])
  const doc = await upload(E, laser.id, Buffer.from('<script>alert(1)</script>'), 'notes.html', 'text/html')
  const spare = await upload(E, laser.id, Buffer.from('cut list'), 'cut list.txt', 'text/plain')
  check('any file too', [201, false, 201], [doc.status, doc.json?.file.image, spare.status])
  const seen = await fetchFile(R, pic.json.file.url)
  check('whoever can see the channel gets the picture', [200, 'image/webp'], [seen.status, seen.headers.get('content-type')])
  const got = await fetchFile(R, doc.json.file.url)
  check('a file only ever downloads, as bytes', [200, 'application/octet-stream', true, "default-src 'none'; sandbox"],
    [got.status, got.headers.get('content-type'), (got.headers.get('content-disposition') ?? '').startsWith('attachment'), got.headers.get('content-security-policy')])
  check('nobody outside the server', [404, 404], [(await fetchFile(X, pic.json.file.url)).status, (await fetchFile(X, doc.json.file.url)).status])
  check('a page’s file can’t be sent as a message’s', false, (await emit(sE, 'message:send', { channelId: handbook, parentId: laser.threadRootId, content: 'look', attachmentIds: [pic.json.file.id], nonce: crypto.randomUUID() })).success)
  check('…or removed as an unsent upload', 404, (await http(E.cookie, 'DELETE', `/api/attachments/${pic.json.file.id}`)).status)
  check('not while someone else is editing', 423, await (async () => {
    await http(C.cookie, 'POST', `${hb}/${laser.id}/lock`)
    const refused = (await upload(E, laser.id, png, 'late.png', 'image/png')).status
    await http(C.cookie, 'DELETE', `${hb}/${laser.id}/lock`)
    return refused
  })())
  // Cal let go without saving, and nothing was saved yet: what no version uses went with the dropped edit.
  check('an edit dropped without saving leaves nothing behind', [], await rowsOf(laser.id))
  const again = await upload(E, laser.id, png, 'bench.png', 'image/png'), manual = await upload(E, laser.id, Buffer.from('%PDF-1.4'), 'manual.pdf', 'application/pdf')
  const unused = await upload(E, laser.id, Buffer.from('never used'), 'scrap.txt', 'text/plain')
  const body = `The cutter.\n\n![the bench](${again.json.file.url})\n\nRead [manual.pdf](${manual.json.file.url}) first.`
  check('saved: what the page uses is kept, the rest goes', [200, [again.json.file.id, manual.json.file.id].sort(), 404],
    [(await saveText(E, laser.id, body)).status, (await rowsOf(laser.id)).sort(), (await fetchFile(E, unused.json.file.url)).status])
  check('taken out of the page, it stays for History', [200, [again.json.file.id, manual.json.file.id].sort(), 200],
    [(await saveText(E, laser.id, 'The cutter, no pictures.')).status, (await rowsOf(laser.id)).sort(), (await fetchFile(R, again.json.file.url)).status])
  check('a private pages channel’s picture is for those who see it', [201, 404, 200], await (async () => {
    const hidden = (await http(E.cookie, 'POST', pagesOf(wiki), { title: 'Mods only' })).json.page
    const form = new FormData()
    form.append('file', new Blob([png], { type: 'image/png' }), 'rota.png')
    const res = await fetch(`${BASE}${pagesOf(wiki)}/${hidden.id}/files`, { method: 'POST', headers: { Cookie: E.cookie, Origin: ORIGIN }, body: form })
    const url = (await res.json()).file.url
    return [res.status, (await fetchFile(R, url)).status, (await fetchFile(O, url)).status]
  })())

  // ------------------------------------------------------------ deleting
  check('a member can’t delete a page', 403, (await http(R.cookie, 'DELETE', `${hb}/${laser.id}`)).status)
  check('an editor can', 204, (await http(E.cookie, 'DELETE', `${hb}/${laser.id}`)).status)
  await sleep(150)
  check('…and its pictures and files', [0, 404], [(await rowsOf(laser.id)).length, (await fetchFile(E, again.json.file.url)).status])
  check('its versions and discussion go with it', [0, 0, 0, true],
    [(await query(`select 1 from page_versions where page_id = $1`, [laser.id])).length, (await query(`select 1 from messages where id = $1 or parent_id = $1`, [root])).length,
      (await query(`select 1 from pages where id = $1`, [laser.id])).length, heard.deleted.some((e) => e.pageId === laser.id)])
  const log = (await query(`select action from audit_log where server_id = $1 and action like 'page.%'`, [serverId])).map((r) => r.action)
  check('it’s all in the audit log', ['page.create', 'page.delete', 'page.edit', 'page.restore'], [...new Set(log)].sort())
  check('deleting the channel takes its pages', [204, 0], [(await http(O.cookie, 'DELETE', `${base}/channels/${handbook}`)).status, (await query(`select 1 from pages where channel_id = $1`, [handbook])).length])

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
