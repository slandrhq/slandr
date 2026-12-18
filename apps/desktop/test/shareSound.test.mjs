// The share's sound on Windows 10 (0.10.2): the helper's frames (src/shareSoundFrames.js) and the main process's
// supervisor (src/shareSound.js), in plain Node: the reader against whole, split, crowded and hostile input; the
// supervisor against a fake child (each way a helper can go wrong) and against the Node stand-in
// (test/stand-in/share-sound-stub.mjs) as a real process. The real helper is checked on Windows by hand
// (windows/share-sound/check.ps1, and the batch's notes).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { spawn as spawnChild } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BEAT, CAPS, ERROR, HELLO, MAX_PCM, PCM, SILENCE, checkHeader, createFrameReader, encodeBeat, encodeError, encodeFrame,
  encodeHello, encodeSilence, helloOk,
} from '../src/shareSoundFrames.js'
import { TIMING, createShareSound, helperPath, wanted, windowsBuild } from '../src/shareSound.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const STUB = path.join(here, 'stand-in', 'share-sound-stub.mjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) return false; await sleep(5) } return true }

function collect() {
  const frames = []
  const bad = []
  const reader = createFrameReader({ onFrame: (type, payload) => frames.push([type, Buffer.from(payload)]), onBad: (why) => bad.push(why) })
  return { reader, frames, bad }
}

// How loud one frequency is, in dB below full scale (Goertzel over a Hann window, as the helper's --level)
function level(x, freq, rate = 48000) {
  const n = x.length
  const k = 2 * Math.cos(2 * Math.PI * freq / rate)
  let s1 = 0, s2 = 0
  for (let i = 0; i < n; i++) { const s = x[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))) + k * s1 - s2; s2 = s1; s1 = s }
  const amp = 4 * Math.sqrt(Math.max(s1 * s1 + s2 * s2 - k * s1 * s2, 0)) / n
  return amp <= 1e-10 ? -200 : 20 * Math.log10(amp)
}

const pcmOf = (bytes) => { const b = Buffer.allocUnsafe(bytes); for (let i = 0; i < bytes; i++) b[i] = (i * 7) & 0xff; return b }
const everyType = () => [
  [HELLO, Buffer.from(JSON.stringify({ v: 1, rate: 48000, channels: 2, format: 's16' }))],
  [PCM, pcmOf(MAX_PCM)],
  [PCM, pcmOf(4)],
  [SILENCE, (() => { const b = Buffer.alloc(4); b.writeUInt32LE(4800); return b })()],
  [BEAT, Buffer.alloc(0)],
  [ERROR, Buffer.from(JSON.stringify({ stage: 'activate', hr: '0x80070005' }))],
]

test('frames: every type round trips, whole, byte by byte and many to a chunk', () => {
  const frames = everyType()
  const bytes = Buffer.concat(frames.map(([t, p]) => encodeFrame(t, p)))
  for (const chunks of [
    [bytes],
    [...bytes].map((b) => Buffer.from([b])),
    [Buffer.concat(Array.from({ length: 50 }, () => bytes))],
  ]) {
    const c = collect()
    for (const chunk of chunks) c.reader.push(chunk)
    const want = chunks.length === 1 && chunks[0].length > bytes.length ? Array.from({ length: 50 }, () => frames).flat() : frames
    assert.deepEqual(c.bad, [])
    assert.equal(c.frames.length, want.length)
    c.frames.forEach(([t, p], i) => { assert.equal(t, want[i][0]); assert.ok(p.equals(want[i][1]), `frame ${i}'s payload`) })
    assert.equal(c.reader.held, 0)
  }
  // The encoders the stand-in uses say the same
  assert.ok(encodeHello().equals(encodeFrame(HELLO, frames[0][1])))
  assert.ok(encodeSilence(4800).equals(encodeFrame(SILENCE, frames[3][1])))
  assert.ok(encodeBeat().equals(encodeFrame(BEAT)))
  assert.ok(encodeError('activate', '0x80070005').equals(encodeFrame(ERROR, frames[5][1])))
  assert.ok(helloOk(frames[0][1]))
  assert.ok(!helloOk(Buffer.from('{"v":1,"rate":44100,"channels":2,"format":"s16"}')))
  assert.ok(!helloOk(Buffer.from('{"v":2,"rate":48000,"channels":2,"format":"s16"}')))
  assert.ok(!helloOk(Buffer.from('not json')))
})

