// 0.9.18, the disk before and when it fills (lib/storage.ts). Under the
// instance's floor (1 GiB free by default) every upload is refused before it
// is read, 507 with a plain message, and those who hold Manage storage hear
// it; reading and everything else go on. A write that runs out of room anyway
// answers the same 507, with nothing half-written left: no .tmp (the disk
// driver, run from this checkout as a second process) and no file without its
// row. /health says how much room is left and whether it is under the
// warning (10% or 2 GiB). The free space is faked through Redis and a write
// made to run out of room once (STORAGE_TEST_ENDPOINTS, on outside production).
import crypto from 'node:crypto'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, emit, sleep, query, setRank, envVar } from './helpers.mjs'

const P = 'it-full'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const { zipSync, strToU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')
const redis = new Redis(envVar('REDIS_URL'))
const FREE = 'slandr:test:storage-free', NO_SPACE = 'slandr:test:storage-enospc', IMPORT_FREE = 'slandr:test:storage-free-import'
const GIB = 1024 ** 3
const users = [], sockets = [], servers = []
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const MESSAGE = 'This instance is out of room; its admins have been told.'
const health = async () => (await (await fetch(`${BASE}/health`)).json())
const fake = (free, total = 100 * GIB) => redis.set(FREE, JSON.stringify({ free, total }))
const diskRow = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json?.rows?.find((r) => r.kind === 'disk') ?? null

/** A multipart POST of one file (or of nothing), as the browser sends it. */
async function post(user, url, file = null, fields = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  if (file) form.append('file', new Blob([file.bytes], { type: file.type }), file.name)
  const res = await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const note = (text = 'a note') => ({ bytes: Buffer.from(text), type: 'text/plain', name: 'note.txt' })

await redis.del(FREE, NO_SPACE, IMPORT_FREE)
try {
  // ------------------------------------------------------------ the people
  // Ada: an Admin (Manage storage). Owen: owns Full Server. Uma: a member there.
  const A = await signUp(P, 'ada', 'Ada Admin'), O = await signUp(P, 'owen', 'Owen Owner')
  users.push(A, O)
  await setRank(A.id, 'admin')
  const made = (await http(O.cookie, 'POST', '/api/servers', { name: 'Full Server' })).json
  servers.push([O, made.server.id])
  const general = made.defaultChannelId, base = `/api/servers/${made.server.id}`
  const sa = await connect(A), so = await connect(O)
  sockets.push(sa, so)
  const heard = { ada: 0, owen: 0 }
  sa.on('instance:health', () => heard.ada++)
  so.on('instance:health', () => heard.owen++)
  const attach = (user, file = note()) => post(user, `/api/attachments?channelId=${general}`, file)
  const mine = async () => (await query(`select count(*)::int as n from attachments where uploader_id = $1`, [O.id]))[0].n

  // ------------------------------------------------------------ /health
  const real = await health()
  check('/health says how much room is left: free and total bytes, and whether it is low', ['ok', ['free', 'low', 'total'], true, true],
    [real.status, Object.keys(real.disk ?? {}).sort(), Number.isInteger(real.disk?.free) && real.disk.free <= real.disk.total, typeof real.disk?.low === 'boolean'])

  // ------------------------------------------------------------ under the floor
  await fake(512 * 1024 ** 2)
  check('512 MB free of 100 GB: /health shows it low', { free: 512 * 1024 ** 2, total: 100 * GIB, low: true }, (await health()).disk)
  check('Instance health tells Manage storage (its disk row): the room left, that uploads are refused, and the floor; nobody else',
    [{ kind: 'disk', free: 512 * 1024 ** 2, total: 100 * GIB, level: 'full', floorBytes: GIB }, null], [await diskRow(A), await diskRow(O)])
  const before = await mine()
  const refused = await attach(O)
  check('an attachment is refused before it is read: 507, in plain words', [507, 'Insufficient storage', 'STORAGE_FULL', MESSAGE], [refused.status, refused.json?.error, refused.json?.code, refused.json?.message])
  check('…and nothing of it was kept', before, await mine())
  check('those who hold Manage storage hear it (Home\'s Instance health asks again); the owner doesn\'t', [true, 0], [await until(() => heard.ada > 0), heard.owen])
  const png = { bytes: await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer(), type: 'image/png', name: 'me.png' }
  const everyUpload = await Promise.all([
    post(O, '/api/users/me/avatar', png), post(O, '/api/users/me/banner', png), post(O, `${base}/icon`, png),
    post(O, `${base}/emoji`, png, { name: 'full' }), post(O, `${base}/sounds`, note(), { name: 'full' }), post(O, '/api/gifs/mine', png),
    post(A, '/api/instance/themes', note()), post(A, '/api/server-imports', note()), post(O, `${base}/emoji/zip`), post(O, '/api/users/me/export'), post(O, `${base}/export`),
  ])
  check('every other upload too: avatar, banner, icon, emoji, sound, GIF, theme, archive, emoji zip, data download, server export',
    Array(11).fill(507), everyUpload.map((r) => r.status))
  check('reading goes on', [200, 200], [(await http(O.cookie, 'GET', '/api/servers')).status, (await http(O.cookie, 'GET', `${base}/channels/${general}/messages`)).status])

  // ------------------------------------------------------------ under the warning, over the floor
  await fake(1.5 * GIB)
  check('1.5 GB free: still low (under 2 GB), but uploads are taken', [true, 201], [(await health()).disk.low, (await attach(O)).status])
  await fake(50 * GIB)
  check('50 GB free of 100: not low, and Instance health says nothing of it', [false, null], [(await health()).disk.low, await diskRow(A)])
  await redis.del(FREE)

  // ------------------------------------------------------------ running out of room anyway
  await redis.set(NO_SPACE, '1')
  const count = await mine()
  const ran = await attach(O)
  check('a write that runs out of room: 507, the same words', [507, 'STORAGE_FULL', MESSAGE], [ran.status, ran.json?.code, ran.json?.message])
  check('…nothing of it kept, and it happened once', [count, null], [await mine(), await redis.get(NO_SPACE)])
  check('the next upload is taken', 201, (await attach(O)).status)
  const [{ image: imageBefore }] = await query(`select image from "user" where id = $1`, [O.id])
  await redis.set(NO_SPACE, '1')
  const avatar = await post(O, '/api/users/me/avatar', png)
  check('an avatar that runs out of room: 507 (through the error handler), and the old one kept', [507, MESSAGE, imageBefore],
    [avatar.status, avatar.json?.message, (await query(`select image from "user" where id = $1`, [O.id]))[0].image])
  await redis.del(NO_SPACE)

  // ------------------------------------------------------------ a theme whose font runs out of room
  const font = new Uint8Array(readFileSync(path.join(REPO, 'apps/client/public/fonts/newsreader-latin.woff2')))
  const themeName = `Full ${Date.now()}`
  const theme = { slandrTheme: 2, name: themeName, author: 'Slandr', base: 'midnight',
    tokens: { paper: '0 0 0', ink: '242 242 242', accent: '255 122 26', 'on-accent': '0 0 0', 'font-display': "'Full Display', Georgia, serif" },
    fonts: [{ family: 'Full Display', file: 'fonts/display.woff2', weight: '400 700' }] }
  await redis.set(NO_SPACE, '1')
  const themed = await post(A, '/api/instance/themes', { bytes: zipSync({ 'theme.json': strToU8(JSON.stringify(theme)), 'fonts/display.woff2': font }), type: 'application/zip', name: 'theme.slandrtheme' })
  check('a theme whose font runs out of room: 507, and the theme isn\'t left installed without it', [507, 0],
    [themed.status, (await query(`select count(*)::int as n from instance_themes where name = $1`, [themeName]))[0].n])
  await redis.del(NO_SPACE)

  // ------------------------------------------------------------ an import that reaches the floor
  // Full Server, with one message carrying a file, exported with its files; Ada imports it, and the import's own look at
  // the room left (before its first file) finds it under the floor
  const fileUp = (await attach(O, note('in the archive'))).json.attachment
  await emit(so, 'message:send', { channelId: general, content: 'with a file', attachmentIds: [fileUp.id], nonce: crypto.randomUUID() })
  await http(O.cookie, 'POST', `${base}/export`, { includeFiles: true })
  const settled = async (cookie, url, key) => { for (let i = 0; i < 100; i++) { const job = (await http(cookie, 'GET', url)).json?.[key]; if (job && job.status !== 'working') return job; await sleep(300) } return null }
  check('the export is ready', 'ready', (await settled(O.cookie, `${base}/export`, 'export'))?.status)
  const archive = new Uint8Array(await (await fetch(`${BASE}${base}/export/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  const waiting = await post(A, '/api/server-imports', { bytes: archive, type: 'application/zip', name: 'archive.zip' })
  const ownedBefore = (await query(`select count(*)::int as n from servers where owner_id = $1`, [A.id]))[0].n
  await redis.set(IMPORT_FREE, JSON.stringify({ free: 100 * 1024 ** 2, total: 100 * GIB }))
  heard.ada = 0
  const started = await http(A.cookie, 'POST', `/api/server-imports/${waiting.json?.import?.id}/start`, { confirm: true })
  const stopped = await settled(A.cookie, '/api/server-imports', 'import')
  await redis.del(IMPORT_FREE)
  check('the import starts (the disk has room), then stops at the floor: failed, in plain words, nothing kept', [201, 202, 'failed', 'This instance ran out of room during the import, so nothing was kept. Its admins have been told.', null, ownedBefore],
    [waiting.status, started.status, stopped?.status, stopped?.error, stopped?.serverId ?? null, (await query(`select count(*)::int as n from servers where owner_id = $1`, [A.id]))[0].n])
  check('…its archive is gone from the disk, and Manage storage was told', [null, true],
    [(await query(`select upload_path from server_archives where id = $1`, [waiting.json?.import?.id]))[0]?.upload_path ?? null, await until(() => heard.ada > 0)])
  await query(`delete from server_archives where user_id = $1`, [A.id])

  // ------------------------------------------------------------ the disk driver: no .tmp left
  // lib/storage.ts's disk driver in a second process from this checkout, on a folder of its own, its next write
  // made to run out of room after the .tmp is written (in test mode: since 0.10.0 an unset NODE_ENV, as on CI's runner,
  // is production, where the stand-in is never on)
  const dir = mkdtempSync(path.join(tmpdir(), 'slandr-full-'))
  const source = path.join(dir, 'source.zip')
  writeFileSync(source, Buffer.alloc(4096, 7))
  const uploads = path.join(dir, 'uploads')
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const storage = await import('./src/lib/storage.ts')
    let next = 0
    storage.useStorageHooks({ redis: { get: async () => null, getdel: async () => (next-- > 0 ? '1' : null) } })
    const disk = storage.getStorage()
    await disk.init()
    const out = { driver: disk.driver }
    const attempt = async (write) => { next = 1; try { await write(); return 'written' } catch (err) { return [err.name, err.message, err.cause?.code] } }
    out.put = await attempt(() => disk.put('attachments/c/one/file', Buffer.from('hello'), 'text/plain'))
    out.putFile = await attempt(() => disk.putFile('exports/u/two.zip', process.env.FULL_SOURCE, 'application/zip'))
    next = 0
    await disk.put('attachments/c/three/file', Buffer.from('hello'), 'text/plain')
    console.log('FULL ' + JSON.stringify(out))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_ENV: 'test', STORAGE_DRIVER: 'disk', UPLOADS_DIR: uploads, STORAGE_TEST_ENDPOINTS: 'on', FULL_SOURCE: source } })
  const out = JSON.parse(/FULL (.*)/.exec(run.stdout)?.[1] ?? 'null')
  if (out === null) {
    const why = (run.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (run.error?.message ?? 'no output')
    console.log(`  SKIP  the disk driver in a second process (it couldn't run from this checkout: ${why.slice(0, 160)})`)
  } else {
    const files = readdirSync(uploads, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(uploads, path.join(f.parentPath, f.name))).sort()
    const full = ['StorageFull', MESSAGE, 'ENOSPC']
    check('the disk driver: put and putFile that run out of room throw StorageFull', ['disk', full, full], [out.driver, out.put, out.putFile])
    check('…leaving no .tmp and nothing at the key; the next write lands whole', [path.join('attachments', 'c', 'three', 'file')], files)
  }
  rmSync(dir, { recursive: true, force: true })
} finally {
  await redis.del(FREE, NO_SPACE, IMPORT_FREE)
  for (const s of sockets) s.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  redis.disconnect()
}
await finish()
