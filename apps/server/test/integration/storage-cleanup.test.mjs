// 0.9.18, cleaning up from Instance admin → Storage (lib/storageCleanup.ts, lib/storageRefs.ts). Each cleanup asks the
// same question twice: the preview (how many, how big, how many a legal hold keeps) and the run, which removes what
// the preview counted, a batch at a time, and is refused when there's more than 5% more now. A channel held by a
// plugin's guard (the test plugin's, SLANDR_PLUGINS) is counted and kept. A removed file leaves its message with the
// name and size it had, and its address answers 410. Direct messages are their own cleanup, never in "every server".
// A stop between batches keeps what was done. The audit log is cleaned by the Creator alone, a year old at least, and
// never the cleanup's own entries. Files nothing refers to: the registry finds them (a second process on a folder of
// its own, with planted files and real rows), and the run removes only them; and a source check fails when a write
// uses a prefix the registry doesn't know. Test rows are dated 2015, and cleaned "older than 5 years", so nothing of
// the instance's own is in their way.
import crypto from 'node:crypto'
import path from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, PASSWORD, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, emit, sleep, query, setRank, joinByInvite, envVar } from './helpers.mjs'

const P = 'it-clean'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const ORPHAN_AGE = 'slandr:test:storage-orphan-age'
// …and the keys a test's orphan run may take (0.9.18): only what this suite planted
const ORPHAN_ONLY = 'slandr:test:storage-orphan-only'
const OLD = '2015-01-01T00:00:00Z'
const users = [], sockets = [], servers = [], cleanups = [], conversations = []
const until = async (test, ms = 30000) => { for (let t = 0; t < ms; t += 100) { const v = await test(); if (v) return v; await sleep(100) } return null }

