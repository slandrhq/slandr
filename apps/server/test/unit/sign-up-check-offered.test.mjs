// hCaptcha not offered in 0.10.0 (k4d-hide, @slandr/shared's HCAPTCHA_OFFERED, lib/signUpCheck.ts): with deploy/.env's
// SIGN_UP_CHECK_PROVIDER=hcaptcha set, the server starts (config.ts takes the line), allows no provider, says once that
// the line is ignored, and an instance that saved hCaptcha with its keys asks Built in, naming no site key. The suites'
// own switch (SIGN_UP_CHECK_TEST_HCAPTCHA) is left unset here, as a release runs; sign-up-check-verdict.test.mjs sets it.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

// Only read (config.ts), never connected to; this file runs in a process of its own
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET = 'sign-up-check-offered-unit-tests-only-000000000'
process.env.SIGN_UP_CHECK_PROVIDER = 'hcaptcha'
delete process.env.SIGN_UP_CHECK_TEST_HCAPTCHA
process.env.NODE_ENV = 'test'
process.env.CLIENT_URL = 'https://chat.example.com'
const { HCAPTCHA_OFFERED } = await import('@slandr/shared')
const { encryptSecret } = await import('../../src/lib/secrets.ts')
const { config } = await import('../../src/config.ts')
const { SIGN_UP_CHECK_SECRET, allowedProvider, checkCounts, checkKind, hcaptchaOffered, ignoredProviderLine, signUpCheckInfo } = await import('../../src/lib/signUpCheck.ts')

const saved = { signUpCheck: 'hcaptcha', signUpCheckSiteKey: '2a8b6c1e-5d4f-4e3a-9b7c-0d1e2f3a4b5c', signUpCheckSecret: encryptSecret(`0x${'cd34'.repeat(10)}`, SIGN_UP_CHECK_SECRET) }

test('the switch is off in 0.10.0, and the line set doesn’t turn it on', () => {
  assert.equal(HCAPTCHA_OFFERED, false)
  assert.equal(config.SIGN_UP_CHECK_PROVIDER, 'hcaptcha')
  assert.equal(config.SIGN_UP_CHECK_TEST_HCAPTCHA, false)
  assert.equal(hcaptchaOffered(), false)
  assert.equal(allowedProvider(), null)
})

test('an instance that saved hCaptcha with its keys asks Built in (never Off), and the public answer names no site key', () => {
  assert.equal(checkKind(saved), 'altcha')
  assert.deepEqual(signUpCheckInfo(saved), { kind: 'altcha', siteKey: null })
  assert.equal(checkCounts(saved), true)
  assert.equal(checkKind({ ...saved, signUpCheck: 'off' }), 'off')
})

test('the line is named once at start as ignored', () => {
  assert.match(ignoredProviderLine() ?? '', /^SIGN_UP_CHECK_PROVIDER=hcaptcha is ignored in this version: hCaptcha isn’t offered as the sign-up check yet/)
})
