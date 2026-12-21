// 1.0.0 without end-to-end encryption (batch 100-no-e2ee, slice 2): the client's stand-ins. Encrypted messages aren't in
// this version, so the e2ee store and the send gate must never hold a plain conversation's send or call (plan T4), the lock
// an earlier version stored must hold and ask nothing (critic M4) and stay as it was, and none of the cryptographic code
// may be left in the client's source (plan T1's source half; S4's scripts/check-no-e2ee.mjs reads the builds).
//   node --import tsx --test test/unit/no-e2ee-client.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'

// The stores reach Vite's own (import.meta.env, import.meta.glob for the catalogs): in the client's source, as node loads it
// here, those read as a test build with no catalogs
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  const found = await next(url, context)
  if (!url.includes('/apps/client/src/') || found.source == null) return found
  const text = typeof found.source === 'string' ? found.source : new TextDecoder().decode(found.source)
  return { ...found, source: text.replaceAll('import.meta.env', '({ MODE: "test", DEV: false, PROD: false, BASE_URL: "/" })').replace(/import\\.meta\\.glob(<\\w+>)?\\(/g, '((..._) => ({}))(') }
}`)}`)

// A browser's storage, with an earlier version's lock for the account: an encrypted conversation and one dropped
const stored = new Map()
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) }
globalThis.window = { location: { pathname: '/dms', origin: 'http://localhost', host: 'localhost', href: 'http://localhost/dms' }, addEventListener() {}, removeEventListener() {}, localStorage: globalThis.localStorage }
globalThis.document = { documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' }
const LOCK = JSON.stringify({ on: ['c-on'], dropped: ['c-dropped'], leaving: [] })
stored.set('slandr.e2ee.lock.u1', LOCK)

const { useDmStore } = await import('../../src/stores/dmStore.ts')
const { useServerStore } = await import('../../src/stores/serverStore.ts')
const { useE2eeStore, plainKey } = await import('../../src/stores/e2eeStore.ts')
const { gate, gateNow, ENCRYPTED_ONLY_SEND, ENCRYPTED_ONLY_CALL } = await import('../../src/lib/e2ee/sendGate.ts')

const row = (channelId, encryption) => ({ channelId, encryption, lastEncrypted: false, unread: false, mutedUntil: null, closedAt: null })
useDmStore.setState({ conversations: [row('c-off', 'off'), row('c-waiting', 'waiting'), row('c-on', 'on'), row('c-dropped', 'off')] })
useServerStore.setState({ channels: { s1: [{ id: 'server-channel' }] } })
const KINDS = ['message', 'upload', 'edit', 'react', 'forward', 'poll', 'vote', 'call']

test('T4: every kind of send and a call go plain in an unencrypted conversation, one waiting to be, one the list lacks, and a server\'s channel', async () => {
  let n = 0
  for (const channelId of ['c-off', 'c-waiting', 'c-dropped', 'c-unknown', 'server-channel']) {
    for (const kind of KINDS) {
      assert.deepEqual(gateNow(channelId, kind), { go: 'plain' }, `${channelId} ${kind}`)
      assert.deepEqual(await gate(channelId, kind), { go: 'plain' }, `${channelId} ${kind}`)
      n++
    }
  }
  console.log(`# ${n} plain sends and calls, none held or asked`)
})

test('an encrypted conversation holds what this version can\'t send there, in the instance\'s words, and lets a plain edit and a vote go', async () => {
  for (const kind of ['message', 'upload', 'react', 'forward', 'poll']) assert.deepEqual(gateNow('c-on', kind), { go: 'hold', why: 'state', words: ENCRYPTED_ONLY_SEND })
  assert.deepEqual(gateNow('c-on', 'call'), { go: 'hold', why: 'state', words: ENCRYPTED_ONLY_CALL })
  assert.deepEqual(gateNow('c-on', 'edit'), { go: 'plain' })
  assert.deepEqual(gateNow('c-on', 'edit', { sealedMessage: true }).go, 'hold')
  assert.deepEqual(gateNow('c-on', 'vote'), { go: 'plain' })
  // (never sealed, never asked)
  for (const c of ['c-on', 'c-off', 'c-waiting']) for (const kind of KINDS) assert.ok(!['sealed', 'ask'].includes((await gate(c, kind)).go))
})

test('M4: the lock an earlier version stored holds and asks nothing, and stays stored as it was', async () => {
  await useE2eeStore.getState().init('u1').catch(() => {})
  const e2ee = useE2eeStore.getState()
  for (const c of ['c-on', 'c-dropped', 'c-off']) {
    assert.equal(e2ee.lockHeld(c), false, c)
    assert.equal(e2ee.lockAsks(c), false, c)
  }
  assert.deepEqual(gateNow('c-dropped', 'call'), { go: 'plain' })
  assert.equal(stored.get('slandr.e2ee.lock.u1'), LOCK)
})

test('M4: every conversation counts as checked (a map that answers true for any id), and nothing is sealed or opened', async () => {
  const e2ee = useE2eeStore.getState()
  assert.equal(e2ee.checked?.['c-on'], true)
  assert.equal(e2ee.checked?.[crypto.randomUUID()], true)
  assert.deepEqual(e2ee.conversations, {})
  assert.equal(await e2ee.encryptFor('c-on', 'hello'), null)
  await assert.rejects(e2ee.reactSealed('c-on', 'm1', '👍', true))
  // (an encrypted message is marked not opened, so the screens draw its placeholder; a plain one is left alone)
  e2ee.open([{ id: 'm1', channelId: 'c-on', content: 'sealed', editedAt: null, e2eeEpoch: 3 }, { id: 'm2', channelId: 'c-off', content: 'hi', editedAt: null, e2eeEpoch: null }])
  const plain = useE2eeStore.getState().plain
  assert.equal(plain[plainKey({ id: 'm1', editedAt: null })], null)
  assert.equal(plainKey({ id: 'm2', editedAt: null }) in plain, false)
})

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))
const walk = (dir, out = []) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|tsx)$/.test(name)) out.push(p) } return out }