test('frames: a bad header stops the reader there, before any payload is kept', () => {
  const header = (type, len, { magic = 'SS', flags = 0 } = {}) => {
    const h = Buffer.alloc(8); h.write(magic, 0, 'latin1'); h[2] = type; h[3] = flags; h.writeUInt32LE(len >>> 0, 4); return h
  }
  const cases = [
    ['4 GB of PCM', header(PCM, 0xFFFFFFFF), 'length'],
    ['PCM over 100 ms', header(PCM, MAX_PCM + 4), 'length'],
    ['PCM not whole stereo frames', header(PCM, 6), 'length'],
    ['empty PCM', header(PCM, 0), 'length'],
    ['a SILENCE of 5 bytes', header(SILENCE, 5), 'length'],
    ['a BEAT with a payload', header(BEAT, 1), 'length'],
    ['a long HELLO', header(HELLO, CAPS[HELLO] + 1), 'length'],
    ['a long ERROR', header(ERROR, CAPS[ERROR] + 1), 'length'],
    ['bad magic', header(PCM, 4, { magic: 'XS' }), 'magic'],
    ['an unknown type', header(9, 0), 'type'],
    ['type 0', header(0, 0), 'type'],
    ['a flag', header(PCM, 4, { flags: 1 }), 'flags'],
  ]
  for (const [what, h, why] of cases) {
    assert.equal(checkHeader(h), why, what)
    const c = collect()
    c.reader.push(Buffer.concat([encodeBeat(), h, pcmOf(64), encodeBeat()]))
    assert.deepEqual(c.bad, [why], what)
    assert.equal(c.frames.length, 1, `${what}: only the beat before it`)
    assert.ok(c.reader.dead, what)
    assert.equal(c.reader.held, 0, `${what}: nothing kept`)
    c.reader.push(encodeBeat())
    assert.equal(c.frames.length, 1, `${what}: nothing read after it`)
  }
})

test('frames: 4 GB lengths and 10 MB of garbage allocate nothing past one frame', () => {
  const before = process.memoryUsage().arrayBuffers
  const huge = collect()
  const h = Buffer.alloc(8); h.write('SS', 0, 'latin1'); h[2] = PCM; h.writeUInt32LE(0xFFFFFFFF, 4)
  huge.reader.push(h)
  assert.deepEqual(huge.bad, ['length'])
  // 10 MB of random bytes, in 64 KiB chunks as a pipe gives them: one refusal, at once, nothing held
  const garbage = collect()
  let most = 0
  const started = process.hrtime.bigint()
  const chunk = randomBytes(65536)
  for (let i = 0; i < 160; i++) { garbage.reader.push(chunk); most = Math.max(most, garbage.reader.held) }
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  assert.equal(garbage.bad.length, 1)
  assert.equal(garbage.frames.length, 0)
  assert.equal(most, 0)
  // Garbage behind a good start: a whole frame's worth at most, while a valid 100 ms of PCM is being gathered
  const slow = collect()
  slow.reader.push(Buffer.concat([encodeHello(), encodeFrame(PCM, pcmOf(MAX_PCM)).subarray(0, 100)]))
  assert.equal(slow.reader.held, MAX_PCM)
  const grew = process.memoryUsage().arrayBuffers - before
  console.log(`# 10 MB of garbage: refused at the first header, ${ms.toFixed(1)} ms for all 160 chunks; held at most ${most} bytes; array buffers grew ${(grew / 1024).toFixed(0)} KiB `)
  assert.ok(grew < 1024 * 1024, `array buffers grew ${grew}`)
})

test('wanted: Windows 10 only, unless the development switch says otherwise', () => {
  assert.equal(windowsBuild('10.0.19045'), 19045)
  assert.equal(windowsBuild('6.8.0-49-generic'), 0)
  assert.equal(wanted({ platform: 'win32', release: '10.0.19045' }), true)
  assert.equal(wanted({ platform: 'win32', release: '10.0.19041' }), true)
  assert.equal(wanted({ platform: 'win32', release: '10.0.22000' }), false)
  assert.equal(wanted({ platform: 'win32', release: '10.0.26100' }), false)
  assert.equal(wanted({ platform: 'linux', release: '6.8.0' }), false)
  assert.equal(wanted({ platform: 'darwin', release: '24.0.0' }), false)
  assert.equal(wanted({ platform: 'win32', release: '10.0.19045', mode: 'off' }), false)
  assert.equal(wanted({ platform: 'win32', release: '10.0.26100', mode: 'helper' }), true)
  assert.equal(wanted({ platform: 'win32', release: '10.0.26100', mode: 'everything' }), true)
  assert.equal(wanted({ platform: 'linux', release: '6.8.0', mode: 'helper' }), false)
  assert.equal(wanted({ platform: 'linux', release: '6.8.0', mode: 'stub' }), true)
  assert.equal(helperPath({ packaged: true, resourcesPath: '/opt/Slandr/resources' }), path.join('/opt/Slandr/resources', 'share-sound', 'slandr-share-sound.exe'))
  assert.equal(helperPath({ packaged: false }), path.resolve(here, '..', 'windows', 'share-sound', 'bin', 'slandr-share-sound.exe'))
})

// A fake child process: stdout/stderr/stdin streams, kill(), exit()
let pids = 1000
function fakeChild() {
  const c = new EventEmitter()
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
  c.pid = ++pids; c.exitCode = null; c.signalCode = null; c.killRequested = false
  c.kill = () => {
    c.killRequested = true
    if (c.exitCode !== null || c.signalCode !== null) return true
    c.signalCode = 'SIGTERM'
    setImmediate(() => c.emit('exit', null, 'SIGTERM'))
    return true
  }
  c.exit = (code) => { if (c.exitCode === null && c.signalCode === null) { c.exitCode = code; c.emit('exit', code, null) } }
  c.say = (buf) => c.stdout.write(buf)
  return c
}

