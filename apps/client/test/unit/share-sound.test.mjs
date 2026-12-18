// The share's sound from the desktop app's Windows 10 helper (0.10.2 win10-sound W3): public/share-sound.worklet.js,
// run as the audio thread would (its globals stood in): the ring's start, running dry, dropping the late, 16-bit to
// float, left and right in order, what it refuses, and the processor taking the app's port and letting it go.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../../public/share-sound.worklet.js', import.meta.url), 'utf8')
const RATE = 48000

function load() {
  const registered = {}
  const context = vm.createContext({
    sampleRate: RATE,
    AudioWorkletProcessor: class { constructor() { this.port = { sent: [], onmessage: null, postMessage(m) { this.sent.push(m) } } } },
    registerProcessor: (name, cls) => { registered[name] = cls },
    DataView, ArrayBuffer, Float32Array, Number, Math,
  })
  vm.runInContext(SOURCE, context)
  return { Ring: vm.runInContext('ShareSoundRing', context), Processor: registered['slandr-share-sound'], ArrayBufferThere: vm.runInContext('ArrayBuffer', context) }
}

/** `frames` of stereo 16-bit: left `l`, right `r` (numbers, or functions of the frame). */
function pcm(frames, l, r) {
  const b = new ArrayBuffer(frames * 4)
  const v = new DataView(b)
  for (let i = 0; i < frames; i++) {
    v.setInt16(i * 4, typeof l === 'function' ? l(i) : l, true)
    v.setInt16(i * 4 + 2, typeof r === 'function' ? r(i) : r, true)
  }
  return b
}
const ms = (n) => Math.round((RATE * n) / 1000)
function pull(ring, n = 128) {
  const left = new Float32Array(n).fill(9)
  const right = new Float32Array(n).fill(9)
  ring.pull(left, right, n)
  return { left, right }
}

test('the processor is registered under the name the page asks for', () => {
  const { Processor } = load()
  assert.equal(typeof Processor, 'function')
})

test('nothing plays until 40 ms is waiting; then it does', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  ring.pcm(pcm(ms(30), 1000, 1000))
  const before = pull(ring)
  assert.ok(before.left.every((x) => x === 0) && before.right.every((x) => x === 0), 'silence before the start')
  assert.equal(ring.waiting, ms(30), 'nothing taken out while waiting')
  assert.equal(ring.playing, false)
  ring.pcm(pcm(ms(10), 1000, 1000))
  const after = pull(ring)
  assert.equal(ring.playing, true)
  assert.ok(after.left.every((x) => x === 1000 / 32768))
  assert.equal(ring.waiting, ms(40) - 128)
})

test('16-bit to float, left first then right, in order', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  ring.pcm(pcm(ms(40), (i) => (i % 2 ? 16384 : -32768), (i) => (i % 2 ? -16384 : 32767)))
  const { left, right } = pull(ring, 4)
  assert.deepEqual([...left], [-1, 0.5, -1, 0.5])
  assert.deepEqual([...right], [32767 / 32768, -0.5, 32767 / 32768, -0.5])
})

test('running dry: what is left, then silence, and 40 ms more before it plays again', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  ring.pcm(pcm(ms(40), 3000, 3000))
  for (let i = 0; i < 15; i++) pull(ring) // 15 × 128 = 1,920 frames: all of it
  assert.equal(ring.waiting, 0)
  assert.equal(ring.underruns, 0, 'not dry yet: exactly all of it taken')
  ring.pcm(pcm(64, 3000, 3000))
  const dry = pull(ring)
  assert.ok(dry.left.slice(0, 64).every((x) => x === 3000 / 32768), 'what was there plays')
  assert.ok(dry.left.slice(64).every((x) => x === 0) && dry.right.slice(64).every((x) => x === 0), 'then silence')
  assert.equal(ring.underruns, 1)
  assert.equal(ring.playing, false)
  ring.pcm(pcm(ms(20), 3000, 3000))
  assert.ok(pull(ring).left.every((x) => x === 0), 'waits for 40 ms again')
  ring.pcm(pcm(ms(20), 3000, 3000))
  assert.ok(pull(ring).left.every((x) => x === 3000 / 32768))
})

