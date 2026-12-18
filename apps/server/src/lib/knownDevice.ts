import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { account, getDb, user } from '../db/index.js'
import { config } from '../config.js'
import { rootSecrets } from './secrets.js'

/**
 * A browser this account has signed in from (0.10.0, K1: the device pass). The email-wide count of wrong passwords at
 * sign-in (lib/passwordChecks.ts: 50 in 15 minutes from every address) is one a stranger with a handful of addresses can
 * keep full, which would keep the owner out too; a sign-in from a browser that carries this account's pass isn't held by
 * it (the count for its own address still is, and its wrong passwords still count).
 *
 * The pass is a cookie of Slandr's own, not ban evasion's device mark (lib/evasion.ts and the app's lib/deviceMark.ts:
 * that one is a random id the page keeps in its storage, readable by the page and sent only after signing in, and the
 * server keeps only an HMAC of it on a session; none of that can be read before a sign-in or vouches for an account).
 * HttpOnly, SameSite=Lax, Path=/, a year; `__Host-` and Secure on https. Up to four accounts in one browser, the newest
 * first. Each entry is sealed (AES-256-GCM, its key derived from BETTER_AUTH_SECRET under its own label, the instance's
 * URL bound in as the seal's additional data): it can't be read, made for another account or another instance, or
 * altered. It holds the account's id and when it was given.
 *
 * Given only when the right password was typed (fix rounds 3 and 4): a password sign-in whose answer
 * carries a session for that account, or, with 2FA on, the right code that completes a sign-in which began with the
 * right password (routes/auth carries that through the step); a sign-up whose answer carries a session for the new
 * account; a password change (the current one checked), to the browser that made it; and after a completed reset (the
 * link is its own proof). Never for a session alone (a signed-in page asking for it), a passkey or a sign-in provider:
 * those aren't held by the password count anyway. Signing out takes this account's entry out of the browser's pass (a shared or lab computer); a
 * session that just runs out leaves it.
 *
 * Ignored unless it was given after both the account's password last changed (the credential account's updated time,
 * which a change and a reset set) and its sessions were last signed out (user.sessions_revoked_at, migration 0147: set
 * by signing a device or every other device out, Better Auth's revoke paths, a new password that signs the others out,
 * a reset, turning 2FA off, removing an encryption device that ends its sign-in, and deactivation; the rule the 2FA
 * trusted devices keep, Security.tsx). "Given" is when the request that gave it began (plugins/auth.ts stamps
 * it before the session is read), so a sign-in that was under way as the sessions were signed out doesn't count. The
 * revoked time and the password's change and reset times are the database's own clock (lib/auth.ts writes them with
 * now()); the credential account's time at sign-up is Better Auth's adapter's, the API's clock. A pass given less than
 * SKEW_MS after either time is ignored too, for the clocks of several API processes that may not agree: a password
 * sign-in within about 2 s of a password change, a reset or a sign-out of other devices gives a pass that doesn't count
 * (the next password sign-in gives one that does). A sign-up, a password change and a reset stamp their own pass just
 * past the time they set themselves (freshPassLine), so theirs counts. A pass for an account deleted counts for nothing at
 * sign-in either; a deactivated account's counts (deactivating forgets its passes, lib/deactivation.ts).
 */

const HTTPS = config.BETTER_AUTH_URL.startsWith('https://')
export const PASS_COOKIE = HTTPS ? '__Host-slandr.known' : 'slandr.known'
const MAX_AGE = 365 * 86_400
const MOST = 4
// Sealed under the current secret; opened under it or an earlier one still listed (BETTER_AUTH_PREVIOUS_SECRETS, 0.10.0 S97)
const keys = rootSecrets().map((secret) => Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), Buffer.from('slandr known device seal'), 32)))
const key = keys[0]
const BOUND = Buffer.from(`slandr.known ${config.BETTER_AUTH_URL}`, 'utf8')
const ID = /^[A-Za-z0-9_-]{1,64}$/
const SEALED = /^[A-Za-z0-9_-]{40,160}$/
/** How far apart two API processes' clocks may be: a pass given within this of a revocation or a new password is ignored. */
export const SKEW_MS = 2000

type Entry = { id: string; given: number; sealed: string }

function seal(id: string, given: number) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(BOUND)
  const body = Buffer.concat([cipher.update(`${id}.${given}`, 'utf8'), cipher.final()])
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url')
}

