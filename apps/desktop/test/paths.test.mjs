// What may load in a view's main frame, and what the copy answers (0.10.0 DA, paths.js): plain Node, no Electron.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COPY_SCRIPTS, DEV_BASELINE, FRAME_PAGE, INSTANCE_PATHS, NEVER, SANDBOX_POLICY, baselinePolicy, framePageFloor, canonicalPath, isClientPath, isFramePage, mayNavigate, sameOriginRefused, withPolicy } from '../src/paths.js'
import { FRAME_SANDBOX, HCAPTCHA_OFFERED, PROVIDER_ORIGINS, offeredProvider } from '../src/policy.js'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const O = 'https://kestrel.lan'

const INSTANCE = [
  ...INSTANCE_PATHS.map((p) => `${p}x`), ...INSTANCE_PATHS, ...INSTANCE_PATHS.map((p) => p.slice(0, -1)), ...NEVER,
  '/api/auth/get-session', '/media/a/b.png', '/socket.io/', '/desktop/slandr.AppImage',
  // Encoded, in another case, through dot segments, doubled or backward slashes: as a server might read them
  '/%61pi/x', '/%2561pi/x', '/API/x', '/Media/a.png', '/SW.JS', '/a/../api/x', '/a/%2e%2e/api/x', '/a/%2E%2E/media/x',
  '/a%2f..%2fapi/x', '//api/x', '/\\api/x', '/a\\..\\api/x', '/%2fapi/x', '/sw.js/../sw.js', '/./api/x',
]
/** The sign-up check's frame page, however it's written (k4d read round 1, B1) */
const FRAME_READINGS = ['/sign-up-check.html', '/Sign-Up-Check.HTML', '/%73ign-up-check.html', '/%2573ign-up-check.html', '/a/../sign-up-check.html',
  '//sign-up-check.html', '/\\sign-up-check.html', '/sign-up-check.html/', '/sign-up-check.html.', '/./sign-up-check.html']
const CLIENT = ['/', '/index.html', '/assets/index-abc.js', '/appearance.js', '/servers/1/channels/2', '/settings/computer',
  '/i/abc', '/sign-in', '/verified', '/media-library', '/apis', '/authors', '/desktopish', '/sw.json', '/a/sw.js', '/%E2%9C%93']

test('every instance path is the instance’s, however it’s written', () => {
  for (const p of INSTANCE) assert.equal(isClientPath(p), false, p)
})
test('the copy’s own pages, files and routes stay the copy’s', () => {
  for (const p of CLIENT) assert.equal(isClientPath(p), true, p)
})
test('a broken encoding is read as it is', () => {
  assert.equal(isClientPath('/%E0%A4%A'), true)
  assert.equal(isClientPath('/api%E0%A4%A/x'), true)
  assert.equal(isClientPath('/api/%E0%A4%A'), false)
  assert.equal(canonicalPath('/A/%2E%2E/B'), '/b')
})

test('a view’s main frame: only a client path on the instance’s own origin', () => {
  for (const p of CLIENT) assert.equal(mayNavigate(`${O}${p}`, O), true, p)
  for (const p of INSTANCE) assert.equal(mayNavigate(`${O}${p}`, O), false, p)
  assert.equal(mayNavigate(`${O}/?next=/api/x#/api/x`, O), true)
  assert.equal(mayNavigate('https://other.lan/', O), false)
  assert.equal(mayNavigate('http://kestrel.lan/', O), false, 'the other scheme of the same host')
  assert.equal(mayNavigate('https://kestrel.lan:8443/', O), false)
  for (const u of ['about:blank', 'data:text/html,x', 'javascript:alert(1)', 'file:///etc/passwd', 'slandr-app://welcome/', 'not a url', ''])
    assert.equal(mayNavigate(u, O), false, u)
  assert.equal(mayNavigate(`blob:${O}/7c2f`, O), false, 'a blob of its own origin: not a page of the copy (fix round 1)')
  assert.equal(mayNavigate('blob:https://other.lan/7c2f', O), false)
  assert.equal(mayNavigate(`${O}/`, ''), false)
})

test('the one log line: the instance’s own address, not another site', () => {
  assert.equal(sameOriginRefused(`${O}/api/x`, O), true)
  assert.equal(sameOriginRefused(`${O}/`, O), false)
  assert.equal(sameOriginRefused('https://accounts.example.com/o/auth', O), false)
})

