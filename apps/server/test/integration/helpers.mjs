// Shared helpers for the integration tests. They run against the dev server
// (pnpm dev:server) and the local Postgres/Redis from .env. Every suite
// creates its own users and servers through the API and deletes them at the
// end; a suite interrupted halfway is cleaned up on its next run.
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createDeflateRaw } from 'node:zlib'

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
export const BASE = process.env.API_URL ?? 'http://localhost:3000'
// The instance's own address (the server's CLIENT_URL): the Origin it trusts, where its links and sign-in flows lead
export const ORIGIN = process.env.CLIENT_URL ?? 'http://localhost:5173'
export const PASSWORD = 'password1234'
export const T = Date.now()

// Settings from the environment (CI), else the repo's .env (development).
const env = existsSync(`${REPO}/.env`) ? readFileSync(`${REPO}/.env`, 'utf8') : ''
export const envVar = (name) => process.env[name] ?? env.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim()
/** The start of an instance's pub/sub channels (config.ts's REDIS_PREFIX, 0.9.21): slandr:<database>: unless set. */
export function redisPrefix(url = envVar('REDIS_URL') ?? 'redis://localhost:6379', prefix = envVar('REDIS_PREFIX')) {
  if (prefix?.trim()) return prefix.trim()
  let n = 0
  try {
    const u = new URL(url), socket = /^(redis\+socket|unix):$/.test(u.protocol)
    const raw = socket || /^rediss?:$/.test(u.protocol) ? ((socket ? '' : u.pathname.split('/').filter(Boolean)[0]) || u.searchParams.get('db') || '0') : '0'
    n = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0
  } catch {}
  return `slandr:${n}:`
}
/** The channel that restarts the API under test (lib/restart.ts) */
export const RESTART_CHANNEL = `${redisPrefix()}restart`

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const pg = createRequire(`${REPO}/apps/server/package.json`)('pg')
const { Client } = pg
// The timestamp columns hold UTC with no zone (as the server writes them):
// send and read Dates as UTC whatever this machine's time zone is.
pg.defaults.parseInputDatesAsUTC = true
pg.types.setTypeParser(1114, (value) => new Date(`${value.replace(' ', 'T')}Z`))
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')

// Read-only checks, plus fixtures the API can't make: an already expired
// invite, and invites from the Creator (whose password the tests don't
// have). Membership and messages always go through the API.
export const db = new Client({ connectionString: envVar('DATABASE_URL') })
await db.connect()
export const query = async (sql, params = []) => (await db.query(sql, params)).rows

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- results
let pass = 0, fail = 0
/**
 * One of the two roles every server is seeded with (0.9.21), found by its mark rather than its name, so a lookup
 * survives a rename: 'provost' (the Ministrator until 0.9.21) or 'proctor' (the Moderator). `roles` as
 * GET /api/servers/:serverId/roles lists them.
 */
export const seededRole = (roles, kind) => roles.find((r) => r.seeded === kind)

export function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
/**
 * A gap the code has today, measured (0.10.0 E1, the encryption harness). `today` is what the run measured when the gap
 * was recorded, `later` what the fix will make true, `actual` what happens in this run:
 *   actual is today's       → KNOWN GAP, printed with its finding's id; doesn't fail, so a run lists today's gaps
 *   actual is later's        → FAIL: the gap closed; the slice that closed it turns this known() into a check()
 *   actual is anything else  → FAIL: the result changed (a fix shaped otherwise, or a new break); look, then make it a
 *                              check() or record the new today
 * So a gap can't close, or change, without a run saying so. `seen: false` says the attack didn't reach its gap this run
 * (a timing lead): printed as such, neither passing nor failing.
 */
