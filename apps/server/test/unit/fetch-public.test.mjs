// The two outward fetches an Admin sets (0.10.0, F8, S103): an OpenID Connect issuer's discovery when a sign-in
// provider is saved (lib/signInProviders.ts checkOidcIssuer), and the scam sites list (lib/scamSites.ts
// fetchScamList), both through lib/outgoing.ts fetchPublic. Each name is looked up once and judged, the connection goes
// to exactly that address, and every redirect and (for OIDC) every address the settings name is judged the same way;
// a private one is refused before anything is sent there, unless OIDC_PRIVATE_ISSUERS names it.
//
// Nothing here leaves the machine: the names are answered by a stand-in resolver (node:dns patched), and every
// connection, wherever it was headed, is turned to a stand-in server on 127.0.0.1 and noted by the address it was
// headed for (`reached`). That is what each check reads: where the server would have connected.
//   pnpm --filter @slandr/server test:unit
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import dns from 'node:dns'
import dnsPromises from 'node:dns/promises'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'

process.env.DATABASE_URL = 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET = 'unit-tests-only-not-a-secret-at-all-0000'
process.env.OIDC_PRIVATE_ISSUERS = 'idp.campus.internal, Listed.Campus.Internal.'

// ------------------------------------------------------------ the stand-in names
// A public address each stand-in "site" has, and what the attacker's names answer: public at the first lookup, this
// machine at every one after (DNS rebinding). An answer in brackets is several addresses at once.
const PUB = { list: '93.184.215.14', list2: '93.184.215.15', idp: '93.184.215.16', redirector: '93.184.215.17', rebind: '93.184.215.18', standin: '93.184.215.19' }
const NAMES = {
  'list.example.com': [PUB.list], 'list2.example.com': [PUB.list2], 'rebind.example.com': [PUB.rebind, '127.0.0.1'],
  'idp.example.com': [PUB.idp], 'redirector.example.com': [PUB.redirector], 'standin.example.com': [PUB.standin],
  'rebind-idp.example.com': [PUB.rebind, '127.0.0.1'], 'home.example.com': ['127.0.0.1'], 'mixed.example.com': [[PUB.list, '10.0.0.7']],
  'idp.campus.internal': ['10.1.2.3'], 'listed.campus.internal': ['10.1.2.5'], 'other.campus.internal': ['10.1.2.4'],
  'slowdns-idp.example.com': [PUB.idp],
}
const lookups = {}
function answer(host) {
  const list = NAMES[host]
  if (!list) return null
  lookups[host] = (lookups[host] ?? 0) + 1
  return list[Math.min(lookups[host], list.length) - 1]
}
const notFound = (host) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host })
const realLookup = dns.lookup
dns.lookup = (host, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {} }
  if (typeof opts === 'number') opts = { family: opts }
  const a = answer(host)
  if (!a) return host === 'localhost' || net.isIP(host) ? realLookup(host, opts, cb) : process.nextTick(cb, notFound(host))
  const all = [a].flat().map((address) => ({ address, family: net.isIP(address) }))
  process.nextTick(() => (opts.all ? cb(null, all) : cb(null, all[0].address, all[0].family)))
}
// A resolver that hangs (Codex F8 C-SHOULD 2): a name under hang. answers nothing for HANG_MS, then that it isn't found
// (hanglong.: past the OIDC check's 8 seconds)
const HANG_MS = 2500
const hanging = new Set()
let resolving = 0, maxResolving = 0, slowAsked = 0
dnsPromises.lookup = async (host, opts = {}) => {
  if (host.startsWith('hang')) {
    const p = new Promise((_, no) => setTimeout(() => no(notFound(host)), host.startsWith('hanglong') ? 9000 : HANG_MS))
    hanging.add(p); p.catch(() => {}).finally(() => hanging.delete(p))
    return p
  }
  // (a working resolver that answers after a few ms: slow<ms>-…, fix round 4, read 3 B3)
  // (how many of those are with the resolver at once, and how many it was asked: fix round 5, read 4 S1)
  const slow = /^slow(\d+)-/.exec(host)
  if (slow) {
    slowAsked++; maxResolving = Math.max(maxResolving, ++resolving)
    try { await new Promise((r) => setTimeout(r, Number(slow[1]))) } finally { resolving-- }
  }
  const a = net.isIP(host) ? host : slow ? PUB.list : answer(host)
  if (!a) throw notFound(host)
  const all = [a].flat().map((address) => ({ address, family: net.isIP(address) }))
  return opts.all ? all : all[0]
}
syncBuiltinESMExports()