test('the preload carries paths.js’s rule as it is, and reads paths the same way', () => {
  const block = (file) => { const s = readFileSync(path.join(SRC, file), 'utf8'); return s.slice(s.indexOf('// paths:begin'), s.indexOf('// paths:end')) }
  const ours = block('paths.js')
  assert.ok(ours.length > 200)
  assert.equal(block('preload.cjs'), ours)
  const theirs = new Function(`${ours}; return isClientPath`)()
  for (const p of [...INSTANCE, ...CLIENT]) assert.equal(theirs(p), isClientPath(p), p)
  const theirFrame = new Function(`${ours}; return isFramePage`)()
  for (const p of [...INSTANCE, ...CLIENT, ...FRAME_READINGS]) assert.equal(theirFrame(p), isFramePage(p), p)
  // and the preload withholds the bridge from the frame page, as mayNavigate keeps it out of the main frame
  assert.match(readFileSync(path.join(SRC, 'preload.cjs'), 'utf8'), /isClientPath\(here\.pathname\) && !isFramePage\(here\.pathname\)/)
  // and the list of prefixes is the one paths.js names
  for (const p of [...INSTANCE_PATHS, ...NEVER]) assert.ok(ours.includes(`'${p}'`), p)
})

test('an instance’s answer, sandboxed: status, headers and body kept', async () => {
  const body = 'x'.repeat(1000)
  const res = withPolicy(new Response(body.slice(0, 100), { status: 206, headers: { 'content-type': 'video/mp4', 'content-length': '100', 'content-range': 'bytes 0-99/1000', 'set-cookie': 'a=1; Path=/', 'content-security-policy': "default-src 'none'; sandbox" } }), SANDBOX_POLICY)
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-length'), '100')
  assert.equal(res.headers.get('content-range'), 'bytes 0-99/1000')
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/'])
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox, sandbox", 'the instance’s own and the shell’s, both enforced')
  assert.equal((await res.text()).length, 100)
  const plain = withPolicy(new Response('<script>1</script>', { headers: { 'content-type': 'text/html' } }), SANDBOX_POLICY)
  assert.equal(plain.headers.get('content-security-policy'), 'sandbox')
  assert.equal(await plain.text(), '<script>1</script>')
})
test('…a redirect stays a redirect, an empty answer stays empty', async () => {
  const r = withPolicy(new Response(null, { status: 302, headers: { location: '/api/x' } }), SANDBOX_POLICY)
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/api/x')
  for (const status of [204, 304]) {
    const e = withPolicy(new Response(null, { status }), SANDBOX_POLICY)
    assert.equal(e.status, status)
    assert.equal(e.body, null)
  }
})
test('…and an answer that can’t be remade is refused, not passed on bare', async () => {
  const fake = { status: 0, statusText: '', headers: new Headers(), body: null }
  const r = withPolicy(fake, SANDBOX_POLICY)
  assert.equal(r.status, 502)
  assert.equal(r.headers.get('content-security-policy'), 'sandbox')
})