/** A multipart POST of one file. */
async function post(user, url, bytes, name = 'note.txt', type = 'text/plain', fields = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const sharpPng = () => createRequire(`${REPO}/apps/server/package.json`)('sharp')({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer()
const fetched = async (user, url) => (await fetch(`${BASE}${url}`, { headers: { cookie: user.cookie, origin: ORIGIN } })).status

const [held] = await query(`select id from instance_jobs where lane = 'storage' and status in ('queued', 'running')`)
if (held) {
  console.log('  SKIP  a job of the instance\'s own holds the storage lane; try again when it ends')
  await finish()
}

try {
  // ------------------------------------------------------------ the source check
  // Every prefix a write uses is in the registry (a prefix missing there would never be swept, and a new kind of file
  // is a line to add to lib/storageRefs.ts)
  const src = path.join(REPO, 'apps/server/src')
  const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.ts')).map((f) => path.join(src, f))
  const registry = [...readFileSync(path.join(src, 'lib/storageRefs.ts'), 'utf8').matchAll(/^ {2}(\w+): \{ referenced/gm)].map((m) => m[1])
  const used = new Set()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const writes = /(?:storage|getStorage\(\))\.(?:put|putFile)\(/
    if (!writes.test(text)) continue
    // A key written out in the call, or a variable it was built in (followed through `${folder}/file`)
    const prefixOf = (name, depth = 0) => {
      const decl = new RegExp(`(?:const|let) ${name} = \`([^\`]*)\``).exec(text)?.[1] ?? new RegExp(`[,{]\\s*${name} = \`([^\`]*)\``).exec(text)?.[1]
      if (!decl || depth > 3) return null
      const inner = /^\$\{(\w+)\}/.exec(decl)
      return inner ? prefixOf(inner[1], depth + 1) : /^(\w+)\//.exec(decl)?.[1] ?? null
    }
    for (const line of text.split('\n').filter((l) => writes.test(l))) {
      for (const m of line.matchAll(/\.(?:put|putFile)\(\s*`(\w+)\//g)) used.add(m[1])
      for (const m of line.matchAll(/\.(?:put|putFile)\(\s*(\w+)\b/g)) { const p = prefixOf(m[1]); if (p) used.add(p) }
    }
  }
  const media = readFileSync(path.join(src, 'lib/media.ts'), 'utf8').match(/export type MediaKind = ([^\n]+)/)?.[1]
  for (const m of (media ?? '').matchAll(/'(\w+)'/g)) used.add(m[1])
  for (const m of readFileSync(path.join(src, 'lib/themes.ts'), 'utf8').matchAll(/fontKey = [^`]*`(\w+)\//g)) used.add(m[1])
  check('the source check: every prefix a write uses is in the registry', [], [...used].filter((p) => !registry.includes(p)).sort())
  check('…and it found the ones there are (attachments, the pictures, sounds, themes, previews, exports, archives, reports\' pictures, tours, badges\' pictures)', true,
    ['attachments', 'avatars', 'emoji', 'sounds', 'themes', 'previews', 'exports', 'archives', 'reports', 'tours', 'badges'].every((p) => used.has(p)))

  // ------------------------------------------------------------ the people and their files
  // Ada: an Admin. Cleo: the Creator. Owen: owns Cleanup Server, with #general and #held. Uma: a member there.
  const A = await signUp(P, 'ada', 'Ada Admin'), C = await signUp(P, 'cleo', 'Cleo Creator'), O = await signUp(P, 'owen', 'Owen Owner'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(A, C, O, U)
  await setRank(A.id, 'admin')
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  const made = (await http(O.cookie, 'POST', '/api/servers', { name: `Cleanup Server ${Date.now()}` })).json
  const serverId = made.server.id, general = made.defaultChannelId
  servers.push([O, serverId])
  const heldChannel = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'held', type: 'text' })).json?.channel?.id
  await joinByInvite(O, serverId, U)
  const so = await connect(O)
  sockets.push(so)
  const send = async (channelId, sizes) => {
    const ids = []
    for (const [i, size] of sizes.entries()) ids.push((await post(O, `/api/attachments?channelId=${channelId}`, Buffer.alloc(size, i + 1), `file-${size}.txt`)).json.attachment.id)
    await emit(so, 'message:send', { channelId, content: `${sizes.length} files`, attachmentIds: ids, nonce: crypto.randomUUID() })
    const [{ message_id: messageId }] = await query(`select message_id from attachments where id = $1`, [ids[0]])
    return { ids, messageId }
  }
  const kept = await send(general, [1000, 3000])
  const hold = await send(heldChannel, [500])
  const dmChannel = (await http(O.cookie, 'POST', '/api/dms', { userId: U.id })).json.channelId
  conversations.push(dmChannel)
  const inDm = await send(dmChannel, [700])
  const allIds = [...kept.ids, ...hold.ids, ...inDm.ids]
  await query(`update attachments set created_at = $2 where id = any($1::uuid[])`, [allIds, OLD])

  // A legal hold on #held, through the test module's guard, where it's loaded
  const moduleLoaded = (await http(null, 'GET', '/api/plugins/test-plugin/ping')).status === 200
  if (moduleLoaded) {
    await http(null, 'POST', '/api/plugins/test-plugin/hold', { channelId: heldChannel })
    // …and one file in #general held on its own: a guard that holds only when asked about that file alone
    await http(null, 'POST', '/api/plugins/test-plugin/hold-item', { id: kept.ids[1] })
    cleanups.push(() => http(null, 'DELETE', `/api/plugins/test-plugin/hold-item/${kept.ids[1]}`))
  }
  else console.log('  SKIP  the legal hold (the test plugin isn\'t loaded: SLANDR_PLUGINS=./test/plugin/index.mjs)')
  const eventsBefore = moduleLoaded ? (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.length : 0

  // ------------------------------------------------------------ the preview
  const preview = (u, body) => http(u.cookie, 'POST', '/api/instance/storage/cleanup/preview', body)
  const runIt = (u, body) => http(u.cookie, 'POST', '/api/instance/storage/cleanup', body)
  const job = (u, id, ms) => until(async () => { const j = (await http(u.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job; return j && !['queued', 'running'].includes(j.status) ? j : null }, ms)
  const ours = { what: 'attachments', olderThan: '5y', serverIds: [serverId] }
  const p1 = (await preview(A, ours)).json
  const heldWhere = (p) => p.heldIn.map((h) => `${h.channel}: ${h.reason}`).sort()
  check('the preview, attachments older than 5 years in Cleanup Server: #general\'s files; #held\'s one held, and a file in #general held on its own, each asked about alone',
    moduleLoaded ? [1, 1000, 2, ['chat: This file is on legal hold.', 'held: This channel is on legal hold.']] : [3, 4500, 0, undefined],
    [p1.count, p1.bytes, p1.held, moduleLoaded ? heldWhere(p1) : undefined])
  check('…every server: the same (nothing of the instance\'s own is that old), and never the direct message\'s file', [p1.count, p1.bytes],
    [(await preview(A, { what: 'attachments', olderThan: '5y' })).json?.count, (await preview(A, { what: 'attachments', olderThan: '5y' })).json?.bytes])
  check('…direct messages and groups are their own row: the one file', [1, 700], [(await preview(A, { what: 'dm-attachments', olderThan: '5y' })).json?.count, (await preview(A, { what: 'dm-attachments', olderThan: '5y' })).json?.bytes])
  check('refused: no age for attachments, servers for another row, an audit log younger than a year', [400, 400, 400],
    [(await preview(A, { what: 'attachments' })).status, (await preview(A, { what: 'downloads', serverIds: [serverId] })).status, (await preview(C, { what: 'audit', olderThan: '6m' })).status])
  check('…and for a member', 403, (await preview(U, ours)).status)

  // ------------------------------------------------------------ the run
  const stale = await runIt(A, { ...ours, expect: { count: 0, bytes: 0 } })
  check('a run that would remove more than its preview said: 409, with the new numbers', [409, 'PREVIEW_CHANGED', p1.count], [stale.status, stale.json?.code, stale.json?.preview?.count])
  const started = await runIt(A, { ...ours, expect: { count: p1.count, bytes: p1.bytes } })
  check('the run as previewed: 202, a cleanup in the storage lane', [202, 'storage', 'cleanup'], [started.status, started.json?.job?.lane, started.json?.job?.kind])
  const done = await job(A, started.json.job.id)
  check('…it removes what the preview counted, no more: the same count and bytes, the held one kept', ['done', p1.count, p1.bytes, p1.held], [done?.status, done?.result?.count, done?.result?.bytes, done?.result?.held])
  const rows = await query(`select id, removed_at is not null as removed, removed_reason, storage_key from attachments where id = any($1::uuid[]) order by bytes`, [allIds])
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
  check('…#general\'s files are marked removed to make room, their keys gone; #held\'s and the direct message\'s stay',
    [[true, 'room', null], moduleLoaded ? [false, null, true] : [true, 'room', null], moduleLoaded, false],
    [[byId[kept.ids[0]].removed, byId[kept.ids[0]].removed_reason, byId[kept.ids[0]].storage_key], [byId[kept.ids[1]].removed, byId[kept.ids[1]].removed_reason, moduleLoaded ? !!byId[kept.ids[1]].storage_key : byId[kept.ids[1]].storage_key], !byId[hold.ids[0]].removed, byId[inDm.ids[0]].removed])
  const list = (await http(O.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json
  const message = (list.messages ?? list).find((m) => m.attachments?.some((a) => a.id === kept.ids[0]))
  const marker = message?.attachments.find((a) => a.id === kept.ids[0])
  check('the message stays, its file a marker: the name and size it had, removed to make room, no preview', [true, 'file-1000.txt', 1000, 'room', null, true],
    [!!message, marker?.filename, marker?.bytes, marker?.removed?.reason, marker?.previewUrl, Math.abs(new Date(marker?.removed?.at) - Date.now()) < 60_000])
  check('…its address answers 410; #held\'s still serves', [410, moduleLoaded ? 200 : 410], [await fetched(O, marker.url), await fetched(O, `/api/attachments/${hold.ids[0]}/file-500.txt`)])
  const [entry] = await query(`select details from audit_log where actor_id = $1 and action = 'storage.cleanup' order by created_at desc limit 1`, [A.id])
  check('the audit log: who ran it, what, how old, which servers, what went and what was held', ['attachments', '5y', [made.server.name], p1.count, p1.bytes, p1.held],
    [entry?.details.what, entry?.details.olderThan, entry?.details.servers, entry?.details.count, entry?.details.bytes, entry?.details.held])
  if (moduleLoaded) {
    const heard = (await http(null, 'GET', '/api/plugins/test-plugin/events')).json.events.slice(eventsBefore).filter((e) => e.event === 'deleting' && e.reason === 'cleanup')
    check('a module hears what goes, as deleting, cleanup; never a held file', [[kept.ids[0]], false],
      [heard.flatMap((e) => e.ids).sort(), heard.some((e) => e.ids.includes(hold.ids[0]) || e.ids.includes(kept.ids[1]))])
  }
  check('…and the preview now finds nothing more to remove', 0, (await preview(A, ours)).json?.count)

  // ------------------------------------------------------------ a removed file elsewhere
  check('a removed picture\'s smaller copy answers 410 too', 410, await fetched(O, `${marker.url}?preview=1`))
  const forwarded = await http(O.cookie, 'POST', `/api/messages/${kept.messageId}/forward`, { to: [general] })
  const copy = forwarded.json?.results?.[0]?.messageId
  check('forwarding a message with a removed file: it goes, without the file', [200, true, 0],
    [forwarded.status, !!copy, copy ? (await query(`select count(*)::int as n from attachments where message_id = $1 and filename = 'file-1000.txt'`, [copy]))[0].n : -1])
  // (the copy keeps its file's date: it would count in the cleanups below)
  if (copy) await query(`delete from messages where id = $1`, [copy])
  const goneOnly = await send(general, [300])
  await query(`update attachments set removed_at = now(), removed_reason = 'room', storage_key = null, preview_key = null where id = $1`, [goneOnly.ids[0]])
  await query(`update messages set content = '' where id = $1`, [goneOnly.messageId])
  const nothing = await http(O.cookie, 'POST', `/api/messages/${goneOnly.messageId}/forward`, { to: [general] })
  check('…a message that was only a removed file: 410, said plainly', [410, 'REMOVED_FOR_ROOM'], [nothing.status, nothing.json?.code])
  const gifUp = (await post(O, `/api/attachments?channelId=${general}`, await sharpPng(), 'g.png', 'image/png')).json.attachment
  await emit(so, 'message:send', { channelId: general, content: 'a picture', attachmentIds: [gifUp.id], nonce: crypto.randomUUID() })
  await query(`update attachments set removed_at = now(), removed_reason = 'room', storage_key = null, preview_key = null where id = $1`, [gifUp.id])
  check('saving a removed picture as a GIF: 410', 410, (await http(O.cookie, 'POST', '/api/gifs/mine/save', { attachmentId: gifUp.id })).status)
  await http(O.cookie, 'POST', `/api/servers/${serverId}/export`, { includeFiles: true })
  const archived = await until(async () => { const e = (await http(O.cookie, 'GET', `/api/servers/${serverId}/export`)).json?.export; return e && e.status !== 'working' ? e : null })
  check('a server archive with files, some removed to make room: made', 'ready', archived?.status)

  // ------------------------------------------------------------ a stop between batches
  // 4,000 files (rows naming files that were never written: removing them is quick), stopped after the first batch
  await query(`insert into attachments (message_id, channel_id, uploader_id, storage_key, filename, content_type, bytes, created_at)
    select $1, $2::uuid, $3, 'attachments/' || $2::text || '/stop' || g || '/file', 'stop-' || g, 'text/plain', 10, $4 from generate_series(1, 4000) g`, [kept.messageId, general, O.id, OLD])
  const p2 = (await preview(A, ours)).json
  const second = await runIt(A, { ...ours, expect: { count: p2.count, bytes: p2.bytes } })
  await until(async () => ((await http(A.cookie, 'GET', `/api/instance/jobs/${second.json.job.id}`)).json?.job?.progress?.done ?? 0) >= 500, 20000)
  const asked = await http(A.cookie, 'POST', `/api/instance/jobs/${second.json.job.id}/stop`)
  const halted = await job(A, second.json.job.id)
  const [{ n: removedNow }] = await query(`select count(*)::int as n from attachments where message_id = $1 and filename like 'stop-%' and removed_at is not null`, [kept.messageId])
  check('a stop: asked (200), the run ends stopped between batches, with what it did', [4000, 200, 'stopped', true, true],
    [p2.count, asked.status, halted?.status, halted?.result?.count >= 500 && halted?.result?.count < 4000, halted?.result?.stopped])
  check('…what\'s done stays done: the files it removed are marked, the rest are still there', [halted?.result?.count, 4000 - halted?.result?.count],
    [removedNow, (await query(`select count(*)::int as n from attachments where message_id = $1 and filename like 'stop-%' and removed_at is null`, [kept.messageId]))[0].n])
  const [stoppedEntry] = await query(`select details from audit_log where actor_id = $1 and action = 'storage.cleanup' order by created_at desc limit 1`, [A.id])
  check('…and the audit log says it stopped partway', ['stopped', removedNow], [stoppedEntry?.details.ended, stoppedEntry?.details.count])
  await query(`delete from attachments where message_id = $1 and filename like 'stop-%'`, [kept.messageId])

  // ------------------------------------------------------------ direct messages
  const pd = (await preview(A, { what: 'dm-attachments', olderThan: '5y' })).json
  const dmRun = await job(A, (await runIt(A, { what: 'dm-attachments', olderThan: '5y', expect: pd })).json.job.id)
  check('direct messages: their own run removes the one file, and the conversation keeps its marker', ['done', 1, true],
    [dmRun?.status, dmRun?.result?.count, (await query(`select removed_at is not null as r from attachments where id = $1`, [inDm.ids[0]]))[0].r])

  // ------------------------------------------------------------ avatars of deactivated accounts
  const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer()
  await post(U, '/api/users/me/avatar', png, 'me.png', 'image/png')
  const [{ image }] = await query(`select image from "user" where id = $1`, [U.id])
  await query(`update "user" set deactivated_at = now() where id = $1`, [U.id])
  const pa = (await preview(A, { what: 'avatars' })).json
  check('a deactivated account\'s avatar: counted, with its size', [true, true], [pa.count >= 1, pa.bytes > 0])
  const avatarRun = await job(A, (await runIt(A, { what: 'avatars', expect: pa })).json.job.id)
  check('…removed: the account keeps its name, loses its picture, and the file is gone', ['done', null, 'Uma Reyes', 404],
    [avatarRun?.status, (await query(`select image from "user" where id = $1`, [U.id]))[0].image, (await query(`select name from "user" where id = $1`, [U.id]))[0].name, await fetched(A, image)])
  await query(`update "user" set deactivated_at = null where id = $1`, [U.id])

  // ------------------------------------------------------------ the audit log: the Creator's, a year at least
  const planted = (await query(`insert into audit_log (actor_id, category, action, details, created_at) values
    ($1, 'access', 'it-clean.one', '{}', $2), ($1, 'access', 'it-clean.two', '{}', $2), ($1, 'access', 'storage.cleanup', '{"what":"orphans"}', $2) returning id, action`, [C.id, OLD]))
  // An entry of a server's own audit log, as old: that server's to keep
  const [serverEntry] = await query(`insert into audit_log (actor_id, server_id, category, action, details, created_at) values ($1, $2, 'moderation', 'it-clean.server', '{}', $3) returning id`, [C.id, serverId, OLD])
  check('the audit log: an Admin is refused, with why', [403, 'CREATOR_ONLY'], [(await preview(A, { what: 'audit', olderThan: '5y' })).status, (await preview(A, { what: 'audit', olderThan: '5y' })).json?.code])
  const pAudit = (await preview(C, { what: 'audit', olderThan: '5y' })).json
  check('…the Creator\'s preview: the instance\'s two old entries, never the cleanup\'s own or a server\'s', 2, pAudit.count)
  const auditRun = await job(C, (await runIt(C, { what: 'audit', olderThan: '5y', expect: pAudit })).json.job.id)
  check('…run: the two gone, the cleanup\'s entry and the server\'s kept, and a new one for this run', ['done', 2, ['storage.cleanup'], 1, true],
    [auditRun?.status, auditRun?.result?.count, (await query(`select action from audit_log where id = any($1::uuid[])`, [planted.map((r) => r.id)])).map((r) => r.action),
      (await query(`select 1 from audit_log where id = $1`, [serverEntry.id])).length,
      (await query(`select 1 from audit_log where actor_id = $1 and action = 'storage.cleanup' and details->>'what' = 'audit'`, [C.id])).length === 1])

  // ------------------------------------------------------------ data downloads waiting to be collected
  await http(O.cookie, 'POST', '/api/users/me/export')
  const ready = await until(async () => ((await http(O.cookie, 'GET', '/api/users/me/export')).json?.export?.status === 'ready' ? true : null))
  const pDown = (await preview(A, { what: 'downloads' })).json
  check('a data download (of someone whose files were removed to make room), ready: counted now, whatever its age', [true, true, true], [!!ready, pDown.count >= 1, pDown.bytes > 0])
  const downRun = await job(A, (await runIt(A, { what: 'downloads', expect: pDown })).json.job.id)
  check('…removed: whoever asked for it can ask again', ['done', null], [downRun?.status, (await http(O.cookie, 'GET', '/api/users/me/export')).json?.export ?? null])

  // ------------------------------------------------------------ files nothing refers to: the registry
  // A second process from this checkout, with the disk driver on a folder of its own: files planted at keys real rows
  // name, true orphans under every prefix, and what must be left (young files, a half-written one, a prefix the
  // registry doesn't know, an import being uploaded), then findOrphans asked
  // A GIF as a message carries it: its address in the text, posted, forwarded (the forward copies the text) and
  // held for a moderator (the held message keeps it); a key is given without /media/, any of the three may be left out
  async function postedGifRows(posted, forwarded, held) {
    // (as apps send it: whole, with an instance's address in front and a query after, among other words; or with spaces before)
    if (posted) await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3)`, [general, O.id, `First try  https://chat.example.com/media/${posted}?v=2 :)`])
    if (forwarded) {
      const [m] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, '') returning id`, [general, O.id])
      await query(`insert into message_forwards (message_id, source_channel_id, author_name, content, sent_at) values ($1, $2, 'Gone Person', $3, now())`, [m.id, general, `  /media/${forwarded}`])
    }
    if (held) await query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name) values ($1, $2, $3, $4, $5, 'filter', 'it-clean')`, [serverId, general, O.id, crypto.randomUUID(), `/media/${held}`])
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'slandr-orphans-'))
  const uploads = path.join(dir, 'uploads')
  const hex = () => crypto.randomBytes(16).toString('hex')
  const DAY = 86_400_000
  const plant = (key, age) => { const f = path.join(uploads, key); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, 'x'); const t = new Date(Date.now() - age); utimesSync(f, t, t); return key }
  const refAttachment = `attachments/${general}/${hex()}/file`
  await query(`insert into attachments (message_id, channel_id, uploader_id, storage_key, filename, content_type, bytes) values ($1, $2, $3, $4, 'kept.txt', 'text/plain', 1)`, [kept.messageId, general, O.id, refAttachment])
  const ownAvatar = `avatars/${O.id}/${hex()}`
  await query(`update server_members set avatar = $3 where server_id = $1 and user_id = $2`, [serverId, O.id, `/media/${ownAvatar}.anim.webp`])
  const previewKey = `previews/${hex()}.webp`
  await query(`insert into link_previews (url, ok, thumbnail_key) values ($1, true, $2)`, [`https://it-clean.test/${hex()}`, previewKey])
  const exportKey = `exports/${O.id}/${crypto.randomUUID()}.zip`
  await query(`insert into data_exports (user_id, status, file_key, size) values ($1, 'ready', $2, 1)`, [O.id, exportKey])
  const [theme] = await query(`insert into instance_themes (name, theme) values ($1, $2) returning id`, [`it-clean ${hex()}`, JSON.stringify({ slandrTheme: 2, name: 'x', fonts: [{ family: 'X', file: 'fonts/kept.woff2' }] })])
  cleanups.push(() => query(`delete from instance_themes where id = $1`, [theme.id]))
  const importKept = path.join(uploads, '.imports', `${crypto.randomUUID()}.zip`)
  await query(`insert into server_archives (kind, user_id, status, upload_path) values ('import', $1, 'uploaded', $2)`, [O.id, importKept])
  const refs = [plant(refAttachment, 2 * DAY), plant(`${ownAvatar}.anim.webp`, 2 * DAY), plant(`${ownAvatar}.webp`, 2 * DAY), plant(previewKey, 2 * DAY), plant(exportKey, 2 * DAY), plant(`themes/${theme.id}/kept.woff2`, 2 * DAY), plant(path.relative(uploads, importKept), 2 * DAY)]
  const orphans = ['attachments', 'avatars', 'icons', 'banners', 'emoji', 'gifs'].map((p) => plant(p === 'attachments' ? `attachments/${general}/${hex()}/file` : `${p}/${O.id}/${hex()}.webp`, 2 * DAY))
  orphans.push(plant(`sounds/${serverId}/${hex()}.mp3`, 2 * DAY), plant(`themes/${crypto.randomUUID()}/gone.woff2`, 2 * DAY), plant(`previews/${hex()}.webp`, 2 * DAY),
    plant(`exports/${O.id}/${crypto.randomUUID()}.zip`, 2 * DAY), plant(`archives/${serverId}/${crypto.randomUUID()}.zip`, 2 * DAY),
    plant(`avatars/${O.id}/${hex()}.webp.4242.tmp`, 2 * 3_600_000), plant(`.imports/${crypto.randomUUID()}.zip`, 2 * DAY))
  const left = [plant(`emoji/${O.id}/${hex()}.webp`, 60_000), plant(`attachments/${general}/${hex()}/file.4343.tmp`, 10 * 60_000), plant(`unknown/${hex()}.bin`, 3 * DAY),
    plant(`.imports/${crypto.randomUUID()}.zip`, 60_000), plant(`.imports/${crypto.randomUUID()}.tmp`, 2 * 3_600_000)]
  // A reported person's picture as a report keeps it (0.9.18): named by the report's snapshot or a reporter's look
  const [rep] = await query(`insert into reports (scope, kind, reason, snapshot) values ('instance', 'user', 'spam', '{}'::jsonb) returning id`)
  cleanups.push(() => query(`delete from reports where id = $1`, [rep.id]))
  const repFirst = `reports/${rep.id}/${hex()}.webp`, repLater = `reports/${rep.id}/${hex()}.webp`
  await query(`update reports set snapshot = $2 where id = $1`, [rep.id, JSON.stringify({ name: 'x', picture: repFirst })])
  await query(`insert into report_reporters (report_id, reporter_id, reason, profile) values ($1, $2, 'spam', $3)`, [rep.id, O.id, JSON.stringify({ name: 'x', bio: null, image: null, picture: repLater, at: new Date().toISOString() })])
  refs.push(plant(repFirst, 2 * DAY), plant(repLater, 2 * DAY))
  orphans.push(plant(`reports/${rep.id}/${hex()}.webp`, 2 * DAY))
  // A public server's tour video and its poster (0.9.19): named by its server_tours row; another tour file is an orphan
  const tourVideo = `tours/${serverId}/${hex()}.mp4`, tourPoster = `tours/${serverId}/${hex()}.webp`
  await query(`insert into server_tours (server_id, video_url, poster_url, content_type, duration_ms, bytes) values ($1, $2, $3, 'video/mp4', 1000, 1)`, [serverId, `/media/${tourVideo}`, `/media/${tourPoster}`])
  cleanups.push(() => query(`delete from server_tours where server_id = $1`, [serverId]))
  refs.push(plant(tourVideo, 2 * DAY), plant(tourPoster, 2 * DAY))
  orphans.push(plant(`tours/${serverId}/${hex()}.webm`, 2 * DAY))
  // A badge's picture (0.9.19, part nine): named by its badges row; another under badges/ is an orphan
  const badgePicture = `badges/${serverId}/${hex()}.webp`
  const [badgeRow] = await query(`insert into badges (server_id, name, picture) values ($1, $2, $3) returning id`, [serverId, `it-clean ${hex().slice(0, 8)}`, `/media/${badgePicture}`])
  cleanups.push(() => query(`delete from badges where id = $1`, [badgeRow.id]))
  refs.push(plant(badgePicture, 2 * DAY))
  orphans.push(plant(`badges/instance/${hex()}.webp`, 2 * DAY))
  // GIFs posted in messages (0.9.18): a message's text is the GIF's address alone, and once its saved row and its owner
  // are gone (an account or a server deleted) nothing else names it. Posted (an animation and its still), forwarded, and
  // held for a moderator, each from an owner that no longer exists; a GIF nobody posted beside them is an orphan
  const goneOwner = crypto.randomUUID()
  const postedGif = `gifs/${goneOwner}/${hex()}`, forwardedGif = `gifs/${goneOwner}/${hex()}.webp`, heldGif = `gifs/${goneOwner}/${hex()}.webp`
  await postedGifRows(postedGif + '.anim.webp', forwardedGif, heldGif)
  refs.push(plant(`${postedGif}.anim.webp`, 2 * DAY), plant(`${postedGif}.webp`, 2 * DAY), plant(forwardedGif, 2 * DAY), plant(heldGif, 2 * DAY))
  orphans.push(plant(`gifs/${goneOwner}/${hex()}.anim.webp`, 2 * DAY))
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { findOrphans } = await import('./src/lib/storageRefs.ts')
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const found = []
    for await (const part of findOrphans(getDb(), { batch: 3 })) for (const o of part) found.push(o.imports ? 'IMPORTS' + o.key : o.key)
    await closeDb()
    console.log('ORPHANS ' + JSON.stringify(found))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, STORAGE_DRIVER: 'disk', UPLOADS_DIR: uploads, DATABASE_URL: envVar('DATABASE_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') ?? 'x'.repeat(40) } })
  const found = JSON.parse(/ORPHANS (.*)/.exec(run.stdout)?.[1] ?? 'null')
  if (found === null) {
    const why = (run.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (run.error?.message ?? 'no output')
    console.log(`  SKIP  the registry in a second process (it couldn't run from this checkout: ${why.slice(0, 160)})`)
  } else {
    const named = found.map((k) => (k.startsWith('IMPORTS') ? path.relative(uploads, k.slice('IMPORTS'.length)) : k)).sort()
    check('the registry finds the true orphans under every prefix, a day old, and a half-written file an hour old', orphans.slice().sort(), named)
    check('…never a file a row names (an animated avatar\'s still too, a theme\'s font, a waiting import), a young one, a .tmp being written, or an unknown prefix',
      [], [...refs, ...left].filter((k) => named.includes(k)))
  }
  // Whose the storage is (0.9.18, lib/bucketOwner.ts), in a second process on a folder of its own: an empty one is marked
  // as this instance's at start; one naming another instance, or none, turns removing orphans off
  const ownerDir = path.join(dir, 'owner')
  const owner = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const fs = await import('node:fs')
    const { bucketOwner, claimBucket, claimAs, assertBucketOurs } = await import('./src/lib/bucketOwner.ts')
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { getStorage } = await import('./src/lib/storage.ts')
    await getStorage().init()
    const f = { db: getDb(), log: { info() {}, warn() {} } }
    const refused = () => assertBucketOurs(f).then(() => 'allowed', (e) => e.constructor.name)
    const out = { empty: (await bucketOwner(f)).state, emptyRun: await refused() }
    await claimBucket(f)
    const after = await bucketOwner(f)
    out.claimed = after.state
    out.written = JSON.parse(fs.readFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', 'utf8')).instanceId === after.instanceId
    out.ourRun = await refused()
    fs.writeFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', JSON.stringify({ instanceId: 'another-instance' }))
    await claimBucket(f)
    const other = await bucketOwner(f)
    out.other = [other.state, other.marker, await refused(), JSON.parse(fs.readFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', 'utf8')).instanceId]
    fs.rmSync(process.env.UPLOADS_DIR + '/.slandr-instance')
    out.gone = [(await bucketOwner(f)).state, await refused()]
    // A mark that can't be read (no access to it): never taken for none, never written over
    fs.writeFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', JSON.stringify({ instanceId: 'kept-as-it-is' }))
    fs.chmodSync(process.env.UPLOADS_DIR + '/.slandr-instance', 0o000)
    const locked = (() => { try { fs.readFileSync(process.env.UPLOADS_DIR + '/.slandr-instance'); return false } catch { return true } })()
    out.unreadable = locked ? [(await bucketOwner(f)).state, await refused(), await claimAs('this-one', f.log)] : 'root'
    fs.chmodSync(process.env.UPLOADS_DIR + '/.slandr-instance', 0o644)
    out.unreadableKept = JSON.parse(fs.readFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', 'utf8')).instanceId
    fs.rmSync(process.env.UPLOADS_DIR + '/.slandr-instance')
    // Two first starts at once: one writes, the other finds its mark and stays off
    out.race = (await Promise.all([claimAs('instance-a', f.log), claimAs('instance-b', f.log)])).sort()
    out.raceMark = JSON.parse(fs.readFileSync(process.env.UPLOADS_DIR + '/.slandr-instance', 'utf8')).instanceId
    await closeDb()
    console.log('OWNER ' + JSON.stringify(out))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, STORAGE_DRIVER: 'disk', UPLOADS_DIR: ownerDir, DATABASE_URL: envVar('DATABASE_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') ?? 'x'.repeat(40) } })
  const ownerSaid = JSON.parse(/OWNER (.*)/.exec(owner.stdout)?.[1] ?? 'null')
  if (ownerSaid === null) {
    console.log(`  SKIP  whose the storage is, in a second process (${((owner.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? 'no output').slice(0, 160)})`)
  } else {
    check('storage with no mark: removing orphans is off until it has one', ['missing', 'BucketNotOurs'], [ownerSaid.empty, ownerSaid.emptyRun])
    check('…the start marks it as this instance\'s, by its id: removing orphans runs', ['ours', true, 'allowed'], [ownerSaid.claimed, ownerSaid.written, ownerSaid.ourRun])
    check('a mark naming another instance: off, and a start leaves the mark as it is', ['other', 'another-instance', 'BucketNotOurs', 'another-instance'], ownerSaid.other)
    check('…the mark gone: off', ['missing', 'BucketNotOurs'], ownerSaid.gone)
    if (ownerSaid.unreadable === 'root') console.log('  SKIP  a mark that can\'t be read (running as root: every file reads)')
    else check('a mark that can\'t be read (EACCES): unreadable, off, and a start writes nothing', [['unreadable', 'BucketNotOurs', 'unreadable'], 'kept-as-it-is'], [ownerSaid.unreadable, ownerSaid.unreadableKept])
    check('two first starts at once: one marks it, the other finds that mark and stays off', [['marked', 'other'], true], [ownerSaid.race, ['instance-a', 'instance-b'].includes(ownerSaid.raceMark)])
  }
  // Storage with no mark, looked at before it's claimed (0.9.18, "ask whenever it has files"), in a third
  // process on a folder of its own: only storage with nothing of Slandr's in it is claimed at start; with files, however
  // many this database names, the Creator is asked and told how many; the Creator's claim writes it whatever it said;
  // the same id at another address is another's; the instance's own move to a domain carries the mark with it
  const claimDir = path.join(dir, 'claim')
  const namedPreviews = Array.from({ length: 25 }, () => `previews/${hex()}.webp`)
  for (const key of namedPreviews) await query(`insert into link_previews (url, ok, thumbnail_key) values ($1, true, $2)`, [`https://it-claim.test/${hex()}`, key])
  const fewNamed = refs.filter((k) => !k.startsWith('.imports'))
  const claim = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { bucketOwner, claimAs, claimByCreator, remarkAfterMove, assertBucketOurs, ownAddress } = await import('./src/lib/bucketOwner.ts')
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { getStorage } = await import('./src/lib/storage.ts')
    await getStorage().init()
    const db = getDb()
    const f = { db, log: { info() {}, warn() {} } }
    const root = process.env.UPLOADS_DIR
    const MARK = path.join(root, '.slandr-instance')
    const mark = () => JSON.parse(fs.readFileSync(MARK, 'utf8'))
    const plant = (key, days) => { const p = path.join(root, key); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); const t = new Date(Date.now() - days * 86400000); fs.utimesSync(p, t, t) }
    const clear = () => { for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true }) }
    const refused = () => assertBucketOurs(f).then(() => 'allowed', (e) => e.constructor.name)
    const id = (await bucketOwner(f)).instanceId
    const out = { url: ownAddress() }
    // A few files, all named by this database (as a copy of it would name them): asked, nothing written
    for (const k of ${JSON.stringify(fewNamed)}) plant(k, 2)
    out.few = [await claimAs(id, f.log, db), fs.existsSync(MARK), (await bucketOwner(f)).check, await refused()]
    // …one more nothing names: asked, the count says so
    plant('emoji/${O.id}/${hex()}.webp', 2)
    const fewAsk = await claimAs(id, f.log, db)
    const fewView = await bucketOwner(f)
    out.fewAsk = [fewAsk, fs.existsSync(MARK), fewView.state, fewView.check, await refused()]
    // Twenty-five named and two not: asked, counted among the newest a day old (young ones, which an upload writes before
    // its row, left out once twenty are a day old)
    clear()
    for (const k of ${JSON.stringify(namedPreviews)}) plant(k, 3)
    plant('avatars/${O.id}/${hex()}.webp', 2); plant('icons/${O.id}/${hex()}.webp', 2)
    for (let i = 0; i < 10; i++) plant('emoji/${O.id}/young' + i + '.webp', 0.01)
    out.many = [await claimAs(id, f.log, db), fs.existsSync(MARK), (await bucketOwner(f)).check]
    // Nothing of Slandr's in it (a file outside its prefixes doesn't count): claimed
    clear(); plant('something-else/readme.txt', 5)
    out.empty = await claimAs(id, f.log, db)
    // Without a database to ask, files in it are never claimed
    clear(); plant('${namedPreviews[0]}', 3)
    out.noDb = [await claimAs(id, f.log), fs.existsSync(MARK)]
    // The Creator says it's this instance's: written, in the audit log; over another instance's mark too
    const byCreator = await claimByCreator(f, '${C.id}')
    out.creator = [byCreator?.state, mark().instanceId === id, mark().url]
    fs.writeFileSync(MARK, JSON.stringify({ instanceId: 'it-claim-another', url: 'https://other.example.com' }))
    const over = await claimByCreator(f, '${C.id}')
    out.creatorOver = [over?.state, mark().instanceId === id]
    // The same id at another address (a copy restored from production, its id never changed): another's, left as it is at
    // start, taken over by the Creator
    fs.writeFileSync(MARK, JSON.stringify({ instanceId: id, url: 'https://staging.example.com/' }))
    const moved = await bucketOwner(f)
    out.address = [moved.state, moved.reason, moved.markerUrl, await claimAs(id, f.log, db), mark().url, await refused()]
    out.addressTaken = [(await claimByCreator(f, '${C.id}'))?.state, mark().url]
    // A 0.9.18 development build's first mark, this id without an address: an address nobody knows, so another's, left as
    // it is at start
    fs.writeFileSync(MARK, JSON.stringify({ instanceId: id }))
    const oldMark = await bucketOwner(f)
    out.oldMark = [oldMark.state, oldMark.reason, await claimAs(id, f.log, db), mark().url ?? null]
    fs.writeFileSync(MARK, JSON.stringify({ instanceId: id, url: ownAddress() }))
    // The instance's own move to a domain: the mark follows from its old address; another instance's is left alone
    await remarkAfterMove(f, new URL(ownAddress()).host, 'chat.example.org')
    out.move = [mark().instanceId === id, mark().url]
    fs.writeFileSync(MARK, JSON.stringify({ instanceId: 'it-claim-another', url: ownAddress() }))
    await remarkAfterMove(f, new URL(ownAddress()).host, 'chat.example.org')
    out.moveOther = mark()
    // Storage that refuses: a walk that fails is 'unreadable' and writes nothing; the Creator's claim says which way it
    // failed and audits nothing
    clear(); plant('${namedPreviews[0]}', 3)
    const storage = getStorage()
    const { list, readSmall, put } = storage
    storage.list = async function* () { throw new Error('refused') }
    out.listRefused = [await claimAs(id, f.log, db), fs.existsSync(MARK)]
    storage.list = list
    storage.readSmall = async () => { throw Object.assign(new Error('refused'), { code: 'AccessDenied' }) }
    out.readRefused = await claimByCreator(f, '${C.id}')
    storage.readSmall = readSmall
    storage.put = async () => { throw new Error('refused') }
    out.writeRefused = [await claimByCreator(f, '${C.id}'), fs.existsSync(MARK)]
    storage.put = put
    await closeDb()
    console.log('CLAIM ' + JSON.stringify(out))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, STORAGE_DRIVER: 'disk', UPLOADS_DIR: claimDir, CLIENT_URL: 'https://chat.example.com', DATABASE_URL: envVar('DATABASE_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') ?? 'x'.repeat(40) } })
  await query(`delete from link_previews where url like 'https://it-claim.test/%'`)
  const claimSaid = JSON.parse(/CLAIM (.*)/.exec(claim.stdout)?.[1] ?? 'null')
  if (claimSaid === null) {
    console.log(`  SKIP  storage with no mark, checked before it's claimed (${((claim.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? 'no output').slice(0, 160)})`)
  } else {
    const site = 'https://chat.example.com'
    check('no mark, a few files all named by this database: asked, nothing written, the page told all are named', ['asking', false, { decision: 'ask', sampled: fewNamed.length, named: fewNamed.length }, 'BucketNotOurs'], claimSaid.few)
    check('…one more nothing names: asked, the count says so', ['asking', false, 'missing', { decision: 'ask', sampled: fewNamed.length + 1, named: fewNamed.length }, 'BucketNotOurs'], claimSaid.fewAsk)
    check('twenty-seven a day old, twenty-five named, ten young: asked, the young left out of the count', ['asking', false, { decision: 'ask', sampled: 27, named: 25 }], claimSaid.many)
    check('nothing of Slandr\'s in it: claimed; files in it and no database to ask: never', ['marked', ['asking', false]], [claimSaid.empty, claimSaid.noDb])
    check('the Creator says it\'s this instance\'s: written with its id and address, and over another instance\'s mark', [['ours', true, site], ['ours', true]], [claimSaid.creator, claimSaid.creatorOver])
    check('this instance\'s id at another address: another\'s ("address"), a start leaves it, cleaning up off; the Creator takes it over',
      [['other', 'address', 'https://staging.example.com', 'other', 'https://staging.example.com/', 'BucketNotOurs'], ['ours', site]], [claimSaid.address, claimSaid.addressTaken])
    check('a first 0.9.18 mark without an address: another\'s ("address"), left as it is at start', ['other', 'address', 'other', null], claimSaid.oldMark)
    check('the instance\'s own move to a domain: its mark follows; another instance\'s mark is left alone', [[true, 'https://chat.example.org'], { instanceId: 'it-claim-another', url: site }], [claimSaid.move, claimSaid.moveOther])
    check('storage that refuses: a walk that fails writes nothing; the Creator\'s claim says it couldn\'t read or couldn\'t write', [['unreadable', false], 'unreadable', ['unwritable', false]],
      [claimSaid.listRefused, claimSaid.readRefused, claimSaid.writeRefused])
    const claims = await query(`select details from audit_log where actor_id = $1 and action = 'storage.claimed' order by created_at`, [C.id])
    check('…each Creator\'s claim in the audit log, with what the mark said before', [3, 'missing', 'other', 'address'],
      [claims.length, claims[0]?.details?.before?.state, claims[1]?.details?.before?.state, claims[2]?.details?.before?.markerUrl === 'https://staging.example.com' ? 'address' : claims[2]?.details?.before])
  }
  // The same in an S3 bucket of the suite's own, made for it and removed after: a read refused (403, a wrong key) is
  // never taken for none, and two first starts at once leave one mark (If-None-Match: *, or the read back)
  if (envVar('MINIO_ACCESS_KEY')) {
    const s3Bucket = `slandr-owner-test-${hex().slice(0, 12)}`
    const s3Run = (extra, code) => spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
      const { claimAs, bucketOwner } = await import('./src/lib/bucketOwner.ts')
      const { getStorage } = await import('./src/lib/storage.ts')
      const log = { info() {}, warn() {} }
      ${code}
    })().catch((e) => { console.log('S3ERR ' + e.message); process.exit(0) })`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, STORAGE_DRIVER: 's3', MINIO_BUCKET: s3Bucket, DATABASE_URL: envVar('DATABASE_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') ?? 'x'.repeat(40), ...extra } })
    const said = (r, tag) => JSON.parse(new RegExp(`${tag} (.*)`).exec(r.stdout)?.[1] ?? 'null')
    const made = s3Run({}, `await getStorage().init(); const r = (await Promise.all([claimAs('instance-a', log), claimAs('instance-b', log)])).sort(); const m = JSON.parse((await getStorage().readSmall('.slandr-instance')).toString()).instanceId; console.log('RACE ' + JSON.stringify([r, m]))`)
    const race = said(made, 'RACE')
    const denied = s3Run({ MINIO_SECRET_KEY: 'not-the-key-' + hex() }, `const r = await claimAs('instance-c', log); let read; try { await getStorage().readSmall('.slandr-instance'); read = 'read' } catch (e) { read = 'refused' } console.log('DENIED ' + JSON.stringify([read, r]))`)
    const deniedSaid = said(denied, 'DENIED')
    const after = s3Run({}, `const m = JSON.parse((await getStorage().readSmall('.slandr-instance')).toString()).instanceId; await getStorage().remove('.slandr-instance'); console.log('AFTER ' + JSON.stringify(m))`)
    const afterSaid = said(after, 'AFTER')
    const Minio = createRequire(`${REPO}/apps/server/package.json`)('minio')
    const mc = new Minio.Client({ endPoint: envVar('MINIO_ENDPOINT') ?? 'localhost', port: Number(envVar('MINIO_PORT') ?? 9000), useSSL: envVar('MINIO_USE_SSL') === 'true', accessKey: envVar('MINIO_ACCESS_KEY'), secretKey: envVar('MINIO_SECRET_KEY') })
    await mc.removeBucket(s3Bucket).catch(() => {})
    if (!race) console.log(`  SKIP  whose the storage is, in an S3 bucket of its own (${(made.stdout + made.stderr).trim().split('\n').pop()?.slice(0, 160)})`)
    else {
      check('S3: two first starts at once leave one mark: one marks it, the other stays off', [['marked', 'other'], true], [race[0], ['instance-a', 'instance-b'].includes(race[1])])
      check('S3: a read refused (403) is unreadable, never "none": nothing is written over the mark', [['refused', 'unreadable'], race[1]], [deniedSaid, afterSaid])
    }
  }
  rmSync(dir, { recursive: true, force: true })
  await query(`delete from link_previews where thumbnail_key = $1`, [previewKey])
  await query(`delete from data_exports where file_key = $1`, [exportKey])
  await query(`delete from server_archives where upload_path = $1`, [importKept])

  // ------------------------------------------------------------ files nothing refers to: the run
  // Planted in the instance's own bucket (with the S3 driver: the server's disk isn't reachable from here otherwise),
  // with the age shortened for the test (STORAGE_TEST_ENDPOINTS); the files real rows name stay
  const view = (await http(A.cookie, 'GET', '/api/instance/storage')).json
  // The API's database must be this suite's own (DATABASE_URL): its rows are what keep the bucket's files, and an API on
  // another database would find this database's files nothing refers to. Its instance id says which (0.9.18)
  const [{ instance_id: ownId }] = await query(`select instance_id from instance_settings where id = 1`)
  const sameDb = !!view.bucketOwner?.instanceId && view.bucketOwner.instanceId === ownId
  check('the Storage page says whose the storage is: this instance\'s, by its id', ['ours', true], [view.bucketOwner?.state, sameDb])
  if (!sameDb) {
    console.log(`  SKIP  the orphan run against the server: its database isn't this suite's (the API is instance ${view.bucketOwner?.instanceId ?? 'unknown'}, DATABASE_URL's is ${ownId}). Point both at the same database.`)
  } else if (view.driver !== 's3') {
    console.log('  SKIP  the orphan run against the server (the disk driver: its folder isn\'t reachable from this process)')
  } else {
    const Minio = createRequire(`${REPO}/apps/server/package.json`)('minio')
    const client = new Minio.Client({ endPoint: envVar('MINIO_ENDPOINT') ?? 'localhost', port: Number(envVar('MINIO_PORT') ?? 9000), useSSL: envVar('MINIO_USE_SSL') === 'true', accessKey: envVar('MINIO_ACCESS_KEY'), secretKey: envVar('MINIO_SECRET_KEY') })
    const bucket = envVar('MINIO_BUCKET')
    const strays = [`emoji/${serverId}/${hex()}.webp`, `sounds/${serverId}/${hex()}.mp3`, `previews/${hex()}.webp`]
    for (const key of strays) await client.putObject(bucket, key, Buffer.from('stray'))
    // GIFs posted and forwarded from an owner that's gone (0.9.18): named by their messages, they stay
    const gone2 = crypto.randomUUID()
    const sentGif = `gifs/${gone2}/${hex()}`, sentForward = `gifs/${gone2}/${hex()}.webp`
    const keepGifs = [`${sentGif}.anim.webp`, `${sentGif}.webp`, sentForward]
    await postedGifRows(`${sentGif}.anim.webp`, sentForward)
    for (const key of keepGifs) await client.putObject(bucket, key, Buffer.from('gif'))
    const emoji = (await post(O, `/api/servers/${serverId}/emoji`, png, 'kept.png', 'image/png', { name: 'kept' }))
    // The run takes only what was planted here, whatever else the bucket holds (STORAGE_TEST_ENDPOINTS)
    await redis.set(ORPHAN_ONLY, JSON.stringify([...strays, ...keepGifs]))
    // Storage marked as another instance's (0.9.18): no orphan is previewed or removed, and Home's card says why
    const MARK = '.slandr-instance'
    const ourMark = await new Promise((resolve) => { client.getObject(bucket, MARK).then((st) => { const c = []; st.on('data', (d) => c.push(d)); st.on('end', () => resolve(Buffer.concat(c))); st.on('error', () => resolve(null)) }, () => resolve(null)) })
    if (ourMark) {
      await client.putObject(bucket, MARK, Buffer.from(JSON.stringify({ instanceId: 'it-clean-another-instance' })))
      try {
        const refusedPreview = await preview(A, { what: 'orphans' })
        const refusedRun = await runIt(A, { what: 'orphans', expect: { count: 3, bytes: 15 } })
        const healthRow = (await http(A.cookie, 'GET', '/api/instance/health')).json.rows.find((r) => r.kind === 'bucket')
        check('storage marked as another instance\'s: no preview and no run of files nothing refers to, and Home\'s card says so', [409, 'BUCKET_NOT_OURS', 409, 'other'],
          [refusedPreview.status, refusedPreview.json?.code, refusedRun.status, healthRow?.state])
        check('…the strays are all still there', [true, true, true], await Promise.all(strays.map((k) => client.statObject(bucket, k).then(() => true, () => false))))
        const bulk = await Promise.all(['attachments', 'dm-attachments', 'downloads', 'avatars'].map((what) => preview(A, { what, olderThan: '5y' }).then((r) => r.json?.code ?? r.status)))
        check('…nor any other cleanup that removes files (attachments, in DMs, downloads, avatars); the audit log\'s carries on', [['BUCKET_NOT_OURS', 'BUCKET_NOT_OURS', 'BUCKET_NOT_OURS', 'BUCKET_NOT_OURS'], 200],
          [bulk, (await preview(C, { what: 'audit', olderThan: '1y' })).status])
        // "This storage is this instance's" (0.9.18): the Creator's alone, once they've confirmed it's them
        const byAdmin = await http(A.cookie, 'POST', '/api/instance/storage/claim')
        // (a sign-in with a password counts as confirming, for five minutes: forgotten here)
        for (const { id } of await query(`select id from session where user_id = $1`, [C.id])) await redis.del(`auth:fresh:${id}`)
        const unconfirmed = await http(C.cookie, 'POST', '/api/instance/storage/claim')
        const stillOther = (await http(A.cookie, 'GET', '/api/instance/storage')).json.bucketOwner?.state
        await http(C.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })
        const claimed = await http(C.cookie, 'POST', '/api/instance/storage/claim')
        const nowMark = await new Promise((resolve) => { client.getObject(bucket, MARK).then((st) => { const c = []; st.on('data', (d) => c.push(d)); st.on('end', () => resolve(JSON.parse(Buffer.concat(c).toString()))); st.on('error', () => resolve(null)) }, () => resolve(null)) })
        check('the claim: refused to an Admin and to the Creator unconfirmed (nothing written); confirmed, the mark is this instance\'s again and cleaning up is back on',
          [403, [403, 'CONFIRM_FIRST'], 'other', 200, 'ours', ownId, 200],
          [byAdmin.status, [unconfirmed.status, unconfirmed.json?.code], stillOther, claimed.status, claimed.json?.bucketOwner?.state, nowMark?.instanceId, (await preview(A, { what: 'orphans' })).status])
      } finally {
        await client.putObject(bucket, MARK, ourMark)
      }
    } else {
      console.log('  SKIP  storage marked as another instance\'s (the bucket has no .slandr-instance of this instance\'s to put back)')
    }
    await redis.set(ORPHAN_AGE, '0')
    const po = (await preview(A, { what: 'orphans' })).json
    const orphanRun = await job(A, (await runIt(A, { what: 'orphans', expect: po })).json.job.id, 120000)
    await redis.del(ORPHAN_AGE)
    await redis.del(ORPHAN_ONLY)
    const gone = await Promise.all(strays.map((k) => client.statObject(bucket, k).then(() => false, () => true)))
    const emojiUrl = emoji.json?.emoji?.url ?? (await query(`select url from server_emoji where server_id = $1`, [serverId]))[0]?.url
    check('the orphan run: the planted strays counted and removed, nothing else', [strays.length, 'done', [true, true, true]], [po.count, orphanRun?.status, gone])
    check('…GIFs posted and forwarded from an account that\'s gone stay (an animation and its still)', [true, true, true], await Promise.all(keepGifs.map((k) => client.statObject(bucket, k).then(() => true, () => false))))
    for (const key of keepGifs) await client.removeObject(bucket, key).catch(() => {})
    check('…a file a row names still serves (an emoji, the file #held keeps)', [201, 200, moduleLoaded ? 200 : 410], [emoji.status, emojiUrl ? await fetched(O, emojiUrl) : null, await fetched(O, `/api/attachments/${hold.ids[0]}/file-500.txt`)])
  }
} finally {
  await redis.del(ORPHAN_AGE)
  await redis.del(ORPHAN_ONLY)
  redis.disconnect()
  for (const c of cleanups) await c().catch(() => {})
  for (const s of sockets) s.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  // The conversation outlives its people; its files' rows go with it
  for (const id of conversations) await query(`delete from channels where id = $1`, [id])
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null, deactivated_at = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
