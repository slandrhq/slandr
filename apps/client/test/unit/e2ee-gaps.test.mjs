// 0.10.0 E3-5 slice 5 (decision E-D5): where a message may be missing, by its sender device's counter (lib/e2ee/gaps.ts).
//   node --import tsx --test test/unit/e2ee-gaps.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { findGaps, rangeKey } = await import('../../src/lib/e2ee/gaps.ts')
const m = (id, authorId, n, { device = `${authorId}-d1`, unshown = false } = {}) => ({ id, authorId, seq: n === null ? null : [device, n], unshown })
const none = () => undefined

test('a skip the listing and the instance don\'t explain: one line after the first, asked about once', () => {
  const items = [m('1', 'ava', 1), m('2', 'bo', 1), m('3', 'ava', 3)]
  const first = findGaps(items, none)
  assert.deepEqual(first, { gaps: [], asks: [{ from: '1', to: '3' }] }, 'quiet until the instance answers')
  assert.deepEqual(findGaps(items, (k) => (k === rangeKey({ from: '1', to: '3' }) ? {} : undefined)).gaps, [{ afterId: '1', authorId: 'ava' }])
  assert.deepEqual(findGaps(items, () => ({ ava: 1 })).gaps, [], 'the instance lists it deleted: no line')
  assert.deepEqual(findGaps(items, () => ({ bo: 3 })).gaps, [{ afterId: '1', authorId: 'ava' }], 'another author\'s deletions don\'t cover it')
})

test('explained by the listing: a message of the author\'s this device couldn\'t show, or the missing number seen elsewhere', () => {
  assert.deepEqual(findGaps([m('1', 'ava', 1), m('x', 'ava', null, { unshown: true }), m('3', 'ava', 3)], none), { gaps: [], asks: [] })
  assert.deepEqual(findGaps([m('1', 'ava', 1), m('x', 'bo', null, { unshown: true }), m('3', 'ava', 3)], none).asks.length, 1, 'someone else\'s doesn\'t explain it')
  assert.deepEqual(findGaps([m('1', 'ava', 1), m('3', 'ava', 3), m('2', 'ava', 2)], none), { gaps: [], asks: [] }, 'out of order: nothing')
  assert.deepEqual(findGaps([m('1', 'ava', 5), m('2', 'ava', 3), m('3', 'ava', 5)], none), { gaps: [], asks: [] }, 'going back or repeated: nothing')
})

test('per sending device; the first message of an author never draws a line; two missing need two explained', () => {
  const two = [m('1', 'ava', 1), m('2', 'ava', 7, { device: 'ava-d2' }), m('3', 'ava', 2), m('4', 'ava', 8, { device: 'ava-d2' })]
  assert.deepEqual(findGaps(two, none), { gaps: [], asks: [] })
  assert.deepEqual(findGaps([m('1', 'nia', 40)], none), { gaps: [], asks: [] })
  const skip2 = [m('1', 'ava', 1), m('x', 'ava', null, { unshown: true }), m('4', 'ava', 4)]
  assert.equal(findGaps(skip2, none).asks.length, 1)
  assert.deepEqual(findGaps(skip2, () => ({ ava: 1 })).gaps, [], 'one unshown and one deleted cover two')
  assert.deepEqual(findGaps(skip2, () => ({})).gaps, [{ afterId: '1', authorId: 'ava' }])
})

test('500 messages of a group of five, none missing: no line and nothing asked', () => {
  const people = ['a', 'b', 'c', 'd', 'e'], next = Object.fromEntries(people.map((p) => [p, 1]))
  const items = Array.from({ length: 500 }, (_, i) => { const p = people[(i * 7) % 5]; return m(String(i), p, next[p]++) })
  assert.deepEqual(findGaps(items, none), { gaps: [], asks: [] })
})

test('a skip across a message still being opened: nothing drawn, nothing asked, until it has opened', () => {
  const items = [m('1', 'ava', 1), { id: 'x', authorId: 'ava', seq: null, unshown: true, opening: true }, m('4', 'ava', 4)]
  assert.deepEqual(findGaps(items, none), { gaps: [], asks: [] })
  items[1] = m('x', 'ava', 2)
  assert.deepEqual(findGaps(items, none).asks, [{ from: 'x', to: '4' }], 'opened as 2: the skip from 2 to 4 is asked about once')
})

