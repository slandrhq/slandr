// 0.9.18, Instance admin → Backups (lib/backups.ts, routes/instanceBackups): the
// Creator's alone (an Admin, a bot's token and a Creator with no password are
// refused); Back up now queues a job in the backup lane for the backup
// container (503 when the container hasn't answered in 90 seconds, 409 while
// another holds the lane), and says NOTIFY instance_jobs; the container's word
// (NOTIFY instance_job_updated) reaches the Creator's open pages as job:updated
// and Home's card hears a finished backup; a backup job nobody takes in five
// minutes fails, saying the service isn't running; the schedule (turning it
// off, or keeping fewer so backups go, asks for the password again and emails
// the Creator; lowering the number kept queues a removal of the oldest); Home's
// Instance health row (the last backup failed, else the service stopped, else
// none in 3 days, only once the service has reported);
// Instance admin → Storage's backups row. The container itself is played here
// by writing its rows; the real one is tried in CI's image job.
import { createHmac, hkdfSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, db, confirm, notConfirmed,
  takeOverEmail, restoreEmail, emailOn, waitForMail, inbox, envVar, REPO } from './helpers.mjs'

const P = 'it-bkp'
await cleanupLeftovers(P)
// The schedule's signature as the server makes it (lib/seal.ts's signSchedule, under the link's key), and the server's
// marks of a schedule changed outside Instance admin (one email a day each, three a day at most), cleared around the run
const LINK = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET'), 'utf8'), Buffer.alloc(0), Buffer.from('slandr backup link'), 32))
const scheduleSig = (r) => createHmac('sha256', LINK).update(`schedule v1\n${r.nightly}\n${r.time_utc}\n${r.keep}\n${r.schedule_saved_at ? r.schedule_saved_at.getTime() : ''}`).digest('base64url')
const redis = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
const clearOutsideMarks = async () => { const k = await redis.keys('backup:schedule-outside:*'); if (k.length) await redis.del(...k) }
await clearOutsideMarks()
const users = [], sockets = []
const keys = (o) => Object.keys(o ?? {}).sort()
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const UNCLAIMED = 'The backup service didn’t take this up in five minutes: it isn’t running. On the machine, deploy/slandr update starts it (it came with 0.9.18), and deploy/slandr status shows whether it stopped.'

// The instance's backups as they were, put back at the end
const [settingsBefore] = await query(`select * from backup_settings where id = 1`)
const backupsBefore = await query(`select * from instance_backups`)
const busyLane = await query(`select id from instance_jobs where lane = 'backup' and status in ('queued', 'running')`)
if (busyLane.length) {
  console.log('  SKIP  a backup job of the instance\'s own is queued or running; try again when it ends')
  await finish()
}
const madeHere = []
const clearJobs = async () => {
  await query(`delete from instance_jobs where lane = 'backup' and (id = any($1::uuid[]) or requested_by = any($2::text[]) or kind like 'it-bkp%')`, [madeHere, users.map((u) => u.id)])
}
// A backup job as the container leaves it: status, when it finished, its result and error
const plant = async (status, { finishedAgo = 0, result = null, error = null, kind = 'backup-now', createdAgo = 0, payload = {} } = {}) => {
  const [row] = await query(
    `insert into instance_jobs (lane, runner, kind, status, payload, result, error, created_at, started_at, finished_at, lines)
     values ('backup', 'backup', $1, $2, $3, $4, $5, now() - make_interval(secs => $6::int), now() - make_interval(secs => $6::int),
             case when $2 in ('done', 'failed', 'stopped') then now() - make_interval(secs => $7::int) end, '{"line one","refused: needs 13.6 GB free"}') returning id`,
    [kind, status, payload, result, error, createdAgo, finishedAgo])
  madeHere.push(row.id)
  return row.id
}
const backupAt = (daysAgo, i = 0) => {
  const d = new Date(Date.now() - daysAgo * 86_400_000 - i * 1000)
  return d.toISOString().replace(/[-:]/g, '').replace(/^(\d{4})(\d{2})(\d{2})T(\d{6})\.\d+Z$/, '$1-$2-$3T$4Z')
}
const plantBackup = async (daysAgo, i = 0, bytes = 1000) => {
  const stamp = backupAt(daysAgo, i)
  await query(`insert into instance_backups (stamp, bytes, database_bytes, uploads_bytes, has_env, complete, version, created_at)
    values ($1, $2, 600, 400, true, true, '0.9.18', now() - make_interval(secs => $3::int))`, [stamp, bytes, Math.round(daysAgo * 86400) + i])
  return stamp
}
const seen = (ago = 5) => query(`update backup_settings set service_seen_at = now() - make_interval(secs => $1::int), service_version = '0.9.18', disk_free = 5000000000, disk_total = 10000000000 where id = 1`, [ago])
// The one backup row (beside it, "Backups never leave this machine" is backups-offsite.test.mjs's)
const healthRow = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json?.rows?.find((r) => r.kind === 'backup' && r.state !== 'local-only') ?? null

