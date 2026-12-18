// Someone's reason inside a sentence with its own stop (0.10.0, K1b): one mark, never two
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reasonInSentence } from '../dist/index.js'

test('a trailing stop, ellipsis, question or exclamation mark goes; the sentence brings its own', () => {
  for (const [given, want] of [
    ['Scam wave.', 'Scam wave'], ['Scam wave...', 'Scam wave'], ['Scam wave…', 'Scam wave'], ['Why?', 'Why'], ['Stop!', 'Stop'],
    ['Done。', 'Done'], ['完了！', '完了'], ['なぜ？', 'なぜ'], ['Really?!', 'Really'], ['  Spaced out.  ', 'Spaced out'], ['Dots. . .', 'Dots'],
  ]) assert.equal(reasonInSentence(given), want, given)
})

test('a reason with no stop is as written; marks inside it stay', () => {
  for (const r of ['Scam wave', 'v1.2 is out', 'Ask why? Later', 'e.g. spam']) assert.equal(reasonInSentence(r), r)
})

test('nothing left: empty, so the sentence is said without a reason', () => {
  for (const r of [null, undefined, '', '   ', '...', '?!', '。']) assert.equal(reasonInSentence(r), '')
})