function harness({ behave = () => {}, timing = {} } = {}) {
  const spawned = []
  const ports = []
  const logs = []
  let mostLive = 0
  const spawn = (command, args, opts) => {
    const live = spawned.filter((s) => !s.child.killRequested && s.child.exitCode === null && s.child.signalCode === null && s.args[0] !== '--check').length
    if (args[0] !== '--check') mostLive = Math.max(mostLive, live + 1)
    const child = fakeChild()
    spawned.push({ command, args, opts, child })
    setImmediate(() => behave(child, args, spawned.length))
    return child
  }
  const makeChannel = () => {
    const mk = () => ({ messages: [], closed: false, postMessage(m) { this.messages.push(m) }, close() { this.closed = true } })
    const pair = { port1: mk(), port2: mk() }
    ports.push(pair)
    return pair
  }
  const sup = createShareSound({ command: 'C:\\Slandr\\resources\\share-sound\\slandr-share-sound.exe', exclude: 4242, parent: 4242, spawn, makeChannel, log: (l) => logs.push(l), timing: { helloMs: 150, stallMs: 150, restartAfterMs: 200, checkMs: 150, checkLimitMs: 300, retryMs: 400, ...timing } })
  return { sup, spawned, ports, logs, get mostLive() { return mostLive } }
}

test('supervisor: the helper is started with main\'s fixed arguments, no shell, no window, and its sound reaches the port', async () => {
  const h = harness({ behave: (c) => {
    c.say(encodeHello())
    c.say(Buffer.concat([encodeFrame(PCM, pcmOf(1920)), encodeSilence(480), encodeBeat()]))
  } })
  const r = await h.sup.start({ onEnded: () => assert.fail('not ended') })
  assert.ok(r?.port, 'a port for the page')
  const { command, args, opts } = h.spawned[0]
  assert.equal(command, 'C:\\Slandr\\resources\\share-sound\\slandr-share-sound.exe')
  assert.deepEqual(args, ['--exclude', '4242', '--parent', '4242'])
  assert.equal(opts.shell, false)
  assert.equal(opts.windowsHide, true)
  assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'pipe'])
  assert.equal(r.port, h.ports[0].port2)
  await until(() => h.ports[0].port1.messages.length >= 2)
  const [pcm, silence] = h.ports[0].port1.messages
  assert.ok(pcm.pcm instanceof ArrayBuffer)
  assert.equal(pcm.pcm.byteLength, 1920)
  assert.ok(Buffer.from(pcm.pcm).equals(pcmOf(1920)))
  assert.deepEqual(silence, { silence: 480 })
  assert.equal(h.sup.running, true)
  h.sup.stop()
  assert.equal(h.spawned[0].child.killRequested, true)
  assert.equal(h.ports[0].port1.closed, true)
  assert.equal(h.sup.running, false)
  await until(() => h.sup.alive === 0)
  assert.equal(h.sup.alive, 0)
})

test('supervisor: no HELLO in time → no share sound and the helper killed; three in a row and this run\'s pickers stop offering it', async () => {
  const h = harness({ behave: (c, args) => { if (args[0] === '--check') c.exit(0) } })
  assert.equal(await h.sup.available(), true)
  const started = Date.now()
  assert.equal(await h.sup.start(), null)
  assert.ok(Date.now() - started >= 140, 'waited for the HELLO')
  assert.equal(h.spawned[1].child.killRequested, true)
  assert.equal(h.ports[0].port1.closed && h.ports[0].port2.closed, true)
  assert.equal(await h.sup.available(), true, 'one failed start (a slow first run) is not the end of it')
  assert.equal(await h.sup.start(), null)
  assert.equal(await h.sup.available(), true, 'nor two')
  assert.equal(await h.sup.start(), null)
  assert.equal(await h.sup.available(), false, 'three in a row: the Windows 10 box again')
  assert.equal(h.spawned.filter((s) => s.args[0] === '--check').length, 1)
  assert.ok(h.logs.some((l) => /3 starts in a row/.test(l)))
  // A HELLO in between starts the count again
  const n = { i: 0 }
  const g = harness({ behave: (c, args) => { if (args[0] === '--check') c.exit(0); else if (++n.i === 3) c.say(encodeHello()) } })
  for (let i = 0; i < 5; i++) await g.sup.start()
  assert.equal(await g.sup.available(), true, 'fail, fail, start, fail, fail')
  // An ERROR instead of a HELLO, and a wrong HELLO, are no start either
  for (const first of [encodeError('activate', '0x80070005'), encodeFrame(HELLO, '{"v":1,"rate":44100,"channels":2,"format":"s16"}'), encodeBeat()]) {
    const e = harness({ behave: (c) => c.say(first) })
    assert.equal(await e.sup.start(), null)
    assert.equal(e.spawned[0].child.killRequested, true)
  }
})

