// 0.10.0 k4d: the sign-up check with an outside provider, hCaptcha (lib/signUpCheck.ts, routes/instance's
// /api/instance/sign-up-check, Instance admin → Access). deploy/.env's SIGN_UP_CHECK_PROVIDER allows it; an Admin chooses
// it with the instance's own keys; each sign-up and reset request sends the widget's token in X-Slandr-Check, which is
// spent in the instance's own record first, then asked of hCaptcha's siteverify (5 s at most), counted per address.
// hCaptcha's siteverify is a stand-in here (SIGN_UP_CHECK_TEST_ENDPOINTS: slandr:test:sign-up-check's `siteverify`), a
// server of this suite's own that answers as told and counts what it's asked.
// hCaptcha isn't offered in 0.10.0 (k4d-hide, @slandr/shared's HCAPTCHA_OFFERED): as a release runs, with the line set
// or not, the server allows no provider, refuses choosing one (400) and an instance that chose it asks Built in, its keys
// kept. The halves below need the server started with SIGN_UP_CHECK_TEST_HCAPTCHA=on (outside production only), which
// offers it as k4e will:
// Two halves, by what the server was started with: with SIGN_UP_CHECK_PROVIDER=hcaptcha, choosing, keys and the attacks;
// without it, Access refusing hCaptcha and an instance that chose it falling back to Built in. The limit at the end needs
// named limits on (RATE_LIMITS=on) and TRUST_PROXY on the server, to count addresses of their own (X-Forwarded-For).
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, sleep, checkAnswer, cookieOf, envVar, CHECK_HEADER, BASE, PASSWORD, REPO, T } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const TEST_KEY = 'slandr:test:sign-up-check'
const P = 'it-chkp'
await cleanupLeftovers(P)
const RUN = process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''
const email = (tag) => `${P}-${RUN}${tag}-${T}@test.local`
const accounts = async (tag) => Number((await query(`select count(*) from "user" where email like $1`, [email(tag)]))[0].count)
const made = []
const register = async (tag, token, headers = {}) => {
  const res = await http(null, 'POST', '/api/auth/sign-up/email', { email: email(tag), password: PASSWORD, name: `Chk ${tag}`, acceptAbout: true }, { ...(token !== undefined && { [CHECK_HEADER]: token }), ...headers })
  if (res.status === 200 && res.json?.user?.id) made.push({ id: res.json.user.id, email: email(tag), cookie: cookieOf(res) })
  return res
}
const LIMITS_ON = envVar('RATE_LIMITS') === 'on'
const SITE_KEY = '10000000-ffff-ffff-ffff-000000000001'
const TEST_SECRET = '0x0000000000000000000000000000000000000000'
const SECRET = `0x${'ab12'.repeat(10)}`
const HOST = new URL(envVar('CLIENT_URL') ?? 'http://localhost:5173').hostname

// ------------------------------------------------------------ the stand-in for hCaptcha's siteverify
let mode = 'pass' // pass | fail | otherhost | dummyhost | duplicate | keys | silent | broken
const hits = []
const stand = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(body))
    hits.push(form)
    const answer = (json) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
    if (mode === 'silent') { setTimeout(() => answer({ success: true, hostname: HOST }), 6000); return }
    if (mode === 'broken') { res.writeHead(500); res.end('oops'); return }
    if (form.response === 'slandr-key-check') return answer({ success: false, 'error-codes': [mode === 'keys' ? 'invalid-input-secret' : 'invalid-input-response'] })
    if (mode === 'pass') return answer({ success: true, hostname: HOST, challenge_ts: new Date().toISOString() })
    if (mode === 'dummyhost') return answer({ success: true, hostname: 'dummy-key-pass', challenge_ts: new Date().toISOString() })
    if (mode === 'otherhost') return answer({ success: true, hostname: 'evil.example', challenge_ts: new Date().toISOString() })
    if (mode === 'duplicate') return answer({ success: false, 'error-codes': ['timeout-or-duplicate'] })
    if (mode === 'keys') return answer({ success: false, 'error-codes': ['invalid-input-secret'] })
    return answer({ success: false, 'error-codes': ['invalid-input-response'] })
  })
})
await new Promise((r) => stand.listen(0, '127.0.0.1', r))
const STAND_URL = `http://127.0.0.1:${stand.address().port}/siteverify`
const testShape = await redis.get(TEST_KEY)
await redis.set(TEST_KEY, JSON.stringify({ range: 2000, siteverify: STAND_URL }), 'EX', 3600)
const token = (tag) => `P1_${tag}-${T}-${Math.random().toString(36).slice(2)}`
const forget = async (pattern) => { const keys = await redis.keys(pattern); if (keys.length) await redis.del(...keys) }

