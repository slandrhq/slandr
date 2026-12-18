// 0.10.0 DA (S89): an address typed without a scheme falls back to http only on a home or private network; anywhere
// else an instance that answers only over http isn't added (the answer says so). And (S106 d, DA-D5) what removing an
// instance asks of it and drops here. Plain Node, no Electron: the fetch is a stand-in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidates, mayFallBackToHttp, probeWith } from '../src/addresses.js'
import { SIGN_OUT_TIMEOUT_MS, signOutRequest, withoutInstanceTheme } from '../src/removal.js'

const SLANDR = { instance: { name: 'Kestrel', version: '0.10.0' } }
/** A network where each origin is 'slandr', 'other' (answers, not Slandr) or missing (nothing answers). */
function network(answers) {
  const asked = []
  const fetch = async (url, init) => {
    const origin = new URL(url).origin
    asked.push({ origin, init })
    const what = answers[origin]
    if (!what) throw new TypeError('net::ERR_CONNECTION_REFUSED')
    if (what === 'other') return new Response('<html>', { status: 404 })
    return new Response(JSON.stringify(SLANDR), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, asked }
}
const httpOnly = (host) => ({ [`http://${host}`]: 'slandr' })

// [typed, the network, what the probe says] — 30 addresses
const CASES = [
  // A public name: https or nothing, and an http-only one is named, not added
  ['chat.example.com', httpOnly('chat.example.com'), { ok: false, reason: 'http-only', origin: 'http://chat.example.com' }],
  ['chat.example.com', { 'https://chat.example.com': 'slandr' }, { ok: true, origin: 'https://chat.example.com' }],
  ['chat.example.com', { 'https://chat.example.com': 'other', 'http://chat.example.com': 'slandr' }, { ok: false, reason: 'http-only', origin: 'http://chat.example.com' }],
  ['chat.example.com', { 'https://chat.example.com': 'other', 'http://chat.example.com': 'other' }, { ok: false, reason: 'not-slandr' }],
  ['chat.example.com', {}, { ok: false, reason: 'unreachable' }],
  ['chat.example.com.', httpOnly('chat.example.com.'), { ok: false, reason: 'http-only', origin: 'http://chat.example.com.' }],
  ['slandr.example.org:8080', httpOnly('slandr.example.org:8080'), { ok: false, reason: 'http-only', origin: 'http://slandr.example.org:8080' }],
  ['lan.example.com', httpOnly('lan.example.com'), { ok: false, reason: 'http-only', origin: 'http://lan.example.com' }],
  ['kestrel.lan.example.com', httpOnly('kestrel.lan.example.com'), { ok: false, reason: 'http-only', origin: 'http://kestrel.lan.example.com' }],
  ['8.8.8.8', httpOnly('8.8.8.8'), { ok: false, reason: 'http-only', origin: 'http://8.8.8.8' }],
  ['172.32.0.1', httpOnly('172.32.0.1'), { ok: false, reason: 'http-only', origin: 'http://172.32.0.1' }],
  ['100.128.0.1', httpOnly('100.128.0.1'), { ok: false, reason: 'http-only', origin: 'http://100.128.0.1' }],
  ['[2001:db8::1]', httpOnly('[2001:db8::1]'), { ok: false, reason: 'http-only', origin: 'http://[2001:db8::1]' }],
  // A home or private network: http after https, as before
  ['kestrel.lan', httpOnly('kestrel.lan'), { ok: true, origin: 'http://kestrel.lan' }],
  ['kestrel', httpOnly('kestrel'), { ok: true, origin: 'http://kestrel' }],
  ['pi.local', httpOnly('pi.local'), { ok: true, origin: 'http://pi.local' }],
  ['box.home.arpa', httpOnly('box.home.arpa'), { ok: true, origin: 'http://box.home.arpa' }],
  ['chat.corp.internal', httpOnly('chat.corp.internal'), { ok: true, origin: 'http://chat.corp.internal' }],
  ['localhost:5173', httpOnly('localhost:5173'), { ok: true, origin: 'http://localhost:5173' }],
  ['app.localhost', httpOnly('app.localhost'), { ok: true, origin: 'http://app.localhost' }],
  ['127.0.0.1:5173', httpOnly('127.0.0.1:5173'), { ok: true, origin: 'http://127.0.0.1:5173' }],
  ['10.0.0.5', httpOnly('10.0.0.5'), { ok: true, origin: 'http://10.0.0.5' }],
  ['172.20.4.2', httpOnly('172.20.4.2'), { ok: true, origin: 'http://172.20.4.2' }],
  ['192.168.1.20:8080', httpOnly('192.168.1.20:8080'), { ok: true, origin: 'http://192.168.1.20:8080' }],
  ['100.101.102.103', httpOnly('100.101.102.103'), { ok: true, origin: 'http://100.101.102.103' }],
  ['[fd00::1]', httpOnly('[fd00::1]'), { ok: true, origin: 'http://[fd00::1]' }],
  ['kestrel.lan', { 'https://kestrel.lan': 'slandr', 'http://kestrel.lan': 'slandr' }, { ok: true, origin: 'https://kestrel.lan' }],
  // Typed with a scheme: as typed, and only that
  ['http://chat.example.com', httpOnly('chat.example.com'), { ok: true, origin: 'http://chat.example.com' }],
  ['https://kestrel.lan/', httpOnly('kestrel.lan'), { ok: false, reason: 'unreachable' }],
  ['HTTPS://Chat.Example.com/channels/1', { 'https://chat.example.com': 'slandr' }, { ok: true, origin: 'https://chat.example.com' }],
]

test('30 addresses: https first; http after it only on a home network; a public http-only instance named, not added', async () => {
  assert.equal(CASES.length, 30)
  for (const [typed, answers, want] of CASES) {
    const { fetch } = network(answers)
    const got = await probeWith(fetch, typed)
    const seen = got.ok ? { ok: true, origin: got.origin } : got
    assert.deepEqual(seen, want, typed)
    if (got.ok) assert.equal(got.name, 'Kestrel', typed)
  }
})

test('the order of the tries: https, then http; a scheme typed is the only try', async () => {
  const pub = network({})
  await probeWith(pub.fetch, 'chat.example.com')
  assert.deepEqual(pub.asked.map((a) => a.origin), ['https://chat.example.com', 'http://chat.example.com'])
  const typed = network({})
  await probeWith(typed.fetch, 'https://chat.example.com')
  assert.deepEqual(typed.asked.map((a) => a.origin), ['https://chat.example.com'])
  const found = network({ 'https://chat.example.com': 'slandr' })
  await probeWith(found.fetch, 'chat.example.com')
  assert.equal(found.asked.length, 1, 'https answered: http isn’t asked')
  // Every try goes without the app's cookies and skips the app's own handler
  for (const { init } of [...pub.asked, ...typed.asked]) {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.bypassCustomProtocolHandlers, true)
  }
})