test('supervisor: a start the helper calls "not now" (exit 75) is not counted toward turning it off', async () => {
  // The stream mode's ERROR, then exit 75: an exclusive-mode program held the output, or no device yet
  let refusing = true
  const h = harness({ behave: (c, args) => {
    if (args[0] === '--check') { c.exit(0); return }
    if (refusing) { c.say(encodeError('initialize', '0x8889000A')); setTimeout(() => c.exit(75), 5) } else c.say(encodeHello())
  } })
  assert.equal(await h.sup.available(), true)
  for (let i = 0; i < 4; i++) assert.equal(await h.sup.start(), null)
  assert.equal(await h.sup.available(), true, `four "not now" starts: still offered; ${h.logs.join(' | ')}`)
  assert.ok(!h.logs.some((l) => /starts in a row/.test(l)))
  assert.ok(h.logs.some((l) => /wasn't ready; not now/.test(l)))
  refusing = false
  assert.ok((await h.sup.start())?.port, 'the device let go: a share with sound')
  h.sup.stop()
  // The same ERROR ending with exit 2 (a real "no"), or with no exit before the HELLO time, still counts
  for (const end of [(c) => setTimeout(() => c.exit(2), 5), () => {}]) {
    const g = harness({ behave: (c, args) => { if (args[0] === '--check') c.exit(0); else { c.say(encodeError('initialize', '0x88890008')); end(c) } } })
    assert.equal(await g.sup.available(), true)
    for (let i = 0; i < 3; i++) assert.equal(await g.sup.start(), null)
    assert.equal(await g.sup.available(), false)
    assert.ok(g.logs.some((l) => /3 starts in a row/.test(l)))
  }
  // "Not now" neither counts nor starts the count again: fail, not now, fail, fail is three in a row
  const plan = ['fail', 'notNow', 'fail', 'fail']
  let k = 0
  const m = harness({ behave: (c, args) => {
    if (args[0] === '--check') { c.exit(0); return }
    c.say(encodeError('initialize', '0x8889000A'))
    setTimeout(() => c.exit(plan[k++] === 'notNow' ? 75 : 2), 5)
  } })
  assert.equal(await m.sup.available(), true)
  for (let i = 0; i < 3; i++) {
    assert.equal(await m.sup.start(), null)
    assert.equal(await m.sup.available(), true, `after ${plan.slice(0, i + 1).join(', ')}: still offered`)
  }
  assert.equal(await m.sup.start(), null)
  assert.equal(await m.sup.available(), false, `fail, not now, fail, fail: off; ${m.logs.join(' | ')}`)
  assert.ok(m.logs.some((l) => /3 starts in a row/.test(l)))
})

test('supervisor: only a definite --check answer is kept; one that is slow, missing or odd is "not now" and tried again', async () => {
  // Exit 0 and exit 2 are kept for the run: one --check for any number of calls
  for (const [what, behave, want] of [
    ['works', (c) => c.exit(0), true],
    ['refused', (c) => { c.stderr.write('not available: activate 0x80070005'); c.exit(2) }, false],
  ]) {
    const h = harness({ behave })
    assert.equal(await h.sup.available(), want, what)
    await sleep(450) // past the retry time: still no second --check
    assert.equal(await h.sup.available(), want, what)
    assert.equal(await h.sup.prime(), want, what)
    assert.equal(h.spawned.length, 1, `${what}: one --check`)
    assert.deepEqual(h.spawned[0].args, ['--check', '--wait-ms', '250'])
  }
  // A hang, a spawn error or another exit code: false now, no second --check within the retry time, one after it
  for (const [what, behave] of [
    ['hangs', () => {}],
    ['missing', (c) => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; c.emit('error', e) }],
    ['crashed', (c) => c.exit(0xC0000005)],
    ['not now (exit 75: the activation timed out)', (c) => { c.stderr.write('not available: activate-timeout 0xFFFFFFFF'); c.exit(75) }],
  ]) {
    const h = harness({ behave })
    assert.equal(await h.sup.available(), false, what)
    await sleep(200) // the hang reaches its 300 ms limit and is killed
    if (what === 'hangs') assert.equal(h.spawned[0].child.killRequested, true)
    assert.equal(await h.sup.available(), false, what)
    assert.equal(h.spawned.length, 1, `${what}: not again within the retry time`)
    await sleep(450)
    assert.equal(await h.sup.available(), false, what)
    assert.equal(h.spawned.length, 2, `${what}: tried again after it`)
  }
  // A --check that answers after the picker's wait: false for that picker, true for the next, one --check in all
  const slow = harness({ behave: (c) => setTimeout(() => c.exit(0), 250) })
  const started = Date.now()
  assert.equal(await slow.sup.available(), false)
  const waited = Date.now() - started
  assert.ok(waited >= 140 && waited < 240, `the picker waited ${waited} ms`)
  assert.equal(await slow.sup.available(), true)
  assert.equal(slow.spawned.length, 1)
  // Many pickers at once: one --check
  const many = harness({ behave: (c) => setTimeout(() => c.exit(0), 50) })
  assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => many.sup.available())), Array(20).fill(true))
  assert.equal(many.spawned.length, 1)
})

test('supervisor: the helper\'s own activation wait ends just before the --check limit', async () => {
  // The real limit (8 s): the helper waits 7.5 s for Windows before it says "not now" (exit 75)
  const h = harness({ behave: (c) => c.exit(0), timing: { checkLimitMs: TIMING.checkLimitMs } })
  assert.equal(await h.sup.available(), true)
  assert.deepEqual(h.spawned[0].args, ['--check', '--wait-ms', '7500'])
  const p = harness({ behave: (c) => c.exit(0) })
  assert.equal(await p.sup.prime({ limitMs: 3000 }), true)
  assert.deepEqual(p.spawned[0].args, ['--check', '--wait-ms', '2500'])
  // Exit 75 then, a minute later (here the retry time), exit 0: the later picker gets true
  const later = harness({ behave: (c, args, n) => c.exit(n === 1 ? 75 : 0) })
  assert.equal(await later.sup.prime(), false)
  assert.match(later.logs.join(' | '), /not now/)
  await sleep(450)
  assert.equal(await later.sup.available(), true)
  assert.equal(later.spawned.length, 2)
})