let gaps = 0
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export function known(id, name, { today, later, seen = true }, actual) {
  if (!seen) {
    console.log(`KNOWN GAP ${id}  ${name}  not seen this run (the attack didn't reach it); today ${JSON.stringify(today)}`)
    gaps++
    return
  }
  if (same(actual, today)) {
    console.log(`KNOWN GAP ${id}  ${name}  today ${JSON.stringify(actual)}, after the fix ${JSON.stringify(later)}`)
    gaps++
    return
  }
  if (same(actual, later)) console.log(`FAIL  KNOWN GAP ${id} now holds: ${name} (${JSON.stringify(actual)}; turn this known() into a check())`)
  else console.log(`FAIL  KNOWN GAP ${id} changed: ${name}: today was ${JSON.stringify(today)}, this run ${JSON.stringify(actual)} (the fix ${JSON.stringify(later)}): look, then make it a check() or record the new today`)
  fail++
}
export async function finish() {
  await db.end()
  console.log(`---\n${pass} passed, ${fail} failed${gaps ? ` (${gaps} known gaps)` : ''}`)
  process.exit(fail ? 1 : 0)
}

// ---------------------------------------------------------------- HTTP
// (`headers`: more of them, such as the sign-up check's answer, below)
export async function http(cookie, method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Origin: ORIGIN,
      // English, as the suites read it (0.9.20): once the server's words are translated, a message checked here stays the one written
      'Accept-Language': 'en',
      ...(cookie && { Cookie: cookie }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json, setCookie: res.headers.getSetCookie() }
}
export const cookieOf = (res) => res.setCookie.map((c) => c.split(';')[0]).join('; ')

// A browser's cookie jar: keeps what the server sets, drops what it clears.
export function jar(start = '') {
  const cookies = new Map(start.split('; ').filter(Boolean).map((c) => c.split(/=(.*)/s).slice(0, 2)))
  return {
    take(res) {
      for (const raw of res.setCookie) {
        const [pair, ...attrs] = raw.split(';')
        const [name, value] = pair.split(/=(.*)/s)
        if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) cookies.delete(name)
        else cookies.set(name, value)
      }
      return res
    },
    get header() { return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    has: (part) => [...cookies.keys()].some((k) => k.includes(part)),
  }
}

