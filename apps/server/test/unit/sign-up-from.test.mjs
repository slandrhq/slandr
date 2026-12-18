// Where an account came from (0.9.19; lib/signUpFrom.ts): the page a press on a public page puts in the address, sent back
// with the sign-up, names only the front page or a server's id; anything else names nothing, and nothing throws.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFrom, withFrom } from '../../src/lib/signUpFrom.ts'

const SERVER = '6f1c2a9e-3b4d-4e5f-8a6b-7c8d9e0f1a2b'

test('the front page and a server’s id are read back, an id however it was written', () => {
  assert.equal(readFrom('front'), 'front')
  assert.deepEqual(readFrom(SERVER), { serverId: SERVER })
  assert.deepEqual(readFrom(SERVER.toUpperCase()), { serverId: SERVER })
})

test('anything else names nothing, and never throws', () => {
  for (const value of [undefined, null, '', 'Front', 'front ', 'nothing-of-the-sort', '%E0%A4%A', '%', `${SERVER}x`, `${SERVER}%00`, 'x'.repeat(10_000),
    "' or 1=1 --", '6f1c2a9e-3b4d-4e5f-8a6b-7c8d9e0f1a2g', 7, true, {}, [SERVER], { serverId: SERVER }]) {
    assert.equal(readFrom(value), null, `${typeof value === 'string' ? value.slice(0, 40) : JSON.stringify(value)}`)
  }
})

test('a press’s address carries its page', () => {
  assert.equal(withFrom('/register', 'front'), '/register?from=front')
  assert.equal(withFrom('/register', { serverId: SERVER }), `/register?from=${SERVER}`)
  assert.equal(withFrom('/i/abc-def', { serverId: SERVER }), `/i/abc-def?from=${SERVER}`)
  assert.equal(withFrom('/i/abc?x=1', 'front'), '/i/abc?x=1&from=front')
})