function open(sealed: string): Entry | null {
  if (!SEALED.test(sealed)) return null
  const raw = Buffer.from(sealed, 'base64url')
  if (raw.length < 12 + 16 + 3) return null
  for (const k of keys) {
    try {
      // nosemgrep: javascript.node-crypto.security.gcm-no-tag-length.gcm-no-tag-length (the tag is the last 16 bytes, the length checked above)
      const decipher = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12)).setAAD(BOUND)
      decipher.setAuthTag(raw.subarray(raw.length - 16))
      const [id, given] = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8').split('.')
      if (!id || !ID.test(id) || !/^\d{1,15}$/.test(given ?? '')) return null
      return { id, given: Number(given), sealed }
    } catch { /* not under this one */ }
  }
  return null
}

/**
 * The entries of this request's pass that open with this instance's key and haven't run out. Every copy of the cookie
 * is read and any valid entry counts (fix round 2): on http another site on the same host can set a cookie of the same
 * name, and taking only the first would let it hide the real one.
 */
function entriesOf(header: string | string[] | undefined): Entry[] {
  const copies = (Array.isArray(header) ? header.join('; ') : header ?? '').split(';').map((p) => p.trim()).filter((p) => p.startsWith(`${PASS_COOKIE}=`))
  const oldest = Date.now() - MAX_AGE * 1000
  const out: Entry[] = []
  for (const copy of copies.slice(0, 8)) {
    for (const part of copy.slice(PASS_COOKIE.length + 1).split('~').slice(0, MOST)) {
      const e = open(part)
      if (e && e.given > oldest && !out.some((o) => o.id === e.id && o.given >= e.given)) out.push(e)
    }
  }
  return out
}

/** Since when this account's passes count: its password's last change, or its sessions' last signing out (ms; 0 when neither). */
export async function passesSince(userId: string): Promise<number> {
  const [row] = await getDb()
    .select({ revoked: user.sessionsRevokedAt, password: account.updatedAt })
    .from(user)
    .leftJoin(account, and(eq(account.userId, user.id), eq(account.providerId, 'credential')))
    .where(eq(user.id, userId))
    .limit(1)
  return Math.max(row?.revoked?.getTime() ?? 0, row?.password?.getTime() ?? 0)
}

/** Whether this request carries a valid pass for this account (its database row read only when it carries an entry for it). */
export async function knownFor(header: string | string[] | undefined, userId: string) {
  const mine = entriesOf(header).filter((e) => e.id === userId)
  if (!mine.length) return false
  const since = await passesSince(userId)
  return mine.some((e) => e.given > since + SKEW_MS)
}

const line = (entries: string[]) => entries.length
  ? `${PASS_COOKIE}=${entries.join('~')}; Max-Age=${MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${HTTPS ? '; Secure' : ''}`
  : `${PASS_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${HTTPS ? '; Secure' : ''}`

/**
 * The Set-Cookie line that gives this account a new pass, given at `given` (ms: when the request began), keeping the
 * others this browser holds (one each, newest first).
 */
export function passLine(header: string | string[] | undefined, userId: string, given: number) {
  if (!ID.test(userId) || !Number.isSafeInteger(given) || given <= 0) return null
  const kept = [...new Map(entriesOf(header).filter((e) => e.id !== userId).sort((a, b) => b.given - a.given).map((e) => [e.id, e.sealed] as const)).values()]
  return line([seal(userId, given), ...kept].slice(0, MOST))
}

/**
 * A pass stamped just past the account's own latest change (a sign-up, a password change, a completed reset: each sets
 * that time itself in the same request, and proves the password or the link), so it counts.
 */
export async function freshPassLine(header: string | string[] | undefined, userId: string) {
  return passLine(header, userId, Math.max(Date.now(), (await passesSince(userId)) + SKEW_MS + 1))
}

/** Signing out: the Set-Cookie line that takes this account's entry out (the cookie gone when it was the only one), or null when it had none. */
export function passWithout(header: string | string[] | undefined, userId: string) {
  const all = entriesOf(header)
  if (!all.some((e) => e.id === userId)) return null
  const kept = [...new Map(all.filter((e) => e.id !== userId).sort((a, b) => b.given - a.given).map((e) => [e.id, e.sealed] as const)).values()]
  return line(kept.slice(0, MOST))
}

/** Every pass this account has been given stops counting (its sessions signed out: see above for when). */
export async function forgetPasses(userId: string) {
  await getDb().update(user).set({ sessionsRevokedAt: sql`now()` }).where(eq(user.id, userId))
}