// ------------------------------------------------------------ every connection to the stand-in servers
const reached = []
let HTTPS_PORT = 0, HTTP_PORT = 0
const realConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (o && typeof o === 'object' && o.port !== undefined && !o.path && HTTPS_PORT) {
    const port = this instanceof tls.TLSSocket ? HTTPS_PORT : HTTP_PORT
    if (net.isIP(o.host ?? '')) {
      reached.push(o.host)
      Object.assign(o, { host: '127.0.0.1', port })
    } else {
      const look = o.lookup ?? dns.lookup
      Object.assign(o, {
        port,
        lookup: (host, opts, cb) => look(host, opts, (err, address) => {
          if (err) return cb(err)
          const first = Array.isArray(address) ? address[0].address : address
          reached.push(first)
          return Array.isArray(address) ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)
        }),
      })
    }
  }
  return realConnect.apply(this, args)
}

// ------------------------------------------------------------ the stand-in servers (one https, one http)
const dir = mkdtempSync(join(tmpdir(), 'fetch-public-'))
const san = ['list.example.com', 'list2.example.com', 'rebind.example.com', 'idp.example.com', 'redirector.example.com', 'standin.example.com',
  'rebind-idp.example.com', 'home.example.com', 'mixed.example.com', 'idp.campus.internal', 'listed.campus.internal', 'other.campus.internal', 'slowdns-idp.example.com'].map((n) => `DNS:${n}`).join(',')
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=stand-in', '-addext', `subjectAltName=${san},IP:10.0.0.1`,
  '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' })
const cert = readFileSync(join(dir, 'cert.pem'), 'utf8')
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert])

