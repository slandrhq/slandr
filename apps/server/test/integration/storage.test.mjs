// 0.9.18, Instance admin → Storage (routes/instanceStorage, lib/storageUsage.ts): the page for whoever holds Manage
// storage, and nobody else; what it says, in its exact fields; numbers that move when files arrive, by server and with
// direct messages as their own row; measuring, one job at a time in the storage lane (the second asks 409); the
// thresholds, saved from the page, which Instance health hears at once (the room measured is kept 30 seconds, and a
// save forgets it); the disk as Instance health's row, in its exact fields; the bucket instead of an uploads disk with
// the S3 driver.
import crypto from 'node:crypto'
import { statfsSync } from 'node:fs'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, emit, sleep, query, setRank, joinByInvite } from './helpers.mjs'

const P = 'it-stor'
await cleanupLeftovers(P)
const I = { MANAGE_SAFETY: 1 << 21, MANAGE_STORAGE: 1 << 22, OWN_SERVERS: 1 << 3 }
const users = [], sockets = [], servers = [], instanceRoles = []
const until = async (test, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = await test(); if (v) return v; await sleep(100) } return null }

/** A multipart POST of one file, as the browser sends it. */
async function post(user, url, bytes, name = 'note.txt', type = 'text/plain') {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}

// The lane must be free (another suite's job, or the instance's own, would hold it)
const [held] = await query(`select id from instance_jobs where lane = 'storage' and status in ('queued', 'running')`)
if (held) {
  console.log('  SKIP  a job of the instance\'s own holds the storage lane; try again when it ends')
  await finish()
}
const [{ storage_warn_percent: warnPercent, storage_warn_gb: warnGb, storage_floor_gb: floorGb }] = await query(`select storage_warn_percent, storage_warn_gb, storage_floor_gb from instance_settings where id = 1`)

