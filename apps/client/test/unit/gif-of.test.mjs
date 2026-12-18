// Which messages are drawn as a GIF (0.10.0, S96): Klipy's address only while this instance has Klipy on, so with it
// off no reader's browser loads anything from Klipy because someone posted its address; it shows as the link it is.
import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.window ??= { location: { origin: 'https://chat.example.com' } }
const { gifOf } = await import('../../src/lib/gifOf.ts')

const OURS = '/media/gifs/srv_1/0123456789abcdef0123456789abcdef.anim.webp'
const KLIPY = ['https://static.klipy.com/x/test.gif', 'https://static.klipy.com/ii/a/b.webp', 'https://klipy.com/a.GIF']

test('with Klipy off, a Klipy address is no GIF', () => {
  for (const url of KLIPY) {
    assert.equal(gifOf(url, false), null, url)
    assert.equal(gifOf(`  ${url}\n`, false), null, url)
  }
})

test('with Klipy on, a Klipy address is a GIF from Klipy, as before', () => {
  for (const url of KLIPY) assert.deepEqual(gifOf(url, true), { url: new URL(url).href, klipy: true }, url)
  // Still https only, still klipy.com's own hosts, still a picture's address
  for (const url of ['http://static.klipy.com/x.gif', 'https://klipy.com.example.org/x.gif', 'https://notklipy.com/x.gif', 'https://static.klipy.com/x.png'])
    assert.equal(gifOf(url, true), null, url)
})

test('a GIF stored here is a GIF whether Klipy is on or off', () => {
  for (const on of [false, true]) {
    assert.deepEqual(gifOf(OURS, on), { url: OURS, klipy: false })
    assert.deepEqual(gifOf(`https://chat.example.com${OURS}`, on), { url: OURS, klipy: false })
    assert.equal(gifOf(`https://elsewhere.example.org${OURS}`, on), null)
    assert.equal(gifOf(`${OURS} and words`, on), null)
  }
})