test('supervisor: prime() runs the first --check with the whole limit, and a picker during it waits only its own time', async () => {
  const h = harness({ behave: (c) => setTimeout(() => c.exit(0), 600), timing: { checkLimitMs: 1000 } })
  const primed = h.sup.prime()
  const started = Date.now()
  assert.equal(await h.sup.available(), false, 'the picker does not wait for the cold check')
  assert.ok(Date.now() - started < 300)
  assert.equal(await primed, true, 'the check itself answers within its limit')
  assert.equal(await h.sup.available(), true)
  assert.equal(h.spawned.length, 1)
  // A prime that runs out of its limit is "not now", and the next call after the retry time tries again
  const cold = harness({ behave: (c, args, n) => { if (n > 1) c.exit(0) } })
  assert.equal(await cold.sup.prime(), false)
  assert.equal(cold.spawned[0].child.killRequested, true)
  await sleep(450)
  assert.equal(await cold.sup.available(), true)
  assert.equal(cold.spawned.length, 2)
})

test('supervisor: it refuses to leave out any process but main\'s own (or the helper\'s, the development control)', () => {
  const base = { command: 'x', makeChannel: () => ({}), spawn: () => assert.fail('no spawn') }
  assert.throws(() => createShareSound({ ...base, exclude: 999999, parent: 4242 }), /exclude must be the parent/)
  assert.throws(() => createShareSound({ ...base, exclude: '4242', parent: 4242 }), /exclude must be the parent/)
  assert.throws(() => createShareSound({ ...base, exclude: undefined, parent: 4242 }), /exclude must be the parent/)
  createShareSound({ ...base, exclude: 4242, parent: 4242 })
  createShareSound({ ...base, exclude: 'self', parent: 4242 })
  createShareSound({ ...base })
})

test('supervisor: start and stop work as bare functions (W2 may pass them as callbacks)', async () => {
  const h = harness({ behave: (c) => c.say(encodeHello()) })
  const { start, stop, available } = h.sup
  const r = await start()
  assert.ok(r?.port)
  const again = await start()
  assert.ok(again?.port)
  assert.equal(h.spawned[0].child.killRequested, true, 'the second start stopped the first')
  stop()
  assert.equal(h.spawned[1].child.killRequested, true)
  assert.equal(typeof (await available()), 'boolean')
})

test('supervisor: silent for the stall time → killed; ended, the port closed', async () => {
  const ended = []
  const h = harness({ behave: (c) => c.say(encodeHello()) })
  const r = await h.sup.start({ onEnded: (e) => ended.push(e) })
  assert.ok(r)
  assert.ok(await until(() => ended.length === 1, 1000))
  assert.equal(ended[0].reason, 'stalled')
  assert.equal(h.spawned[0].child.killRequested, true)
  assert.equal(h.ports[0].port1.closed, true)
  assert.equal(h.spawned.length, 1, 'no restart for a helper that ran under 5 s')
})

test('supervisor: a quiet computer (BEATs only) is not taken for a dead helper', async () => {
  const ended = []
  let beats
  const h = harness({ behave: (c) => { c.say(encodeHello()); beats = setInterval(() => c.say(encodeBeat()), 50) } })
  await h.sup.start({ onEnded: (e) => ended.push(e) })
  await sleep(450) // three stall times
  assert.deepEqual(ended, [])
  assert.equal(h.spawned[0].child.killRequested, false)
  clearInterval(beats)
  h.sup.stop()
})

test('supervisor: a helper that ran its time and died is started once more onto the same port; a second death ends it', async () => {
  const ended = []
  const h = harness({ behave: (c, args, n) => {
    c.say(encodeHello())
    const beat = setInterval(() => c.say(encodeBeat()), 30)
    setTimeout(() => { clearInterval(beat); c.say(encodeFrame(PCM, pcmOf(8 * n))); setTimeout(() => c.exit(1), 10) }, 260)
  } })
  const r = await h.sup.start({ onEnded: (e) => ended.push(e) })
  assert.ok(await until(() => ended.length === 1, 2000))
  assert.equal(h.spawned.length, 2, 'one restart')
  assert.deepEqual(h.spawned[1].args, h.spawned[0].args)
  assert.equal(h.ports.length, 1, 'the same channel')
  const sizes = h.ports[0].port1.messages.map((m) => m.pcm.byteLength)
  assert.deepEqual(sizes, [8, 16], 'both helpers\' sound on the one port')
  assert.match(ended[0].reason, /^exit:1$/)
  assert.equal(h.ports[0].port1.closed, true)
  assert.equal(r.port, h.ports[0].port2)
  // Dying early (under the restart time) ends it at once
  const early = []
  const e = harness({ behave: (c) => { c.say(encodeHello()); setTimeout(() => c.exit(1), 20) } })
  await e.sup.start({ onEnded: (x) => early.push(x) })
  assert.ok(await until(() => early.length === 1, 1000))
  assert.equal(e.spawned.length, 1)
  // A restart that doesn't say HELLO ends it too
  const failed = []
  const f = harness({ behave: (c, args, n) => { if (n === 1) { c.say(encodeHello()); const b = setInterval(() => c.say(encodeBeat()), 30); setTimeout(() => { clearInterval(b); c.exit(1) }, 260) } } })
  await f.sup.start({ onEnded: (x) => failed.push(x) })
  assert.ok(await until(() => failed.length === 1, 2000))
  assert.match(failed[0].reason, /^restart-failed:exit:1$/)
  assert.equal(f.spawned[1].child.killRequested, true)
})

