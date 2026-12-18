// The sign-up check's rows (0.10.0, K4; lib/authPaths.ts's AUTH_CHECKS): every open path of Better Auth's says whether
// it asks the check, so a path opened later has to choose; the three that ask are there; and every way to make an
// account or have the instance mail a typed address (as the code had them when K4 was planned) is either asked or
// skipped with why.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTH_CHECKS, OPEN_AUTH_PATHS, authCheckOf } from '../../src/lib/authPaths.ts'

const open = OPEN_AUTH_PATHS.map(([m, p]) => `${m} ${p}`)

test('every open path has a row, and no row is for a path that isn’t open', () => {
  assert.deepEqual(open.filter((k) => !(k in AUTH_CHECKS)), [], 'open paths with no row in AUTH_CHECKS')
  assert.deepEqual(Object.keys(AUTH_CHECKS).filter((k) => !open.includes(k)), [], 'rows for paths that aren’t open')
})

test('the three that ask, and only those', () => {
  const asking = Object.entries(AUTH_CHECKS).filter(([, v]) => typeof v === 'string')
  assert.deepEqual(Object.fromEntries(asking), {
    'POST /sign-up/email': 'sign-up',
    'POST /send-verification-email': 'signed-in',
    'POST /request-password-reset': 'reset',
  })
})

// The paths that make an account or mail an address someone typed (found in the code): each asks, or is
// skipped with a reason
const MAKES_OR_MAILS = ['POST /sign-up/email', 'POST /sign-in/social', 'GET /callback/:id', 'POST /callback/:id', 'POST /request-password-reset', 'POST /send-verification-email', 'POST /change-email']

test('every path that makes an account or mails a typed address asks, or says why not', () => {
  for (const k of MAKES_OR_MAILS) {
    const row = AUTH_CHECKS[k]
    assert.ok(typeof row === 'string' || (row && typeof row.skip === 'string' && row.skip.length > 20), `${k}: neither asked nor skipped with why`)
  }
  // …and nothing else is skipped (a skip is a reason for one of those, not a way out of the check)
  const skipped = Object.entries(AUTH_CHECKS).filter(([, v]) => v && typeof v === 'object').map(([k]) => k)
  assert.deepEqual(skipped.filter((k) => !MAKES_OR_MAILS.includes(k)), [])
})

test('the lookup answers by method and path, as the allowlist does', () => {
  assert.equal(authCheckOf('POST', '/sign-up/email'), 'sign-up')
  assert.equal(authCheckOf('post', '/sign-up/email/'), 'sign-up')
  assert.equal(authCheckOf('GET', '/sign-up/email'), null)
  assert.equal(authCheckOf('POST', '/request-password-reset'), 'reset')
  assert.equal(authCheckOf('POST', '/send-verification-email'), 'signed-in')
  assert.equal(authCheckOf('POST', '/sign-in/email'), null)
  assert.equal(authCheckOf('GET', '/callback/google'), null)
  assert.equal(authCheckOf('POST', '/sso/saml2/callback'), null)
})
