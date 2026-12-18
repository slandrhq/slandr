// 0.9.18, the instance's own jobs (lib/jobs.ts): the runner the Storage page,
// Backups and the host helper share. One at a time in each lane (the unique
// index, and createJob's LaneBusy, which the routes answer 409 with); who may
// read a job (the disk's with Manage storage, backups and the host's by the
// Creator alone; a bot's token never); job:updated to the lane's room only;
// a job whose runner went away (heartbeat a minute old: a restart) marked
// stopped when one is read, its work kept; the runner itself (claiming,
// progress, a log of the newest 200 lines, stopping, failing, NOTIFY for the
// backup container), run from this checkout as a second process.
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, db } from './helpers.mjs'

const P = 'it-jobs'
await cleanupLeftovers(P)
const users = [], sockets = [], instanceRoles = []
const keys = (o) => Object.keys(o ?? {}).sort()
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const I = { OWN_SERVERS: 1 << 6, MAKE_BOTS: 1 << 17, MANAGE_SAFETY: 1 << 21, MANAGE_STORAGE: 1 << 22 }
const KIND = 'it-jobs-test'

// A job planted straight in the table, as a runner would leave it (jsonb keeps its keys shortest first, so the
// expected objects below are written in that order)
const plant = async (lane, runner, status, { heartbeat = null, created = 0, by = null } = {}) => (await query(
  `insert into instance_jobs (lane, runner, kind, status, requested_by, heartbeat_at, created_at, started_at, progress, lines)
   values ($1, $2, $3, $4, $5, case when $6::int is null then null else now() - make_interval(secs => $6::int) end,
           now() - make_interval(secs => $7::int), case when $4 = 'running' then now() - interval '5 minutes' end,
           '{"step":"walk","done":3,"total":10}', '{one,two}') returning id`,
  [lane, runner, KIND, status, by, heartbeat, created]))[0].id
const clearLanes = () => query(`delete from instance_jobs where kind = $1 or kind like 'it-jobs-%'`, [KIND])
const busy = async () => (await query(`select lane from instance_jobs where status in ('queued', 'running') order by lane`)).map((r) => r.lane)

// A job already queued or running on this instance (not this suite's) holds its lane: say so and stop
await clearLanes()
const held = await busy()
if (held.length) {
  console.log(`  SKIP  the instance has jobs of its own in ${held.join(', ')}; try again when they end`)
  await finish()
}

