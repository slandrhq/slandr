// What one live connection may send (0.10.2): its CONNECT packets, counted where Socket.IO decodes them
// (lib/socketParser.ts; its packets are Socket.IO's, without engine.io's leading 4), its packets in (slowed past the rate,
// closed past what's held) and out, counted at the engine, and the handshakes from one address (lib/socketGuard.ts). No
// server here; the live half is test/integration/socket-flood.test.mjs.
import { test, mock, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import v8 from 'node:v8'
import { socketParser, connectAnswered, CONNECTS_PER_CONNECTION } from '../../src/lib/socketParser.ts'
import { guardConnection, nameConnection, count, cutsLine, newMinute, Handshakes, blockOf, waitingMostFor, ceilingFor, heapForWaiting, WAITING_MOST, WAITING_CEILING, CLOSE_WAIT_MS, PACKETS_PER_SECOND, HELD_MOST, HELD_BYTES_MOST, SLOWED_SECONDS_MOST, QUEUED_MOST, QUEUED_BYTES_MOST } from '../../src/lib/socketGuard.ts'

const decoded = () => {
  const decoder = new socketParser.Decoder()
  const out = []
  decoder.on('decoded', (packet) => out.push(packet))
  return { decoder, out }
}

test('a second CONNECT before the first is answered is refused before it is decoded', () => {
  const { decoder, out } = decoded()
  decoder.add('0')
  assert.equal(out.length, 1)
  assert.throws(() => decoder.add('0{"token":"x"}'), /CONNECT while another/)
  assert.equal(out.length, 1)
})

test('an empty packet is a CONNECT too, and counts', () => {
  const { decoder } = decoded()
  decoder.add('')
  assert.throws(() => decoder.add('0'))
})

test(`CONNECTs answered one at a time: ${CONNECTS_PER_CONNECTION} in all, then refused`, () => {
  const { decoder, out } = decoded()
  const socket = { client: { decoder } }
  for (let i = 0; i < CONNECTS_PER_CONNECTION; i++) {
    decoder.add('0')
    connectAnswered(socket)
  }
  assert.equal(out.length, CONNECTS_PER_CONNECTION)
  assert.throws(() => decoder.add('0'), /too many CONNECT/)
  assert.equal(out.length, CONNECTS_PER_CONNECTION)
})

test('a CONNECT to another namespace counts the same', () => {
  const { decoder } = decoded()
  decoder.add('0/nope,')
  assert.throws(() => decoder.add('0/other,'))
})

test('events, acks and binary events are decoded as before', () => {
  const { decoder, out } = decoded()
  decoder.add('2["typing:start",{"channelId":"c"}]')
  decoder.add('31[{"success":true}]')
  decoder.add('51-["file",{"_placeholder":true,"num":0}]')
  decoder.add(Buffer.from('x'))
  assert.deepEqual(out.map((p) => p.type), [2, 3, 2])
  assert.deepEqual(out[0].data, ['typing:start', { channelId: 'c' }])
})

// A transport as engine.io's: its packets come in through onPacket, which emits them; a WebSocket's socket pauses
const transport = (name = 'websocket') => {
  const t = new EventEmitter()
  t.name = name
  t.read = []
  t.paused = false
  t.terminated = 0
  t.socket = name === 'websocket' ? { pause: () => { t.paused = true }, resume: () => { t.paused = false }, terminate: () => t.terminated++ } : undefined
  t.onPacket = function (packet) { this.read.push(packet) }
  // engine.io's polling: a POST's packets, each through this.onPacket, then its answer
  if (name === 'polling') t.onDataRequest = function (req, res) { for (const p of req.packets) this.onPacket(p); res.writeHead(200); res.end('ok') }
  return t
}
const engineConnection = (name = 'websocket') => {
  const conn = new EventEmitter()
  conn.readyState = 'open'
  conn.writeBuffer = []
  conn.closedWith = []
  conn.transport = transport(name)
  conn.close = (discard) => { conn.closedWith.push(discard); conn.readyState = 'closed'; conn.emit('close') }
  guardConnection(conn)
  return conn
}
const send = (t, n, type = 'message') => { for (let i = 0; i < n; i++) t.onPacket({ type, data: i }) }

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }))
afterEach(() => mock.timers.reset())