test('more than 200 ms waiting: the oldest dropped back to 40 ms, the newest kept', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  let frame = 0
  // 25 messages of 10 ms, each frame numbered (mod 30000) on the left
  for (let m = 0; m < 25; m++) ring.pcm(pcm(ms(10), () => (frame++ % 30000), 0))
  assert.ok(ring.waiting <= ms(200), `waiting ${ring.waiting}`)
  assert.ok(ring.dropped > 0)
  assert.equal(ring.dropped + ring.waiting, ms(250), 'every frame either waiting or counted as dropped')
  const { left } = pull(ring, 1)
  // first in line now: the frame that many from the end (one was just taken)
  const first = Math.round(left[0] * 32768)
  assert.equal(first, ms(250) - (ring.waiting + 1))
})

test('a burst never makes it lag more than 200 ms, however long', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  for (let m = 0; m < 1000; m++) ring.pcm(pcm(4800, 1, 1))
  assert.ok(ring.waiting <= ms(200))
  ring.silence(10 * RATE)
  assert.ok(ring.waiting <= ms(200), 'a huge silence too')
})

test('refused: not a whole frame, over 100 ms, not a buffer; silence that is not a count', () => {
  const { Ring } = load()
  const ring = new Ring(RATE)
  assert.equal(ring.pcm(new ArrayBuffer(6)), false)
  assert.equal(ring.pcm(new ArrayBuffer(19204)), false)
  assert.equal(ring.pcm(new ArrayBuffer(0)), false)
  assert.equal(ring.pcm(new Uint8Array(16)), false)
  assert.equal(ring.pcm('xxxx'), false)
  assert.equal(ring.silence(-1), false)
  assert.equal(ring.silence(1.5), false)
  assert.equal(ring.silence('100'), false)
  assert.equal(ring.waiting, 0)
  assert.equal(ring.pcm(new ArrayBuffer(19200)), true, '100 ms is the most')
  assert.equal(ring.silence(480), true)
  assert.equal(ring.frames, 4800 + 480)
})

test('the processor takes the app port once, plays what comes on it, counts what it refuses, and lets it go', () => {
  const { Processor } = load()
  const p = new Processor()
  const port = { onmessage: null, closed: false, close() { this.closed = true } }
  p.port.onmessage({ data: { port } })
  assert.equal(typeof port.onmessage, 'function')
  const other = { onmessage: null, close() {} }
  p.port.onmessage({ data: { port: other } })
  assert.equal(other.onmessage, null, 'a second port is ignored')
  port.onmessage({ data: { pcm: pcm(ms(40), 8192, -8192) } })
  port.onmessage({ data: { silence: 480 } })
  port.onmessage({ data: { nonsense: 1 } })
  port.onmessage({ data: 'x' })
  port.onmessage({ data: { pcm: new ArrayBuffer(3) } })
  const out = [[new Float32Array(128), new Float32Array(128)]]
  assert.equal(p.process([], out), true)
  assert.ok(out[0][0].every((x) => x === 0.25) && out[0][1].every((x) => x === -0.25), 'left 0.25, right −0.25')
  p.port.onmessage({ data: { stats: true } })
  const stats = p.port.sent.at(-1).stats
  assert.equal(stats.refused, 3)
  assert.equal(stats.frames, ms(40) + 480)
  assert.equal(stats.port, true)
  p.port.onmessage({ data: { close: true } })
  assert.equal(port.closed, true)
  assert.equal(port.onmessage, null)
  assert.equal(p.process([], out), false, 'done: the node can go')
  p.port.onmessage({ data: { port: other } })
  assert.equal(other.onmessage, null, 'no port taken once closed')
})
