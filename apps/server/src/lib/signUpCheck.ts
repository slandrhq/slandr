import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { createHash } from 'node:crypto'
import { createChallenge, extractParams, verifySolution } from 'altcha-lib'
import type { Challenge } from 'altcha-lib/types'
import { HCAPTCHA_OFFERED, tk, type SignUpCheckKind, type SignUpCheckPurpose } from '@slandr/shared'
import { config } from '../config.js'
import { decryptSecret, derivedKey } from './secrets.js'
import { getInstanceSettings } from './instance.js'
import { addressKey, allowed, tooMany } from './rateLimit.js'

/**
 * The sign-up check (0.10.0, K4; Instance admin → Access). Built in, it is ALTCHA's proof of work (altcha-lib's v1
 * challenges): the server hands out a challenge, the SHA-256 of a random salt and a number picked from 1 to CHECK_RANGE,
 * signed with a key of its own; the person's device tries numbers until one hashes to it, and sends that answer with the
 * sign-up or the forgotten-password request (the X-Slandr-Check header, routes/auth and routes/passwordResets). The
 * answer is checked here, for its purpose and its time, and kept as spent in Redis until it would have expired, so it
 * passes once. Nothing is stored for a challenge handed out: it carries its own signature, purpose and end.
 *
 * Proof of work is a cost, not a wall: a script that solves pays a few milliseconds of a core for each answer, which a
 * phone pays in about a second. What it stops is a script that doesn't solve at all, and every answer is single-use and
 * short-lived; the per-address counts, invites' bounds and email confirmation are what limit a farm.
 */

/** The range a challenge's number is picked from (K4-D5: fixed, not a setting). Half of it is tried on average. */
export const CHECK_RANGE = 200_000
/** How long a challenge can be answered, in seconds */
export const CHECK_SECONDS = 600
/** The words of the refusal, for a wrong, expired or spent answer */
export const CHECK_REFUSED = tk("The check that you're a person didn't come through. Try again.")
/**
 * The words for no answer at all (0.10.0 k4c, K4C-D4: the same code, SIGN_UP_CHECK): a page or an app older than the
 * check, which sends none, so trying again never helps. A 0.9.21 app shows the server's words on its sign-up forms as
 * they come (its Forgot password says only "Something went wrong").
 */
export const CHECK_MISSING = tk("This page is older than the server, so it can’t do the sign-up check. Close it and open it again (or choose Reload on the update notice); in the desktop app, choose Quit Slandr on its tray icon and open it again to update. Then try again.")
/** Why a request didn't pass the check: no answer at all, or one that doesn't pass */
export type CheckFailure = 'missing' | 'failed' | 'limited' | 'unreachable' | 'keys'

/** Outside production, the suites may make challenges easier and shorter-lived (SIGN_UP_CHECK_TEST_ENDPOINTS) */
const TEST_KEY = 'slandr:test:sign-up-check'
// The key that signs challenges, derived from BETTER_AUTH_SECRET under a purpose of its own: nothing to store, and a new
// secret only voids the challenges in flight
const HMAC_KEY = derivedKey('sign-up-check').toString('hex')

/**
 * An outside provider (0.10.0 k4d): hCaptcha, with the instance's own keys, while deploy/.env's SIGN_UP_CHECK_PROVIDER
 * allows it (the web image's policies admit its origins only then, and only in /sign-up-check.html, the sandboxed frame
 * its widget runs in). Cloudflare Turnstile isn't offered: it doesn't run in a sandboxed frame (the k4d trial, K4D-D2).
 */