test(`past ${PACKETS_PER_SECOND} packets at once the rest wait, unread, and the WebSocket isn't read meanwhile; nothing is closed`, () => {
  const conn = engineConnection()
  const t = conn.transport
  send(t, PACKETS_PER_SECOND + 50)
  assert.equal(t.read.length, PACKETS_PER_SECOND)
  assert.equal(t.paused, true)
  assert.equal(conn.readyState, 'open')
  mock.timers.tick(100)
  assert.equal(t.read.length, PACKETS_PER_SECOND + 20)
  mock.timers.tick(200)
  assert.equal(t.read.length, PACKETS_PER_SECOND + 50)
  assert.deepEqual(t.read.slice(-3).map((p) => p.data), [247, 248, 249], 'in the order sent')
  assert.equal(t.paused, false, 'read again once caught up')
  assert.equal(conn.readyState, 'open')
})

test('a steady 190 a second in ticks of 100 ms is never slowed (the rate is a bucket, not a fixed second)', () => {
  const conn = engineConnection()
  const t = conn.transport
  for (let tick = 0; tick < 100; tick++) {
    send(t, 19)
    assert.equal(t.paused, false)
    mock.timers.tick(100)
  }
  assert.equal(t.read.length, 1900)
})

test(`a sender that waits for each answer (a bot's joins) is read at ${PACKETS_PER_SECOND} a second and kept for ${SLOWED_SECONDS_MOST} seconds of it`, () => {
  const conn = engineConnection()
  const t = conn.transport
  // the next asked as soon as each is read (its answer), as fast as the server answers a refusal
  let asked = 0
  const ask = () => { asked++; t.onPacket({ type: 'message', data: asked }) }
  t.read.push = function (p) { Array.prototype.push.call(this, p); ask() }
  ask()
  for (let ms = 0; ms < SLOWED_SECONDS_MOST * 1000 - 1000; ms += 10) mock.timers.tick(10)
  assert.equal(conn.readyState, 'open')
  const perSecond = t.read.length / (SLOWED_SECONDS_MOST - 1)
  assert.ok(perSecond > PACKETS_PER_SECOND * 0.9 && perSecond < PACKETS_PER_SECOND * 1.2, `read ${perSecond} a second`)
})

test(`slowed more than ${SLOWED_SECONDS_MOST} seconds running, it's closed`, () => {
  const conn = engineConnection()
  const t = conn.transport
  for (let s = 0; s <= SLOWED_SECONDS_MOST + 1 && conn.readyState === 'open'; s++) {
    send(t, 300)
    for (let ms = 0; ms < 1000; ms += 10) mock.timers.tick(10)
  }
  assert.equal(conn.readyState, 'closed')
  assert.equal(t.terminated, 1)
  assert.deepEqual(conn.closedWith, [true])
})

test('…and a burst that has waited is forgotten: slowed again later starts its count again', () => {
  const conn = engineConnection()
  const t = conn.transport
  for (let round = 0; round < 3; round++) {
    for (let s = 0; s < SLOWED_SECONDS_MOST - 2; s++) { send(t, 250); mock.timers.tick(1000) }
    mock.timers.tick(5000)
  }
  assert.equal(conn.readyState, 'open')
})

test(`more than ${HELD_MOST} packets ahead of what's read: closed at once`, () => {
  const conn = engineConnection()
  const t = conn.transport
  send(t, PACKETS_PER_SECOND + HELD_MOST)
  assert.equal(conn.readyState, 'open')
  t.onPacket({ type: 'message' })
  assert.equal(conn.readyState, 'closed')
  assert.equal(t.terminated, 1)
  mock.timers.tick(5000)
  assert.equal(t.read.length, PACKETS_PER_SECOND, 'nothing held is read after')
})

test("a polling POST past the rate isn't answered until what it brought is read", () => {
  const conn = engineConnection('polling')
  const t = conn.transport
  const answered = []
  const res = { writeHead: (code) => { answered.push(code); return res }, end: (body) => { answered.push(body); return res } }
  t.onDataRequest({ packets: Array.from({ length: 250 }, (_, i) => ({ type: 'message', data: i })) }, res)
  assert.equal(t.read.length, PACKETS_PER_SECOND)
  assert.deepEqual(answered, [])
  mock.timers.tick(300)
  assert.equal(t.read.length, 250)
  assert.deepEqual(answered, [200, 'ok'])
  // under the rate, answered at once
  const again = []
  const res2 = { writeHead: (code) => { again.push(code); return res2 }, end: (body) => { again.push(body); return res2 } }
  t.onDataRequest({ packets: [{ type: 'message' }] }, res2)
  assert.deepEqual(again, [200, 'ok'])
})

