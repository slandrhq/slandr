// A bot comes back by itself after the server restarts (0.9.21). Stopping closes each connection's transport (not "io
// server disconnect", after which socket.io-client never reconnects), and refuses new connections at the engine while
// it drains, which a client retries. The bot's socket here is the repo's socket.io-client with a bot's options
// (websocket only, reconnection on, at most 10 s between tries, its token in auth); nothing reconnects it but the
// library. It restarts the API under test (as saving a sign-in provider does), which comes back by itself in its
// restart loop (CI: --restart unless-stopped), so it runs alone.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep, envVar, BASE, REPO, RESTART_CHANNEL } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/server/package.json`)('socket.io-client')
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))

const P = 'it-botback'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Ona Owner')
let bot = null, server = null, botId = null
const up = async () => { try { return (await fetch(`${BASE}/health`)).ok } catch { return false } }
const until = async (fn, ms, every = 250) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(every) } return false }

try {
  server = (await http(O.cookie, 'POST', '/api/servers', { name: 'Bot comes back' })).json
  const made = (await http(O.cookie, 'POST', '/api/bots', { name: 'Boomerang' })).json
  botId = made.bot.id
  check('the bot is added to the server', 201, (await http(O.cookie, 'POST', `/api/servers/${server.server.id}/bots`, { botId })).status)

  // As a bot connects: its token, websocket only, the library reconnecting by itself
  bot = io(BASE, { auth: { token: made.token }, transports: ['websocket'], reconnection: true, reconnectionDelayMax: 10_000 })
  const seen = []
  bot.on('connect', () => seen.push('connect'))
  bot.on('disconnect', (reason) => seen.push(`disconnect:${reason}`))
  bot.on('connect_error', (err) => seen.push(`connect_error:${err.message}:${bot.active ? 'retrying' : 'given up'}`))
  check('the bot connects', true, await until(() => bot.connected, 10_000))

  // The restart (what saving a sign-in provider asks for)
  await redis.publish(RESTART_CHANNEL, 'the bot-reconnect suite')
  check('the server goes down', true, await until(async () => !(await up()), 20_000))
  check('…and comes back (its restart loop)', true, await until(up, 90_000, 500))
  check('the bot was let go by its transport closing, not told to stay away', true, seen.includes('disconnect:transport close'))
  check('…anything it was refused on the way it kept retrying', [], seen.filter((s) => s.endsWith(':given up')))
  check('…and it is connected again by itself', true, await until(() => bot.connected, 30_000))

  // It hears the server again: it joins the channel, and a message there reaches it
  const joined = await bot.timeout(10_000).emitWithAck('channel:join', { channelId: server.defaultChannelId }).catch((err) => ({ success: false, error: String(err) }))
  const heard = new Promise((resolve) => { bot.on('message:new', (m) => { if (m.content === 'are you back?') resolve(true) }); setTimeout(() => resolve(false), 8000) })
  const os = await connect(O)
  await emit(os, 'message:send', { channelId: server.defaultChannelId, content: 'are you back?', nonce: crypto.randomUUID() })
  check('…and hears its channel again', [true, true], [joined?.success, await heard])
  os.disconnect()
} catch (err) {
  check('the suite ran to the end', null, String(err))
} finally {
  bot?.close()
  await until(up, 90_000, 500)
  if (server?.server?.id) await http(O.cookie, 'DELETE', `/api/servers/${server.server.id}`)
  if (botId) await http(O.cookie, 'DELETE', `/api/bots/${botId}`)
  await deleteAccount(O)
  redis.disconnect()
}
await finish()
