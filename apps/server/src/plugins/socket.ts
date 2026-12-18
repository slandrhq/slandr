import fp from 'fastify-plugin'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'
import type Redis from 'ioredis'
import { config } from '../config.js'
import { redisClient } from '../lib/redisClient.js'
import { beginStopping, drained, isStopping } from '../lib/draining.js'
import { socketParser } from '../lib/socketParser.js'
import { Handshakes, WsEngine, guardConnection, nameConnection, sayCuts, type Ticket } from '../lib/socketGuard.js'
import { addressKey, namedLimitsOn } from '../lib/rateLimit.js'
import { proxies } from '../lib/trustProxy.js'
import { foreignHandshake } from '../lib/origin.js'
import { duplicatedAuthCookies, expireCopies } from '../lib/sessionCookies.js'

declare module 'fastify' {
  interface FastifyInstance {
    io: Server
  }
}

/**
 * A handshake that waits for room while this server holds WAITING_MOST sessions that haven't connected, its address
 * among them, or WAITING_CEILING from any (lib/socketGuard.ts): 503 and
 * Retry-After, written here, as engine.io's own refusals are only 400 or 403. Its callback is never called, so engine.io
 * does nothing more for it. A polling request carries its answer (engine.io's `req.res`); a WebSocket's is its socket.
 */
function busy(request: IncomingMessage) {
  const res = (request as IncomingMessage & { res?: ServerResponse }).res
  if (res && !res.headersSent) {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '10' })
    res.end(JSON.stringify({ code: 503, message: 'Too many connections starting' }))
    return
  }
  const socket = request.socket
  socket.on('error', () => {})
  if (socket.writable) socket.write('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 10\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  socket.destroy()
}

