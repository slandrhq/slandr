// 0.9.18, Instance admin → Health (lib/hostHealth.ts, lib/errorLog.ts, routes/instanceHost): the Creator's alone (an
// Admin, a member and nobody signed in are refused /health, /errors and the voice check's token); every service as
// the server reaches it, with Restart only where it can be done (the server always, the others with the helper);
// doctor's last word on each container merged in once the helper is installed (out of memory, unhealthy, stopped),
// and what's wrong, worst first, in Health and on Home's Instance health card (the Creator's alone); the server's own
// errors kept in Redis, with a planted secret value, a token, an email, an address, an invite's code and a failed
// query's values all taken out, as written and again as read; another service's log as the helper read it, grouped
// and dated; restarting the backup service or the database refused while a backup runs; anything but the server
// refused without a helper; and the server restarted without one, through restartSoon (every node, by Redis), coming
// back by itself.
// Needs a server of its own that comes back when it exits (a loop, or Docker), with HELPER_DIR at HELPER_TEST_DIR on
// this machine (as host-helper.test.mjs): it restarts it. Writes to its Redis (REDIS_URL) and database directly.
import path from 'node:path'
import { existsSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { BASE, check, finish, cleanupLeftovers, signUp, deleteAccount, http, sleep, query, setRank, confirm, envVar, RESTART_CHANNEL } from './helpers.mjs'

const P = 'it-health'
const DIR = process.env.HELPER_TEST_DIR
if (!DIR || !existsSync(path.join(DIR, 'outbox'))) {
  console.log('  SKIP  HELPER_TEST_DIR isn\'t set to the server\'s HELPER_DIR (with outbox/) on this machine')
  await finish()
}
await cleanupLeftovers(P)
const OUTBOX = path.join(DIR, 'outbox')
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const Redis = createRequire(`${SERVER}/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const until = async (test, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await test()) return true; await sleep(100) } return false }
const put = (name, text) => { const tmp = path.join(OUTBOX, `.${name}.tmp`); writeFileSync(tmp, text, { mode: 0o644 }); renameSync(tmp, path.join(OUTBOX, name)) }
const installed = () => put('helper.status', `v=1\nhelper=1\nslandr=0.9.18\ntag=v0.9.18\nclean=yes\nregistry=ghcr.io/slandrhq\nby=systemd\nops=ping,doctor,logs,restart\nat=${Math.floor(Date.now() / 1000)}\n`)
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const [stateBefore] = await query(`select * from host_state where id = 1`)
const errorsBefore = await redis.lrange('slandr:errors', 0, -1)
const jobs = [], users = []
const health = async (u, fresh = true) => http(u?.cookie ?? null, 'GET', `/api/instance/host/health${fresh ? '?fresh=1' : ''}`)
const svc = (view, id) => view?.services?.find((s) => s.id === id)

// What the server's logger hook does with a logged error (lib/errorLog.ts's keepError, as app.ts calls it), run in a
// process with this server's settings (its secrets are what's taken out) and writing to its Redis
function logAsTheServer(script) {
  const run = spawnSync(`${SERVER}/node_modules/.bin/tsx`, ['--eval', `(async () => {
    const { default: Redis } = await import('ioredis')
    const { keepErrorsIn, keepError } = await import(${JSON.stringify(`${SERVER}/src/lib/errorLog.ts`)})
    const r = new Redis(${JSON.stringify(envVar('REDIS_URL'))})
    keepErrorsIn(r)
    ${script}
    await new Promise((ok) => setTimeout(ok, 300))
    r.disconnect()
  })()`], { cwd: SERVER, encoding: 'utf8', env: { ...process.env, BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') } })
  if (run.status !== 0) console.log(run.stderr.slice(-2000))
  return run.status
}

try {
  // ------------------------------------------------------------ who
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  check('an Admin, a member and nobody signed in can\'t read Health, its errors, or get a voice check', [403, 403, 401, 403, 403, 401, 403, 401],
    [(await health(A)).status, (await health(U)).status, (await health(null)).status,
      (await http(A.cookie, 'GET', '/api/instance/host/errors?service=server')).status, (await http(U.cookie, 'GET', '/api/instance/host/errors')).status, (await http(null, 'GET', '/api/instance/host/errors')).status,
      (await http(A.cookie, 'POST', '/api/instance/host/voice-test-token')).status, (await http(null, 'POST', '/api/instance/host/voice-test-token')).status])

  // ------------------------------------------------------------ without the helper
  rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  await query(`update host_state set doctor = null, doctor_at = null where id = 1`)
  const h0 = await health(C)
  const v0 = h0.json
  check('the Creator: 200, the helper not installed, the server running and restartable, its log readable', [200, 'not-installed', 'running', true, true, true],
    [h0.status, v0?.helper, svc(v0, 'server')?.state, svc(v0, 'server')?.restart, svc(v0, 'server')?.logs, svc(v0, 'server')?.upSeconds >= 0])
  check('…Postgres and Redis answer the server (with the database\'s size and Redis\'s memory), and can\'t be restarted from here without the helper',
    ['answers', true, false, 'answers', true, false],
    [svc(v0, 'postgres')?.state, svc(v0, 'postgres')?.bytes > 0, svc(v0, 'postgres')?.restart, svc(v0, 'redis')?.state, svc(v0, 'redis')?.bytes > 0, svc(v0, 'redis')?.restart])
  // (0.10.0, F7, S47) Redis's most as Redis says it (INFO memory's maxmemory), and no warning while it's far from it
  const redisMax = Number(/^maxmemory:(\d+)/m.exec(await redis.info('memory'))?.[1] ?? 0) || null
  check('Redis\'s row has its most memory, as Redis says it, and no warning under 80%', [redisMax, false],
    [svc(v0, 'redis')?.maxBytes, !!v0?.problems?.some((p) => p.kind === 'memory' && p.of === 'redis') && svc(v0, 'redis').bytes / redisMax < 0.8])
  check('…under Compose (HELPER_DIR set) the web server is asked too; here there\'s none, so it doesn\'t answer, and that\'s the first thing wrong',
    ['no-answer', { kind: 'service', service: 'web', state: 'no-answer', at: null }], [svc(v0, 'web')?.state, v0?.problems?.find((p) => p.service === 'web')])
  check('…memory (the server\'s own at least) and the disk', [true, true, true], [v0?.memory?.server?.used > 0, v0?.disk?.total > 0, typeof v0?.checkedAt === 'string'])
  const home0 = (await http(C.cookie, 'GET', '/api/instance/health')).json.rows.find((r) => r.kind === 'host')
  check('Home\'s Instance health card: one row for the Creator with what Health found, none for an Admin', [true, undefined],
    [home0?.problems?.some((p) => p.service === 'web'), (await http(A.cookie, 'GET', '/api/instance/health')).json.rows.find((r) => r.kind === 'host')])

  // ------------------------------------------------------------ the server's own errors, cleaned
  await redis.del('slandr:errors')
  const SECRET = envVar('BETTER_AUTH_SECRET')
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJlLXBsYW50ZWQ'
  const status = logAsTheServer(`
    keepError([{ err: Object.assign(new Error('connect failed for postgres://slandr:${SECRET}@postgres:5432/slandr'), { code: 'ECONNREFUSED' }), req: { method: 'GET', url: '/api/invites/AbCdEf123?token=zzz' } }, 'a planted failure for %s', 'ada.lovelace@example.com'], 50)
    keepError([{ err: new Error('Failed query: insert into messages (content) values ($1)\\nparams: my very private message') }, 'sending a message failed'], 50)
    keepError(['refused Bearer ${TOKEN} from 203.0.113.77 and 2001:db8:1234:5678::9'], 60)
    keepError([{}, 'only a warning, not kept'], 40)
  `)
  // …and one written before cleaning existed (or by hand): cleaned again as it's read
  await redis.lpush('slandr:errors', JSON.stringify({ t: Date.now(), lv: 'error', m: `raw ${SECRET} sent to grace@example.org from 198.51.100.23` }))
  const errs = await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')
  const all = JSON.stringify(errs.json?.lines ?? [])
  check('the logger\'s hook kept the errors (not the warning): four lines, oldest first', [0, 200, 4, 'a planted failure for'],
    [status, errs.status, errs.json?.lines?.length, errs.json?.lines?.[0]?.text?.slice(0, 21)])
  check('…the planted secret value, the token, the emails, the invite\'s code and the query string are taken out', [false, false, false, false, false, false, true, true, true],
    [all.includes(SECRET), all.includes(TOKEN), all.includes('lovelace'), all.includes('grace@'), all.includes('AbCdEf123'), all.includes('zzz'), all.includes('‹secret›'), all.includes('‹email›'), all.includes('‹code›')])
  check('…a failed query\'s values (a message\'s text) too', [false, true], [all.includes('very private'), all.includes('params: ‹values›')])
  check('…addresses cut to their network', [false, true, false, true, true],
    [all.includes('203.0.113.77'), all.includes('203.0.113.0/24'), all.includes('198.51.100.23'), all.includes('198.51.100.0/24'), all.includes('2001:db8:1234::/48')])
  check('…with the error\'s code and where in Slandr it came from', [true, true], [/\(ECONNREFUSED\)/.test(all), /· GET \/api\/invites\/‹code›/.test(all)])
  check('Health counts them', 4, (await health(C)).json?.errors?.server)
  // …and the running server's own logger: a request that fails (HEALTH_TEST_ENDPOINTS), carrying a cookie, an
  // Authorization header and a token in its address, all in the error's words
  const BEARER = 'plantedBearerValue1234567890'
  const failing = await fetch(`${BASE}/api/instance/host/test-error?token=planted-query-token`, { headers: { Origin: 'http://localhost:5173', Cookie: C.cookie, Authorization: `Bearer ${BEARER}` } })
  if (failing.status === 404) console.log('  SKIP  the logger\'s own case: HEALTH_TEST_ENDPOINTS is off on this server')
  else {
    const session = /better-auth\.session_token=([^;]+)/.exec(C.cookie)?.[1] ?? 'no-session-cookie'
    let line = null
    await until(async () => { line = (await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines?.find((l) => l.text.includes('a planted failure: authorization')); return !!line }, 5000)
    // In production too (0.9.19): request logging is off there, and the app's error handler logs a 500 itself
    check('the running server\'s logger: a request that failed (500) reaches Recent errors, with the request\'s path and no query string (in production too)',
      [500, true, true], [failing.status, !!line, /· GET \/api\/instance\/host\/test-error(?![?\w])/.test(line?.text ?? '')])
    check('…its session cookie, its Authorization header\'s token and the token in its address taken out', [false, false, false, true],
      [line?.text.includes(session) ?? true, line?.text.includes(BEARER) ?? true, line?.text.includes('planted-query-token') ?? true, /authorization Bearer ‹secret›/.test(line?.text ?? '')])
  }

  // A promise that fails with nothing to catch it (0.10.0, S79): logged, and the server goes on (the process ended until then)
  const planted = await http(C.cookie, 'GET', '/api/instance/host/test-error?unhandled=1')
  if (planted.status !== 404) {
    let kept = null
    await until(async () => { kept = (await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines?.find((l) => l.text.includes('a promise failed with nothing to catch it')); return !!kept }, 5000)
    check('a planted promise nobody catches: 202, the server still answers, and Recent errors has it', [202, 200, true], [planted.status, (await fetch(`${BASE}/health`)).status, !!kept])
  }

  // ------------------------------------------------------------ the voice check's token
  const tk = await http(C.cookie, 'POST', '/api/instance/host/voice-test-token')
  if (tk.status === 409) check('voice off here: 409 VOICE_OFF', 'VOICE_OFF', tk.json?.code)
  else {
    const claims = JSON.parse(Buffer.from((tk.json?.token ?? '..').split('.')[1], 'base64url').toString() || '{}')
    check('the voice check: a token for a room of its own (not a channel\'s), two minutes at most, and where to connect',
      [200, true, false, true, true, true, 'boolean'],
      [tk.status, /^voice-check-/.test(claims.video?.room ?? ''), /^[0-9a-f-]{36}$/.test(claims.video?.room ?? ''), claims.video?.roomJoin, claims.exp - claims.nbf <= 120, typeof tk.json?.url === 'string', typeof tk.json?.turn])
    check('…publishing a microphone\'s sound and nothing else, seeing nobody, seen by nobody', [true, ['microphone'], false, true],
      [claims.video?.canPublish, (claims.video?.canPublishSources ?? []).map((x) => String(x).toLowerCase()), claims.video?.canSubscribe, claims.video?.hidden])
    const { RoomServiceClient } = createRequire(`${SERVER}/package.json`)('livekit-server-sdk')
    const lkRooms = await new RoomServiceClient(envVar('LIVEKIT_HOST') ?? 'http://localhost:7880', envVar('LIVEKIT_API_KEY'), envVar('LIVEKIT_API_SECRET')).listRooms([claims.video?.room]).catch(() => [])
    check('…its room made first, for one person, closing soon after it\'s left empty', [1, 1, true],
      [lkRooms.length, lkRooms[0]?.maxParticipants, lkRooms[0]?.emptyTimeout > 0 && lkRooms[0]?.emptyTimeout <= 30])
    // The UDP ports to open, where LiveKit runs beside Slandr (COMPOSE_PROFILES has voice); none named otherwise
    check('…with LiveKit beside Slandr, the UDP ports to open (or none named when it isn\'t)', true, tk.json?.udp === null || /^(\d+, and )?\d+–\d+$/.test(tk.json?.udp ?? ''))
  }

  // ------------------------------------------------------------ with the helper: doctor's word on each container
  installed()
  const doctor = {
    ok: false, version: '0.9.18', checks: [
      { level: 'ok', area: 'machine', text: 'Memory: 4 GB' },
      { level: 'ok', area: 'containers', text: 'postgres is running and healthy' },
      { level: 'bad', area: 'containers', text: 'redis is running but unhealthy' },
      { level: 'bad', area: 'containers', text: 'livekit was stopped for using too much memory (its limit is SERVER_MEMORY in deploy/.env for the server, LIVEKIT_MEMORY for voice, mem_limit in deploy/compose.yml for the others; deploy/slandr logs livekit)' },
      { level: 'ok', area: 'containers', text: 'livekit is running' },
      { level: 'bad', area: 'containers', text: 'web is exited (deploy/slandr logs web says why; deploy/slandr update starts it again)' },
      { level: 'bad', area: 'site', text: 'The API doesn\'t answer at https://kestrel.example/api/instance (deploy/slandr logs server)' },
      { level: 'bad', area: 'backups', text: 'No backups yet' },
    ],
  }
  await query(`update host_state set doctor = $1, doctor_at = now() - interval '4 minutes' where id = 1`, [doctor])
  const v1 = (await health(C)).json
  check('installed: Restart offered for the others too', ['installed', true, true, true], [v1?.helper, svc(v1, 'postgres')?.restart, svc(v1, 'redis')?.restart, svc(v1, 'web')?.restart])
  check('…Postgres running (it answers, and Docker says so), Redis unhealthy, the web server stopped (Docker\'s word for one that doesn\'t answer)',
    ['running', 'unhealthy', 'stopped', 'web is exited (deploy/slandr logs web says why; deploy/slandr update starts it again)'],
    [svc(v1, 'postgres')?.state, svc(v1, 'redis')?.state, svc(v1, 'web')?.state, svc(v1, 'web')?.docker?.text])
  const lk = svc(v1, 'livekit')
  if (lk) check('…LiveKit answering again, but stopped for using too much memory within the hour: out of memory', 'oom', lk.state)
  check('…what\'s wrong, worst first: the stopped and out-of-memory ones, then the unhealthy one, then doctor\'s other ✗ (not its backups line)',
    [true, 'unhealthy', true, false],
    [['stopped', 'oom'].includes(v1?.problems?.[0]?.state), v1?.problems?.find((p) => p.kind === 'service' && p.service === 'redis')?.state,
      v1?.problems?.some((p) => p.kind === 'check' && /The API doesn't answer/.test(p.text)), v1?.problems?.some((p) => p.kind === 'check' && /backups/i.test(p.text))])
  await query(`update host_state set doctor_at = now() - interval '2 hours' where id = 1`)
  const v2 = (await health(C)).json
  check('doctor\'s word two hours on: what answers the server now is running (Redis, LiveKit), what doesn\'t is still stopped',
    ['running', 'stopped', lk ? 'running' : undefined], [svc(v2, 'redis')?.state, svc(v2, 'web')?.state, svc(v2, 'livekit')?.state])

  // ------------------------------------------------------------ another service's log, as the helper read it
  const ago = (m) => new Date(Date.now() - m * 60_000).toISOString().replace('Z', '123456Z')
  const [logJob] = await query(`insert into instance_jobs (lane, kind, status, runner, requested_by, payload, result, started_at, finished_at)
    values ('host', 'logs', 'done', 'host', $1, $2, $3, now(), now()) returning id`, [C.id, { service: 'livekit', lines: 200 }, { service: 'livekit', lines: [
    `${ago(50)} 2026-10-19T02:51:00.000Z WARN rtc high packet loss on a subscriber · loss 0.31`,
    `${ago(49)} 2026-10-19T02:51:30.000Z WARN rtc high packet loss on a subscriber · loss 0.29`,
    `${ago(48)} 2026-10-19T02:52:00.000Z ERROR service could not allocate a track: out of memory`,
    `${ago(60 * 30)} an error from yesterday, past the day`,
  ] }])
  jobs.push(logJob.id)
  const lkErr = await http(C.cookie, 'GET', '/api/instance/host/errors?service=livekit')
  check('LiveKit\'s errors as the helper read them: the day\'s only, a line said again in a row once with how many, each dated and graded',
    [200, 2, ['warn', 2], 'error', true, true],
    [lkErr.status, lkErr.json?.lines?.length, [lkErr.json?.lines?.[0]?.level, lkErr.json?.lines?.[0]?.count], lkErr.json?.lines?.[1]?.level,
      typeof lkErr.json?.lines?.[1]?.at === 'string', typeof lkErr.json?.readAt === 'string'])
  check('…and Health counts them under LiveKit', 3, (await health(C)).json?.errors?.services?.find((s) => s.service === 'livekit')?.count)
  check('a service that isn\'t one: 400', 400, (await http(C.cookie, 'GET', '/api/instance/host/errors?service=sshd')).status)

  // ------------------------------------------------------------ restarting: not the backup service or its database while a backup runs
  await confirm(C)
  const [backupJob] = await query(`insert into instance_jobs (lane, kind, status, runner, payload) values ('backup', 'backup-now', 'running', 'backup', '{}') returning id`)
  jobs.push(backupJob.id)
  const rb = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'backup' })
  const rp = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'postgres' })
  const ra = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'all' })
  check('while a backup runs: the backup service, the database and everything refused (409 BACKUP_RUNNING), nothing asked of the helper',
    [409, 'BACKUP_RUNNING', 409, 409, 0], [rb.status, rb.json?.code, rp.status, ra.status, (await query(`select id from instance_jobs where lane = 'host' and kind = 'restart'`)).length])
  await query(`delete from instance_jobs where id = $1`, [backupJob.id])

  // ------------------------------------------------------------ without the helper: only the server, by itself
  rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  const rw = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })
  check('the helper gone: restarting the web server is 409 HELPER_UNAVAILABLE, saying how to install it', [409, 'HELPER_UNAVAILABLE', 'not-installed', true],
    [rw.status, rw.json?.code, rw.json?.helper, /deploy\/slandr helper install/.test(rw.json?.message ?? '')])
  const sub = new Redis(envVar('REDIS_URL'))
  const said = []
  await sub.subscribe(RESTART_CHANNEL)
  sub.on('message', (_c, why) => said.push(why))
  const upBefore = svc((await health(C)).json, 'server')?.upSeconds
  const rs = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'server' })
  check('the server without a helper: 202, restarting itself (restartSoon: every node told through Redis)', [202, true, true],
    [rs.status, rs.json?.restarting, await until(() => said.length > 0, 3000)])
  sub.disconnect()
  await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 15_000)
  check('…it came back by itself', true, await until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000))
  const after = (await health(C)).json
  check('…a new process (its time up started again), and the restart in the audit log', [true, 'server'],
    [svc(after, 'server')?.upSeconds < (upBefore ?? 0) + 5 && svc(after, 'server')?.upSeconds < 60,
      (await query(`select details from audit_log where actor_id = $1 and action = 'host.restart.requested' order by created_at desc limit 1`, [C.id]))[0]?.details.service])
} finally {
  redis.del('slandr:errors')
  if (errorsBefore.length) await redis.rpush('slandr:errors', ...errorsBefore)
  redis.disconnect()
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  if (jobs.length) await query(`delete from instance_jobs where id = any($1::uuid[])`, [jobs])
  if (stateBefore) await query(`update host_state set doctor = $1, doctor_at = $2 where id = 1`, [stateBefore.doctor, stateBefore.doctor_at])
  for (const u of users) await deleteAccount(u)
}
await finish()