// ---------------------------------------------------------------- the sign-up check (0.10.0, K4)
// The instance's challenge (GET /api/sign-up-check/challenge, lib/signUpCheck.ts) solved here, as the app's worker does:
// the number from 0 up whose SHA-256 after the salt is the challenge. Native, so far faster than any phone.
export const CHECK_HEADER = 'X-Slandr-Check'
export function solveCheck(c) {
  for (let n = 0; n <= c.maxnumber; n++) {
    if (createHash('sha256').update(c.salt + n).digest('hex') === c.challenge) {
      return Buffer.from(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature })).toString('base64')
    }
  }
  throw new Error('the sign-up check: no number in its range answers it')
}
/** The challenge for a purpose ('sign-up' or 'reset'), or null while the instance asks no check (404) */
export async function checkChallenge(purpose = 'sign-up', headers = {}) {
  const res = await fetch(`${BASE}/api/sign-up-check/challenge?for=${purpose}`, { headers: { Origin: ORIGIN, ...headers } })
  if (res.status === 404) return null
  if (res.status !== 200) throw new Error(`the sign-up check's challenge: ${res.status}`)
  return res.json()
}
/** The headers that answer the check for a purpose: { 'X-Slandr-Check': … }, or none while the instance asks none */
export async function checkAnswer(purpose = 'sign-up', headers = {}) {
  const c = await checkChallenge(purpose, headers)
  return c ? { [CHECK_HEADER]: solveCheck(c) } : {}
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
export const randomCode = () => {
  const c = Array.from({ length: 10 }, () => BASE32[Math.floor(Math.random() * 32)]).join('')
  return `${c.slice(0, 5)}-${c.slice(5)}`
}

/**
 * An invite made straight in the database, from the instance's Creator.
 * Instance invite unless serverId is given. Expires in 10 minutes so an
 * interrupted run leaves nothing usable behind.
 */
export async function fixtureInvite({ serverId = null, maxUses = 1, expiresAt = new Date(Date.now() + 600_000), grantsHost = false, forGroup = false } = {}) {
  const [creator] = await query(`select id from "user" where role = 'creator' order by created_at limit 1`)
  if (!creator) throw new Error('no Creator on this instance: finish first-run setup first')
  // (forGroup, 0.10.0 k4c: a group invite, which lifts a sign-up address's hourly count; an Admin's ticks it on Access)
  const [invite] = await query(
    `insert into invites (code, server_id, created_by_id, max_uses, expires_at, grants_host, for_group) values ($1, $2, $3, $4, $5, $6, $7) returning id, code`,
    [randomCode(), serverId, creator.id, maxUses, expiresAt, grantsHost, forGroup]
  )
  return invite
}
export const deleteInvite = (id) => query(`delete from invites where id = $1`, [id])

// Test accounts are <prefix>-<tag>-<run>@test.local, so each suite can find
// its own leftovers. Registration is invite-only, so each one signs up with
// its own single-use instance invite. They're Hosts with room for plenty of
// servers, since suites create several; pass { host: false } for a User.
// The one-time pointer at Home (0.7.0) is marked seen, so it doesn't cover
// what suites click; pass { tips: true } to keep it.
// RUN_TAG: run.mjs gives each job it runs beside others a tag (its engine and part, or "api"), which goes
// into its accounts' addresses after the prefix, so a job's cleanup takes only its own leftovers and never
// the accounts of the same suite's other engines, or of a suite whose prefix starts the same.
const RUN = process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''
export async function signUp(prefix, tag, name = `${prefix} ${tag}`, { host = true, tips = false } = {}) {
  const email = `${prefix}-${RUN}${tag}-${T}@test.local`
  // (a group invite, 0.10.0 k4c: with named limits on, a suite makes more accounts from its one address than the 10 an
  // hour an ordinary invite allows, as an Admin signing up a group would)
  const invite = await fixtureInvite({ grantsHost: host, forGroup: true })
  // Accepting About <instance> (0.7.2) is needed once it's written; harmless before.
  // (the sign-up check answered when the instance asks it, 0.10.0 K4)
  const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name, inviteCode: invite.code, acceptAbout: true }, await checkAnswer('sign-up'))
  await deleteInvite(invite.id)
  if (res.status !== 200) throw new Error(`sign-up ${email}: ${res.status} ${JSON.stringify(res.json)}`)
  if (host) await query(`update "user" set server_slots = 25 where id = $1`, [res.json.user.id])
  if (!tips) await query(`update "user" set tips_seen = 'home' where id = $1`, [res.json.user.id])
  return { id: res.json.user.id, email, name, cookie: cookieOf(res) }
}
export async function signIn(email) {
  const res = await http(null, 'POST', '/api/auth/sign-in/email', { email, password: PASSWORD })
  return { id: res.json?.user?.id, email, cookie: cookieOf(res), status: res.status }
}
// Test accounts leave nothing in the dev instance's audit log either.
export const deleteAccount = async (user) => {
  if (user.id) await query(`delete from audit_log where actor_id = $1 or target_user_id = $1`, [user.id])
  return http(user.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })
}

/** Delete accounts (and the servers they own) left by an interrupted run. */
export async function cleanupLeftovers(prefix) {
  const mine = `${prefix}-${RUN}%@test.local`
  const rows = await query(`select email from "user" where email like $1`, [mine])
  // An account left with 2FA on would stop at the code step.
  await query(`delete from two_factor where user_id in (select id from "user" where email like $1)`, [mine])
  await query(`update "user" set two_factor_enabled = false where email like $1`, [mine])
  for (const { email } of rows) {
    const u = await signIn(email)
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    const res = await deleteAccount(u)
    console.log(`(removed leftover ${email}: ${res.status})`)
  }
}

/** Owner creates an invite, each user accepts it. */
export async function joinByInvite(owner, serverId, ...users) {
  const code = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  const results = []
  for (const u of users) results.push(await http(u.cookie, 'POST', `/api/invites/${code}/accept`))
  return results
}

