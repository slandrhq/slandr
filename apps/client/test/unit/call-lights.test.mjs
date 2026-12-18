// Who's talking over a share watched in full screen (0.10.2): lib/callLights' row of avatars. You first, the others in
// call order, at most six (four on a narrow screen) with "+N" for the rest, and a speaker always in sight.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { lightsRow, lightsMax, lightsSize, lightsMemory, lightsStep } = await import('../../src/lib/callLights.ts')

const ids = (n, from = 1) => Array.from({ length: n }, (_, i) => `p${i + from}`)
const row = (over) => lightsRow({ order: [], me: 'me', talking: new Set(), lastTalk: new Map(), kept: [], max: 6, ...over })

test('the most the row holds, and its sizes, by the full-screen box’s width', () => {
  assert.deepEqual([lightsMax(320), lightsMax(639), lightsMax(640), lightsMax(1920)], [4, 4, 6, 6])
  assert.deepEqual([lightsSize(390), lightsSize(1440)], [{ avatar: 24, gap: 4 }, { avatar: 28, gap: 6 }])
})

test('you first, then the others in call order; nobody twice', () => {
  const r = row({ order: ['p2', 'me', 'p1', 'p2', 'p3'] })
  assert.deepEqual(r, { you: true, shown: ['p2', 'p1', 'p3'], more: 0 })
})

test('you aren’t in it when you aren’t in the call (or signed out)', () => {
  assert.deepEqual(row({ order: ['p1', 'p2'] }), { you: false, shown: ['p1', 'p2'], more: 0 })
  assert.deepEqual(row({ order: ['p1'], me: undefined }), { you: false, shown: ['p1'], more: 0 })
})

test('up to the most with no chip; one more and the last place is +N', () => {
  // You and five others: six, no chip
  assert.deepEqual(row({ order: ['me', ...ids(5)] }), { you: true, shown: ids(5), more: 0 })
  // You and six others: you, four, +2
  assert.deepEqual(row({ order: ['me', ...ids(6)] }), { you: true, shown: ids(4), more: 2 })
  // Ten others at 1440 wide: you, four, +6; at 390 wide (four places): you, two, +8
  assert.deepEqual(row({ order: ['me', ...ids(10)] }), { you: true, shown: ids(4), more: 6 })
  assert.deepEqual(row({ order: ['me', ...ids(10)], max: 4 }), { you: true, shown: ids(2), more: 8 })
  // Without you, the places are the others'
  assert.deepEqual(row({ order: ids(10), me: 'x' }), { you: false, shown: ids(5), more: 5 })
})

test('never more items than the most: avatars, you and the chip together', () => {
  for (const max of [4, 6]) for (let n = 0; n <= 40; n++) {
    const r = row({ order: ['me', ...ids(n)], max })
    assert.ok((r.you ? 1 : 0) + r.shown.length + (r.more ? 1 : 0) <= max, `${n} people, max ${max}`)
    assert.equal(r.shown.length + r.more, n)
    assert.equal(new Set(r.shown).size, r.shown.length)
    assert.ok(!r.shown.includes('me'))
  }
})

test('a folded person who talks takes the place of the one quiet longest', () => {
  const order = ['me', ...ids(10)]
  const kept = ids(4)
  // p1 talked a minute ago, p2 just now, p3 and p4 never: p9 talks and takes p4's place (never heard, joined last of them)
  const lastTalk = new Map([['p1', 1000], ['p2', 60000]])
  const r = row({ order, kept, lastTalk, talking: new Set(['p9']) })
  assert.deepEqual(r, { you: true, shown: ['p1', 'p2', 'p3', 'p9'], more: 6 })
  // Then p10 too: p3 goes (never heard)
  const r2 = row({ order, kept: r.shown, lastTalk: new Map([...lastTalk, ['p9', 70000]]), talking: new Set(['p10']) })
  assert.deepEqual(r2.shown, ['p1', 'p2', 'p9', 'p10'])
  // Then p5: p1 goes (quiet longest of those heard), never p10 who still talks
  const r3 = row({ order, kept: r2.shown, lastTalk: new Map([...lastTalk, ['p9', 70000]]), talking: new Set(['p10', 'p5']) })
  assert.deepEqual(r3.shown, ['p2', 'p5', 'p9', 'p10'])
})

test('more talking at once than places: those talking keep theirs, and nobody is shown twice', () => {
  const order = ['me', ...ids(10)]
  const talking = new Set(ids(10))
  const r = row({ order, kept: ids(4), talking })
  assert.deepEqual(r.shown, ids(4))
  assert.equal(r.more, 6)
})

test('a place left by someone who goes is filled by whoever talks, then talked last, then call order', () => {
  const order = ['me', 'p1', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']
  // p2 was shown and left
  const r = row({ order, kept: ['p1', 'p2', 'p3', 'p4'], lastTalk: new Map([['p7', 5]]) })
  assert.deepEqual(r.shown, ['p1', 'p3', 'p4', 'p7'])
  const r2 = row({ order, kept: ['p1', 'p2', 'p3', 'p4'], lastTalk: new Map([['p7', 5]]), talking: new Set(['p8']) })
  assert.deepEqual(r2.shown, ['p1', 'p3', 'p4', 'p8'])
  const r3 = row({ order, kept: ['p1', 'p2', 'p3', 'p4'] })
  assert.deepEqual(r3.shown, ['p1', 'p3', 'p4', 'p5'])
})

test('fewer places (a narrower screen): the quiet longest go, the speaker stays', () => {
  const order = ['me', ...ids(10)]
  const r = row({ order, kept: ['p1', 'p2', 'p3', 'p9'], talking: new Set(['p9']), lastTalk: new Map([['p1', 10]]), max: 4 })
  assert.deepEqual(r.shown, ['p1', 'p9'])
})

test('unfolded again: everyone, in call order, whatever was kept', () => {
  const r = row({ order: ['me', 'p5', 'p1', 'p3'], kept: ['p3', 'p9'], talking: new Set(['p3']) })
  assert.deepEqual(r, { you: true, shown: ['p5', 'p1', 'p3'], more: 0 })
})

test('talk while nobody is folded is remembered, so the first fold keeps whoever just talked', () => {
  // Five others, e (the last to join) talking all along; e stops; a sixth joins and the row folds
  const memory = lightsMemory()
  const order = ['me', 'a', 'b', 'c', 'd', 'e']
  const step = (over) => lightsStep(memory, { order, me: 'me', talking: new Set(), max: 6, ...over })
  assert.deepEqual(step({ talking: new Set(['e']), now: 1 }), { you: true, shown: ['a', 'b', 'c', 'd', 'e'], more: 0 })
  assert.deepEqual(step({ now: 2 }), { you: true, shown: ['a', 'b', 'c', 'd', 'e'], more: 0 })
  const folded = step({ order: [...order, 'f'], now: 3 })
  assert.ok(folded.shown.includes('e'), `e, who just talked, keeps a place: ${folded.shown.join(' ')}`)
  assert.deepEqual(folded, { you: true, shown: ['a', 'b', 'c', 'e'], more: 2 })
})
