// 0.10.0, K9: Health → Save a support report, the app's form (routes/instanceHost: POST /report, GET /report/:id,
// PUT /voice-check; lib/supportReport.ts). The Creator's alone (an Admin, a member, a bot's token and nobody signed in are
// refused); a voice check's outcome kept only as one of its five words; and the planting half of the attack: every
// secret this server knows (its settings' values, the mail server's password saved through the app, so sealed in the
// database) planted in its own kept errors and in the machine's part a fake helper hands back (with a bot's token, an
// Anthropic key, TURN's credential, an SMTP address's password and an email address, in the shapes the shared rules
// know), none of which may come out of the report, in its JSON or in the job the server keeps, as it is, URL-encoded or
// in base64. Then the report's kinds: without a helper (what's missing, and where to get it), with one that makes
// reports (the machine's part in), with an older one, and the server's part alone; one report at a time in the host
// lane (409 LANE_BUSY to the rest of 20 at once), a refused one saying why. The helper is a fake that speaks its
// protocol (deploy/test/report.test.sh and helper.test.sh have the real one); HELPER_TEST_DIR is the server's
// HELPER_DIR on this machine, as for host-helper.test.mjs.
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { BASE, ORIGIN, check, finish, cleanupLeftovers, signUp, deleteAccount, http, sleep, query, setRank, envVar, takeOverEmail, restoreEmail, MAILPIT_SMTP } from './helpers.mjs'

const P = 'it-report'
const DIR = process.env.HELPER_TEST_DIR
if (!DIR || !existsSync(path.join(DIR, 'inbox')) || !existsSync(path.join(DIR, 'outbox'))) {
  console.log('  SKIP  HELPER_TEST_DIR isn\'t set to the server\'s HELPER_DIR (with inbox/ and outbox/) on this machine')
  await finish()
}
await cleanupLeftovers(P)
const INBOX = path.join(DIR, 'inbox'), OUTBOX = path.join(DIR, 'outbox'), TAKEN = path.join(DIR, 'taken-by-report-test')
mkdirSync(TAKEN, { recursive: true })
const until = async (test, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await test()) return true; await sleep(100) } return false }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const users = [], jobs = []

// ---------------------------------------------------------------- what's planted
const STORED_SMTP = `Smtp-Stored-Pass-${Date.now().toString(36)}x9`
const BOT = 'slandr_cGxhbnRlZEJvdFRva2VuVmFsdWVfMTIzNDU2Nzg5MA'
const ANT = 'sk-ant-api03-cGxhbnRlZEFudGhyb3BpY0tleTEyMzQ1Njc'
const TURN_CRED = 'Vq7mPz3kR9tL2wXc8bNf'
const SMTP_URL_PW = 'hunter2hunter2'
const EMAIL = 'ada.lovelace@example.com'
const envSecret = (name) => { const v = envVar(name); return v && v.length >= 8 ? [[name, v]] : [] }
const dbPassword = (() => { try { return decodeURIComponent(new URL(envVar('DATABASE_URL')).password) } catch { return '' } })()
const PLANTED = [
  ...['BETTER_AUTH_SECRET', 'LIVEKIT_API_SECRET', 'LIVEKIT_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_BOT_TOKEN', 'CLOUDFLARE_TUNNEL_TOKEN', 'POSTGRES_PASSWORD'].flatMap(envSecret),
  ...(dbPassword.length >= 8 ? [['the database\'s password', dbPassword]] : []),
  ['the stored SMTP password', STORED_SMTP], ['a bot token', BOT], ['an Anthropic key', ANT], ['TURN\'s credential', TURN_CRED],
  ['an SMTP address\'s password', SMTP_URL_PW], ['an email address', EMAIL],
]
/** Which planted kinds show in a text: as they are, URL-encoded, in base64. */
const leaks = (text) => PLANTED.filter(([, v]) => [v, encodeURIComponent(v), Buffer.from(v).toString('base64')].some((f) => text.includes(f))).map(([k]) => k)
const line = (...words) => `line=${words.join(' ')}`
// The machine's part, as deploy/slandr report --machine --format kv hands it back (cleaned by the machine with
// deploy/.env's values, which can't know the stored ones: those come here as they are)
const machinePart = () => [
  'v=1', 'section=slandr', line('Version: 0.10.0'), line('Services here: server, web, video, backup, postgres, redis'), 'install=compose',
  'section=machine', 'memory=4004864', line('Processors: 2 (x86_64)'),
  'section=doctor', line('-- The containers --'), line('✓ server is running and healthy'), line('! backup: the copy off the machine is 3 days old'),
  'section=voice', line('✓ LiveKit answers'),
  'env=PUBLIC_URL=https://chat.example.org', 'env=DOMAIN=chat.example.org', 'env=STORAGE_DRIVER=disk', 'env=COMPOSE_PROFILES=caddy,voice', 'env=SLANDR_INSTALL=compose',
  'env=BETTER_AUTH_SECRET=set', 'env=ANTHROPIC_API_KEY=set', 'env=MINIO_SECRET_KEY=',
  'log=web', 'seen=3',
  line(`2026-11-08T10:00:01Z error: relay said ${STORED_SMTP} was wrong for ${EMAIL}`),
  line(`2026-11-08T10:00:02Z error: bot ${BOT} refused, x-api-key: ${ANT}, {"credential":"${TURN_CRED}"}`),
  line(`2026-11-08T10:00:03Z error: smtps://user:${SMTP_URL_PW}@mail.example.org:465 failed from 198.51.100.23`),
  'log=video', 'seen=1', line('2026-11-08T10:00:04Z error: ffprobe found no video stream in the upload'),
  'result=ok', '',
].join('\n')

