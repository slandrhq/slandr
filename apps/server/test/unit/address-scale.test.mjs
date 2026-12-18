// 0.10.0, the seams batch: the signed-out per-address limits grow with API_REQUESTS_PER_ADDRESS over its 600 (SCALED),
// the links in emails among them; signing up only while the sign-up check is on; a bot's count never.
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.API_REQUESTS_PER_ADDRESS = '3600'
const { limitMax, LIMITS } = await import('../../src/lib/rateLimit.ts')

test('at 3600 each signed-out per-address limit is six times its own figure', () => {
  for (const n of ['authLink', 'signInEmail', 'signInProvider', 'signInStep', 'authModule', 'invitePreview', 'signUpChallenge', 'signUpInvite']) {
    assert.equal(limitMax(n, 'ip:203.0.113.1'), LIMITS[n].max * 6, n)
  }
})

test('signing up grows only while the sign-up check is on, and a bot\'s count never', () => {
  assert.equal(limitMax('signUp', 'ip:203.0.113.1'), 10)
  assert.equal(limitMax('signUp', 'ip:203.0.113.1', true), 60)
  assert.equal(limitMax('authLink', 'bot:x'), 50)
})