const socketPlugin: FastifyPluginAsync = async (fastify) => {
  // Handshakes from one address (0.10.2, lib/socketGuard.ts), with the per-address limits on (a named limit's switch,
  // lib/rateLimit.ts: always in production). Each live connection is one handshake and one CONNECT, which
  // SOCKET_CONNECTS_PER_MINUTE counts; twice as many handshakes leave room for a retry each, and as many waiting at once
  // as connect in a minute (a person's waits for milliseconds), an IPv6 /48 twice both. A campus that raises it raises
  // these with it. The sessions waiting in all (WAITING_MOST, from this process's heap) are counted whatever the limits
  // say, by address too: past it, an address with none waiting is still let in (up to WAITING_CEILING).
  const handshakes = new Handshakes(2 * config.SOCKET_CONNECTS_PER_MINUTE, config.SOCKET_CONNECTS_PER_MINUTE)
  fastify.log.info(`Live connections: at most ${handshakes.waitingMost} sessions here may wait to connect (a quarter of this process's heap, or of --max-old-space-size), and ${handshakes.ceiling} from addresses with none waiting`)
  const handshakeFrom = new WeakMap<object, Ticket>()
  // While stopping (0.9.21): no new connection is let in behind the drain below (its leaving would write after Redis
  // closed). Refused at the engine, before any socket exists, so a client hears a failed connection and retries by
  // itself, as it does when the server isn't there at all; a refusal in a middleware would be final for socket.io-client
  // (`connect_error` with the socket no longer active), and a bot would never come back.
  // A connection already past the handshake but still in the sign-in check as the stop begins isn't refused here;
  // socket/index.ts's last middleware closes its transport instead.
  const io = new Server(fastify.server, {
    // A handshake sent with someone's cookie from another site or address (0.10.0, S19; lib/origin.ts) is refused here
    // too, for both transports, before any socket exists. A bot's or demo account's token in the handshake's auth can't
    // be seen yet: Node clients send no cookie, so they pass, and socket/index.ts's first check says the same with the
    // token in view.
    allowRequest: (request, callback) => {
      if (isStopping()) return callback('Slandr is restarting', false)
      if (foreignHandshake(request.headers)) return callback('Foreign origin', false)
      // A sign-in cookie sent twice (0.10.0, S62; lib/sessionCookies.ts) is let through the engine (nothing here reads it)
      // and refused by socket/index.ts's first check, whose refusal the app can read and say (K1): refused here, it heard
      // only that the connection failed, and tried again by itself, quietly, for as long as the page was open
      // Too many from one address (0.10.2), with the per-address limits on: refused before the engine connection exists.
      // The app hears a failed connection and asks again by itself, later each time, as when the server isn't there.
      // And too many sessions here that haven't connected, from every address: answered 503 with Retry-After, unless
      // this address has none waiting (round 3)
      const peer = request.socket.remoteAddress ?? ''
      const forwarded = request.headers['x-forwarded-for']
      void proxies().ensure(peer, forwarded).catch(() => {}).then(() => {
        const taken = handshakes.take(addressKey(proxies().clientOf(peer, forwarded)), namedLimitsOn)
        if (taken === 'busy') return busy(request)
        if (taken === 'refused') return callback('Too many requests', false)
        handshakeFrom.set(request, taken)
        // (engine.io makes the connection within this turn, or not at all.) Scheduled before the callback, so a throw in
        // it can't keep the ticket counted for good (round 4, N2)
        setImmediate(() => handshakes.release(taken))
        callback(null, true)
      })
    },
    cors: { origin: config.CLIENT_URL, credentials: true },
    // The largest events the app sends are messages: a plain one of 4,000 characters with ten pictures' alt texts of
    // 1,000 (about 43 kB as UTF-8, three bytes a character), or an encrypted one's 34,000 characters of ciphertext
    // (about 35 kB); never both. 64 kB (0.10.0; 256 kB until then) leaves room for either, and bounds what one event
    // can make the server read. A connection that sends more is closed (the app opens another). What's read is read
    // for its width first (lib/socketParser.ts).
    maxHttpBufferSize: 64 * 1024,
    parser: socketParser,
    // A connection that hasn't asked for the namespace within 10 seconds is closed (0.10.0; Socket.IO's default is 45):
    // the sign-in is read only when it asks, so until then it costs a connection here and two in nginx for nothing.
    // The app asks at once.
    connectTimeout: 10_000,
    // A close the other end never answers is cut after 2 seconds (0.10.2; ws's default is 30, reading all the while:
    // lib/socketGuard.ts)
    wsEngine: WsEngine,
    // No connection-state recovery (0.7.6): on reconnecting, the app rejoins
    // its rooms and fetches what it shows (useSocket's ready, the open
    // channel, thread and pages), so Socket.IO needn't keep 2 minutes of
    // missed events for every socket.
  })

  // Every connection's packets in and out, counted from its handshake on, before Socket.IO reads any (0.10.2,
  // lib/socketGuard.ts): one sending far more than the app does is slowed, and closed if it goes on; one not reading
  // what's sent to it is closed
  io.engine.on('connection', (conn: Parameters<typeof guardConnection>[0] & { request: object; on(event: 'close', listener: () => void): unknown }) => {
    guardConnection(conn)
    handshakes.adopt(conn, handshakeFrom.get(conn.request))
  })
  // Connected: no longer waiting, and the log's line can say whose it is
  io.on('connection', (socket) => {
    handshakes.settle(socket.conn)
    nameConnection(socket.conn, socket.data.userId)
  })
  const stopSaying = sayCuts(fastify.log, handshakes)

  // A handshake carrying a sign-in cookie twice (refused by socket/index.ts) gets every copy it can expired with its
  // answer, as a refused request does (app.ts), the copies at /socket.io among them. On the polling requests a browser
  // starts with: a WebSocket's upgrade answer can't carry more than one Set-Cookie line here.
  io.engine.on('headers', (headers: Record<string, string | string[]>, request: { headers: { cookie?: string }; _query?: { transport?: string } }) => {
    if (request._query?.transport === 'websocket') return
    const twice = duplicatedAuthCookies(request.headers.cookie)
    if (twice.length) headers['set-cookie'] = expireCopies(twice, '/socket.io/')
  })

  // Redis away (0.10.0, F7, S45). The adapter (@socket.io/redis-adapter 8.3) publishes each broadcast to the other nodes
  // without waiting for the answer, then delivers it to this node's own connections itself: `broadcast` and
  // `broadcastWithAck` call `pubClient.publish` and go on, and so does every request and response between nodes
  // (fetchSockets, socketsJoin and socketsLeave, disconnectSockets, serverSideEmit). With nothing catching those
  // promises, each failed publish while Redis was away was a promise failing with nothing to catch it (a line of K1's
  // handler each; before K1, the process exiting).
  // - The publishing client keeps no queue while Redis is away: a broadcast it can't publish fails at once and is lost
  //   for the other nodes (as any lost message; the app fetches again as it reconnects), rather than waiting in memory
  //   and going out late, or failing after ioredis's tries ran out (about 12 s, then every 40 s or so).
  // - Every publish is caught here, and said in the log at most once a minute while they fail, with how many.
  // - The adapter's other use of Redis, counting the nodes (PUBSUB NUMSUB, before fetchSockets, allRooms and
  //   serverSideEmitWithAck), goes back to whoever asked, and fails at once too while Redis is away.
  // Both with every connection's timeouts (lib/redisClient.ts): a subscription asked of a Redis that stalls fails in 2 s
  // too, and is asked again below
  const pubClient = redisClient('Redis (broadcasts out)', { enableOfflineQueue: false })
  const subClient = redisClient('Redis (broadcasts in)')
  catchPublishes(pubClient, fastify.log)
  resubscribeOnFailure(subClient, fastify.log)
  // The adapter's channels named for this instance (0.9.21): pub/sub ignores the database number, so with the default
  // key ('socket.io') every Slandr on one Redis heard every other's broadcasts.
  io.adapter(createAdapter(pubClient, subClient, { key: `${config.REDIS_PREFIX}socket.io` }))

  fastify.decorate('io', io)
  fastify.log.info('Socket.IO initialized')

  // Stopping (0.9.21): this node's open connections are closed first, as Fastify starts to close, so the HTTP server
  // can stop at all. While one stayed open, the server waited until lib/restart.ts gave up after 10 seconds and exited
  // without running anything's onClose (a plugin's lifecycle.onClose among them). What each one's leaving starts (its
  // presence written down) is waited for here, before onClose closes Redis and the database under it (lib/draining.ts).
  // Each connection's transport is closed, not its socket disconnected by the server: a client hears "transport close",
  // as when a server goes away, and reconnects by itself, a bot on socket.io-client's defaults too. ("io server
  // disconnect", what disconnectSockets() sends, tells socket.io-client never to come back.)
  // A polling connection's transport closes only at its next request (or engine.io's timeout) when it can't be written
  // to just then; its socket is disconnected here as well, so its leaving starts now, inside the drain. That packet
  // can't go out on a closing transport, so the client still hears only its transport closing, and comes back.
  fastify.addHook('preClose', async () => {
    beginStopping()
    for (const socket of io.of('/').sockets.values()) socket.conn.close()
    for (const socket of io.of('/').sockets.values()) if (socket.connected) socket.disconnect(true)
    await drained()
  })

  fastify.addHook('onClose', async () => {
    stopSaying()
    io.close()
    pubClient.disconnect()
    subClient.disconnect()
  })
}