try {
  // ------------------------------------------------------------ the people
  // Ada: an Admin. Sam: a role with Manage storage only. Sol: a role with Manage safety only (Instance admin opens,
  // Storage doesn't). Owen: owns a server. Uma: a member.
  const A = await signUp(P, 'ada', 'Ada Admin'), M = await signUp(P, 'sam', 'Sam Storage'), S = await signUp(P, 'sol', 'Sol Safety'),
    O = await signUp(P, 'owen', 'Owen Owner'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(A, M, S, O, U)
  await setRank(A.id, 'admin')
  for (const [who, name, permissions] of [[S, 'STOR Safety', I.MANAGE_SAFETY | I.OWN_SERVERS], [M, 'STOR Storage', I.MANAGE_STORAGE]]) {
    const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `${name} ${Date.now()}`, permissions })).json.role
    instanceRoles.push(role.id)
    await query(`update "user" set instance_role_id = $2 where id = $1`, [who.id, role.id])
  }

  // ------------------------------------------------------------ who may read it
  const read = (u) => http(u.cookie, 'GET', '/api/instance/storage')
  // bit: instance MANAGE_STORAGE granted
  // bit: instance MANAGE_STORAGE refused
  check('the page: an Admin and a role with Manage storage alone read it; Manage safety alone, a member, and nobody signed in don\'t',
    [200, 200, 403, 403, 401], [(await read(A)).status, (await read(M)).status, (await read(S)).status, (await read(U)).status, (await http(null, 'GET', '/api/instance/storage')).status])
  // A bot (Ada's) with its token: never, whoever made it
  const bot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Storage Bot' })).json
  const asBot = (method, url, body) => fetch(`${BASE}${url}`, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${bot.token}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) }).then((r) => r.status)
  check('a bot\'s token: refused on every storage route', [403, 403, 403, 403],
    [await asBot('GET', '/api/instance/storage'), await asBot('POST', '/api/instance/storage/measure'), await asBot('POST', '/api/instance/storage/cleanup/preview', { what: 'downloads' }), await asBot('PUT', '/api/instance/storage/thresholds', { warnPercent: 10, warnGb: 2, floorGb: 1 })])
  await http(A.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)
  const first = (await read(M)).json
  check('its fields, exactly', ['attachments', 'beside', 'bucket', 'bucketOwner', 'canCleanAudit', 'cleanup', 'database', 'disk', 'driver', 'full', 'job', 'low', 'measuredAt', 'parts', 'redis', 'rows', 'thresholds', 'uploadsDisk', 'uploadsOnDisk'], Object.keys(first).sort())
  // Whose the storage is (0.9.18): this instance's, by its id, which the database holds
  check('…whose the storage is: this instance\'s, by its id', ['ours', true], [first.bucketOwner?.state, first.bucketOwner?.instanceId === (await query(`select instance_id from instance_settings where id = 1`))[0]?.instance_id])
  check('…its rows, in the page\'s order', ['pages', 'pictures', 'emoji', 'themes', 'previews', 'tours', 'downloads', 'imports', 'orphans'], first.rows.map((r) => r.key))
  check('…the database (messages, the audit log, the rest) and Redis, sized', [['audit', 'bytes', 'messages', 'other'], true, true],
    [Object.keys(first.database).sort(), first.database.bytes >= first.database.messages.bytes + first.database.audit.bytes, first.redis === null || first.redis.memory > 0])
  check('…the cleanup rows\' numbers; the audit log\'s only for the Creator', [['audit', 'avatars', 'downloads', 'orphans'], null, false],
    [Object.keys(first.cleanup).sort(), first.cleanup.audit, first.canCleanAudit])
  check('…the thresholds as saved', { warnPercent, warnGb, floorGb }, first.thresholds)
  if (first.driver === 's3') {
    check('the S3 driver: the bucket named, no uploads disk, and no uploads part of the machine\'s disk', [true, null, false, null],
      [!!first.bucket?.name, first.uploadsDisk, first.uploadsOnDisk, first.parts.uploads])
  } else {
    check('the disk driver: no bucket; the uploads on the machine\'s disk, or a disk of their own', [null, true],
      [first.bucket, first.uploadsOnDisk ? first.uploadsDisk === null && first.parts.uploads !== null : first.uploadsDisk !== null])
  }

  // ------------------------------------------------------------ numbers that move
  const made = (await http(O.cookie, 'POST', '/api/servers', { name: `Storage Server ${Date.now()}` })).json
  servers.push([O, made.server.id])
  const so = await connect(O)
  sockets.push(so)
  const one = (await post(O, `/api/attachments?channelId=${made.defaultChannelId}`, Buffer.alloc(3000, 1))).json.attachment
  const two = (await post(O, `/api/attachments?channelId=${made.defaultChannelId}`, Buffer.alloc(5000, 2))).json.attachment
  await emit(so, 'message:send', { channelId: made.defaultChannelId, content: 'two files', attachmentIds: [one.id, two.id], nonce: crypto.randomUUID() })
  const unsent = (await post(O, `/api/attachments?channelId=${made.defaultChannelId}`, Buffer.alloc(7000, 3))).json.attachment
  await joinByInvite(O, made.server.id, U)
  const dmChannel = (await http(O.cookie, 'POST', '/api/dms', { userId: U.id })).json.channelId
  const three = (await post(O, `/api/attachments?channelId=${dmChannel}`, Buffer.alloc(2000, 4))).json.attachment
  await emit(so, 'message:send', { channelId: dmChannel, content: 'a file', attachmentIds: [three.id], nonce: crypto.randomUUID() })
  const after = (await read(M)).json
  const mine = after.attachments.byServer.find((g) => g.id === made.server.id)
  const dms = (v) => v.attachments.byServer.find((g) => g.id === null) ?? { count: 0, bytes: 0 }
  check('two files sent in a server: its row says 2 files, 8,000 bytes (an unsent one isn\'t counted), named', [2, 8000, made.server.name, true],
    [mine?.count, mine?.bytes, mine?.name, !!unsent])
  check('…and the total moved with them and the direct message\'s file', [first.attachments.count + 3, first.attachments.bytes + 10000], [after.attachments.count, after.attachments.bytes])
  check('a file in a direct message: "Direct messages and groups", their own row, last', [dms(first).count + 1, dms(first).bytes + 2000, 'Direct messages and groups', null],
    [dms(after).count, dms(after).bytes, dms(after).name, after.attachments.byServer.at(-1).id])
  check('…by year too: this year\'s row holds them', true, (after.attachments.byYear.find((y) => y.year === new Date().getUTCFullYear())?.count ?? 0) >= 3)

  // ------------------------------------------------------------ measuring, one at a time
  const [m1, m2] = await Promise.all([http(M.cookie, 'POST', '/api/instance/storage/measure'), http(A.cookie, 'POST', '/api/instance/storage/measure')])
  const [won, lost] = m1.status === 202 ? [m1, m2] : [m2, m1]
  check('measure twice at once: one starts (202, a storage job), the other is refused 409 naming it', [202, 'storage', 'measure', 409, 'LANE_BUSY', won.json?.job?.id],
    [won.status, won.json?.job?.lane, won.json?.job?.kind, lost.status, lost.json?.code, lost.json?.job?.id])
  const busyRun = await http(A.cookie, 'POST', '/api/instance/storage/cleanup', { what: 'downloads', expect: { count: 0, bytes: 0 } })
  const finished = await until(async () => { const j = (await http(M.cookie, 'GET', `/api/instance/jobs/${won.json.job.id}`)).json?.job; return j && !['queued', 'running'].includes(j.status) ? j : null })
  check('…a cleanup waits for it too: 409, the lane named', [409, 'LANE_BUSY'], [busyRun.status, busyRun.json?.code])
  check('the measure finishes: every prefix\'s files counted, and the orphans', ['done', true, true],
    [finished?.status, typeof finished?.result?.groups === 'object' && Number.isInteger(finished?.result?.files), Number.isInteger(finished?.result?.orphans?.count)])
  const measured = (await read(M)).json
  const pictures = measured.rows.find((r) => r.key === 'pictures')
  check('the page says when it was measured, and the rows that measuring counts now have numbers', [true, true, true],
    [Math.abs(new Date(measured.measuredAt) - Date.now()) < 60_000, Number.isInteger(pictures.count) && Number.isInteger(pictures.bytes), measured.cleanup.orphans !== null])
  check('…and nothing holds the lane now', null, measured.job)

  // ------------------------------------------------------------ the thresholds
  const put = (u, body) => http(u.cookie, 'PUT', '/api/instance/storage/thresholds', body)
  check('the thresholds: refused below the floor, for Manage safety, and for a member', [400, 403, 403],
    [(await put(M, { warnPercent: 10, warnGb: 2, floorGb: 2 })).status, (await put(S, { warnPercent: 10, warnGb: 2, floorGb: 1 })).status, (await put(U, { warnPercent: 10, warnGb: 2, floorGb: 1 })).status])
  const health = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json?.rows?.find((r) => r.kind === 'disk') ?? null
  // From thresholds this machine's disk is above (the lowest there are: 1%, 2 GB), not the instance's own: those (10%,
  // 2 GB unless changed) can already say low on a machine that's short of room (CI's runner: 6 GB free of 77 GB)
  const quiet = { warnPercent: 1, warnGb: 2, floorGb: 1 }
  check('the thresholds set to the lowest', 200, (await put(M, quiet)).status)
  const before = await health(M)
  // The server's disk is this machine's (the dev server, or CI's container on the runner's disk)
  const disk = statfsSync(REPO), room = disk.bavail * disk.bsize
  if (room < 1.5 * Math.max(disk.blocks * disk.bsize / 100, 2 * 1024 ** 3)) console.log(`SKIP  the thresholds heard by Instance health (this machine's disk is short of room even for 1% and 2 GB: ${Math.round(room / 1024 ** 2)} MB free)`)
  else {
    check('at those, Instance health is quiet', null, before)
    const saved = await put(M, { warnPercent: 50, warnGb: 10000, floorGb: 1 })
    const low = await health(M)
    check('warn under 10,000 GB: saved, and Instance health says the disk is low at once (the room is measured again, not kept 30 s)', [200, 'low'],
      [saved.status, low?.level])
    check('…the disk row\'s fields, exactly', ['floorBytes', 'free', 'kind', 'level', 'total'], Object.keys(low ?? {}).sort())
    check('…to whoever holds Manage storage, and nobody else', [true, null, null], [!!(await health(A)), await health(S), await health(U)])
    const [entry] = await query(`select details from audit_log where actor_id = $1 and action = 'storage.thresholds' order by created_at desc limit 1`, [M.id])
    check('…written in the audit log, with what it was', [50, 10000, 1, quiet.warnGb], [entry?.details.warnPercent, entry?.details.warnGb, entry?.details.floorGb, entry?.details.before?.warnGb])
    await put(M, quiet)
    check('put back: Instance health is quiet again at once', null, await health(M))
  }
  await put(M, { warnPercent, warnGb, floorGb })

  // ------------------------------------------------------------ stopping a job
  const stopped = await http(S.cookie, 'POST', `/api/instance/jobs/${won.json.job.id}/stop`)
  const ended = await http(M.cookie, 'POST', `/api/instance/jobs/${won.json.job.id}/stop`)
  check('Stop: refused to a role that can\'t read the lane; a job already ended answers 409', [403, 409, 'JOB_ENDED'], [stopped.status, ended.status, ended.json?.code])
} finally {
  await query(`update instance_settings set storage_warn_percent = $1, storage_warn_gb = $2, storage_floor_gb = $3 where id = 1`, [warnPercent, warnGb, floorGb])
  for (const s of sockets) s.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  for (const id of instanceRoles) await query(`delete from instance_roles where id = $1`, [id])
}
await finish()
