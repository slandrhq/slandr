// Better Auth's endpoints over HTTP (0.10.0, S61): every one it has with Slandr's plugins is on the open list or the
// closed one (lib/authPaths.ts), so a Better Auth upgrade that adds an endpoint fails here until someone chooses; and
// the list answers by method and path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { betterAuth } from 'better-auth'
import { genericOAuth, twoFactor } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { sealedIdTokens } from '../../src/lib/idTokens.ts'
import { CLOSED_AUTH_PATHS, OPEN_AUTH_PATHS, authPathOpen } from '../../src/lib/authPaths.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '../../src/lib/auth.ts'), 'utf8')

// The same plugins lib/auth.ts builds (checked below), with the options that open endpoints: email and password, Change
// email, Delete account
const PLUGINS = ['twoFactor', 'genericOAuth', 'sealedIdTokens', 'passkey']
const auth = betterAuth({
  baseURL: 'http://localhost:3000',
  secret: 'unit-tests-only-not-a-secret-at-all-0000',
  emailAndPassword: { enabled: true },
  user: { changeEmail: { enabled: true }, deleteUser: { enabled: true } },
  plugins: [twoFactor(), genericOAuth({ config: [] }), sealedIdTokens(), passkey({ rpID: 'localhost', rpName: 'Slandr', origin: 'http://localhost:3000' })],
})

/** The endpoints a request can reach: each with a path and not marked server-only, with its methods. */
function endpoints(api) {
  return Object.values(api)
    .filter((e) => e?.path && !e.options?.metadata?.SERVER_ONLY)
    .map((e) => ({ path: e.path, methods: [e.options?.method ?? 'GET'].flat() }))
}

