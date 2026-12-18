// Whom the server believes X-Forwarded-For from (0.10.0, S123; lib/trustProxy.ts): TRUST_PROXY's forms, a bad entry
// refused at start by name, only the connection's own peer judged (its rightmost entry taken), and names kept current:
// a peer the set doesn't hold has them looked up again, one lookup shared by all who wait, at most one started a
// second, a hung one given 2 s and never joined by another, and a name's last addresses kept when a lookup fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTrust, parseTrustProxy, bareAddress, LOOKUP_DEADLINE_MS } from '../../src/lib/trustProxy.ts'
import { readConfig } from '../../src/config.ts'

const base = { DATABASE_URL: 'postgresql://unit:unit@localhost:5432/unit', BETTER_AUTH_SECRET: 'unit-tests-only-not-a-secret-at-all-0000' }

test('the forms: true, unset or false, a list of addresses, ranges and names', () => {
  assert.deepEqual(parseTrustProxy('true'), { kind: 'all' })
  for (const off of [undefined, '', '  ', 'false', 'FALSE', '0', 'off', 'no']) assert.deepEqual(parseTrustProxy(off), { kind: 'none' }, String(off))
  assert.deepEqual(parseTrustProxy('web'), { kind: 'list', addresses: [], ranges: [], names: ['web'] })
  assert.deepEqual(parseTrustProxy(' 127.0.0.1, ::1  10.0.0.0/8,fd00::/8 web slandr-web.  localhost '), {
    kind: 'list', addresses: ['127.0.0.1', '::1'], ranges: [{ net: '10.0.0.0', prefix: 8, family: 4 }, { net: 'fd00::', prefix: 8, family: 6 }], names: ['web', 'slandr-web', 'localhost'],
  })
  assert.deepEqual(parseTrustProxy('::ffff:172.18.0.4').addresses, ['172.18.0.4'])
})

test('an entry that is none of these refuses start, by name', () => {
  for (const bad of ['web/33', '1.2.3', '10.0.0.0/33', '::/129', '10.0.0.0/x', 'we b,1.2.3', '-web', 'web!', 'http://web']) {
    const r = parseTrustProxy(bad)
    assert.ok('error' in r, bad)
    assert.match(r.error, /^TRUST_PROXY: ".+" isn't an address, a range \(CIDR\) or a name\. It takes true \(anyone\), or the proxies' addresses, ranges or names, such as 127\.0\.0\.1, 172\.18\.0\.0\/16 or web; unset believes no one\.$/, bad)
  }
  assert.match(parseTrustProxy('web, 1.2.3').error, /"1\.2\.3"/)
  const c = readConfig({ ...base, TRUST_PROXY: 'web/33' })
  assert.equal(c.success, false)
  assert.deepEqual(c.error.flatten().fieldErrors.TRUST_PROXY, ['TRUST_PROXY: "web/33" isn\'t an address, a range (CIDR) or a name. It takes true (anyone), or the proxies\' addresses, ranges or names, such as 127.0.0.1, 172.18.0.0/16 or web; unset believes no one.'])
  assert.deepEqual(readConfig({ ...base, TRUST_PROXY: 'web' }).data.TRUST_PROXY.names, ['web'])
  assert.deepEqual(readConfig({ ...base }).data.TRUST_PROXY, { kind: 'none' })
})

test('1, yes, on and TRUE stop the server at start, naming the setting and what it takes (L r1 N6)', () => {
  for (const yes of ['1', 'yes', 'YES', 'on', 'On', 'TRUE', 'True']) {
    const c = readConfig({ ...base, TRUST_PROXY: yes })
    assert.equal(c.success, false, yes)
    assert.deepEqual(c.error.flatten().fieldErrors.TRUST_PROXY, [`TRUST_PROXY: "${yes}" isn't one of its forms. It takes true (anyone), or the proxies' addresses, ranges or names, such as 127.0.0.1, 172.18.0.0/16 or web; unset believes no one.`], yes)
  }
  assert.deepEqual(readConfig({ ...base, TRUST_PROXY: 'true' }).data.TRUST_PROXY, { kind: 'all' })
})