export const PROVIDERS = ['hcaptcha'] as const
export type Provider = (typeof PROVIDERS)[number]
/** The purpose the provider's secret key is sealed under (lib/secrets.ts) */
export const SIGN_UP_CHECK_SECRET = 'sign-up-check-secret'
/** hCaptcha's published test pair (docs.hcaptcha.com, "Test Keys"): every token passes, and its hostname is "dummy-key-pass" */
export const HCAPTCHA_TEST_SITE_KEY = '10000000-ffff-ffff-ffff-000000000001'
export const HCAPTCHA_TEST_SECRET = '0x0000000000000000000000000000000000000000'
const SITEVERIFY = 'https://api.hcaptcha.com/siteverify'
/** How long the server waits for the provider's answer (K4-D6: one that can't be reached refuses) */
export const VERIFY_TIMEOUT_MS = 5000
/** A site key: hCaptcha's are UUIDs */
export const SITE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A secret key: hCaptcha's older ones are 0x and 40 hex digits, its newer ones ES_ and letters and digits */
export const SECRET_KEY = /^(0x[0-9a-fA-F]{40}|ES_[0-9A-Za-z]{20,80})$/

/**
 * Whether hCaptcha is offered at all (0.10.0 k4d-hide): @slandr/shared's HCAPTCHA_OFFERED, false in 0.10.0, or turned on
 * for the suites outside production (SIGN_UP_CHECK_TEST_HCAPTCHA). Not offered, no instance asks it, whatever it saved
 * or deploy/.env says: checkKind gives Built in, as with the line taken out.
 */
export const hcaptchaOffered = (): boolean => HCAPTCHA_OFFERED || config.SIGN_UP_CHECK_TEST_HCAPTCHA

/** The provider deploy/.env allows, if any (config.ts refuses any other value at start), while one is offered at all */
export const allowedProvider = (): Provider | null => (hcaptchaOffered() && config.SIGN_UP_CHECK_PROVIDER === 'hcaptcha' ? 'hcaptcha' : null)

/** The line said once at start (app.ts) while deploy/.env sets SIGN_UP_CHECK_PROVIDER=hcaptcha and hCaptcha isn't offered */
export const ignoredProviderLine = (): string | null =>
  config.SIGN_UP_CHECK_PROVIDER === 'hcaptcha' && !hcaptchaOffered()
    ? 'SIGN_UP_CHECK_PROVIDER=hcaptcha is ignored in this version: hCaptcha isn’t offered as the sign-up check yet, so Control panel → Access offers Off and Built in, and an instance that chose hCaptcha asks Built in, its keys kept (docs/admins/sign-up-check.md)'
    : null

type CheckSettings = { signUpCheck: string; signUpCheckSiteKey?: string | null; signUpCheckSecret?: string | null }

/**
 * Which check an instance asks now. hCaptcha while it's chosen, deploy/.env still allows it and both keys are kept;
 * chosen but no longer allowed (the line removed, or hCaptcha not offered in this version), or without its keys, Built
 * in: never Off, so taking the line away never leaves sign-up unchecked.
 */
export function checkKind(settings: CheckSettings): Extract<SignUpCheckKind, 'off' | 'altcha' | 'hcaptcha'> {
  if (settings.signUpCheck === 'off') return 'off'
  if (settings.signUpCheck === 'hcaptcha' && allowedProvider() === 'hcaptcha' && settings.signUpCheckSiteKey && settings.signUpCheckSecret) return 'hcaptcha'
  return 'altcha'
}

/**
 * Whether a request that got past the check counts as checked, for the per-address counts that grow with
 * API_REQUESTS_PER_ADDRESS while one is asked (K4-D2): not while it's Off, nor with hCaptcha's published test keys, whose
 * secret passes every token (read round 1, N5).
 */
export function checkCounts(settings: CheckSettings): boolean {
  const kind = checkKind(settings)
  if (kind === 'off') return false
  return kind !== 'hcaptcha' || decryptSecret(settings.signUpCheckSecret ?? null, SIGN_UP_CHECK_SECRET) !== HCAPTCHA_TEST_SECRET
}

/** The public instance answer's field: which check to draw, and the provider's site key (none for Off and Built in) */
export const signUpCheckInfo = (settings: CheckSettings) => {
  const kind = checkKind(settings)
  return { kind, siteKey: kind === 'hcaptcha' ? (settings.signUpCheckSiteKey ?? null) : null }
}

