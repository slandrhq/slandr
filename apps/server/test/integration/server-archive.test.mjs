// 0.9.2: a server archive. Server settings → Export (the Master only) makes
// one zip of the whole server in the background: archive.json, a file of
// JSON lines per channel, the uploaded files, summary.json last. People are
// named, never identified: no account ids or email addresses go in.
import crypto from 'node:crypto'
import { unzipSync, strFromU8 } from 'fflate'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, joinByInvite, sleep, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-archive'
await cleanupLeftovers(P)
const users = []
const sockets = []

/** Wait for a job to stop working. */
export async function settled(cookie, url, key, ms = 20_000) {
  const until = Date.now() + ms
  for (;;) {
    const job = (await http(cookie, 'GET', url)).json[key]
    if (!job || job.status !== 'working' || Date.now() > until) return job
    await sleep(300)
  }
}

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, C)
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Archive Land' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)
  const hush = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hush', type: 'text', isPrivate: true })).json.channel.id
  const role = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Clerk', permissions: '1' })).json.role
  // What it calls its owner (0.9.20) travels with it
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}/roles/owner`, { title: 'Head Clerk' })
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${role.id}/members/${C.id}`)
  const as = await connect(A), cs = await connect(C)
  sockets.push(as, cs)
  for (const s of [as, cs]) await emit(s, 'channel:join', { channelId: general })
  await emit(as, 'channel:join', { channelId: hush })
  const say = (s, channelId, content, extra = {}) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
  const first = await say(as, general, 'The first message')
  await say(cs, general, `Hello <@${A.id}>, from Cy`)
  await say(cs, general, 'A reply in a thread', { parentId: first.messageId })
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('plan: glue, clamp, wait')], { type: 'text/plain' }), 'plan.txt')
  const file = await fetch(`${BASE}/api/attachments?channelId=${general}`, { method: 'POST', body: form, headers: { cookie: A.cookie, origin: ORIGIN } }).then((r) => r.json())
  await say(as, general, 'With a file', { attachmentIds: [file.id ?? file.attachment?.id] })
  const gone = await say(as, general, 'Deleted before the export')
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/messages/${gone.messageId}`)
  await say(as, hush, 'In the private channel')
  await http(A.cookie, 'PUT', `/api/messages/${first.messageId}/reactions/${encodeURIComponent('👍')}`)
  const base = `/api/servers/${serverId}/export`

  // ------------------------------------------------------------ who
  check('only the Master: a member', 403, (await http(C.cookie, 'GET', base)).status)
  check('…can\'t start one either', 403, (await http(C.cookie, 'POST', base, {})).status)
  check('none yet', null, (await http(A.cookie, 'GET', base)).json.export)
  check('no download before there is one', 404, (await http(A.cookie, 'GET', `${base}/download`)).status)

  // ------------------------------------------------------------ making one
  const started = await http(A.cookie, 'POST', base, { includeFiles: true })
  check('started, in the background', [202, 'working'], [started.status, started.json.export?.status])
  const done = await settled(A.cookie, base, 'export')
  check('it gets ready, kept a week', ['ready', true, true], [done?.status, done?.size > 0, new Date(done?.expiresAt) - Date.now() > 6 * 86_400_000])
  check('a member still can\'t download it', 403, (await fetch(`${BASE}${base}/download`, { headers: { cookie: C.cookie, origin: ORIGIN } })).status)
  const res = await fetch(`${BASE}${base}/download`, { headers: { cookie: A.cookie, origin: ORIGIN } })
  const zipBytes = new Uint8Array(await res.arrayBuffer())
  check('the Master downloads a zip', [200, 'application/zip', true], [res.status, res.headers.get('content-type'), /archive-land-\d{4}-\d\d-\d\d\.zip/.test(res.headers.get('content-disposition') ?? '')])
  const zip = unzipSync(zipBytes)
  const names = Object.keys(zip)
  const manifest = JSON.parse(strFromU8(zip['archive.json']))
  const summary = JSON.parse(strFromU8(zip['summary.json']))
  const lines = (id) => strFromU8(zip[`channels/${id}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))

  // ------------------------------------------------------------ what's in it
  check('the manifest names the format and the server', ['slandr-server-archive', 4, 'Archive Land', true], [manifest.format, manifest.version, manifest.server.name, manifest.includesFiles])
  check('summary.json is the last entry', 'summary.json', names[names.length - 1])
  check('the owner’s title (0.9.20)', 'Head Clerk', manifest.server.ownerTitle)
  check('no banner yet (0.9.21): none in it', [null, null, false], [manifest.server.banner?.file, manifest.server.banner?.design, manifest.server.banner?.inApp])
  const chan = (name) => manifest.channels.find((c) => c.name === name)
  check('channels, with the private one marked and its permissions', [true, true, true], [!!chan('chat'), chan('hush')?.isPrivate, chan('hush')?.overrides.length > 0])
  check('roles, @everyone marked, and who holds them by name only', [true, 'Clerk', 1], [manifest.roles.some((r) => r.everyone), manifest.roles.find((r) => r.name === 'Clerk')?.name, manifest.roles.find((r) => r.name === 'Clerk')?.members.length])
  const g = lines(general)
  check('a channel\'s messages, oldest first, without the deleted one', [4, 'The first message', false], [g.length, g[0].content, g.some((m) => m.content.includes('Deleted before'))])
  const people = Object.fromEntries(manifest.people.map((p) => [p.id, p.name]))
  check('authors are p-ids with names', ['Ava Owner', 'Cy Member'], [people[g[0].author], people[g[1].author]])
  check('a mention points at a p-id, not an account', [true, false], [/<@p\d+>/.test(g[1].content), g[1].content.includes(A.id)])
  check('a thread reply keeps its parent', g[0].id, g.find((m) => m.content === 'A reply in a thread')?.parentId)
  check('reactions are counts', [{ emoji: '👍', count: 1 }], g[0].reactions)
  const withFile = g.find((m) => m.content === 'With a file')
  check('a file is listed and is in the zip, whole', ['plan.txt', 'plan: glue, clamp, wait'], [withFile?.files[0]?.name, withFile?.files[0]?.file && strFromU8(zip[withFile.files[0].file])])
  check('the private channel\'s messages are in too (it\'s the whole server)', 'In the private channel', lines(hush)[0]?.content)
  check('the summary counts what was written', [manifest.channels.length, 5, 1], [summary.channels, summary.messages, summary.files])

  // ------------------------------------------------------------ what isn't
  const text = names.filter((n) => n.endsWith('.json') || n.endsWith('.jsonl')).map((n) => strFromU8(zip[n])).join('\n')
  check('no account ids or email addresses anywhere in it', [false, false, false, false], [text.includes(A.id), text.includes(C.id), text.includes(A.email), text.includes('@test.local')])
  check('no invites, tokens or audit log', false, /invite|token|secret|audit/i.test(names.join(' ')))

  // ------------------------------------------------------------ without files, replacing the last; cancel; delete
  await http(A.cookie, 'POST', base, { includeFiles: false })
  const bare = await settled(A.cookie, base, 'export')
  const zip2 = unzipSync(new Uint8Array(await (await fetch(`${BASE}${base}/download`, { headers: { cookie: A.cookie, origin: ORIGIN } })).arrayBuffer()))
  const f2 = strFromU8(zip2[`channels/${general}.jsonl`]).trim().split('\n').map((l) => JSON.parse(l)).find((m) => m.content === 'With a file')?.files[0]
  check('without files: listed by name, not included', ['ready', 'plan.txt', null, false], [bare?.status, f2?.name, f2?.file, Object.keys(zip2).some((n) => n.startsWith('files/'))])
  check('only the latest export is kept', 1, (await query(`select count(*)::int as n from server_archives where server_id = $1 and kind = 'export'`, [serverId]))[0].n)
  check('deleted', [204, null, 404], [(await http(A.cookie, 'DELETE', base)).status, (await http(A.cookie, 'GET', base)).json.export, (await http(A.cookie, 'GET', `${base}/download`)).status])
  check('the audit log has both exports', 2, (await query(`select count(*)::int as n from audit_log where server_id = $1 and action = 'server.export'`, [serverId]))[0].n)
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await finish()
}
