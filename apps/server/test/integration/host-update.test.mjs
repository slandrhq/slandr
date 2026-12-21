// 0.9.18, updating from Instance admin → Health's Slandr here (lib/hostHelper.ts, lib/versionCheck.ts,
// routes/instanceHost, deploy/helper.sh's update and check-release): with no releases address named, the check for a
// newer Slandr asks the host helper (check-release), under the same switch, off by default (409 while it's off), and
// keeps its answer as the check's; a newer release shows on Home, with Update now for the Creator alone. Update now is
// the Creator's alone, asks for the password again, only to the newest release this instance knows of (never an older
// one, a branch's name or a ref), with a helper that can update and answered a ping in ten minutes, never beside a
// backup or another host job (and Back up now is refused while it runs); its request is exactly the helper's format
// with version=; its steps mirrored as the helper writes them; its end, each way: updated, nothing changed before the
// checkout, gone back by itself, or not finished with the commands for going back, its log cleaned; a refusal of a
// version that isn't the newest any more keeping the newer one; in the audit log as asked for and as it ended, and
// emailed to the Creators at both. And the server restarted partway (as the update replaces it): the end that came
// while it was away taken up as it starts, audited and emailed by the server that came back.
// The helper is played here by a fake that speaks its protocol (the real one: deploy/test/helper.test.sh, and the
// drill on a scratch production stack). Needs a server of its own that comes back when it exits (a loop, or Docker),
// with HELPER_DIR at HELPER_TEST_DIR on this machine, and Mailpit; it restarts that server. Not against the dev server.
import path from 'node:path'
import { createHmac, hkdfSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { BASE, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, confirm, notConfirmed,
  envVar, takeOverEmail, restoreEmail, emailOn, inbox } from './helpers.mjs'

const P = 'it-upd'
const DIR = process.env.HELPER_TEST_DIR
if (!DIR || !existsSync(path.join(DIR, 'inbox')) || !existsSync(path.join(DIR, 'outbox'))) {
  console.log('  SKIP  HELPER_TEST_DIR isn\'t set to the server\'s HELPER_DIR (with inbox/ and outbox/) on this machine')
  await finish()
}
await cleanupLeftovers(P)
const busy = await query(`select id from instance_jobs where lane in ('host', 'backup') and status in ('queued', 'running')`)
if (busy.length) {
  console.log('  SKIP  a host or backup job of the instance\'s own is queued or running; try again when it ends')
  await finish()
}
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const TEST_URL = 'slandr:test:releases-url'
const INBOX = path.join(DIR, 'inbox'), OUTBOX = path.join(DIR, 'outbox'), TAKEN = path.join(DIR, 'taken-by-update-test')
const inboxMode = statSync(INBOX).mode & 0o7777
mkdirSync(TAKEN, { recursive: true })
const KEY = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET')), Buffer.alloc(0), Buffer.from('slandr host helper'), 32))
const users = [], sockets = [], jobs = []
const until = async (test, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await test()) return true; await sleep(100) } return false }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const now = () => Math.floor(Date.now() / 1000)

// This server's version, and releases after it
const VERSION = (await (await fetch(`${BASE}/api/instance`)).json()).instance.version
const [maj, min, pat] = VERSION.split('.').map(Number)
const NEXT = `${maj}.${min}.${pat + 1}`, LATER = `${maj}.${min}.${pat + 2}`
// (a version truly before this one, across an x.y.0: clamping the patch at 0 made OLDER this very version at 0.10.0)
const OLDER = pat > 0 ? `${maj}.${min}.${pat - 1}` : min > 0 ? `${maj}.${min - 1}.99` : `${maj - 1}.99.99`

// ---------------------------------------------------------------- the fake helper
const put = (name, text) => { const tmp = path.join(OUTBOX, `.${name}.tmp`); writeFileSync(tmp, text, { mode: 0o644 }); renameSync(tmp, path.join(OUTBOX, name)) }
const answer = (id, fields) => put(`${id}.status`, `v=1\n${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n')}\nat=${now()}\n`)
const helperStatus = (ops = 'ping,doctor,logs,restart,check-release,update') =>
  put('helper.status', `v=1\nhelper=2\nslandr=${VERSION}\ntag=v${VERSION}\nclean=yes\nregistry=ghcr.io/slandrhq\nby=systemd\nops=${ops}\nat=${now()}\n`)
