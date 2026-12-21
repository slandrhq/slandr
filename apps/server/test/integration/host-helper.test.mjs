// 0.9.18, the host helper (lib/hostHelper.ts, routes/instanceHost, deploy/helper.sh): the Creator's alone (an Admin,
// a member, a bot's token and nobody signed in are refused); not installed until the helper has answered once
// (409 HELPER_UNAVAILABLE); each request a job in the host lane (409 LANE_BUSY beside another) and a file in the inbox
// in exactly the helper's format (v, id, op, its arguments, by, expires five minutes on, then an HMAC-SHA256 of those
// lines under the key both derive from BETTER_AUTH_SECRET), mode 0644; the answer mirrored into the job (running,
// done with what each operation found, failed in plain words, refused saying why); ping and doctor kept for Health;
// a log cleaned again here; a restart asking for the password again, audited and emailed to the Creator, the server's
// own without the helper; a request nobody takes in ten seconds taken back ("isn't answering"); a job stopped while
// it waits taken back too; and an answer that came while the server restarted taken up when it's back.
// The helper itself is played here by a fake that speaks its protocol (the real one: deploy/test/helper.test.sh, and
// the trial on a scratch stack). HELPER_TEST_DIR is this machine's path of the server's HELPER_DIR (CI mounts
// $RUNNER_TEMP/helper at /helper); without it the suite says so and stops. The restarts need a server that comes back
// by itself (Docker, or a loop).
import path from 'node:path'
import { createHmac, hkdfSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { BASE, ORIGIN, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, confirm, notConfirmed,
  envVar, takeOverEmail, restoreEmail, emailOn, waitForMail } from './helpers.mjs'

const P = 'it-host'
const DIR = process.env.HELPER_TEST_DIR
if (!DIR || !existsSync(path.join(DIR, 'inbox')) || !existsSync(path.join(DIR, 'outbox'))) {
  console.log('  SKIP  HELPER_TEST_DIR isn\'t set to the server\'s HELPER_DIR (with inbox/ and outbox/) on this machine')
  await finish()
}
await cleanupLeftovers(P)
const busy = await query(`select id from instance_jobs where lane = 'host' and status in ('queued', 'running')`)
if (busy.length) {
  console.log('  SKIP  a host job of the instance\'s own is queued or running; try again when it ends')
  await finish()
}
const INBOX = path.join(DIR, 'inbox'), OUTBOX = path.join(DIR, 'outbox'), TAKEN = path.join(DIR, 'taken-by-test')
mkdirSync(TAKEN, { recursive: true })
const KEY = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET')), Buffer.alloc(0), Buffer.from('slandr host helper'), 32))
const users = [], sockets = []
const until = async (test, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await test()) return true; await sleep(100) } return false }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NOT_ANSWERING = 'The helper on the machine isn’t answering. On the machine: deploy/slandr helper status'

