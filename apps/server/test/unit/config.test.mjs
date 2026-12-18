// What config.ts makes of NODE_ENV, RATE_LIMITS and a test hook (0.10.0, D6, D7, K1-D1, K1-D2): an unset NODE_ENV is
// production; test hooks are on only in development and test, unless set off there, and never in production whatever
// they're set to (named in IGNORED_TEST_HOOKS for the warning at start); RATE_LIMITS is on unless development or test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readConfig } from '../../src/config.ts'

const base = { DATABASE_URL: 'postgresql://unit:unit@localhost:5432/unit', BETTER_AUTH_SECRET: 'unit-tests-only-not-a-secret-at-all-0000' }
const read = (env) => {
  const r = readConfig({ ...base, ...env })
  assert.ok(r.success, JSON.stringify(r.error?.flatten?.().fieldErrors))
  return r.data
}

test('every NODE_ENV × RATE_LIMITS × a test hook', () => {
  for (const nodeEnv of [undefined, '', 'development', 'test', 'production']) {
    for (const limits of [undefined, 'on', 'off']) {
      for (const hook of [undefined, 'on', 'off']) {
        const c = read({ ...(nodeEnv !== undefined && { NODE_ENV: nodeEnv }), ...(limits && { RATE_LIMITS: limits }), ...(hook && { HEALTH_TEST_ENDPOINTS: hook }) })
        const testing = nodeEnv === 'development' || nodeEnv === 'test'
        const say = `NODE_ENV=${nodeEnv ?? '(unset)'} RATE_LIMITS=${limits ?? '(unset)'} HEALTH_TEST_ENDPOINTS=${hook ?? '(unset)'}`
        assert.equal(c.NODE_ENV, testing ? nodeEnv : 'production', say)
        assert.equal(c.TESTING, testing, say)
        assert.equal(c.RATE_LIMITS, limits ?? (testing ? 'off' : 'on'), say)
        assert.equal(c.HEALTH_TEST_ENDPOINTS, testing ? (hook ?? 'on') : 'off', say)
        assert.deepEqual(c.IGNORED_TEST_HOOKS, !testing && hook === 'on' ? ['HEALTH_TEST_ENDPOINTS'] : [], say)
        assert.equal(c.TEST_HOOKS_ON.includes('HEALTH_TEST_ENDPOINTS'), testing && hook !== 'off', say)
      }
    }
  }
})

test('every test hook set on in production: all off, all named', () => {
  const hooks = ['PUSH_TEST_ENDPOINTS', 'WEBHOOK_TEST_ENDPOINTS', 'DISCORD_TEST_ENDPOINTS', 'RELEASES_TEST_ENDPOINTS', 'KLIPY_TEST_ENDPOINTS',
    'PREVIEW_TEST_ENDPOINTS', 'STORAGE_TEST_ENDPOINTS', 'HEALTH_TEST_ENDPOINTS', 'ROUTES_TEST_ENDPOINTS', 'VIDEO_TEST_ENDPOINTS', 'HOSTING_TEST_ENDPOINTS',
    'SIGN_UP_CHECK_TEST_ENDPOINTS']
  const c = read({ NODE_ENV: 'production', RATE_LIMITS: 'off', ...Object.fromEntries(hooks.map((h) => [h, 'on'])) })
  for (const h of hooks) assert.equal(c[h], 'off', h)
  assert.deepEqual(c.IGNORED_TEST_HOOKS, hooks)
  assert.deepEqual(c.TEST_HOOKS_ON, [])
  // …and in test, as CI's server runs: every one on
  const t = read({ NODE_ENV: 'test', RATE_LIMITS: 'off', ...Object.fromEntries(hooks.map((h) => [h, 'on'])) })
  for (const h of hooks) assert.equal(t[h], 'on', h)
  assert.deepEqual(t.IGNORED_TEST_HOOKS, [])
  assert.deepEqual(t.TEST_HOOKS_ON, hooks)
})

test('API_REQUESTS_PER_ADDRESS: 600 unless set, a whole number from 1', () => {
  assert.equal(read({}).API_REQUESTS_PER_ADDRESS, 600)
  assert.equal(read({ API_REQUESTS_PER_ADDRESS: '6000' }).API_REQUESTS_PER_ADDRESS, 6000)
  for (const bad of ['0', '-5', 'lots', '1.5']) assert.equal(readConfig({ ...base, API_REQUESTS_PER_ADDRESS: bad }).success, false, bad)
})