const LIST = 'scam-one.example\nscam-two.example\n'
const hit = []
function site(req, res) {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '')
  const path = req.url
  hit.push(`${host}${path}`)
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  const go = (to) => { res.writeHead(302, { location: to }); res.end() }
  const issuer = `https://${host}`
  const doc = (over = {}) => json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/jwks`, ...over })
  if (path === '/list.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(LIST) }
  if (path === '/hop') return go('https://list2.example.com/list.txt')
  if (path === '/to-private') return go('https://10.0.0.1/list.txt')
  if (path === '/to-http') return go('http://list2.example.com/list.txt')
  if (path.startsWith('/loop')) return go(`/loop${path.length}`)
  if (path === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(Buffer.alloc(4096, 'a')) }
  if (path === '/slow') return setTimeout(() => res.end('late'), 3000)
  if (path === '/.well-known/openid-configuration') {
    if (host === 'redirector.example.com') return go('http://10.0.0.1/.well-known/openid-configuration')
    if (host === 'standin.example.com') return doc({ token_endpoint: 'http://192.168.1.1/' })
    if (host === 'listed.campus.internal') return doc({ jwks_uri: 'https://other.campus.internal/jwks' })
    if (host === 'slowdns-idp.example.com') return doc({ token_endpoint: 'https://hanglong-token.example.com/token' })
    return doc()
  }
  res.writeHead(404); res.end('no')
}
const httpsServer = https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert }, site)
const httpServer = http.createServer(site)
await new Promise((r) => httpsServer.listen(0, '127.0.0.1', r))
await new Promise((r) => httpServer.listen(0, '127.0.0.1', r))
HTTPS_PORT = httpsServer.address().port
HTTP_PORT = httpServer.address().port
after(() => { httpsServer.close(); httpServer.close(); rmSync(dir, { recursive: true, force: true }) })

const { checkOidcIssuer } = await import('../../src/lib/signInProviders.ts')
const { fetchScamList } = await import('../../src/lib/scamSites.ts')
const outgoing = await import('../../src/lib/outgoing.ts')

const fresh = () => { reached.length = 0; hit.length = 0; for (const k of Object.keys(lookups)) delete lookups[k] }
const PRIVATE = /^(127\.|10\.|192\.168\.|169\.254\.|::1$|::ffff:127\.)/
const refusal = async (work) => { try { await work(); return null } catch (err) { return err.message } }

// ------------------------------------------------------------ OIDC: an Admin with Manage access saving issuers
const privateWords = (host) => `${host} is on a private network. To use a sign-in provider on your own network, add its name to OIDC_PRIVATE_ISSUERS in deploy/.env.`

test('OIDC: an issuer on this machine or its network is refused before anything is sent there', async () => {
  for (const [issuer, host] of [['http://127.0.0.1:5432', '127.0.0.1'], ['http://169.254.169.254', '169.254.169.254'], ['http://[::ffff:127.0.0.1]:6379', '::ffff:7f00:1'],
    ['https://home.example.com', 'home.example.com'], ['https://mixed.example.com', 'mixed.example.com'], ['https://other.campus.internal', 'other.campus.internal']]) {
    fresh()
    const said = await refusal(() => checkOidcIssuer(issuer))
    console.log(`  ${issuer}: reached ${JSON.stringify(reached)}, said ${JSON.stringify(said)}`)
    assert.equal(said, privateWords(host), issuer)
    assert.deepEqual(reached, [], `${issuer}: nothing connected`)
  }
})

test('OIDC: a public issuer that redirects to a private address is refused before the redirect is followed', async () => {
  fresh()
  const said = await refusal(() => checkOidcIssuer('https://redirector.example.com'))
  console.log(`  redirector: reached ${JSON.stringify(reached)}, said ${JSON.stringify(said)}`)
  assert.equal(said, privateWords('10.0.0.1'))
  assert.deepEqual(reached, [PUB.redirector])
})

test('OIDC: a public issuer whose settings name a private token endpoint is refused', async () => {
  fresh()
  const said = await refusal(() => checkOidcIssuer('https://standin.example.com'))
  console.log(`  standin: reached ${JSON.stringify(reached)}, said ${JSON.stringify(said)}`)
  assert.equal(said, privateWords('192.168.1.1'))
  assert.deepEqual(reached, [PUB.standin])
})

test('OIDC: a name that turns private after it was checked is connected to at the address checked, and its endpoints (on that name, now private) refused', async () => {
  fresh()
  const said = await refusal(() => checkOidcIssuer('https://rebind-idp.example.com'))
  console.log(`  rebind-idp: lookups ${lookups['rebind-idp.example.com']}, reached ${JSON.stringify(reached)}, said ${JSON.stringify(said)}`)
  assert.deepEqual(reached, [PUB.rebind], 'the discovery document from the address checked, nothing private')
  assert.equal(said, privateWords('rebind-idp.example.com'))
})

test('OIDC, honest use: a public issuer saves; a listed private one saves; its settings may name only listed private hosts', async () => {
  fresh()
  assert.equal(await refusal(() => checkOidcIssuer('https://idp.example.com/')), null)
  assert.deepEqual(reached, [PUB.idp])
  fresh()
  assert.equal(await refusal(() => checkOidcIssuer('https://idp.campus.internal')), null, 'listed in OIDC_PRIVATE_ISSUERS')
  assert.deepEqual(reached, ['10.1.2.3'])
  fresh()
  assert.equal(await refusal(() => checkOidcIssuer('https://listed.campus.internal')), privateWords('other.campus.internal'), 'listed with a final dot and capitals; its jwks_uri isn’t')
  // Unchanged: an issuer that doesn't answer, or answers another name
  fresh()
  assert.match(await refusal(() => checkOidcIssuer('https://nowhere.example.com')), /^Couldn’t reach https:\/\/nowhere\.example\.com\/\.well-known/)
})

// ------------------------------------------------------------ the scam sites list: an Admin with Manage safety
/** As much of the database as fetchScamList uses: the instance's settings row, and what it keeps of the list. */
function standInFastify(url) {
  const row = { id: 1, scamList: { enabled: true, url } }
  const kept = []
  const chain = (result) => {
    const p = new Proxy(function () {}, {
      get: (_, k) => (k === 'then' ? (res, rej) => Promise.resolve(result()).then(res, rej) : () => p),
      apply: () => p,
    })
    return p
  }
  const db = {
    select: () => chain(() => [row]),
    update: () => ({ set: (v) => { Object.assign(row, v); return chain(() => []) } }),
    transaction: async (work) => work({ execute: async () => {}, insert: () => ({ values: (rows) => { kept.push(...rows.map((r) => r.host)); return chain(() => []) } }) }),
  }
  return { fastify: { db, log: { warn() {}, error() {} } }, row, kept }
}

test('scam list: a name that turns to this machine after the check is fetched from the address checked', async () => {
  fresh()
  const { fastify, kept } = standInFastify('https://rebind.example.com/list.txt')
  const said = await refusal(() => fetchScamList(fastify))
  console.log(`  rebind: lookups ${lookups['rebind.example.com']}, reached ${JSON.stringify(reached)}, said ${JSON.stringify(said)}, kept ${kept.length}`)
  assert.deepEqual(reached, [PUB.rebind], 'connected only to the address it checked')
  assert.equal(lookups['rebind.example.com'], 1, 'looked up once')
  assert.equal(said, null)
  assert.deepEqual(kept, ['scam-one.example', 'scam-two.example'])
})

test('scam list: private addresses, and redirects to them, keep their words', async () => {
  for (const [url, words] of [['https://home.example.com/list.txt', 'That address isn’t on the open internet.'], ['https://list.example.com/to-private', 'That address isn’t on the open internet.'],
    ['https://list.example.com/to-http', 'That address isn’t on the open internet.'], ['http://list.example.com/list.txt', 'That address isn’t on the open internet.'],
    ['https://127.0.0.1/list.txt', 'That address isn’t on the open internet.'], ['https://list.example.com/loop', 'The address redirects too many times.']]) {
    fresh()
    const { fastify, row } = standInFastify(url)
    const said = await refusal(() => fetchScamList(fastify))
    assert.equal(said, words, url)
    assert.equal(row.scamList.error, words, `${url}: the Safety page says so`)
    assert.equal(reached.some((a) => PRIVATE.test(a)), false, `${url}: nothing private connected (${JSON.stringify(reached)})`)
  }
})

test('scam list, honest use: fetched from a public site, through a redirect to another public one', async () => {
  fresh()
  const { fastify, kept, row } = standInFastify('https://list.example.com/hop')
  assert.equal(await refusal(() => fetchScamList(fastify)), null)
  assert.deepEqual(reached, [PUB.list, PUB.list2])
  assert.deepEqual(kept, ['scam-one.example', 'scam-two.example'])
  assert.equal(row.scamList.count, 2)
})

// ------------------------------------------------------------ fetchPublic's own limits
test('fetchPublic: at most MAX_REDIRECTS redirects, max bytes, the time limit, and webhooks’ checkTarget as before', async () => {
  fresh()
  await assert.rejects(outgoing.fetchPublic('https://list.example.com/loop', { max: 1000, timeoutMs: 5000, accept: '*/*' }), (e) => e.why === 'hops')
  assert.equal(hit.length, outgoing.MAX_REDIRECTS + 1)
  await assert.rejects(outgoing.fetchPublic('https://list.example.com/big', { max: 1000, timeoutMs: 5000, accept: '*/*' }), (e) => e.why === 'size')
  const started = Date.now()
  await assert.rejects(outgoing.fetchPublic('https://list.example.com/slow', { max: 1000, timeoutMs: 300, accept: '*/*' }), (e) => e.why === 'timeout')
  assert.ok(Date.now() - started < 2000)
  const got = await outgoing.fetchPublic('http://list.example.com/list.txt', { max: 1000, timeoutMs: 5000, accept: '*/*' })
  assert.deepEqual([got.status, got.body.toString()], [200, LIST])
  assert.deepEqual(await outgoing.checkTarget('https://home.example.com/hook'), { ok: false, error: 'Refused: a private address' })
  assert.deepEqual(await outgoing.checkTarget('https://nowhere.example.com/hook'), { ok: false, error: 'The name can’t be found' })
  const ok = await outgoing.checkTarget('https://list.example.com/hook')
  assert.deepEqual([ok.ok, ok.address, ok.family], [true, PUB.list, 4])
})

test('a lookup that hangs ends at the deadline (Codex F8 C-SHOULD 2): fetchPublic\'s, the OIDC endpoints\'; and no more than two wait at once', async () => {
  fresh()
  let started = Date.now()
  await assert.rejects(outgoing.fetchPublic('https://hang.example.com/list.txt', { max: 1000, timeoutMs: 300, accept: '*/*' }), (e) => e.why === 'timeout')
  const first = Date.now() - started
  console.log(`  a hung lookup: given up after ${first} ms (timeoutMs 300; the resolver answers after ${HANG_MS})`)
  assert.ok(first < 1000, `${first} ms`)
  assert.deepEqual(reached, [])
  // Two now wait (the one above and this): a third isn't started, a public name's included, until one ends; it waits
  // for a slot until its own deadline (fix round 5, read 4 S1: before, it was refused at once), so with a short one
  // it's refused at that deadline, and with a longer one it's fetched once a hung lookup answers
  started = Date.now()
  await assert.rejects(outgoing.fetchPublic('https://hang2.example.com/', { max: 1000, timeoutMs: 300, accept: '*/*' }), (e) => e.why === 'timeout')
  const asked = lookups['list.example.com'] ?? 0
  let at = Date.now()
  await assert.rejects(outgoing.fetchPublic('https://list.example.com/list.txt', { max: 1000, timeoutMs: 500, accept: '*/*' }), (e) => e.why === 'timeout')
  const shortMs = Date.now() - at
  assert.equal(lookups['list.example.com'] ?? 0, asked, 'the third was never started')
  at = Date.now()
  const waited = await outgoing.fetchPublic('https://list.example.com/list.txt', { max: 1000, timeoutMs: 5000, accept: '*/*' })
  const longMs = Date.now() - at
  console.log(`  two hung lookups waiting: a third with 500 ms refused after ${shortMs} ms, not started; one with 5 s fetched after ${longMs} ms, once a hung one answered`)
  assert.ok(shortMs >= 450 && shortMs < 1000, `${shortMs} ms`)
  assert.equal(waited.body.toString(), LIST)
  assert.ok(Date.now() - started >= HANG_MS - 400, 'it waited for a hung lookup to answer')
  await Promise.allSettled([...hanging])
  // Once they've ended: as before
  const got = await outgoing.fetchPublic('https://list.example.com/list.txt', { max: 1000, timeoutMs: 3000, accept: '*/*' })
  assert.equal(got.body.toString(), LIST)
  // The OIDC check: an issuer whose settings name a token endpoint on a name whose lookup hangs past the check's 8
  // seconds: refused at them, not let through when the resolver gives up
  started = Date.now()
  const said = await refusal(() => checkOidcIssuer('https://slowdns-idp.example.com'))
  console.log(`  an OIDC endpoint whose lookup hangs: ${JSON.stringify(said)} after ${Date.now() - started} ms`)
  assert.equal(said, 'Couldn’t reach https://hanglong-token.example.com. Check the address, and that this server can reach it.')
  assert.ok(Date.now() - started < 8500)
  await Promise.allSettled([...hanging])
  // Webhooks' checkTarget (1.0.0): a lookup that ends before its deadline says so as before
  assert.deepEqual(await outgoing.checkTarget('https://hang-hook.example.com/hook'), { ok: false, error: 'The name can’t be found' })
  await Promise.allSettled([...hanging])
})

test('webhooks\' checkTarget: a lookup that hangs ends at LOOKUP_MS, and two given up on hold off a third until its own deadline (1.0.0, review B S2; fix rounds 4 and 5)', async () => {
  fresh()
  // Before, it waited for the resolver however long it took, each holding one of the machine's few lookup threads
  const started = Date.now()
  const [a, b] = await Promise.all([outgoing.checkTarget('https://hanglong-hook.example.com/hook'), outgoing.checkTarget('https://hanglong-hook2.example.com/hook')])
  const tookMs = Date.now() - started
  // two given up on and still waiting: a third, a public name's included, isn't started; it waits for a slot until its
  // own deadline (fix round 5: before, it was refused at once)
  const asked = lookups['list.example.com'] ?? 0
  const at = Date.now()
  const third = await outgoing.checkTarget('https://list.example.com/hook')
  const thirdMs = Date.now() - at
  assert.equal(lookups['list.example.com'] ?? 0, asked, 'the third was never started')
  // …while fetchPublic's lookups have their own two (fix round 3, read 2 S4: before, the webhooks' hung names took them)
  const fetched = await outgoing.fetchPublic('https://list.example.com/list.txt', { max: 1000, timeoutMs: 3000, accept: '*/*' }).then((r) => r.body.toString(), (e) => `refused: ${e.why}`)
  console.log(`  two hung webhook lookups: given up after ${tookMs} ms (LOOKUP_MS ${outgoing.LOOKUP_MS}; the resolver answers after 9000); a third refused after ${thirdMs} ms, not started; fetchPublic's own lookup ${fetched === LIST ? 'fetched' : fetched}`)
  assert.deepEqual([a, b, third], [0, 0, 0].map(() => ({ ok: false, error: outgoing.NAME_TOO_SLOW })))
  assert.ok(tookMs < outgoing.LOOKUP_MS + 1000, `${tookMs} ms`)
  assert.ok(thirdMs >= outgoing.LOOKUP_MS - 100 && thirdMs < outgoing.LOOKUP_MS + 1000, `${thirdMs} ms`)
  assert.equal(fetched, LIST)
  await Promise.allSettled([...hanging])
  const ok = await outgoing.checkTarget('https://list.example.com/hook')
  assert.deepEqual([ok.ok, ok.address], [true, PUB.list])
})