test('supervisor: garbage, an ERROR or a second HELLO mid-share end it and kill the helper', async () => {
  for (const [bad, reason] of [
    [randomBytes(4096).fill(0x41, 0, 2), /^garbage:magic$/],
    [(() => { const x = Buffer.alloc(8); x.write('SS', 0, 'latin1'); x[2] = PCM; x.writeUInt32LE(0xFFFFFFFF, 4); return x })(), /^garbage:length$/],
    [encodeError('reopen', '0x88890004'), /^error:\{"stage":"reopen"/],
    [encodeHello(), /^garbage:hello-again$/],
  ]) {
    const ended = []
    const h = harness({ behave: (c) => { c.say(encodeHello()); setTimeout(() => c.say(bad), 20) } })
    await h.sup.start({ onEnded: (e) => ended.push(e) })
    assert.ok(await until(() => ended.length === 1, 1000))
    assert.match(ended[0].reason, reason)
    assert.equal(h.spawned[0].child.killRequested, true)
    assert.equal(h.ports[0].port1.closed, true)
  }
})

test('supervisor: 50 starts in a row: one helper at most at any moment, the last one\'s port only, none after stop', async () => {
  const h = harness({ behave: (c) => { if (!c.killRequested) c.say(encodeHello()) } })
  const results = await Promise.all(Array.from({ length: 50 }, () => h.sup.start()))
  assert.equal(h.mostLive, 1, 'never two helpers not asked to end')
  assert.equal(results.filter(Boolean).length, 1)
  assert.equal(results.at(-1)?.port, h.ports.at(-1).port2)
  assert.equal(h.ports.slice(0, -1).every((p) => p.port1.closed && p.port2.closed), true)
  h.sup.stop()
  assert.ok(await until(() => h.sup.alive === 0, 1000))
  assert.equal(h.spawned.length, 50)
  assert.equal(h.spawned.every((s) => s.child.killRequested), true)
})

test('supervisor with the Node stand-in: real processes, real pipes', async (t) => {
  const run = (mode, timing) => {
    const ended = []
    const channels = []
    let spawns = 0
    const sup = createShareSound({
      command: process.execPath, prefix: [STUB, '--stub-mode', mode], exclude: process.pid, parent: process.pid,
      spawn: (...a) => { spawns++; return spawnChild(...a) },
      makeChannel: () => { const mk = () => ({ messages: [], closed: false, postMessage(m) { this.messages.push(m) }, close() { this.closed = true } }); const c = { port1: mk(), port2: mk() }; channels.push(c); return c },
      log: () => {}, timing: { helloMs: 1500, stallMs: 300, restartAfterMs: 400, ...timing },
    })
    return { sup, ended, channels, get spawns() { return spawns }, start: () => sup.start({ onEnded: (e) => ended.push(e) }) }
  }
  const gone = (sup) => until(() => sup.alive === 0, 2000)

  await t.test('normal: 1 kHz left, 1.5 kHz right; stop leaves no process', async () => {
    const s = run('normal')
    assert.equal(await s.sup.available(), true)
    const r = await s.start()
    assert.ok(r)
    await sleep(400)
    s.sup.stop()
    const pcm = Buffer.concat(s.channels[0].port1.messages.filter((m) => m.pcm).map((m) => Buffer.from(m.pcm)))
    const frames = pcm.length / 4
    assert.ok(frames >= 48000 * 0.3, `${frames} frames in 400 ms`)
    const channel = (c) => Float32Array.from({ length: frames }, (_, i) => pcm.readInt16LE(i * 4 + c * 2) / 32767)
    const [left, right] = [channel(0), channel(1)]
    assert.ok(level(left, 1000) > -14 && level(left, 1500) < -60, `left: 1 kHz ${level(left, 1000).toFixed(1)}, 1.5 kHz ${level(left, 1500).toFixed(1)} dB`)
    assert.ok(level(right, 1500) > -14 && level(right, 1000) < -60, `right: 1.5 kHz ${level(right, 1500).toFixed(1)}, 1 kHz ${level(right, 1000).toFixed(1)} dB`)
    assert.equal(s.channels[0].port1.closed, true)
    assert.ok(await gone(s.sup), 'the stand-in gone after stop')
  })

  await t.test('each way it can go wrong ends as ended, with no process left', async () => {
    // All at once (each its own supervisor and stand-in), to keep the file quick
    await Promise.all([['garbage', /^garbage:/], ['huge-length', /^garbage:length$/], ['stall', /^stalled$/], ['die-after:0.1', /^exit:1$/]].map(async ([mode, reason]) => {
      const s = run(mode)
      assert.ok(await s.start(), mode)
      assert.ok(await until(() => s.ended.length === 1, 3000), `${mode} ended`)
      assert.match(s.ended[0].reason, reason, mode)
      assert.ok(await gone(s.sup), `${mode}: no process left`)
    }).concat((async () => {
      const quiet = run('no-hello', { helloMs: 300 })
      assert.equal(await quiet.start(), null)
      assert.ok(await gone(quiet.sup), 'no-hello: no process left')
    })(), (async () => {
      assert.equal(await run('check-fails').sup.available(), false)
    })(), (async () => {
      const later = run('check-later')
      assert.equal(await later.sup.prime(), false, 'exit 75 is not now')
      assert.equal(await later.sup.available(), false, 'and is not tried again within the retry time')
      assert.equal(later.spawns, 1)
    })()))
  })

  await t.test('die-after past the restart time: one restart, then ended', async () => {
    const s = run('die-after:0.5')
    assert.ok(await s.start())
    assert.ok(await until(() => s.ended.length === 1, 4000))
    assert.match(s.ended[0].reason, /^exit:1$/)
    assert.equal(s.spawns, 2, 'one restart')
    assert.ok(await gone(s.sup))
  })
})

test('supervisor with the Node stand-in: main busy for 2.5 s inside an I/O callback is not a stalled helper', async () => {
  // libuv runs timers before it reads the pipe after a long callback, so the watchdog wakes to frames that are already
  // waiting; a fake (in-process) child can't show that, the stand-in's real pipe does. The real TIMING, as in the app.
  const ended = []
  const logs = []
  let spawns = 0
  const sup = createShareSound({
    command: process.execPath, prefix: [STUB, '--stub-mode', 'normal'], exclude: process.pid, parent: process.pid,
    spawn: (...a) => { spawns++; return spawnChild(...a) }, log: (l) => logs.push(l),
    makeChannel: () => { const mk = () => ({ messages: 0, closed: false, postMessage() { this.messages++ }, close() { this.closed = true } }); return { port1: mk(), port2: mk() } },
    timing: { restartAfterMs: 0 }, // a stall taken for real would restart it at once: counted below
  })
  const r = await sup.start({ onEnded: (e) => ended.push(e) })
  assert.ok(r)
  await sleep(500)
  const block = (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* main busy */ } }
  await new Promise((resolve) => {
    const server = net.createServer((c) => c.on('data', () => { block(2500); c.end(); server.close(); resolve() }))
    server.listen(0, '127.0.0.1', () => { const s = net.connect(server.address().port, '127.0.0.1', () => s.end('x')) })
  })
  await sleep(600)
  sup.stop()
  assert.deepEqual(ended, [], `ended: ${JSON.stringify(ended)}; ${logs.join(' | ')}`)
  assert.equal(spawns, 1, `no restart: ${logs.join(' | ')}`)
  assert.ok(await until(() => sup.alive === 0, 2000))
})

