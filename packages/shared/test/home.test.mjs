// Home's cards (0.9.14): a person's order of them, and comparing versions for the check for a newer Slandr.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HomeCardsSchema, isNewerVersion, readHomeCards, versionNumbers } from '../dist/index.js'

const ok = (v) => HomeCardsSchema.safeParse(v).success

test('an order: ids of lower-case letters, digits and dashes, 40 at most, 50 of each, none twice', () => {
  assert.equal(ok({ order: ['live', 'my-module-card', 'card2'], hidden: ['themes'] }), true)
  assert.equal(ok({ order: [], hidden: [] }), true)
  assert.equal(ok({ order: ['Live'], hidden: [] }), false)
  assert.equal(ok({ order: ['9lives'], hidden: [] }), false)
  assert.equal(ok({ order: ['live now'], hidden: [] }), false)
  assert.equal(ok({ order: [`a${'b'.repeat(39)}`], hidden: [] }), true)
  assert.equal(ok({ order: [`a${'b'.repeat(40)}`], hidden: [] }), false)
  assert.equal(ok({ order: Array.from({ length: 50 }, (_, i) => `c${i}`), hidden: [] }), true)
  assert.equal(ok({ order: Array.from({ length: 51 }, (_, i) => `c${i}`), hidden: [] }), false)
  assert.equal(ok({ order: ['dms', 'dms'], hidden: [] }), false)
  assert.equal(ok({ order: [], hidden: ['x', 'x'] }), false)
  assert.equal(ok({ order: [], hidden: [], more: 1 }), false)
  assert.equal(ok({ hidden: [] }), false)
})

test('versions compare as numbers', () => {
  assert.deepEqual(versionNumbers('v0.10.0'), [0, 10, 0])
  assert.equal(versionNumbers('banana'), null)
  assert.equal(versionNumbers('1.0.0-beta.1'), null)
  assert.equal(isNewerVersion('0.10.0', '0.9.14'), true)
  assert.equal(isNewerVersion('0.9.14', '0.10.0'), false)
  assert.equal(isNewerVersion('v0.9.15', '0.9.14'), true)
  assert.equal(isNewerVersion('0.9.14', '0.9.14'), false)
  assert.equal(isNewerVersion('1.0', '0.99.99'), true)
  assert.equal(isNewerVersion('0.9.14.1', '0.9.14'), true)
  assert.equal(isNewerVersion('junk', '0.9.14'), false)
})

test('the order as kept on the account: null for none, or for a value that no longer reads', () => {
  assert.deepEqual(readHomeCards('{"order":["live"],"hidden":["themes"]}'), { order: ['live'], hidden: ['themes'] })
  assert.equal(readHomeCards(null), null)
  assert.equal(readHomeCards(''), null)
  assert.equal(readHomeCards('not json'), null)
  assert.equal(readHomeCards('{"order":["Live"],"hidden":[]}'), null)
})