const [original] = await query(`select open_registration, sign_up_check, sign_up_check_site_key, sign_up_check_secret from instance_settings where id = 1`)
const users = []
try {
  const A = await signUp(P, 'admin', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma User', { host: false })
  users.push(A, U)
  await setRank(A.id, 'admin')
  await query(`update instance_settings set open_registration = true, sign_up_check = 'off', sign_up_check_site_key = null, sign_up_check_secret = null where id = 1`)
  const state = async () => (await http(A.cookie, 'GET', '/api/instance/sign-up-check')).json
  const info = async () => (await http(null, 'GET', '/api/instance')).json.instance.signUpCheck
  check('someone without Manage access can’t read the provider’s state (403)', 403, (await http(U.cookie, 'GET', '/api/instance/sign-up-check')).status)
  const { allowed, offered } = await state()

  if (offered === false) {
    // ------------------------------------------------------------ hCaptcha not offered in this version (k4d-hide)
    console.log('  (hCaptcha isn’t offered in this version (HCAPTCHA_OFFERED): the half without it; SIGN_UP_CHECK_TEST_HCAPTCHA=on runs the others)')
    check('not offered: Access is told so, and that no provider is allowed, whatever deploy/.env says', { offered: false, allowed: null }, await state().then((s) => ({ offered: s.offered, allowed: s.allowed })))
    const put = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })
    check('not offered: choosing hCaptcha is refused (400 PROVIDER_NOT_OFFERED, in plain words), and nothing is saved', [400, 'PROVIDER_NOT_OFFERED', true, 'off', null],
      [put.status, put.json?.code, /hCaptcha isn’t available in this version of Slandr/.test(put.json?.message ?? ''), ...await query(`select sign_up_check, sign_up_check_site_key from instance_settings where id = 1`).then(([r]) => [r.sign_up_check, r.sign_up_check_site_key])])
    check('…Turnstile, or no provider at all, neither (400)', [400, 400], [(await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'turnstile', siteKey: SITE_KEY, secret: SECRET })).status, (await http(A.cookie, 'PUT', '/api/instance/sign-up-check', {})).status])
    check('…someone without Manage access still gets 403', 403, (await http(U.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })).status)
    check('…and PATCH takes only Off and Built in (400)', 400, (await http(A.cookie, 'PATCH', '/api/instance', { signUpCheck: 'hcaptcha' })).status)
    // An instance that saved hCaptcha (a next build since k4d) with its keys: Built in, never Off, the keys kept
    await query(`update instance_settings set sign_up_check = 'hcaptcha', sign_up_check_site_key = $1, sign_up_check_secret = 'kept' where id = 1`, [SITE_KEY])
    await redis.set(TEST_KEY, JSON.stringify({ range: 2000, siteverify: STAND_URL }), 'EX', 3600)
    mode = 'pass'
    check('a saved hCaptcha: the public answer says Built in, with no site key', { kind: 'altcha', siteKey: null }, await info())
    check('…Access sees why (chosen hCaptcha, asking Built in, not offered)', ['hcaptcha', 'altcha', null, false, SITE_KEY, true], await state().then((s) => [s.chosen, s.asking, s.allowed, s.offered, s.siteKey, s.secretSet]))
    check('…a sign-up with no answer is refused (Built in asked, never Off)', [400, 'SIGN_UP_CHECK'], await register('hidden-none').then((r) => [r.status, r.json?.code]))
    check('…a sign-up with a provider’s token is refused, though the stand-in would pass it', [400, 'SIGN_UP_CHECK'], await register('hidden-token', token('x')).then((r) => [r.status, r.json?.code]))
    check('…a reset request with a provider’s token too', [400, 'SIGN_UP_CHECK'], await http(null, 'POST', '/api/password-resets/request', { email: A.email }, { [CHECK_HEADER]: token('r') }).then((r) => [r.status, r.json?.code]))
    check('…one with Built in’s answer goes through', 200, (await register('hidden-altcha', undefined, await checkAnswer('sign-up'))).status)
    check('…no siteverify asked, and the keys still kept', [0, SITE_KEY, 'kept'], [hits.length, ...await query(`select sign_up_check_site_key, sign_up_check_secret from instance_settings where id = 1`).then(([r]) => [r.sign_up_check_site_key, r.sign_up_check_secret])])
  } else if (allowed === null) {
    // ------------------------------------------------------------ no line in deploy/.env
    console.log('  (SIGN_UP_CHECK_PROVIDER isn’t set on this server: the half without it)')
    const put = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: TEST_SECRET })
    check('no line: choosing hCaptcha is refused (409), and nothing is saved', [409, 'PROVIDER_NOT_ALLOWED', 'off'], [put.status, put.json?.code, (await query(`select sign_up_check from instance_settings where id = 1`))[0].sign_up_check])
    check('…Turnstile neither (409)', 409, (await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'turnstile', siteKey: SITE_KEY, secret: TEST_SECRET })).status)
    check('…and PATCH takes only Off and Built in (400)', 400, (await http(A.cookie, 'PATCH', '/api/instance', { signUpCheck: 'hcaptcha' })).status)
    check('…Access is told none is allowed', { allowed: null, secretSet: false }, await state().then((s) => ({ allowed: s.allowed, secretSet: s.secretSet })))
    // The line taken out with hCaptcha chosen and its keys kept: Built in, never Off
    await query(`update instance_settings set sign_up_check = 'hcaptcha', sign_up_check_site_key = $1, sign_up_check_secret = 'kept' where id = 1`, [SITE_KEY])
    check('the line removed with hCaptcha chosen: the public answer says Built in, with no site key', { kind: 'altcha', siteKey: null }, await info())
    check('…Access sees why (chosen hCaptcha, asking Built in, no provider allowed)', ['hcaptcha', 'altcha', null], await state().then((s) => [s.chosen, s.asking, s.allowed]))
    check('…a sign-up with a provider’s token is refused', [400, 'SIGN_UP_CHECK'], await register('fellback-token', token('x')).then((r) => [r.status, r.json?.code]))
    check('…and one with Built in’s answer goes through', 200, (await register('fellback-altcha', undefined, await checkAnswer('sign-up'))).status)
    check('…no siteverify asked', 0, hits.length)
  } else {
    // ------------------------------------------------------------ choosing hCaptcha, with keys
    check('the line allows hCaptcha, and Access is told so', 'hcaptcha', allowed)
    check('someone without Manage access can’t choose it (403)', 403, (await http(U.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })).status)
    check('Turnstile isn’t offered (409)', 409, (await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'turnstile', siteKey: SITE_KEY, secret: SECRET })).status)
    check('a site key that isn’t one (400)', [400, 'SITE_KEY'], await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: 'abc', secret: SECRET }).then((r) => [r.status, r.json?.code]))
    check('a secret that isn’t an hCaptcha one (400)', [400, 'SECRET_KEY'], await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: 'hunter2' }).then((r) => [r.status, r.json?.code]))
    check('…nor no secret when none is kept (400)', 400, (await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY })).status)
    mode = 'keys'
    const wrong = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })
    check('a secret hCaptcha calls wrong: 400, in plain words, nothing saved', [400, 'hCaptcha says that secret key isn’t right.', null], [wrong.status, wrong.json?.message, (await query(`select sign_up_check_secret from instance_settings where id = 1`))[0].sign_up_check_secret])
    mode = 'silent'
    let t0 = performance.now()
    const unreach = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })
    const putMs = performance.now() - t0
    check('hCaptcha silent while saving: 502 within 5 s, nothing saved', [502, 'PROVIDER_UNREACHABLE', true], [unreach.status, unreach.json?.code, putMs < 5900])
    console.log(`  saving with hCaptcha silent: answered in ${(putMs / 1000).toFixed(2)} s`)
    mode = 'fail'
    hits.length = 0
    const saved = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: SECRET })
    check('a secret of the right form, which hCaptcha can’t judge from a made-up token: saved', [200, { kind: 'hcaptcha', siteKey: SITE_KEY }], [saved.status, saved.json?.instance?.signUpCheck])
    check('…asked once, with the secret, a made-up token and the site key, and never an address', [1, SECRET, 'slandr-key-check', SITE_KEY, false], [hits.length, hits[0]?.secret, hits[0]?.response, hits[0]?.sitekey, 'remoteip' in (hits[0] ?? {})])
    const st = await state()
    check('GET says chosen and asked, its site key, a secret kept, not test keys', ['hcaptcha', 'hcaptcha', SITE_KEY, true, false], [st.chosen, st.asking, st.siteKey, st.secretSet, st.testKeys])
    check('…and never the secret, in any field', false, JSON.stringify(st).includes(SECRET) || JSON.stringify(saved.json).includes(SECRET))
    const [row] = await query(`select sign_up_check_secret from instance_settings where id = 1`)
    check('the column isn’t the secret in plain text', [true, false], [!!row.sign_up_check_secret, row.sign_up_check_secret.includes(SECRET)])
    const audits = await query(`select details from audit_log where action = 'instance.sign-up-check' and actor_id = $1`, [A.id])
    check('audited, without the secret', [1, false, true], [audits.length, JSON.stringify(audits).includes(SECRET), audits[0]?.details?.secretReplaced])
    const keep = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: null })
    check('chosen again with the secret left out: the kept one stays', [200, row.sign_up_check_secret], [keep.status, (await query(`select sign_up_check_secret from instance_settings where id = 1`))[0].sign_up_check_secret])
    check('the public answer: hCaptcha and its site key', { kind: 'hcaptcha', siteKey: SITE_KEY }, await info())
    // (read round 2, N1: a site key typed in capitals is kept in lower case, so the test key's checks see it)
    const upper = await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY.toUpperCase(), secret: null })
    check('a site key typed in capitals: saved in lower case', [200, SITE_KEY, SITE_KEY], [upper.status, upper.json?.instance?.signUpCheck?.siteKey, (await state()).siteKey])
    check('no Built in challenge while hCaptcha is asked (404)', 404, (await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`)).status)

    // ------------------------------------------------------------ sign-ups: attacks, each 0 accounts
    const refusedWith = (res) => [res.status, res.json?.code]
    hits.length = 0
    mode = 'pass'
    check('no token: 400 SIGN_UP_CHECK (an older page’s words), siteverify not asked', [400, 'SIGN_UP_CHECK', 0], [...refusedWith(await register('none')), hits.length])
    check('…Built in’s answer isn’t a token hCaptcha knows: refused before it’s asked (the stand-in would pass it)', 400, (await register('altchaanswer', 'eyJhbGciOiJ9.not a token')).status)
    mode = 'fail'
    check('success: false: 400', [400, 'SIGN_UP_CHECK'], refusedWith(await register('fail', token('fail'))))
    mode = 'otherhost'
    check('success with another site’s hostname: 400', [400, 'SIGN_UP_CHECK'], refusedWith(await register('otherhost', token('oh'))))
    mode = 'dummyhost'
    check('success with the test pair’s "dummy-key-pass", the secret not the test one: 400', [400, 'SIGN_UP_CHECK'], refusedWith(await register('dummy', token('dh'))))
    mode = 'duplicate'
    check('hCaptcha says timeout-or-duplicate: 400', [400, 'SIGN_UP_CHECK'], refusedWith(await register('dup', token('dup'))))
    let none = 0
    for (const tag of ['none', 'altchaanswer', 'fail', 'otherhost', 'dummy', 'dup']) none += await accounts(tag)
    check('…none of them made an account', 0, none)
    // A token passes once here, whatever hCaptcha's own (eventually consistent) record says: the stand-in passes every one
    mode = 'pass'
    hits.length = 0
    const once = token('once')
    const first = await register('twice1', once)
    check('a passing token, with this instance’s hostname: the account is made', 200, first.status)
    const second = await register('twice2', once)
    check('…the same token again: 400, and hCaptcha not asked a second time', [400, 'SIGN_UP_CHECK', 1], [second.status, second.json?.code, hits.length])
    const both = token('both')
    const pair = await Promise.all([register('same1', both), register('same2', both)])
    check('one token sent twice at the same moment: one account', [1, 1], [pair.filter((r) => r.status === 200).length, pair.filter((r) => r.status === 400).length])
    // A wrong secret shows at the first sign-up: refused as the instance's trouble, kept for Access, logged as an error
    mode = 'keys'
    const keysRes = await register('keys', token('keys'))
    check('hCaptcha refuses the keys at a sign-up: 503, in words for a problem on the instance', [503, 'SIGN_UP_CHECK_UNAVAILABLE', true], [keysRes.status, keysRes.json?.code, /Admins can see why on Access/.test(keysRes.json?.message ?? '')])
    check('…Access says when', true, !!(await state()).keysRefusedAt)
    mode = 'pass'
    check('…a pass afterwards clears it', [200, null], [(await register('afterkeys', token('ak'))).status, (await state()).keysRefusedAt])
    // The test pair: hCaptcha's published test secret answers "dummy-key-pass" for every site, so its hostname isn't asked
    await query(`update instance_settings set sign_up_check_secret = null where id = 1`)
    mode = 'fail'
    check('the published test secret is saved', 200, (await http(A.cookie, 'PUT', '/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: SITE_KEY, secret: TEST_SECRET })).status)
    check('…and Access labels them test keys', true, (await state()).testKeys)
    mode = 'dummyhost'
    check('…a token it passes as "dummy-key-pass" goes through', 200, (await register('testpair', 'test-pair-token')).status)
    // (the test pair hands every widget one token, and its secret passes any: no record of it kept, or one sign-up a quarter hour)
    check('…and the test pair’s one token again: the test secret keeps no record of it', 200, (await register('testpair2', 'test-pair-token')).status)
    await query(`update instance_settings set sign_up_check_secret = $1 where id = 1`, [row.sign_up_check_secret])

    // Silent for 6 s: refused within 5 s, in "couldn't be reached" words (K4-D6), and no account
    mode = 'silent'
    t0 = performance.now()
    const silent = await register('silent', token('silent'))
    const ms = performance.now() - t0
    console.log(`  a sign-up with hCaptcha silent for 6 s: refused in ${(ms / 1000).toFixed(2)} s`)
    check('hCaptcha silent: refused in 5 s (under 5.9), 503 "couldn’t be reached", no account', [503, 'The sign-up check couldn’t be reached. Try again in a minute.', true, 0],
      [silent.status, silent.json?.message, ms >= 4900 && ms < 5900, await accounts('silent')])
    mode = 'broken'
    check('hCaptcha answering 500: the same refusal', [503, 'SIGN_UP_CHECK_UNAVAILABLE'], refusedWith(await register('broken', token('br'))))
    // A forgotten-password request asks it too
    mode = 'fail'
    const reset = await http(null, 'POST', '/api/auth/request-password-reset', { email: U.email, redirectTo: '/reset-password' }, { [CHECK_HEADER]: token('reset') })
    const resetNone = await http(null, 'POST', '/api/password-resets/request', { email: U.email })
    check('a reset request: refused with a failing token, and with none', [[400, 'SIGN_UP_CHECK'], [400, 'SIGN_UP_CHECK']], [refusedWith(reset), refusedWith(resetNone)])

    // ------------------------------------------------------------ made-up tokens from many addresses (named limits on)
    if (!LIMITS_ON) console.log('  SKIP  made-up tokens from 50 addresses: named limits are off (RATE_LIMITS=on, TRUST_PROXY on the server)')
    else {
      await forget('limit:signUpVerify:*')
      mode = 'fail'
      hits.length = 0
      // One address past its count: 650 made-up tokens, so the count shows
      const one = '198.51.100.7'
      const sentOne = []
      // (paced at 7 a second, under the API's own 600 a minute for an address, so only this count refuses)
      for (let i = 0; i < 650; i += 7) {
        const t1 = Date.now()
        sentOne.push(...await Promise.all(Array.from({ length: Math.min(7, 650 - i) }, (_, k) => register(`flood1-${i + k}`, token(`f1${i + k}`), { 'X-Forwarded-For': one }))))
        await sleep(Math.max(0, 1000 - (Date.now() - t1)))
      }
      const hitsOne = hits.length
      check('one address, 650 made-up tokens: hCaptcha asked 600 times, the rest 429, no account', [600, 50, 0], [hitsOne, sentOne.filter((r) => r.status === 429).length, await accounts('flood1-%')])
      // 50 addresses for 60 s, as fast as they go
      hits.length = 0
      const sent = new Map()
      const until = Date.now() + 60_000
      let n = 0
      const worker = async (w) => {
        const ip = `203.0.113.${w + 1}`
        while (Date.now() < until) {
          const r = await register(`flood50-${w}-${n++}`, token(`f50${w}-${n}`), { 'X-Forwarded-For': ip })
          sent.set(ip, (sent.get(ip) ?? 0) + 1)
          if (r.status === 200) break
        }
      }
      await Promise.all(Array.from({ length: 50 }, (_, w) => worker(w)))
      const total = [...sent.values()].reduce((a, b) => a + b, 0)
      const bound = [...sent.values()].reduce((a, b) => a + Math.min(b, 600), 0)
      console.log(`  50 addresses for 60 s: ${total} made-up tokens sent, hCaptcha asked ${hits.length} times (the counts allow ${bound})`)
      check('50 addresses for 60 s: no account, and hCaptcha asked no more than the per-address counts allow', [0, true], [await accounts('flood50-%'), hits.length <= bound && hits.length <= 50 * 600])
      await forget('limit:*')
    }
  }
} catch (err) {
  check(`ran without errors (${String(err).split('\n')[0]})`, true, false)
} finally {
  await query(`update instance_settings set open_registration = $1, sign_up_check = $2, sign_up_check_site_key = $3, sign_up_check_secret = $4 where id = 1`,
    [original.open_registration, original.sign_up_check, original.sign_up_check_site_key, original.sign_up_check_secret])
  if (testShape) await redis.set(TEST_KEY, testShape, 'EX', 3600); else await redis.del(TEST_KEY)
  await redis.del('check:keys-refused')
  await forget('check:spent:p:*')
  for (const u of [...made, ...users]) await deleteAccount(u).catch(() => {})
  stand.close()
  redis.disconnect()
}
await finish()
