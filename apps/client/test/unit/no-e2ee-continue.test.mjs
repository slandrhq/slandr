// Continue without encryption (1.0.0, batch 100-no-e2ee, slice 3), the app's side: the line everyone in the conversation
// sees, and after it (the list says off) every kind of send and a call go plain, on a browser whose earlier version's lock
// still lists the conversation as encrypted (critic M4), with that lock left as stored.
//   node --import tsx --test test/unit/no-e2ee-continue.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

// The stores reach Vite's own (import.meta.env, import.meta.glob for the catalogs): in the client's source, as node loads it
// here, those read as a test build with no catalogs
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  const found = await next(url, context)
  if (!url.includes('/apps/client/src/') || found.source == null) return found
  const text = typeof found.source === 'string' ? found.source : new TextDecoder().decode(found.source)
  return { ...found, source: text.replaceAll('import.meta.env', '({ MODE: "test", DEV: false, PROD: false, BASE_URL: "/" })').replace(/import\\.meta\\.glob(<\\w+>)?\\(/g, '((..._) => ({}))(') }
}`)}`)

// A browser's storage, with an earlier version's lock for the account listing the conversation as encrypted
const stored = new Map()
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) }
globalThis.window = { location: { pathname: '/dms', origin: 'http://localhost', host: 'localhost', href: 'http://localhost/dms' }, addEventListener() {}, removeEventListener() {}, localStorage: globalThis.localStorage }
globalThis.document = { documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' }
const LOCK = JSON.stringify({ on: ['c-on'], dropped: [], leaving: [] })
stored.set('slandr.e2ee.lock.u1', LOCK)

const { useDmStore } = await import('../../src/stores/dmStore.ts')
const { useE2eeStore } = await import('../../src/stores/e2eeStore.ts')
const { gate, gateNow, ENCRYPTED_ONLY_SEND, ENCRYPTED_ONLY_CALL } = await import('../../src/lib/e2ee/sendGate.ts')
const { eventText } = await import('../../src/lib/groups.ts')

const row = (channelId, encryption) => ({ channelId, encryption, lastEncrypted: true, unread: false, mutedUntil: null, closedAt: null })
const KINDS = ['message', 'upload', 'edit', 'react', 'forward', 'poll', 'vote', 'call']

test('the line: you, someone or by name, saying this version doesn\'t encrypt; a turn-off of an earlier version keeps its words', () => {
  const mara = { id: 'u2', name: 'Mara' }
  const line = { kind: 'unencrypted', unavailable: true }
  assert.equal(eventText(line, mara, 'u2', new Map()), 'You continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.')
  assert.equal(eventText(line, null, 'u1', new Map()), 'Someone continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.')
  assert.equal(eventText(line, mara, 'u1', new Map()), 'Mara continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.')
  assert.equal(eventText({ kind: 'unencrypted' }, mara, 'u1', new Map()), 'Mara turned off encryption. New messages are stored readable by this instance; the ones above stay encrypted.')
})

test('T5: held while it\'s encrypted; once the list says off, every kind of send and a call go plain, and the stored lock is as it was', async () => {
  await useE2eeStore.getState().init('u1').catch(() => {})
  useDmStore.setState({ conversations: [row('c-on', 'on')] })
  for (const kind of KINDS.filter((k) => !['edit', 'vote'].includes(k))) assert.deepEqual(gateNow('c-on', kind), { go: 'hold', why: 'state', words: kind === 'call' ? ENCRYPTED_ONLY_CALL : ENCRYPTED_ONLY_SEND }, kind)
  // (what POST /api/dms/:channelId/unencrypted leaves, read by the list's reload)
  useDmStore.setState({ conversations: [row('c-on', 'off')] })
  for (const kind of KINDS) {
    assert.deepEqual(gateNow('c-on', kind), { go: 'plain' }, kind)
    assert.deepEqual(await gate('c-on', kind), { go: 'plain' }, kind)
  }
  assert.equal(stored.get('slandr.e2ee.lock.u1'), LOCK)
})
