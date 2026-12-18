// A TCP proxy between a server under test and one of its stores (Redis or Postgres), for the resilience suites
// (0.10.0, F7): it passes bytes through until told to go down (nothing listens: a store that's stopped), pause (the
// connections stay open and nothing moves: a store that stalls), delay (each chunk held for a while: a slow one) or
// cut (slice 2: the route to it carries nothing, and the connections open across the cut never carry anything again).
import net from 'node:net'

/**
 * Start a proxy to `target` ({ host, port }) on 127.0.0.1 (`port` 0 picks a free one).
 * Returns { port, down(), up(), pause(), resume(), delay(ms), cut(), mend(), close(), stats }.
 */
export async function startProxy(target, { port = 0 } = {}) {
  const pairs = new Set()
  const stats = { connections: 0, refusedWhileDown: 0 }
  let paused = false
  let cutting = false
  let delayMs = 0
  let listening = false

  const forward = (from, to) => {
    // A delay is latency, not a narrower pipe: each chunk passed on `delayMs` after it came, the rest still read
    // meanwhile; never before one that came earlier (so a delay ended or shortened keeps the order)
    const queue = [] // { at, chunk }, in the order they came
    let timer = null
    const flush = () => {
      timer = null
      while (queue.length && queue[0].at <= Date.now()) { const { chunk } = queue.shift(); if (!to.destroyed) to.write(chunk) }
      if (queue.length) timer = setTimeout(flush, queue[0].at - Date.now())
    }
    from.on('data', (chunk) => {
      if (!delayMs && !queue.length) { if (!to.destroyed) to.write(chunk); return }
      queue.push({ at: Math.max(Date.now() + delayMs, queue.at(-1)?.at ?? 0), chunk })
      if (!timer) timer = setTimeout(flush, queue[0].at - Date.now())
    })
  }

  const server = net.createServer((client) => {
    stats.connections++
    // Across a cut nothing reaches the store, and nothing comes back: held, never passed on, until the other side gives up
    if (cutting) {
      const pair = { client, upstream: null, dead: true }
      pairs.add(pair)
      client.pause()
      client.on('error', () => {}).on('close', () => pairs.delete(pair))
      return
    }
    const upstream = net.connect(target.port, target.host)
    const pair = { client, upstream }
    pairs.add(pair)
    const end = () => { pairs.delete(pair); client.destroy(); upstream.destroy() }
    client.on('error', end).on('close', end)
    upstream.on('error', end).on('close', end)
    forward(client, upstream)
    forward(upstream, client)
    if (paused) { client.pause(); upstream.pause() }
  })

  const listen = () => new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      port = server.address().port
      listening = true
      resolve()
    })
  })
  await listen()

  return {
    get port() { return port },
    stats,
    /** The store is stopped: every open connection is cut and nothing listens, so a new one is refused */
    async down() {
      if (listening) {
        listening = false
        await new Promise((resolve) => { server.close(() => resolve()); for (const { client, upstream } of pairs) { client.destroy(); upstream?.destroy() } })
      }
      pairs.clear()
    },
    /** The store is back, on the same port */
    async up() { if (!listening) await listen() },
    /** Every connection, open and new, stops moving (a store that stalls without closing anything) */
    pause() { paused = true; for (const { client, upstream } of pairs) { client.pause(); upstream?.pause() } },
    resume() { paused = false; for (const { client, upstream, dead } of pairs) if (!dead) { client.resume(); upstream.resume() } },
    /**
     * The route is cut (no RST, no FIN: a cable pulled, a firewall dropping): every open connection stops moving for
     * good, and a new one is taken but goes nowhere. Only the server's own timeouts can tell
     */
    cut() {
      cutting = true
      for (const pair of pairs) { pair.dead = true; pair.client.pause(); pair.upstream?.pause() }
    },
    /** The route carries again: new connections reach the store; the ones open across the cut stay dead */
    mend() { cutting = false },
    /** Each chunk, either way, passed on `ms` after it came (0 to stop): a store `2 × ms` away */
    delay(ms) { delayMs = ms },
    async close() { await this.down() },
  }
}

/** A port nothing listens on just now */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}
