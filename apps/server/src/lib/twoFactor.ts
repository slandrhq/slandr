import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, like } from 'drizzle-orm'
import type Redis from 'ioredis'
import { redisClient } from './redisClient.js'
import { getDb, twoFactor, user, verification } from '../db/index.js'
import { openSealed } from './secrets.js'
import { forgetPasses } from './knownDevice.js'

// Two-factor authentication (5.13) around Better Auth's plugin: checking a
// code ourselves (connecting an account asks for one), trusted devices,
// how many wrong codes someone gets, and "just proved it's you".

let redis: Redis | null = null
const store = () => (redis ??= redisClient('Redis (two-factor codes)'))

// ------------------------------------------------------------------
// Codes: RFC 6238 as Better Auth's plugin does them (SHA-1, 6 digits, 30
// seconds, one step either side), with the secret's text as the key.
// ------------------------------------------------------------------

export function totpAt(secret: string, counter: number) {
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', Buffer.from(secret, 'utf8')).update(step).digest()
  const offset = mac[mac.length - 1] & 15
  const n = ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3]
  return String(n % 1_000_000).padStart(6, '0')
}

export function totpMatches(secret: string, code: string) {
  const clean = code.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(clean)) return false
  const now = Math.floor(Date.now() / 30_000)
  return [-1, 0, 1].some((d) => timingSafeEqual(Buffer.from(totpAt(secret, now + d)), Buffer.from(clean)))
}

/** Whether this is a current code from their authenticator app. */
export async function checkCode(userId: string, code: unknown) {
  if (typeof code !== 'string') return false
  const [row] = await getDb().select({ secret: twoFactor.secret }).from(twoFactor).where(eq(twoFactor.userId, userId)).limit(1)
  if (!row) return false
  // Under the current secret, or an earlier one still listed (0.10.0, S97: the start's pass writes it again)
  const opened = await openSealed(row.secret)
  return !!opened && totpMatches(opened.plain, code)
}

// ------------------------------------------------------------------
// Trusted devices ("Don't ask again on this device for 30 days"): Better
// Auth keeps each as a verification row named trust-device-…, holding the
// person's id. Signing out everywhere, a new password, or 2FA turned off
// forgets them all.
// ------------------------------------------------------------------

export async function forgetTrustedDevices(userId: string) {
  await getDb().delete(verification).where(and(like(verification.identifier, 'trust-device-%'), eq(verification.value, userId)))
}

/** Turn someone's 2FA off (by them, or by an Admin when they're locked out). */
export async function turnOffTwoFactor(userId: string) {
  const db = getDb()
  await db.delete(twoFactor).where(eq(twoFactor.userId, userId))
  await db.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, userId))
  await forgetTrustedDevices(userId)
  // …and its device passes, by the same rule (lib/knownDevice.ts; fix round 3)
  await forgetPasses(userId)
}

// ------------------------------------------------------------------
// Wrong codes: 10 in 15 minutes, then none are checked until it's been
// 15 minutes since the last. Better Auth's own limit is per address;
// this one is per person, wherever the guesses come from.
// ------------------------------------------------------------------

const MAX_WRONG = 10
const WRONG_WINDOW = 15 * 60
const wrongKey = (userId: string) => `limit:2fa:${userId}`

export async function tooManyWrongCodes(userId: string) {
  return Number(await store().get(wrongKey(userId))) >= MAX_WRONG
}

export async function wrongCode(userId: string) {
  await store().multi().incr(wrongKey(userId)).expire(wrongKey(userId), WRONG_WINDOW).exec()
}

export async function rightCode(userId: string) {
  await store().del(wrongKey(userId))
}

// A check claimed before the code is read (0.10.0): many at once can't all slip in under the count, as they could when
// each read the count first. Refused (and not counted) past the most; a right code clears the count, as above.
const CLAIM = `
local n = redis.call('INCR', KEYS[1])
if n > tonumber(ARGV[1]) then redis.call('DECR', KEYS[1]) return 0 end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return n`

/**
 * Claim one code check for this person before any code is read: false (nothing counted) past the most. Every path that
 * checks a code claims from this one budget: Slandr's own (checkCodeCounted) and Better Auth's sign-in code pages (the
 * hooks in lib/auth.ts), so parallel guesses can't outrun it on any of them.
 */
export async function claimCodeCheck(userId: string) {
  return !!Number(await store().eval(CLAIM, 1, wrongKey(userId), MAX_WRONG, WRONG_WINDOW))
}

/** A claimed check that never ran (refused for another reason): given back. */
export async function giveCodeCheckBack(userId: string) {
  await store().eval(`if (tonumber(redis.call('GET', KEYS[1]) or '0') > 0) then return redis.call('DECR', KEYS[1]) end return 0`, 1, wrongKey(userId))
}

/** A code checked for someone signed in, counted: right, wrong (counted), or too many wrong ones already. */
export async function checkCodeCounted(userId: string, code: unknown): Promise<'right' | 'wrong' | 'too-many'> {
  if (!(await claimCodeCheck(userId))) return 'too-many'
  if (await checkCode(userId, code)) {
    await rightCode(userId)
    return 'right'
  }
  return 'wrong'
}

// ------------------------------------------------------------------
// Just proved it's you: a session made by a password sign-in, or Confirm
// it's you, counts for 5 minutes, so connecting an account right after
// signing in (1.9) doesn't ask again. Two levels (0.10.0): the password
// alone ('1'), or the second step too ('2': a code, a backup code, or a
// passkey). A sign-in on a device trusted to skip the code proved only
// the password, so for an account with 2FA it stands in for nothing that
// needs the second step (S59's checks, adding a passkey, connecting a
// provider, Confirm it's you's pages).
// ------------------------------------------------------------------

const FRESH_SECONDS = 5 * 60
const freshKey = (sessionId: string) => `auth:fresh:${sessionId}`

/** Note a proof for this session: the password, and whether the second step was given with it. */
export async function markFresh(sessionId: string, secondStep: boolean) {
  await store().set(freshKey(sessionId), secondStep ? '2' : '1', 'EX', FRESH_SECONDS)
}

/** The password was proved in the last 5 minutes (with the second step or not). */
export async function isFresh(sessionId: string) {
  return (await store().exists(freshKey(sessionId))) === 1
}

/** The second step was given in the last 5 minutes (a code, a backup code or a passkey). */
export async function isSecondStepFresh(sessionId: string) {
  return (await store().get(freshKey(sessionId))) === '2'
}

/** Proved it's them recently, as much as the account asks: the password, and with 2FA on the second step too. */
export async function provedRecently(sessionId: string, twoFactorOn: boolean) {
  return twoFactorOn ? isSecondStepFresh(sessionId) : isFresh(sessionId)
}

// A session a sign-in provider has just made (0.9.13): the strongest proof
// an account with no password has. Kept apart from the mark above, so it
// never stands in for the password and code of an account that has them,
// and changes nothing for passkeys or connecting a provider.
const providerFreshKey = (sessionId: string) => `auth:fresh-provider:${sessionId}`

export async function markProviderFresh(sessionId: string) {
  await store().set(providerFreshKey(sessionId), '1', 'EX', FRESH_SECONDS)
}

export async function isProviderFresh(sessionId: string) {
  return (await store().exists(providerFreshKey(sessionId))) === 1
}