// ---------------------------------------------------------------- sockets
export function connect(user) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, {
      extraHeaders: { Cookie: user.cookie, Origin: ORIGIN },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    })
    s.received = { messages: [], typing: [], presence: [] }
    s.on('message:new', (m) => s.received.messages.push(m))
    s.on('typing:update', (t) => s.received.typing.push(t))
    s.on('presence:update', (p) => s.received.presence.push(p))
    s.on('connect', () => resolve(s))
    s.on('connect_error', reject)
  })
}
/**
 * Everything a socket hears, in order, as [event, payload] (0.10.0, K3): `socket.heard`. For the suites that ask what
 * reached a connection that shouldn't have heard it, not only the few events `connect` keeps.
 */
export function listenAll(socket) {
  socket.heard = []
  socket.onAny((event, payload) => socket.heard.push([event, payload]))
  return socket
}
export const emit = (socket, event, data) =>
  socket.timeout(3000).emitWithAck(event, data).catch((e) => ({ timeout: e.message }))

// ---------------------------------------------------------------- email
// Mailpit (docker compose --profile dev up -d mailpit) catches everything the
// server sends: SMTP on 1025, API on 8025.
export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025'
// (a lane's own Mailpit: MAILPIT_URL and MAILPIT_SMTP_PORT, 0.10.0 E2)
export const MAILPIT_SMTP = { host: 'localhost', port: Number(process.env.MAILPIT_SMTP_PORT ?? 1025), encryption: 'none', username: '', password: '' }

/** Mail delivered to an address, newest first (subject, text, html): all of it (Mailpit's search gives 50 unless asked for more). */
export async function inbox(address) {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}&limit=1000`)
  const { messages = [] } = await res.json()
  return Promise.all(messages.map(async (m) => {
    const full = await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()
    return { subject: full.Subject, text: full.Text, html: full.HTML, to: full.To.map((t) => t.Address) }
  }))
}

/** Wait for mail to arrive at an address (count beyond what was there). */
export async function waitForMail(address, count = 1, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const mail = await inbox(address)
    if (mail.length >= count) return mail
    await sleep(150)
  }
  return inbox(address)
}

// Confirmation links too: turning email off sets them to Off
const EMAIL_COLUMNS = ['smtp_host', 'smtp_port', 'smtp_encryption', 'smtp_username', 'smtp_password', 'smtp_from', 'email_enabled', 'email_last_test_at', 'email_verification']

/**
 * Tests change the instance's email settings. Refuse to touch a real mail
 * setup; otherwise remember the current settings so restoreEmail() puts them back.
 */
// A proposed mail server waiting for the Creator (0.9.13), when the table is there.
const proposalsTable = async () => (await query(`select to_regclass('mail_server_proposals') as t`))[0].t !== null
export async function takeOverEmail() {
  const [row] = await query(`select ${EMAIL_COLUMNS.join(', ')} from instance_settings where id = 1`)
  const real = row.email_enabled && !(['localhost', '127.0.0.1'].includes(row.smtp_host) && [1025, MAILPIT_SMTP.port].includes(row.smtp_port))
  if (real) throw new Error(`this instance sends real email through ${row.smtp_host}; not running the email tests against it`)
  // Someone's own proposal is theirs: a run never replaces or deletes it.
  if (await proposalsTable()) {
    const [waiting] = await query(`select u.email from mail_server_proposals p join "user" u on u.id = p.proposed_by_id where u.email not like 'it-%@test.local'`)
    if (waiting) throw new Error(`${waiting.email} proposed a mail server that waits for the Creator; not running the email tests beside it`)
  }
  try { await fetch(`${MAILPIT}/api/v1/info`) } catch { throw new Error('Mailpit is not running: docker compose --profile dev up -d mailpit') }
  return row
}
/**
 * The settings back as they were, and what a run's mail-path notices left behind: a proposal of a test
 * account's, the Creator's in-app notices about the mail server since the run began, and the notice mail
 * Mailpit caught for anyone who isn't a test account since then.
 */
export async function restoreEmail(row) {
  await query(`update instance_settings set ${EMAIL_COLUMNS.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 1`, EMAIL_COLUMNS.map((c) => row[c]))
  if (await proposalsTable()) {
    await query(`delete from mail_server_proposals where proposed_by_id in (select id from "user" where email like 'it-%@test.local')`)
  }
  const since = new Date(T - 1000)
  await query(`delete from user_notices where kind = 'mail-server' and created_at >= $1`, [since])
  const real = (await query(`select email from "user" where email not like 'it-%@test.local'`)).map((r) => r.email.toLowerCase())
  const ids = []
  for (const address of real) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`).catch(() => null)
    const { messages = [] } = res ? await res.json() : {}
    for (const m of messages) if (new Date(m.Created) >= since) ids.push(m.ID)
  }
  if (ids.length) await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ IDs: ids }) })
}