// The stand-in with the real TIMING, and main busy in I/O callbacks (in Electron's main, any Chromium task: an ipcMain
// handler, window work). libuv runs the next iteration's timers before it reads the pipe, so a deadline that fires
// right after such a block must not count frames that are already waiting.
const busyIn = (ms) => new Promise((resolve) => {
  const block = () => { const end = performance.now() + ms; while (performance.now() < end) { /* main busy */ } }
  const server = net.createServer((c) => c.on('data', () => { block(); c.end(); server.close(); resolve() }))
  server.listen(0, '127.0.0.1', () => { const s = net.connect(server.address().port, '127.0.0.1', () => s.end('x')) })
})
function standIn(mode, { onRead, timing = { restartAfterMs: 0 } } = {}) {
  const ended = []
  const logs = []
  let spawns = 0
  const sup = createShareSound({
    command: process.execPath, prefix: [STUB, '--stub-mode', mode], exclude: process.pid, parent: process.pid,
    spawn: (...a) => { spawns++; const c = spawnChild(...a); if (onRead) c.stdout?.on('data', onRead); return c },
    log: (l) => logs.push(l),
    makeChannel: () => { const mk = () => ({ messages: 0, closed: false, postMessage() { this.messages++ }, close() { this.closed = true } }); return { port1: mk(), port2: mk() } },
    timing, // restartAfterMs 0: a stall taken for real would restart it at once, counted in spawns
  })
  return { sup, ended, logs, get spawns() { return spawns }, start: () => sup.start({ onEnded: (e) => ended.push({ ...e, at: performance.now() }) }) }
}

test('supervisor with the Node stand-in: start() then 1.6 s of work in an I/O callback still gets the HELLO that was waiting', async () => {
  const s = standIn('normal')
  const results = []
  for (let i = 0; i < 3; i++) {
    let p
    await new Promise((resolve) => {
      const server = net.createServer((c) => c.on('data', () => {
        p = s.start()
        const end = performance.now() + 1600; while (performance.now() < end) { /* main busy past the 1.5 s HELLO deadline */ }
        c.end(); server.close(); resolve()
      }))
      server.listen(0, '127.0.0.1', () => { const c = net.connect(server.address().port, '127.0.0.1', () => c.end('x')) })
    })
    results.push((await p) ? 'port' : 'null')
    s.sup.stop()
  }
  assert.deepEqual(results, ['port', 'port', 'port'], s.logs.join(' | '))
  assert.equal(await s.sup.available(), true, 'not off for this run')
  assert.ok(await until(() => s.sup.alive === 0, 2000))
})