// The web container's nginx reads the same setting as it starts (docker/nginx/17-slandr-sockets.sh), and stops for a
// value it can't take; the server must take exactly what it takes (round 3: `0120`, `1e3` and `2000000` started the
// server and stopped the whole site), and say the same when it doesn't
test('SOCKET_CONNECTS_PER_MINUTE (0.10.2): read exactly as Slandr\'s nginx reads it, refused with the same words', () => {
  const script = fileURLToPath(new URL('../../../../docker/nginx/17-slandr-sockets.sh', import.meta.url))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connects-'))
  try {
    const cases = [undefined, '', '1', '120', '300', '999999', '1000000', '0', '00', '-5', '+5', 'abc', ' 120', '120 ', '0120', '1e3', '12.0', '0x10', '1000001', '2000000', '12345678', '120\n5', '120\n']
    for (const value of cases) {
      const env = { PATH: process.env.PATH, NGINX_ENVSUBST_OUTPUT_DIR: dir, ...(value === undefined ? {} : { SOCKET_CONNECTS_PER_MINUTE: value }) }
      const ran = spawnSync('sh', [script], { env, encoding: 'utf8' })
      const read = readConfig({ ...base, ...(value === undefined ? {} : { SOCKET_CONNECTS_PER_MINUTE: value }) })
      const shown = JSON.stringify(value)
      assert.equal(read.success, ran.status === 0, `${shown}: the server ${read.success ? 'takes' : 'refuses'} it, nginx ${ran.status === 0 ? 'takes' : 'refuses'} it (${ran.stderr.trim()})`)
      if (read.success) {
        const written = fs.readFileSync(path.join(dir, 'handshakes.conf'), 'utf8').match(/^# SOCKET_CONNECTS_PER_MINUTE=(\d+) /)?.[1]
        assert.equal(read.data.SOCKET_CONNECTS_PER_MINUTE, Number(written), shown)
      } else {
        assert.deepEqual(read.error.flatten().fieldErrors.SOCKET_CONNECTS_PER_MINUTE, [ran.stderr.trim()], shown)
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('OIDC_PRIVATE_ISSUERS (0.10.0, S103): none unless set; names comma-separated, as hostKey compares them', () => {
  assert.deepEqual(read({}).OIDC_PRIVATE_ISSUERS, [])
  assert.deepEqual(read({ OIDC_PRIVATE_ISSUERS: '' }).OIDC_PRIVATE_ISSUERS, [])
  assert.deepEqual(read({ OIDC_PRIVATE_ISSUERS: ' Login.Campus.Internal. , 127.0.0.1,,[::1], login.campus.internal' }).OIDC_PRIVATE_ISSUERS, ['login.campus.internal', '127.0.0.1', '::1'])
})

test('BETTER_AUTH_PREVIOUS_SECRETS and BETTER_AUTH_ROTATED_AT (0.10.0, S97): none unless set; each earlier secret once, never the current one', () => {
  assert.deepEqual(read({}).BETTER_AUTH_PREVIOUS_SECRETS, [])
  assert.deepEqual(read({ BETTER_AUTH_PREVIOUS_SECRETS: '' }).BETTER_AUTH_PREVIOUS_SECRETS, [])
  assert.deepEqual(read({ BETTER_AUTH_PREVIOUS_SECRETS: ` a-secret-one , ${base.BETTER_AUTH_SECRET},,a-secret-one,b ` }).BETTER_AUTH_PREVIOUS_SECRETS, ['a-secret-one', 'b'])
  assert.equal(read({}).BETTER_AUTH_ROTATED_AT, undefined)
  assert.equal(read({ BETTER_AUTH_ROTATED_AT: '' }).BETTER_AUTH_ROTATED_AT, undefined)
  assert.equal(read({ BETTER_AUTH_ROTATED_AT: '1794000000' }).BETTER_AUTH_ROTATED_AT, 1794000000)
  assert.equal(readConfig({ ...base, BETTER_AUTH_ROTATED_AT: 'yesterday' }).success, false)
})

test('VIDEO_METER (0.10.0 k11f): off unless set, whatever VIDEO_METER_SECRET says; on, watch or off when set', () => {
  assert.equal(read({}).VIDEO_METER, 'off')
  assert.equal(read({ VIDEO_METER_SECRET: 'x'.repeat(64) }).VIDEO_METER, 'off', 'a secret alone is not "on"')
  assert.equal(read({ VIDEO_METER: '' }).VIDEO_METER, 'off')
  for (const v of ['on', 'watch', 'off']) assert.equal(read({ VIDEO_METER: v }).VIDEO_METER, v)
  assert.equal(readConfig({ ...base, VIDEO_METER: 'yes' }).success, false)
})

test('SIGN_UP_CHECK_PROVIDER (0.10.0 k4d): hcaptcha or empty; turnstile and anything else stop the server, saying why', () => {
  for (const [v, want] of [[undefined, ''], ['', ''], ['hcaptcha', 'hcaptcha'], [' HCaptcha ', 'hcaptcha']]) assert.equal(read(v === undefined ? {} : { SIGN_UP_CHECK_PROVIDER: v }).SIGN_UP_CHECK_PROVIDER, want, String(v))
  const refused = (v) => readConfig({ ...base, SIGN_UP_CHECK_PROVIDER: v }).error?.flatten().fieldErrors.SIGN_UP_CHECK_PROVIDER?.[0] ?? ''
  assert.match(refused('turnstile'), /Cloudflare Turnstile doesn't run in the sandboxed frame/)
  for (const v of ['recaptcha', 'yes', 'hcaptcha,turnstile']) assert.match(refused(v), /SIGN_UP_CHECK_PROVIDER must be hcaptcha, or empty for none/, v)
})

test('SIGN_UP_CHECK_TEST_HCAPTCHA (0.10.0 k4d-hide): off unless set on, and only in development and test; named when set on in production', () => {
  for (const nodeEnv of [undefined, 'production', 'development', 'test']) {
    const testing = nodeEnv === 'development' || nodeEnv === 'test'
    const env = nodeEnv ? { NODE_ENV: nodeEnv } : {}
    assert.equal(read(env).SIGN_UP_CHECK_TEST_HCAPTCHA, false, `${nodeEnv} unset`)
    assert.equal(read({ ...env, SIGN_UP_CHECK_TEST_HCAPTCHA: 'off' }).SIGN_UP_CHECK_TEST_HCAPTCHA, false, `${nodeEnv} off`)
    assert.equal(read({ ...env, SIGN_UP_CHECK_TEST_HCAPTCHA: 'on' }).SIGN_UP_CHECK_TEST_HCAPTCHA, testing, `${nodeEnv} on`)
    assert.equal(read({ ...env, SIGN_UP_CHECK_TEST_HCAPTCHA: 'on' }).IGNORED_TEST_HOOKS.includes('SIGN_UP_CHECK_TEST_HCAPTCHA'), !testing, `${nodeEnv} named`)
    assert.ok(!read(env).TEST_HOOKS_ON.includes('SIGN_UP_CHECK_TEST_HCAPTCHA'))
  }
})

test('SLANDR_RELEASES_URL (0.9.14): none unless set, and empty is none (deploy/.env\'s empty line wins over the image\'s); https only; anything else stops the server, saying why', () => {
  for (const [v, want] of [[undefined, undefined], ['', undefined], ['https://api.github.com/repos/o/r/releases/latest', 'https://api.github.com/repos/o/r/releases/latest']]) {
    assert.equal(read(v === undefined ? {} : { SLANDR_RELEASES_URL: v }).SLANDR_RELEASES_URL, want, String(v))
  }
  const refused = (v) => readConfig({ ...base, SLANDR_RELEASES_URL: v }).error?.flatten().fieldErrors.SLANDR_RELEASES_URL ?? []
  assert.match(refused('http://api.github.com/repos/o/r/releases/latest').join(' '), /SLANDR_RELEASES_URL must be an https:\/\/ address/)
  for (const v of [' ', 'not an address', 'api.github.com/repos/o/r']) assert.ok(refused(v).length > 0, v)
})