test('from the conversation\'s start, a first counter above 1 is a skip too; this device\'s own counter isn\'t checked', () => {
  const items = [m('t1', 'theo', 1, { device: 'theo-d1' }), m('2', 'mara', 2), m('3', 'mara', 3)]
  assert.deepEqual(findGaps(items, none), { gaps: [], asks: [] }, 'not from the start: nothing before an author\'s first')
  assert.deepEqual(findGaps(items, none, { fromStart: true }).asks, [{ from: '', to: '2' }])
  assert.deepEqual(findGaps(items, () => ({}), { fromStart: true }).gaps, [{ afterId: 't1', authorId: 'mara' }])
  assert.deepEqual(findGaps([m('2', 'mara', 2)], () => ({}), { fromStart: true }).gaps, [{ afterId: '', authorId: 'mara' }], 'at the top')
  assert.deepEqual(findGaps(items, () => ({ mara: 1 }), { fromStart: true }).gaps, [], 'deleted before it: no line')
  const own = [m('1', 'theo', 1, { device: 'theo-d1' }), m('2', 'theo', 5, { device: 'theo-d1' })]
  assert.deepEqual(findGaps(own, () => ({}), { self: 'theo-d1' }), { gaps: [], asks: [] })
  assert.deepEqual(findGaps(own, () => ({})).gaps.length, 1, 'another device of Theo\'s sees it')
})

// ------------------------------------------------------------ fix round 1 (S1, C5)
test('fix round 1 (S1): nothing is compared across a break in the list (two runs joined that weren\'t seen to meet)', () => {
  // (the reader's hole: Mara's 1 … 20 kept, her 71 … 120 the newest page, joined as one list: a line before)
  const kept = Array.from({ length: 20 }, (_, i) => m(`k${i}`, 'mara', i + 1))
  const page = Array.from({ length: 50 }, (_, i) => m(`p${i}`, 'mara', i + 71))
  assert.equal(findGaps([...kept, ...page], () => ({})).gaps.length, 1, 'without the break: a line')
  page[0] = { ...page[0], breakBefore: true }
  assert.deepEqual(findGaps([...kept, ...page], () => ({})), { gaps: [], asks: [] }, 'with it: nothing asked, no line')
  // …each stretch is still read on its own
  const skip = [m('a', 'mara', 1), m('b', 'mara', 3), { ...m('c', 'mara', 9), breakBefore: true }, m('d', 'mara', 11)]
  assert.deepEqual(findGaps(skip, () => ({})).gaps, [{ afterId: 'a', authorId: 'mara' }, { afterId: 'c', authorId: 'mara' }])
  // …and only the first may start at the conversation's start
  assert.deepEqual(findGaps([m('x', 'mara', 1), { ...m('y', 'mara', 5), breakBefore: true }], () => ({}), { fromStart: true }), { gaps: [], asks: [] })
})
test('fix round 1 (N3): two authors\' skips after one message are both given (the page draws a line for each)', () => {
  // (from the conversation's start: Ava's first is 2 and Bo's first is 3, both after Theo's message)
  const both = findGaps([m('t', 'theo', 1), m('a', 'ava', 2), m('b', 'bo', 2)], () => ({}), { fromStart: true }).gaps
  assert.deepEqual(both.filter((g) => g.afterId === 't').map((g) => g.authorId).sort(), ['ava'])
  // (two first messages that both start at 2, right after Theo's: Bo's line goes after Ava's message, the one before his)
  const one = findGaps([m('t', 'theo', 1), { ...m('a', 'ava', 2), unshown: true }, m('b', 'bo', 2), m('c', 'cy', 2)], () => ({}), { fromStart: true }).gaps
  assert.deepEqual(one.map((g) => [g.afterId, g.authorId]), [['a', 'bo'], ['b', 'cy']])
  // (the same message before two gaps: both given, and the page's map holds both, DirectMessage useGaps)
  const shared = findGaps([m('t', 'theo', 1), { ...m('u', 'zed', null), unshown: true }, { ...m('b', 'bo', 2) }], () => ({}), { fromStart: true }).gaps
  assert.deepEqual(shared, [{ afterId: 'u', authorId: 'bo' }])
})
test('fix round 1 (C5): an answer that says `more` (past 1,000 deleted in the range) covers the skip', async () => {
  const { MANY } = await import('../../src/lib/e2ee/gaps.ts')
  const items = [m('1', 'ava', 1), m('3', 'ava', 900)]
  assert.equal(findGaps(items, () => ({ bo: 1000 })).gaps.length, 1)
  assert.deepEqual(findGaps(items, () => ({ bo: 1001, [MANY]: 1 })).gaps, [])
})