test(`…and another POST before it is answered, or more than ${HELD_BYTES_MOST} bytes held, closes it`, () => {
  const conn = engineConnection('polling')
  const t = conn.transport
  const res = () => { const r = { codes: [], writeHead: (c) => { r.codes.push(c); return r }, end: () => r }; return r }
  const first = res()
  t.onDataRequest({ packets: Array.from({ length: 250 }, () => ({ type: 'message' })) }, first)
  assert.deepEqual(first.codes, [])
  const second = res()
  t.onDataRequest({ packets: [{ type: 'message' }] }, second)
  assert.equal(conn.readyState, 'closed')
  assert.deepEqual(second.codes, [400])
  const big = engineConnection()
  send(big.transport, PACKETS_PER_SECOND)
  for (let i = 0; i < 16; i++) big.transport.onPacket({ type: 'message', data: 'x'.repeat(64 * 1024) })
  assert.equal(big.readyState, 'open')
  big.transport.onPacket({ type: 'message', data: 'x' })
  assert.equal(big.readyState, 'closed')
})

test("an upgrade's probes, on the new transport, count in the same rate", () => {
  const conn = engineConnection('polling')
  const probe = transport('websocket')
  conn.emit('upgrading', probe)
  send(probe, PACKETS_PER_SECOND + HELD_MOST + 1, 'ping')
  assert.equal(probe.read.length, PACKETS_PER_SECOND)
  assert.equal(conn.readyState, 'closed')
  assert.equal(probe.terminated, 1, 'its WebSocket cut too')
})

test(`a connection not reading what is sent to it: past ${QUEUED_MOST} packets waiting, closed`, () => {
  const conn = engineConnection()
  for (let i = 0; i < QUEUED_MOST; i++) { conn.emit('packetCreate', { data: 'x' }); conn.writeBuffer.push({}) }
  assert.equal(conn.readyState, 'open')
  conn.emit('packetCreate', { data: 'x' })
  assert.equal(conn.readyState, 'closed')
})

test(`…or past ${QUEUED_BYTES_MOST} bytes waiting; what reaches the transport is counted no more`, () => {
  const conn = engineConnection()
  const big = 'x'.repeat(1024 * 1024)
  for (let i = 0; i < 4; i++) conn.emit('packetCreate', { data: big })
  conn.emit('flush')
  for (let i = 0; i < 4; i++) conn.emit('packetCreate', { data: Buffer.alloc(1024 * 1024) })
  assert.equal(conn.readyState, 'open')
  conn.emit('packetCreate', { data: 'x' })
  assert.equal(conn.readyState, 'closed')
})

test("the minute's line names accounts by id, never an address, and is empty once a minute is over", () => {
  newMinute()
  assert.equal(cutsLine(), null)
  const conn = engineConnection()
  nameConnection(conn, 'acc-1')
  send(conn.transport, PACKETS_PER_SECOND + 1)
  send(conn.transport, HELD_MOST)
  count('handshakes')
  const line = cutsLine()
  assert.match(line, /1 slowed for sending more than 200 packets a second \(account acc-1\)/)
  assert.match(line, /1 closed for staying over it 10 seconds running or getting 1000 packets ahead \(account acc-1\)/)
  assert.match(line, /1 refused at the handshake/)
  assert.doesNotMatch(line, /\d+\.\d+\.\d+\.\d+|::/)
  newMinute()
  assert.equal(cutsLine(), null)
})

// A handshake let in: taken, and (as plugins/socket.ts does when no engine connection came of it) released at once
const pass = (h, key, limited) => { const t = h.take(key, limited); if (typeof t !== 'object') return false; h.release(t); return true }
// …or kept waiting by the engine connection it made
const hold = (h, key, conn = new EventEmitter(), limited) => { const t = h.take(key, limited); if (typeof t !== 'object') return t; h.adopt(conn, t); return true }

