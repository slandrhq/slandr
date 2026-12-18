// Bulk writes in chunks (lib/chunks.ts, 0.9.20): Earned turned on for a large instance writes its grants, audit entries
// and closed requests ROWS_A_STATEMENT rows a statement, well under Postgres's 65,535 bind parameters.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ROWS_A_STATEMENT, chunksOf } from '../../src/lib/chunks.ts'

test('every item once, in order, in runs of at most the size', () => {
  const items = Array.from({ length: 5_041 }, (_, i) => i)
  const runs = chunksOf(items)
  assert.deepEqual(runs.map((r) => r.length), [1000, 1000, 1000, 1000, 1000, 41])
  assert.deepEqual(runs.flat(), items)
})

test('a chunk of the widest row (13 columns, a grant) stays under the bind-parameter limit', () => {
  assert.ok(ROWS_A_STATEMENT * 13 < 65_535)
})

test('none for none, one run for a few, and a size below one is refused', () => {
  assert.deepEqual(chunksOf([]), [])
  assert.deepEqual(chunksOf(['a', 'b'], 5), [['a', 'b']])
  assert.throws(() => chunksOf([1], 0), RangeError)
})
