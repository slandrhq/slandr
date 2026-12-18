// Home's cards (0.9.19): a card's title is a string, or a function read each time it's shown (components/home/registry.ts).
// Their columns (2026-10-29): packColumns lays them out by height for the shortest page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardTitle, columnsOf, homeCards, packColumns, registerHomeCard, tallestOf } from '../../src/components/home/registry.ts'

const card = (id, title) => ({ id, title, place: 99, reads: 'nothing', shows: 'always', when: 'Always', empty: null, foot: null, Card: () => null })

test('a title as a string reads as it is', () => {
  assert.equal(cardTitle(card('plain', 'Plain')), 'Plain')
})

test('a title as a function is read each time, so it can name what came later', () => {
  let name = 'an instance'
  registerHomeCard(card('later-title', () => `This week on ${name}`))
  const registered = homeCards.find((c) => c.id === 'later-title')
  assert.equal(cardTitle(registered), 'This week on an instance')
  name = 'Example'
  assert.equal(cardTitle(registered), 'This week on Example')
})

// ------------------------------------------------------------ columns by height
const GAP = 18
const cards = (heights) => heights.map((h, i) => ({ ...card(`c${i}`, `Card ${i}`), h }))
const height = (c) => c.h
const ids = (columns) => columns.map((col) => col.map((c) => c.id))

test('the first cards head the columns, left to right, as across-then-down had them', () => {
  const order = cards([300, 120, 80, 400, 90, 90, 200, 60])
  const packed = packColumns(order, 3, height, GAP)
  assert.deepEqual(packed.map((col) => col[0].id), ['c0', 'c1', 'c2'])
})

test('no column stands much taller than the rest: shorter than across-then-down when one column gets the tall cards', () => {
  // across-then-down puts c0, c3 and c6 (300, 400, 200) in the left column
  const order = cards([300, 120, 80, 400, 90, 90, 200, 60])
  const packed = packColumns(order, 3, height, GAP), plain = columnsOf(order, 3)
  assert.ok(tallestOf(packed, height, GAP) < tallestOf(plain, height, GAP), `${tallestOf(packed, height, GAP)} vs ${tallestOf(plain, height, GAP)}`)
  // the best there is: the 400 px card goes under the shortest head (80 + 18 + 400), and the rest fit beside it
  assert.equal(tallestOf(packed, height, GAP), 498)
})

test('each column still reads in your order, and every card is placed once', () => {
  const order = cards([200, 260, 140, 90, 310, 120, 80, 150, 220, 60, 100])
  const packed = packColumns(order, 3, height, GAP)
  for (const col of packed) {
    const at = col.map((c) => order.indexOf(c))
    assert.deepEqual(at, [...at].sort((a, b) => a - b))
  }
  assert.deepEqual(packed.flat().map((c) => c.id).sort(), order.map((c) => c.id).sort())
})

test('equal heights keep across-then-down: the earlier cards sit higher', () => {
  const order = cards([100, 100, 100, 100, 100, 100])
  assert.deepEqual(ids(packColumns(order, 3, height, GAP)), ids(columnsOf(order, 3)))
})

test('as many cards as columns, or one column: in order, as before', () => {
  assert.deepEqual(ids(packColumns(cards([50, 400, 90]), 3, height, GAP)), [['c0'], ['c1'], ['c2']])
  assert.deepEqual(ids(packColumns(cards([50, 400, 90, 20]), 1, height, GAP)), [['c0', 'c1', 'c2', 'c3']])
})

test('many cards (a module’s among them): the quick way, every card still placed and the heads kept', () => {
  const order = cards(Array.from({ length: 20 }, (_, i) => 60 + ((i * 37) % 200)))
  const packed = packColumns(order, 3, height, GAP)
  assert.equal(packed.flat().length, 20)
  assert.deepEqual(packed.map((col) => col[0].id), ['c0', 'c1', 'c2'])
  assert.ok(tallestOf(packed, height, GAP) <= tallestOf(columnsOf(order, 3), height, GAP))
})