test('unset, a request with X-Forwarded-For is said once in the log, with the setting to change (L r1 S2)', async () => {
  const warned = []
  const t = createTrust(parseTrustProxy(undefined), { log: { info() {}, warn: (...a) => warned.push(a) } })
  await t.ensure('127.0.0.1', undefined)
  assert.equal(warned.length, 0, 'not without the header')
  for (let i = 0; i < 1000; i++) await t.ensure('127.0.0.1', '203.0.113.7')
  assert.equal(warned.length, 1, 'once, not per request')
  assert.match(warned[0][0], /^TRUST_PROXY isn't set, and a request came with X-Forwarded-For: .*set TRUST_PROXY to its address \(127\.0\.0\.1 when it's on this machine\)/)
  assert.equal(warned[0][0].includes('203.0.113.7'), false, 'no visitor address in it')
  const tAll = createTrust(parseTrustProxy('true'), { log: { info() {}, warn: (...a) => warned.push(a) } })
  await tAll.ensure('127.0.0.1', '203.0.113.7')
  assert.equal(warned.length, 1, 'true says nothing')
})

test("the warning names TRUST_PROXY's addresses as the info line does, in its fields, which the log doesn't cut to /24 (L r1 N1)", async () => {
  const lines = []
  const log = { info: (m) => lines.push(['info', m]), warn: (...a) => lines.push(['warn', ...a]) }
  const t = createTrust(parseTrustProxy('127.0.0.2 10.9.0.0/16 slowname'), { lookup: async () => [{ address: '127.0.0.3', family: 4 }], log })
  await t.refresh()
  await t.ensure('192.0.2.50', '198.51.100.1')
  const info = lines.find(([l]) => l === 'info')[1]
  const [, fields, msg] = lines.find(([l]) => l === 'warn')
  assert.equal(info, 'TRUST_PROXY: X-Forwarded-For is believed from slowname (127.0.0.3)')
  assert.deepEqual(fields, { named: '127.0.0.2, 10.9.0.0/16, slowname (127.0.0.3)' })
  assert.match(msg, /^TRUST_PROXY: X-Forwarded-For came from an address it doesn't name, and was ignored/)
  // What app.ts's logMethod hook does to a warning: its words cleaned, its fields as they are
  const { cleanLogArgs } = await import('../../src/lib/errorLog.ts')
  const [keptFields, keptMsg] = cleanLogArgs([fields, msg])
  assert.deepEqual(keptFields, { named: '127.0.0.2, 10.9.0.0/16, slowname (127.0.0.3)' })
  assert.equal(keptMsg, msg)
  assert.equal(JSON.stringify(lines).includes('192.0.2.50'), false, 'the peer is not named')
})

test('only hop 0 is judged; the rightmost entry is the address (true: the leftmost, as before)', () => {
  const list = createTrust(parseTrustProxy('127.0.0.1 10.1.0.0/16'))
  assert.equal(list.trusts('127.0.0.1', 0), true)
  assert.equal(list.trusts('127.0.0.1', 1), false)
  assert.equal(list.trusts('10.1.2.3'), true)
  assert.equal(list.trusts('10.2.0.1'), false)
  assert.equal(list.trusts(undefined), false)
  assert.equal(list.trusts('garbage'), false)
  assert.equal(list.clientOf('127.0.0.1', '198.51.100.1, 198.51.100.2'), '198.51.100.2')
  assert.equal(list.clientOf('127.0.0.1', ['198.51.100.1', '198.51.100.3']), '198.51.100.3')
  assert.equal(list.clientOf('127.0.0.1', undefined), '127.0.0.1')
  assert.equal(list.clientOf('192.0.2.9', '198.51.100.1'), '192.0.2.9')
  const all = createTrust(parseTrustProxy('true'))
  assert.equal(all.trusts('192.0.2.9', 3), true)
  assert.equal(all.clientOf('192.0.2.9', '198.51.100.1, 198.51.100.2'), '198.51.100.1')
  const none = createTrust(parseTrustProxy(undefined))
  assert.equal(none.trusts('127.0.0.1'), false)
  assert.equal(none.clientOf('192.0.2.9', '198.51.100.1'), '192.0.2.9')
})

test('::ffff: peers match IPv4 entries, and bare addresses are what Better Auth is given', () => {
  const t = createTrust(parseTrustProxy('172.18.0.0/16 127.0.0.1'))
  assert.equal(t.trusts('::ffff:172.18.0.4'), true)
  assert.equal(t.trusts('::FFFF:127.0.0.1'), true)
  assert.equal(t.clientOf('::ffff:127.0.0.1', '203.0.113.5'), '203.0.113.5')
  assert.equal(bareAddress('::ffff:127.0.0.1'), '127.0.0.1')
  assert.equal(bareAddress('[2001:DB8::1]'), '2001:db8::1')
})

/** A resolver that answers from `table` (a name's addresses, an Error, or 'hang'), counting each lookup. */
function stub(table) {
  const s = { calls: 0, release: [] }
  s.lookup = async (name) => {
    s.calls++
    const v = table[name]
    if (v === 'hang') return new Promise((done) => s.release.push(() => done([{ address: '172.18.0.99', family: 4 }])))
    await new Promise((r) => setTimeout(r, 5))
    if (v instanceof Error || v === undefined) throw v ?? new Error('ENOTFOUND')
    return v.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  }
  return s
}
const quiet = { info() {}, warn() {} }

test('a peer not in the set triggers one lookup, shared by 100 waiting at once', async () => {
  const table = { web: ['172.18.0.4'] }
  const s = stub(table)
  let clock = 0
  const t = createTrust(parseTrustProxy('web'), { lookup: s.lookup, now: () => clock, log: quiet })
  await t.refresh()
  assert.equal(s.calls, 1)
  assert.equal(t.trusts('172.18.0.4'), true)
  // web made again: a new address
  table.web = ['172.18.0.7']
  clock += 5000
  await Promise.all(Array.from({ length: 100 }, () => t.ensure('172.18.0.7', '198.51.100.1')))
  assert.equal(s.calls, 2, 'one lookup for 100 requests')
  assert.equal(t.trusts('172.18.0.7'), true)
  assert.equal(t.trusts('172.18.0.4'), false, 'the old address is no longer believed')
  // a request from a believed peer, and one with no X-Forwarded-For, look nothing up
  clock += 5000
  await t.ensure('172.18.0.7', '198.51.100.1')
  await t.ensure('192.0.2.50', undefined)
  assert.equal(s.calls, 2)
})

test('a failed lookup, or one that finds nothing, keeps the last set', async () => {
  const table = { web: ['172.18.0.4'] }
  const s = stub(table)
  let clock = 0
  const t = createTrust(parseTrustProxy('web'), { lookup: s.lookup, now: () => clock, log: quiet })
  await t.refresh()
  table.web = new Error('EAI_AGAIN')
  clock += 2000
  await t.ensure('192.0.2.50', '198.51.100.1')
  assert.equal(s.calls, 2)
  assert.equal(t.trusts('172.18.0.4'), true)
  table.web = []
  clock += 2000
  await t.ensure('192.0.2.50', '198.51.100.1')
  assert.equal(s.calls, 3)
  assert.equal(t.trusts('172.18.0.4'), true)
})

test('a server started before web exists believes web once it is up', async () => {
  const table = {}
  const s = stub(table)
  let clock = 0
  const warned = []
  const t = createTrust(parseTrustProxy('web'), { lookup: s.lookup, now: () => clock, log: { info() {}, warn: (a, b) => warned.push(typeof a === 'string' ? a : `${b} ${JSON.stringify(a)}`) } })
  await t.refresh()
  assert.equal(t.trusts('172.18.0.4'), false)
  assert.match(warned[0], /^TRUST_PROXY: web isn't found yet/)
  table.web = ['172.18.0.4']
  clock += 1500
  await t.ensure('172.18.0.4', '198.51.100.1')
  assert.equal(t.trusts('172.18.0.4'), true)
  assert.equal(t.clientOf('172.18.0.4', '198.51.100.1'), '198.51.100.1')
})

test('at most one lookup a second under 1,000 requests from an untrusted peer', async () => {
  const s = stub({ web: ['172.18.0.4'] })
  let clock = 0
  const warned = []
  const t = createTrust(parseTrustProxy('web'), { lookup: s.lookup, now: () => clock, log: { info() {}, warn: (a, b) => warned.push(typeof a === 'string' ? a : `${b} ${JSON.stringify(a)}`) } })
  // 1,000 requests over 10 s (the clock moves 10 ms each), a few at once
  for (let i = 0; i < 1000; i += 4) {
    await Promise.all([0, 1, 2, 3].map(() => t.ensure('192.0.2.50', '198.51.100.1')))
    clock += 40
  }
  assert.ok(s.calls <= 10, `${s.calls} lookups in 10 s`)
  assert.ok(s.calls >= 9, `${s.calls} lookups in 10 s (one a second)`)
  assert.equal(warned.filter((m) => m.includes("doesn't name")).length, 1, 'said once a minute')
  assert.equal(warned.join().includes('192.0.2.50'), false, 'the peer is not named in the log')
})

test(`a hung lookup is given ${LOOKUP_DEADLINE_MS / 1000} s, and no other is started while it hangs`, async () => {
  const table = { web: 'hang' }
  const s = stub(table)
  let clock = 0
  const t = createTrust(parseTrustProxy('web'), { lookup: s.lookup, now: () => clock, log: quiet })
  const started = Date.now()
  await t.ensure('192.0.2.50', '198.51.100.1')
  const waited = Date.now() - started
  assert.ok(waited >= LOOKUP_DEADLINE_MS - 50 && waited < LOOKUP_DEADLINE_MS + 500, `waited ${waited} ms`)
  clock += 5000
  await t.ensure('192.0.2.50', '198.51.100.1')
  assert.equal(s.calls, 1, 'none started while one hangs')
  s.release.shift()()
  await new Promise((r) => setImmediate(r))
  clock += 5000
  table.web = ['172.18.0.4']
  await t.ensure('172.18.0.4', '198.51.100.1')
  assert.equal(s.calls, 2)
  assert.equal(t.trusts('172.18.0.4'), true)
})

test('names and fixed entries together; a name that resolves to IPv6 and IPv4', async () => {
  const s = stub({ web: ['172.18.0.4', 'fd00::4'], localhost: ['127.0.0.1', '::1'] })
  const t = createTrust(parseTrustProxy('10.9.0.1, web localhost'), { lookup: s.lookup, log: quiet })
  await t.refresh()
  for (const a of ['10.9.0.1', '172.18.0.4', 'fd00::4', '127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(t.trusts(a), true, a)
  assert.equal(t.trusts('fd00::5'), false)
  assert.deepEqual(t.stats().names, { web: ['172.18.0.4', 'fd00::4'], localhost: ['127.0.0.1', '::1'] })
})

test('the refresh is the first request hook: nothing reads request.ip before it (app.ts)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../../src/app.ts', import.meta.url), 'utf8')
  // (comments blanked, so only code counts)
  const body = src.slice(src.indexOf('async function buildApp')).replace(/^\s*\/\/.*$/gm, '')
  const ours = body.indexOf("fastify.addHook('onRequest', async (request) => {\n    await proxies().ensure(")
  assert.ok(ours > 0, 'the hook is there')
  // every other request hook and every plugin (cors's hook among them) comes after it
  for (const later of [/fastify\.addHook\('(onRequest|preParsing|preValidation|preHandler)'/g, /fastify\.register\(/g, /\brequest\.ip\b/g]) {
    const first = [...body.matchAll(later)].map((m) => m.index).filter((i) => i !== ours)
    assert.ok(first.length && Math.min(...first) > ours, `${later} after the refresh`)
  }
  // and the live connection's first step is the same
  const socket = readFileSync(new URL('../../src/socket/index.ts', import.meta.url), 'utf8')
  const use = socket.slice(socket.indexOf('\n  use(async (socket, next) => {'))
  assert.ok(use.indexOf('proxies().ensure(') < use.indexOf('socketAddress(') && use.indexOf('socketAddress(') < use.indexOf('auth.api.getSession'))
})