/**
 * Email on through Mailpit, written straight to the settings, for suites that only need email working
 * and are not about the Email page (whose saves wait for the Creator, 0.9.13). emailOff() keeps the
 * settings, as the page's Turn off email does.
 */
export async function emailOn(from, smtp = MAILPIT_SMTP) {
  await query(`update instance_settings set smtp_host = $1, smtp_port = $2, smtp_encryption = $3, smtp_username = null, smtp_password = null,
    smtp_from = $4, email_enabled = true where id = 1`, [smtp.host, smtp.port, smtp.encryption, from])
}
export async function emailOff() {
  await query(`update instance_settings set email_enabled = false, email_verification = 'off' where id = 1`)
}

// ---------------------------------------------------------------- confirm it's you
// A session that proved it's you in the last five minutes (a sign-in, or POST /api/users/me/reauth)
// may change the mail server (0.9.13). notConfirmed forgets that for one account's sessions only, so
// suites running beside it are left alone.
export async function notConfirmed(user) {
  const sessions = (await query(`select id from session where user_id = $1`, [user.id])).map((r) => r.id)
  if (!sessions.length) return
  const redis = new Redis(envVar('REDIS_URL'))
  await redis.del(...sessions.flatMap((id) => [`auth:fresh:${id}`, `auth:fresh-provider:${id}`]))
  redis.disconnect()
}
/** Which of the two marks an account's sessions hold: [proved with a password, signed in through a provider]. */
export async function freshMarks(userId) {
  const sessions = (await query(`select id from session where user_id = $1`, [userId])).map((r) => r.id)
  const redis = new Redis(envVar('REDIS_URL'))
  const has = async (prefix) => (await Promise.all(sessions.map((id) => redis.exists(`${prefix}:${id}`)))).some((n) => n === 1)
  const marks = [await has('auth:fresh'), await has('auth:fresh-provider')]
  redis.disconnect()
  return marks
}
/** Confirm it's you, with the suite's password (and a 2FA code when given). */
export const confirm = (user, code) => http(user.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD, ...(code && { code }) })

/**
 * A stand-in mail server that takes any login and remembers who connected
 * and what they logged in with, for the checks that a saved password is
 * sent nowhere but the server it was saved for, and keeps every message it
 * is given with its envelope (`messages`: from, to, subject, data), for the
 * checks of which server a mail left through (0.9.13). It listens on every
 * address of this machine while the suite runs (so `localhost` and
 * 127.0.0.1 both reach it), on a port of the system's choosing. pause()
 * stops listening and resume() listens on the same port again; close()
 * when done.
 */