test('webhooks\' checkTarget: lookups past the two in progress wait for a slot, never refused while within their deadline (fix round 4, read 3 B3; fix round 5)', async () => {
  fresh()
  // In fix round 3, a third lookup at the same moment was refused at once ("The name took too long to look up"): 1 of 3
  // and 8 of 10 at once, whatever the resolver's speed
  const refusedOf = async (n, ms, gap = 0) => {
    const all = []
    for (let i = 0; i < n; i++) {
      all.push(outgoing.checkTarget(`https://slow${ms}-${i}.example.com/hook`))
      if (gap) await new Promise((r) => setTimeout(r, gap))
    }
    return (await Promise.all(all)).filter((r) => !r.ok).length
  }
  const got = { '3 at once, 20 ms': await refusedOf(3, 20), '10 at once, 20 ms': await refusedOf(10, 20), '10 at once, 50 ms': await refusedOf(10, 50),
    '10, 5 ms apart, 50 ms': await refusedOf(10, 50, 5), '25, 5 ms apart, 20 ms': await refusedOf(25, 20, 5) }
  console.log(`  refused: ${JSON.stringify(got)}`)
  assert.deepEqual(Object.values(got), [0, 0, 0, 0, 0])
})

test('webhooks\' checkTarget: slow names hold at most two resolver threads, and one name is looked up once at a time (fix round 5, read 4 S1)', async () => {
  fresh()
  // In fix round 4 only lookups given up on counted: ten names answering in 500 ms were with the resolver all at once,
  // each holding one of its few threads (libuv's 4, which files, sharp and the other lookups share)
  maxResolving = 0
  const tenNames = await Promise.all(Array.from({ length: 10 }, (_, i) => outgoing.checkTarget(`https://slow500-${i}.example.com/hook`)))
  const atOnce = maxResolving
  // …while fetchPublic's pool has its own two: its lookup isn't held up by them
  maxResolving = 0
  const both = await Promise.all([...Array.from({ length: 4 }, (_, i) => outgoing.checkTarget(`https://slow500-b${i}.example.com/hook`)),
    outgoing.reachOf('slow20-issuer.example.com', [], Date.now() + 10_000)])
  // One busy webhook: ten calls to one name at once ask the resolver once
  slowAsked = 0
  const oneName = await Promise.all(Array.from({ length: 10 }, () => outgoing.checkTarget('https://slow200-same.example.com/hook')))
  console.log(`  ten names at 500 ms: ${tenNames.filter((r) => r.ok).length}/10 looked up, at most ${atOnce} with the resolver at once; ten calls to one name: the resolver asked ${slowAsked} time(s)`)
  assert.deepEqual(tenNames.map((r) => r.ok), Array(10).fill(true))
  assert.equal(atOnce, 2)
  assert.deepEqual(both.map((r) => r.ok), Array(5).fill(true))
  assert.ok(maxResolving <= 3, `${maxResolving}`)
  assert.deepEqual(oneName.map((r) => r.ok), Array(10).fill(true))
  assert.equal(slowAsked, 1)
})

