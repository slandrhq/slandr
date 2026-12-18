// 0.10.0 (S63): deleting an account closes every live connection of it and of its bots at once, on every node, and the
// servers hear the bots leave; until then the other tabs and the bots' sockets stayed open and heard everything. From
// the moment an erasure (Delete everything I posted) is asked, the account's bots are stopped: tokens revoked, sockets
// closed, refused over HTTP and at the handshake, not when the job ends.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, connect, emit, joinByInvite, sleep, envVar, BASE, ORIGIN, PASSWORD, REPO } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const P = 'it-del'
await cleanupLeftovers(P)
const users = []
const sockets = []

const asBot = async (token, method, path) => (await fetch(BASE + path, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` } })).status
const connectBot = (token) => new Promise((resolve) => {
  const s = io(BASE, { auth: { token }, extraHeaders: { Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true, timeout: 6000 })
  sockets.push(s)
  s.received = { messages: [] }
  s.on('message:new', (m) => s.received.messages.push(m))
  s.on('connect', () => resolve(s))
  s.on('connect_error', (e) => { s.refused = e.message; resolve(s) })
})
/** An account with two bots in the watcher's server, each bot connected and in the channel. */
async function withBots(tag, W, S) {
  const O = await signUp(P, tag, `Del ${tag}`)
  users.push(O)
  await joinByInvite(W, S.server.id, O)
  const bots = []
  for (let i = 0; i < 2; i++) {
    const made = (await http(O.cookie, 'POST', '/api/bots', { name: `Del ${tag} Bot ${i}` })).json
    await http(O.cookie, 'PATCH', `/api/bots/${made.bot.id}`, { public: true })
    await http(W.cookie, 'POST', `/api/servers/${S.server.id}/bots`, { botId: made.bot.id })
    const s = await connectBot(made.token)
    await emit(s, 'channel:join', { channelId: S.defaultChannelId })
    bots.push({ id: made.bot.id, token: made.token, socket: s })
  }
  return { O, bots }
}
const tracked = (s) => { s.gone = null; s.on('disconnect', () => { s.gone ??= Date.now() }); return s }

try {
  const W = await signUp(P, 'watcher', 'Del Watcher')
  users.push(W)
  const S = (await http(W.cookie, 'POST', '/api/servers', { name: 'Del Server' })).json
  const ws = await connect(W)
  sockets.push(ws)
  await emit(ws, 'channel:join', { channelId: S.defaultChannelId })
  const left = []
  ws.on('member:left', (e) => left.push(e.userId))

  // Another account's bot in the same server keeps working throughout
  const N = await signUp(P, 'neighbour', 'Del Neighbour')
  users.push(N)
  await joinByInvite(W, S.server.id, N)
  const nBot = (await http(N.cookie, 'POST', '/api/bots', { name: 'Del Neighbour Bot' })).json
  await http(N.cookie, 'PATCH', `/api/bots/${nBot.bot.id}`, { public: true })
  await http(W.cookie, 'POST', `/api/servers/${S.server.id}/bots`, { botId: nBot.bot.id })
  const nSocket = await connectBot(nBot.token)
  await emit(nSocket, 'channel:join', { channelId: S.defaultChannelId })

  // ------------------------------------------------------------ Delete account: three tabs and two bots
  const { O, bots } = await withBots('owner', W, S)
  const tabs = []
  for (let i = 0; i < 3; i++) {
    const t = await connect(i === 0 ? O : { ...O, cookie: (await signIn(O.email)).cookie })
    sockets.push(t)
    await emit(t, 'channel:join', { channelId: S.defaultChannelId })
    tabs.push(tracked(t))
  }
  for (const b of bots) tracked(b.socket)
  const all = [...tabs, ...bots.map((b) => b.socket)]
  check('three tabs and two bots connected', 5, all.filter((s) => s.connected).length)
  const deleted = await http(O.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })
  const at = Date.now()
  O.id = null
  check('Delete account: 200', 200, deleted.status)
  await sleep(1000)
  const closedIn = all.map((s) => (s.gone ? s.gone - at : null))
  console.log(`  after Delete account, closed (ms after the 200): ${JSON.stringify(closedIn)}`)
  check('all five connections closed within a second', 5, closedIn.filter((ms) => ms !== null && ms <= 1000).length)
  await emit(ws, 'message:send', { nonce: crypto.randomUUID(), channelId: S.defaultChannelId, content: 'Del after the delete' })
  await sleep(500)
  check('none of them hears the next message', 0, all.filter((s) => s.received.messages.some((m) => m.content === 'Del after the delete')).length)
  check('another account\'s bot hears it', true, nSocket.received.messages.some((m) => m.content === 'Del after the delete'))
  check('the server hears both bots leave', [true, true], bots.map((b) => left.includes(b.id)))

  // ------------------------------------------------------------ the connections close first, not after the files go
  // (fix round 1): with removing the account's files made slow (3 s, STORAGE_TEST_ENDPOINTS' stand-in), its tabs close
  // as the rows go, while the answer waits for the files
  const SLOW = 'slandr:test:storage-slow-remove'
  const S2 = await signUp(P, 'slow', 'Del Slow Disk')
  users.push(S2)
  await joinByInvite(W, S.server.id, S2)
  const slowTabs = [tracked(await connect(S2)), tracked(await connect({ ...S2, cookie: (await signIn(S2.email)).cookie }))]
  sockets.push(...slowTabs)
  await redis.set(SLOW, '3000', 'EX', 60)
  const t0 = Date.now()
  const slowDelete = await http(S2.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })
  const answeredIn = Date.now() - t0
  await redis.del(SLOW)
  S2.id = null
  const slowClosed = slowTabs.map((s) => (s.gone ? s.gone - t0 : null))
  console.log(`  with the files' removal taking 3 s: answered in ${answeredIn} ms; the tabs closed at ${JSON.stringify(slowClosed)} ms`)
  check('a slow disk: the answer waits for the files (3 s)', [200, true], [slowDelete.status, answeredIn >= 3000])
  check('…but both tabs closed within a second of asking', 2, slowClosed.filter((ms) => ms !== null && ms < 1000).length)

  // ------------------------------------------------------------ Delete everything I posted: the bots stop at once
  // The erasure lane held by another job here, so the account and its bots stay while the bots are tried
  const [hold] = await query(`insert into instance_jobs (lane, runner, kind, status, payload, heartbeat_at, started_at) values ('erasure', 'server', 'erase', 'running', '{}'::jsonb, now(), now()) returning id`)
  let E
  try {
    const made = await withBots('eraser', W, S)
    E = made.O
    for (const b of made.bots) tracked(b.socket)
    check('before: each bot is answered over HTTP', [200, 200], await Promise.all(made.bots.map((b) => asBot(b.token, 'GET', '/api/users/me'))))
    const asked = await http(E.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD })
    const askedAt = Date.now()
    check('the erasure is asked (202), waiting its turn', [202, true], [asked.status, asked.json?.waiting])
    const statuses = await Promise.all(made.bots.map((b) => asBot(b.token, 'GET', '/api/users/me')))
    console.log(`  from the 202: bots over HTTP ${JSON.stringify(statuses)}`)
    check('from the 202, each bot is 401 over HTTP', [401, 401], statuses)
    await sleep(300)
    check('…their sockets closed', [true, true], made.bots.map((b) => b.socket.gone !== null && b.socket.gone - askedAt < 1000))
    const again = await connectBot(made.bots[0].token)
    check('…a new handshake is refused', [false, true], [again.connected, !!again.refused])
    check('…and their tokens revoked', 2, (await query(`select count(*)::int as n from bot_tokens where bot_id = any($1) and revoked_at is not null`, [made.bots.map((b) => b.id)]))[0].n)
    check('…while the account and its bots are still there (the job hasn\'t run)', 3, (await query(`select count(*)::int as n from "user" where id = any($1)`, [[E.id, ...made.bots.map((b) => b.id)]]))[0].n)
    check('another account\'s bot still works', 200, await asBot(nBot.token, 'GET', '/api/users/me'))
  } finally {
    await query(`delete from instance_jobs where id = $1`, [hold.id])
  }
  // The erasure goes on when the lane is free (within a minute): waited for, so it leaves nothing behind
  if (E) {
    for (let i = 0; i < 90 && (await query(`select 1 from "user" where id = $1`, [E.id])).length; i++) await sleep(1000)
    check('the erasure finished once the lane was free', 0, (await query(`select count(*)::int as n from "user" where id = $1`, [E.id]))[0].n)
    E.id = null
  }
} finally {
  for (const s of sockets) s.close()
  await redis.del('slandr:test:storage-slow-remove')
  redis.disconnect()
  await sleep(200)
  for (const u of users) {
    if (!u.id) continue
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    for (const b of (await http(u.cookie, 'GET', '/api/bots/mine')).json?.bots ?? []) await http(u.cookie, 'DELETE', `/api/bots/${b.id}`)
    await deleteAccount(u)
  }
}
await finish()