export async function startMailTrap({ greetDelay = 0, refuse = null } = {}) {
  const { createServer } = await import('node:net')
  const seen = { connections: 0, logins: [], messages: [] }
  const decode = (s) => Buffer.from(s, 'base64').toString('utf8')
  const open = new Set()
  const server = createServer((socket) => {
    seen.connections++
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    const say = (line) => socket.write(`${line}\r\n`)
    let waiting = null, username = '', buffer = '', envelope = { from: '', to: [] }, data = null
    const plain = (b64) => { const [, user, password] = decode(b64).split('\0'); seen.logins.push({ username: user, password }); say('235 2.7.0 Accepted') }
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffer += chunk
      for (let at = buffer.indexOf('\r\n'); at !== -1; at = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        if (data !== null) {
          if (line !== '.') { data.push(line.startsWith('..') ? line.slice(1) : line); continue }
          const text = data.join('\r\n')
          const subject = text.match(/^Subject: (.*(?:\r\n[ \t].*)*)/mi)?.[1].replace(/\r\n[ \t]/g, ' ') ?? ''
          seen.messages.push({ ...envelope, subject: decodeHeader(subject), data: text })
          data = null; envelope = { from: '', to: [] }
          say('250 2.0.0 Kept')
        }
        else if (waiting === 'plain') { waiting = null; plain(line) }
        else if (waiting === 'username') { username = decode(line); waiting = 'password'; say('334 UGFzc3dvcmQ6') }
        else if (waiting === 'password') { waiting = null; seen.logins.push({ username, password: decode(line) }); say('235 2.7.0 Accepted') }
        else if (/^(EHLO|HELO)\b/i.test(line)) socket.write('250-mail-trap\r\n250 AUTH PLAIN LOGIN\r\n')
        else if (/^AUTH PLAIN\s+\S/i.test(line)) plain(line.trim().split(/\s+/)[2])
        else if (/^AUTH PLAIN/i.test(line)) { waiting = 'plain'; say('334 ') }
        else if (/^AUTH LOGIN/i.test(line)) { waiting = 'username'; say('334 VXNlcm5hbWU6') }
        else if (/^QUIT\b/i.test(line)) { say('221 Bye'); socket.end() }
        else if (/^MAIL FROM:/i.test(line)) { envelope.from = line.match(/<([^>]*)>/)?.[1] ?? ''; say('250 OK') }
        else if (/^RCPT TO:/i.test(line)) {
          const to = (line.match(/<([^>]*)>/)?.[1] ?? '').toLowerCase()
          // A recipient refused (refuse(address) true), its address in the answer as real mail servers give it
          if (refuse?.(to)) say(`550 5.1.1 <${to}>: Recipient address rejected: User unknown`)
          else { envelope.to.push(to); say('250 OK') }
        }
        else if (/^DATA\b/i.test(line)) { data = []; say('354 End data with <CR><LF>.<CR><LF>') }
        else say('250 OK')
      }
    })
    // A slow server (greetDelay): it answers its greeting that much later
    if (greetDelay) setTimeout(() => { if (!socket.destroyed) say('220 mail-trap ESMTP') }, greetDelay)
    else say('220 mail-trap ESMTP')
  })
  await new Promise((r) => server.listen(0, r))
  const port = server.address().port
  return {
    host: '127.0.0.1', port, seen, messages: seen.messages,
    /** Messages kept for an address (any of its recipients). */
    to: (address) => seen.messages.filter((m) => m.to.includes(address.toLowerCase())),
    forget: () => { seen.connections = 0; seen.logins.length = 0; seen.messages.length = 0 },
    pause: () => new Promise((r) => { for (const s of open) s.destroy(); server.close(() => r()) }),
    resume: () => new Promise((r) => server.listen(port, r)),
    close: () => new Promise((r) => { for (const s of open) s.destroy(); server.close(() => r()) }),
  }
}
// A Subject header as people read it (nodemailer encodes anything past ASCII, such as a typographic apostrophe).
function decodeHeader(value) {
  return value.replace(/=\?utf-8\?([bq])\?([^?]*)\?=\s*/gi, (_, enc, text) => enc.toLowerCase() === 'b'
    ? Buffer.from(text, 'base64').toString('utf8')
    : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))), 'binary').toString('utf8'))
}

/** Forget the forgot-password and confirmation-link rate limits (per address and per IP), so repeated runs start fresh. */
export async function clearResetLimits() {
  const redis = new Redis(envVar('REDIS_URL'))
  const keys = [...await redis.keys('limit:reset:*'), ...await redis.keys('limit:verify:*')]
  if (keys.length) await redis.del(...keys)
  redis.disconnect()
}

/** Forget the mail path's own limits (0.9.13) for these accounts only: changes to the mail server, and test emails. */
export async function clearMailLimits(...accounts) {
  const keys = accounts.filter((a) => a?.id).flatMap((a) => [`limit:mail-change:${a.id}`, `limit:mail-test:${a.id}`])
  if (!keys.length) return
  const redis = new Redis(envVar('REDIS_URL'))
  await redis.del(...keys)
  redis.disconnect()
}