test('not an address: nothing is asked', async () => {
  for (const bad of ['', '   ', 'ftp://chat.example.com', 'javascript://x', 'file:///etc/passwd', 'a b.example.com', 'user:pw@chat.example.com', 'https://', 'http://user@kestrel.lan', null, undefined]) {
    const { fetch, asked } = network({})
    assert.deepEqual(await probeWith(fetch, bad), { ok: false, reason: 'bad-address' }, String(bad))
    assert.equal(asked.length, 0, String(bad))
    assert.equal(candidates(bad), null, String(bad))
  }
})

test('mayFallBackToHttp: the home and private networks, and nothing else', () => {
  const local = ['localhost', 'localhost:5173', 'app.localhost', 'kestrel', 'KESTREL.LAN', 'kestrel.lan.', 'pi.local', 'box.home.arpa', 'chat.corp.internal',
    '10.0.0.5', '10.255.255.255', '127.0.0.1', '127.8.9.10:3000', '172.16.0.1', '172.31.255.254', '192.168.0.1', '169.254.1.1', '100.64.0.1', '100.127.255.255',
    '[::1]', '[fd00::1]', '[fc00::5]:8080', '[fe80::1]', '[febf::1]', '[::ffff:c0a8:114]', '[::ffff:7f00:1]']
  const pub = ['chat.example.com', 'chat.example.com.', 'slandr.app', 'lan.example.com', 'kestrel.lan.example.com', 'local.example', 'localhost.example.com', 'evil.internal.example.net',
    '8.8.8.8', '11.0.0.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '169.253.1.1', '100.63.255.255', '100.128.0.1', '9.255.255.255', '128.0.0.1',
    '[2001:db8::1]', '[fec0::1]', '[::ffff:808:808]', '[2606:4700::1111]', '', '[', '[zz::1]']
  for (const h of local) assert.equal(mayFallBackToHttp(h), true, h)
  for (const h of pub) assert.equal(mayFallBackToHttp(h), false, h)
})

