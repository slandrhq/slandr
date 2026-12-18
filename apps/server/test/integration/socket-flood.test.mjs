// What one live connection may send (0.10.2): the packet shapes of the connect flood, in small counts. Four connections
// with no account that sent Socket.IO's CONNECT over and over ran the server out of memory in under 20 s; each CONNECT
// started a namespace connection and its sign-in check before any was answered. Now a second CONNECT before the first is
// answered, or a fourth in all, closes the connection before anything starts for it (lib/socketParser.ts); one sending
// more than 200 packets a second is slowed at the engine (what it sent waits, and nothing more is read), and closed when
// it gets 1,000 ahead or stays over it 10 seconds running, an upgrade's probes counted the same; and handshakes from one
// address and its IPv6 /48 are counted before the engine connection exists, and released at the connect timeout
// (lib/socketGuard.ts). Those run only with the named limits on (CI: the production-mode job). The unit half is
// test/unit/socket-flood.test.mjs (the counts themselves, the waits, and the queue of what waits to go out).
import { createRequire } from 'node:module'
import { check, finish, signUp, cleanupLeftovers, deleteAccount, connect, emit, http, sleep, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const fromClient = createRequire(`${REPO}/apps/client/package.json`)
const WebSocket = createRequire(createRequire(fromClient.resolve('socket.io-client')).resolve('engine.io-client'))('ws')
const WS_URL = `${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`

/** A raw WebSocket to the engine, as the flood used: what it hears, and when it's closed */
function raw({ cookie, read = true } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL, { headers: { Origin: ORIGIN, ...(cookie && { Cookie: cookie }) } })
    ws.heard = []
    ws.closedAt = null
    ws.on('message', (data) => ws.heard.push(String(data)))
    ws.on('close', (code) => { ws.closedAt = Date.now(); ws.code = code })
    ws.on('error', () => {})
    ws.on('open', () => {
      if (!read) ws.pause()
      resolve(ws)
    })
    setTimeout(() => reject(new Error('no WebSocket')), 5000)
  })
}
const until = async (test, ms = 3000) => {
  const end = Date.now() + ms
  while (!test() && Date.now() < end) await sleep(20)
  return test()
}
const connectErrors = (ws) => ws.heard.filter((p) => p.startsWith('44')).length
const health = async () => (await fetch(`${BASE}/health`)).status

const P = 'it-sf'
await cleanupLeftovers(P)
const A = await signUp(P, 'a')