/** Give an account a seeded instance role ('admin', 'host' or 'user'), as the Users page would. */
export async function setRank(userId, builtin) {
  await query(`update "user" set role = 'member', instance_role_id = (select id from instance_roles where builtin = $2) where id = $1`, [userId, builtin])
}

// ---------------------------------------------------------------- voice
// LiveKit's webhooks, signed as LiveKit signs them (the body's sha256 in a
// token made with the API secret), to say who joined and left a call.
let lkSeq = 0
export async function lkWebhook(body, { secret = envVar('LIVEKIT_API_SECRET') } = {}) {
  const { AccessToken } = createRequire(`${REPO}/apps/server/package.json`)('livekit-server-sdk')
  const { createHash } = await import('node:crypto')
  const text = JSON.stringify(body)
  const headers = { 'Content-Type': 'application/webhook+json' }
  if (secret) {
    const token = new AccessToken(envVar('LIVEKIT_API_KEY'), secret)
    token.sha256 = createHash('sha256').update(text).digest('base64')
    headers.Authorization = await token.toJwt()
  }
  return (await fetch(`${BASE}/api/voice/webhook`, { method: 'POST', headers, body: text })).status
}
export const lkJoined = (channelId, user, sid = `PA_${++lkSeq}_${T}`) =>
  lkWebhook({ event: 'participant_joined', id: `EV_${sid}`, room: { name: channelId }, participant: { sid, identity: user.id, joinedAtMs: String(Date.now()) } }).then((status) => ({ status, sid }))
// `reason`: LiveKit's disconnect reason by name, as its webhooks say it ('CLIENT_INITIATED' for a Leave,
// 'CONNECTION_TIMEOUT' for a connection that went)
export const lkLeft = (channelId, user, sid, reason) =>
  lkWebhook({ event: 'participant_left', id: `EV_L${sid}`, room: { name: channelId }, participant: { sid, identity: user.id, ...(reason && { disconnectReason: reason }) } })

// ---------------------------------------------------------------- sign-in providers
/**
 * A small OpenID Connect provider for the provider suites: discovery (with
 * its signing keys, as Better Auth 1.7 expects of an OpenID provider), a
 * sign-in page that says yes at once (as whoever mock.who is), tokens with
 * a signed id_token, and userinfo. close() when done.
 */
// (MOCK_OIDC_PORT, fix round 1 of 0.10.0 DA: another port for the default one, so two lanes can each run the provider suites)
export async function startMockOidc(port = Number(process.env.MOCK_OIDC_PORT) || 4455) {
  const { createServer } = await import('node:http')
  const { randomBytes, generateKeyPairSync, sign } = await import('node:crypto')
  const issuer = `http://localhost:${port}`
  // `asked`: what came to the token endpoint, as it came (the client's secret is in it). `idTokens`: the ID tokens it
  // gave, in order. `endSession` (0.9.19): its discovery names an end-session page, read as the server starts.
  const mock = { who: null, codes: new Map(), tokens: new Map(), asked: [], idTokens: [], endSession: false }
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock-1', alg: 'RS256', use: 'sig' }
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const idToken = (claims) => {
    const signingInput = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'mock-1' })}.${b64(claims)}`
    return `${signingInput}.${sign('sha256', Buffer.from(signingInput), privateKey).toString('base64url')}`
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, issuer)
    const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`, id_token_signing_alg_values_supported: ['RS256'],
        ...(mock.endSession && { end_session_endpoint: `${issuer}/end-session` }),
      })
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] })
    if (url.pathname === '/authorize') {
      const code = randomBytes(8).toString('hex')
      mock.codes.set(code, { who: mock.who, nonce: url.searchParams.get('nonce'), clientId: url.searchParams.get('client_id') })
      const back = new URL(url.searchParams.get('redirect_uri'))
      back.searchParams.set('code', code)
      back.searchParams.set('state', url.searchParams.get('state'))
      back.searchParams.set('iss', issuer)
      res.writeHead(302, { location: back.toString() })
      return res.end()
    }
    if (url.pathname === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      mock.asked.push(`${body} ${Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString('utf8')}`)
      const code = new URLSearchParams(body).get('code')
      const granted = mock.codes.get(code)
      if (!granted) return json({ error: 'invalid_grant' }, 400)
      const token = `tok-${code}`
      mock.tokens.set(token, granted.who)
      const now = Math.floor(Date.now() / 1000)
      const id = idToken({ iss: issuer, aud: granted.clientId, iat: now, exp: now + 300, ...(granted.nonce && { nonce: granted.nonce }), ...granted.who })
      mock.idTokens.push(id)
      return json({ access_token: token, token_type: 'Bearer', expires_in: 3600, id_token: id })
    }
    if (url.pathname === '/userinfo') {
      const who = mock.tokens.get((req.headers.authorization ?? '').replace('Bearer ', ''))
      return who ? json(who) : json({ error: 'invalid_token' }, 401)
    }
    json({ error: 'not_found' }, 404)
  })
  await new Promise((r) => server.listen(port, r))
  return { issuer, mock, close: () => server.close() }
}