test('the shell’s floor: no script but the copy’s own files, no plugins, no other base, forms or framing', () => {
  const o = 'https://kestrel.lan'
  const floor = baselinePolicy(o)
  for (const d of [`script-src ${o}/assets/ ${o}/appearance.js ${o}/voice-gate.worklet.js ${o}/share-sound.worklet.js;`, `worker-src ${o}/assets/;`, "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) assert.ok(floor.includes(d), d)
  assert.ok(!/unsafe|\*|script-src 'self'/.test(floor))
  // Every path it names is one of the copy's (answered from its files, client.js), never an instance's own address
  for (const p of COPY_SCRIPTS) assert.equal(isClientPath(p.endsWith('/') ? `${p}x.js` : p), true, p)
  assert.ok(!DEV_BASELINE.includes('script-src'))
})

/** Whether a policy's script-src lets a script at this address run (CSP Level 3's source matching, as far as these use it:
 * scheme and host, a *. host for its subdomains only, a path ending in / for what's under it, else that path exactly). */
function scriptRuns(policy, address) {
  const sources = policy.split(';').map((d) => d.trim().split(/\s+/)).find(([n]) => n === 'script-src')?.slice(1) ?? []
  const u = new URL(address)
  return sources.some((src) => {
    const m = src.match(/^(https?):\/\/(\*\.)?([^/]+)(\/.*)?$/)
    if (!m || `${m[1]}:` !== u.protocol) return false
    const hostOk = m[2] ? u.host.endsWith(`.${m[3]}`) : u.host === m[3]
    const path = m[4] ?? ''
    return hostOk && (!path || (path.endsWith('/') ? u.pathname.startsWith(path) : u.pathname === path))
  })
}

test('the floor, byte for byte as before k4d (with 0.10.2\'s share-sound worklet), and no outside origin or instance path runs under it', () => {
  const o = 'https://kestrel.lan'
  assert.equal(baselinePolicy(o), `script-src ${o}/assets/ ${o}/appearance.js ${o}/voice-gate.worklet.js ${o}/share-sound.worklet.js; worker-src ${o}/assets/; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`)
  for (const a of ['https://js.hcaptcha.com/1/api.js', 'https://hcaptcha.com/x.js', 'https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://evil.example/x.js',
    `${o}/api/x.js`, `${o}/media/x.js`, `${o}/sign-up-check.js`, `${o}/x.js`]) assert.equal(scriptRuns(baselinePolicy(o), a), false, a)
  assert.equal(scriptRuns(baselinePolicy(o), `${o}/assets/index-1.js`), true)
  // (0.10.2 win10-sound) The share's sound worklet, that one path of the copy's only
  assert.equal(scriptRuns(baselinePolicy(o), `${o}/share-sound.worklet.js`), true)
  for (const a of [`${o}/share-sound.worklet.js/x.js`, `${o}/api/share-sound.worklet.js`, `${o}/share-sound.worklet.jsx`]) assert.equal(scriptRuns(baselinePolicy(o), a), false, a)
})

test('the sign-up check’s frame page (k4d): its own script and the provider’s alone, and framed by its own origin', () => {
  const o = 'https://kestrel.lan'
  assert.equal(FRAME_PAGE, '/sign-up-check.html')
  assert.equal(isClientPath(FRAME_PAGE), true)
  assert.equal(isClientPath('/sign-up-check.js'), true)
  const floor = framePageFloor(o, PROVIDER_ORIGINS.hcaptcha)
  assert.equal(floor, `sandbox ${FRAME_SANDBOX}; script-src ${o}/sign-up-check.js https://hcaptcha.com https://*.hcaptcha.com; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`)
  for (const a of [`${o}/sign-up-check.js`, 'https://js.hcaptcha.com/1/api.js', 'https://newassets.hcaptcha.com/c/x.js', 'https://hcaptcha.com/1/api.js']) assert.equal(scriptRuns(floor, a), true, a)
  // still refused: every other origin (a look-alike too, and Turnstile's), the instance's own paths, and the copy's other scripts
  for (const a of ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://evil.example/x.js', 'https://hcaptcha.com.evil.example/x.js', 'https://evilhcaptcha.com/x.js', 'http://js.hcaptcha.com/1/api.js',
    `${o}/api/x.js`, `${o}/api/instance`, `${o}/media/x.js`, `${o}/auth/x.js`, `${o}/sign-up-check.js/../api/x.js`, `${o}/assets/index-1.js`, `${o}/x.js`, 'https://other.lan/sign-up-check.js'])
    assert.equal(scriptRuns(floor, a), false, a)
  assert.ok(!/unsafe|'self'.*script/.test(floor.split(';')[0]))
})

test('the frame page never loads in a view’s main frame, however it’s written (k4d read round 1, B1)', () => {
  for (const p of FRAME_READINGS) {
    assert.equal(isFramePage(p), true, p)
    assert.equal(mayNavigate(`${O}${p}`, O), false, p)
    assert.equal(mayNavigate(`${O}${p}?x#provider=hcaptcha`, O), false, p)
    assert.equal(sameOriginRefused(`${O}${p}`, O), true, p)
  }
  // its script and the app's other pages still do (the script as a file, never run as a page: the floor allows no inline)
  for (const p of ['/sign-up-check.js', '/sign-up-check', '/register', '/']) assert.equal(isFramePage(p), false, p)
  assert.equal(mayNavigate(`${O}/register`, O), true)
})

test('the frame page is sandboxed by its own policy, with the flags of the app’s frame, never allow-same-origin', () => {
  const floor = framePageFloor('https://kestrel.lan', PROVIDER_ORIGINS.hcaptcha)
  assert.ok(floor.startsWith(`sandbox ${FRAME_SANDBOX};`))
  assert.ok(!FRAME_SANDBOX.includes('allow-same-origin'))
  // the client's iframe (SignUpCheck.tsx) asks the same flags
  const tsx = readFileSync(path.resolve(SRC, '../../client/src/components/ui/SignUpCheck.tsx'), 'utf8')
  const attr = [...tsx.matchAll(/sandbox="([^"]*)"/g)].map((m) => m[1])
  assert.deepEqual(attr, [FRAME_SANDBOX])
})

test('hCaptcha isn’t offered in 0.10.0 (k4d-hide): the frame page is served for no instance, whatever its answer names, unless an unpackaged app’s SLANDR_TEST_HCAPTCHA turns it on', () => {
  assert.equal(HCAPTCHA_OFFERED, false)
  for (const kind of ['hcaptcha', 'altcha', 'off', 'turnstile', 'toString', '__proto__', null, undefined, 1]) assert.equal(offeredProvider(kind), null, String(kind))
  assert.equal(offeredProvider('hcaptcha', true), 'hcaptcha')
  for (const kind of ['altcha', 'off', 'turnstile', 'toString', '__proto__', null]) assert.equal(offeredProvider(kind, true), null, String(kind))
})