// --- CONNECTs with no account
{
  // Five at once, as the flood sent them: a refusal with no account can be answered before the next is read (nothing to
  // look up), so the connection closes at the second or at the fourth, never later
  const ws = await raw()
  for (let i = 0; i < 5; i++) ws.send('40')
  check('five CONNECTs at once close the connection', true, await until(() => ws.closedAt !== null))
  check('…having answered three at most', true, connectErrors(ws) <= 3)
}
{
  // Signed in, the sign-in check reads the database, so the second arrives while the first is being answered: closed
  // there, and the first never connects
  const ws = await raw({ cookie: A.cookie })
  ws.send('40')
  ws.send('40')
  check('a second CONNECT while the first is being answered closes the connection', true, await until(() => ws.closedAt !== null))
  check('…and neither connects', [], ws.heard.filter((p) => p.startsWith('40')))
}
{
  // One at a time, each answered (refused: no account): three in all, then the connection closes
  const ws = await raw()
  for (let i = 1; i <= 3; i++) {
    ws.send('40')
    await until(() => connectErrors(ws) >= i)
  }
  check('three CONNECTs answered one at a time', [3, null], [connectErrors(ws), ws.closedAt])
  ws.send('40')
  check('a fourth closes the connection', true, await until(() => ws.closedAt !== null))
  check('…unanswered', 3, connectErrors(ws))
}
{
  // The flood itself, from a connection that never reads: closed, its TCP connection cut within the close's wait (2 s;
  // ws's 30 s until 0.10.2), however many it sent meanwhile
  const ws = await raw({ read: false })
  const start = Date.now()
  let sent = 0
  const go = () => { if (ws.readyState !== 1) return; ws.send('40', () => { sent++; setImmediate(go) }) }
  go()
  check('a CONNECT flood that never reads is cut within 4 s', true, await until(() => ws.closedAt !== null, 6000) && ws.closedAt - start < 4000)
  check('…and sent many', true, sent > 100)
  check('the server is up', 200, await health())
}
{
  // A CONNECT to a namespace Slandr doesn't have is refused as before, and counts as one
  const ws = await raw()
  ws.send('40/nope,')
  await until(() => connectErrors(ws) >= 1)
  check('a namespace Slandr has not is refused', true, ws.heard.some((p) => p.startsWith('44/nope,') && p.includes('Invalid namespace')))
  ws.send('40/nope,')
  check('…and asking again closes the connection', true, await until(() => ws.closedAt !== null))
}
{
  // A huge sign-in in the CONNECT (64 kB is the most a packet may be): answered once, as any refused CONNECT
  const ws = await raw()
  ws.send(`40{"token":"${'a'.repeat(60_000)}"}`)
  check('a CONNECT with a 60 kB sign-in is refused', true, await until(() => connectErrors(ws) >= 1))
  for (let i = 0; i < 3; i++) ws.send(`40{"token":"${'a'.repeat(60_000)}"}`)
  check('…and a flood of them closes the connection', true, await until(() => ws.closedAt !== null))
}
// --- other packets before a CONNECT (Socket.IO closed these already: kept here so it stays so)
for (const [name, packet] of [['an event', '42["x"]'], ['a DISCONNECT', '41'], ['an ack', '430[]']]) {
  const ws = await raw()
  ws.send(packet)
  check(`${name} before any CONNECT closes the connection`, true, await until(() => ws.closedAt !== null))
}
{
  // A binary event's header, then its attachment: closed once it's whole (at most 10 attachments: socket.io-parser)
  const ws = await raw()
  ws.send('451-["x",{"_placeholder":true,"num":0}]')
  ws.send(Buffer.alloc(1000))
  check('a binary event before any CONNECT closes the connection', true, await until(() => ws.closedAt !== null))
  const many = await raw()
  many.send('4511-["x"]')
  check('…and one claiming 11 attachments, at once', true, await until(() => many.closedAt !== null))
}

// --- packets per second, at the engine
{
  const ws = await raw()
  for (let i = 0; i < 150; i++) ws.send('6')
  await sleep(300)
  check('150 packets in a second keep a connection open', null, ws.closedAt)
  ws.terminate()
  // Past the rate, what's sent waits: 250 at once are read within about a quarter of a second, and the connection stays
  const slowed = await raw()
  for (let i = 0; i < 250; i++) slowed.send('3')
  await sleep(600)
  check('250 packets at once are slowed, not closed', null, slowed.closedAt)
  slowed.send('40')
  check('…and what came after them is read', true, await until(() => connectErrors(slowed) >= 1 || slowed.heard.some((p) => p.startsWith('40'))))
  slowed.terminate()
}