// ---------------------------------------------------------------- two-factor
/** The current code for a base32 key (as shown on the setup dialog), as an authenticator app makes it. */
export async function totpCode(base32Key, offset = 0) {
  const { createHmac } = await import('node:crypto')
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of base32Key.replace(/\s+/g, '').toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset))
  const mac = createHmac('sha1', Buffer.from(bytes)).update(step).digest()
  const o = mac[mac.length - 1] & 15
  const n = ((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]
  return String(n % 1e6).padStart(6, '0')
}

// A message's tools in the web client (0.9.13): point at the message and its
// small toolbar shows, in one step. `article` is the message's locator.
export async function messageTools(article) {
  await article.hover()
  await article.getByRole('toolbar').waitFor({ timeout: 5000 })
}
// The rest of them: the list behind the toolbar's ^ (pin, edit, forward, copy
// link, report, delete). Gives back the list, to pick a menuitem from.
export async function messageMore(article) {
  await messageTools(article)
  await article.getByRole('toolbar').getByRole('button', { name: 'More', exact: true }).click()
  const menu = article.getByRole('menu', { name: 'More for this message' })
  await menu.waitFor({ timeout: 5000 })
  return menu
}

// ---------------------------------------------------------------- zip bombs (0.10.0 F6, S70)
/** Raw deflate of `mb` MB of zeros (about `mb` KB), a megabyte at a time: never the whole of it in memory */
export async function deflatedZeros(mb) {
  const d = createDeflateRaw({ level: 9 }), parts = []
  d.on('data', (c) => parts.push(c))
  const done = new Promise((resolve) => d.on('end', resolve))
  const block = Buffer.alloc(1 << 20)
  for (let i = 0; i < mb; i++) if (!d.write(block)) await new Promise((resolve) => d.once('drain', resolve))
  d.end()
  await done
  return Buffer.concat(parts)
}
/** A zip written by hand: each entry's bytes (`data`), method and declared size (`size`) as given, whatever they are */
export function zipByHand(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(e.method, 8)
    l.writeUInt32LE(e.data.length, 18); l.writeUInt32LE(e.size, 22); l.writeUInt16LE(name.length, 26)
    locals.push(l, name, e.data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(e.method, 10)
    c.writeUInt32LE(e.data.length, 20); c.writeUInt32LE(e.size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42)
    centrals.push(c, name)
    offset += 30 + name.length + e.data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
/** /health asked every 50 ms until stop(): the longest it took to answer, in ms */
export function watchHealth() {
  let on = true, longest = 0
  const loop = (async () => {
    while (on) {
      const started = Date.now()
      await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(60_000) }).catch(() => {})
      const took = Date.now() - started
      longest = Math.max(longest, took)
      await sleep(Math.max(0, 50 - took))
    }
  })()
  return { stop: async () => { on = false; await loop; return longest } }
}