// ---------------------------------------------------------------- the fake helper
const put = (name, text) => { const tmp = path.join(OUTBOX, `.${name}.tmp`); writeFileSync(tmp, text, { mode: 0o644 }); renameSync(tmp, path.join(OUTBOX, name)) }
const answer = (id, fields) => put(`${id}.status`, `v=1\n${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n')}\nat=${Math.floor(Date.now() / 1000)}\n`)
const helperStatus = (ops) => put('helper.status', `v=1\nhelper=3\nslandr=0.10.0\ntag=v0.10.0\nclean=yes\nregistry=ghcr.io/slandrhq\nby=systemd\nops=${ops}\nat=${Math.floor(Date.now() / 1000)}\n`)
const fake = {
  // answer | hold (says running, waits) | refuse (over its limit)
  mode: 'answer', held: [], seen: [],
  tick() {
    for (const name of readdirSync(INBOX)) {
      if (name.startsWith('.') || !name.endsWith('.req')) continue
      const kv = Object.fromEntries(readFileSync(path.join(INBOX, name), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
      try { renameSync(path.join(INBOX, name), path.join(TAKEN, name)) } catch { continue }
      this.seen.push(kv)
      if (this.mode === 'refuse') { answer(kv.id, { state: 'refused', reason: 'limit' }); continue }
      answer(kv.id, { state: 'running', op: kv.op, step: 'read' })
      if (this.mode === 'hold') { this.held.push(kv); continue }
      this.finish(kv)
    }
  },
  finish(kv) {
    if (kv.op === 'report') { put(`${kv.id}.out`, machinePart()); answer(kv.id, { state: 'done', op: 'report', result: 'ok' }) }
    else answer(kv.id, { state: 'done', op: kv.op })
  },
}
// Only the report requests: an earlier suite's queued host jobs (a `logs` one, in CI's one-after-another run) can reach
// this fake helper too, and it answers them as done.
const reportsSeen = () => fake.seen.filter((kv) => kv.op === 'report')
const ticker = setInterval(() => { try { fake.tick() } catch (err) { console.log('  (the fake helper:', err.message, ')') } }, 100)
const ended = async (u, id, ms = 8000) => { let job; await until(async () => { job = (await http(u.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job; return job && !['queued', 'running'].includes(job.status) }, ms); return job }
const sectionIds = (r) => (r?.sections ?? []).map((s) => s.id)
const linesOf = (r, id) => r?.sections?.find((s) => s.id === id)?.lines ?? []

let emailRow = null
try {
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ who
  const bot = (await http(C.cookie, 'POST', '/api/bots', { name: 'Report Bot' })).json
  const asBot = (method, p) => fetch(`${BASE}${p}`, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${bot.token}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' }).then((r) => r.status)
  const someId = '00000000-0000-4000-8000-000000000000'
  check('a report: an Admin, a member, a bot\'s token and nobody signed in are refused, each route', [403, 403, 403, 401, 403, 403, 403, 401, 403, 403, 403, 401],
    [(await http(A.cookie, 'POST', '/api/instance/host/report', {})).status, (await http(U.cookie, 'POST', '/api/instance/host/report', {})).status, await asBot('POST', '/api/instance/host/report'), (await http(null, 'POST', '/api/instance/host/report', {})).status,
      (await http(A.cookie, 'GET', `/api/instance/host/report/${someId}`)).status, (await http(U.cookie, 'GET', `/api/instance/host/report/${someId}`)).status, await asBot('GET', `/api/instance/host/report/${someId}`), (await http(null, 'GET', `/api/instance/host/report/${someId}`)).status,
      (await http(A.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'passed' })).status, (await http(U.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'passed' })).status, await asBot('PUT', '/api/instance/host/voice-check'), (await http(null, 'PUT', '/api/instance/host/voice-check', { outcome: 'passed' })).status])
  await http(C.cookie, 'DELETE', `/api/bots/${bot.bot.id}`)

  // ------------------------------------------------------------ the voice check's outcome
  check('PUT /voice-check: a made-up outcome, 10 KB of text, another key beside it, nothing: 400', [400, 400, 400, 400],
    [(await http(C.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'great' })).status, (await http(C.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'x'.repeat(10_240) })).status,
      (await http(C.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'passed', note: EMAIL })).status, (await http(C.cookie, 'PUT', '/api/instance/host/voice-check', {})).status])
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
  check('…its outcome from a phone: 204', 204, (await http(C.cookie, 'PUT', '/api/instance/host/voice-check', { outcome: 'turn-only' }, { 'User-Agent': phone })).status)

  // ------------------------------------------------------------ planted: the mail server's password (sealed), the server's own errors
  emailRow = await takeOverEmail()
  const saved = await http(C.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, username: 'mailer', password: STORED_SMTP, from: `Slandr Test <no-reply-report@test.local>` })
  check('the mail server saved with its password (sealed in the database)', 200, saved.status)
  const [sealed] = await query(`select smtp_password from instance_settings where id = 1`)
  check('…not in the database as it was', false, (sealed?.smtp_password ?? '').includes(STORED_SMTP))
  await http(C.cookie, 'GET', `/api/instance/host/test-error`, undefined, { Cookie: `${C.cookie}; bot=${BOT}; credential=${TURN_CRED}; mail=${STORED_SMTP}; key=${envVar('BETTER_AUTH_SECRET')}` })
  await http(C.cookie, 'GET', `/api/instance/host/test-error?query=1&email=${encodeURIComponent(EMAIL)}&token=${encodeURIComponent(STORED_SMTP)}`)
  let recent = []
  await until(async () => { recent = (await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines ?? []; return recent.filter((l) => /planted/.test(l.text)).length >= 2 })
  check('the planted failures are among the server\'s own kept errors', true, recent.filter((l) => /planted/.test(l.text)).length >= 2)

  // ------------------------------------------------------------ no helper: the server's part, what's missing and where
  rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  const alone = await http(C.cookie, 'POST', '/api/instance/host/report', {})
  check('no helper: 200 at once, the server\'s part, said why', [200, 'not-installed'], [alone.status, alone.json?.report?.machine])
  check('…its sections: Slandr, Health, the voice check, settings, errors, and what\'s missing', ['slandr', 'health', 'voice-browser', 'settings', 'errors', 'missing'], sectionIds(alone.json?.report))
  check('…what\'s missing says where to get it', true, linesOf(alone.json?.report, 'missing').some((l) => l.includes('deploy/slandr report')))
  check('…the voice check kept: TURN only, from a phone (Safari)', true, linesOf(alone.json?.report, 'voice-browser')[0]?.startsWith("UDP didn't reach the machine; calls went through TURN, from a phone (Safari),"))
  check('…the mail server: host, port and encryption, the user name and password as set only', true, linesOf(alone.json?.report, 'settings').includes(`Mail server: localhost, port ${MAILPIT_SMTP.port}, no encryption; user name set, password set`))
  check('…the server\'s own settings by name, set or unset, the secret ones without a value', [true, true, true],
    [linesOf(alone.json?.report, 'settings').some((l) => /^BETTER_AUTH_SECRET +set$/.test(l)), linesOf(alone.json?.report, 'settings').some((l) => /^STORAGE_DRIVER +disk$/.test(l)), linesOf(alone.json?.report, 'settings').some((l) => /^DATABASE_URL +set$/.test(l))])
  check('…no planted secret in it, as it is, URL-encoded or in base64', [], leaks(JSON.stringify(alone.json)))
  check('…the planted failures there, cleaned (‹secret› where the stored password was)', true, linesOf(alone.json?.report, 'errors').some((l) => l.includes('‹secret›')))
  // An honest line reads the same as in Recent errors
  const honest = recent.find((l) => /a planted failure: authorization/.test(l.text))
  check('…a server error line reads as Recent errors has it', true, !!honest && linesOf(alone.json?.report, 'errors').some((l) => l.endsWith(honest.text) || l.includes(`${honest.text} (`)))

  const older = (() => { helperStatus('ping,doctor,logs,restart,check-release,update,set-domain'); return http(C.cookie, 'POST', '/api/instance/host/report', {}) })()
  check('an older helper (no report among its operations): the server\'s part, said so', [200, 'older', true], [(await older).status, (await older).json?.report?.machine, linesOf((await older).json?.report, 'missing').some((l) => l.includes('older'))])

  // ------------------------------------------------------------ with a helper that makes reports
  helperStatus('ping,doctor,logs,restart,check-release,update,set-domain,report')
  const notAsked = await http(C.cookie, 'POST', '/api/instance/host/report', { machine: false })
  check('the server\'s part alone, asked for (after a refusal): 200, said so, no report request to the helper', [200, 'not-asked', 0], [notAsked.status, notAsked.json?.report?.machine, reportsSeen().length])
  const asked = await http(C.cookie, 'POST', '/api/instance/host/report', {})
  jobs.push(asked.json?.job?.id)
  check('with the helper: 202, a report job in the host lane, one request with op=report and nothing else in it', [202, 'report', 'host', 'report', ['v', 'id', 'op', 'by', 'expires', 'mac']],
    [asked.status, asked.json?.job?.kind, asked.json?.job?.lane, await until(() => reportsSeen().length === 1) && reportsSeen()[0].op, Object.keys(reportsSeen()[0] ?? {})])
  const early = await http(C.cookie, 'GET', `/api/instance/host/report/${asked.json.job.id}`)
  const done = await ended(C, asked.json.job.id)
  check('…the job done', 'done', done?.status)
  const [kept] = await query(`select result::text as r from instance_jobs where id = $1`, [asked.json.job.id])
  check('…what the job keeps holds no planted secret (cleaned again here, the stored password with it)', [], leaks(kept?.r ?? ''))
  const got = await http(C.cookie, 'GET', `/api/instance/host/report/${asked.json.job.id}`)
  check('GET /report/:id: the report, the machine\'s part in', [200, 'included'], [got.status, got.json?.report?.machine])
  check('…every section, in order (no missing one)', ['slandr', 'machine', 'doctor', 'voice', 'health', 'voice-browser', 'settings', 'errors'], sectionIds(got.json?.report))
  check('…no planted secret in it, as it is, URL-encoded or in base64', [], leaks(JSON.stringify(got.json)))
  check('…the machine\'s size as people know it, the install kind, doctor\'s lines as they were', [true, true, true],
    [linesOf(got.json?.report, 'machine')[0] === 'Memory: about 4 GB (3,911 MB seen)', linesOf(got.json?.report, 'slandr').includes('Installed: Docker Compose from deploy/'), linesOf(got.json?.report, 'doctor').includes('! backup: the copy off the machine is 3 days old')])
  check('…deploy/.env\'s names: the five values, the rest set or unset', [true, true, true, true, true],
    ['PUBLIC_URL +chat\\.example\\.org', 'COMPOSE_PROFILES +caddy,voice', 'SLANDR_INSTALL +compose', 'BETTER_AUTH_SECRET +set', 'MINIO_SECRET_KEY +unset'].map((re) => linesOf(got.json?.report, 'settings').some((l) => new RegExp(`^${re}$`).test(l))))
  const errs = linesOf(got.json?.report, 'errors')
  check('…each service\'s lines, cleaned: the stored password, the token, the key, the credential, the email as marks; the address cut', [true, true, true, true],
    [errs.some((l) => l.includes('relay said ‹secret› was wrong for ‹email›')), errs.some((l) => l.includes('bot ‹token› refused, x-api-key: ‹secret›, {"credential":"‹secret›"}')),
      errs.some((l) => l.includes('smtps://user:‹secret›@mail.example.org:465 failed from 198.51.100.0/24')), errs.includes('[video] 1 errors and warnings in the last day')])
  check('…asked before it was done: 409 REPORT_NOT_READY (or it was already done)', true, early.status === 409 ? early.json?.code === 'REPORT_NOT_READY' : early.status === 200)
  const [doctorJob] = await query(`insert into instance_jobs (lane, runner, kind, status, requested_by) values ('host', 'server', 'doctor', 'done', $1) returning id`, [C.id])
  jobs.push(doctorJob.id)
  check('GET /report/:id for another kind of job, and for an id that isn\'t one: 404', [404, 404], [(await http(C.cookie, 'GET', `/api/instance/host/report/${doctorJob.id}`)).status, (await http(C.cookie, 'GET', '/api/instance/host/report/..%2Fx')).status])

  // ------------------------------------------------------------ many at once: one in the lane, the rest refused
  fake.mode = 'hold'
  const presses = await Promise.all(Array.from({ length: 20 }, () => http(C.cookie, 'POST', '/api/instance/host/report', {})))
  const counts = presses.reduce((m, r) => ({ ...m, [`${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`]: (m[`${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`] ?? 0) + 1 }), {})
  for (const r of presses) if (r.json?.job?.id) jobs.push(r.json.job.id)
  check('20 presses at once: one report job, the other 19 refused (409 LANE_BUSY)', { '202': 1, '409 LANE_BUSY': 19 }, counts)
  await until(() => fake.held.length === 1)
  fake.mode = 'answer'
  for (const kv of fake.held.splice(0)) fake.finish(kv)
  const heldJob = presses.find((r) => r.status === 202)?.json?.job?.id
  check('…that one done once the machine answers', 'done', (await ended(C, heldJob))?.status)

  // ------------------------------------------------------------ refused by the helper (its own limit)
  fake.mode = 'refuse'
  const over = await http(C.cookie, 'POST', '/api/instance/host/report', {})
  jobs.push(over.json?.job?.id)
  const overJob = await ended(C, over.json.job.id)
  check('the helper refusing (over its limit): the job failed, saying why', ['failed', true], [overJob?.status, typeof overJob?.error === 'string' && overJob.error.length > 0])
  check('…GET /report/:id: 409 REPORT_FAILED, with those words', [409, 'REPORT_FAILED', overJob?.error], [(await http(C.cookie, 'GET', `/api/instance/host/report/${over.json.job.id}`)).status,
    (await http(C.cookie, 'GET', `/api/instance/host/report/${over.json.job.id}`)).json?.code, (await http(C.cookie, 'GET', `/api/instance/host/report/${over.json.job.id}`)).json?.message])
  fake.mode = 'answer'
} finally {
  clearInterval(ticker)
  if (emailRow) await restoreEmail(emailRow)
  for (const id of jobs.filter((j) => UUID.test(j ?? ''))) for (const ext of ['status', 'out']) rmSync(path.join(OUTBOX, `${id}.${ext}`), { force: true })
  rmSync(TAKEN, { recursive: true, force: true })
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  await query(`delete from instance_jobs where lane = 'host' and (id = any($1::uuid[]) or requested_by = any($2::text[]))`, [jobs.filter((j) => UUID.test(j ?? '')), users.map((u) => u.id)])
  for (const u of users) await deleteAccount(u)
}
await finish()
