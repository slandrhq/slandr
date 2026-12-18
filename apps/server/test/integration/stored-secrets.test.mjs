// 0.10.0, K1d: secrets kept in the database (the mail server's password, a proposed one's, a sign-in provider's client
// secret, Klipy's key, Twitch's secret, the push key, the sign-up check's provider secret (k4d), an outgoing webhook's signing secret, a Discord import's bot token)
// are taken out of what the server cleans for Instance admin: Health's Recent errors (the server's own errors), another
// service's log as the host helper read it, and a problem report's details. They were never in the environment, which
// is all the cleaning knew, so each showed in clear unless a pattern happened to catch it. Each is written straight to
// the database here, sealed as the server seals it, the way one saved on another node is, and the server restarted: it
// knows them from its start, before anything has used them.
// Needs a server of its own that comes back when it exits (a loop), with HELPER_DIR at HELPER_TEST_DIR on this machine
// and HEALTH_TEST_ENDPOINTS on. Writes to its Redis and database directly.
import path from 'node:path'
import { createCipheriv, hkdfSync, randomBytes, createDecipheriv } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { BASE, check, finish, cleanupLeftovers, signUp, deleteAccount, http, sleep, query, envVar, RESTART_CHANNEL } from './helpers.mjs'

const P = 'it-stsec'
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
const statusBefore = existsSync(path.join(OUTBOX, 'helper.status')) ? readFileSync(path.join(OUTBOX, 'helper.status'), 'utf8') : null
const errorsBefore = await redis.lrange('slandr:errors', 0, -1)
// Sealed and opened as lib/secrets.ts does (AES-256-GCM, a key from BETTER_AUTH_SECRET per purpose)
const key = (purpose) => Buffer.from(hkdfSync('sha256', envVar('BETTER_AUTH_SECRET'), 'slandr', purpose, 32))
const seal = (plain, purpose) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(purpose), iv); const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64') }
const open = (stored, purpose) => { try { const raw = Buffer.from(stored, 'base64'), d = createDecipheriv('aes-256-gcm', key(purpose), raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28)); return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8') } catch { return null } }
// (words as a person might choose them, with spaces, which no pattern takes for a token or an id: only knowing the value catches them)
// Seen: as it is, as it reads inside a JSON string (escaped), form-encoded (a space as +) or URL-encoded with its escapes
// in lower case (fix round 2)
const formOf = (v) => new URLSearchParams([['', v]]).toString().slice(1)
const lowerHex = (f) => f.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
const seen = (text, v) => !!text && [v, JSON.stringify(v).slice(1, -1), formOf(v), lowerHex(encodeURIComponent(v)), lowerHex(formOf(v))].some((f) => text.includes(f))
const word = (kind) => `${kind} correct horse ${randomBytes(2).readUInt16BE() + 1000}`
async function restart() {
  await redis.publish(RESTART_CHANNEL, 'stored-secrets suite')
  await until(async () => { try { await fetch(`${BASE}/health`); return false } catch { return true } }, 15_000)
  return until(async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }, 60_000)
}

