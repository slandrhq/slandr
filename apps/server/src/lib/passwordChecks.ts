import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type Redis from 'ioredis'
import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { tk } from '@slandr/shared'
import { account, getDb } from '../db/index.js'
import { redisClient } from './redisClient.js'

// ------------------------------------------------------------------
// Passwords asked of someone already signed in (0.10.0, S22): Change password, Change email, Delete account, turning 2FA
// on or off and new backup codes, connecting a provider, Confirm it's you, Deactivate, Delete everything I posted, and a
// server's transfer. Every one counts wrong passwords in one place per account, across every path and every session:
// 10 in 15 minutes, then none is checked (no hashing at all) until 15 minutes after the last one counted. Always on,
// whatever RATE_LIMITS says (D7: every named limit stays on). Per account, never per address: a campus behind one
// address is untouched, and only someone holding one of the account's sessions can use the count up.
// A right password doesn't reset it: one right guess among wrong ones teaches a thief nothing new, and the owner waits
// 15 minutes at worst. Signing in isn't counted here (K1c's).
//
// A check is reserved before the hash is read, so many at once can't all slip in under the count: at most 10 wrong ones
// are ever hashed in the window. A right one gives its reservation back.
// ------------------------------------------------------------------

export const MAX_WRONG_PASSWORDS = 10
export const PASSWORD_WINDOW_SECONDS = 15 * 60
const key = (userId: string) => `limit:password:${userId}`

/** What the refusal says (429 TOO_MANY_PASSWORDS). */
export const TOO_MANY_PASSWORDS = tk('Too many wrong passwords. Wait a while (up to 15 minutes), then try again.')

let redis: Redis | null = null
const store = () => (redis ??= redisClient('Redis (password checks)'))

// Count this check in; refused (and not counted) past the most, with the seconds left (rounded up from the key's
// milliseconds, never under them: 0.10.0 F9a, as lib/rateLimit.ts' tooMany). A count with no end gets one.
const RESERVE = `
local n = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if n > tonumber(ARGV[1]) then
  redis.call('DECR', KEYS[1])
  local ttl = math.ceil(redis.call('PTTL', KEYS[1]) / 1000)
  if ttl < 1 then ttl = 1 end
  return -ttl
end
return n`

/** Reserve one check for this account: 0 when it may go ahead, else the seconds until it may (nothing was counted). */
export async function reservePasswordCheck(userId: string): Promise<number> {
  const n = Number(await store().eval(RESERVE, 1, key(userId), MAX_WRONG_PASSWORDS, PASSWORD_WINDOW_SECONDS))
  return n < 0 ? -n : 0
}

/** The reserved check was a wrong password: it stays counted, and the window runs from now. */
export async function passwordWasWrong(userId: string) {
  await store().expire(key(userId), PASSWORD_WINDOW_SECONDS)
}

/** The reserved check was right, or never ran: its reservation is given back. */
export async function passwordWasRight(userId: string) {
  await store().eval(`if (tonumber(redis.call('GET', KEYS[1]) or '0') > 0) then return redis.call('DECR', KEYS[1]) end return 0`, 1, key(userId))
}

/** The hash of this account's password, or null when it has none. */
export async function passwordHashOf(userId: string) {
  const [row] = await getDb().select({ hash: account.password }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, 'credential'))).limit(1)
  return row?.hash ?? null
}

export type PasswordAnswer = { ok: true } | { ok: false; wrong: true } | { ok: false; wrong: false; retryAfter: number }

/**
 * Check a password for a signed-in account, counted (see above). `verify` is Better Auth's (its context's
 * password.verify), so the hash is read the way it was written. An account with no password is a wrong one, uncounted.
 */
export async function checkPassword(userId: string, password: unknown, verify: (input: { hash: string; password: string }) => Promise<boolean>): Promise<PasswordAnswer> {
  if (typeof password !== 'string' || !password) return { ok: false, wrong: true }
  const hash = await passwordHashOf(userId)
  if (!hash) return { ok: false, wrong: true }
  const wait = await reservePasswordCheck(userId)
  if (wait) return { ok: false, wrong: false, retryAfter: wait }
  let right = false
  try {
    right = await verify({ hash, password })
  } finally {
    if (right) await passwordWasRight(userId)
    else await passwordWasWrong(userId)
  }
  return right ? { ok: true } : { ok: false, wrong: true }
}

/** The same check for Slandr's own routes (Confirm it's you, Deactivate, Delete everything I posted, a transfer). */
export async function routePassword(fastify: FastifyInstance, userId: string, password: unknown) {
  const { password: hashing } = await fastify.auth.$context
  return checkPassword(userId, password, hashing.verify)
}

// ------------------------------------------------------------------
// Signing in with a password (0.10.0, K1c; D7's floor): wrong passwords at POST /sign-in/email, counted before the hash
// is read and settled after, as above: 10 in 15 minutes for one email from one address, and 50 for one email from every
// address together. Past either, 429 TOO_MANY_PASSWORDS and nothing is hashed, until 15 minutes after the last one
// counted. An email with no account is counted and answered the same, so the answer says nothing about who has one. A
// completed password reset clears the email's counts (the owner's way back, with a passkey or a provider, which aren't
// counted). A named limit (lib/rateLimit.ts's namedLimitsOn): always on in production, like the other limits on signing in.
// ------------------------------------------------------------------

