// 0.10.0 (S21, S59): every way of signing other devices out makes every device that ticked "Don't ask again" ask for the
// 2FA code again (a plain Sign out of this device keeps its own); turning 2FA off and new backup codes need a current code
// or a sign-in with one in the last 5 minutes, not the password alone; the authenticator's secret can't be read over
// HTTP; and the account is emailed when 2FA goes off or new backup codes are made.
import { createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  check, finish, http, cookieOf, signUp, signIn, cleanupLeftovers, query, envVar, jar, REPO, PASSWORD,
  takeOverEmail, restoreEmail, emailOn, emailOff, waitForMail, inbox, sleep,
} from './helpers.mjs'

const P = 'it-2fd'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))

function secretOf(uri) {
  const b32 = new URL(uri).searchParams.get('secret').toUpperCase()
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of b32) bits += A.indexOf(c).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}
function totp(secret, offset = 0) {
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset))
  const mac = createHmac('sha1', secret).update(step).digest()
  const o = mac[mac.length - 1] & 15
  const n = ((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]
  return String(n % 1e6).padStart(6, '0')
}
const wrongCode = (secret) => String((Number(totp(secret)) + 500000) % 1e6).padStart(6, '0')

/** 2FA on for an account: its secret, and its cookie (the session 2FA's first code gives). */
async function turnOn(u) {
  const enable = await http(u.cookie, 'POST', '/api/auth/two-factor/enable', { password: u.password ?? PASSWORD })
  const secret = secretOf(enable.json.totpURI)
  const on = await http(u.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: totp(secret) })
  u.cookie = cookieOf(on) || u.cookie
  u.secret = secret
  return enable.json.backupCodes
}
/** A device that signed in with the code and ticked "Don't ask again": its jar (session and trust_device). */
async function trustedDevice(u) {
  const j = jar()
  j.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: u.email, password: u.password ?? PASSWORD }))
  j.take(await http(j.header, 'POST', '/api/auth/two-factor/verify-totp', { code: totp(u.secret), trustDevice: true }))
  return j
}
/** Signing in again on that device with only its trust cookie: does it ask for the code? */
async function asks(u, device) {
  const trustOnly = jar(device.header.split('; ').filter((c) => c.includes('trust_device')).join('; '))
  const res = await http(trustOnly.header, 'POST', '/api/auth/sign-in/email', { email: u.email, password: u.password ?? PASSWORD })
  return res.json?.twoFactorRedirect === true
}
const trustRows = async (u) => Number((await query(`select count(*) from verification where identifier like 'trust-device-%' and value = $1`, [u.id]))[0].count)
const sessionOf = async (cookie) => (await http(cookie, 'GET', '/api/users/me/sessions')).json?.sessions?.find((s) => s.current)?.id
const stale = async (u) => {
  for (const { id } of await query(`select id from session where user_id = $1`, [u.id])) await redis.del(`auth:fresh:${id}`, `auth:fresh-provider:${id}`)
}

