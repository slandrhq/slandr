// The sign-up check's verdict on an hCaptcha token (0.10.0 k4d, lib/signUpCheck.ts), against a stand-in siteverify of
// this file's own: which of hCaptcha's codes are the instance's keys' fault (read round 1, S1: the test pair's codes are
// set off by the token, so they're the keys' only while the instance's own site key is the test one), how much of the
// answer is read (N1: a few kilobytes; a bigger answer is no answer), and which sign-ups count as checked (N5: not with
// hCaptcha's published test keys, whose secret passes every token).
//   pnpm --filter @slandr/server test:unit
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

// Only read (config.ts), never connected to; this file runs in a process of its own
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET = 'sign-up-check-verdict-unit-tests-only-000000000'
process.env.SIGN_UP_CHECK_PROVIDER = 'hcaptcha'
// (hCaptcha isn't offered in 0.10.0, k4d-hide: turned on for this file, so its paths stay tested for k4e;
// sign-up-check-offered.test.mjs has it off)
process.env.SIGN_UP_CHECK_TEST_HCAPTCHA = 'on'
process.env.SIGN_UP_CHECK_TEST_ENDPOINTS = 'on'
process.env.NODE_ENV = 'test'
process.env.CLIENT_URL = 'https://chat.example.com'
const { encryptSecret } = await import('../../src/lib/secrets.ts')
const { ANSWER_MAX_BYTES, HCAPTCHA_TEST_SECRET, HCAPTCHA_TEST_SITE_KEY, KEYS_REFUSED, SIGN_UP_CHECK_SECRET, askProvider, checkCounts, providerVerdict } = await import('../../src/lib/signUpCheck.ts')

const SITE_KEY = '2a8b6c1e-5d4f-4e3a-9b7c-0d1e2f3a4b5c'
const SECRET = `0x${'cd34'.repeat(10)}`
const TEST_TOKEN = '10000000-aaaa-bbbb-cccc-000000000001'
let answer = () => ({ success: true, hostname: 'chat.example.com' })
let huge = 0
const stand = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (!huge) return res.end(JSON.stringify(answer()))
    // a body far past what's read, written as fast as it's taken
    res.write('{"success":true,"hostname":"chat.example.com","pad":"')
    const chunk = 'a'.repeat(1 << 20)
    let n = 0
    const more = () => { while (n < huge) { n++; if (!res.write(chunk)) return res.once('drain', more) } res.end('"}') }
    more()
  })
})
await new Promise((r) => stand.listen(0, '127.0.0.1', r))
after(() => stand.close())

/** A server as far as the verdict reads it: Redis (the test hook's address, the spent record, the kept refusal) and the log */
function fakeServer() {
  const kept = new Map([['slandr:test:sign-up-check', JSON.stringify({ siteverify: `http://127.0.0.1:${stand.address().port}/siteverify` })]])
  const errors = []
  return {
    kept, errors,
    redis: {
      get: async (k) => kept.get(k) ?? null,
      set: async (k, v, ...opts) => { if (opts.includes('NX') && kept.has(k)) return null; kept.set(k, v); return 'OK' },
      del: async (k) => { kept.delete(k); return 1 },
    },
    log: { error: (obj, msg) => errors.push(msg ?? obj) },
  }
}
const settingsWith = (siteKey, secret) => ({ signUpCheck: 'hcaptcha', signUpCheckSiteKey: siteKey, signUpCheckSecret: encryptSecret(secret, SIGN_UP_CHECK_SECRET) })

test('hCaptcha’s test-pair codes from a stranger’s token: a refused token, with nothing kept or logged (S1)', async () => {
  for (const code of ['not-using-dummy-passcode', 'not-using-dummy-secret']) {
    answer = () => ({ success: false, 'error-codes': [code] })
    const f = fakeServer()
    const v = await providerVerdict(f, settingsWith(SITE_KEY, SECRET), `${TEST_TOKEN}`)
    assert.deepEqual([v.ok, v.why], [false, 'refused'], code)
    assert.equal(f.kept.has(KEYS_REFUSED), false, `${code}: no keys-refused record`)
    assert.deepEqual(f.errors, [], `${code}: no error line (Health → Recent errors)`)
  }
})

