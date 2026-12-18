// 0.10.2 (lib/heldPictures.ts): the gallery's viewer reads pictures ahead and holds six at most, the oldest let go
// (its download stopped); asking again for a held one makes it the newest.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { held, release } from '../../src/lib/heldPictures.ts'

const made = []
const make = () => { const img = { src: '', decode: () => (img.src ? Promise.resolve() : Promise.reject(new Error('no src'))) }; made.push(img); return img }

test('six held at most: the seventh lets the oldest go and stops its download', async () => {
  const cache = new Map()
  for (let i = 1; i <= 7; i++) await held(cache, 6, `/p/${i}`, make)
  assert.deepEqual([...cache.keys()], ['/p/2', '/p/3', '/p/4', '/p/5', '/p/6', '/p/7'])
  assert.equal(made[0].src, '', 'the first was let go')
  assert.equal(made[1].src, '/p/2')
})

test('asking again for a held one fetches nothing new and makes it the newest', async () => {
  const cache = new Map(), before = made.length
  for (const u of ['/a', '/b', '/c']) await held(cache, 3, u, make)
  await held(cache, 3, '/a', make)
  assert.equal(made.length - before, 3)
  await held(cache, 3, '/d', make)
  assert.deepEqual([...cache.keys()], ['/c', '/a', '/d'], '/b, the oldest asked for, went')
})

test('no address, nothing held; a decode that fails still answers', async () => {
  const cache = new Map()
  await held(cache, 6, null, make)
  assert.equal(cache.size, 0)
  const broken = () => ({ src: '', decode: () => Promise.reject(new Error('EncodingError')) })
  await assert.doesNotReject(held(cache, 6, '/broken', broken))
})

test('closing lets every one go', async () => {
  const cache = new Map()
  for (const u of ['/x', '/y']) await held(cache, 6, u, make)
  const imgs = [...cache.values()].map((h) => h.img)
  release(cache)
  assert.equal(cache.size, 0)
  assert.deepEqual(imgs.map((i) => i.src), ['', ''])
})