test('supervisor with the Node stand-in: a quiet computer under a main busy 1.8 s at a time is not a stalled helper', async () => {
  // BEATs only, every 500 ms. Each block starts 330-450 ms after main read one, so it ends more than 2 s after that read
  // with the next BEATs waiting unread: only the confirmation after the read tells a busy main from a dead helper.
  let lastRead = 0
  const s = standIn('silent', { onRead: () => { lastRead = performance.now() } })
  assert.ok(await s.start())
  for (const phase of [330, 360, 390, 420, 450]) {
    const seen = lastRead
    assert.ok(await until(() => lastRead > seen, 2000), 'a BEAT')
    await sleep(phase)
    await busyIn(1800)
  }
  await sleep(300)
  s.sup.stop()
  assert.deepEqual(s.ended, [], `ended: ${JSON.stringify(s.ended)}; ${s.logs.join(' | ')}`)
  assert.equal(s.spawns, 1, `no restart: ${s.logs.join(' | ')}`)
  assert.ok(await until(() => s.sup.alive === 0, 2000))
})

test('supervisor with the Node stand-in: a quiet computer under a main busy 2.1 s in every I/O callback is not a stalled helper', async () => {
  // Back to back for about 6.5 s: 2.1 s of work right after each read of the helper's pipe (in the same poll phase, after
  // the supervisor's own reader), and BEATs pile up meanwhile, so every poll phase reads and works again. A stall is
  // first judged at the third block's start (a late tick is skipped once), and its confirmation runs after that block,
  // 2.1 s after the read it follows and late: it must look again after the next read, not give its verdict then.
  let busyUntil = 0
  let blocks = 0
  const work = () => { blocks++; const end = performance.now() + 2100; while (performance.now() < end) { /* main busy */ } }
  const s = standIn('silent', { onRead: () => { if (performance.now() < busyUntil) queueMicrotask(work) } })
  assert.ok(await s.start())
  busyUntil = performance.now() + 6500
  await sleep(6500 + 2100 + 600)
  s.sup.stop()
  assert.ok(blocks >= 3, `${blocks} blocks`)
  assert.deepEqual(s.ended, [], `ended: ${JSON.stringify(s.ended)}; ${s.logs.join(' | ')}`)
  assert.equal(s.spawns, 1, `no restart: ${s.logs.join(' | ')}`)
  assert.ok(await until(() => s.sup.alive === 0, 2000))
})

test('supervisor with the Node stand-in: three shares while Windows\' sound isn\'t ready (exit 75), then one that starts', async () => {
  let mode = 'start-later'
  const logs = []
  const sup = createShareSound({
    command: process.execPath, prefix: [STUB], exclude: process.pid, parent: process.pid, log: (l) => logs.push(l),
    spawn: (cmd, args, opts) => spawnChild(cmd, [args[0], '--stub-mode', args[1] === '--check' ? 'normal' : mode, ...args.slice(1)], opts),
    makeChannel: () => { const mk = () => ({ postMessage() {}, close() {} }); return { port1: mk(), port2: mk() } },
  })
  assert.equal(await sup.available(), true)
  const results = []
  for (let i = 0; i < 3; i++) results.push((await sup.start()) ? 'port' : 'null')
  assert.deepEqual(results, ['null', 'null', 'null'])
  mode = 'normal' // the exclusive-mode program is closed
  assert.equal(await sup.available(), true, logs.join(' | '))
  assert.ok(await sup.start(), logs.join(' | '))
  sup.stop()
  assert.ok(await until(() => sup.alive === 0, 2000))
})

test('supervisor with the Node stand-in: a dead helper is noticed even while main is busy most of the time', async (t) => {
  // 'stall': running, and nothing at all after half a second. Main busy in I/O 1.8 s of every 2 s, then 2.1 s of every
  // 2.2 s: most ticks come late, and a late tick is skipped only once in a row
  for (const [busy, every] of [[1800, 2000], [2100, 2200]]) {
    const s = standIn('stall', { timing: { restartAfterMs: 60000 } }) // ended at the first stall, no restart
    assert.ok(await s.start())
    const quietAt = performance.now() + 500
    let stop = false
    const busyLoop = (async () => { while (!stop && s.ended.length === 0) { await busyIn(busy); await sleep(every - busy) } })()
    const noticed = await until(() => s.ended.length > 0, 12000)
    stop = true
    await busyLoop
    s.sup.stop()
    assert.ok(noticed, `busy ${busy} of ${every} ms: not noticed in ${Math.round(performance.now() - quietAt)} ms; ${s.logs.join(' | ')}`)
    assert.equal(s.ended[0].reason, 'stalled')
    t.diagnostic(`busy ${busy} of ${every} ms: noticed ${Math.round(s.ended[0].at - quietAt)} ms after it went quiet`)
    assert.ok(await until(() => s.sup.alive === 0, 2000))
  }
})

test('TIMING: the plan\'s numbers', () => {
  assert.deepEqual({ ...TIMING }, { checkMs: 1500, checkLimitMs: 8000, retryMs: 60000, startFailures: 3, helloMs: 1500, stallMs: 2000, restartAfterMs: 5000 })
})
