// The video meter off unless turned on (0.10.0 k11f): with voice and VIDEO_METER_SECRET set but VIDEO_METER unset, as
// setup's secret made ahead leaves an instance, the server doesn't expect the meter: no meter row's container, no
// `video-meter` problem on Health, the meter's endpoint answering 404 (meterOn). meter.test.mjs has it on.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:1/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-auth-secret-unit-auth-secret-unit'
process.env.LIVEKIT_API_KEY = 'unitkey'
process.env.LIVEKIT_API_SECRET = 'unit-secret-unit-secret-unit-secret-00'
process.env.VIDEO_METER_SECRET = 'meter-secret-meter-secret-meter-secret'
// unset, as setup leaves it (empty, so a .env nearby can't set it: dotenv never overrides what's set)
process.env.VIDEO_METER = ''
const { meterOn, meterSilent } = await import('../../src/lib/meter.ts')

test('k11f: a secret alone is not "on": the meter isn’t expected, so Health never says it isn’t answering', () => {
  assert.equal(meterOn(), false)
  const now = 1_000_000_000
  // a call for ten minutes and no ask ever: still nothing to say while the meter is off
  assert.equal(meterSilent(now, meterOn(), null, now - 600_000), false)
})