const users = []
const emailRow = await takeOverEmail()
try {
  await emailOn(`Slandr Test <no-reply-2fd-${Date.now()}@test.local>`)
  // ------------------------------------------------------------ S21: five ways of signing other devices out
  const ways = [
    ['signing one device out (Sessions)', async (u, [a, b]) => http(a.header, 'DELETE', `/api/users/me/sessions/${await sessionOf(b.header)}`)],
    ['signing out everywhere else (Sessions)', async (u, [a]) => http(a.header, 'DELETE', '/api/users/me/sessions')],
    ['a new password with the other sessions signed out', async (u, [a]) => {
      const res = await http(a.header, 'POST', '/api/auth/change-password', { currentPassword: u.password, newPassword: `${u.password}x`, revokeOtherSessions: true })
      if (res.status === 200) u.password = `${u.password}x`
      return res
    }],
    // (removing an encryption device made in another sign-in signed it out too, 0.10.0 to 0.10.2: 1.0.0 has no
    // encryption devices, and its route answers 409 E2EE_OFF, no-e2ee.test.mjs)
    ['deactivating (then coming back)', async (u, [a]) => {
      const res = await http(a.header, 'POST', '/api/users/me/deactivate', { password: u.password })
      const back = await signIn(u.email)
      await http(back.cookie, 'POST', '/api/users/me/reactivate')
      return res
    }],
  ]
  for (const [i, [label, act]] of ways.entries()) {
    const u = await signUp(P, `way${i}`, `Fd Way ${i}`)
    u.password = PASSWORD
    users.push(u)
    await turnOn(u)
    const devices = [await trustedDevice(u), await trustedDevice(u), await trustedDevice(u)]
    const before = await trustRows(u)
    const res = await act(u, devices)
    const after = await trustRows(u)
    const asked = [await asks(u, devices[0]), await asks(u, devices[1]), await asks(u, devices[2])]
    console.log(`  ${label}: ${res.status}; trusted devices on record ${before} → ${after}; asked again: ${asked.join(', ')}`)
    check(`${label}: no trusted device left on record`, 0, after)
    check(`${label}: all three devices ask for the code again`, [true, true, true], asked)
  }

  // A plain sign-out of this device keeps its trust; a new password without signing others out changes nothing
  const keep = await signUp(P, 'keep', 'Fd Keep')
  keep.password = PASSWORD
  users.push(keep)
  await turnOn(keep)
  const kA = await trustedDevice(keep), kB = await trustedDevice(keep)
  check('Sign out on this device: 200', 200, (await http(kA.header, 'POST', '/api/auth/sign-out', {})).status)
  check('…and signing in again there skips the code', false, await asks(keep, kA))
  check('…its trust and the other device\'s stay on record', true, (await trustRows(keep)) >= 2)
  check('a new password with "Sign out of my other sessions" unticked', 200, (await http(kB.header, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: `${PASSWORD}y`, revokeOtherSessions: false })).status)
  keep.password = `${PASSWORD}y`
  check('…leaves the trusted devices as they were', false, await asks(keep, kB))

  // ------------------------------------------------------------ S59: turning 2FA off and new backup codes
  const S = await signUp(P, 's59', 'Fd Second Step')
  users.push(S)
  const backups = await turnOn(S)
  const uri = await http(S.cookie, 'POST', '/api/auth/two-factor/get-totp-uri', { password: PASSWORD })
  check('the authenticator\'s secret, asked with the password: 404', [404, false], [uri.status, JSON.stringify(uri.json ?? '').includes('otpauth://')])
  check('send-otp and verify-otp: 404', [404, 404], [(await http(S.cookie, 'POST', '/api/auth/two-factor/send-otp', {})).status, (await http(S.cookie, 'POST', '/api/auth/two-factor/verify-otp', { code: '123456' })).status])

  await stale(S)
  const codes = await http(S.cookie, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD })
  check('a session that didn\'t just sign in, password only: new backup codes refused, 400 CODE_NEEDED', [400, 'CODE_NEEDED'], [codes.status, codes.json?.code])
  const off = await http(S.cookie, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD })
  check('a session that didn\'t just sign in, password only: …turning 2FA off too', [400, 'CODE_NEEDED'], [off.status, off.json?.code])
  check('…in words', 'Enter a code from your authenticator app as well.', off.json?.message)
  check('…and 2FA stays on', true, (await query(`select two_factor_enabled from "user" where id = $1`, [S.id]))[0].two_factor_enabled)
  const b = jar()
  b.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: S.email, password: PASSWORD }))
  check('…and the old backup codes still work', 200, (b.take(await http(b.header, 'POST', '/api/auth/two-factor/verify-backup-code', { code: backups[0] }))).status)
  // Wrong codes count with every other (10 in 15 minutes per person), from three sessions at once
  const sessions = [S.cookie, (await trustedDevice(S)).header, (await trustedDevice(S)).header]
  const guesses = await Promise.all(Array.from({ length: 11 }, (_, i) => http(sessions[i % 3], 'POST', '/api/auth/two-factor/disable', { password: PASSWORD, code: wrongCode(S.secret) })))
  const told = guesses.map((r) => r.json?.code)
  console.log(`  11 wrong codes at once: ${told.filter((c) => c === 'INVALID_CODE').length} INVALID_CODE, ${told.filter((c) => c === 'TOO_MANY_CODES').length} TOO_MANY_CODES`)
  check('11 wrong codes on Turn off from three sessions: at most 10 checked', true, told.filter((c) => c === 'INVALID_CODE').length <= 10)
  check('…then TOO_MANY_CODES', true, told.includes('TOO_MANY_CODES'))
  await redis.del(`limit:2fa:${S.id}`)

  // With a current code (a stale session): new codes, then off, each emailed
  const fresh = await http(S.cookie, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD, code: totp(S.secret) })
  check('with a current code: new backup codes', [200, 10], [fresh.status, fresh.json?.backupCodes?.length])
  const codesMail = await waitForMail(S.email, 1, 5000)
  check('…and an email says so', true, (codesMail ?? []).some((m) => /New backup codes/.test(m.subject)))
  const offWithCode = await http(S.cookie, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD, code: totp(S.secret) })
  check('with a current code: 2FA off', [200, false], [offWithCode.status, (await query(`select two_factor_enabled from "user" where id = $1`, [S.id]))[0].two_factor_enabled])
  const offMail = await waitForMail(S.email, 2, 5000)
  check('…and an email says so', true, (offMail ?? []).some((m) => /was turned off/.test(m.subject)))

  // Right after a sign-in with the code: the password alone (as two-factor.test.mjs does)
  const F = await signUp(P, 'fresh', 'Fd Fresh')
  users.push(F)
  await turnOn(F)
  const j = jar()
  j.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: F.email, password: PASSWORD }))
  j.take(await http(j.header, 'POST', '/api/auth/two-factor/verify-totp', { code: totp(F.secret) }))
  check('just signed in with the code: new codes with the password alone', 200, (await http(j.header, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD })).status)
  // A lost phone: a backup code to sign in, then turn it off within 5 minutes
  const L = await signUp(P, 'lost', 'Fd Lost Phone')
  users.push(L)
  const lostCodes = await turnOn(L)
  const lj = jar()
  lj.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: L.email, password: PASSWORD }))
  lj.take(await http(lj.header, 'POST', '/api/auth/two-factor/verify-backup-code', { code: lostCodes[1] }))
  check('signed in with a backup code: turned off with the password alone', 200, (await http(lj.header, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD })).status)

  // ------------------------------------------------------------ the sign-in code pages (fix round 1, S3)
  const E = await signUp(P, 'guesses', 'Fd Guesses')
  users.push(E)
  await turnOn(E)
  check('with a session and 2FA on, verify-totp is refused (no oracle for the current code)', [403, 'TWO_FACTOR_ON'],
    await http(E.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: wrongCode(E.secret) }).then((r) => [r.status, r.json?.code]))
  await redis.del(`limit:2fa:${E.id}`)
  const pending = jar()
  pending.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: E.email, password: PASSWORD }))
  const burst = await Promise.all(Array.from({ length: 200 }, (_, i) => http(pending.header, 'POST', i % 2 ? '/api/auth/two-factor/verify-totp' : '/api/auth/two-factor/verify-backup-code', { code: i % 2 ? wrongCode(E.secret) : `zzzzz-${String(i).padStart(5, '0')}` })))
  const tallied = burst.reduce((m, r) => { const k = `${r.status} ${r.json?.code ?? ''}`.trim(); m[k] = (m[k] ?? 0) + 1; return m }, {})
  const checkedCodes = burst.filter((r) => r.json?.code === 'INVALID_CODE' || r.json?.code === 'INVALID_BACKUP_CODE').length
  console.log(`  200 wrong codes at once on the sign-in code pages: ${JSON.stringify(tallied)}`)
  check('200 wrong codes at once at sign-in: at most 10 checked', true, checkedCodes <= 10)
  await redis.del(`limit:2fa:${E.id}`)

  // ------------------------------------------------------------ a device trusted to skip the code proves only the password
  // (fix round 1, B1): signing in again there doesn't stand in for the second step
  const D = await signUp(P, 'trusted', 'Fd Trusted Laptop')
  users.push(D)
  await turnOn(D)
  const laptop = await trustedDevice(D)
  await stale(D)
  const again = laptop.take(await http(laptop.header, 'POST', '/api/auth/sign-in/email', { email: D.email, password: PASSWORD }))
  check('signing in again on the trusted device: no code asked', [200, false], [again.status, again.json?.twoFactorRedirect === true])
  const borrowed = {
    codes: await http(laptop.header, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD }),
    passkey: await http(laptop.header, 'GET', '/api/auth/passkey/generate-register-options'),
    bot: await http(laptop.header, 'POST', '/api/bots', { name: 'Fd Borrowed Bot' }),
    off: await http(laptop.header, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD }),
  }
  console.log(`  right after that sign-in, the password alone: new codes ${borrowed.codes.status} ${borrowed.codes.json?.code}, a passkey ${borrowed.passkey.status} ${borrowed.passkey.json?.code}, a bot ${borrowed.bot.status} ${borrowed.bot.json?.code}, Turn off ${borrowed.off.status} ${borrowed.off.json?.code}`)
  check('…new backup codes: 400 CODE_NEEDED', [400, 'CODE_NEEDED'], [borrowed.codes.status, borrowed.codes.json?.code])
  check('…adding a passkey: 403 CONFIRM_FIRST', [403, 'CONFIRM_FIRST'], [borrowed.passkey.status, borrowed.passkey.json?.code])
  check('…what asks Confirm it’s you (making a bot): 403 CONFIRM_FIRST', [403, 'CONFIRM_FIRST'], [borrowed.bot.status, borrowed.bot.json?.code])
  check('…Turn off: 400 CODE_NEEDED, and 2FA stays on', [400, 'CODE_NEEDED', true], [borrowed.off.status, borrowed.off.json?.code, (await query(`select two_factor_enabled from "user" where id = $1`, [D.id]))[0].two_factor_enabled])
  // The owner, with the code: each works
  check('the owner with a code: new codes', 200, (await http(laptop.header, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD, code: totp(D.secret) })).status)
  check('…Confirm it’s you with the code, then a passkey’s options and a bot', [204, 200, 201], [
    (await http(laptop.header, 'POST', '/api/users/me/reauth', { password: PASSWORD, code: totp(D.secret) })).status,
    (await http(laptop.header, 'GET', '/api/auth/passkey/generate-register-options')).status,
    (await http(laptop.header, 'POST', '/api/bots', { name: 'Fd Owner Bot' })).status,
  ])

  // Email off: nothing sent, nothing fails
  await emailOff()
  const Q = await signUp(P, 'quiet', 'Fd Quiet')
  users.push(Q)
  await turnOn(Q)
  check('email off: new codes and turning off still work', [200, 200], [
    (await http(Q.cookie, 'POST', '/api/auth/two-factor/generate-backup-codes', { password: PASSWORD, code: totp(Q.secret) })).status,
    (await http(Q.cookie, 'POST', '/api/auth/two-factor/disable', { password: PASSWORD, code: totp(Q.secret, 1) })).status,
  ])
  await sleep(1500)
  check('…and nothing is sent', 0, (await inbox(Q.email)).length)
} finally {
  await restoreEmail(emailRow)
  for (const u of users) {
    await query(`delete from two_factor where user_id = $1`, [u.id])
    await query(`update "user" set two_factor_enabled = false, deactivated_at = null where id = $1`, [u.id])
    await redis.del(`limit:2fa:${u.id}`, `limit:password:${u.id}`)
    const password = u.password ?? PASSWORD
    const c = cookieOf(await http(null, 'POST', '/api/auth/sign-in/email', { email: u.email, password }))
    await query(`delete from audit_log where actor_id = $1 or target_user_id = $1`, [u.id])
    await http(c, 'POST', '/api/auth/delete-user', { password })
  }
  redis.disconnect()
}
await finish()
