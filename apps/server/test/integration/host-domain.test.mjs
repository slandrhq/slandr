// 0.9.18, a domain of your own (Instance admin → Health's Slandr here; lib/hostDomain.ts, routes/instanceHost,
// deploy/helper.sh's set-domain): while the instance is on the one-click image's temporary address (<ip>.sslip.io, Caddy
// serving it), the Creator alone, having proved it's them in the last 5 minutes, may move it to a domain whose DNS
// points at the machine. Who may (an Admin, a member and nobody signed in may not); the password asked for first; names
// refused before anything is asked (an IP address, sslip.io and nip.io, special-use names, a trailing dot); the DNS
// check from the server (its A records against this machine, turn.<domain>'s when TURN is on); the request exactly the
// helper's format with domain=; its steps mirrored; each end: moved, refused for its DNS (with what was found), gone back
// by itself, stuck; one at a time; the audit entries (requested, then changed or failed, from and to) and the Creators
// emailed at the start and the end; the limit (five a day). (Off the temporary address the routes answer 409
// ALREADY_SET: against a server that isn't on one, CI's shared server or the dev server, that's checked and the rest skipped.) The helper is played by a fake that speaks its protocol (the real one:
// deploy/test/helper.test.sh, and the drill on a droplet from the one-click image).
// Needs a server of its own: HELPER_DIR at HELPER_TEST_DIR on this machine, DOMAIN=203-0-113-7.sslip.io and
// COMPOSE_PROFILES with caddy (the temporary address), DOMAIN_TEST_SUFFIX=nip.io (names that resolve anywhere, for the
// DNS checks), RATE_LIMITS on for the limit, and Mailpit. Not against the dev server.
import path from 'node:path'
import { createHmac, hkdfSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, confirm, notConfirmed,
  envVar, takeOverEmail, restoreEmail, emailOn, inbox } from './helpers.mjs'

const P = 'it-dom'
const DIR = process.env.HELPER_TEST_DIR
const IP = '203.0.113.7', TEMP = '203-0-113-7.sslip.io'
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
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const INBOX = path.join(DIR, 'inbox'), OUTBOX = path.join(DIR, 'outbox'), TAKEN = path.join(DIR, 'taken-by-domain-test')
mkdirSync(TAKEN, { recursive: true })
const KEY = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET')), Buffer.alloc(0), Buffer.from('slandr host helper'), 32))
const users = [], sockets = [], jobs = []
const until = async (test, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await test()) return true; await sleep(100) } return false }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const now = () => Math.floor(Date.now() / 1000)
// Names under nip.io resolve to the address in them, anywhere: one pointing here, one elsewhere
const HERE = '203-0-113-7.nip.io', ELSEWHERE = '198-51-100-9.nip.io'

// ---------------------------------------------------------------- the fake helper
const put = (name, text) => { const tmp = path.join(OUTBOX, `.${name}.tmp`); writeFileSync(tmp, text, { mode: 0o644 }); renameSync(tmp, path.join(OUTBOX, name)) }
const answer = (id, fields) => put(`${id}.status`, `v=1\n${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n')}\nat=${now()}\n`)
const helperStatus = (ops = 'ping,doctor,logs,restart,check-release,update,set-domain') =>
  put('helper.status', `v=1\nhelper=3\nslandr=0.9.18\ntag=\nclean=no\nregistry=ghcr.io/slandrhq\nby=systemd\nops=${ops}\nat=${now()}\n`)