// --- the upgrade's probes (polling, then a WebSocket on its session, probing): counted in the same rate
const handshake = async (headers = {}) => {
  const hand = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: ORIGIN, ...headers } })
  return { status: hand.status, sid: hand.status === 200 ? JSON.parse((await hand.text()).slice(1)).sid : null }
}
const probing = (sid) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket&sid=${sid}`, { headers: { Origin: ORIGIN } })
  ws.pongs = 0
  ws.closedAt = null
  ws.on('message', (data) => { if (String(data) === '3probe') ws.pongs++ })
  ws.on('close', (code) => { ws.closedAt = Date.now(); ws.code = code })
  ws.on('error', () => {})
  ws.on('open', () => resolve(ws))
  setTimeout(() => reject(new Error('no WebSocket')), 5000)
})
{
  const { sid } = await handshake()
  const ws = await probing(sid)
  for (let i = 0; i < 250; i++) ws.send('2probe')
  await until(() => ws.pongs >= 250, 2000)
  check('250 probes at once are all answered, slowed, not closed', [250, null], [ws.pongs, ws.closedAt])
  ws.terminate()
  const second = await handshake()
  const flood = await probing(second.sid)
  for (let i = 0; i < 1500; i++) flood.send('2probe')
  await sleep(1000)
  // (200 at once, then 200 a second: the rest wait, unread)
  check('1,500 probes at once are answered at the rate', true, flood.pongs >= 250 && flood.pongs <= 500)
  check('…slowed, not closed', null, flood.closedAt)
  flood.terminate()
}

// --- signed in
{
  const made = await http(A.cookie, 'POST', '/api/servers', { name: 'Flood' })
  const G = made.json.defaultChannelId
  const s = await connect(A)
  check('joins its channel', { success: true }, await emit(s, 'channel:join', { channelId: G }))
  // An ordinary burst: what the app sends, far under the count
  for (let i = 0; i < 50; i++) s.emit('typing:start', { channelId: G })
  await sleep(500)
  check('a burst of 50 events keeps the connection', true, s.connected)
  check('…and it still answers', { success: true }, await emit(s, 'channel:join', { channelId: G }))
  // A bot catching up: 400 joins sent at once wait their turn, and every one is answered (0.10.2's first cut closed this)
  const reasons = []
  s.on('disconnect', (reason) => reasons.push(reason))
  const start = Date.now()
  const joins = await Promise.all(Array.from({ length: 400 }, () => s.timeout(10_000).emitWithAck('channel:join', { channelId: G }).catch(() => null)))
  const took = Date.now() - start
  check('400 events at once are all answered', 400, joins.filter((r) => r && typeof r === 'object').length)
  check('…slowed to the rate (over a second), not closed', [true, []], [took >= 900, reasons])
  // A flood that goes on, 400 a second: read at the rate for 10 seconds, then cut, as a dropped transport (the app
  // comes back by itself). (After a rest: what came before is forgotten a second after it was read.)
  await sleep(2000)
  const floodStart = Date.now()
  const pour = setInterval(() => { if (s.connected) for (let i = 0; i < 10; i++) s.emit('typing:start', { channelId: G }) }, 25)
  await until(() => reasons.length > 0, 15_000)
  clearInterval(pour)
  const lasted = Date.now() - floodStart
  check('a signed-in flood of 400 events a second is cut after 10 seconds of it (within 13)', true, reasons.length > 0 && lasted >= 10_000 && lasted <= 13_000)
  console.log(`  (cut after ${lasted} ms)`)
  check('…as a dropped transport', ['transport close'], reasons)
  s.close()
  // …and the same account connects again at once, as the app would
  const again = await connect(A)
  check('the account connects again', true, again.connected)
  check('…and is answered', true, typeof (await emit(again, 'channel:join', { channelId: G })) === 'object')
  again.close()
  // A connection on polling (the app's fallback) is counted the same: a POST of 250 packets is answered once they're
  // read (about a quarter of a second past the rate), and the session stays
  const { sid } = await handshake()
  const postStart = Date.now()
  const post = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: Array(250).fill('6').join('\x1e') })
  check('a polling session takes a POST of 250 packets, answered once read', [200, true], [post.status, Date.now() - postStart >= 150])
  const after = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, { headers: { Origin: ORIGIN } })
  check('…and is there after it', 200, after.status)
  const big = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: Array(1500).fill('6').join('\x1e') })
  void big
  const gone = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, { headers: { Origin: ORIGIN } })
  check('…and one of 1,500 closes it', 400, gone.status)
  // A connected polling session closed with something still to send (a join's answer, never fetched) stayed closing
  // until engine.io's ping timeout, 45 s, and every POST meanwhile was read in full (round 3: 500 million packets in
  // 44.6 s). Now a POST to it is refused unread, and the close is made by 2 s
  {
    const headers = { Origin: ORIGIN, Cookie: A.cookie, 'Content-Type': 'text/plain;charset=UTF-8' }
    const { sid: own } = await handshake({ Cookie: A.cookie })
    const q = `${BASE}/socket.io/?EIO=4&transport=polling&sid=${own}`
    await fetch(q, { method: 'POST', headers, body: '40' })
    const connected = (await (await fetch(q, { headers })).text()).includes('40{')
    await fetch(q, { method: 'POST', headers, body: `421["channel:join",{"channelId":"${G}"}]` })
    await sleep(300)
    // (a CONNECT while connected: Socket.IO closes it, waiting for the join's answer to go)
    await fetch(q, { method: 'POST', headers, body: '40\x1e40' })
    await sleep(100)
    const closing = await fetch(q, { method: 'POST', headers, body: Array(1000).fill('3').join('\x1e') })
    await sleep(2500)
    const later = await fetch(q, { headers })
    check('a connected session closing with an answer unfetched: a POST to it refused unread, and the session gone by 2.5 s', [true, 400, 400], [connected, closing.status, later.status])
  }
  await http(A.cookie, 'DELETE', `/api/servers/${made.json.server.id}`)
}

// --- handshakes from one address (with the per-address limits on: RATE_LIMITS=on, or production)
{
  // From an address of its own (TRUST_PROXY believes the suites' 127.0.0.1), so no other suite shares its count
  const from = { 'X-Forwarded-For': `10.123.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }
  const statuses = []
  for (let i = 0; i < 300; i++) statuses.push((await handshake(from)).status)
  const ok = statuses.filter((c) => c === 200).length
  // (skipped with the limits off, but never where they must be on: a production-mode server, or RATE_LIMITS=on)
  const limitsOn = process.env.PRODUCTION_MODE === 'on' || envVar('RATE_LIMITS') === 'on'
  if (ok === 300 && !limitsOn) console.log('  (handshakes from one address: limits off here, skipped)')
  else {
    // 240 a minute by default (twice SOCKET_CONNECTS_PER_MINUTE), and 120 waiting to connect at once: these never connect
    check('handshakes from one address past its count are refused', true, ok >= 100 && ok <= 245)
    check('…with 403, before any session is made', true, statuses.slice(ok).every((c) => c === 403))
    check('…another address is not', 200, (await handshake({ 'X-Forwarded-For': '10.124.0.1' })).status)
    // An IPv6 /48 counts too (round 2), at twice a /64's: 120 waiting from each of two of its /64s fill it, and its other
    // /64s are refused (before, each of its 65,536 /64s started again, and one /48 ran the server out of memory)
    const block = `2001:db8:${(0x1000 + Math.floor(Math.random() * 0xe000)).toString(16)}`
    const from64 = async (n, sub) => { const got = []; for (let i = 0; i < n; i++) got.push((await handshake({ 'X-Forwarded-For': `${block}:${sub}::1` })).status); return got }
    const [one, two, three] = [await from64(120, 1), await from64(120, 2), await from64(10, 3)]
    check("an IPv6 /48's /64s: 120 waiting from each of two, then its third /64 refused", [120, 120, 0, true], [one.filter((c) => c === 200).length, two.filter((c) => c === 200).length, three.filter((c) => c === 200).length, three.every((c) => c === 403)])
    check('…another /48 is not', 200, (await handshake({ 'X-Forwarded-For': `2001:db9:${block.slice(9)}:1::1` })).status)
    // A session that never connects stops waiting at the connect timeout, 10 s (round 2: about 40, waiting for a GET)
    const other = { 'X-Forwarded-For': `10.125.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }
    const waited = []
    for (let i = 0; i < 125; i++) waited.push((await handshake(other)).status)
    await sleep(11_500)
    const back = []
    for (let i = 0; i < 100; i++) back.push((await handshake(other)).status)
    check('sessions that never connect stop waiting by 11.5 s: 100 more let in from the address', [120, 100], [waited.filter((c) => c === 200).length, back.filter((c) => c === 200).length])
  }
}
check('the server is up at the end', 200, await health())

await deleteAccount(A)
await finish()