let emailRow = null
try {
  // ------------------------------------------------------------ who
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  await query(`delete from instance_backups`)
  await query(`update backup_settings set nightly = false, time_utc = '03:15', keep = 14, last_scheduled_on = null, service_seen_at = null where id = 1`)

  const read = (u) => http(u.cookie, 'GET', '/api/instance/backups')
  const first = await read(C)
  check('the Creator reads the page: the service, the backups, the disk, the schedule, the job, the last failure, the last done',
    [200, ['backups', 'disk', 'failed', 'job', 'lastDone', 'offsite', 'schedule', 'service']], [first.status, keys(first.json)])
  check('…the service never reported: not running; no backups; the schedule as migration 0106 made it', [{ running: false, seenAt: null, version: null }, [], { nightly: false, timeUtc: '03:15', keep: 14 }, null],
    [first.json.service, first.json.backups, first.json.schedule, first.json.disk])
  check('an Admin (who holds every permission bit but isn\'t the Creator), a member and nobody signed in are refused', [403, 403, 401],
    [(await read(A)).status, (await read(U)).status, (await http(null, 'GET', '/api/instance/backups')).status])
  check('…in words', 'Only the Creator can do this.', (await read(A)).json?.message)
  const bot = (await http(C.cookie, 'POST', '/api/bots', { name: 'Backups Bot' })).json
  const asBot = (method, url, body) => fetch(`${BASE}${url}`, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${bot.token}`, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) }).then((r) => r.status)
  check('a bot\'s token, even the Creator\'s own bot\'s, reads and asks for nothing', [403, 403, 403],
    [await asBot('GET', '/api/instance/backups'), await asBot('POST', '/api/instance/backups'), await asBot('PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })])
  await http(C.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)
  // A second Creator whose account has no password (0.9.13): told to set one first, like the rest of Instance admin
  const N = await signUp(P, 'nopass', 'Noor Nopass')
  users.push(N)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [N.id])
  const [{ password: kept }] = await query(`select password from account where user_id = $1 and provider_id = 'credential'`, [N.id])
  await query(`update account set password = '' where user_id = $1 and provider_id = 'credential'`, [N.id])
  const np = await read(N)
  check('a Creator with no password: 403 PASSWORD_FIRST on the page, Back up now and the schedule', [403, 'PASSWORD_FIRST', 403, 403],
    [np.status, np.json?.code, (await http(N.cookie, 'POST', '/api/instance/backups')).status, (await http(N.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })).status])
  await query(`update account set password = $2 where user_id = $1 and provider_id = 'credential'`, [N.id, kept])
  await query(`update "user" set role = 'member' where id = $1`, [N.id])

  // ------------------------------------------------------------ Back up now
  const down = await http(C.cookie, 'POST', '/api/instance/backups')
  check('Back up now with no backup service: 503, saying what to do on the machine', [503, 'BACKUP_SERVICE_DOWN', true], [down.status, down.json?.code, /deploy\/slandr update/.test(down.json?.message ?? '')])
  await seen(120)
  check('…nor with one that last answered two minutes ago (three reports missed)', 503, (await http(C.cookie, 'POST', '/api/instance/backups')).status)
  await seen()
  const notified = []
  await db.query('LISTEN instance_jobs')
  db.on('notification', (n) => { if (n.channel === 'instance_jobs') notified.push(n.payload) })
  check('an Admin can\'t ask for one', 403, (await http(A.cookie, 'POST', '/api/instance/backups')).status)
  const asked = await http(C.cookie, 'POST', '/api/instance/backups')
  const job = asked.json?.job
  if (job) madeHere.push(job.id)
  check('the Creator asks: 202, a backup job queued for the container, from the page, by Cleo', [202, 'backup', 'backup-now', 'queued', 'page', { id: C.id, name: 'Cleo Creator' }],
    [asked.status, job?.lane, job?.kind, job?.status, job?.origin, job?.requestedBy])
  check('…the page\'s view comes with it, the job in it', job?.id, asked.json?.view?.job?.id)
  await until(() => notified.includes(job?.id))
  check('…and NOTIFY instance_jobs carries its id, for the container listening', true, notified.includes(job?.id))
  const runner = (await query(`select runner, payload from instance_jobs where id = $1`, [job.id]))[0]
  check('…its runner is the backup container; its payload says nothing a browser needs, only the server\'s signature and when it expires (the container takes no job without one, nor one past it)', ['backup', ['sig', 'expires'], true],
    [runner.runner, Object.keys(runner.payload), /^[A-Za-z0-9_-]{43}$/.test(runner.payload.sig ?? '')])
  const again = await http(C.cookie, 'POST', '/api/instance/backups')
  check('a second while it waits: 409, with the one that holds the lane', [409, 'LANE_BUSY', job.id], [again.status, again.json?.code, again.json?.job?.id])
  const [audited] = await query(`select details from audit_log where actor_id = $1 and action = 'backup.requested' order by created_at desc limit 1`, [C.id])
  check('the audit log has it, as Cleo\'s', [job.id, 'Cleo Creator'], [audited?.details.jobId, audited?.details.actorName])

  // ------------------------------------------------------------ the container's word, passed on
  const sc = await connect(C), sa = await connect(A)
  sockets.push(sc, sa)
  const heard = { c: [], a: [], health: 0 }
  sc.on('job:updated', (p) => heard.c.push(`${p.job.status}:${p.job.id}`))
  sa.on('job:updated', (p) => heard.a.push(`${p.job.status}:${p.job.id}`))
  sc.on('instance:health', () => heard.health++)
  await sleep(300)
  await query(`update instance_jobs set status = 'running', started_at = now(), heartbeat_at = now(), progress = '{"step":"database","bytes":5}' where id = $1`, [job.id])
  await query(`select pg_notify('instance_job_updated', $1)`, [job.id])
  await until(() => heard.c.length > 0)
  check('the container says a job changed (NOTIFY instance_job_updated): the Creator\'s page hears job:updated, running', [`running:${job.id}`], heard.c)
  await query(`update instance_jobs set status = 'done', finished_at = now(), result = '{"stamp":"x","bytes":10}' where id = $1`, [job.id])
  await query(`select pg_notify('instance_job_updated', $1)`, [job.id])
  await until(() => heard.c.length > 1 && heard.health > 0)
  await sleep(300)
  check('…done, with Home\'s card told to look again; an Admin hears none of it', [[`running:${job.id}`, `done:${job.id}`], true, []], [heard.c, heard.health > 0, heard.a])
  heard.c.length = 0
  await query(`select pg_notify('instance_job_updated', 'not-an-id')`)
  await sleep(300)
  check('a word that isn\'t a job\'s id is ignored', [], heard.c)

  // ------------------------------------------------------------ nobody takes it
  const stuck = await plant('queued', { createdAgo: 6 * 60 })
  const stuckRead = (await http(C.cookie, 'GET', `/api/instance/jobs/${stuck}`)).json?.job
  check('a backup job nobody took in five minutes fails, saying the service isn\'t running', ['failed', UNCLAIMED], [stuckRead?.status, stuckRead?.error])
  const fresh = await plant('queued', { createdAgo: 60 })
  check('…one queued a minute ago still waits (the container may be busy or starting)', 'queued', (await http(C.cookie, 'GET', `/api/instance/jobs/${fresh}`)).json?.job?.status)
  await clearJobs()

  // ------------------------------------------------------------ the schedule
  const put = (u, body) => http(u.cookie, 'PUT', '/api/instance/backups/schedule', body)
  check('an Admin can\'t change the schedule', 403, (await put(A, { nightly: true, timeUtc: '03:15', keep: 5 })).status)
  check('a time that isn\'t HH:MM, keeping none or 91: 400', [400, 400, 400, 400],
    [(await put(C, { nightly: true, timeUtc: '3:15', keep: 5 })).status, (await put(C, { nightly: true, timeUtc: '24:00', keep: 5 })).status,
      (await put(C, { nightly: true, timeUtc: '03:15', keep: 0 })).status, (await put(C, { nightly: true, timeUtc: '03:15', keep: 91 })).status])
  await notConfirmed(C)
  const on = await put(C, { nightly: true, timeUtc: '09:15', keep: 5 })
  check('turning it on needs no password again: saved', [200, { nightly: true, timeUtc: '09:15', keep: 5 }], [on.status, on.json?.schedule])
  const [onAudit] = await query(`select details from audit_log where actor_id = $1 and action = 'backup.schedule' order by created_at desc limit 1`, [C.id])
  // (jsonb keeps its keys shortest first)
  check('…in the audit log with what it was', [true, '09:15', 5, { keep: 14, nightly: false, timeUtc: '03:15' }], [onAudit?.details.nightly, onAudit?.details.timeUtc, onAudit?.details.keep, onAudit?.details.before])
  const [{ last }] = await query(`select to_char(last_scheduled_on, 'YYYY-MM-DD') as last from backup_settings where id = 1`)
  const [{ past }] = await query(`select (now() at time zone 'utc')::time >= '09:15'::time as past`)
  check('…a time already past today counts as run today (it never fires at once on being turned on); a time still to come waits for it',
    past ? new Date().toISOString().slice(0, 10) : null, last)

  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  await notConfirmed(C)
  const offRefused = await put(C, { nightly: false, timeUtc: '09:15', keep: 5 })
  check('turning it off without proving it\'s you: 403 CONFIRM_FIRST, still on', [403, 'CONFIRM_FIRST', true],
    [offRefused.status, offRefused.json?.code, (await read(C)).json?.schedule.nightly])
  check('Confirm it\'s you', 204, (await confirm(C)).status)
  const off = await put(C, { nightly: false, timeUtc: '09:15', keep: 5 })
  check('…then it turns off', [200, false], [off.status, off.json?.schedule.nightly])
  const mail = await waitForMail(C.email)
  check('…and the Creator is emailed', [1, true], [mail.length, /nightly backup .* was turned off/.test(mail[0]?.subject ?? '')])

  // ------------------------------------------------------------ fewer kept
  for (let i = 0; i < 4; i++) await plantBackup(i + 1, i)
  await notConfirmed(C)
  check('keeping 4 of 4 (nothing goes) needs no password again', 200, (await put(C, { nightly: false, timeUtc: '09:15', keep: 4 })).status)
  const fewerRefused = await put(C, { nightly: false, timeUtc: '09:15', keep: 2 })
  check('keeping 2 of 4 without proving it\'s you: 403 CONFIRM_FIRST, still 4, nothing queued', [403, 'CONFIRM_FIRST', 4, 0],
    [fewerRefused.status, fewerRefused.json?.code, (await read(C)).json?.schedule.keep, (await query(`select id from instance_jobs where lane = 'backup' and status = 'queued'`)).length])
  await confirm(C)
  const fewer = await put(C, { nightly: false, timeUtc: '09:15', keep: 2 })
  const prune = (await query(`select id, kind, status from instance_jobs where lane = 'backup' and status = 'queued' and requested_by = $1`, [C.id]))[0]
  check('…confirmed: saved, and a removal of the oldest queued for the container', [200, true, 'prune'], [fewer.status, fewer.json?.pruning, prune?.kind])
  const fewerMail = await waitForMail(C.email, 2)
  check('…and the Creator is emailed that the oldest 2 go', [true, true], [fewerMail.some((m) => /Fewer backups of .* are kept/.test(m.subject)), fewerMail.some((m) => /the oldest 2 go from the machine/.test(m.text ?? ''))])

  // ------------------------------------------------------------ the schedule changed outside Instance admin (0.10.0, D12)
  // The page's save is signed by the server; the backup service, finding a row that isn't, says NOTIFY
  // slandr_backup_settings (backup-service.test.mjs runs the real one), and the server reads the row again, checks its
  // signature itself and emails every Creator
  const C2 = await signUp(P, 'cora', 'Cora Creator')
  users.push(C2)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C2.id])
  const row = async () => (await query(`select nightly, time_utc, keep, schedule_saved_at, to_jsonb(b) ->> 'schedule_sig' as schedule_sig from backup_settings b where id = 1`))[0]
  const signedRow = async () => { const r = await row(); return r.schedule_sig === scheduleSig(r) }
  check('the page\'s save is signed by the server: over the switch, the time, the number kept and when it was saved', true, await signedRow())
  const outside = async (u) => (await inbox(u.email)).filter((m) => /changed outside the Control panel/.test(m.subject ?? ''))
  const nudge = () => query(`select pg_notify('slandr_backup_settings', '')`)
  for (let i = 0; i < 10; i++) await nudge()
  await sleep(1500)
  check('NOTIFY slandr_backup_settings 10 times from anyone, the row signed: no email', [0, 0], [(await outside(C)).length, (await outside(C2)).length])
  // Someone who can write to the database, without deploy/.env: keep 1 and the nightly backup off
  await query(`update backup_settings set keep = 1, nightly = false where id = 1`)
  check('…a row written to the database by someone else isn\'t signed', false, await signedRow())
  const told = Date.now()
  await nudge()
  const both = await until(async () => (await outside(C)).length >= 1 && (await outside(C2)).length >= 1, 5000)
  const took = Date.now() - told
  const [mailC] = await outside(C)
  check('…the service\'s word: one email to each Creator within 5 s, saying what the schedule now says and that at least 3 are kept',
    [true, true, 1, 1, true, true], [both, took < 5000, (await outside(C)).length, (await outside(C2)).length,
      /changed outside the Control panel: nightly backups off, keeping 1 backup\./.test(mailC?.text ?? ''), /keeps at least 3 backups/.test(mailC?.text ?? '')])
  if (both) console.log(`        (the emails came ${took} ms after the word)`)
  for (let i = 0; i < 10; i++) { await query(`update backup_settings set keep = 1, nightly = false where id = 1`); await nudge() }
  await sleep(2000)
  check('…the same write and word 10 times more: no second email that day', [1, 1], [(await outside(C)).length, (await outside(C2)).length])
  for (const k of [4, 5, 6, 7]) { await query(`update backup_settings set keep = $1 where id = 1`, [k]); await nudge(); await sleep(400) }
  await sleep(1500)
  // (read F8 S1: past the day's three, one more with the schedule as it is then, the last that day; then none)
  const lastMail = ((await outside(C))[0]?.text ?? '').replace(/\s+/g, ' ')
  check('…four other schedules written outside: two email once each (the day\'s three), the third once more, the last that day, with what it says; the fourth nothing',
    [4, 4, true, true], [(await outside(C)).length, (await outside(C2)).length, /keeping 6 backups\./.test(lastMail), /This is the last email about it today/.test(lastMail)])
  check('…none of it is undone: the row says what was written (the service keeps at least 3, backup-service.test.mjs)', 7, (await row()).keep)
  await clearOutsideMarks()
  await restoreEmail(emailRow)
  emailRow = null
  check('…the page shows it as the job holding the lane', 'prune', fewer.json?.job?.kind)
  const more = await put(C, { nightly: false, timeUtc: '09:15', keep: 6 })
  check('keeping more queues nothing', [200, false], [more.status, more.json?.pruning])
  await clearJobs()

  // ------------------------------------------------------------ what the page shows of them
  const listed = (await read(C)).json
  check('the backups, newest first, each with its size, parts, whether whole, and version', [4, ['at', 'bytes', 'complete', 'databaseBytes', 'hasEnv', 'offsite', 'seconds', 'stamp', 'uploadsBytes', 'version'], true],
    [listed.backups.length, keys(listed.backups[0]), listed.backups[0].at > listed.backups[3].at])
  check('…the room where they\'re kept, as the service last saw it; the service running', [{ free: 5000000000, total: 10000000000 }, true, '0.9.18'],
    [listed.disk, listed.service.running, listed.service.version])

  // ------------------------------------------------------------ Home's Instance health card
  await query(`delete from instance_backups`)
  await plantBackup(1)
  check('a backup yesterday: no row', null, await healthRow(C))
  await plant('failed', { createdAgo: 120, finishedAgo: 60, result: { reason: 'room' }, error: 'It didn’t start: the disk has 6.1 GB free…', payload: { scheduled: true } })
  const failedRow = await healthRow(C)
  check('the last backup failed (after the newest backup): the Creator\'s row says so, when, and why in a word', ['failed', 'room', true], [failedRow?.state, failedRow?.reason, !!failedRow?.at])
  check('…an Admin has no backup row', null, await healthRow(A))
  const page = (await read(C)).json
  check('…the page\'s failure: its reason, that the schedule started it, its words and log', ['room', 'schedule', 'failed', 2], [page.failed?.reason, page.failed?.origin, page.failed?.status, page.failed?.lines.length])
  await plant('done', { finishedAgo: 30, createdAgo: 40 })
  check('a backup finished after the failure answers it: no row', null, await healthRow(C))
  await clearJobs()
  // One that started before the newest backup was made (its folder is there: cut off while it was put in place) isn't a failure
  await plant('failed', { createdAgo: 2 * 86400, finishedAgo: 30, result: { reason: 'database' } })
  check('a failure that started before the newest backup isn\'t shown', null, await healthRow(C))
  await clearJobs()
  await plant('stopped', { finishedAgo: 30 })
  check('one cut off before it finished (nobody asked it to stop) counts as failed', ['failed', 'stopped'], [(await healthRow(C))?.state, (await healthRow(C))?.reason])
  await query(`update instance_jobs set stop_requested_at = now() where lane = 'backup' and status = 'stopped' and id = any($1::uuid[])`, [madeHere])
  check('…one the Creator stopped doesn\'t', null, await healthRow(C))
  await clearJobs()
  await query(`delete from instance_backups`)
  const oldStamp = await plantBackup(4)
  const stale = await healthRow(C)
  check('the newest backup 4 days old: "No backup in 3 days", with when it was', ['stale', true], [stale?.state, !!stale?.at && Math.abs(new Date(stale.at).getTime() - (Date.now() - 4 * 86_400_000)) < 120_000])
  await query(`delete from instance_backups where stamp = $1`, [oldStamp])
  const [{ setup }] = await query(`select setup_completed_at < now() - interval '3 days' as setup from instance_settings where id = 1`)
  check('no backup at all, on an instance set up more than 3 days ago: stale, never backed up', setup ? { kind: 'backup', state: 'stale', at: null, reason: null } : null, await healthRow(C))
  await seen(11 * 60)
  const gone = await healthRow(C)
  check('the backup service quiet for 11 minutes: "The backup service stopped", with when it last answered', ['service', true], [gone?.state, !!gone?.at])
  await seen(5 * 60)
  check('…quiet for 5 (an update\'s restart): not yet', true, (await healthRow(C))?.state !== 'service')
  await query(`update backup_settings set service_seen_at = null where id = 1`)
  check('…but not before the backup service ever reported: backups are deploy/backup.sh\'s then, which the server can\'t see', null, await healthRow(C))
  await seen()

  // ------------------------------------------------------------ Instance admin → Storage
  await plantBackup(1, 0, 3000)
  await plantBackup(2, 1, 2000)
  const storage = (await http(A.cookie, 'GET', '/api/instance/storage')).json
  check('Storage (Manage storage) counts the backups the service found: how many, how big, the oldest, how many kept',
    [2, 5000, true, 6], [storage?.beside?.backups?.count, storage?.beside?.backups?.bytes, !!storage?.beside?.backups?.oldest, storage?.beside?.backups?.keep])
} finally {
  for (const so of sockets) so.disconnect()
  if (emailRow) await restoreEmail(emailRow)
  await clearOutsideMarks().catch(() => {})
  redis.disconnect()
  await clearJobs()
  await query(`delete from audit_log where action like 'backup.%' and actor_id = any($1::text[])`, [users.map((u) => u.id)])
  await query(`delete from instance_backups`)
  for (const b of backupsBefore) {
    await query(`insert into instance_backups (stamp, bytes, database_bytes, uploads_bytes, has_env, complete, version, job_id, seconds, created_at, seen_at)
      values ($1, $2, $3, $4, $5, $6, $7, null, $8, $9, $10) on conflict do nothing`,
    [b.stamp, b.bytes, b.database_bytes, b.uploads_bytes, b.has_env, b.complete, b.version, b.seconds, b.created_at, b.seen_at])
  }
  if (settingsBefore) {
    await query(`update backup_settings set nightly = $1, time_utc = $2, keep = $3, last_scheduled_on = $4, service_seen_at = $5, service_version = $6, disk_free = $7, disk_total = $8 where id = 1`,
      [settingsBefore.nightly, settingsBefore.time_utc, settingsBefore.keep, settingsBefore.last_scheduled_on, settingsBefore.service_seen_at, settingsBefore.service_version, settingsBefore.disk_free, settingsBefore.disk_total])
  }
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