test('lib/auth.ts builds exactly these plugins (the list here must follow it)', () => {
  const block = source.slice(source.indexOf('  plugins: ['), source.indexOf('...modulePlugins,'))
  const called = [...block.matchAll(/^\s{4}([a-zA-Z]+)\(/gm)].map((m) => m[1])
  assert.deepEqual(called, PLUGINS)
})

test('every endpoint Better Auth has is open or closed on purpose', () => {
  const closed = new Set(CLOSED_AUTH_PATHS)
  const open = new Set(OPEN_AUTH_PATHS.map(([, p]) => p))
  const neither = endpoints(auth.api).filter((e) => !open.has(e.path) && !closed.has(e.path)).map((e) => e.path)
  assert.deepEqual(neither, [], `on neither list in lib/authPaths.ts: ${neither.join(', ')}`)
})

test('a made-up endpoint on neither list is caught', () => {
  const closed = new Set(CLOSED_AUTH_PATHS)
  const open = new Set(OPEN_AUTH_PATHS.map(([, p]) => p))
  const upgraded = { ...auth.api, newThing: { path: '/new-thing', options: { method: 'POST' } } }
  assert.deepEqual(endpoints(upgraded).filter((e) => !open.has(e.path) && !closed.has(e.path)).map((e) => e.path), ['/new-thing'])
})

test('no path is both open and closed, and every open one exists', () => {
  const real = new Set(endpoints(auth.api).map((e) => e.path))
  for (const [, p] of OPEN_AUTH_PATHS) {
    assert.ok(!CLOSED_AUTH_PATHS.includes(p), p)
    assert.ok(real.has(p), `${p} is open but Better Auth has no such endpoint`)
  }
})

test('the open list answers by method and path', () => {
  const none = new Set()
  assert.equal(authPathOpen('POST', '/sign-in/email', none), true)
  assert.equal(authPathOpen('GET', '/sign-in/email', none), false)
  assert.equal(authPathOpen('GET', '/callback/google', none), true)
  assert.equal(authPathOpen('POST', '/callback/my-oidc', none), true)
  assert.equal(authPathOpen('GET', '/callback/a/b', none), false)
  assert.equal(authPathOpen('GET', '/list-sessions', none), false)
  assert.equal(authPathOpen('GET', '/list-sessions/', none), false)
  assert.equal(authPathOpen('POST', '/get-access-token', none), false)
  assert.equal(authPathOpen('GET', '/reset-password/abc', none), false)
  assert.equal(authPathOpen('POST', '/reset-password', none), true)
  assert.equal(authPathOpen('POST', '/sign-in/email/', none), true)
  assert.equal(authPathOpen('GET', '/LIST-SESSIONS', none), false)
  assert.equal(authPathOpen('POST', '/sso/saml2/callback', new Set(['/sso/saml2/callback'])), true)
  assert.equal(authPathOpen('POST', '/sso/saml2/callback/okta', new Set(['/sso/saml2/callback/:providerId'])), true)
  assert.equal(authPathOpen('POST', '/sso/saml2/callback/okta/x', new Set(['/sso/saml2/callback/:providerId'])), false)
})

// Each open path has its limit (0.10.0, K1c): Better Auth's limiter is off, and a path with no entry would count against
// authAccount by default, so a path opened later has to choose here
test('every open path names its limit (or the API ceiling alone), and every named limit exists', async () => {
  const { AUTH_LIMITS, authLimitOf } = await import('../../src/lib/authPaths.ts')
  const { LIMITS } = await import('../../src/lib/rateLimit.ts')
  const missing = OPEN_AUTH_PATHS.map(([m, p]) => `${m} ${p}`).filter((k) => !(k in AUTH_LIMITS))
  assert.deepEqual(missing, [], `open paths with no limit: ${missing.join(', ')}`)
  const extra = Object.keys(AUTH_LIMITS).filter((k) => !OPEN_AUTH_PATHS.some(([m, p]) => `${m} ${p}` === k))
  assert.deepEqual(extra, [], 'limits for paths that aren\'t open')
  for (const [k, name] of Object.entries(AUTH_LIMITS)) if (name !== null) assert.ok(name in LIMITS, `${k}: ${name} isn't a limit`)
  // Only the session, signing out, a provider's way back and Better Auth's own pages go with the API ceiling alone
  assert.deepEqual(Object.entries(AUTH_LIMITS).filter(([, n]) => n === null).map(([k]) => k).sort(),
    ['GET /callback/:id', 'GET /error', 'GET /get-session', 'GET /ok', 'POST /callback/:id', 'POST /sign-out'])
  assert.equal(authLimitOf('POST', '/sign-in/email', new Set()), 'signInEmail')
  // (fix round 1) signing up and signing in count per address whoever is signed in; every other named one per account
  const { SIGNED_OUT_LIMITS } = await import('../../src/lib/authPaths.ts')
  // (K4: signUpInvite, the backstop for a sign-up through an invite with a bound, per address too)
  assert.deepEqual([...SIGNED_OUT_LIMITS].sort(), ['authLink', 'authModule', 'resetRequest', 'signInEmail', 'signInProvider', 'signInStep', 'signUp', 'signUpInvite'])
  for (const path of ['POST /sign-up/email', 'POST /sign-in/email', 'POST /sign-in/social', 'POST /request-password-reset', 'POST /reset-password', 'GET /verify-email', 'POST /two-factor/verify-totp', 'POST /passkey/verify-authentication'])
    assert.ok(SIGNED_OUT_LIMITS.has(AUTH_LIMITS[path]), `${path} counts per address`)
  // (K4-D2: asking for your confirmation link again is signed in only, so it counts per account, never per address)
  for (const path of ['POST /change-password', 'POST /change-email', 'POST /delete-user', 'POST /link-social', 'POST /update-user', 'POST /send-verification-email'])
    assert.ok(!SIGNED_OUT_LIMITS.has(AUTH_LIMITS[path]), `${path} counts per account`)
  assert.equal(authLimitOf('GET', '/callback/discord', new Set()), null)
  assert.equal(authLimitOf('POST', '/sso/saml2/callback/uni', new Set(['/sso/saml2/callback/:providerId'])), 'authModule')
})

// A deactivated account changes nothing of itself through Better Auth (0.10.0 F9, "W0-4, extended"): each refused path is
// an open one (a closed one is 404 for everyone already), and the ways out and back stay open
test('a deactivated account loses these open paths, and keeps its ways out and back', async () => {
  const { DEACTIVATED_CLOSED, deactivatedClosed } = await import('../../src/lib/authPaths.ts')
  for (const [m, p] of DEACTIVATED_CLOSED) assert.ok(OPEN_AUTH_PATHS.some(([om, op]) => om === m && op === p), `${m} ${p} isn't open`)
  assert.deepEqual(DEACTIVATED_CLOSED.map(([m, p]) => `${m} ${p}`).sort(), [
    'GET /passkey/generate-register-options', 'POST /change-email', 'POST /link-social', 'POST /passkey/delete-passkey',
    'POST /passkey/update-passkey', 'POST /passkey/verify-registration', 'POST /two-factor/disable', 'POST /two-factor/enable',
    'POST /two-factor/generate-backup-codes', 'POST /unlink-account', 'POST /update-user'])
  for (const [m, p] of [['GET', '/get-session'], ['POST', '/sign-out'], ['POST', '/sign-in/email'], ['POST', '/change-password'],
    ['POST', '/delete-user'], ['POST', '/reset-password'], ['GET', '/verify-email'], ['POST', '/two-factor/verify-totp'],
    ['GET', '/passkey/list-user-passkeys'], ['GET', '/passkey/generate-authenticate-options'], ['GET', '/callback/discord']])
    assert.equal(deactivatedClosed(m, p), false, `${m} ${p} stays open`)
  assert.equal(deactivatedClosed('POST', '/update-user/'), true)
  assert.equal(deactivatedClosed('post', '/change-email'), true)
  assert.equal(deactivatedClosed('GET', '/update-user'), false)
})