test('removal: the sign-out request carries the session’s cookies and the instance’s Origin, and nothing else', () => {
  const r = signOutRequest('https://kestrel.lan', [{ name: '__Host-slandr.session_token', value: 'abc.def' }, { name: 'slandr.locale', value: 'en' }])
  assert.equal(r.url, 'https://kestrel.lan/api/auth/sign-out')
  assert.equal(r.init.method, 'POST')
  assert.equal(r.init.credentials, 'omit')
  assert.equal(r.init.bypassCustomProtocolHandlers, true)
  assert.deepEqual(r.init.headers, { cookie: '__Host-slandr.session_token=abc.def; slandr.locale=en', origin: 'https://kestrel.lan', 'content-type': 'application/json', accept: 'application/json' })
  assert.equal(signOutRequest('http://127.0.0.1:5197/', [{ name: 'a', value: 'b' }]).url, 'http://127.0.0.1:5197/api/auth/sign-out')
  assert.equal(signOutRequest('https://kestrel.lan', []), null, 'no cookies: nothing to end')
  assert.equal(signOutRequest('https://kestrel.lan', undefined), null)
  assert.equal(signOutRequest('slandr-app://welcome', [{ name: 'a', value: 'b' }]), null)
  assert.equal(signOutRequest('not an origin', [{ name: 'a', value: 'b' }]), null)
  // A cookie that would split the header is left out
  assert.equal(signOutRequest('https://kestrel.lan', [{ name: 'a', value: 'b\r\nx-evil: 1' }, { name: 'c', value: 'd;e=f' }, { name: 'g', value: 'h' }]).init.headers.cookie, 'g=h')
  assert.equal(SIGN_OUT_TIMEOUT_MS, 5000)
})

test('removal: the instance’s own theme goes, the others’ and the computer’s stay', () => {
  const look = { theme: 'dark', instanceThemes: { 'https://kestrel.lan': '{"a":1}', 'http://kestrel.lan': '{"b":2}', 'https://slandr.app': '{"c":3}' } }
  assert.deepEqual(withoutInstanceTheme(look, 'https://kestrel.lan'), { theme: 'dark', instanceThemes: { 'http://kestrel.lan': '{"b":2}', 'https://slandr.app': '{"c":3}' } })
  assert.equal(look.instanceThemes['https://kestrel.lan'], '{"a":1}', 'the kept look isn’t changed in place')
  assert.equal(withoutInstanceTheme(look, 'https://other.lan'), null)
  assert.equal(withoutInstanceTheme(undefined, 'https://kestrel.lan'), null)
  assert.equal(withoutInstanceTheme({ theme: 'light' }, 'https://kestrel.lan'), null)
})

test('removal (fix round 1): an instance takes only its own cookies, and its sign-out carries only those', async () => {
  const { ownCookies } = await import('../src/removal.js')
  const jar = [{ name: '__Host-slandr.session_token', secure: true }, { name: 'slandr.session_token', secure: false }, { name: 's_plain', secure: false }]
  const names = (list) => list.map((c) => c.name)
  // http and https on one host: http's are the plain ones, https keeps its Secure ones (and the plain ones are http's)
  assert.deepEqual(names(ownCookies('http://kestrel.test:3293', jar, ['https://kestrel.test:3293'])), ['slandr.session_token', 's_plain'])
  assert.deepEqual(names(ownCookies('https://kestrel.test:3293', jar, ['http://kestrel.test:3293'])), ['__Host-slandr.session_token'])
  // Alone on its host, all of them
  assert.deepEqual(names(ownCookies('https://kestrel.test', jar, ['https://other.test'])), names(jar))
  // A loopback http instance never takes a Secure cookie (Chromium sends them there)
  assert.deepEqual(names(ownCookies('http://127.0.0.7:3293', jar, [])), ['slandr.session_token', 's_plain'])
  assert.deepEqual(ownCookies('not an origin', jar), [])
})

test('fix round 2: what a name resolves to is judged, and 0.0.0.0/8 and :: count as this computer', async () => {
  const { isLocalAddress, mayFallBackToHttp } = await import('../src/addresses.js')
  for (const a of ['127.0.0.6', '10.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '0.1.2.3', '::1', '::', 'fd00::1', 'fe80::1', 'fe80::1%eth0', '::ffff:192.168.1.1', '[::1]'])
    assert.equal(isLocalAddress(a), true, a)
  for (const a of ['8.8.8.8', '93.184.216.34', '2606:4700::1111', '::ffff:8.8.8.8', 'example.com', '', null])
    assert.equal(isLocalAddress(a), false, String(a))
  assert.equal(mayFallBackToHttp('0.0.0.0:3292'), true)
  assert.equal(mayFallBackToHttp('[::]:3292'), true)
})