const fake = {
  // How a set-domain ends: changed | warning (changed, the old address not forwarding yet) | dns | rolled-back | stuck |
  // error (failed, saying only that the helper ran into one, as take() does) | hold (says it's at its first step, and waits)
  end: 'changed',
  seen: [], held: [],
  read(file) {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    const last = lines.pop()
    const kv = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    const body = lines.slice(0, -1).map((l) => `${l}\n`).join('')
    return { text, last, keys: lines.map((l) => l.slice(0, l.indexOf('='))), kv, signed: createHmac('sha256', KEY).update(body).digest('hex') === kv.mac }
  },
  tick() {
    for (const name of readdirSync(INBOX)) {
      if (name.startsWith('.') || !name.endsWith('.req')) continue
      const req = this.read(path.join(INBOX, name))
      try { renameSync(path.join(INBOX, name), path.join(TAKEN, name)) } catch { continue }
      this.seen.push(req)
      const { id, op } = req.kv
      if (op === 'ping') { helperStatus(); answer(id, { state: 'done', op }) } else if (op === 'set-domain') {
        const to = req.kv.domain
        answer(id, { state: 'running', op, step: 'dns', step_n: 1, steps: 4, from: TEMP, to })
        if (this.end === 'hold') { this.held.push(req); continue }
        void this.run(req)
      } else answer(id, { state: 'done', op })
    }
  },
  async run(req, end = this.end) {
    const { id, domain: to } = req.kv
    const base = { op: 'set-domain', from: TEMP, to }
    if (end === 'dns') { answer(id, { state: 'refused', reason: 'dns', name: to, found: '198.51.100.9', want: IP, ...base }); return }
    for (const [n, step] of ['settings', 'restart', 'https'].entries()) { answer(id, { state: 'running', step, step_n: n + 2, steps: 4, ...base }); await sleep(300) }
    if (end === 'changed') answer(id, { state: 'done', outcome: 'changed', turn: 'false', ...base })
    else if (end === 'warning') answer(id, { state: 'done', outcome: 'changed', turn: 'false', warning: 'The old address doesn\'t forward yet: Caddy didn\'t start again to forward it. On the machine: deploy/slandr restart caddy', ...base })
    else if (end === 'error') answer(id, { state: 'failed', message: 'The helper ran into an error. deploy/slandr helper status on the machine shows its log.' })
    else {
      put(`${id}.out`, `Container slandr-caddy-1 Recreated\ncaddy obtaining certificate for ${to} failed, POSTGRES_PASSWORD=${envVar('BETTER_AUTH_SECRET')} in ada@example.com\n`)
      answer(id, end === 'rolled-back'
        ? { state: 'failed', outcome: 'rolled-back', message: `https://${to} didn't answer within 5 minutes (Caddy couldn't get its certificate: ports 80 and 443 must reach this machine from the internet), so Slandr went back to https://${TEMP}. Nothing else changed.`, ...base }
        : { state: 'failed', outcome: 'stuck', backup: `domain-${id}.env`, message: `https://${to} didn't answer, and going back to https://${TEMP} didn't either. On the machine: deploy/slandr doctor.`, ...base })
    }
  },
}
const ticker = setInterval(() => { try { fake.tick() } catch (err) { console.log('  (the fake helper:', err.message, ')') } }, 100)
const inboxNames = () => readdirSync(INBOX).filter((n) => !n.startsWith('.'))
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const readJob = async (u, id) => (await http(u.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job
const ended = async (u, id, ms = 10_000) => { let job; await until(async () => { job = await readJob(u, id); return job && !['queued', 'running'].includes(job.status) }, ms); return job }
const view = async (u) => (await http(u?.cookie ?? null, 'GET', '/api/instance/host/domain'))
const move = (u, domain) => http(u?.cookie ?? null, 'POST', '/api/instance/host/domain', { domain })
const audits = async (action) => (await query(`select details from audit_log where action = $1 and created_at > now() - interval '1 hour' order by created_at`, [action])).map((r) => r.details)
// Five moves a day: the ones this suite makes past that (each a fresh start) don't count against it
const fresh = async (u) => { await confirm(u); await redis.del(`limit:hostDomain:${u.id}`) }
const mailFor = async (u, re, count = 1) => { let m = []; await until(async () => { m = (await inbox(u.email)).filter((x) => re.test(x.subject)); return m.length >= count }, 8000); return m }

let emailRow = null
const OFF_TEMPORARY = Symbol('not on a temporary address')
try {
  // ------------------------------------------------------------ who; the helper, able to move
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(C, A, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  const heard = []
  const s = await connect(C); sockets.push(s); s.on('job:updated', (p) => p.job.kind === 'set-domain' && heard.push(`${p.job.status}:${p.job.progress?.step ?? ''}`))
  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  await redis.del(`limit:hostDomain:${C.id}`, `limit:hostDomainCheck:${C.id}`)

  helperStatus('ping,doctor,logs,restart,check-release,update')
  const v0 = await view(C)
  // A server that isn't on a temporary address (CI's shared one, the dev server) only says the move isn't for it
  if (v0.status === 200 && !v0.json?.temporary) {
    await confirm(C)
    const elsewhere = 'chat.example-community.com'
    const [c, m] = [await http(C.cookie, 'POST', '/api/instance/host/domain/check', { domain: elsewhere }), await move(C, elsewhere)]
    check('off the temporary address: checking or moving answers 409 ALREADY_SET, nothing asked', [409, 'ALREADY_SET', 409, 'ALREADY_SET', 0],
      [c.status, c.json?.code, m.status, m.json?.code, inboxNames().length])
    console.log('  SKIP  the move itself: this server isn\'t on a temporary address (it needs DOMAIN=203-0-113-7.sslip.io, COMPOSE_PROFILES with caddy and DOMAIN_TEST_SUFFIX=nip.io; see the top of this file)')
    throw OFF_TEMPORARY
  }
  check('the view: on the temporary address, its IP, the helper there but too old to move (no set-domain)', [200, true, `https://${TEMP}`, IP, 'installed', false],
    [v0.status, v0.json?.temporary, v0.json?.address, v0.json?.ip, v0.json?.helper, v0.json?.canChange])
  helperStatus()
  check('…a helper with set-domain: it can', true, (await view(C)).json?.canChange)
  check('an Admin, a member and nobody signed in can\'t see it', [403, 403, 401], [(await view(A)).status, (await view(U)).status, (await view(null)).status])

  // ------------------------------------------------------------ the DNS check, from the server
  const chk = (u, domain) => http(u?.cookie ?? null, 'POST', '/api/instance/host/domain/check', { domain })
  const c1 = await chk(C, HERE)
  check('checking a name that points here: ok, its A record this machine\'s', [200, true, [IP], IP], [c1.status, c1.json?.ok, c1.json?.names?.[0]?.found, c1.json?.ip])
  const c2 = await chk(C, ELSEWHERE)
  check('…one that points elsewhere: not ok, saying where it points', [200, false, ['198.51.100.9']], [c2.status, c2.json?.ok, c2.json?.names?.[0]?.found])
  const c3 = await chk(C, `HTTPS://${HERE.toUpperCase()}/path`)
  check('…typed with https:// and capitals and a path: read as the name', [200, HERE], [c3.status, c3.json?.domain])
  const refusedNames = await Promise.all(['203.0.113.7', TEMP, 'chat.sslip.io', 'chat.local', 'example', 'chat.example.com.', '-chat.example.com', `${'a'.repeat(95)}.com`].map((d) => chk(C, d)))
  check('…an IP address, the temporary address, sslip.io, a special-use name, one label, a trailing dot, a leading hyphen, too long: 400, saying why',
    [[400, 400, 400, 400, 400, 400, 400, 400], true], [refusedNames.map((r) => r.status), refusedNames.every((r) => (r.json?.message ?? '').length > 10)])
  check('…an Admin can\'t check', 403, (await chk(A, HERE)).status)

  // ------------------------------------------------------------ the move: who, the confirm, what it refuses
  check('an Admin, a member and nobody signed in can\'t move it', [403, 403, 401], [(await move(A, HERE)).status, (await move(U, HERE)).status, (await move(null, HERE)).status])
  await notConfirmed(C)
  check('the view tells the page what the move will ask for (the password, no 2FA)', { hasPassword: true, twoFactor: false }, (await view(C)).json?.confirm)
  const unconfirmed = await move(C, HERE)
  check('without proving it\'s you: 403 CONFIRM_FIRST, nothing asked', [403, 'CONFIRM_FIRST', 0], [unconfirmed.status, unconfirmed.json?.code, inboxNames().length])
  await confirm(C)
  const badMoves = await Promise.all(['1.2.3.4', 'chat.nip.io.', 'x.localhost', TEMP].map((d) => move(C, d)))
  check('a name it won\'t move to: 400 BAD_DOMAIN, nothing asked', [[400, 400, 400, 400], 0], [badMoves.map((r) => r.status), inboxNames().length])

  // ------------------------------------------------------------ moved
  await fresh(C)
  const seenBefore = fake.seen.length
  const auditsBefore = { req: (await audits('host.domain.requested')).length, changed: (await audits('host.domain.changed')).length }
  const m1 = await move(C, HERE)
  jobs.push(m1.json?.job?.id)
  check('the move: 202, a job of the host lane\'s (set-domain)', [202, 'host', 'set-domain'], [m1.status, m1.json?.job?.lane, m1.json?.job?.kind])
  check('…the request exactly the helper\'s format, signed: v, id, op, domain, by, expires, mac', true,
    await until(() => fake.seen.slice(seenBefore).some((r) => r.kv.op === 'set-domain' && r.signed && r.kv.domain === HERE && r.kv.by === C.id && r.kv.id === m1.json.job.id
      && JSON.stringify(r.keys) === JSON.stringify(['v', 'id', 'op', 'domain', 'by', 'expires', 'mac']))))
  const done1 = await ended(C, m1.json.job.id)
  check('…its steps followed, then done: moved, from the temporary address to the name', ['done', 'changed', TEMP, HERE], [done1?.status, done1?.result?.outcome, done1?.result?.from, done1?.result?.to])
  check('…heard over the socket as it went (the restart and certificate steps among them)', true, heard.includes('running:restart') && heard.includes('running:https') && heard.includes('done:https'))
  const a1 = await audits('host.domain.requested'), a2 = await audits('host.domain.changed')
  check('…in the audit log as asked for, then as changed, each from and to', [auditsBefore.req + 1, auditsBefore.changed + 1, TEMP, HERE, TEMP, HERE],
    [a1.length, a2.length, a1.at(-1)?.from, a1.at(-1)?.to, a2.at(-1)?.from, a2.at(-1)?.to])
  check('…the Creators emailed as it started and when it ended', [true, true],
    [(await mailFor(C, new RegExp(`a move to ${HERE.replace(/\./g, '\\.')} was asked for`))).length >= 1, (await mailFor(C, new RegExp(`moved to ${HERE.replace(/\./g, '\\.')}`))).length >= 1])
  check('…and the view shows the change it made (the page sends the Creator there)', [m1.json.job.id, 'done'], [(await view(C)).json?.job?.id, (await view(C)).json?.job?.status])

  // ------------------------------------------------------------ the other ends
  await fresh(C)
  fake.end = 'dns'
  const m2 = await move(C, ELSEWHERE); jobs.push(m2.json?.job?.id)
  const done2 = await ended(C, m2.json.job.id)
  check('its DNS not pointing here, as the helper finds it: failed, nothing changed, the name, what it found and this machine\'s address',
    ['failed', 'unchanged', 'dns', ELSEWHERE, ['198.51.100.9'], IP, true],
    [done2?.status, done2?.result?.outcome, done2?.result?.refused, done2?.result?.dns?.name, done2?.result?.dns?.found, done2?.result?.dns?.want, /points to 198\.51\.100\.9, not this machine \(203\.0\.113\.7\)/.test(done2?.error ?? '')])
  await fresh(C)
  fake.end = 'rolled-back'
  const failedBefore = (await audits('host.domain.failed')).length
  const m3 = await move(C, HERE); jobs.push(m3.json?.job?.id)
  const done3 = await ended(C, m3.json.job.id)
  check('the new address not answering: failed, gone back by itself, saying why, its log cleaned of secrets and emails',
    ['failed', 'rolled-back', true, false, false, true],
    [done3?.status, done3?.result?.outcome, /went back to https:\/\/203-0-113-7\.sslip\.io/.test(done3?.error ?? ''), JSON.stringify(done3?.result?.lines ?? []).includes(envVar('BETTER_AUTH_SECRET')),
      JSON.stringify(done3?.result?.lines ?? []).includes('ada@example.com'), (done3?.result?.lines ?? []).length > 0])
  await until(async () => (await audits('host.domain.failed')).length > failedBefore)
  check('…in the audit log as failed, and the Creators told it went back', [failedBefore + 1, 'rolled-back', true],
    [(await audits('host.domain.failed')).length, (await audits('host.domain.failed')).at(-1)?.outcome, (await mailFor(C, /the move to .* went back to/)).length >= 1])
  await fresh(C)
  fake.end = 'stuck'
  const m4 = await move(C, HERE); jobs.push(m4.json?.job?.id)
  const done4 = await ended(C, m4.json.job.id)
  check('…and neither answering: failed, stuck, pointing at the machine, with the copy of the settings before', ['failed', 'stuck', true, `domain-${m4.json.job.id}.env`],
    [done4?.status, done4?.result?.outcome, /deploy\/slandr doctor/.test(done4?.error ?? ''), done4?.result?.backup])
  const stuckMail = (await mailFor(C, /the move to .* is stuck/))[0]
  check('…emailed as stuck, with both addresses to try and the commands that put the settings before back', [true, true],
    [!!stuckMail && stuckMail.text.includes(`https://${HERE}`) && stuckMail.text.includes(`https://${TEMP}`),
      !!stuckMail && stuckMail.text.includes(`cp deploy/helper/state/domain-${m4.json.job.id}.env deploy/.env && deploy/update.sh --no-pull`)])
  // A failure the helper didn't describe (an error it ran into partway): unknown, never "nothing changed"
  await fresh(C)
  fake.end = 'error'
  const failedBefore6 = (await audits('host.domain.failed')).length
  const m6 = await move(C, HERE); jobs.push(m6.json?.job?.id)
  const done6 = await ended(C, m6.json.job.id)
  // (the job reads as ended before its audit line is written: wait for this move's, as CI's slower runner needs; main's run 45001031331 read m4's "stuck")
  await until(async () => (await audits('host.domain.failed')).length > failedBefore6)
  check('a move ending failed without saying how (the helper ran into an error past its DNS check): unknown, not unchanged, with the copy of the settings before',
    ['failed', 'unknown', `domain-${m6.json.job.id}.env`, 'unknown'],
    [done6?.status, done6?.result?.outcome, done6?.result?.backup, (await audits('host.domain.failed')).at(-1)?.outcome])
  check('…emailed as cut off, with the commands', true, (await mailFor(C, /the move to .* was cut off/)).some((m) => m.text.includes(`domain-${m6.json.job.id}.env`)))
  // Moved, but the old address not forwarding yet: done, with the warning, on the page and in the email
  await fresh(C)
  fake.end = 'warning'
  const m7 = await move(C, HERE); jobs.push(m7.json?.job?.id)
  const done7 = await ended(C, m7.json.job.id)
  check('moved, with the old address not forwarding yet: done (changed), the warning in its result', ['done', 'changed', true],
    [done7?.status, done7?.result?.outcome, /doesn’t forward yet|doesn't forward yet/.test(done7?.result?.warning ?? '')])
  const movedMail = (await mailFor(C, new RegExp(`moved to ${HERE.replace(/\./g, '\\.')}`), 2))[0]
  check('…emailed with the warning, and what doesn\'t come along (passkeys, notifications, the desktop app)', [true, true, true, true],
    [/forward yet/.test(movedMail?.text ?? ''), /Passkeys made at the old address/.test(movedMail?.text ?? ''), /Notifications/.test(movedMail?.text ?? ''), /desktop app/.test(movedMail?.text ?? '')])

  // ------------------------------------------------------------ one at a time, and the limit
  await fresh(C)
  fake.end = 'hold'
  const m5 = await move(C, HERE); jobs.push(m5.json?.job?.id)
  await until(() => fake.held.length > 0)
  const second = await move(C, HERE)
  check('a second move while one runs: 409 LANE_BUSY, nothing more asked', [409, 'LANE_BUSY', 1], [second.status, second.json?.code, fake.held.length])
  check('…and the view says it\'s moving (its job, open, at its first step)', true, await until(async () => { const j = (await view(C)).json?.job; return j?.status === 'running' && j?.progress?.step === 'dns' }))
  await fake.run(fake.held[0], 'changed')
  await ended(C, m5.json.job.id)
  if (envVar('RATE_LIMITS') === 'on') {
    await redis.set(`limit:hostDomain:${C.id}`, 5, 'EX', 3600)
    await confirm(C)
    const limited = await move(C, HERE)
    check('the sixth move in a day: 429, nothing asked', [429, 0], [limited.status, inboxNames().length])
    await redis.del(`limit:hostDomain:${C.id}`)
  } else {
    console.log('SKIP  the limit (this server runs with RATE_LIMITS off)')
  }
} catch (err) {
  if (err !== OFF_TEMPORARY) throw err
} finally {
  clearInterval(ticker)
  for (const s of sockets) s.disconnect()
  if (emailRow) await restoreEmail(emailRow)
  for (const name of inboxNames()) unlinkSync(path.join(INBOX, name))
  for (const r of fake.seen) for (const ext of ['status', 'out']) rmSync(path.join(OUTBOX, `${r.kv.id}.${ext}`), { force: true })
  rmSync(TAKEN, { recursive: true, force: true })
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  await query(`delete from instance_jobs where lane = 'host' and (id = any($1::uuid[]) or requested_by = any($2::text[]))`, [jobs.filter((j) => UUID.test(j ?? '')), users.map((u) => u.id)])
  redis.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