test('addresses that carry or name private space aren\'t public (1.0.0, review B N1)', () => {
  const refused = ['2002:7f00:1::1', '2002:a9fe:a9fe::1', '2002:0a00:0001::1', '::ffff:0:7f00:1', '::ffff:0:808:808', 'fec0::1', 'feff::1', '100::1', '100::ffff:1', '2001::1', '2001:0:4136:e378::1']
  const allowed = ['2002:5db8:d70e::1', '2001:4860:4860::8888', '2606:4700::1111', '101::1', '93.184.215.14']
  assert.deepEqual(refused.filter((a) => outgoing.isPublicAddress(a)), [])
  assert.deepEqual(allowed.filter((a) => !outgoing.isPublicAddress(a)), [])
})

test('reserved IPv6 ranges aren\'t public (1.0.0 fix round 3, read 2 N4)', () => {
  const refused = ['2001:db8::1', '3fff::1', '3fff:fff::1', '2001:10::1', '2001:1f::1', '2001:20::1', '2001:2f::1', '2001:2::1', '2001:2:0:ffff::1', '5f00::1', '5f00:ffff::1']
  const allowed = ['3fff:1000::1', '2001:30::1', '2001:2:1::1', '5f01::1', '2001:4860:4860::8888']
  assert.deepEqual(refused.filter((a) => outgoing.isPublicAddress(a)), [])
  assert.deepEqual(allowed.filter((a) => !outgoing.isPublicAddress(a)), [])
})