test('the same codes while the instance’s own site key is the test one: the keys’ fault, kept for Access and logged', async () => {
  answer = () => ({ success: false, 'error-codes': ['not-using-dummy-passcode'] })
  const f = fakeServer()
  const v = await providerVerdict(f, settingsWith(HCAPTCHA_TEST_SITE_KEY, SECRET), 'P1_a-token')
  assert.deepEqual([v.ok, v.why], [false, 'keys'])
  assert.equal(f.kept.has(KEYS_REFUSED), true)
  assert.equal(f.errors.length, 1)
})

test('…also with the test site key saved in capitals (read round 2, N1: keys saved before 0.10.0 k4d fix round 2 kept their case)', async () => {
  answer = () => ({ success: false, 'error-codes': ['not-using-dummy-secret'] })
  const f = fakeServer()
  const v = await providerVerdict(f, settingsWith(HCAPTCHA_TEST_SITE_KEY.toUpperCase(), SECRET), 'P1_a2-token')
  assert.deepEqual([v.ok, v.why, f.kept.has(KEYS_REFUSED), f.errors.length], [false, 'keys', true, 1])
})

test('codes that are always the keys’ (a wrong secret): kept and logged, whatever the site key', async () => {
  answer = () => ({ success: false, 'error-codes': ['invalid-input-secret'] })
  const f = fakeServer()
  const v = await providerVerdict(f, settingsWith(SITE_KEY, SECRET), 'P1_b-token')
  assert.deepEqual([v.ok, v.why, f.kept.has(KEYS_REFUSED), f.errors.length], [false, 'keys', true, 1])
})

test('an ordinary pass still passes, and a refused token is still refused', async () => {
  answer = () => ({ success: true, hostname: 'chat.example.com' })
  assert.deepEqual(await providerVerdict(fakeServer(), settingsWith(SITE_KEY, SECRET), 'P1_c-token'), { ok: true })
  answer = () => ({ success: false, 'error-codes': ['invalid-input-response'] })
  const v = await providerVerdict(fakeServer(), settingsWith(SITE_KEY, SECRET), 'P1_d-token')
  assert.deepEqual([v.ok, v.why], [false, 'refused'])
})

test('siteverify’s answer is read up to a few kilobytes: a 64 MB one is no answer, refused quickly (N1)', async () => {
  assert.ok(ANSWER_MAX_BYTES >= 4096 && ANSWER_MAX_BYTES <= 64 * 1024)
  huge = 64
  try {
    const t0 = performance.now()
    const before = process.memoryUsage().rss
    const a = await askProvider(fakeServer(), SECRET, 'P1_e-token', SITE_KEY)
    const grew = process.memoryUsage().rss - before
    const ms = performance.now() - t0
    assert.equal(a, null)
    const v = await providerVerdict(fakeServer(), settingsWith(SITE_KEY, SECRET), 'P1_f-token')
    assert.deepEqual([v.ok, v.why], [false, 'unreachable'])
    assert.ok(ms < 2000, `read for ${Math.round(ms)} ms`)
    assert.ok(grew < 32 * 1024 * 1024, `memory grew ${Math.round(grew / 1048576)} MB`)
  } finally { huge = 0 }
  // an answer just under the cap is read
  answer = () => ({ success: true, hostname: 'chat.example.com', pad: 'a'.repeat(ANSWER_MAX_BYTES - 200) })
  assert.equal((await askProvider(fakeServer(), SECRET, 'P1_g-token', SITE_KEY))?.success, true)
})

test('which sign-ups count as checked (N5): Built in and hCaptcha with real keys; not Off, nor hCaptcha’s test keys', () => {
  assert.equal(checkCounts({ signUpCheck: 'off' }), false)
  assert.equal(checkCounts({ signUpCheck: 'altcha' }), true)
  assert.equal(checkCounts(settingsWith(SITE_KEY, SECRET)), true)
  assert.equal(checkCounts(settingsWith(HCAPTCHA_TEST_SITE_KEY, HCAPTCHA_TEST_SECRET)), false)
  // the test secret under a real site key passes every token too
  assert.equal(checkCounts(settingsWith(SITE_KEY, HCAPTCHA_TEST_SECRET)), false)
})