const fake = {
  // answer | hold (an update: takes it, says running at its first step, and waits for the test)
  mode: 'answer',
  // How an update ends, and what check-release finds
  update: { final: { state: 'done', outcome: 'updated' } },
  latest: NEXT,
  seen: [], held: [],
  read(file) {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    const last = lines.pop()
    const kv = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    const body = lines.slice(0, -1).map((l) => `${l}\n`).join('')
    return { name: path.basename(file), text, last, keys: lines.map((l) => l.slice(0, l.indexOf('='))), kv, signed: createHmac('sha256', KEY).update(body).digest('hex') === kv.mac }
  },
  tick() {
    for (const name of readdirSync(INBOX)) {
      if (name.startsWith('.') || !name.endsWith('.req')) continue
      const req = this.read(path.join(INBOX, name))
      try { renameSync(path.join(INBOX, name), path.join(TAKEN, name)) } catch { continue }
      this.seen.push(req)
      const { id, op } = req.kv
      // (onPing: what the real helper's run does first, deploy/helper.sh's interrupted(), for a run cut off before it)
      if (op === 'ping') { helperStatus(); const first = this.onPing; this.onPing = null; first?.(); answer(id, { state: 'done', op }) }
      else if (op === 'check-release') answer(id, { state: 'done', op, latest: this.latest, current: VERSION })
      else if (op === 'update') {
        answer(id, { state: 'running', op, step: 'prepare', step_n: 0, steps: 6, from: VERSION, to: req.kv.version })
        if (this.mode === 'hold') { this.held.push(req); continue }
        this.run(req)
      } else answer(id, { state: 'done', op })
    }
  },
  // An update through its steps (a moment each), then its log and its end, as deploy/update.sh and the helper write them
  async run(req) {
    const { id, version } = req.kv
    for (const [n, step] of ['backup', 'fetch', 'checkout', 'images', 'restart', 'check'].entries()) {
      answer(id, { state: 'running', op: 'update', step, step_n: n + 1, steps: 6, from: VERSION, to: version, backup: '2026-10-19T221000Z' })
      await sleep(350)
    }
    this.end(req)
  },
  end(req, final = this.update.final) {
    const { id, version } = req.kv
    put(`${id}.out`, `Backing up…\nSlandr ${version}: pulling with POSTGRES_PASSWORD=${envVar('BETTER_AUTH_SECRET')} for ada@example.com\nserver refused to start: LIVEKIT_WEBHOOK_KEY is missing from deploy/.env\n`)
    if (final.state === 'refused') { answer(id, { state: 'refused', op: 'update', reason: final.reason, latest: final.latest }); return }
    answer(id, { op: 'update', from: VERSION, to: version, backup: '2026-10-19T221000Z', seconds: 312, ...final })
  },
}
const ticker = setInterval(() => { try { fake.tick() } catch (err) { console.log('  (the fake helper:', err.message, ')') } }, 100)
const inboxNames = () => readdirSync(INBOX).filter((n) => !n.startsWith('.'))
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const [stateBefore] = await query(`select * from host_state where id = 1`)
const SETTINGS = ['version_check', 'latest_version', 'version_checked_at', 'version_checked_url']
const [settingsBefore] = await query(`select ${SETTINGS.join(', ')} from instance_settings where id = 1`)
const [backupBefore] = await query(`select service_seen_at from backup_settings where id = 1`).catch(() => [])
const savedTestUrl = await redis.get(TEST_URL)
const readJob = async (u, id) => (await http(u.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job
const ended = async (u, id, ms = 10_000) => { let job; await until(async () => { job = await readJob(u, id); return job && !['queued', 'running'].includes(job.status) }, ms); return job }
const version = (u) => http(u.cookie, 'GET', '/api/instance/version')
const homeRow = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json?.rows?.find((r) => r.kind === 'version')
const audits = (action) => query(`select details from audit_log where action = $1 and created_at > now() - interval '1 hour' order by created_at`, [action])
const mailFor = async (u, re, count = 1) => { let m = []; await until(async () => { m = (await inbox(u.email)).filter((x) => re.test(x.subject)); return m.length >= count }, 8000); return m }
// Each update needs the password again within 5 minutes, and a ping within 10: both given before each
const ready = async (u) => { await confirm(u); await query(`update host_state set last_ping_at = now() where id = 1`) }

let emailRow = null
try {
  // ------------------------------------------------------------ who; the helper, able to update
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  const heard = []
  const s = await connect(C); sockets.push(s); s.on('job:updated', (p) => p.job.kind === 'update' && heard.push(`${p.job.status}:${p.job.progress?.step ?? ''}`))
  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  // No address named here: the helper is where releases come from
  await redis.set(TEST_URL, 'none')
  await http(C.cookie, 'PATCH', '/api/instance', { versionCheck: false })
  rmSync(path.join(OUTBOX, 'helper.status'), { force: true })

  const v0 = (await version(C)).json
  check('without a helper (and no address): the check isn\'t available, nothing to update with', [false, null, false, 'not-installed'],
    [v0.check.available, v0.check.source, v0.update.available, v0.update.helper])
  const noSource = await http(C.cookie, 'PATCH', '/api/instance', { versionCheck: true })
  check('…turning the check on then: 409, saying there\'s nowhere to ask', [409, true], [noSource.status, /no helper on the machine/.test(noSource.json?.message ?? '')])
  helperStatus('ping,doctor,logs,restart')
  check('a helper from before updating (no update in its operations): still nowhere to ask, and not one that can update', [false, 'not-installed'],
    [(await version(C)).json.check.available, (await version(C)).json.update.helper])
  helperStatus()
  const v1 = (await version(C)).json
  check('a helper that can update: the check available through it (source git), off until turned on, nothing known yet', [true, 'git', false, null, 'installed', false],
    [v1.check.available, v1.check.source, v1.check.on, v1.check.latest, v1.update.helper, v1.update.available])
  const off = await http(C.cookie, 'POST', '/api/instance/host/check-release')
  check('Check for a release while the check is off: 409 VERSION_CHECK_OFF, nothing asked', [409, 'VERSION_CHECK_OFF', 0], [off.status, off.json?.code, inboxNames().length])

  // ------------------------------------------------------------ turned on: the helper asked at once
  const seenBefore = fake.seen.length
  check('turning the check on', 200, (await http(C.cookie, 'PATCH', '/api/instance', { versionCheck: true })).status)
  check('…asks the helper at once (check-release, by nobody in particular)', true, await until(() => fake.seen.slice(seenBefore).some((r) => r.kv.op === 'check-release' && r.kv.by === 'server')))
  check('…and its answer is kept as the check\'s: the newest release, and when', true, await until(async () => (await version(C)).json.check.latest === NEXT))
  const v2 = (await version(C)).json
  const [st2] = await query(`select latest_tag, latest_tag_at from host_state where id = 1`)
  check('…kept for Health too, and Update now available to the Creator', [`v${NEXT}`, true, true, true],
    [st2.latest_tag, st2.latest_tag_at !== null, typeof v2.check.checkedAt === 'string', v2.update.available])
  const asAdmin = (await version(A)).json
  check('an Admin (Manage access) sees the newer release, but no updating: not available, no job, nothing to confirm', [NEXT, false, null, undefined],
    [asAdmin.check.latest, asAdmin.update.available, asAdmin.update.job, asAdmin.update.confirm])
  check('Home: the Creator\'s row says Update now; the Admin\'s doesn\'t', [NEXT, true, NEXT, undefined],
    [(await homeRow(C))?.latest, (await homeRow(C))?.update, (await homeRow(A))?.latest, (await homeRow(A))?.update])

  // ------------------------------------------------------------ Check for a release, the Creator's
  fake.latest = NEXT
  const cr = await http(C.cookie, 'POST', '/api/instance/host/check-release')
  jobs.push(cr.json?.job?.id)
  const crDone = await ended(C, cr.json.job.id)
  check('Check for a release: 202, a job in the host lane, done with what it found', [202, 'check-release', 'done', NEXT, VERSION],
    [cr.status, cr.json?.job?.kind, crDone?.status, crDone?.result?.latest, crDone?.result?.current])
  check('…an Admin, a member and nobody signed in can\'t ask', [403, 403, 401],
    [(await http(A.cookie, 'POST', '/api/instance/host/check-release')).status, (await http(U.cookie, 'POST', '/api/instance/host/check-release')).status, (await http(null, 'POST', '/api/instance/host/check-release')).status])

  // ------------------------------------------------------------ the hourly sweep, while the helper is busy (1.0.1)
  // The sweep as the server runs it (lib/versionCheck.ts), twice in one process with this server's settings: with another
  // job in the host lane the first time, and with the lane free an hour later
  await query(`update instance_settings set version_checked_at = null where id = 1`)
  const [{ id: holding }] = await query(`insert into instance_jobs (lane, runner, kind, status, payload, started_at, heartbeat_at) values ('host', 'helper', 'logs', 'running', $1, now(), now()) returning id`, [{ expires: now() + 300 }])
  const askedBefore = fake.seen.filter((r) => r.kv.op === 'check-release').length
  const sweeps = spawnSync(`${REPO}/apps/server/node_modules/.bin/tsx`, ['--eval', `(async () => {
    const { default: Redis } = await import('ioredis')
    const { getDb } = await import('./src/db/index.ts')
    const { sql } = await import('drizzle-orm')
    const { sweepVersionCheck } = await import('./src/lib/versionCheck.ts')
    const room = { emit() {} }, said = []
    const app = { db: getDb(), redis: new Redis(process.env.REDIS_URL), io: { to: () => room, local: { to: () => room } },
      log: { info: (...a) => said.push(a.at(-1)), warn: (...a) => said.push(a.at(-1)), error: (...a) => said.push(a.at(-1)) } }
    const jobs = async () => (await app.db.execute(sql\`select count(*)::int n from instance_jobs where kind = 'check-release' and created_at > now() - interval '1 minute'\`)).rows[0].n
    const before = await jobs()
    await sweepVersionCheck(app)
    const busy = await jobs() - before
    await app.db.execute(sql\`update instance_jobs set status = 'done', finished_at = now() where id = \${process.argv.at(-1)}\`)
    await sweepVersionCheck(app)
    const free = await jobs() - before
    await sweepVersionCheck(app)
    console.log('sweeps ' + JSON.stringify([busy, free, await jobs() - before, said.filter((s) => /next sweep asks again/.test(s)).length]))
    process.exit(0)
  })()`, holding], { cwd: `${REPO}/apps/server`, encoding: 'utf8', timeout: 60_000, env: { ...process.env, HELPER_DIR: DIR, HOST_HELPER: '', RELEASES_TEST_ENDPOINTS: 'on', DATABASE_URL: envVar('DATABASE_URL'), REDIS_URL: envVar('REDIS_URL'), BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') } })
  const counted = JSON.parse(/^sweeps (.+)$/m.exec(sweeps.stdout ?? '')?.[1] ?? 'null')
  if (!counted) console.log((sweeps.stderr ?? '').slice(-1500))
  check('a daily check that finds the helper busy asks nothing, and the next sweep asks (once: the one after it doesn\'t)', [0, 1, 1, 1], counted)
  check('…the helper took that question', true, await until(() => fake.seen.filter((r) => r.kv.op === 'check-release').length === askedBefore + 1))
  await query(`update instance_jobs set status = 'done', finished_at = now() where id = $1 or (kind = 'check-release' and status in ('queued', 'running'))`, [holding])
  await query(`update instance_settings set version_checked_at = now() where id = 1`)

  // ------------------------------------------------------------ Update now: who, and what it refuses
  check('an Admin, a member and nobody signed in can\'t update', [403, 403, 401],
    [(await http(A.cookie, 'POST', '/api/instance/host/update', { version: NEXT })).status, (await http(U.cookie, 'POST', '/api/instance/host/update', { version: NEXT })).status,
      (await http(null, 'POST', '/api/instance/host/update', { version: NEXT })).status])
  await notConfirmed(C)
  const vc = (await version(C)).json
  check('/version tells the Creator\'s page what Update now will ask for (the password, no 2FA)', { hasPassword: true, twoFactor: false }, vc.update.confirm)
  const unconfirmed = await http(C.cookie, 'POST', '/api/instance/host/update', { version: NEXT })
  check('without proving it\'s you: 403 CONFIRM_FIRST, nothing asked', [403, 'CONFIRM_FIRST', 0], [unconfirmed.status, unconfirmed.json?.code, inboxNames().length])
  await ready(C)
  check('…once confirmed, nothing more to ask for', null, (await version(C)).json.update.confirm)
  const bad = await Promise.all(['main', `v${NEXT}`, `${NEXT}^`, 'HEAD~1', `${NEXT}..${LATER}`, `0${NEXT}`, `${NEXT}-rc1`, '', `${NEXT};reboot`].map((v) => http(C.cookie, 'POST', '/api/instance/host/update', { version: v })))
  check('a branch\'s name, a tag\'s, a ref expression, a range, leading zeros, a suffix, nothing, shell: 400, nothing asked', [[400, 400, 400, 400, 400, 400, 400, 400, 400], 0],
    [bad.map((r) => r.status), inboxNames().length])
  const older = await http(C.cookie, 'POST', '/api/instance/host/update', { version: OLDER })
  const same = await http(C.cookie, 'POST', '/api/instance/host/update', { version: VERSION })
  const later = await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })
  check('an older version, the one it runs, or one later than the newest known: 409 NOT_NEWEST, naming the newest', [[409, 409, 409], ['NOT_NEWEST', 'NOT_NEWEST', 'NOT_NEWEST'], NEXT, 0],
    [[older.status, same.status, later.status], [older.json?.code, same.json?.code, later.json?.code], later.json?.latest, inboxNames().length])
  await query(`update host_state set last_ping_at = now() - interval '11 minutes' where id = 1`)
  const quiet = await http(C.cookie, 'POST', '/api/instance/host/update', { version: NEXT })
  check('the helper\'s last ping over ten minutes ago: 409 HELPER_QUIET, nothing asked', [409, 'HELPER_QUIET', 0], [quiet.status, quiet.json?.code, inboxNames().length])
  const ping = await http(C.cookie, 'POST', '/api/instance/host/ping')
  jobs.push(ping.json?.job?.id)
  await ended(C, ping.json.job.id)
  check('…a ping, and it\'s fresh again (pingedAt)', true, Date.now() - Date.parse((await version(C)).json.update.pingedAt) < 60_000)
  // A backup queued in its own lane: an update never starts beside it
  const [backupJob] = await query(`insert into instance_jobs (lane, runner, kind, payload) values ('backup', 'backup', 'backup-now', '{}') returning id`)
  const besideBackup = await http(C.cookie, 'POST', '/api/instance/host/update', { version: NEXT })
  check('a backup queued or running: 409 BACKUP_RUNNING, nothing asked', [409, 'BACKUP_RUNNING', 0], [besideBackup.status, besideBackup.json?.code, inboxNames().length])
  await query(`delete from instance_jobs where id = $1`, [backupJob.id])

  // ------------------------------------------------------------ updated
  await ready(C)
  const mailBefore = (await inbox(C.email)).length
  const up = await http(C.cookie, 'POST', '/api/instance/host/update', { version: NEXT })
  jobs.push(up.json?.job?.id)
  check('Update now: 202, a job in the host lane', [202, 'host', 'update'], [up.status, up.json?.job?.lane, up.json?.job?.kind])
  await until(() => fake.seen.some((r) => r.kv.id === up.json.job.id))
  const req = fake.seen.find((r) => r.kv.id === up.json.job.id)
  check('…the request, exactly: v, id, op=update, version, by, expires, mac; signed; the version as asked', [['v', 'id', 'op', 'version', 'by', 'expires', 'mac'], 'update', NEXT, C.id, true, ''],
    [req?.keys, req?.kv.op, req?.kv.version, req?.kv.by, req?.signed, req?.last])
  const steps = []
  await until(async () => { const j = await readJob(C, up.json.job.id); if (j?.progress?.step && steps.at(-1) !== j.progress.step) steps.push(j.progress.step); return j && j.status !== 'running' && j.status !== 'queued' }, 12_000)
  check('…its steps mirrored as the helper writes them (some of them seen as they went), with both versions', [true, true],
    [steps.includes('images') || steps.includes('restart') || steps.includes('checkout'), steps.every((x) => ['prepare', 'backup', 'fetch', 'checkout', 'images', 'restart', 'check'].includes(x))])
  const done = await readJob(C, up.json.job.id)
  check('…done: updated, from and to, how long, the backup made first, no commands for going back', ['done', 'updated', VERSION, NEXT, 312, '2026-10-19T221000Z', null],
    [done?.status, done?.result?.outcome, done?.result?.from, done?.result?.to, done?.result?.seconds, done?.result?.backup, done?.result?.goBack])
  check('…its log\'s end, cleaned of the secret and the email', [true, false, false, true],
    [done?.result?.lines?.some((l) => /pulling with POSTGRES_PASSWORD=‹secret› for ‹email›/.test(l)), JSON.stringify(done?.result).includes(envVar('BETTER_AUTH_SECRET')), JSON.stringify(done?.result).includes('ada@example.com'), done?.result?.lines?.length === 3])
  check('…job:updated to the Creator as it went, ending done', [true, true], [heard.some((h) => /^running:(backup|fetch|checkout|images|restart|check)$/.test(h)), heard.at(-1) === 'done:check'])
  const requested = (await audits('host.update.requested')).at(-1), finished = (await audits('host.update.finished')).at(-1)
  check('…in the audit log as asked for (from, to, the job) and as it ended (from, to, seconds, how)', [VERSION, NEXT, up.json.job.id, VERSION, NEXT, 312, 'updated'],
    [requested?.details.from, requested?.details.to, requested?.details.jobId, finished?.details.from, finished?.details.to, finished?.details.seconds, finished?.details.outcome])
  const started = await mailFor(C, /an update to Slandr .* was asked for/)
  const endedMail = await mailFor(C, /was updated to Slandr/)
  check('…and the Creator emailed as it started (with "if that wasn\'t you") and as it ended', [true, true, true],
    [started.length >= 1 && (await inbox(C.email)).length > mailBefore, started.some((m) => /If that wasn’t you/.test(m.text ?? '')), endedMail.length >= 1])
  const viewDone = (await version(C)).json
  check('/version: the update\'s end shown for a while after (the job)', [up.json.job.id, 'done'], [viewDone.update.job?.id, viewDone.update.job?.status])

  // ------------------------------------------------------------ the other ends
  async function updateEnding(final, version = NEXT) {
    await ready(C)
    fake.update.final = final
    const r = await http(C.cookie, 'POST', '/api/instance/host/update', { version })
    jobs.push(r.json?.job?.id)
    return ended(C, r.json.job.id, 12_000)
  }
  const before = await updateEnding({ state: 'failed', outcome: 'unchanged', step: 'backup', message: 'Nothing changed: the backup before the update failed (deploy/slandr backup says why).' })
  check('failing before the checkout (the backup): failed, nothing changed, at the backup, saying so', ['failed', 'unchanged', 'backup', true],
    [before?.status, before?.result?.outcome, before?.result?.step, /^Nothing changed: the backup/.test(before?.error ?? '')])
  const rolled = await updateEnding({ state: 'failed', outcome: 'rolled-back', step: 'rollback', failed_step: 'restart', message: `Still on ${VERSION}: ${NEXT}'s server wouldn't start. The database wasn't changed. It went back by itself, and nothing was lost.` })
  check('rolled back (the new server wouldn\'t start, no migration applied): failed, rolled-back, where it failed, its log', ['failed', 'rolled-back', 'restart', true, null],
    [rolled?.status, rolled?.result?.outcome, rolled?.result?.step, rolled?.result?.lines?.some((l) => /LIVEKIT_WEBHOOK_KEY is missing/.test(l)), rolled?.result?.goBack])
  const stuck = await updateEnding({ state: 'failed', outcome: 'stuck', step: 'check', failed_step: 'check', goback_tag: `v${VERSION}`, folder: '~/slandr',
    message: `${NEXT} changed the database, then its server didn't start. Slandr doesn't go back by itself after the database has changed.` })
  check('not finished after the database changed: failed, stuck, with the commands for going back (the release, the folder, the backup)', ['failed', 'stuck', '~/slandr', `v${VERSION}`, '2026-10-19T221000Z'],
    [stuck?.status, stuck?.result?.outcome, stuck?.result?.goBack?.folder, stuck?.result?.goBack?.tag, stuck?.result?.backup])
  const stuckMail = await mailFor(C, /the update to Slandr .* didn’t finish/)
  check('…and the Creator emailed that it didn\'t finish', true, stuckMail.length >= 1)
  const refused = await updateEnding({ state: 'refused', reason: 'not-newest', latest: LATER })
  check('refused as not the newest any more (the helper fetched a newer one): failed, nothing changed, saying so', ['failed', 'not-newest', 'unchanged', true],
    [refused?.status, refused?.result?.refused, refused?.result?.outcome, /isn’t the newest release/.test(refused?.error ?? '')])
  const [st3] = await query(`select latest_tag from host_state where id = 1`)
  check('…and the newer one it found kept, so the page offers that one', [`v${LATER}`, LATER], [st3.latest_tag, (await version(C)).json.check.latest])
  const endings = (await audits('host.update.finished')).slice(-4).map((a) => a.details.outcome)
  check('every end in the audit log, saying how', ['unchanged', 'rolled-back', 'stuck', 'unchanged'], endings)
  // An end that doesn't say how (the helper cut off partway, or ran into an error): never "nothing changed"
  fake.latest = LATER
  const cut = await updateEnding({ state: 'failed', message: 'Interrupted: the machine restarted or the helper was stopped partway.' }, LATER)
  check('an update that ends failed without saying how: unknown (not "nothing changed"), with the release to go back to', ['failed', 'unknown', `v${VERSION}`],
    [cut?.status, cut?.result?.outcome, cut?.result?.goBack?.tag])
  check('…emailed as not finished', true, (await mailFor(C, /the update to Slandr .* didn’t finish/, 2)).length >= 2)

  // ------------------------------------------------------------ its request can't be written: nothing asked, nothing audited or emailed
  await sleep(1500)
  const requestedBefore = (await audits('host.update.requested')).length
  const mailCount = (await inbox(C.email)).length
  chmodSync(INBOX, 0o555)
  await ready(C)
  const unwritable = await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })
  chmodSync(INBOX, inboxMode)
  jobs.push(unwritable.json?.job?.id)
  await sleep(1500)
  check('the inbox unwritable: 202 with the job failed (saying so), and no "asked for" in the audit log, no email', [202, 'failed', true, requestedBefore, mailCount],
    [unwritable.status, unwritable.json?.job?.status, /can’t write to the helper’s inbox/.test(unwritable.json?.job?.error ?? ''), (await audits('host.update.requested')).length, (await inbox(C.email)).length])

  // ------------------------------------------------------------ while an update runs: nothing beside it
  fake.update.final = { state: 'done', outcome: 'updated' }
  fake.mode = 'hold'
  await ready(C)
  const held = await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })
  jobs.push(held.json?.job?.id)
  await until(() => fake.held.length > 0)
  check('another update, a release check or a restart through the helper beside it: 409 LANE_BUSY', [409, 409, 409],
    [(await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })).status, (await http(C.cookie, 'POST', '/api/instance/host/check-release')).status,
      (await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })).status])
  await query(`update backup_settings set service_seen_at = now() where id = 1`).catch(() => {})
  const backupNow = await http(C.cookie, 'POST', '/api/instance/backups')
  check('…and Back up now: 409 UPDATE_RUNNING', [409, 'UPDATE_RUNNING'], [backupNow.status, backupNow.json?.code])

  // ------------------------------------------------------------ the server replaced partway
  const heldReq = fake.held.shift()
  answer(heldReq.kv.id, { state: 'running', op: 'update', step: 'restart', step_n: 5, steps: 6, from: VERSION, to: LATER })
  check('…the job on its fifth step, restarting', true, await until(async () => (await readJob(C, held.json.job.id))?.progress?.step === 'restart'))
  // As update.sh's compose up replaces the server: it goes away (restartSoon, here asked for as Restart does it)
  const auditsBefore = (await audits('host.update.finished')).length
  check('the server restarting itself (as the update replaces it)', 202, (await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'server' })).status)
  check('…gone', true, await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 10_000))
  // The helper finishes while it's away
  fake.end(heldReq, { state: 'done', outcome: 'updated', step: 'check' })
  check('…back by itself', true, await until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000))
  check('…and the end that came while it was away taken up as it started, nobody reading the job', true,
    await until(async () => (await query(`select status from instance_jobs where id = $1`, [held.json.job.id]))[0]?.status === 'done', 8000))
  const [heldRow] = await query(`select result from instance_jobs where id = $1`, [held.json.job.id])
  check('…its result as the helper wrote it', ['updated', LATER, 312], [heldRow?.result?.outcome, heldRow?.result?.to, heldRow?.result?.seconds])
  // (the audit line is written just after the job is marked done: wait for it, as CI's slower runners need)
  await until(async () => (await audits('host.update.finished')).length > auditsBefore, 8000)
  check('…audited and emailed by the server that came back', [auditsBefore + 1, true],
    [(await audits('host.update.finished')).length, (await mailFor(C, new RegExp(`was updated to Slandr ${LATER.replace(/\./g, '\\.')}`))).length >= 1])
  fake.mode = 'answer'

  // ------------------------------------------------------------ an update's end a restore took away (0.10.0, K1f)
  // deploy/slandr restore puts back the backup made just before the update, and backups leave the jobs' rows out: the
  // update and its end were gone from Instance admin and the audit log, though the helper's answer was still there
  const restartServer = async () => {
    await confirm(C)
    const asked = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'server' })
    await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 10_000)
    return asked.status === 202 && await until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000)
  }
  const uuid = () => crypto.randomUUID()
  const lost = uuid(), otherOp = uuid(), old = uuid()
  jobs.push(lost, otherOp, old)
  answer(lost, { state: 'failed', op: 'update', outcome: 'stuck', from: VERSION, to: LATER, failed_step: 'restart', step: 'restart', seconds: 431, backup: '2026-10-19T221000Z', goback_tag: `v${VERSION}`, message: 'The update got stuck partway.' })
  put(`${lost}.out`, 'Backing up…\nrestarting: the server didn\'t come back\n')
  answer(otherOp, { state: 'done', op: 'restart', services: 'web' })
  answer(old, { state: 'done', op: 'update', outcome: 'updated', from: OLDER, to: VERSION, seconds: 300 })
  const oldAt = new Date(Date.now() - 40 * 86_400_000)
  ;(await import('node:fs')).utimesSync(path.join(OUTBOX, `${old}.status`), oldAt, oldAt)
  put('not-an-id.status', 'v=1\nstate=done\nop=update\noutcome=updated\n')
  const restoredAudits = async () => (await audits('host.update.finished')).map((r) => r.details).filter((d) => d.restored)
  const restoredBefore = (await restoredAudits()).length
  check('(the server restarted, as after a restore)', true, await restartServer())
  const recorded = await until(async () => (await query(`select status from instance_jobs where id = $1`, [lost])).length > 0, 10_000)
  const [lostRow] = await query(`select status, result, error, requested_by from instance_jobs where id = $1`, [lost])
  console.log(`  an update's end with no row (as after a restore): ${recorded ? `recorded, ${lostRow.status}, ${lostRow.result?.outcome}` : 'not recorded'}; host.update.finished with restored: ${(await restoredAudits()).length - restoredBefore}`)
  check('an update\'s end the database has no row for: recorded as it ended (failed, stuck, its versions, how long, where to go back to), nobody named', ['failed', 'stuck', VERSION, LATER, 431, `v${VERSION}`, true, null],
    [lostRow?.status, lostRow?.result?.outcome, lostRow?.result?.from, lostRow?.result?.to, lostRow?.result?.seconds, lostRow?.result?.goBack?.tag, lostRow?.result?.restored, lostRow?.requested_by])
  check('…once in the audit log, host.update.finished with restored: true', [restoredBefore + 1, lost], [(await restoredAudits()).length, (await restoredAudits()).at(-1)?.jobId])
  check('…another operation\'s answer, one over 30 days old and a file whose name isn\'t an id: left alone', [0, 0],
    [(await query(`select id from instance_jobs where id = any($1::uuid[])`, [[otherOp, old]])).length, (await query(`select id from instance_jobs where result->>'from' = $1 and kind = 'update' and created_at > now() - interval '1 hour'`, [OLDER])).length])
  // (where updates show: the job itself; the card shows the newest update, which here is the suite's own of a moment ago)
  const shown = await readJob(C, lost)
  check('…and it reads as an update\'s end where updates show (failed, stuck)', [lost, 'update', 'failed', 'stuck'], [shown?.id, shown?.kind, shown?.status, shown?.result?.outcome])
  check('(restarted again)', true, await restartServer())
  await sleep(1500)
  check('…still once after a second restart', restoredBefore + 1, (await restoredAudits()).length)
  rmSync(path.join(OUTBOX, 'not-an-id.status'), { force: true })

  // ------------------------------------------------------------ an update cut off with the machine (0.10.0, K1f)
  // The machine restarted partway: the helper's run is gone and its answer frozen at a step. Nothing asked the helper
  // again (the update held the host lane), so it stayed open, and the lane held, until two hours past its request. The
  // server that comes back with an update open now checks on it: a ping, outside the lane, which the helper answers after
  // ending a run that's gone (played here by onPing; deploy/test/helper.test.sh runs the real helper)
  fake.mode = 'hold'
  await ready(C)
  const cutJob = await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })
  jobs.push(cutJob.json?.job?.id)
  await until(() => fake.held.length > 0)
  const cutReq = fake.held.shift()
  answer(cutReq.kv.id, { state: 'running', op: 'update', step: 'checkout', step_n: 3, steps: 6, from: VERSION, to: LATER })
  await until(async () => (await readJob(C, cutJob.json.job.id))?.progress?.step === 'checkout')
  fake.onPing = () => answer(cutReq.kv.id, { state: 'failed', op: 'update', outcome: 'unknown', from: VERSION, to: LATER, step: 'checkout', goback_tag: `v${VERSION}`,
    message: 'The update was cut off partway (the machine restarted, or the helper was stopped), so whether it changed anything isn\'t known.' })
  const pings = () => fake.seen.filter((r) => r.kv.op === 'ping').length
  const pingsBefore = pings()
  const t0 = Date.now()
  check('(the server restarted, as the machine came back)', true, await restartServer())
  const asked = await until(() => pings() > pingsBefore, 15_000)
  const freed = await until(async () => !['queued', 'running'].includes((await query(`select status from instance_jobs where id = $1`, [cutJob.json.job.id]))[0]?.status), 60_000)
  const cutRow = (await query(`select status, result from instance_jobs where id = $1`, [cutJob.json.job.id]))[0]
  const laneAfter = await http(C.cookie, 'POST', '/api/instance/host/check-release')
  if (laneAfter.json?.job?.id) jobs.push(laneAfter.json.job.id)
  console.log(`  an update cut off with the machine: ${asked ? 'checked on' : 'never checked on'}, ${freed ? `ended ${cutRow?.status} (${cutRow?.result?.outcome}) ${Math.round((Date.now() - t0) / 1000)} s after the restart was asked` : `still ${cutRow?.status}`}; a release check then: ${laneAfter.status}`)
  check('…the server that came back checked on the open update (a ping outside the lane)', true, asked)
  check('…which ended it as cut off (failed, unknown, its step), and the lane is free within a minute (a release check: 202)', [true, 'failed', 'unknown', 'checkout', 202],
    [freed, cutRow?.status, cutRow?.result?.outcome, cutRow?.result?.step, laneAfter.status])
  await ended(C, laneAfter.json?.job?.id ?? '00000000-0000-0000-0000-000000000000', 5000)

  // A long update still going: "Check on the update" is offered after ten minutes without a word, and changes nothing
  await ready(C)
  const going = await http(C.cookie, 'POST', '/api/instance/host/update', { version: LATER })
  jobs.push(going.json?.job?.id)
  await until(() => fake.held.length > 0)
  const goingReq = fake.held.shift()
  answer(goingReq.kv.id, { state: 'running', op: 'update', step: 'images', step_n: 4, steps: 6, from: VERSION, to: LATER })
  await until(async () => (await readJob(C, going.json.job.id))?.progress?.step === 'images')
  const early = await http(C.cookie, 'POST', '/api/instance/host/update/check')
  check('Check on the update with word in the last ten minutes: 409 NOT_QUIET; Uma and Ada can\'t ask at all', [409, 'NOT_QUIET', 403, 403],
    [early.status, early.json?.code, (await http(U.cookie, 'POST', '/api/instance/host/update/check')).status, (await http(A.cookie, 'POST', '/api/instance/host/update/check')).status])
  await query(`update instance_jobs set heartbeat_at = now() - interval '11 minutes' where id = $1`, [going.json.job.id])
  const quietView = (await version(C)).json?.update
  check('…ten minutes on: the card has when it last had word, and no check yet', [true, null], [Date.now() - Date.parse(quietView?.quietSince ?? '') > 10 * 60_000, quietView?.checkedAt ?? null])
  const p0 = pings()
  const checked = await http(C.cookie, 'POST', '/api/instance/host/update/check')
  const again = await http(C.cookie, 'POST', '/api/instance/host/update/check')
  check('…Check on the update: 202, a ping to the helper; pressed again before the helper took it: 202, nothing more sent', [202, true, 202], [checked.status, checked.json?.sent, again.status])
  await until(() => pings() > p0, 5000)
  await sleep(1500)
  // (a second ping only when the helper took the first before the second press, which says so with `sent`)
  check('…the helper answered the ping, the update still running and untouched (its step, nothing ended)', [p0 + 1 + (again.json?.sent ? 1 : 0), 'running', 'images', true],
    [pings(), (await readJob(C, going.json.job.id))?.status, (await readJob(C, going.json.job.id))?.progress?.step, !!(await version(C)).json?.update?.checkedAt])
  check('…the check in the audit log', true, (await audits('host.update.checked')).length >= 1)
  fake.end(goingReq, { state: 'done', outcome: 'updated', step: 'check' })
  check('…and the update ends as itself (done)', 'done', (await ended(C, going.json.job.id))?.status)
  fake.mode = 'answer'
} finally {
  clearInterval(ticker)
  for (const s of sockets) s.disconnect()
  if (emailRow) await restoreEmail(emailRow)
  for (const id of jobs.filter((j) => UUID.test(j ?? ''))) for (const ext of ['status', 'out']) rmSync(path.join(OUTBOX, `${id}.${ext}`), { force: true })
  for (const name of inboxNames()) unlinkSync(path.join(INBOX, name))
  for (const r of fake.seen) for (const ext of ['status', 'out']) rmSync(path.join(OUTBOX, `${r.kv.id}.${ext}`), { force: true })
  rmSync(TAKEN, { recursive: true, force: true })
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  await query(`delete from instance_jobs where lane = 'host' and (id = any($1::uuid[]) or requested_by = any($2::text[]) or (requested_by is null and created_at > now() - interval '1 hour'))`,
    [jobs.filter((j) => UUID.test(j ?? '')), users.map((u) => u.id)])
  await query(`update instance_settings set ${SETTINGS.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 1`, SETTINGS.map((c) => settingsBefore[c]))
  if (stateBefore) {
    await query(`update host_state set helper_version = $1, helper = $2, last_ping_at = $3, doctor = $4, doctor_at = $5, latest_tag = $6, latest_tag_at = $7 where id = 1`,
      [stateBefore.helper_version, stateBefore.helper, stateBefore.last_ping_at, stateBefore.doctor, stateBefore.doctor_at, stateBefore.latest_tag, stateBefore.latest_tag_at])
  }
  if (backupBefore) await query(`update backup_settings set service_seen_at = $1 where id = 1`, [backupBefore.service_seen_at]).catch(() => {})
  if (savedTestUrl === null) await redis.del(TEST_URL)
  else await redis.set(TEST_URL, savedTestUrl)
  redis.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
