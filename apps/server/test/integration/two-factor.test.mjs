// Two-factor authentication (0.6.0, 5.13–5.14, 1.7, 6.11): turning it on
// with an authenticator app, the code after the password, backup codes,
// "Don't ask again on this device" and what forgets it, the cap on wrong
// codes, an Admin turning it off for someone locked out, and what
// connecting an account asks for.
import { createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  check, finish, http, cookieOf, signUp, signIn, deleteAccount, cleanupLeftovers, query, setRank, envVar, jar, REPO, PASSWORD,
  notConfirmed, freshMarks, ORIGIN,
} from './helpers.mjs'

const P = 'it-2fa'
await cleanupLeftovers(P)

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const forgetLimits = async (userId) => redis.del(`limit:2fa:${userId}`)

// The secret from the otpauth:// address (base32), and codes from it, as an app makes them.
function secretOf(uri) {
  const b32 = new URL(uri).searchParams.get('secret').toUpperCase()
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of b32) bits += A.indexOf(c).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}
function code(secret, offset = 0) {
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset))
  const mac = createHmac('sha1', secret).update(step).digest()
  const o = mac[mac.length - 1] & 15
  const n = ((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]
  return String(n % 1e6).padStart(6, '0')
}
const wrong = (secret) => String((Number(code(secret)) + 500000) % 1e6).padStart(6, '0')

