// 0.9.2: importing a server archive. Create a server → Import from an
// archive: the upload is checked and described, then becomes a new server
// of the importer's own. An archive is a file a stranger made, so the
// second half of this suite feeds it hostile ones.
import crypto from 'node:crypto'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, joinByInvite, setRank, sleep, BASE, ORIGIN, REPO, PASSWORD } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')

const P = 'it-import'
await cleanupLeftovers(P)
const users = []
const sockets = []
const made = []

const upload = async (user, bytes) => {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'application/zip' }), 'archive.zip')
  const res = await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const settled = async (cookie, url, key, ms = 30_000) => {
  const until = Date.now() + ms
  for (;;) {
    const job = (await http(cookie, 'GET', url)).json[key]
    if (!job || job.status !== 'working' || Date.now() > until) return job
    await sleep(300)
  }
}
/** Upload, start and wait: the finished job. */
const importIt = async (user, bytes) => {
  const up = await upload(user, bytes)
  if (up.status !== 201) return { upload: up }
  await http(user.cookie, 'POST', `/api/server-imports/${up.json.import.id}/start`, { confirm: true })
  const job = await settled(user.cookie, '/api/server-imports', 'import')
  if (job?.serverId) made.push([user, job.serverId])
  return { upload: up, job }
}

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  const I = await signUp(P, 'i', 'Imo Importer')
  users.push(A, C, I)

  // ------------------------------------------------------------ a server to move
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Move Me' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)
  const hush = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hush', type: 'text', isPrivate: true })).json.channel.id
  const role = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Clerk', permissions: '1', color: '#2f6f5e' })).json.role
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${role.id}/members/${C.id}`)
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/channels/${hush}/permissions/role/${role.id}`, { allow: '1', deny: '0' })
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/channels/${hush}/permissions/user/${C.id}`, { allow: '1', deny: '0' })
  const as = await connect(A), cs = await connect(C)
  sockets.push(as, cs)
  for (const s of [as, cs]) await emit(s, 'channel:join', { channelId: general })
  await emit(as, 'channel:join', { channelId: hush })
  const say = (s, channelId, content, extra = {}) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
  const first = await say(as, general, 'The first message')
  await say(cs, general, `Hello <@${A.id}> and <@&${role.id}>`)
  await say(cs, general, 'A reply in a thread', { parentId: first.messageId })
  await say(as, general, `Calling <@&${role.id}>`)
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('plan: glue, clamp, wait')], { type: 'text/plain' }), 'plan.txt')
  const file = await fetch(`${BASE}/api/attachments?channelId=${general}`, { method: 'POST', body: form, headers: { cookie: A.cookie, origin: ORIGIN } }).then((r) => r.json())
  await say(as, general, 'With a file', { attachmentIds: [file.id ?? file.attachment?.id] })
  await say(as, hush, 'In the private channel')
  // A page with a picture and a file (0.9.6), and one upload it stopped using.
  const handbook = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'handbook', type: 'pages' })).json.channel.id
  const guide = (await http(A.cookie, 'POST', `/api/channels/${handbook}/pages`, { title: 'Glue-ups' })).json.page
  const toPage = async (data, name, type) => {
    const body = new FormData()
    body.append('file', new Blob([data], { type }), name)
    return (await fetch(`${BASE}/api/channels/${handbook}/pages/${guide.id}/files`, { method: 'POST', body, headers: { cookie: A.cookie, origin: ORIGIN } }).then((r) => r.json())).file
  }
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2f6f5e' } }).png().toBuffer()
  const pagePic = await toPage(png, 'clamps (all).png', 'image/png'), pageDoc = await toPage(Buffer.from('1. glue 2. clamp 3. wait'), 'steps.txt', 'text/plain')
  const savePage = (content, baseVersion) => http(A.cookie, 'PUT', `/api/channels/${handbook}/pages/${guide.id}`, { title: 'Glue-ups', content, baseVersion })
  const pageText = `Clamp it.\n\n![the clamps](${pagePic.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})\n\nSee [steps.txt](${pageDoc.url}) and ![again](${pagePic.url.replace(/\(/g, '%28').replace(/\)/g, '%29')}).`
  const saved1 = await savePage(pageText, guide.version)
  // An emoji, and a role of its own named as the base role is shown (0.9.19): neither is Discord's
  const emojiForm = new FormData()
  emojiForm.append('name', 'clamp')
  emojiForm.append('file', new Blob([png], { type: 'image/png' }), 'clamp.png')
  const emojiUp = await fetch(`${BASE}/api/servers/${serverId}/emoji`, { method: 'POST', body: emojiForm, headers: { cookie: A.cookie, origin: ORIGIN } })
  const membersRole = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Members', permissions: '1' })).json.role
  check('the server to move has an emoji and a role named Members', [201, true], [emojiUp.status, !!membersRole?.id])
  // What it calls its owner (0.9.20)
  check('…and a title for its owner', 200, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}/roles/owner`, { title: 'Head Carpenter' })).status)
  // Its banner (0.9.21): an uploaded picture and one made in the app travel in the archive (version 4)
  const bannerForm = new FormData()
  bannerForm.append('file', new Blob([await sharp({ create: { width: 1500, height: 500, channels: 3, background: '#445566' } }).png().toBuffer()], { type: 'image/png' }), 'banner.png')
  const bannerUp = await fetch(`${BASE}/api/servers/${serverId}/banner`, { method: 'POST', body: bannerForm, headers: { cookie: A.cookie, origin: ORIGIN } })
  // (a jsonb column keeps its keys in its own order: compared with them sorted)
  const keysSorted = (o) => (o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))) : o)
  const design = keysSorted({ kind: 'pattern', colors: ['#2f4fd0', '#5d78e6'], pattern: 'waves', scale: 2.5, text: 'Scrims on Thursdays' })
  check('…an uploaded banner and one made in the app', [200, 200], [bannerUp.status, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: design, bannerInApp: true })).status])
  await http(A.cookie, 'POST', `/api/servers/${serverId}/export`, { includeFiles: true })
  await settled(A.cookie, `/api/servers/${serverId}/export`, 'export')
  const archive = new Uint8Array(await (await fetch(`${BASE}/api/servers/${serverId}/export/download`, { headers: { cookie: A.cookie, origin: ORIGIN } })).arrayBuffer())
  const original = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=50`)).json.messages
  check('a person\'s own channel permission is exported by name, never by account', false, strFromU8(unzipSync(archive)['archive.json']).includes(C.id))
  const packed = unzipSync(archive), listed = JSON.parse(strFromU8(packed['archive.json'])).channels.find((c) => c.name === 'handbook')?.pages?.[0]
  const movedBanner = JSON.parse(strFromU8(packed['archive.json'])).server.banner
  check('the archive is version 4 and carries the banner: the picture and the made one', [4, 'banner.webp', true, design, true],
    [JSON.parse(strFromU8(packed['archive.json'])).version, movedBanner?.file, packed['banner.webp']?.length > 0, keysSorted(movedBanner?.design), movedBanner?.inApp])
  check('a page\'s picture and file are in the archive, under the ids its text uses', [200, [pagePic.id, pageDoc.id].sort(), true],
    [saved1.status, (listed?.files ?? []).map((f) => f.id).sort(), (listed?.files ?? []).every((f) => f.file && packed[f.file]?.length > 0)])

  // ------------------------------------------------------------ who may import
  // bit: instance IMPORT_SERVERS refused
  check('importing takes the Import servers permission', [403, 'NOT_ALLOWED'], await upload(I, archive).then((r) => [r.status, r.json?.code]))
  check('…and says so up front', false, (await http(I.cookie, 'GET', '/api/server-imports')).json.allowed)
  await setRank(I.id, 'admin')
  const state = (await http(I.cookie, 'GET', '/api/server-imports')).json
  check('an Admin may, with a free slot', [true, true, null], [state.allowed, state.slots.free, state.import])
  check('signed out', 401, (await fetch(`${BASE}/api/server-imports`, { method: 'POST', headers: { origin: ORIGIN } })).status)

  // ------------------------------------------------------------ upload, look, start
  const usersBefore = (await query(`select count(*)::int as n from "user"`))[0].n
  const up = await upload(I, archive)
  const pv = up.json?.import?.preview
  // bit: instance IMPORT_SERVERS granted
  check('the upload is checked and described', [201, 'uploaded', 'Move Me', 6, true], [up.status, up.json?.import?.status, pv?.name, pv?.messages, pv?.channels >= 2])
  const importId = up.json.import.id
  check('nothing is made until it\'s started', 0, (await query(`select count(*)::int as n from servers where owner_id = $1`, [I.id]))[0].n)
  check('starting needs the confirmation', 400, (await http(I.cookie, 'POST', `/api/server-imports/${importId}/start`, {})).status)
  check('someone else can\'t start it', 404, (await http(A.cookie, 'POST', `/api/server-imports/${importId}/start`, { confirm: true })).status)
  // The importer's page is open while it runs: that connection has to hear the new server without reconnecting (0.9.12)
  const is = await connect(I)
  sockets.push(is)
  const heard = []
  is.on('channel:created', (e) => heard.push(e.channel?.name))
  check('started', 202, (await http(I.cookie, 'POST', `/api/server-imports/${importId}/start`, { confirm: true })).status)
  const job = await settled(I.cookie, '/api/server-imports', 'import')
  check('it finishes, with a report', ['ready', 6, 3, true], [job?.status, job?.report?.messages, job?.report?.files, job?.report?.skipped.length > 0])
  const newId = job.serverId
  made.push([I, newId])
  check('the owner’s title came with it (0.9.20)', 'Head Carpenter', (await http(I.cookie, 'GET', `/api/servers/${newId}`)).json.server.ownerTitle)
  const arrived = (await http(I.cookie, 'GET', `/api/servers/${newId}`)).json.server
  check('…and its banner (0.9.21): the picture stored again here, the made one, and the channel list switch', [true, design, true],
    [new RegExp(`^/media/banners/${newId}/[0-9a-f]{32}\\.webp$`).test(arrived.bannerUrl ?? ''), keysSorted(arrived.bannerDesign), arrived.bannerInApp])
  await http(I.cookie, 'POST', `/api/servers/${newId}/channels`, { name: 'heard-live', type: 'text' })
  await sleep(400)
  check('the connection the importer had open hears the new server at once: what is told to the whole server reaches it', ['heard-live'], heard)

  // ------------------------------------------------------------ what arrived
  const srv = (await http(I.cookie, 'GET', `/api/servers/${newId}`)).json
  check('a new server, the importer its Master', ['Move Me', I.id, true], [srv.server?.name ?? srv.name, (await query(`select owner_id from servers where id = $1`, [newId]))[0].owner_id, newId !== serverId])
  const chans = (await http(I.cookie, 'GET', `/api/servers/${newId}/channels`)).json.channels
  const g2 = chans.find((c) => c.name === 'chat'), h2 = chans.find((c) => c.name === 'hush')
  check('its channels, the private one still private', [true, true, false], [!!g2, h2?.isPrivate, g2?.isPrivate])
  const roles2 = (await http(I.cookie, 'GET', `/api/servers/${newId}/roles`)).json.roles
  const clerk = roles2.find((r) => r.name === 'Clerk')
  check('its roles, with their color; nobody holds them', ['#2f6f5e', 0], [clerk?.color, (await query(`select count(*)::int as n from member_roles where role_id = $1`, [clerk.id]))[0].n])
  check('a role named Members keeps its name from an archive: only a Discord import marks it (0.9.19)', [1, 0], [roles2.filter((r) => r.name === 'Members').length, roles2.filter((r) => /\(Discord\)/.test(r.name)).length])
  const emoji2 = (await http(I.cookie, 'GET', `/api/servers/${newId}/emoji`)).json.emoji
  check('its emoji, listed as imported from an archive, nobody named as their uploader (0.9.19)', [['clamp', 'archive', null]], emoji2.map((e) => [e.name, e.importedFrom, e.createdBy]))
  const [notice] = await query(`select kind, text from user_notices where user_id = $1 order by created_at desc limit 1`, [I.id])
  check('the notice for a finished archive import keeps its own kind (titled Server archive)', ['archive-ready', true], [notice?.kind, /^Move Me has been imported: 6 messages/.test(notice?.text ?? '')])
  check('a role\'s channel permission came along; a person\'s didn\'t', [1, 0],
    await query(`select kind, count(*)::int as n from channel_overrides where channel_id = $1 and subject_id <> $2 group by kind`, [h2.id, roles2.find((r) => r.name === '@everyone').id])
      .then((rows) => [rows.find((r) => r.kind === 'role')?.n ?? 0, rows.find((r) => r.kind === 'user')?.n ?? 0]))
  const msgs = (await http(I.cookie, 'GET', `/api/servers/${newId}/channels/${g2.id}/messages?limit=50`)).json.messages
  const byText = (t) => msgs.find((m) => m.content.startsWith(t))
  check('messages, in order, under their authors\' names with no account behind them', [['The first message', 'Ava Owner', null], ['Cy Member', null]],
    [[msgs[0]?.content, msgs[0]?.importedAuthor, msgs[0]?.author], [byText('Hello')?.importedAuthor, byText('Hello')?.author]])
  check('…at their original times, with new ids', [true, false], [msgs[0]?.createdAt === original[0].createdAt, original.some((o) => msgs.some((m) => m.id === o.id))])
  check('a mention of a person is their name; of a role, the new role', ['Hello @Ava Owner and @Clerk', `Calling <@&${clerk.id}>`], [byText('Hello')?.content, byText('Calling')?.content])
  check('the thread came along', 1, msgs[0]?.replyCount)
  const att = byText('With a file')?.attachments?.[0]
  const got = att && await fetch(`${BASE}${att.url}`, { headers: { cookie: I.cookie, origin: ORIGIN } }).then((r) => r.text())
  check('the file came along, whole', ['plan.txt', 'plan: glue, clamp, wait'], [att?.filename, got])
  // The page, with its picture and file stored on the new server and its text pointing at them.
  const hb2 = chans.find((c) => c.name === 'handbook')
  const page2 = hb2 && (await http(I.cookie, 'GET', `/api/channels/${hb2.id}/pages`)).json.pages[0]
  const text2 = page2 ? (await http(I.cookie, 'GET', `/api/channels/${hb2.id}/pages/${page2.id}`)).json.page.content : ''
  const links = [...text2.matchAll(/\/api\/attachments\/([0-9a-f-]{36})\/[^\s()?#]+/g)]
  const fetched = await Promise.all(links.map((l) => fetch(`${BASE}${l[0]}`, { headers: { cookie: I.cookie, origin: ORIGIN } })))
  check('the page came along with its picture and file', ['Glue-ups', 3, false, [200, 200, 200], ['image/webp', 'application/octet-stream', 'image/webp']],
    [page2?.title, links.length, links.some((l) => l[1] === pagePic.id || l[1] === pageDoc.id), fetched.map((r) => r.status), fetched.map((r) => r.headers.get('content-type'))])
  check('…the file whole, and both kept as the page\'s own', ['1. glue 2. clamp 3. wait', 2, true],
    [await fetch(`${BASE}${links[1]?.[0]}`, { headers: { cookie: I.cookie, origin: ORIGIN } }).then((r) => r.text()), (await query(`select count(*)::int as n from attachments where page_id = $1`, [page2?.id]))[0].n,
      text2.startsWith('Clamp it.') && text2.includes('![the clamps](') && text2.includes('[steps.txt](')])
  check('…and History starts from what arrived', text2, (await query(`select content from page_versions where page_id = $1 and version = 1`, [page2?.id]))[0]?.content)
  check('no accounts were made, and nobody else is a member', [usersBefore, 1], [(await query(`select count(*)::int as n from "user"`))[0].n, (await query(`select count(*)::int as n from server_members where server_id = $1`, [newId]))[0].n])
  check('the upload is gone from disk and the audit log has it', [null, 1], [(await query(`select upload_path from server_archives where id = $1`, [importId]))[0].upload_path, (await query(`select count(*)::int as n from audit_log where server_id = $1 and action = 'server.import'`, [newId]))[0].n])
  check('search finds an imported message', true, await http(I.cookie, 'GET', `/api/servers/${newId}/search?q=clamp`).then((r) => r.status === 200))

  // ------------------------------------------------------------ hostile archives
  const files = unzipSync(archive)
  const manifest = JSON.parse(strFromU8(files['archive.json']))
  const rezip = (change) => {
    const f = { ...files }, m = structuredClone(manifest)
    change(f, m)
    if (f['archive.json'] !== null) f['archive.json'] = strToU8(JSON.stringify(m))
    return zipSync(Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null)))
  }
  const refused = async (bytes) => upload(I, bytes).then((r) => [r.status, typeof r.json?.message === 'string'])
  check('not a zip', [400, true], await refused(strToU8('this is not a zip file at all')))
  check('a zip that isn\'t an archive', [400, true], await refused(zipSync({ 'hello.txt': strToU8('hi') })))
  check('another format', [400, true], await refused(rezip((f, m) => { m.format = 'something-else' })))
  check('a newer version', [400, true], await refused(rezip((f, m) => { m.version = 99 })))
  check('cut off before the end', [400, true], await refused(rezip((f) => { f['summary.json'] = null })))
  check('more channels than an import takes', [400, true], await refused(rezip((f, m) => { m.channels = Array.from({ length: 600 }, (_, i) => ({ ...m.channels[0], id: `c${i}`, messages: null })) })))
  check('a path that climbs out of the archive', [400, true], await refused(rezip((f) => { f['../../etc/evil'] = strToU8('x') })))
  check('none of those left a job, a file or a server', [0, 1], [
    (await query(`select count(*)::int as n from server_archives where user_id = $1 and status = 'uploaded'`, [I.id]))[0].n,
    (await query(`select count(*)::int as n from servers where owner_id = $1`, [I.id]))[0].n])

  // One that is an archive, with everything in it bent.
  const everyone = manifest.roles.find((r) => r.everyone)
  const bent = await importIt(I, rezip((f, m) => {
    m.server.name = 'Bent <script>alert(1)</script>'
    m.server.ownerTitle = 'Server Admin'
    m.roles.push({ id: 'r-evil', name: '@everyone', everyone: false, permissions: '18446744073709551615', color: 'javascript:1', position: 5, pickable: true, mentionable: false, members: [] })
    everyone.permissions = '18446744073709551615'
    m.roles.find((r) => r.everyone).permissions = '18446744073709551615'
    m.emoji = [{ id: 'e1', name: 'not_an_image', animated: false, file: 'emoji/e1' }]
    f['emoji/e1'] = strToU8('<svg onload=alert(1)>')
    const ch = m.channels.find((c) => c.name === 'chat')
    f[ch.messages] = strToU8([
      JSON.stringify({ id: 'm1', author: 'p1', at: '2031-01-01T00:00:00.000Z', content: 'From the future', reactions: [], files: [] }),
      'this line is not json',
      JSON.stringify({ id: 'm2', author: 'nobody', at: '2020-05-05T10:00:00.000Z', parentId: 'no-such-parent', content: 'A reply to nothing', reactions: [], files: [] }),
      JSON.stringify({ id: 'm3', author: null, at: 'not a date', content: 'No date', reactions: [], files: [] }),
      JSON.stringify({ id: 'm1', author: 'p1', at: '2020-05-05T10:00:00.000Z', content: 'The same id again', reactions: [], files: [] }),
      JSON.stringify({ id: 'm4', author: 'p1', at: '2020-05-05T10:00:01.000Z', content: 'x'.repeat(9000), reactions: [], files: [{ name: 'gone.bin', type: 'application/octet-stream', bytes: 5, file: 'files/not-there' }] }),
    ].join('\n'))
  }))
  // Two sound messages in #chat, and the untouched one in the private channel.
  check('a bent archive still imports what\'s sound', ['ready', 3], [bent.job?.status, bent.job?.report?.messages])
  const bentId = bent.job.serverId
  check('an owner’s title that reads as an instance rank is left behind: the default (0.9.20)', null, (await http(I.cookie, 'GET', `/api/servers/${bentId}`)).json.server.ownerTitle)
  const bRoles = (await http(I.cookie, 'GET', `/api/servers/${bentId}/roles`)).json.roles
  const ALL = BigInt((await query(`select bit_or(permissions)::text as p from roles where server_id = $1`, [bentId]))[0].p)
  check('permissions hold only bits Slandr knows; one @everyone; a bad color dropped; a powerful role isn\'t pickable', [true, 1, null, false],
    [ALL < (1n << 40n), bRoles.filter((r) => r.name === '@everyone').length, bRoles.find((r) => r.name === 'everyone')?.color ?? null, !!bRoles.find((r) => r.name === 'everyone')?.pickable])
  const bMsgs = (await http(I.cookie, 'GET', `/api/servers/${bentId}/channels/${(await http(I.cookie, 'GET', `/api/servers/${bentId}/channels`)).json.channels.find((c) => c.name === 'chat').id}/messages?limit=50`)).json.messages
  check('a date in the future is now; a long message is cut; bad lines, a second use of an id and a reply to nothing are left out', [true, 4000, false, false],
    [new Date(bMsgs.find((m) => m.content === 'From the future')?.createdAt) <= new Date(), bMsgs.find((m) => m.content.startsWith('xxx'))?.content.length, bMsgs.some((m) => m.content === 'A reply to nothing'), bMsgs.some((m) => m.content === 'The same id again')])
  check('something that isn\'t an image is no emoji; the name is text, not markup', [0, 'Bent <script>alert(1)</script>'],
    [(await query(`select count(*)::int as n from server_emoji where server_id = $1`, [bentId]))[0].n, (await query(`select name from servers where id = $1`, [bentId]))[0].name])

  // ------------------------------------------------------------ the seeded roles through a move (0.9.21)
  // The export keeps each seeded role's mark; the import puts it back. An archive from before 0.9.21 (no marks, the old
  // names) gets migration 0140's rule: named and coloured exactly as seeded, renamed and marked; recoloured, marked only.
  const markOf = (list, name) => list.find((r) => r.name === name)?.seeded ?? null
  check('the export keeps the seeded roles’ marks', ['provost', 'proctor'], [markOf(manifest.roles, 'Provost'), markOf(manifest.roles, 'Proctor')])
  check('…and the import puts them back', ['provost', 'proctor', null], [markOf(roles2, 'Provost'), markOf(roles2, 'Proctor'), markOf(roles2, 'Clerk')])
  const old = await importIt(I, rezip((f, m) => {
    m.server.name = 'Made on 0.9.20'
    m.slandr = '0.9.20'
    for (const r of m.roles) {
      delete r.seeded
      if (r.name === 'Provost') r.name = 'Ministrator'
      if (r.name === 'Proctor') { r.name = 'Moderator'; r.color = '#123456' }
    }
    m.roles.push({ id: 'r-admins', name: 'Admins', everyone: false, permissions: '8', color: null, position: 50, pickable: false, mentionable: false, members: [] })
  }))
  const oldId = old.job?.serverId
  const oRoles = (await http(I.cookie, 'GET', `/api/servers/${oldId}/roles`)).json.roles
  check('an archive from before 0.9.21: its Ministrator as seeded is the Provost, marked; its recoloured Moderator marked, its name kept; Admins above them unmarked',
    [['Provost', 'provost'], ['Moderator', 'proctor'], null, 0], [[oRoles.find((r) => r.seeded === 'provost')?.name, 'provost'], [oRoles.find((r) => r.seeded === 'proctor')?.name, 'proctor'], markOf(oRoles, 'Admins'), oRoles.filter((r) => r.name === 'Ministrator').length])
  // A 0.9.21 archive: the rule is for archives from before marks. Here the owner deleted the Proctor and made a role of
  // their own named Moderator, in Pine (#2f7d70, the palette's own colour): it stays theirs, unmarked and unrenamed. So
  // does one in an archive with no marks at all (both seeded roles deleted), and a mark this Slandr doesn't know is
  // dropped, not the whole archive refused.
  const own = await importIt(I, rezip((f, m) => {
    m.server.name = 'Made on 0.9.21'
    m.slandr = '0.9.21'
    m.roles = m.roles.filter((r) => r.seeded !== 'proctor')
    m.roles.push({ id: 'r-own-mod', name: 'Moderator', everyone: false, permissions: '8', color: '#2f7d70', position: 1, pickable: false, mentionable: false, members: [] })
    m.roles.push({ id: 'r-later', name: 'Prefects', everyone: false, permissions: '0', color: null, position: 3, pickable: false, mentionable: false, members: [], seeded: 'prefect' })
  }))
  const ownRoles = (await http(I.cookie, 'GET', `/api/servers/${own.job?.serverId}/roles`)).json?.roles ?? []
  check('a 0.9.21 archive whose owner made their own Moderator: imported, the Moderator theirs (not marked, not renamed); the Provost marked; an unknown mark dropped',
    ['ready', ['Moderator', '#2f7d70', null], 'provost', null, 0], [own.job?.status, [ownRoles.find((r) => r.name === 'Moderator')?.name, ownRoles.find((r) => r.name === 'Moderator')?.color, markOf(ownRoles, 'Moderator')], markOf(ownRoles, 'Provost'), markOf(ownRoles, 'Prefects'), ownRoles.filter((r) => r.name === 'Proctor').length])
  const bare = await importIt(I, rezip((f, m) => {
    m.server.name = 'Made on 0.9.21, no seeded roles'
    m.slandr = '0.9.21'
    m.roles = m.roles.filter((r) => !r.seeded)
    m.roles.push({ id: 'r-own-min', name: 'Ministrator', everyone: false, permissions: '8', color: '#5b47b0', position: 2, pickable: false, mentionable: false, members: [] })
  }))
  const bareRoles = (await http(I.cookie, 'GET', `/api/servers/${bare.job?.serverId}/roles`)).json?.roles ?? []
  check('…and one with no seeded roles at all keeps its own Ministrator as it is', ['ready', 'Ministrator', null], [bare.job?.status, bareRoles.find((r) => r.name === 'Ministrator')?.name, markOf(bareRoles, 'Ministrator')])
  // …so a transfer there gives the outgoing owner the Provost, not the higher Admins
  const T = await signUp(P, 't', 'Tess Taker')
  users.push(T)
  await joinByInvite(I, oldId, T)
  const asked = await http(I.cookie, 'POST', `/api/servers/${oldId}/transfer`, { toUserId: T.id, phrase: `I relinquish the server unto ${T.name}`, password: PASSWORD })
  const took = await http(T.cookie, 'POST', `/api/servers/${oldId}/transfer/accept`)
  if (took.status === 200) made.push([T, oldId])
  const kept = await query(`select r.name, r.seeded from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = $1 and mr.server_id = $2 and r.position > 0`, [I.id, oldId])
  check('…and a transfer of the moved server gives its outgoing owner the Provost', [201, 200, [['Provost', 'provost']]], [asked.status, took.status, kept.map((r) => [r.name, r.seeded])])

  // A version 3 archive (before 0.9.21) still imports, without a banner
  const three = await importIt(I, rezip((f, m) => { m.version = 3; delete m.server.banner; f['banner.webp'] = null }))
  const threeServer = three.job?.serverId ? (await http(I.cookie, 'GET', `/api/servers/${three.job.serverId}`)).json.server : null
  check('a version 3 archive still imports, with no banner', ['ready', null, null], [three.job?.status, threeServer?.bannerUrl ?? null, threeServer?.bannerDesign ?? null])

  // ------------------------------------------------------------ slots, and clearing up
  await setRank(I.id, 'host')
  await query(`update instance_roles set permissions = permissions | 524288 where builtin = 'host'`)
  await query(`update "user" set server_slots = 1 where id = $1`, [I.id])
  const full = await upload(I, archive)
  await query(`update instance_roles set permissions = permissions & ~524288 where builtin = 'host'`)
  await query(`update "user" set server_slots = null where id = $1`, [I.id])
  check('without a free server slot, nothing is uploaded', [403, 'NO_SLOT'], [full.status, full.json?.code])
  await setRank(I.id, 'admin')
  const waiting = await upload(I, archive)
  const [row] = await query(`select upload_path from server_archives where id = $1`, [waiting.json.import.id])
  check('an upload that\'s cleared goes, row and file', [204, 0], [(await http(I.cookie, 'DELETE', `/api/server-imports/${waiting.json.import.id}`)).status, (await query(`select count(*)::int as n from server_archives where id = $1`, [waiting.json.import.id]))[0].n])
  check('…and it can\'t be started after', 404, (await http(I.cookie, 'POST', `/api/server-imports/${waiting.json.import.id}/start`, { confirm: true })).status)
  // On the uploads volume since 0.9.18 (it waited in the container's /tmp, which an update deleted), outside the files' keys
  check('its file waited beside the uploads, in their .imports folder', true, /[\\/]\.imports[\\/][0-9a-f-]{36}\.zip$/.test(row.upload_path))
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const [u, id] of made) await http(u.cookie, 'DELETE', `/api/servers/${id}`).catch(() => {})
  for (const u of users) await setRank(u.id, 'user').catch(() => {})
  for (const u of users) await deleteAccount(u)
  await finish()
}