/** Where the provider's answer is asked: its siteverify, or the suites' stand-in (outside production only) */
async function siteverifyUrl(fastify: FastifyInstance) {
  if (config.SIGN_UP_CHECK_TEST_ENDPOINTS !== 'on') return SITEVERIFY
  try {
    const at = (JSON.parse((await fastify.redis.get(TEST_KEY)) ?? '{}') as { siteverify?: unknown }).siteverify
    return typeof at === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(at) ? at : SITEVERIFY
  } catch {
    return SITEVERIFY
  }
}

/** The range and the life a challenge gets: the fixed ones, or the suites' (outside production only) */
async function shape(fastify: FastifyInstance) {
  const fixed = { range: CHECK_RANGE, seconds: CHECK_SECONDS }
  if (config.SIGN_UP_CHECK_TEST_ENDPOINTS !== 'on') return fixed
  try {
    const raw = await fastify.redis.get(TEST_KEY)
    if (!raw) return fixed
    const set = JSON.parse(raw) as { range?: unknown; seconds?: unknown }
    const within = (v: unknown, lo: number, hi: number) => (Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : undefined)
    return { range: within(set.range, 1, 10_000_000) ?? fixed.range, seconds: within(set.seconds, 1, CHECK_SECONDS) ?? fixed.seconds }
  } catch {
    return fixed
  }
}

/** A new challenge for one purpose: what the app solves (algorithm, challenge, maxnumber, salt, signature) */
export async function newChallenge(fastify: FastifyInstance, purpose: SignUpCheckPurpose): Promise<Challenge> {
  const { range, seconds } = await shape(fastify)
  return createChallenge({ hmacKey: HMAC_KEY, maxnumber: range, expires: new Date(Date.now() + seconds * 1000), params: { for: purpose } })
}

const HEX64 = /^[0-9a-f]{64}$/

/**
 * Whether a request's answer passes for this purpose, spending it: an answer passes once, also when it is sent many times
 * at once (Redis's SET NX decides). Anything malformed, wrong, signed by another key, for the other purpose or past its
 * time fails, before Redis is asked.
 */
export async function answerPasses(fastify: FastifyInstance, header: string | string[] | undefined, purpose: SignUpCheckPurpose): Promise<boolean> {
  if (typeof header !== 'string' || !header || header.length > 2048) return false
  let payload: unknown
  try { payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) } catch { return false }
  if (!payload || typeof payload !== 'object') return false
  const { algorithm, challenge, number, salt, signature } = payload as Record<string, unknown>
  // (only SHA-256, the algorithm challenges are made with; and a number in the widest range the suites may ask)
  if (algorithm !== 'SHA-256' || typeof challenge !== 'string' || !HEX64.test(challenge) || typeof signature !== 'string' || !HEX64.test(signature)) return false
  if (typeof salt !== 'string' || salt.length > 256 || !Number.isSafeInteger(number) || (number as number) < 0 || (number as number) > 10_000_000) return false
  const params = extractParams({ algorithm, challenge, salt, signature })
  const expires = Number(params.expires)
  if (params.for !== purpose || !Number.isSafeInteger(expires)) return false
  const left = expires - Math.floor(Date.now() / 1000)
  if (left <= 0) return false
  if (!(await verifySolution({ algorithm, challenge, number: number as number, salt, signature }, HMAC_KEY, true))) return false
  return (await fastify.redis.set(`check:spent:${signature}`, '1', 'EX', left + 60, 'NX')) === 'OK'
}

/** The provider's error codes that say its keys are wrong, not the person's token (docs.hcaptcha.com's list) */
const KEY_CODES = new Set(['missing-input-secret', 'invalid-input-secret', 'sitekey-secret-mismatch', 'invalid-sitekey'])
/** What hCaptcha answers when its test pair is half used ("you used a testing sitekey but not its matching secret"). The
 * token sets it off, not the instance's keys: anyone can send the test widget's published token. So it's the keys'
 * fault only while the instance's own site key is the test one (an Admin's mix-up, shown on Access); otherwise it's a
 * refused token (read round 1, S1: a stranger could raise Access's alarm and an error in Health with it). */