test('T1 (source): the client holds no cryptographic code of encrypted messages, and no LiveKit frame encryption', () => {
  const gone = ['engine', 'curves', 'crypto', 'epochWrap', 'rotation', 'approval', 'callKeys', 'callHold', 'leaves', 'signers', 'search', 'callSupport']
  for (const f of gone) assert.equal(existsSync(join(SRC, 'lib/e2ee', `${f}.ts`)), false, f)
  assert.equal(existsSync(join(SRC, 'components/e2ee/RecoveryKeyDialog.tsx')), false)
  assert.equal(existsSync(join(SRC, 'pages/admin/Encryption.tsx')), false)
  const MARKERS = [
    /from ['"](ts-mls|@hpke\/[a-z-]+|@noble\/curves[^'"]*|@noble\/ciphers[^'"]*)['"]/,
    /slandr (message key|frank|recovery|backup verifier|call key|message sig|event sig|file|epoch keys|signers|approval|commit|device list|restart) v\d/,
    /MLS_128_DHKEMX25519/, /e2ee-worker/, /setE2EEEnabled/, /crypto\.subtle\.(encrypt|decrypt|deriveBits|deriveKey|sign|verify|importKey|generateKey|wrapKey|unwrapKey)/,
  ]
  const hits = []
  for (const p of walk(SRC)) {
    const text = readFileSync(p, 'utf8')
    for (const m of MARKERS) if (m.test(text)) hits.push(`${p.slice(SRC.length)}: ${m}`)
  }
  assert.deepEqual(hits, [])
})

test('M1: each cut of LiveKit\'s E2EE code is found once in the livekit-client installed, and leaves no key code in its module', async () => {
  const { LIVEKIT_E2EE_CUTS, cutLiveKitE2ee } = await import('../../livekit-e2ee-cuts.mjs')
  const file = fileURLToPath(new URL('../../node_modules/livekit-client/dist/livekit-client.esm.mjs', import.meta.url))
  const before = readFileSync(file, 'utf8')
  for (const { name, cut } of LIVEKIT_E2EE_CUTS) assert.equal((before.match(new RegExp(cut.source, 'g')) ?? []).length, 1, name)
  const { code, missing } = cutLiveKitE2ee(before)
  assert.deepEqual(missing, [])
  // (before: the manager, the providers and the Room's `new` are there)
  for (const m of ['class E2EEManager', 'class BaseKeyProvider extends', 'new E2EEManager(']) {
    assert.ok(before.includes(m), m)
    assert.ok(!code.includes(m), m)
  }
  // (what's left of the key code, the functions and the salt, is reached by nothing kept, so the bundler drops it: the
  // built client is checked for it by scripts/check-no-e2ee.mjs)
  console.log(`# livekit-client's module: ${before.length} → ${code.length} characters before bundling`)
})

test('M1: a build that can\'t find a cut stops, rather than carry LiveKit\'s E2EE code unnoticed', async () => {
  const { cutLiveKitE2ee } = await import('../../livekit-e2ee-cuts.mjs')
  assert.deepEqual(cutLiveKitE2ee('export class Room {}').missing, ['the key providers', 'the E2EE manager', 'the Room making one'])
})