/** How often broadcasts failing to reach the other nodes are said in the log */
const PUBLISH_FAILED_EVERY_MS = 60_000

/** Every publish caught (see above): counted, said at most once a minute, and once when they go through again */
function catchPublishes(client: Redis, log: FastifyBaseLogger) {
  const publish = client.publish.bind(client) as (...args: unknown[]) => Promise<number>
  let failed = 0
  let saidAt = 0
  const caught = (...args: unknown[]): Promise<number> => publish(...args).then(
    (heard) => {
      if (failed) log.info(`Broadcasts reach the other nodes again (${failed} didn't while Redis wasn't answering)`)
      failed = 0
      return heard
    },
    (err: unknown) => {
      failed++
      const now = Date.now()
      if (failed === 1 || now - saidAt >= PUBLISH_FAILED_EVERY_MS) {
        saidAt = now
        log.warn({ err }, `Broadcasts reach only this node's connections: Redis isn't answering (${failed} not sent to the other nodes so far)`)
      }
      return 0
    },
  )
  ;(client as unknown as { publish: typeof caught }).publish = caught
}

/**
 * The adapter's subscriptions, asked for as it's made (its constructor, which doesn't catch them either): one that fails
 * (Redis away just then) is asked for again when Redis next answers. ioredis subscribes again after a reconnect only to
 * what it was subscribed to, so a failed one would never be made, and this node would never hear the others.
 */
function resubscribeOnFailure(client: Redis, log: FastifyBaseLogger) {
  for (const name of ['subscribe', 'psubscribe'] as const) {
    const ask = (client[name] as (...args: unknown[]) => Promise<unknown>).bind(client)
    const surely = (...args: unknown[]): Promise<unknown> => ask(...args).catch((err: unknown) => {
      log.error({ err }, `Redis (broadcasts in): ${name} failed; asking again when Redis answers`)
      client.once('ready', () => void surely(...args))
    })
    ;(client as unknown as Record<string, typeof surely>)[name] = surely
  }
  // Its leaving, as the server stops (io.close(), just before this client is disconnected): an answer that can't come
  // isn't waited for, and isn't a promise failing with nothing to catch it either (three of those at every stop)
  for (const name of ['unsubscribe', 'punsubscribe'] as const) {
    const ask = (client[name] as (...args: unknown[]) => Promise<unknown>).bind(client)
    ;(client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name] = (...args) => ask(...args).catch(() => undefined)
  }
}

export default fp(socketPlugin, { name: 'socket', dependencies: ['redis'] })