try {
  // ------------------------------------------------------------ the people
  // Cleo: the Creator here. Ada: an Admin (Manage storage, which the Admin role holds since 0104). Sol: an instance
  // role with Manage safety only (Instance admin opens, Storage doesn't). Sam: a role with Manage storage only. Uma: nobody.
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), S = await signUp(P, 'sol', 'Sol Safety'),
    M = await signUp(P, 'sam', 'Sam Storage'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, S, M, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  for (const [who, name, permissions] of [[S, 'JOBS Safety', I.MANAGE_SAFETY | I.OWN_SERVERS], [M, 'JOBS Storage', I.MANAGE_STORAGE | I.OWN_SERVERS | I.MAKE_BOTS]]) {
    const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `${name} ${Date.now()}`, permissions })).json.role
    instanceRoles.push(role.id)
    await query(`update "user" set instance_role_id = $2 where id = $1`, [who.id, role.id])
  }
  const [adminRole] = await query(`select permissions from instance_roles where builtin = 'admin'`)
  check('the Admin role holds Manage storage (migration 0104)', true, (adminRole.permissions & I.MANAGE_STORAGE) !== 0)

  const s = {}, heard = {}
  for (const u of [C, A, S, M]) {
    s[u.id] = await connect(u); sockets.push(s[u.id]); heard[u.id] = []
    s[u.id].on('job:updated', (p) => heard[u.id].push(`${p.job.lane}:${p.job.status}:${p.job.id}`))
  }
  const read = (u, id) => http(u.cookie, 'GET', `/api/instance/jobs/${id}`)

  // ------------------------------------------------------------ one at a time in each lane
  const storageJob = await plant('storage', 'server', 'running', { heartbeat: 2, by: A.id })
  let second = null
  try { await plant('storage', 'server', 'queued') } catch (err) { second = err.code }
  check('the lane is held: a second storage job while one runs is refused by the index', '23505', second)
  const backupJob = await plant('backup', 'backup', 'queued', { created: 5 })
  const hostJob = await plant('host', 'host', 'running', { heartbeat: 3, by: C.id })
  check('…while other lanes take one each', ['backup', 'host', 'storage'], await busy())

  // ------------------------------------------------------------ who may read a job
  const view = await read(A, storageJob)
  check('the disk\'s job, read with Manage storage: as the page sees it', [200, ['createdAt', 'error', 'finishedAt', 'id', 'kind', 'lane', 'lines', 'progress', 'requestedBy', 'result', 'startedAt', 'status', 'stopRequested']], [view.status, keys(view.json?.job)])
  check('…its lane, kind, status, who asked, progress and log; never its payload', ['storage', KIND, 'running', { id: A.id, name: 'Ada Admin' }, { done: 3, step: 'walk', total: 10 }, ['one', 'two'], false, null],
    [view.json.job.lane, view.json.job.kind, view.json.job.status, view.json.job.requestedBy, view.json.job.progress, view.json.job.lines, view.json.job.stopRequested, view.json.job.finishedAt])
  check('the disk\'s job: the Creator, Ada and Sam read it; Sol (Instance admin, no Manage storage) and Uma don\'t', [200, 200, 200, 403, 403],
    await Promise.all([C, A, M, S, U].map((u) => read(u, storageJob).then((r) => r.status))))
  check('a backup and a host job: the Creator only, Manage storage or not', [[200, 403, 403, 403], [200, 403, 403, 403]],
    await Promise.all([backupJob, hostJob].map((id) => Promise.all([C, A, M, S].map((u) => read(u, id).then((r) => r.status))))))
  check('…refused in words', 'Only the Creator can read this.', (await read(A, backupJob)).json?.message)
  check('signed out 401; no such job, or not an id, 404', [401, 404, 404],
    [(await http(null, 'GET', `/api/instance/jobs/${storageJob}`)).status, (await read(C, '00000000-0000-4000-8000-000000000000')).status, (await read(C, 'nope')).status])
  const bot = (await http(M.cookie, 'POST', '/api/bots', { name: 'Jobs Bot' })).json
  const asBot = await fetch(`${BASE}/api/instance/jobs/${storageJob}`, { headers: { Origin: ORIGIN, Authorization: `Bearer ${bot.token}` } })
  check('a bot\'s token reads no job', 403, asBot.status)
  await http(M.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)

  // ------------------------------------------------------------ a job whose runner went away
  // Storage: heartbeat 2 minutes old; a server job still queued after 2 minutes; a backup job running with a stale
  // heartbeat (the container restarted); the backup container's queued job and the host's running one are left alone.
  await query(`update instance_jobs set heartbeat_at = now() - interval '2 minutes' where id = $1`, [storageJob])
  await query(`delete from instance_jobs where id = $1`, [backupJob])
  const staleBackup = await plant('backup', 'backup', 'running', { heartbeat: 120 })
  await query(`update instance_jobs set heartbeat_at = now() - interval '10 minutes' where id = $1`, [hostJob])
  for (const id of Object.keys(heard)) heard[id].length = 0
  const after = (await read(A, storageJob)).json.job
  check('read again: the storage job is marked stopped by a restart, with what it did kept', ['stopped', 'Stopped by a restart. What was done before it stays done.', true, { done: 3, step: 'walk', total: 10 }, ['one', 'two']],
    [after.status, after.error, after.finishedAt !== null, after.progress, after.lines])
  const backupAfter = (await read(C, staleBackup)).json.job
  check('…a backup job gone quiet too; the host helper\'s job is read from its outbox instead, so it stays', ['stopped', 'running'], [backupAfter.status, (await read(C, hostJob)).json.job.status])
  await until(() => heard[A.id].length > 0 && heard[C.id].length > 1)
  await sleep(300)
  check('job:updated: the storage job to Manage storage\'s room (the Creator, Ada, Sam), the backup job to the Creator\'s only, nothing to Sol',
    [[`backup:stopped:${staleBackup}`, `storage:stopped:${storageJob}`], [`storage:stopped:${storageJob}`], [], [`storage:stopped:${storageJob}`]],
    [[...heard[C.id]].sort(), heard[A.id], heard[S.id], heard[M.id]])
  const queuedOld = await plant('storage', 'server', 'queued', { created: 120 })
  check('a server job still queued after a minute (its process ended before taking it): stopped when read', 'stopped', (await read(C, queuedOld)).json.job.status)
  const fresh = await plant('storage', 'server', 'running', { heartbeat: 5 })
  check('one whose heartbeat is fresh keeps running', 'running', (await read(C, fresh)).json.job.status)
  await clearLanes()

  // ------------------------------------------------------------ the runner, in a second process
  // createJob, runJob, claimJob, requestStop and finishJob run from this checkout against the same database, with a
  // stand-in for the live connection that keeps what was sent where. The suite LISTENs for the backup container's word.
  const notified = []
  await db.query('LISTEN instance_jobs')
  // Only jobs' ids: since 0.10.0 F8 the channel also carries the server's signed "schedule <ms> <sig>" word to the
  // backup service, said again each minute, which can land while this listens
  const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  db.on('notification', (n) => { if (n.channel === 'instance_jobs' && JOB_ID.test(n.payload)) notified.push(n.payload) })
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { sql } = await import('drizzle-orm')
    const jobs = await import('./src/lib/jobs.ts')
    const row = async (id, cols) => (await getDb().execute(sql.raw('select ' + cols + " from instance_jobs where id = '" + id + "'"))).rows[0]
    const told = []
    const fastify = { db: getDb(), io: { to: (room) => ({ emit: (e, p) => told.push(room + ' ' + e + ' ' + p.job.lane + ':' + p.job.status) }) }, log: { info() {}, warn() {}, error() {} } }
    const out = {}
    const by = process.env.JOBS_BY
    const first = await jobs.createJob(fastify, { lane: 'storage', kind: 'it-jobs-test', requestedBy: by, payload: { secret: 'kept from browsers' } })
    try { await jobs.createJob(fastify, { lane: 'storage', kind: 'it-jobs-test', requestedBy: by }); out.busy = 'none' }
    catch (err) { out.busy = [err.constructor.name, err.job?.id === first.id, err.message] }
    await jobs.runJob(fastify, first.id, async (ctx) => {
      for (let i = 0; i < 205; i++) await ctx.log('line ' + i)
      await ctx.progress({ step: 'walk', done: 10, total: 10 }, 'walked')
      return { files: 3 }
    })
    const a = await row(first.id, 'status, result, lines, progress, payload, started_at is not null as started, finished_at is not null as finished')
    out.done = [a.status, a.result, a.lines.length, a.lines[0], a.lines[199], a.progress, a.payload, a.started, a.finished]
    const second = await jobs.createJob(fastify, { lane: 'storage', kind: 'it-jobs-test', requestedBy: by })
    setTimeout(() => jobs.requestStop(fastify, second.id), 300)
    await jobs.runJob(fastify, second.id, async (ctx) => {
      for (let i = 0; ; i++) { await ctx.checkStop({ done: i }); await new Promise((r) => setTimeout(r, 30)) }
    })
    const b = await row(second.id, 'status, result, stop_requested_at is not null as asked')
    out.stopped = [b.status, b.result.done > 0, b.asked]
    const third = await jobs.createJob(fastify, { lane: 'storage', kind: 'it-jobs-test', requestedBy: by })
    await jobs.runJob(fastify, third.id, async () => { throw new Error('The disk could not be read.') })
    const c = await row(third.id, 'status, error')
    out.failed = [c.status, c.error]
    const backup = await jobs.createJob(fastify, { lane: 'backup', kind: 'it-jobs-test', requestedBy: by })
    out.backupId = backup.id
    const claimed = await jobs.claimJob(getDb(), 'backup', backup.id)
    const again = await jobs.claimJob(getDb(), 'backup', backup.id)
    out.claim = [claimed?.status, again]
    out.notOurs = await jobs.claimJob(getDb(), 'server', backup.id)
    await jobs.reportProgress(fastify, backup.id, { step: 'database', percent: 40 }, 'dumping the database')
    out.finished = [await jobs.finishJob(fastify, backup.id, { status: 'done', result: { bytes: 1024 } }), await jobs.finishJob(fastify, backup.id, { status: 'failed', error: 'late' })]
    const waiting = await jobs.createJob(fastify, { lane: 'backup', kind: 'it-jobs-test', requestedBy: null })
    const stoppedNow = await jobs.requestStop(fastify, waiting.id)
    out.stopQueued = [stoppedNow?.status, stoppedNow?.stopRequested, await jobs.requestStop(fastify, waiting.id)]
    await new Promise((r) => setTimeout(r, 500))
    out.told = told
    await closeDb()
    console.log('JOBS ' + JSON.stringify(out))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, JOBS_BY: A.id } })
  const out = JSON.parse(/JOBS (.*)/.exec(run.stdout)?.[1] ?? 'null')
  if (out === null) {
    // Where the checkout can't run the server's code (CI's API is a container, the checkout only the tests' side), say so
    const why = (run.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (run.error?.message ?? 'no output')
    console.log(`  SKIP  the runner in a second process (it couldn't run from this checkout: ${why.slice(0, 160)})`)
  } else {
    check('createJob while the lane is held: LaneBusy, naming the job that holds it (the routes answer 409 with it)',
      ['LaneBusy', true, 'Something is already being measured or cleaned up. Wait for it to finish.'], out.busy)
    check('runJob: done with its result, the newest 200 lines of its log, its last progress; the payload stays in the row',
      ['done', { files: 3 }, 200, 'line 6', 'walked', { done: 10, step: 'walk', total: 10 }, { secret: 'kept from browsers' }, true, true], out.done)
    check('asked to stop between batches: stopped, with what it did so far', ['stopped', true, true], out.stopped)
    check('work that throws: failed, in its words', ['failed', 'The disk could not be read.'], out.failed)
    check('claimJob: the backup container takes its job once, and the server never takes the container\'s', [['running', null], null], [out.claim, out.notOurs])
    check('finishJob ends a job once; a second end is refused', [true, false], out.finished)
    check('a queued job asked to stop ends at once; asking again finds nothing to stop', ['stopped', true, null], out.stopQueued)
    await until(() => notified.length >= 2)
    check('a job for the backup container is announced with NOTIFY instance_jobs (its id); the server\'s own jobs aren\'t', true,
      notified.includes(out.backupId) && notified.length === 2)
    const rooms = new Set(out.told.map((t) => t.split(' ')[0]))
    check('every change is sent to its lane\'s room: the disk\'s to instance-storage, backups to instance-creator', [['instance-creator', 'instance-storage'], true, true],
      [[...rooms].sort(), out.told.every((t) => t.startsWith(t.includes(' storage:') ? 'instance-storage' : 'instance-creator')),
        ['storage:done', 'storage:stopped', 'storage:failed', 'backup:done'].every((end) => out.told.some((t) => t.endsWith(' ' + end)))])
    const [{ n }] = await query(`select count(*)::int as n from instance_jobs where kind = $1 and status in ('queued', 'running')`, [KIND])
    check('nothing of the runner\'s left holding a lane', 0, n)
  }
  await db.query('UNLISTEN instance_jobs')

  // ------------------------------------------------------------ a job that was marked stopped while it ran
  // Its heartbeat lagged (a stall), the server marked it stopped and its lane was free again: at its next look it stops
  // too, rather than running on beside the lane's next job
  const lagged = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { sql } = await import('drizzle-orm')
    const jobs = await import('./src/lib/jobs.ts')
    const fastify = { db: getDb(), io: { to: () => ({ emit() {} }) }, log: { info() {}, warn() {}, error() {} } }
    const job = await jobs.createJob(fastify, { lane: 'storage', kind: 'it-jobs-lag', requestedBy: null })
    let looks = 0, beforeReconcile = null
    await jobs.runJob(fastify, job.id, async (ctx) => {
      beforeReconcile = await ctx.stopped()
      await getDb().execute(sql.raw("update instance_jobs set heartbeat_at = now() - interval '5 minutes' where id = '" + job.id + "'"))
      await jobs.reconcileStale(fastify)
      for (;;) { looks++; await ctx.checkStop({ looks }); if (looks > 50) return { ranOn: true } }
    })
    const row = (await getDb().execute(sql.raw("select status, error, result from instance_jobs where id = '" + job.id + "'"))).rows[0]
    await closeDb()
    console.log('LAG ' + JSON.stringify({ beforeReconcile, looks, status: row.status, error: row.error, result: row.result }))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000 })
  const lag = JSON.parse(/LAG (.*)/.exec(lagged.stdout)?.[1] ?? 'null')
  if (lag === null) console.log(`  SKIP  a job marked stopped while it ran (it couldn't run from this checkout: ${((lagged.stderr ?? '').trim().split('\n').pop() ?? '').slice(0, 160)})`)
  else check('a running job marked stopped by reconcile (its heartbeat pushed back) sees it at its next checkStop, and stays stopped with the restart\'s words',
    [false, 1, 'stopped', 'Stopped by a restart. What was done before it stays done.', null], [lag.beforeReconcile, lag.looks, lag.status, lag.error, lag.result])

  // ------------------------------------------------------------ requireCreator
  // The Creator's guard (middleware/requireAuth.ts), handed requests as the auth plugin decorates them
  const guard = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { requireCreator } = await import('./src/middleware/requireAuth.ts')
    const ask = async (user, sessionId = 'session-1') => {
      let sent = null
      const reply = { status(code) { sent = { status: code }; return this }, send(body) { sent = { ...body, ...sent }; return this } }
      await requireCreator({ user, sessionId }, reply)
      return sent ? [sent.status, sent.message ?? null] : 'passed'
    }
    const creator = { id: 'c', bot: false, deactivatedAt: null, instance: { isCreator: true, permissions: 0, role: null, rank: null } }
    const out = {
      creator: await ask(creator),
      admin: await ask({ ...creator, instance: { isCreator: false, permissions: 8388475, role: { id: 'r', name: 'Admin', position: 6 }, rank: 6 } }),
      bot: await ask({ ...creator, bot: true }),
      token: await ask(creator, 'token:abc'),
      passwordFirst: await ask({ ...creator, instance: { ...creator.instance, passwordFirst: true } }),
      deactivated: await ask({ ...creator, deactivatedAt: new Date() }),
      signedOut: await ask(null),
    }
    console.log('GUARD ' + JSON.stringify(out))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000 })
  const g = JSON.parse(/GUARD (.*)/.exec(guard.stdout)?.[1] ?? 'null')
  if (g === null) console.log(`  SKIP  requireCreator (it couldn't run from this checkout: ${((guard.stderr ?? '').trim().split('\n').pop() ?? '').slice(0, 160)})`)
  else {
    const only = [403, 'Only the Creator can do this.']
    check('requireCreator: the Creator passes; an Admin, a bot, a bot\'s token are refused', ['passed', only, only, only], [g.creator, g.admin, g.bot, g.token])
    check('…a Creator with no password yet is told to set one; a deactivated account and nobody signed in are refused',
      [[403, 'Set a password to use the Control panel. You can set one under Your account → Security.'], [403, 'This account is deactivated.'], [401, 'You must be logged in.']], [g.passwordFirst, g.deactivated, g.signedOut])
  }

  // ------------------------------------------------------------ the rooms follow a change of permissions
  await clearLanes()
  const samRole = instanceRoles[1]
  const dropped = await http(A.cookie, 'PATCH', `/api/instance/roles/${samRole}`, { permissions: I.OWN_SERVERS | I.MAKE_BOTS })
  await sleep(600)
  for (const id of Object.keys(heard)) heard[id].length = 0
  const afterDrop = await plant('storage', 'server', 'running', { heartbeat: 120 })
  await read(A, afterDrop)
  await until(() => heard[A.id].length > 0)
  await sleep(300)
  check('Sam\'s role loses Manage storage: Sam no longer hears the disk\'s jobs, Ada still does', [200, [], [`storage:stopped:${afterDrop}`]], [dropped.status, heard[M.id], heard[A.id]])
  // The Creator hands the instance on to Ada (who holds the top role): the Creator's room moves with it
  const [top] = await query(`select id from instance_roles order by position desc limit 1`)
  await query(`update "user" set instance_role_id = $2 where id = $1`, [A.id, top.id])
  const handed = await http(C.cookie, 'POST', `/api/instance/users/${A.id}/make-creator`)
  await sleep(600)
  for (const id of Object.keys(heard)) heard[id].length = 0
  const afterHand = await plant('backup', 'backup', 'running', { heartbeat: 120 })
  await read(A, afterHand)
  await until(() => heard[A.id].length > 0)
  await sleep(300)
  check('make-creator: the new Creator hears backups\' jobs, the former one no longer does', [204, [`backup:stopped:${afterHand}`], []], [handed.status, heard[A.id], heard[C.id]])
} finally {
  for (const so of sockets) so.disconnect()
  await clearLanes()
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  for (const id of instanceRoles) await query(`delete from instance_roles where id = $1`, [id])
}
await finish()
