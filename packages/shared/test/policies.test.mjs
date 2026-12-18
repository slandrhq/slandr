// The security policies (0.10.0 K6, H1): the web image's (docker/nginx/security-headers.conf.template) and the desktop
// app's stand-in for when it can't read the instance's (apps/desktop/src/policy.js) agree, directive by directive; the
// web's names nothing a request sends; and every page nginx answers carries the headers. No server: CI's check job.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HCAPTCHA_OFFERED, PLAYER_ORIGINS } from '../dist/index.js'
import { FALLBACK_POLICY, FRAME_SANDBOX, HCAPTCHA_OFFERED as DESKTOP_HCAPTCHA_OFFERED, PROVIDER_ORIGINS, framePolicy } from '../../../apps/desktop/src/policy.js'

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
const template = read('docker/nginx/security-headers.conf.template')
const header = (name) => template.match(new RegExp(`^add_header ${name} "([^"]*)" always;$`, 'm'))?.[1]
/** The web's policy as a start fills it in: ${SIGN_UP_CHECK_FRAME} empty (no outside provider, 0.10.0 k4d) unless given */
const webPolicy = (frame = '') => header('Content-Security-Policy').replace('${SIGN_UP_CHECK_FRAME}', frame)

/** A policy as directive → its sources, in order. */
function directives(policy) {
  const out = new Map()
  for (const part of policy.split(';').map((p) => p.trim()).filter(Boolean)) {
    const [name, ...sources] = part.split(/\s+/)
    assert.ok(!out.has(name), `${name} named twice`)
    out.set(name, sources)
  }
  return out
}

/** Where the web's and the desktop's policies differ (empty when they agree): the web's ${LIVEKIT_CSP} aside. */
export function disagreements(web, desktop) {
  const a = directives(web), b = directives(desktop)
  const out = []
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    const x = (a.get(name) ?? []).filter((s) => s !== '${LIVEKIT_CSP}')
    const y = b.get(name) ?? []
    if (!a.has(name) || !b.has(name) || x.join(' ') !== y.join(' ')) out.push(`${name}: web "${x.join(' ')}", desktop "${y.join(' ')}"`)
  }
  return out
}

test('the web image’s policy names nothing a request sends: no nginx variable, only ${LIVEKIT_CSP} (its start’s)', () => {
  const policy = header('Content-Security-Policy')
  assert.ok(policy)
  assert.deepEqual(policy.match(/\$\{?[A-Za-z_]+\}?/g), ['${LIVEKIT_CSP}', '${SIGN_UP_CHECK_FRAME}'])
  assert.deepEqual(directives(policy).get('connect-src'), ["'self'", '${LIVEKIT_CSP}'])
  // (0.10.0 k4d: ${SIGN_UP_CHECK_FRAME} only at frame-src's end, set by 19-slandr-sign-up-check.envsh from deploy/.env)
  assert.equal(directives(policy).get('frame-src').at(-1), 'https://streamable.com${SIGN_UP_CHECK_FRAME}')
  // (the attack, kept as a case: the Host header in connect-src, as before 0.10.0)
  assert.notDeepEqual(policy.replace("connect-src 'self'", "connect-src 'self' ws://$http_host wss://$http_host").match(/\$\{?[A-Za-z_]+\}?/g), ['${LIVEKIT_CSP}'])
})

test('the desktop app’s stand-in policy is the web’s, directive by directive, without a LiveKit elsewhere', () => {
  assert.deepEqual(disagreements(webPolicy(), FALLBACK_POLICY), [])
  // A socket to anywhere (as the stand-in had before 0.10.0) is a disagreement
  assert.deepEqual(disagreements(webPolicy(), FALLBACK_POLICY.replace("connect-src 'self'", "connect-src 'self' ws: wss:")),
    [`connect-src: web "'self'", desktop "'self' ws: wss:"`])
  assert.doesNotMatch(FALLBACK_POLICY, /\bwss?:/)
})

test('frame-src is the players’ list exactly, both ways, in both policies', () => {
  for (const [name, policy] of [['web', webPolicy()], ['desktop', FALLBACK_POLICY]])
    assert.deepEqual([...directives(policy).get('frame-src')].sort(), [...PLAYER_ORIGINS].sort(), name)
})

test('script-src is the build’s own files alone, with no WebAssembly or inline script', () => {
  for (const policy of [webPolicy(), FALLBACK_POLICY]) {
    assert.deepEqual(directives(policy).get('script-src'), ["'self'"])
    assert.deepEqual(directives(policy).get('worker-src'), ["'self'"])
    assert.deepEqual(directives(policy).get('object-src'), ["'none'"])
  }
})