export const SIGN_IN_WRONG_PER_ADDRESS = 10
export const SIGN_IN_WRONG_PER_EMAIL = 50
// (the email as a sha256 of it trimmed and lower-cased: any length makes a key of one size, and none of its characters
// reach a key; fix round 1)
const emailKey = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
const signInKeys = (email: string, address: string) => {
  const e = emailKey(email)
  return [`limit:signin:${e}:${address}`, `limit:signin:${e}`]
}
// Both counted in, or neither: past either most, both given back, and the longer wait answered with whether this
// address's count was past its most (fix round 2: the refusal says which)
const RESERVE_BOTH = `
local a = redis.call('INCR', KEYS[1])
local b = redis.call('INCR', KEYS[2])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
if redis.call('TTL', KEYS[2]) < 0 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
if a > tonumber(ARGV[1]) or b > tonumber(ARGV[2]) then
  redis.call('DECR', KEYS[1])
  redis.call('DECR', KEYS[2])
  local wait = 1
  local here = 0
  if a > tonumber(ARGV[1]) then wait = math.max(wait, math.ceil(redis.call('PTTL', KEYS[1]) / 1000)); here = 1 end
  if b > tonumber(ARGV[2]) then wait = math.max(wait, math.ceil(redis.call('PTTL', KEYS[2]) / 1000)) end
  return {wait, here}
end
return {0, 0}`
const GIVE_BACK = `for i = 1, 2 do if (tonumber(redis.call('GET', KEYS[i]) or '0') > 0) then redis.call('DECR', KEYS[i]) end end return 0`

/**
 * Reserve one password sign-in for this email from this address: null when it may go ahead, else the seconds to wait
 * and whether the count for this address was the one full (else the email-wide one was).
 * `known` (lib/knownDevice.ts): a browser this account has signed in from isn't held by the email-wide count (its
 * sign-ins are still counted in it); the count for its address still holds it. The same when Instance admin → Sign-in
 * turns the email-wide count off (instance_settings.password_count_per_email): still counted, never held by it.
 */
export async function reserveSignIn(email: string, address: string, known = false): Promise<{ wait: number; here: boolean } | null> {
  const [wait, here] = (await store().eval(RESERVE_BOTH, 2, ...signInKeys(email, address), SIGN_IN_WRONG_PER_ADDRESS, known ? 1_000_000 : SIGN_IN_WRONG_PER_EMAIL, PASSWORD_WINDOW_SECONDS)) as [number, number]
  return Number(wait) > 0 ? { wait: Number(wait), here: Number(here) === 1 } : null
}

/** The reserved sign-in was a wrong password (or no such account): counted, the window from now. Anything else: given back. */
export async function settleSignIn(email: string, address: string, wrong: boolean) {
  const keys = signInKeys(email, address)
  if (wrong) await store().multi().expire(keys[0], PASSWORD_WINDOW_SECONDS).expire(keys[1], PASSWORD_WINDOW_SECONDS).exec()
  else await store().eval(GIVE_BACK, 2, ...keys)
}

/** A completed password reset: the email's counts go, from every address. */
export async function clearSignIns(email: string) {
  const [, all] = signInKeys(email, '')
  const r = store()
  let cursor = '0'
  const found: string[] = [all]
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', `${all}:*`, 'COUNT', 500)
    found.push(...keys)
    cursor = next
  } while (cursor !== '0')
  await r.del(...found)
}

/**
 * What a refused sign-in says (429 TOO_MANY_PASSWORDS at /sign-in/email): the wait, and the ways in meanwhile, by which
 * count was full (fix round 2): the email-wide one doesn't hold a browser that signed in before, this address's does;
 * and on an instance that sends no email, a reset is the Admins' to give.
 */
export const TOO_MANY_SIGN_INS = tk('Too many wrong passwords for this account. Wait up to 15 minutes, or reset your password. A browser where you’ve used your password before, a passkey or another way you sign in still works.')
export const TOO_MANY_SIGN_INS_HERE = tk('Too many wrong passwords for this account from this network. Wait up to 15 minutes, or reset your password. A passkey or another way you sign in still works.')
export const TOO_MANY_SIGN_INS_NO_EMAIL = tk('Too many wrong passwords for this account. Wait up to 15 minutes, or ask an Admin to help you reset your password. A passkey or another way you sign in still works.')

/** 429 TOO_MANY_PASSWORDS for a sign-in, with when to come back. */
export const sendTooManySignIns = (request: FastifyRequest, reply: FastifyReply, refused: { wait: number; here: boolean }, emailOn: boolean) =>
  reply.status(429).header('Retry-After', String(refused.wait)).send({
    error: request.t('Too many requests'), code: 'TOO_MANY_PASSWORDS',
    message: request.t(!emailOn ? TOO_MANY_SIGN_INS_NO_EMAIL : refused.here ? TOO_MANY_SIGN_INS_HERE : TOO_MANY_SIGN_INS),
  })

/** 429 TOO_MANY_PASSWORDS, with when to come back. */
export const sendTooManyPasswords = (request: FastifyRequest, reply: FastifyReply, retryAfter: number) =>
  reply.status(429).header('Retry-After', String(retryAfter)).send({ error: request.t('Too many requests'), code: 'TOO_MANY_PASSWORDS', message: request.t(TOO_MANY_PASSWORDS) })