const TEST_PAIR_CODES = new Set(['not-using-dummy-secret', 'not-using-dummy-passcode'])
// (in lower case: a site key saved before read round 2's N1 may have kept the capitals it was typed in)
const keysFault = (code: string, siteKey: string | null | undefined) => KEY_CODES.has(code) || (TEST_PAIR_CODES.has(code) && siteKey?.toLowerCase() === HCAPTCHA_TEST_SITE_KEY)
/** The most of siteverify's answer that's read: it's a few hundred bytes; more is refused as no answer (read round 1, N1) */
export const ANSWER_MAX_BYTES = 16 * 1024
/** Where the last time the provider refused the instance's own keys is kept, for Access (cleared by a pass or a save) */
export const KEYS_REFUSED = 'check:keys-refused'
/** A token as the provider makes them: letters, digits and a few marks, a few kilobytes at most */
const TOKEN = /^[A-Za-z0-9._-]{1,8192}$/

/** What the provider said of a token: it passes, it doesn't, it couldn't be asked, or it refused the instance's keys */
export type ProviderVerdict = { ok: true } | { ok: false; why: 'refused' | 'unreachable' | 'keys'; codes?: string[] }

/** Ask the provider's siteverify about a token, within VERIFY_TIMEOUT_MS. Nothing but the secret, the token and the site
 * key is sent: never the person's address (K4D-D3). */
export async function askProvider(fastify: FastifyInstance, secret: string, token: string, siteKey: string | null): Promise<{ success?: unknown; hostname?: unknown; 'error-codes'?: unknown } | null> {
  const body = new URLSearchParams({ secret, response: token, ...(siteKey && { sitekey: siteKey }) })
  try {
    const res = await fetch(await siteverifyUrl(fastify), { method: 'POST', body, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS), redirect: 'error' })
    if (!res.ok || !res.body) return null
    // (read up to ANSWER_MAX_BYTES and no further, whatever Content-Length says: a bigger answer isn't one)
    const reader = res.body.getReader()
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > ANSWER_MAX_BYTES) { await reader.cancel().catch(() => {}); return null }
      parts.push(value)
    }
    const json = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown
    return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const codesOf = (answer: { 'error-codes'?: unknown }) => (Array.isArray(answer['error-codes']) ? answer['error-codes'].filter((c): c is string => typeof c === 'string').slice(0, 10) : [])

/**
 * Whether a provider's token passes: spent first in the instance's own record (Redis's SET NX, kept 15 minutes, past
 * the token's 2: a token passes once here, also when it's sent twice at once, whatever the provider's eventually
 * consistent record says; not with hCaptcha's test secret, which passes everything), then the provider asked. It passes on `success` with the hostname of CLIENT_URL (hCaptcha's test secret
 * alone answers "dummy-key-pass" for every site, so its hostname isn't asked). The provider refusing the keys themselves
 * is kept for Access and logged as an error (Health → Recent errors).
 */