const users = [], jobs = []
const [settingsBefore] = await query(`select smtp_password, klipy_key, twitch_client_secret, vapid_private_key, sign_up_check_secret from instance_settings where id = 1`)
const providerId = `it-stsec-${Date.now()}`
let proposalMade = false, serverId = null
try {
  const C = await signUp(P, 'cleo', 'Cleo Creator')
  users.push(C)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  const made = (await http(C.cookie, 'POST', '/api/servers', { name: 'Stored secrets' })).json
  serverId = made.server.id

  // ------------------------------------------------------------ one of each kind, sealed straight into the database
  await http(C.cookie, 'GET', '/api/push/key') // (the push key is made the first time it's needed: it's the instance's own, read, not replaced)
  const vapid = open((await query(`select vapid_private_key from instance_settings where id = 1`))[0].vapid_private_key ?? '', 'vapid-private-key')
  // (the mail server's with a quote, a backslash and a letter outside ASCII: it also shows escaped, in JSON, fix round 1)
  const S = { smtp: `smtp "quoted" back\\slash ñandú ${randomBytes(2).readUInt16BE() + 1000}`, proposed: word('proposed'), provider: word('oidc'), klipy: word('klipy'), twitch: word('twitch'), webhook: word('whsec'), discord: word('discord bot'), vapid, signUpCheck: word('hcaptcha') }
  await query(`update instance_settings set smtp_password = $1, klipy_key = $2, twitch_client_secret = $3, sign_up_check_secret = $4 where id = 1`, [seal(S.smtp, 'smtp-password'), seal(S.klipy, 'klipy-key'), seal(S.twitch, 'twitch-secret'), seal(S.signUpCheck, 'sign-up-check-secret')])
  if (!(await query(`select 1 from mail_server_proposals`)).length) {
    await query(`insert into mail_server_proposals (smtp_host, smtp_port, smtp_encryption, smtp_username, smtp_password, smtp_from, proposed_by_id) values ('mail.example.org', 587, 'starttls', 'slandr', $1, 'slandr@example.org', $2)`, [seal(S.proposed, 'smtp-password'), C.id])
    proposalMade = true
  } else delete S.proposed
  await query(`insert into sign_in_providers (id, kind, name, issuer, client_id, client_secret, enabled) values ($1, 'oidc', 'Stored', 'https://id.example.org', 'stored-client', $2, false)`, [providerId, seal(S.provider, 'sign-in-provider')])
  await query(`insert into outgoing_webhooks (server_id, name, url, secret, events, enabled) values ($1, 'Stored', 'https://hooks.example.org/in', $2, '{message.created}', false)`, [serverId, seal(S.webhook, 'outgoing-webhook')])
  await query(`insert into server_archives (kind, user_id, status, source, source_ref, source_secret, expires_at) values ('import', $1, 'uploaded', 'discord', '123456789012345678', $2, now() + interval '1 day')`, [C.id, seal(S.discord, 'discord-import')])
  if (!S.vapid) delete S.vapid
  const kinds = Object.keys(S)
  console.log(`  planted: ${kinds.join(', ')}`)
  check('the server comes back after the restart', true, await restart())
  const C2 = { ...C, cookie: (await http(null, 'POST', '/api/auth/sign-in/email', { email: C.email, password: 'password1234' })).setCookie.map((c) => c.split(';')[0]).join('; ') }
  const all = kinds.map((k) => S[k]).join(' ')

  // (a) the server's own error: a request that fails on purpose, carrying them all in a cookie of no name it knows
  const failing = await fetch(`${BASE}/api/instance/host/test-error`, { headers: { Origin: envVar('CLIENT_URL') ?? 'http://localhost:5173', Cookie: C2.cookie, Authorization: `Note ${all}` } })
  let line = null
  if (failing.status === 404) console.log('  SKIP  the server\'s own errors: HEALTH_TEST_ENDPOINTS is off on this server')
  else {
    await until(async () => { line = (await http(C2.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines?.find((l) => l.text.includes('a planted failure: authorization Note')); return !!line }, 5000)
    const shown = kinds.filter((k) => seen(line?.text, S[k]))
    console.log(`  Recent errors: ${line ? `${shown.length} of ${kinds.length} shown in clear${shown.length ? ` (${shown.join(', ')})` : ''}` : 'no line'}`)
    check('Health → Recent errors: a failed request carrying every stored secret shows none of them, each ‹secret›', [true, [], true], [!!line, shown, (line?.text.match(/‹secret›/g) ?? []).length >= kinds.length])
  }

  // (b) another service's log as the helper read it
  put('helper.status', `v=1\nhelper=1\nslandr=0.9.18\ntag=v0.9.18\nclean=yes\nregistry=ghcr.io/slandrhq\nby=systemd\nops=ping,doctor,logs,restart\nat=${Math.floor(Date.now() / 1000)}\n`)
  const asked = await http(C2.cookie, 'POST', '/api/instance/host/logs', { service: 'server', lines: 50 })
  const id = asked.json?.job?.id
  if (id) {
    jobs.push(id)
    // (each as it is, in a JSON log line, escaped, form-encoded and URL-encoded in lower case: fix round 2)
    put(`${id}.out`, kinds.flatMap((k) => [`2026-11-02T10:00:00.000Z ERROR something said ${S[k]} out loud`, `2026-11-02T10:00:01.000Z {"level":50,"msg":"auth failed","pass":${JSON.stringify(S[k])}}`,
      `2026-11-02T10:00:02.000Z WARN a form posted ${formOf(S[k])} back`, `2026-11-02T10:00:03.000Z WARN an address had ${lowerHex(encodeURIComponent(S[k]))} in it`]).join('\n') + '\n')
    put(`${id}.status`, `v=1\nstate=done\nop=logs\nservice=server\nlines=${kinds.length}\nat=${Math.floor(Date.now() / 1000)}\n`)
    let job = null
    await until(async () => { job = (await http(C2.cookie, 'GET', `/api/instance/jobs/${id}`)).json?.job; return job?.status === 'done' }, 8000)
    const lines = job?.result?.lines ?? []
    const shown = kinds.filter((k) => lines.some((l) => seen(l, S[k])))
    console.log(`  the helper's log: ${lines.length} lines, ${shown.length} of ${kinds.length} shown in clear${shown.length ? ` (${shown.join(', ')})` : ''}`)
    check('the host helper\'s log of a service: none of the stored secrets, as they are, JSON-escaped, form-encoded or URL-encoded in lower case, each line ‹secret›', [kinds.length * 4, [], true], [lines.length, shown, lines.every((l) => l.includes('‹secret›'))])
  } else check('the host helper\'s log was asked for', 202, asked.status)

  // (c) a problem report's details
  const details = (errors) => ({ version: '0.10.0', client: 'Firefox 145 on Linux', screen: { width: 1080, height: 1920, scale: 1 }, theme: 'dark', route: '/channels/@me', page: 'home', errors: errors.map((text) => ({ at: new Date().toISOString(), text })) })
  // (five errors at most, PROBLEM_ERRORS_MAX: the secrets on four lines, a few to a line (three, since k4d's ninth), and SMTP's)
  const per = Math.ceil(kinds.length / 4)
  const pairs = []; for (let i = 0; i < kinds.length; i += per) pairs.push(`Error: the server said ${kinds.slice(i, i + per).map((k) => S[k]).join(' and ')}`)
  pairs.push(`Error: {"smtp":${JSON.stringify(S.smtp)}}`)
  const report = await http(C2.cookie, 'POST', '/api/problem-reports', { words: 'Something broke', details: details(pairs), trail: [] })
  const [row] = await query(`select details from problem_reports where id = $1`, [report.json?.id])
  const reportText = (row?.details?.errors ?? []).map((e) => e.text).join('\n')
  const inReport = kinds.filter((k) => seen(reportText, S[k]))
  console.log(`  the problem report: ${report.status}, ${inReport.length} of ${kinds.length} kept in clear${inReport.length ? ` (${inReport.join(', ')})` : ''}`)
  check('a problem report\'s details: none of the stored secrets kept', [201, []], [report.status, inReport])
  if (report.json?.id) await query(`delete from problem_reports where id = $1`, [report.json.id])

  // Honest use: an ordinary line keeps its words, and a value under 8 characters is never taken out
  const plain = await http(C2.cookie, 'POST', '/api/problem-reports', { words: 'Plain', details: details(['The page said: Could not load the channel list. (short1)']), trail: [] })
  const [kept] = await query(`select details from problem_reports where id = $1`, [plain.json?.id])
  check('…an ordinary report\'s error is kept as written', 'The page said: Could not load the channel list. (short1)', kept?.details?.errors?.[0]?.text)
  if (plain.json?.id) await query(`delete from problem_reports where id = $1`, [plain.json.id])
} finally {
  await redis.del('slandr:errors')
  if (errorsBefore.length) await redis.rpush('slandr:errors', ...errorsBefore)
  redis.disconnect()
  if (statusBefore !== null) writeFileSync(path.join(OUTBOX, 'helper.status'), statusBefore, { mode: 0o644 })
  else rmSync(path.join(OUTBOX, 'helper.status'), { force: true })
  for (const id of jobs) for (const f of [`${id}.out`, `${id}.status`]) rmSync(path.join(OUTBOX, f), { force: true })
  // and the server's request it never took, or the next suite's fake helper answers it (CI 42924692476)
  for (const id of jobs) rmSync(path.join(DIR, 'inbox', `${id}.req`), { force: true })
  if (jobs.length) await query(`delete from instance_jobs where id = any($1::uuid[])`, [jobs])
  await query(`update instance_settings set smtp_password = $1, klipy_key = $2, twitch_client_secret = $3, sign_up_check_secret = $4 where id = 1`, [settingsBefore.smtp_password, settingsBefore.klipy_key, settingsBefore.twitch_client_secret, settingsBefore.sign_up_check_secret])
  if (proposalMade) await query(`delete from mail_server_proposals`)
  await query(`delete from sign_in_providers where id = $1`, [providerId])
  await query(`delete from server_archives where user_id = any($1::text[])`, [users.map((u) => u.id)])
  for (const u of users) {
    const again = await http(null, 'POST', '/api/auth/sign-in/email', { email: u.email, password: 'password1234' })
    const cookie = again.setCookie.map((c) => c.split(';')[0]).join('; ')
    if (serverId) await http(cookie, 'DELETE', `/api/servers/${serverId}`)
    await query(`update "user" set role = 'member' where id = $1`, [u.id])
    await deleteAccount({ ...u, cookie })
  }
}
await finish()