test('handshakes from one address: a burst of as many as a minute allows, then the minute rate; others apart', () => {
  let now = 0
  const h = new Handshakes(240, 120, () => now)
  let ok = 0
  for (let i = 0; i < 300; i++) if (pass(h, 'a')) ok++
  assert.equal(ok, 240)
  assert.equal(h.take('a'), 'refused')
  assert.equal(pass(h, 'b'), true, 'another address is counted apart')
  now += 15_000
  ok = 0
  for (let i = 0; i < 100; i++) if (pass(h, 'a')) ok++
  assert.equal(ok, 60, 'four a second (240 a minute) after the burst')
  assert.equal(h.waiting, 0, 'each released')
})

test('…and at most so many waiting to connect at once: one connecting or closing makes room', () => {
  const h = new Handshakes(1000, 3, () => 0)
  const conns = Array.from({ length: 3 }, () => new EventEmitter())
  for (const c of conns) assert.equal(hold(h, 'a', c), true)
  assert.equal(h.take('a'), 'refused')
  h.settle(conns[0])
  assert.equal(hold(h, 'a'), true)
  assert.equal(h.take('a'), 'refused')
  conns[1].emit('close')
  assert.equal(pass(h, 'a'), true)
})

test('…counted as waiting from the moment it is let in: handshakes read in the same moment are each counted (round 3)', () => {
  const h = new Handshakes(1000, 3, () => 0)
  // three let in before any engine connection exists, the fourth refused
  const tickets = [h.take('a'), h.take('a'), h.take('a')]
  assert.ok(tickets.every((t) => typeof t === 'object'))
  assert.equal(h.take('a'), 'refused')
  assert.equal(h.waiting, 3)
  // one made no connection; one's connection comes after its release (counted again), one's in time
  h.release(tickets[0])
  h.release(tickets[1])
  const late = new EventEmitter(), inTime = new EventEmitter()
  h.adopt(late, tickets[1])
  h.adopt(inTime, tickets[2])
  h.release(tickets[2])
  assert.equal(h.waiting, 2)
  late.emit('close'); inTime.emit('close')
  assert.equal(h.waiting, 0)
  assert.equal(hold(h, 'a'), true)
})

test('…an address with nothing waiting and its minute back is forgotten', () => {
  let now = 0
  const h = new Handshakes(240, 120, () => now)
  pass(h, 'a'); pass(h, 'b')
  hold(h, 'c')
  now += 60_000
  h.sweep()
  assert.equal(h.size, 1)
})

test("an IPv6 /48 counts too, at twice the /64's numbers: a /48's other /64s don't start again (0.10.2, round 2)", () => {
  assert.equal(blockOf('2001:db8:1:5::/64'), '2001:db8:1::/48')
  assert.equal(blockOf('203.0.113.7'), undefined, 'IPv4 has none')
  let now = 0
  const h = new Handshakes(240, 120, () => now)
  // waiting: 120 from each of two /64s fill the /48's 240; a third /64 of it is refused, another /48 isn't
  const take = (key, n) => { let ok = 0; for (let i = 0; i < n; i++) if (hold(h, key) === true) ok++; return ok }
  assert.equal(take('2001:db8:1:1::/64', 200), 120)
  assert.equal(take('2001:db8:1:2::/64', 200), 120)
  assert.equal(take('2001:db8:1:3::/64', 10), 0)
  assert.equal(take('2001:db8:2:1::/64', 10), 10)
  // a minute's: 480 from the /48 however many /64s it spreads over (each let in and released at once)
  const h2 = new Handshakes(240, 120, () => now)
  let ok = 0
  for (let n = 0; n < 2000; n++) if (pass(h2, `2001:db8:9:${n.toString(16)}::/64`)) ok++
  assert.equal(ok, 480)
})

test('at most WAITING_MOST sessions waiting to connect in the process, from a quarter of its heap, 20,000 at most (round 3)', () => {
  const MiB = 1024 * 1024
  // the server's image with 1 GB (Node's heap limit 560 MB), one with 768 MB (432), Node's own default here
  assert.deepEqual([560, 432, 752, 4288].map((m) => waitingMostFor(m * MiB)), [11946, 9216, 16042, 20000])
  assert.equal(waitingMostFor(0), 1)
  assert.equal(ceilingFor(11946), 17919)
  assert.equal(WAITING_MOST, waitingMostFor(heapForWaiting(v8.getHeapStatistics().heap_size_limit, process.execArgv, process.env.NODE_OPTIONS)))
  assert.equal(WAITING_CEILING, ceilingFor(WAITING_MOST))
})