export async function providerVerdict(fastify: FastifyInstance, settings: CheckSettings, token: string): Promise<ProviderVerdict> {
  if (!TOKEN.test(token)) return { ok: false, why: 'refused' }
  const secret = decryptSecret(settings.signUpCheckSecret ?? null, SIGN_UP_CHECK_SECRET)
  if (!secret) return { ok: false, why: 'keys', codes: ['unreadable-secret'] }
  // (hCaptcha's test pair hands every widget the same token, and its secret passes any token: keeping it spent would
  // let one sign-up through each 15 minutes and stop nothing, so the test secret alone skips the record)
  if (secret !== HCAPTCHA_TEST_SECRET) {
    const spent = await fastify.redis.set(`check:spent:p:${createHash('sha256').update(token).digest('hex')}`, '1', 'EX', 900, 'NX')
    if (spent !== 'OK') return { ok: false, why: 'refused' }
  }
  const answer = await askProvider(fastify, secret, token, settings.signUpCheckSiteKey ?? null)
  if (!answer) return { ok: false, why: 'unreachable' }
  const codes = codesOf(answer)
  if (answer.success === true) {
    const host = new URL(config.CLIENT_URL).hostname
    if (secret !== HCAPTCHA_TEST_SECRET && answer.hostname !== host) return { ok: false, why: 'refused', codes: ['hostname'] }
    void fastify.redis.del(KEYS_REFUSED).catch(() => {})
    return { ok: true }
  }
  if (codes.some((c) => keysFault(c, settings.signUpCheckSiteKey))) {
    fastify.log.error({ codes }, 'hCaptcha refused the sign-up check\'s keys: sign-ups and reset requests are refused until an Admin replaces them (Control panel → Access → Sign-up check)')
    await fastify.redis.set(KEYS_REFUSED, JSON.stringify({ at: new Date().toISOString(), codes }), 'EX', 30 * 86400).catch(() => {})
    return { ok: false, why: 'keys', codes }
  }
  return { ok: false, why: 'refused', codes }
}

/**
 * Why this request may not go on, or null when it may: the instance asks no check, or its answer passes (and is spent).
 * 'missing' when it sent no X-Slandr-Check at all (an older page or app), 'failed' for an answer that doesn't pass;
 * with a provider, 'limited' (this address asked the provider too often), 'unreachable' (no answer within 5 s, K4-D6)
 * and 'keys' (the provider refused the instance's own keys).
 */
export async function checkFailure(request: FastifyRequest, purpose: SignUpCheckPurpose, settings?: CheckSettings): Promise<CheckFailure | null> {
  const s = settings ?? (await getInstanceSettings(request.server.db))
  const kind = checkKind(s)
  if (kind === 'off') return null
  const header = request.headers['x-slandr-check']
  if (header === undefined || header === '') return 'missing'
  if (kind === 'altcha') return (await answerPasses(request.server, header, purpose)) ? null : 'failed'
  if (typeof header !== 'string') return 'failed'
  // Each answer asked of the provider counts for its address (signUpVerify), before the provider is asked: made-up
  // tokens from one address cost the provider's API no more than that count
  if (!(await allowed(request.server, 'signUpVerify', `ip:${addressKey(request.ip)}`))) return 'limited'
  const verdict = await providerVerdict(request.server, s, header)
  return verdict.ok ? null : verdict.why === 'refused' ? 'failed' : verdict.why
}

/** The words when the provider couldn't be reached in time (K4-D6), and when it refused the instance's own keys */
export const CHECK_UNREACHABLE = tk('The sign-up check couldn’t be reached. Try again in a minute.')
export const CHECK_KEYS = tk('The sign-up check isn’t working on this instance right now, so it can’t take sign-ups or reset requests. Its Admins can see why on Access. Try again later.')

/**
 * The refusal, before anything is read, hashed or written: 400 SIGN_UP_CHECK for no answer or one that doesn't pass, in
 * the asker's words; 503 SIGN_UP_CHECK_UNAVAILABLE when the provider couldn't be asked or refused the keys (trying again
 * with a new token doesn't help); 429 for an address asking the provider too often.
 */
export const refuseUnchecked = async (request: FastifyRequest, reply: FastifyReply, why: CheckFailure) => {
  if (why === 'limited') return tooMany(request.server, reply, 'signUpVerify', `ip:${addressKey(request.ip)}`)
  if (why === 'unreachable' || why === 'keys') {
    return reply.status(503).send({ error: request.t('Service unavailable'), code: 'SIGN_UP_CHECK_UNAVAILABLE', message: request.t(why === 'keys' ? CHECK_KEYS : CHECK_UNREACHABLE) })
  }
  return reply.status(400).send({ error: request.t('Bad request'), code: 'SIGN_UP_CHECK', message: request.t(why === 'missing' ? CHECK_MISSING : CHECK_REFUSED) })
}