const users = []
try {
  const me = await signUp(P, 'me', 'Two Factor'), admin = await signUp(P, 'admin', 'TF Admin'), other = await signUp(P, 'other', 'TF Other')
  users.push(me, admin, other)
  await setRank(admin.id, 'admin')
  admin.cookie = (await signIn(admin.email)).cookie

  // ------------------------------------------------------------ turning it on
  let info = await http(me.cookie, 'GET', '/api/users/me/sign-in')
  check('before: a password, no 2FA', [200, true, false, null], [info.status, info.json.hasPassword, info.json.twoFactorEnabled, info.json.backupCodesLeft])

  const badPass = await http(me.cookie, 'POST', '/api/auth/two-factor/enable', { password: 'not-it' })
  check('turning it on needs your password', 400, badPass.status)
  const enable = await http(me.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD, issuer: 'Slandr test' })
  check('enable gives an authenticator address and 10 backup codes', [200, true, 10], [enable.status, enable.json.totpURI.startsWith('otpauth://totp/'), enable.json.backupCodes.length])
  const secret = secretOf(enable.json.totpURI)
  const backups = enable.json.backupCodes
  check('not on until the first code is confirmed', [false], (await query(`select two_factor_enabled from "user" where id = $1`, [me.id])).map((r) => r.two_factor_enabled))

  const notYet = await http(me.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: wrong(secret) })
  check('a wrong first code is refused', [401, 'INVALID_CODE'], [notYet.status, notYet.json.code])
  const confirm = await http(me.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })
  check('the right code turns it on', [200, true], [confirm.status, (await query(`select two_factor_enabled from "user" where id = $1`, [me.id]))[0].two_factor_enabled])
  me.cookie = cookieOf(confirm) || me.cookie
  info = await http(me.cookie, 'GET', '/api/users/me/sign-in')
  check('Security shows it on, with 10 backup codes left', [200, true, 10], [info.status, info.json.twoFactorEnabled, info.json.backupCodesLeft])

  // ------------------------------------------------------------ signing in
  const browser = jar()
  const first = browser.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  check('the password alone asks for a code, with no session yet', [200, true, false],
    [first.status, first.json.twoFactorRedirect === true, browser.has('session_token')])
  const noSession = await http(browser.header, 'GET', '/api/users/me/sign-in')
  check('halfway through, nothing that needs signing in works', 401, noSession.status)

  const bad = browser.take(await http(browser.header, 'POST', '/api/auth/two-factor/verify-totp', { code: wrong(secret) }))
  check('a wrong code at sign-in is refused', [401, 'INVALID_CODE'], [bad.status, bad.json.code])
  const good = browser.take(await http(browser.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret), trustDevice: true }))
  check('the right code signs you in, trusting this device', [200, true, true], [good.status, browser.has('session_token'), browser.has('trust_device')])
  check('this browser is signed in', 200, (await http(browser.header, 'GET', '/api/users/me/sign-in')).status)

  const trusted = jar(browser.header.split('; ').filter((c) => c.includes('trust_device')).join('; '))
  const again = trusted.take(await http(trusted.header, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  check('a trusted device skips the code', [200, undefined, true], [again.status, again.json.twoFactorRedirect, trusted.has('session_token')])
  const trustRows = async () => Number((await query(`select count(*) from verification where identifier like 'trust-device-%' and value = $1`, [me.id]))[0].count)
  check('one trusted device on record', 1, await trustRows())

  // (Slandr's Sign out everywhere, 0.10.0: Better Auth's own revoke-other-sessions answers 404 now, lib/authPaths.ts)
  const revoke = await http(me.cookie, 'DELETE', '/api/users/me/sessions')
  check('signing out everywhere else…', 200, revoke.status)
  check('…forgets trusted devices', 0, await trustRows())
  const afterRevoke = await http(trusted.header, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD })
  check('so that device asks for a code again', true, afterRevoke.json.twoFactorRedirect === true)

  // ------------------------------------------------------------ backup codes
  const b = jar()
  b.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  const backup = b.take(await http(b.header, 'POST', '/api/auth/two-factor/verify-backup-code', { code: backups[0] }))
  check('a backup code signs you in', [200, true], [backup.status, b.has('session_token')])
  info = await http(me.cookie, 'GET', '/api/users/me/sign-in')
  check('…and is used up: 9 left', 9, info.json.backupCodesLeft)
  const b2 = jar()
  b2.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  const reused = await http(b2.header, 'POST', '/api/auth/two-factor/verify-backup-code', { code: backups[0] })
  check('the same backup code twice is refused', 401, reused.status)

  // ------------------------------------------------------------ wrong codes
  await forgetLimits(me.id)
  const w = jar()
  w.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  // Better Auth 1.7: a sign-in's challenge ends after 5 wrong codes (sign in
  // again); Slandr's own count (10 in 15 minutes, per person) carries across.
  const tries = []
  for (let i = 0; i < 5; i++) tries.push((await http(w.header, 'POST', '/api/auth/two-factor/verify-totp', { code: wrong(secret) })).status)
  check('5 wrong codes are each refused', true, tries.every((s) => s === 401))
  const startOver = await http(w.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })
  check('the sixth ends that sign-in, right code or not', [400, 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE'], [startOver.status, startOver.json.code])
  const w2 = jar()
  w2.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  const more = []
  for (let i = 0; i < 5; i++) more.push((await http(w2.header, 'POST', '/api/auth/two-factor/verify-totp', { code: wrong(secret) })).status)
  check('after signing in again, the tenth wrong code locks the account’s codes', [401, 401, 401, 401, 429], more)
  const capped = await http(w2.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })
  check('then even the right code waits', [429, true], [capped.status, ['TOO_MANY_CODES', 'ACCOUNT_TEMPORARILY_LOCKED'].includes(capped.json.code)])
  const elsewhere = jar()
  elsewhere.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  check('from anywhere: the cap is per person', 429, (await http(elsewhere.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(secret) })).status)
  await forgetLimits(me.id)

  // ------------------------------------------------------------ connecting an account
  // Connecting asks for your password and code, unless you just signed in. (Only this account's sessions forget it: another
  // suite's, running beside this one, keep theirs.)
  await notConfirmed(me)
  // Past the check: Better Auth's answer, a provider's sign-in page, or that no such provider is set up here. Any other
  // refusal (a password or code asked for, Confirm it's you, a fresh sign-in, a failure) is not past it.
  const through = (r) => (r.status === 200 && typeof r.json?.url === 'string') || r.json?.code === 'PROVIDER_NOT_FOUND'
  const link = (body) => http(me.cookie, 'POST', '/api/auth/link-social', { provider: 'google', callbackURL: `${ORIGIN}/settings/security`, ...body })
  check('connecting without your password is refused', [400, 'INVALID_PASSWORD'], [(await link({})).status, (await link({})).json.code])
  check('…and with a wrong one', 400, (await link({ password: 'not-it' })).status)
  const noCode = await link({ password: PASSWORD })
  check('with 2FA on, it needs your code too', [400, 'INVALID_CODE'], [noCode.status, noCode.json.code])
  const both = await link({ password: PASSWORD, code: code(secret) })
  check('password and code get past the check (then: no such provider here)', true, through(both))
  const fresh = jar()
  fresh.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: other.email, password: PASSWORD }))
  const freshLink = await http(fresh.header, 'POST', '/api/auth/link-social', { provider: 'google', callbackURL: `${ORIGIN}/` })
  check('right after signing in, connecting asks nothing more', true, through(freshLink))
  // Connecting again a provider that's already yours (0.9.10: Discord, asked for one more scope) asks nothing only right
  // after you proved it's you (0.9.13): Better Auth would connect a second account of it as well, a new way in.
  await query(`insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ($1, $2, 'discord', $3, now(), now())`, [`${P}-dc-${me.id}`, `d-${me.id}`, me.id])
  const relink = await http(me.cookie, 'POST', '/api/auth/link-social', { provider: 'discord', scopes: ['guilds'], callbackURL: `${ORIGIN}/home?communities=1` })
  check('connecting again a provider already yours asks for your password unless you just proved it’s you', 'INVALID_PASSWORD', relink.json?.code)
  const reauthed = await http(me.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD, code: code(secret) })
  const relinked = await http(me.cookie, 'POST', '/api/auth/link-social', { provider: 'discord', scopes: ['guilds'], callbackURL: `${ORIGIN}/home?communities=1` })
  check('…and asks nothing right after', [204, true], [reauthed.status, through(relinked)])
  await notConfirmed(me)
  check('(forgetting it touches this account’s sessions only: another account’s fresh sign-in keeps its mark)', true, (await freshMarks(other.id))[0])
  check('…while a new one still does', [400, 'INVALID_PASSWORD'], [(await link({})).status, (await link({})).json.code])
  await query(`delete from account where id = $1`, [`${P}-dc-${me.id}`])

  // ------------------------------------------------------------ an Admin turns it off
  const list = await http(admin.cookie, 'GET', '/api/instance/users')
  check('Users shows who has 2FA on', [true, false], [list.json.users.find((u) => u.id === me.id).twoFactorEnabled, list.json.users.find((u) => u.id === other.id).twoFactorEnabled])
  check('someone without the permission can’t', 403, (await http(other.cookie, 'POST', `/api/instance/users/${me.id}/two-factor/disable`)).status)
  check('nobody turns off their own this way', 400, (await http(admin.cookie, 'POST', `/api/instance/users/${admin.id}/two-factor/disable`)).status)
  const [creator] = await query(`select id from "user" where role = 'creator' limit 1`)
  check('nor the Creator’s', 403, (await http(admin.cookie, 'POST', `/api/instance/users/${creator.id}/two-factor/disable`)).status)
  check('someone whose 2FA is off: nothing to do', 409, (await http(admin.cookie, 'POST', `/api/instance/users/${other.id}/two-factor/disable`)).status)
  // A way past their code (0.9.18): Confirm it's you first
  await notConfirmed(admin)
  const lateOff = await http(admin.cookie, 'POST', `/api/instance/users/${me.id}/two-factor/disable`)
  check('turning someone’s 2FA off asks Confirm it’s you first, and leaves it on', [403, 'CONFIRM_FIRST', true],
    [lateOff.status, lateOff.json?.code, (await query(`select two_factor_enabled from "user" where id = $1`, [me.id]))[0].two_factor_enabled])
  check('(confirmed)', 204, (await http(admin.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  const off = await http(admin.cookie, 'POST', `/api/instance/users/${me.id}/two-factor/disable`)
  const [row] = await query(`select two_factor_enabled, (select count(*) from two_factor where user_id = $1) as rows from "user" where id = $1`, [me.id])
  check('an Admin turns it off: flag, secret and codes gone', [204, false, '0'], [off.status, row.two_factor_enabled, row.rows])
  const logged = await query(`select action from audit_log where target_user_id = $1 and action = 'user.two-factor-off'`, [me.id])
  check('it’s in the audit log', 1, logged.length)
  const plain = await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD })
  check('the password alone signs in again', [200, undefined], [plain.status, plain.json.twoFactorRedirect])
  // From here as that fresh sign-in (Better Auth's signed session cookie
  // remembers 2FA as on for 30 seconds; a new session starts clean).
  me.cookie = cookieOf(plain) || me.cookie

  // ------------------------------------------------------------ turning it off yourself
  const on2 = await http(me.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD })
  const s2 = secretOf(on2.json.totpURI)
  const c2 = await http(me.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: code(s2) })
  me.cookie = cookieOf(c2) || me.cookie
  check('back on', true, (await http(me.cookie, 'GET', '/api/users/me/sign-in')).json.twoFactorEnabled)
  check('turning it off needs your password', 400, (await http(me.cookie, 'POST', '/api/auth/two-factor/disable', { password: 'nope' })).status)
  const selfOff = await http(me.cookie, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD })
  me.cookie = cookieOf(selfOff) || me.cookie
  check('and it’s off', [200, false], [selfOff.status, (await http(me.cookie, 'GET', '/api/users/me/sign-in')).json.twoFactorEnabled])

  // ------------------------------------------------------------ passwords and pending sign-ins
  const setAgain = await http(me.cookie, 'POST', '/api/users/me/password', { newPassword: 'another-password-1' })
  check('Set a password is only for accounts without one', 400, setAgain.status)
  check('no provider sign-in waiting', 404, (await http(null, 'GET', '/api/sign-in/pending')).status)

  // ------------------------------------------------------------ a reset link doesn't get past it (E5, 0.9.18)
  // Why Instance admin asks whoever runs the instance to turn it on: a reset link, wherever it travels, sets a new
  // password and signs nobody in, and the next sign-in still asks for the code.
  const on3 = await http(me.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD })
  const s3 = secretOf(on3.json.totpURI)
  me.cookie = cookieOf(await http(me.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: code(s3) })) || me.cookie
  const handed = await http(admin.cookie, 'POST', `/api/instance/users/${me.id}/reset-password`, { method: 'link' })
  const resetToken = new URL(handed.json.url).searchParams.get('token')
  check('with 2FA on, a reset link still sets a new password', 200, (await http(null, 'POST', '/api/auth/reset-password', { token: resetToken, newPassword: PASSWORD })).status)
  const afterReset = jar()
  const withNew = afterReset.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  check('…but the next sign-in with it asks for the code, with no session yet', [200, true, false], [withNew.status, withNew.json?.twoFactorRedirect === true, afterReset.has('session_token')])
  const finished = afterReset.take(await http(afterReset.header, 'POST', '/api/auth/two-factor/verify-totp', { code: code(s3) }))
  check('…which the code finishes', [200, true], [finished.status, afterReset.has('session_token')])
  me.cookie = afterReset.header
} finally {
  for (const u of users) await deleteAccount(u)
  redis.disconnect()
}
await finish()