test('Permissions-Policy refuses what the app never uses, and leaves alone what the players and passkeys need', () => {
  const pp = header('Permissions-Policy')
  assert.ok(pp)
  const named = new Map(pp.split(',').map((p) => p.trim().split('=')))
  assert.deepEqual(['camera', 'microphone', 'display-capture'].map((n) => named.get(n)), ['(self)', '(self)', '(self)'])
  for (const n of ['geolocation', 'payment', 'usb', 'serial', 'hid', 'midi', 'accelerometer', 'gyroscope', 'magnetometer', 'xr-spatial-tracking', 'idle-detection', 'browsing-topics', 'local-fonts'])
    assert.equal(named.get(n), '()', n)
  // (bluetooth too: Chromium doesn't know the name, and says so in every page's console)
  for (const n of ['fullscreen', 'autoplay', 'picture-in-picture', 'encrypted-media', 'clipboard-write', 'web-share', 'publickey-credentials-get', 'speaker-selection', 'bluetooth'])
    assert.equal(named.has(n), false, `${n} is left unset on purpose`)
})

/** nginx.conf's locations, each with the text between its braces. */
export function locations(conf) {
  const out = []
  const re = /^\s*location\s+([^{]+?)\s*\{/gm
  let m
  while ((m = re.exec(conf))) {
    let depth = 1, i = re.lastIndex
    for (; i < conf.length && depth; i++) depth += conf[i] === '{' ? 1 : conf[i] === '}' ? -1 : 0
    out.push({ name: m[1], body: conf.slice(re.lastIndex, i - 1) })
  }
  return out
}
/** The locations that answer without the security headers: none but an internal one and the health check. */
export const bare = (conf) => locations(conf)
  .filter((l) => !/(^|\n)\s*internal;/.test(l.body) && l.name !== '= /nginx-health')
  .filter((l) => !/(^|\n)\s*include \/etc\/nginx\/generated\/security-headers\.conf;/.test(l.body))
  // (the sign-up check's frame page, 0.10.0 k4d: its own headers, or the usual ones and a 404: the test below)
  .filter((l) => !(l.name === '= /sign-up-check.html' && /^\s*include \/etc\/nginx\/generated\/sign-up-check\.conf;\s*$/.test(l.body)))
  .map((l) => l.name)

test('every location nginx answers from includes the security headers (only internal ones and /nginx-health don’t)', () => {
  const conf = read('docker/nginx/nginx.conf')
  assert.ok(locations(conf).length >= 20)
  assert.deepEqual(bare(conf), [])
  // A new location without them is named
  assert.deepEqual(bare(conf.replace('    # Built files carry a hash', '    location /new/ { try_files $uri =404; }\n    # Built files carry a hash')), ['/new/'])
})

/** 19-slandr-sign-up-check.envsh sourced as the nginx image sources it, with SIGN_UP_CHECK_PROVIDER set to `value`: its
 * exit, its message, what it exported for the templates and the frame page's headers it wrote. `offered` sources a copy
 * with its hCaptcha switch on (k4d-hide: HCAPTCHA_OFFERED is false in 0.10.0; on in the test only, so k4e inherits these) */
const ENVSH = new URL('../../../docker/nginx/19-slandr-sign-up-check.envsh', import.meta.url).pathname
const OFFERED_LINE = /^signup_offered=(true|false)$/m
function startWith(value, { offered = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'slandr-signup-'))
  try {
    let script = ENVSH
    if (offered) {
      script = join(dir, 'switched.envsh')
      writeFileSync(script, readFileSync(ENVSH, 'utf8').replace(OFFERED_LINE, 'signup_offered=true'))
    }
    const r = spawnSync('sh', ['-c', `. "$1" && printf '%s' "$SIGN_UP_CHECK_FRAME"`, 'sh', script], { env: { PATH: process.env.PATH, NGINX_ENVSUBST_OUTPUT_DIR: dir, ...(value !== undefined && { SIGN_UP_CHECK_PROVIDER: value }) }, encoding: 'utf8' })
    let conf = null
    try { conf = readFileSync(join(dir, 'sign-up-check.conf'), 'utf8') } catch { /* none written */ }
    return { status: r.status, frame: r.stdout, stderr: r.stderr, conf }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const confHeader = (conf, name) => conf.match(new RegExp(`^add_header ${name} "([^"]*)" always;$`, 'm'))?.[1]

test('no provider (0.10.0 k4d): the app’s policy is the same bytes as before, and the frame page a 404 with the usual headers', () => {
  for (const value of [undefined, '', ' ']) {
    const r = startWith(value)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.frame, '')
    assert.match(r.conf, /^include \/etc\/nginx\/generated\/security-headers\.conf;\nreturn 404;$/m)
  }
  assert.equal(webPolicy(''), "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https://*.klipy.com; media-src 'self' blob:; connect-src 'self' ${LIVEKIT_CSP}; manifest-src 'self'; worker-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://open.spotify.com https://w.soundcloud.com https://player.twitch.tv https://clips.twitch.tv https://www.tiktok.com https://embed.music.apple.com https://embed.podcasts.apple.com https://www.mixcloud.com https://www.dailymotion.com https://www.loom.com https://embed.figma.com https://assets.pinterest.com https://archive.org https://www.openstreetmap.org https://streamable.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'")
})

test('hCaptcha’s switch (0.10.0 k4d-hide): the web image’s and the desktop app’s copies are @slandr/shared’s HCAPTCHA_OFFERED, off in 0.10.0', () => {
  assert.equal(HCAPTCHA_OFFERED, false)
  assert.equal(readFileSync(ENVSH, 'utf8').match(OFFERED_LINE)?.[1], String(HCAPTCHA_OFFERED))
  assert.equal(DESKTOP_HCAPTCHA_OFFERED, HCAPTCHA_OFFERED)
})

test('hcaptcha while hCaptcha isn’t offered (0.10.0 k4d-hide): taken, and the web image’s headers are those without the line, byte for byte, with one line saying so', () => {
  const none = startWith('')
  for (const value of ['hcaptcha', ' HCaptcha ']) {
    const r = startWith(value)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.frame, '')
    assert.equal(r.conf, none.conf)
    assert.match(r.stderr, /^SIGN_UP_CHECK_PROVIDER=hcaptcha is ignored in this version: hCaptcha isn't offered/)
    assert.equal(r.stderr.trim().split('\n').length, 1)
  }
  assert.equal(none.stderr, '')
})

test('hcaptcha (0.10.0 k4d, the switch on): only \'self\' added to the app’s frame-src; hCaptcha’s origins in the frame page’s own policy alone, the desktop app’s byte for byte', () => {
  const r = startWith('hcaptcha', { offered: true })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.frame, " 'self'")
  // The app's policy: the same directives, frame-src gaining 'self' and nothing else
  const before = directives(webPolicy('')), after = directives(webPolicy(r.frame))
  for (const [name, sources] of before) assert.deepEqual(after.get(name), name === 'frame-src' ? [...sources, "'self'"] : sources, name)
  assert.ok(!/hcaptcha/.test(webPolicy(r.frame)))
  // The frame page: the desktop app's policy for it, exactly, with hCaptcha's origins as its pages list them
  const csp = confHeader(r.conf, 'Content-Security-Policy')
  assert.equal(csp, framePolicy('hcaptcha'))
  for (const d of ['script-src', 'style-src', 'frame-src', 'connect-src']) for (const o of PROVIDER_ORIGINS.hcaptcha) assert.ok(directives(csp).get(d).includes(o), `${d} ${o}`)
  assert.deepEqual(directives(csp).get('frame-ancestors'), ["'self'"])
  assert.deepEqual(directives(csp).get('default-src'), ["'none'"])
  // sandboxed by its own policy, first, however it's opened (a link, a popup from the frame, a tab: read round 1, B1),
  // with the app's frame's flags and never allow-same-origin
  assert.match(csp, /^sandbox [^;]+; default-src 'none';/)
  assert.deepEqual(directives(csp).get('sandbox'), FRAME_SANDBOX.split(' '))
  assert.ok(!FRAME_SANDBOX.includes('allow-same-origin') && FRAME_SANDBOX.includes('allow-scripts'))
  assert.ok(!/unsafe|cloudflare/.test(csp))
  // …and every other header the app's pages carry, framing by its own origin only, from nothing else
  assert.equal(confHeader(r.conf, 'X-Frame-Options'), 'SAMEORIGIN')
  for (const name of ['X-Content-Type-Options', 'Referrer-Policy', 'Cross-Origin-Opener-Policy']) assert.equal(confHeader(r.conf, name), header(name), name)
  assert.equal(confHeader(r.conf, 'Permissions-Policy'), header('Permissions-Policy').replace('camera=(self), microphone=(self), display-capture=(self)', 'camera=(), microphone=(), display-capture=()'))
  assert.match(r.conf, /^add_header Strict-Transport-Security \$hsts always;$/m)
  assert.match(r.conf, /^try_files \/sign-up-check\.html =404;$/m)
  assert.equal(framePolicy('turnstile'), null)
  assert.equal(startWith('HCaptcha', { offered: true }).frame, " 'self'")
  assert.equal(r.stderr, '')
})

test('turnstile, recaptcha or anything else stops the container with a message (0.10.0 k4d), hCaptcha offered or not', () => {
  for (const offered of [false, true]) {
    const t = startWith('turnstile', { offered })
    assert.equal(t.status, 1)
    assert.match(t.stderr, /Cloudflare Turnstile doesn't run in the sandboxed frame/)
    for (const value of ['recaptcha', 'yes', 'hcaptcha;x']) {
      const r = startWith(value, { offered })
      assert.equal(r.status, 1, value)
      assert.match(r.stderr, /SIGN_UP_CHECK_PROVIDER must be hcaptcha, or empty for none/)
    }
  }
})