// ---------------------------------------------------------------- the fake helper
// Writes as the helper does: whole files, readable by the server (in CI, another user).
const put = (name, text) => { const tmp = path.join(OUTBOX, `.${name}.tmp`); writeFileSync(tmp, text, { mode: 0o644 }); renameSync(tmp, path.join(OUTBOX, name)) }
const answer = (id, fields) => put(`${id}.status`, `v=1\n${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n')}\nat=${Math.floor(Date.now() / 1000)}\n`)
const helperStatus = () => put('helper.status', `v=1\nhelper=1\nslandr=0.9.18\ntag=v0.9.18\nclean=yes\nregistry=ghcr.io/slandrhq\nby=systemd\nops=ping,doctor,logs,restart\nat=${Math.floor(Date.now() / 1000)}\n`)
const fake = {
  // answer | silent (takes nothing) | hold (takes it, says running, waits) | refuse (refuses it once signed: over its
  // limit) | swallow (takes it and says nothing, as for a request it refuses before its signature)
  mode: 'answer',
  seen: [], held: [], out: {},
  // A request as the helper reads it: the lines, in order, signed, with its file's name and mode
  read(file) {
    const text = readFileSync(file, 'utf8')
    const mode = statSync(file).mode & 0o777
    const lines = text.split('\n')
    const last = lines.pop()
    const kv = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    const body = lines.slice(0, -1).map((l) => `${l}\n`).join('')
    const signed = createHmac('sha256', KEY).update(body).digest('hex') === kv.mac
    return { name: path.basename(file), text, mode, last, keys: lines.map((l) => l.slice(0, l.indexOf('='))), kv, signed }
  },
  tick() {
    if (this.mode === 'silent') return
    for (const name of readdirSync(INBOX)) {
      if (name.startsWith('.') || !name.endsWith('.req')) continue
      const req = this.read(path.join(INBOX, name))
      try { renameSync(path.join(INBOX, name), path.join(TAKEN, name)) } catch { continue }
      this.seen.push(req)
      const { id, op } = req.kv
      if (this.mode === 'refuse') { answer(id, { state: 'refused', reason: 'limit' }); continue }
      if (this.mode === 'swallow') continue
      answer(id, { state: 'running', op, step: op === 'restart' ? 'restart' : 'check' })
      if (this.mode === 'hold') { this.held.push(req); continue }
      this.finish(req)
    }
  },
  finish(req) {
    const { id, op } = req.kv
    if (op === 'ping') { helperStatus(); answer(id, { state: 'done', op }) }
    else if (op === 'doctor') { put(`${id}.out`, this.out.doctor ?? 'version=0.9.18\nresult=ok\n'); answer(id, { state: 'done', op, result: this.out.doctorResult ?? 'ok' }) }
    else if (op === 'logs') { put(`${id}.out`, this.out.logs ?? ''); answer(id, { state: 'done', op, service: req.kv.service, lines: 1 }) }
    else if (op === 'restart') answer(id, this.out.restart ?? { state: 'done', op, services: req.kv.service === 'all' ? 'web,backup,postgres,redis' : req.kv.service })
  },
}
const ticker = setInterval(() => { try { fake.tick() } catch (err) { console.log('  (the fake helper:', err.message, ')') } }, 100)
const inboxNames = () => readdirSync(INBOX).filter((n) => !n.startsWith('.'))
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const [stateBefore] = await query(`select * from host_state where id = 1`)
const jobs = []
const readJob = async (u, id) => (await http(u.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job
const ended = async (u, id, ms = 8000) => { let job; await until(async () => { job = await readJob(u, id); return job && !['queued', 'running'].includes(job.status) }, ms); return job }
// The server gone, then back: true once it answers again
async function restarted() {
  await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 8000)
  return until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000)
}