test('with --max-old-space-size, the cap is a quarter of the old space, not of a heap limit that counts the young generation (round 4, N1)', () => {
  const MiB = 1024 * 1024
  // Node 24 on a large machine: the flag at 200 gives a heap limit of 392 MB (192 of it young); without the flag, the limit
  assert.equal(heapForWaiting(392 * MiB, ['--max-old-space-size=200']), 200 * MiB)
  assert.equal(heapForWaiting(392 * MiB, [], '--max-old-space-size=200'), 200 * MiB)
  assert.equal(heapForWaiting(448 * MiB, ['--max_old_space_size', '256']), 256 * MiB)
  assert.equal(heapForWaiting(960 * MiB, ['--max-old-space-size=768'], '--max-old-space-size=200'), 768 * MiB) // the command's comes after
  assert.equal(heapForWaiting(560 * MiB, []), 560 * MiB)
  assert.equal(heapForWaiting(560 * MiB, ['--max-old-space-size=abc', '--max-old-space-size-percentage=50', '--max-old-space-size=']), 560 * MiB)
  assert.equal(heapForWaiting(259 * MiB, ['--max-old-space-size=4096']), 259 * MiB)
  assert.deepEqual([200, 256, 768].map((m) => waitingMostFor(heapForWaiting((m + 192) * MiB, [`--max-old-space-size=${m}`]))), [4266, 5461, 16384])
})

test('a process started with --max-old-space-size=200 (or 256 in NODE_OPTIONS) holds 4,266 (5,461) waiting, where it held 8,362 (9,557) (round 4, N1)', async () => {
  const { execFileSync } = await import('node:child_process')
  const guard = new URL('../../src/lib/socketGuard.ts', import.meta.url).href
  const read = (args, env = {}) => execFileSync(process.execPath, ['--import', 'tsx', ...args, '--input-type=module', '-e',
    `const m = await import(${JSON.stringify(guard)}); console.log(m.WAITING_MOST, m.WAITING_CEILING)`],
  { env: { ...process.env, NODE_OPTIONS: '', ...env }, encoding: 'utf8' }).trim()
  assert.equal(read(['--max-old-space-size=200']), '4266 6399')
  assert.equal(read([], { NODE_OPTIONS: '--max-old-space-size=256' }), '5461 8191')
})

test('past the cap, an address (and its /48) with none waiting is still let in, up to half as many again; one already waiting waits (round 3)', () => {
  newMinute()
  const h = new Handshakes(240, 120, () => 0, 4)
  assert.equal(h.ceiling, 6)
  for (let i = 0; i < 4; i++) assert.equal(hold(h, `10.0.0.${i}`), true)
  // full: an address holding one waits; a new one is let in
  assert.equal(h.take('10.0.0.0'), 'busy')
  const person = new EventEmitter()
  assert.equal(hold(h, '10.9.9.9', person), true)
  assert.equal(h.take('10.9.9.9'), 'busy', 'each address adds one at most')
  // …and a /64 whose /48 holds one waits too
  assert.equal(hold(h, '2001:db8:1:1::/64'), true)
  assert.equal(h.take('2001:db8:1:2::/64'), 'busy')
  // at the ceiling every one waits
  assert.equal(h.waiting, 6)
  assert.equal(h.take('10.8.8.8'), 'busy')
  // one connecting makes room again
  h.settle(person)
  assert.equal(pass(h, '10.8.8.8'), true)
  assert.match(cutsLine(), new RegExp(`3 let in past ${WAITING_MOST} sessions waiting to connect, from addresses with none waiting; 4 refused at the handshake while ${WAITING_MOST} sessions here waited to connect \\(from an address already waiting, or past ${WAITING_CEILING}\\)`))
  newMinute()
})

test('…the same with the per-address limits off: no rate and no count of its own, but who is waiting is known', () => {
  const h = new Handshakes(240, 120, () => 0, 3)
  for (let i = 0; i < 500; i++) assert.equal(pass(h, 'a', false), true, 'no rate')
  for (let i = 0; i < 3; i++) assert.equal(hold(h, 'a', undefined, false), true)
  assert.equal(h.take('a', false), 'busy')
  assert.equal(hold(h, 'b', undefined, false), true)
  assert.equal(h.take('b', false), 'busy')
  // (an engine connection with no handshake counted is counted, against no address)
  h.adopt(new EventEmitter(), undefined)
  assert.equal(h.waiting, 5)
  newMinute()
})

