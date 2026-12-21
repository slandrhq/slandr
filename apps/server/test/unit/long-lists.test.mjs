// Lists (0.10.0, S17 T4): every zod array in the source has a .max(), and the guard in front of the schemas
// (lib/longLists.ts) finds a list too long anywhere in a value, however deep, without recursion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { KEYS_MOST, LIST_MOST, SOCKET_MOST, VALUES_MOST, holdsNul, jsonTooLong, listTooLong } from '../../src/lib/longLists.ts'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
function* sources(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) yield* sources(p)
    else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) yield p
  }
}
/** Where the bracket opened at `i` closes, past strings and line comments */
function closing(s, i) {
  let depth = 0
  for (; i < s.length; i++) {
    const c = s[i]
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue }
    if (c === '\'' || c === '"' || c === '`') { const q = c; i++; while (i < s.length && s[i] !== q) { if (s[i] === '\\') i++; i++ } continue }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c) && --depth === 0) return i
  }
  return i
}

test('every z.array( has a .max() in its chain', () => {
  const unbounded = []
  for (const root of ['apps/server/src', 'apps/client/src', 'packages/shared/src', 'packages/interface/src', 'packages/plugin/src']) {
    for (const file of sources(path.join(repo, root))) {
      const s = readFileSync(file, 'utf8')
      for (const m of s.matchAll(/z\.array\(/g)) {
        let j = closing(s, m.index + m[0].length - 1) + 1
        const chain = []
        for (;;) {
          const link = /^\s*\.(\w+)\(/.exec(s.slice(j))
          if (!link) break
          chain.push(link[1])
          j = closing(s, j + link[0].length - 1) + 1
        }
        if (!chain.includes('max') && !chain.includes('length')) unbounded.push(`${path.relative(repo, file)}:${s.slice(0, m.index).split('\n').length}`)
      }
    }
  }
  assert.deepEqual(unbounded, [])
})

test('a list too long is found anywhere, however deep', () => {
  const long = Array(LIST_MOST + 1).fill(0)
  assert.equal(listTooLong({ a: [1, 2, 3], b: { c: 'x' } }), false)
  assert.equal(listTooLong(Array(LIST_MOST).fill({ ok: true })), false)
  assert.equal(listTooLong(long), true)
  assert.equal(listTooLong({ a: [{ b: { c: long } }] }), true)
  let deep = { end: long }
  for (let i = 0; i < 200_000; i++) deep = { deep }
  assert.equal(listTooLong(deep), true)
  assert.equal(listTooLong(null), false)
  assert.equal(listTooLong('a string'), false)
})

test('an object’s keys count too, and everything in a body together', () => {
  const keys = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 1]))
  assert.equal(listTooLong({ alts: keys(KEYS_MOST) }), false)
  assert.equal(listTooLong({ alts: keys(KEYS_MOST + 1) }), true)
  // many lists, each under the list's ceiling, past the whole body's
  const parts = Array.from({ length: Math.ceil(VALUES_MOST / 900) + 1 }, () => Array(900).fill(1))
  assert.equal(listTooLong({ parts }), true)
  // the largest Slandr takes: a filter saved whole, the channel order
  assert.equal(listTooLong({ name: 'f', words: Array(1000).fill('word'), allowed: Array(200).fill('a phrase'), loose: true }), false)
  assert.equal(listTooLong({ order: Array(500).fill('id'), parents: keys(500) }), false)
})

test('read from the text before it’s parsed, the same verdict', () => {
  const keys = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'a, b: "c" [d] {e}']))
  const cases = [
    { a: [1, 2, 3], b: { c: 'x' } },
    { alts: keys(KEYS_MOST) }, { alts: keys(KEYS_MOST + 1) },
    Array(LIST_MOST).fill(0), Array(LIST_MOST + 1).fill(0),
    { parts: Array.from({ length: Math.ceil(VALUES_MOST / 900) + 1 }, () => Array(900).fill(1)) },
    ['message:send', { content: ','.repeat(30_000), more: ':'.repeat(30_000), quote: '\\"'.repeat(5000) }],
    { name: 'f', words: Array(1000).fill('word'), allowed: Array(200).fill('a phrase'), loose: true },
    { order: Array(500).fill('id'), parents: keys(500) },
    [[[[[]]]]], {}, [],
  ]
  for (const c of cases) assert.equal(jsonTooLong(JSON.stringify(c)), listTooLong(c), JSON.stringify(c).slice(0, 80))
})

test('a live event’s own ceilings: the largest real message passes, objects split under the keys’ limit don’t', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`)
  const largest = ['message:send', { nonce: 'n', channelId: 'c', content: 'x', attachmentIds: ids, alts: Object.fromEntries(ids.map((id) => [id, 'alt'])),
    tagIds: ids.slice(0, 5), title: 't', sensitive: true, poll: { question: 'q', answers: ids.map((id) => ({ text: id, emoji: null })), multiple: true, anonymous: false, hours: 24 } }]
  const split = ['message:send', { a: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`a${i}`, 1])), b: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`b${i}`, 1])) }]
  for (const [value, too] of [[largest, false], [split, true]]) {
    assert.equal(listTooLong(value, SOCKET_MOST), too)
    assert.equal(jsonTooLong(JSON.stringify(value), SOCKET_MOST), too)
  }
})

test('a NUL is found in any text or key’s name, however deep, and nothing else counts as one (1.0.1)', () => {
  const nul = 'a\u0000b'
  for (const v of [nul, [nul], { a: nul }, { [nul]: 1 }, { [nul]: undefined }, { a: [1, { b: [null, { c: nul }] }] }, [[[[nul]]]]]) assert.equal(holdsNul(v), true, JSON.stringify(v))
  for (const v of [undefined, null, 0, true, '', 'a\\u0000b', '%00', '\u0001\u200b\ud83d', { a: ['日本語', { b: null }] }, [], {}, Buffer.from([0, 0])]) assert.equal(holdsNul(v), false, String(v))
  // 200,000 deep: no recursion to run out of
  let deep = nul
  for (let i = 0; i < 200_000; i++) deep = [deep]
  assert.equal(holdsNul(deep), true)
})

test('looking for one costs an honest body next to nothing (1.0.1)', () => {
  const page = { title: 'T', content: 'words and words '.repeat(6_250) }, wide = { list: Array.from({ length: 1_000 }, (_, i) => ({ id: `${i}`, name: `name ${i}`, on: true })) }
  const t = performance.now()
  for (let i = 0; i < 100; i++) { holdsNul(page); holdsNul(wide) }
  const each = (performance.now() - t) / 200
  assert.ok(each < 5, `${each.toFixed(2)} ms each`)
})
