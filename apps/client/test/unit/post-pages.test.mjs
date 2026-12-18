// 0.10.2 (lib/postPages.ts): a forum's and a gallery's list, page by page. Show more asked for the first page again
// every time since 0.9.11 (30 → 30 → 30); a read again after a change keeps what's shown, in one read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addPage, nextOffset, reread, rereadCount } from '../../src/lib/postPages.ts'

const rows = (from, to) => Array.from({ length: to - from }, (_, i) => ({ id: `p${from + i}` }))
const ids = (l) => l.posts.map((p) => p.id)

test('Show more asks for the page after every post shown, and adds it: 30 → 60 → 90', () => {
  let list = { posts: rows(0, 30), more: true }
  assert.equal(nextOffset(list), 30)
  list = addPage(list, { posts: rows(30, 60), more: true }).list
  assert.equal(nextOffset(list), 60)
  list = addPage(list, { posts: rows(60, 90), more: true }).list
  assert.equal(list.posts.length, 90)
  assert.deepEqual(ids(list).slice(0, 3), ['p0', 'p1', 'p2'])
  assert.equal(nextOffset(null), 0)
})

test('a post the list already shows (the list moved since) is not added twice, and the added are named', () => {
  const { list, added } = addPage({ posts: rows(0, 30), more: true }, { posts: [{ id: 'p29' }, ...rows(30, 59)], more: false })
  assert.equal(list.posts.length, 59)
  assert.equal(new Set(ids(list)).size, 59)
  assert.equal(added.length, 29)
  assert.equal(list.more, false)
})

test('a read again asks for as many as are shown and ten more: a page at least, 50 at most (older instances refuse more)', () => {
  assert.equal(rereadCount(null), 30)
  assert.equal(rereadCount({ posts: rows(0, 12), more: false }), 30)
  assert.equal(rereadCount({ posts: rows(0, 35), more: true }), 45)
  assert.equal(rereadCount({ posts: rows(0, 40), more: true }), 50)
  assert.equal(rereadCount({ posts: rows(0, 60), more: true }), 50)
  assert.equal(rereadCount({ posts: rows(0, 150), more: true }), 50)
})

test('a read again with a post arrived: it is first, and every post shown stays (40 → 41)', () => {
  const have = { posts: rows(0, 40), more: true }
  const fresh = { posts: [{ id: 'new' }, ...rows(0, 49)], more: true }
  const after = reread(have, fresh)
  assert.equal(after.posts.length, 41)
  assert.deepEqual(ids(after).slice(0, 2), ['new', 'p0'])
  assert.equal(ids(after).at(-1), 'p39')
  assert.equal(after.more, true)
})

test('60 shown and a post arrived: the read asks for 50, and all 60 stay, the new one first (fix round 1, B1)', () => {
  const have = { posts: rows(0, 60), more: true }
  assert.equal(rereadCount(have), 50)
  const after = reread(have, { posts: [{ id: 'new' }, ...rows(0, 49)], more: true })
  assert.equal(after.posts.length, 61)
  assert.equal(new Set(ids(after)).size, 61)
  assert.deepEqual([ids(after)[0], ids(after).at(-1)], ['new', 'p59'])
  assert.equal(after.more, true)
})

test('a read again adds none that were not shown, and a post closed or deleted since goes', () => {
  const have = { posts: rows(0, 60), more: true }
  assert.deepEqual(ids(reread(have, { posts: rows(0, 50), more: true })), ids(have))
  const fresh = { posts: rows(0, 51).filter((p) => p.id !== 'p40'), more: true }
  const after = reread(have, fresh)
  assert.equal(after.posts.length, 59)
  assert.ok(!ids(after).includes('p40'))
  assert.equal(after.more, true)
})

test('more shown than one read gives: the fresh 50, then the rest shown after the last of them, less the deleted', () => {
  const have = { posts: rows(0, 120), more: false }
  // one arrived: p49 is pushed out of the 50 read
  const fresh = { posts: [{ id: 'new' }, ...rows(0, 49)], more: true }
  const after = reread(have, fresh, new Set(['p105']))
  assert.equal(new Set(ids(after)).size, ids(after).length)
  assert.deepEqual(ids(after).slice(0, 2), ['new', 'p0'])
  assert.ok(ids(after).includes('p49'))
  assert.ok(!ids(after).includes('p105'))
  assert.equal(after.posts.length, 120)
  assert.equal(after.more, false)
})

test('a fresh read that says there are no more holds every post there is', () => {
  const have = { posts: rows(0, 120), more: true }
  const fresh = { posts: rows(0, 80), more: false }
  assert.deepEqual(reread(have, fresh), fresh)
  assert.deepEqual(reread(null, fresh), fresh)
})