test('a connection already closing is cut and counted once, and what it sends then is not passed on, and past the rate not read (round 3)', () => {
  newMinute()
  const conn = engineConnection()
  // engine.io's close of a polling session waiting for its GET: closing, not closed
  conn.close = () => { conn.readyState = 'closing' }
  const t = conn.transport
  send(t, PACKETS_PER_SECOND + HELD_MOST + 1)
  assert.equal(t.terminated, 1)
  send(t, 5000)
  assert.equal(t.terminated, 1, 'terminated once')
  assert.match(cutsLine(), /^Live connections in the last minute: 1 slowed .*; 1 closed for staying over it/)
  // closing: engine.io drops what comes, so nothing more is passed on, and with no tokens left it isn't read
  const before = t.read.length
  t.paused = false
  send(t, 50)
  assert.equal(t.read.length, before)
  assert.equal(t.paused, true)
  newMinute()
})

// engine.io's close of a connected session: with something queued it waits for its transport's drain (on polling, the
// next GET), closing meanwhile; a discard closes at once
const closingConnection = (name) => {
  const conn = engineConnection(name)
  nameConnection(conn, 'acc-close')
  conn.close = (discard) => { conn.closedWith.push(!!discard); if (discard) { conn.readyState = 'closed'; conn.emit('close') } else conn.readyState = 'closing' }
  guardConnection(conn)
  return conn
}

test('a connected session whose close waits (its answers unread) is closed at once after CLOSE_WAIT_MS (round 3: 45 s)', () => {
  const conn = closingConnection('polling')
  let ended = 0
  conn.transport.shouldClose = () => { ended++ }
  conn.close()
  assert.equal(conn.readyState, 'closing')
  mock.timers.tick(CLOSE_WAIT_MS - 1)
  assert.equal(conn.readyState, 'closing')
  mock.timers.tick(1)
  assert.deepEqual([conn.readyState, conn.closedWith.at(-1), ended], ['closed', true, 1])
  // one that closes in time isn't closed again
  const quick = closingConnection('websocket')
  quick.close()
  quick.readyState = 'closed'
  quick.emit('close')
  const n = quick.closedWith.length
  mock.timers.tick(CLOSE_WAIT_MS)
  assert.equal(quick.closedWith.length, n)
  assert.equal(quick.transport.terminated, 0)
})

test("…a POST to it meanwhile is refused unread, its connection closed with it; a WebSocket's packets past the rate aren't read", () => {
  const conn = closingConnection('polling')
  conn.close()
  const r = { codes: [], writeHead: (c, h) => { r.codes.push([c, h]); return r }, end: () => r }
  conn.transport.onDataRequest({ packets: Array.from({ length: 21845 }, () => ({ type: 'pong' })) }, r)
  assert.deepEqual(r.codes, [[400, { Connection: 'close' }]])
  assert.equal(conn.transport.read.length, 0, 'none of it read')
  const ws = closingConnection('websocket')
  ws.close()
  send(ws.transport, PACKETS_PER_SECOND)
  assert.equal(ws.transport.paused, false)
  send(ws.transport, 1)
  assert.equal(ws.transport.paused, true)
  assert.equal(ws.transport.read.length, 0, 'passed on to engine.io: none (it drops them)')
})

test("a session that never connected closes without waiting (discard); one that connected closes as before", () => {
  const conn = engineConnection('polling')
  conn.close()
  assert.deepEqual(conn.closedWith, [true])
  const other = engineConnection('polling')
  nameConnection(other, 'acc-2')
  other.close()
  assert.deepEqual(other.closedWith, [false])
})

test("a cut ends a polling close already waiting for its next GET", () => {
  const conn = engineConnection('polling')
  nameConnection(conn, 'acc-3')
  let ended = 0
  conn.transport.shouldClose = () => { ended++ }
  conn.close = () => { conn.readyState = 'closing' }
  send(conn.transport, PACKETS_PER_SECOND + HELD_MOST + 1)
  assert.equal(ended, 1)
  assert.equal(conn.transport.shouldClose, null)
})
