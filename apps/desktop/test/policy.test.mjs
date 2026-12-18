// The policy the app's copy of the web client runs under (policy.js): the instance's own, kept once read; when it
// can't be read, the last one read from that instance (kept on disk) or the stand-in, for that page alone, so the next
// page load asks again (0.10.0 K6: an app started offline kept the stand-in until it quit). Plain Node:
//   node --test apps/desktop/test/policy.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FALLBACK_POLICY, policyCache } from '../src/policy.js'

const INSTANCE = "default-src 'self'; connect-src 'self' wss://lk.example"
/** The instance's front page as net.fetch gives it: its status, the address it came from at the end, its policy. */
const answers = (origin, policy, { status = 200, url = `${origin}/` } = {}) =>
  ({ ok: status >= 200 && status < 300, status, url, headers: { get: (name) => (name === 'content-security-policy' ? policy : null) } })

test('offline at start, the stand-in; once the network is back, the instance’s own policy, then kept', async () => {
  let online = false, asked = 0
  const policies = policyCache(async (o) => { asked++; if (!online) throw new Error('offline'); return answers(o, INSTANCE) })
  assert.equal(await policies.policyFor('https://kestrel.lan'), FALLBACK_POLICY)
  assert.equal(await policies.policyFor('https://kestrel.lan'), FALLBACK_POLICY)
  online = true
  assert.equal(await policies.policyFor('https://kestrel.lan'), INSTANCE)
  online = false
  assert.equal(await policies.policyFor('https://kestrel.lan'), INSTANCE)
  assert.equal(asked, 3)
})

test('an answer with no policy is the stand-in, asked again next time; forgetting an instance asks again', async () => {
  let policy = null, asked = 0
  const policies = policyCache(async (o) => { asked++; return answers(o, policy) })
  assert.equal(await policies.policyFor('https://kestrel.lan'), FALLBACK_POLICY)
  policy = INSTANCE
  assert.equal(await policies.policyFor('https://kestrel.lan'), INSTANCE)
  policies.forget('https://kestrel.lan')
  policy = "default-src 'self'"
  assert.equal(await policies.policyFor('https://kestrel.lan'), "default-src 'self'")
  assert.equal(asked, 3)
})

/** A store as client.js keeps it (policies.json), in memory, counting its writes. */
const memory = (start = {}) => { let all = { ...start }, writes = 0; return { read: () => all, write: (next) => { all = { ...next }; writes++ }, all: () => all, writes: () => writes } }

test('a read that fails runs under the last policy read from that instance, kept on disk; the stand-in only for one never read', async () => {
  const store = memory({ 'https://kestrel.lan': INSTANCE })
  let online = false
  const policies = policyCache(async (o) => { if (!online) throw new Error('offline'); return answers(o, "default-src 'self'; connect-src 'self' wss://lk2.example") }, store)
  assert.equal(await policies.policyFor('https://kestrel.lan'), INSTANCE)
  assert.equal(await policies.policyFor('https://other.lan'), FALLBACK_POLICY)
  online = true
  assert.equal(await policies.policyFor('https://kestrel.lan'), "default-src 'self'; connect-src 'self' wss://lk2.example")
  assert.deepEqual(store.all(), { 'https://kestrel.lan': "default-src 'self'; connect-src 'self' wss://lk2.example" })
  assert.equal(store.writes(), 1)
  // the next start, offline again: the newest one read
  online = false
  assert.equal(await policyCache(async () => { throw new Error('offline') }, store).policyFor('https://kestrel.lan'), "default-src 'self'; connect-src 'self' wss://lk2.example")
})

test('the same policy read again writes nothing; forgetting an instance takes its kept policy; a bad store is the stand-in', async () => {
  const store = memory()
  const policies = policyCache(async (o) => answers(o, INSTANCE), store)
  await policies.policyFor('https://kestrel.lan')
  await policyCache(async (o) => answers(o, INSTANCE), store).policyFor('https://kestrel.lan')
  assert.equal(store.writes(), 1)
  policies.forget('https://kestrel.lan')
  assert.deepEqual(store.all(), {})
  const broken = { read: () => { throw new Error('not JSON') }, write: () => { throw new Error('read-only') } }
  assert.equal(await policyCache(async () => { throw new Error('offline') }, broken).policyFor('https://kestrel.lan'), FALLBACK_POLICY)
  assert.equal(await policyCache(async (o) => answers(o, INSTANCE), broken).policyFor('https://kestrel.lan'), INSTANCE)
  // what isn't one header of an instance's (too long, more than one line, not text) is never used
  const odd = memory({ 'https://a.lan': 'x'.repeat(20_000), 'https://b.lan': "default-src *\r\nX-Other: y", 'https://c.lan': 7 })
  for (const o of ['https://a.lan', 'https://b.lan', 'https://c.lan']) assert.equal(await policyCache(async () => { throw new Error('offline') }, odd).policyFor(o), FALLBACK_POLICY)
})

test('each instance its own', async () => {
  const policies = policyCache(async (origin) => answers(origin, `default-src 'self'; connect-src 'self' ${origin}`))
  assert.equal(await policies.policyFor('https://a.example'), "default-src 'self'; connect-src 'self' https://a.example")
  assert.equal(await policies.policyFor('https://b.example'), "default-src 'self'; connect-src 'self' https://b.example")
})

test('only the instance’s own answer is used or kept: a redirect elsewhere, or an error page, is the kept one or the stand-in, asked again', async () => {
  // An http instance behind a captive portal, or anyone on its path: the front page redirected to their page, or an
  // error answered in its place, with a policy of theirs (0.10.0 K6, round 2's N4: it was kept across starts)
  const THEIRS = "default-src *; connect-src *"
  const store = memory({ 'http://kestrel.lan': INSTANCE })
  let answer = (o) => answers(o, THEIRS, { url: 'http://portal.example/login' }), asked = 0
  const policies = policyCache(async (o) => { asked++; return answer(o) }, store)
  assert.equal(await policies.policyFor('http://kestrel.lan'), INSTANCE)
  assert.equal(await policies.policyFor('http://never-read.lan'), FALLBACK_POLICY)
  answer = (o) => answers(o, THEIRS, { status: 511 })
  assert.equal(await policies.policyFor('http://kestrel.lan'), INSTANCE)
  answer = (o) => answers(o, THEIRS, { url: 'https://kestrel.lan/' }) // another origin, even the same host
  assert.equal(await policies.policyFor('http://kestrel.lan'), INSTANCE)
  answer = () => { throw new TypeError('Redirect was cancelled') } // what net.fetch does with redirect: 'manual'
  assert.equal(await policies.policyFor('http://kestrel.lan'), INSTANCE)
  assert.deepEqual(store.all(), { 'http://kestrel.lan': INSTANCE })
  assert.equal(store.writes(), 0)
  // the instance answering again (Electron's net.fetch gives no address for an answer): its own, kept as before
  answer = (o) => answers(o, "default-src 'self'", { url: '' })
  assert.equal(await policies.policyFor('http://kestrel.lan'), "default-src 'self'")
  assert.deepEqual(store.all(), { 'http://kestrel.lan': "default-src 'self'" })
  assert.equal(asked, 6)
})

test('the stand-in lets sockets go to the instance alone', () => {
  assert.match(FALLBACK_POLICY, /connect-src 'self';/)
  assert.doesNotMatch(FALLBACK_POLICY, /\bwss?:/)
})