let emailRow = null
try {
  // ------------------------------------------------------------ who
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  const heard = { [C.id]: [], [A.id]: [] }
  for (const u of [C, A]) { const s = await connect(u); sockets.push(s); s.on('job:updated', (p) => p.job.lane === 'host' && heard[u.id].push(`${p.job.kind}:${p.job.status}`)) }

  // ------------------------------------------------------------ not installed
  rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  const view0 = await http(C.cookie, 'GET', '/api/instance/host')
  check('before the helper answered once: not installed, nothing known', [200, 'not-installed', null, null, null], [view0.status, view0.json?.helper, view0.json?.answeredAt, view0.json?.machine?.tag ?? null, view0.json?.job])
  const notYet = await http(C.cookie, 'POST', '/api/instance/host/ping')
  check('…asking it then: 409 HELPER_UNAVAILABLE, saying how to install it, and no job, no request', [409, 'HELPER_UNAVAILABLE', 'not-installed', true, 0, 0],
    [notYet.status, notYet.json?.code, notYet.json?.helper, /deploy\/slandr helper install/.test(notYet.json?.message ?? ''),
      (await query(`select id from instance_jobs where lane = 'host' and requested_by = $1`, [C.id])).length, inboxNames().length])

  // ------------------------------------------------------------ the Creator's alone
  const bot = (await http(C.cookie, 'POST', '/api/bots', { name: 'Host Bot' })).json
  const asBot = await fetch(`${BASE}/api/instance/host`, { headers: { Origin: ORIGIN, Authorization: `Bearer ${bot.token}` } })
  check('an Admin, a member, a bot\'s token and nobody signed in can\'t read it', [403, 403, 403, 401],
    [(await http(A.cookie, 'GET', '/api/instance/host')).status, (await http(U.cookie, 'GET', '/api/instance/host')).status, asBot.status, (await http(null, 'GET', '/api/instance/host')).status])
  check('…nor ask it anything', [403, 403, 403, 403, 401],
    [(await http(A.cookie, 'POST', '/api/instance/host/ping')).status, (await http(A.cookie, 'POST', '/api/instance/host/doctor')).status,
      (await http(A.cookie, 'POST', '/api/instance/host/logs', { service: 'web' })).status, (await http(A.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })).status,
      (await http(null, 'POST', '/api/instance/host/restart', { service: 'web' })).status])
  await http(C.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)

  // ------------------------------------------------------------ installed: a ping
  helperStatus()
  const view1 = (await http(C.cookie, 'GET', '/api/instance/host')).json
  check('once it has answered (helper.status, as deploy/slandr helper install leaves it): installed, with the checkout it reported',
    ['installed', '1', { helper: '1', slandr: '0.9.18', tag: 'v0.9.18', clean: true, registry: 'ghcr.io/slandrhq', by: 'systemd' }, true],
    [view1.helper, view1.version, view1.machine, typeof view1.answeredAt === 'string'])
  const ping = await http(C.cookie, 'POST', '/api/instance/host/ping')
  check('ping: 202, a job in the host lane', [202, 'host', 'ping', true], [ping.status, ping.json?.job?.lane, ping.json?.job?.kind, ['queued', 'running', 'done'].includes(ping.json?.job?.status)])
  jobs.push(ping.json.job.id)
  const pinged = await ended(C, ping.json.job.id)
  check('…the helper\'s answer mirrored: done, with what it said of the checkout', ['done', 'v0.9.18', true], [pinged?.status, pinged?.result?.machine?.tag, pinged?.result?.machine?.clean])
  const req = fake.seen.at(-1)
  const expires = Number(req?.kv.expires)
  check('the request, exactly: v, id, op, by, expires, mac, in that order, each line ended, nothing after',
    [`${ping.json.job.id}.req`, ['v', 'id', 'op', 'by', 'expires', 'mac'], '1', ping.json.job.id, 'ping', C.id, ''],
    [req?.name, req?.keys, req?.kv.v, req?.kv.id, req?.kv.op, req?.kv.by, req?.last])
  check('…signed with the key from BETTER_AUTH_SECRET (HMAC-SHA256 of the lines before mac=), expiring in five minutes, mode 0644',
    [true, true, '644'], [req?.signed, Math.abs(expires - (Date.now() / 1000 + 300)) < 30, req?.mode.toString(8)])
  check('…and no secret in it', false, [envVar('BETTER_AUTH_SECRET'), KEY.toString('hex')].some((s) => req?.text.includes(s)))
  const [state1] = await query(`select helper_version, helper, last_ping_at from host_state where id = 1`)
  check('…kept for Health: the helper\'s version, the checkout, when', ['1', 'v0.9.18', true], [state1.helper_version, state1.helper?.tag, state1.last_ping_at !== null])
  await until(() => heard[C.id].includes('ping:done'), 3000)
  check('job:updated to the Creator, not to an Admin', [true, 0], [heard[C.id].includes('ping:done'), heard[A.id].length])

  // ------------------------------------------------------------ one at a time; doctor
  fake.mode = 'hold'
  fake.out.doctor = 'version=0.9.18\nlevel=ok area=machine text=Memory: 8 GB\nlevel=bad area=containers text=livekit is restarting\nlevel=info area=containers text=  ask ada@example.com, at 203.0.113.7\nnot a check line\nresult=bad\n'
  fake.out.doctorResult = 'bad'
  const doctor = await http(C.cookie, 'POST', '/api/instance/host/doctor')
  jobs.push(doctor.json?.job?.id)
  await until(async () => (await readJob(C, doctor.json.job.id))?.status === 'running')
  const running = await readJob(C, doctor.json.job.id)
  check('doctor: taken up by the helper, running, on its step', [202, 'running', { step: 'check' }], [doctor.status, running?.status, running?.progress])
  const beside = await http(C.cookie, 'POST', '/api/instance/host/ping')
  check('another request while it runs: 409 LANE_BUSY, naming it, and nothing written', [409, 'LANE_BUSY', doctor.json.job.id, 0], [beside.status, beside.json?.code, beside.json?.job?.id, inboxNames().length])
  fake.finish(fake.held.shift())
  const doctored = await ended(C, doctor.json.job.id)
  check('…its checks once it ends: not all good, each check with its level and area, the email taken out, the machine\'s address left',
    // (jsonb keeps its keys shortest first)
    ['done', false, '0.9.18', [{ area: 'machine', text: 'Memory: 8 GB', level: 'ok' }, { area: 'containers', text: 'livekit is restarting', level: 'bad' }, { area: 'containers', text: '  ask ‹email›, at 203.0.113.7', level: 'info' }]],
    [doctored?.status, doctored?.result?.ok, doctored?.result?.version, doctored?.result?.checks])
  const view2 = (await http(C.cookie, 'GET', '/api/instance/host')).json
  check('…and kept for Health', [false, 3, true], [view2.doctor?.ok, view2.doctor?.checks.length, typeof view2.doctor?.at === 'string'])
  fake.mode = 'answer'

  // ------------------------------------------------------------ logs
  const bad = await Promise.all([{ service: 'web;rm -rf /' }, { service: 'claude-bot' }, { service: 'web', lines: 501 }, { service: 'web', lines: 0 }, {}]
    .map((b) => http(C.cookie, 'POST', '/api/instance/host/logs', b)))
  check('logs of a service that isn\'t one, of the Claude bot, past 500 lines or none: 400, nothing asked', [[400, 400, 400, 400, 400], 0], [bad.map((r) => r.status), inboxNames().length])
  // As if the helper had missed some (it cleans them first): cleaned again here
  const secret = envVar('BETTER_AUTH_SECRET')
  fake.out.logs = [
    `{"level":50,"msg":"login failed for ada@example.com from 198.51.100.23"}`,
    `GET /reset-password?token=abc123def456 and /invite/Zz9Yy8Xx7 with Authorization: Bearer abcdefghijklmnop0123`,
    `the secret was ${secret} and a JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl from 2001:db8:85a3:1::7`,
    `[error] POST /api/webhooks/0b1c2d3e/wh00ktok3n failed; GET /i/InV1te and /api/friends/links/Fr1end`,
    `ERROR: postgres://slandr:p%40ss%2Fword@db:5432 refused; Key (email)=(leaked@example.com) already exists`,
  ].join('\n') + '\n'
  const logs = await http(C.cookie, 'POST', '/api/instance/host/logs', { service: 'web', lines: 50 })
  jobs.push(logs.json?.job?.id)
  const logged = await ended(C, logs.json.job.id)
  check('logs web, 50 lines: the request carries both, in order', [['v', 'id', 'op', 'service', 'lines', 'by', 'expires', 'mac'], 'web', '50'],
    [fake.seen.at(-1)?.keys, fake.seen.at(-1)?.kv.service, fake.seen.at(-1)?.kv.lines])
  check('…its lines, cleaned again here: emails, addresses to their /24 and /48, tokens, query strings, codes, the server\'s own secrets',
    ['done', 'web', [
      '{"level":50,"msg":"login failed for ‹email› from 198.51.100.0/24"}',
      'GET /reset-password?‹query› and /invite/‹code› with Authorization: Bearer ‹secret›',
      'the secret was ‹secret› and a JWT ‹token› from 2001:db8:85a3::/48',
      '[error] POST /api/webhooks/0b1c2d3e/‹secret› failed; GET /i/‹code› and /api/friends/links/‹code›',
      'ERROR: postgres://slandr:‹secret›@db:5432 refused; Key (email)=(‹value›) already exists',
    ]], [logged?.status, logged?.result?.service, logged?.result?.lines])

  // ------------------------------------------------------------ refused, failed
  fake.mode = 'refuse'
  const refused = await http(C.cookie, 'POST', '/api/instance/host/ping')
  jobs.push(refused.json?.job?.id)
  const refusedJob = await ended(C, refused.json.job.id)
  check('a request the helper refuses: failed, saying why in plain words', ['failed', 'limit', true],
    [refusedJob?.status, refusedJob?.result?.refused, /too many of these/.test(refusedJob?.error ?? '')])
  // One it takes and never answers (refused before its signature is checked: the helper writes nothing it can't trust)
  fake.mode = 'swallow'
  const swallowed = await http(C.cookie, 'POST', '/api/instance/host/ping')
  jobs.push(swallowed.json?.job?.id)
  const swallowedJob = await ended(C, swallowed.json.job.id, 40_000)
  check('one the helper takes up and never answers: failed after half a minute, pointing at the helper\'s log', ['failed', true],
    [swallowedJob?.status, /didn’t act on it.*deploy\/slandr helper status/.test(swallowedJob?.error ?? '')])
  fake.mode = 'answer'
  fake.out.restart = { state: 'failed', op: 'restart', services: 'web', message: 'Docker couldn\'t restart web (exit 1); ask root@example.com' }
  await notConfirmed(C); await confirm(C)
  const failing = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })
  jobs.push(failing.json?.job?.id)
  const failedJob = await ended(C, failing.json.job.id)
  check('one that fails on the machine: failed, with its words (cleaned)', ['failed', 'Docker couldn\'t restart web (exit 1); ask ‹email›', ['web']],
    [failedJob?.status, failedJob?.error, failedJob?.result?.services])
  delete fake.out.restart

  // ------------------------------------------------------------ nobody answering; stopping one that waits
  fake.mode = 'silent'
  const lonely = await http(C.cookie, 'POST', '/api/instance/host/ping')
  jobs.push(lonely.json?.job?.id)
  check('with the helper silent, the request waits in the inbox', [true], [inboxNames().includes(`${lonely.json?.job?.id}.req`)])
  const gaveUp = await ended(C, lonely.json.job.id, 16_000)
  check('…ten seconds on: failed, "isn\'t answering", and the request taken back', ['failed', NOT_ANSWERING, false],
    [gaveUp?.status, gaveUp?.error, inboxNames().includes(`${lonely.json.job.id}.req`)])
  const waiting = await http(C.cookie, 'POST', '/api/instance/host/doctor')
  jobs.push(waiting.json?.job?.id)
  const stop = await http(C.cookie, 'POST', `/api/instance/jobs/${waiting.json.job.id}/stop`)
  check('stopping one still waiting: stopped at once', [200, 'stopped'], [stop.status, stop.json?.job?.status])
  check('…and its request taken back, so the helper never sees it', true, await until(() => !inboxNames().includes(`${waiting.json.job.id}.req`), 4000))
  // One asked while the machine's clock was two days ahead, then put right (1.0.1): its age reads as negative, so no wait
  // for an answer ended it, and it held the host lane until real time passed it
  const ahead = (await http(C.cookie, 'POST', '/api/instance/host/ping')).json?.job?.id
  jobs.push(ahead)
  await query(`update instance_jobs set created_at = now() + interval '2 days', payload = jsonb_set(payload, '{expires}', to_jsonb(extract(epoch from now())::bigint + 2 * 86400 + 300)) where id = $1`, [ahead])
  const since = Date.now()
  const aheadJob = await ended(C, ahead, 40_000)
  console.log(`  the ping dated two days ahead: ${aheadJob?.status === 'failed' ? `ended after ${Date.now() - since} ms` : 'still open after 40 s'}`)
  check('a request asked while the clock was two days ahead, never taken: ended as not answered, and taken back', ['failed', NOT_ANSWERING, false],
    [aheadJob?.status, aheadJob?.error, inboxNames().includes(`${ahead}.req`)])
  fake.mode = 'answer'
  const nextOne = await http(C.cookie, 'POST', '/api/instance/host/ping')
  jobs.push(nextOne.json?.job?.id)
  check('…and the next request goes through', [202, 'done'], [nextOne.status, nextOne.json?.job?.id ? (await ended(C, nextOne.json.job.id))?.status : nextOne.json?.code])
  if (aheadJob?.status !== 'failed') await query(`update instance_jobs set status = 'failed', finished_at = now() where id = $1`, [ahead])

  // ------------------------------------------------------------ restart: the password again, audited, emailed
  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  await notConfirmed(C)
  const stale = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })
  check('a restart without proving it\'s you: 403 CONFIRM_FIRST, nothing asked', [403, 'CONFIRM_FIRST', 0], [stale.status, stale.json?.code, inboxNames().length])
  check('Confirm it\'s you', 204, (await confirm(C)).status)
  check('a service that isn\'t one: 400', [400, 400], [(await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web;reboot' })).status, (await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'sshd' })).status])
  const restart = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'web' })
  jobs.push(restart.json?.job?.id)
  const restartedJob = await ended(C, restart.json.job.id)
  check('restart web: done, the helper restarted web', [202, 'done', ['web'], 'web'], [restart.status, restartedJob?.status, restartedJob?.result?.services, fake.seen.at(-1)?.kv.service])
  const [audited] = await query(`select details from audit_log where actor_id = $1 and action = 'host.restart.requested' order by created_at desc limit 1`, [C.id])
  check('…in the audit log, as asked for', ['web', restart.json.job.id], [audited?.details.service, audited?.details.jobId])
  const mail = await waitForMail(C.email)
  check('…and the Creator is emailed that it was asked for', [true, true], [mail.some((m) => /a restart of web was asked for/.test(m.subject)), mail.some((m) => /If that wasn’t you/.test(m.text ?? ''))])
  await restoreEmail(emailRow)
  emailRow = null

  // ------------------------------------------------------------ an answer that comes while the server restarts
  fake.mode = 'hold'
  const across = await http(C.cookie, 'POST', '/api/instance/host/doctor')
  jobs.push(across.json?.job?.id)
  await until(() => fake.held.length > 0)
  const server = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'server' })
  check('restart the server: 202, done by the server itself (no job, no request to the helper)', [202, true, 0], [server.status, server.json?.restarting, inboxNames().length])
  // The helper answers while the server is away
  await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 8000)
  fake.out.doctor = 'version=0.9.18\nlevel=ok area=machine text=Memory: 8 GB\nresult=ok\n'
  fake.out.doctorResult = 'ok'
  fake.finish(fake.held.shift())
  check('…the server came back by itself', true, await until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000))
  fake.mode = 'answer'
  check('…and took up the answer that came while it was away, without anyone reading the job', true,
    await until(async () => (await query(`select status from instance_jobs where id = $1`, [across.json.job.id]))[0]?.status === 'done', 5000))
  const [auditedServer] = await query(`select details from audit_log where actor_id = $1 and action = 'host.restart.requested' order by created_at desc limit 1`, [C.id])
  check('…the server\'s restart in the audit log too', 'server', auditedServer?.details.service)

  // ------------------------------------------------------------ restart all: the others through the helper, then the server
  await confirm(C)
  const all = await http(C.cookie, 'POST', '/api/instance/host/restart', { service: 'all' })
  jobs.push(all.json?.job?.id)
  check('restart all: one request to the helper (service=all)', [202, 'all'], [all.status, (await until(() => fake.seen.at(-1)?.kv.service === 'all')) && fake.seen.at(-1)?.kv.service])
  check('…once it\'s done, the server restarts itself too', true, await restarted())
  const [allRow] = await query(`select status, result from instance_jobs where id = $1`, [all.json.job.id])
  check('…the job done, with the services the helper restarted', ['done', ['web', 'backup', 'postgres', 'redis']], [allRow?.status, allRow?.result?.services])
} finally {
  clearInterval(ticker)
  for (const s of sockets) s.disconnect()
  if (emailRow) await restoreEmail(emailRow)
  // What this suite left: its jobs (and their answers), its requests, helper.status as it was, host_state as it was
  for (const id of jobs.filter((j) => UUID.test(j ?? ''))) for (const ext of ['status', 'out']) rmSync(path.join(OUTBOX, `${id}.${ext}`), { force: true })
  for (const name of inboxNames()) if (jobs.includes(name.replace(/\.req$/, ''))) unlinkSync(path.join(INBOX, name))
  rmSync(TAKEN, { recursive: true, force: true })
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  await query(`delete from instance_jobs where lane = 'host' and (id = any($1::uuid[]) or requested_by = any($2::text[]))`, [jobs.filter((j) => UUID.test(j ?? '')), users.map((u) => u.id)])
  if (stateBefore) {
    await query(`update host_state set helper_version = $1, helper = $2, last_ping_at = $3, doctor = $4, doctor_at = $5 where id = 1`,
      [stateBefore.helper_version, stateBefore.helper, stateBefore.last_ping_at, stateBefore.doctor, stateBefore.doctor_at])
  }
  for (const u of users) await deleteAccount(u)
}
await finish()
