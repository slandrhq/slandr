import { createRequire } from 'node:module'
import v8 from 'node:v8'
import type { FastifyBaseLogger } from 'fastify'

/**
 * What one live connection may cost (0.10.2), counted at the engine (engine.io, under Socket.IO), before Socket.IO
 * decodes a packet or runs anything for it. Each is far past what the app or a bot sends (the app: about a dozen packets
 * in a second at its busiest, measured over six browser suites):
 *  - packets in: read at PACKETS_PER_SECOND at most, with a burst of as many. Past it the connection is slowed, not
 *    closed: what it sent waits, and nothing more is read from it (a WebSocket's socket is paused, so the sender's own
 *    TCP connection backs up; a polling connection's POST isn't answered, and the next can't come before it is) until
 *    the rate allows. A bot catching up on joins, or a phone sending what it kept while it was away, just takes a little
 *    longer. Closed only when it stays slowed for more than SLOWED_SECONDS_MOST seconds running, or gets HELD_MOST
 *    packets (or HELD_BYTES_MOST) ahead of what's read, or sends a POST before the last was answered (a flood). Every live event a person may send is also limited well under this per person
 *    (lib/rateLimit.ts: 20 messages in 10 s, 30 typings…), but only after it's read, and each limit asks Redis: four
 *    signed-in connections sending a message event as fast as they could, never reading the answers, ran the server
 *    out of memory in under 20 s. The upgrade's probes (a polling connection moving to a WebSocket) are counted the same.
 *  - packets waiting to go out: at most QUEUED_BYTES_MOST (or QUEUED_MOST packets). A connection that stops reading
 *    keeps everything sent to it in this server's memory, its answers and every broadcast of its rooms. The app reads as
 *    they come; one this far behind is closed, and the app comes back on a new one and fetches what it shows, as after
 *    any drop (socket/index.ts: nothing missed is replayed).
 *  - a close that isn't answered: a WebSocket closed by the server is cut after CLOSE_WAIT_MS if the other end never
 *    answers the close (ws's default, 30 s, went on reading whatever it sent meanwhile); and any close that waits for
 *    what's queued to go (engine.io's, until its transport drains: on polling, the next GET) is made at once after
 *    CLOSE_WAIT_MS (round 3: one never asking again stayed `closing` for engine.io's 45 s ping timeout, and every POST
 *    meanwhile was read in full, 500 million packets in 44.6 s). While closing, a polling POST is refused unread and a
 *    WebSocket's packets still count in the rate, so past it it isn't read any more.
 *  - handshakes from one address and its IPv6 /48, and the sessions that haven't connected in all (Handshakes, below),
 *    counted before the engine connection exists.
 * The CONNECT packets one connection may send are counted where they're decoded (lib/socketParser.ts).
 */
export const PACKETS_PER_SECOND = 200
export const HELD_MOST = 1_000
export const HELD_BYTES_MOST = 1024 * 1024
export const SLOWED_SECONDS_MOST = 10
export const QUEUED_MOST = 10_000
export const QUEUED_BYTES_MOST = 4 * 1024 * 1024
export const CLOSE_WAIT_MS = 2_000
/** The shortest wait before what's held is read again (a few packets at a time, not one timer a packet) */
const READ_AGAIN_MS = 10

interface Packet { type?: string; data?: unknown }
interface Answer {
  writeHead(...args: unknown[]): unknown
  end(...args: unknown[]): unknown
}
/** An engine transport, as far as it's read here: its packets come in through onPacket (engine.io's Transport) */
interface EngineTransport {
  name?: string
  socket?: { terminate?: () => void; pause?: () => void; resume?: () => void }
  /** engine.io's polling: the close that waits for the next GET (its closeTimeout, 30 s) */
  shouldClose?: (() => void) | null
  onPacket(packet: Packet): void
  onDataRequest?: (req: unknown, res: Answer) => void
}
/** The engine's connection, as far as it's read here */
interface EngineConnection {
  readyState: string
  writeBuffer: unknown[]
  transport?: EngineTransport
  close(discard?: boolean): void
  on(event: string, listener: (arg: never) => void): unknown
}

/** What the log's line counts, a minute at a time */
type Reason = 'slowed' | 'flood' | 'unread' | 'connects' | 'handshakes' | 'busy' | 'past'
interface Tally { count: number; accounts: Set<string>; more: number; anonymous: number }
const tally = (): Tally => ({ count: 0, accounts: new Set(), more: 0, anonymous: 0 })
const tallies: Record<Reason, Tally> = { slowed: tally(), flood: tally(), unread: tally(), connects: tally(), handshakes: tally(), busy: tally(), past: tally() }
/** The accounts a line names for each reason, at most */
const NAMED_MOST = 5
/** Each minute's number: a connection slowed is counted once a minute however often it is */
let minute = 0

/** Whose each connection is, once it's connected (plugins/socket.ts): the log names accounts by id, never addresses */
const accountOf = new WeakMap<object, string>()
/** The engine connections that have connected to a namespace (a close of one that hasn't discards: guardConnection) */
const connectedConns = new WeakSet<object>()
/** It connected (Socket.IO's `connection`), as this account */
export const nameConnection = (conn: object, userId: unknown) => {
  connectedConns.add(conn)
  if (typeof userId === 'string') accountOf.set(conn, userId)
}

/** Counted for the log's line: what happened, and to whose connection (none: before it was signed in) */
export function count(why: Reason, conn?: object) {
  const t = tallies[why]
  t.count++
  const id = conn && accountOf.get(conn)
  if (!id) t.anonymous++
  else if (t.accounts.has(id)) return
  else if (t.accounts.size < NAMED_MOST) t.accounts.add(id)
  else t.more++
}
/** A connection closed elsewhere for what it sent (lib/socketParser.ts: its CONNECTs) */
export const countCut = (why: 'connects') => count(why)

/** The connections already cut: each is cut, and counted, once */
const cutConns = new WeakSet<object>()
/** Closed for what it sent or didn't read: at once (end), and counted */
function cut(conn: EngineConnection, why: 'flood' | 'unread', transports: Iterable<EngineTransport>) {
  if (conn.readyState === 'closed' || cutConns.has(conn)) return
  cutConns.add(conn)
  count(why, conn)
  end(conn, transports)
}
/** Closed at once: a WebSocket's TCP connection ended without waiting for the close to be answered, and the rest dropped */
function end(conn: EngineConnection, transports: Iterable<EngineTransport>) {
  const all = new Set([conn.transport, ...transports])
  // (an upgrade's WebSocket too, while it's being probed)
  for (const t of all) if (t?.name === 'websocket') t.socket?.terminate?.()
  conn.close(true)
  // …and a polling close already waiting for its next GET (a close engine.io began before) ends now
  for (const t of all) {
    const end = t?.shouldClose
    if (typeof end !== 'function') continue
    t!.shouldClose = null
    end()
  }
}

const sizeOf = (data: unknown) =>
  typeof data === 'string' ? data.length : data && typeof (data as { byteLength?: unknown }).byteLength === 'number' ? (data as { byteLength: number }).byteLength : 0

/** Watches one engine connection from its handshake on (plugins/socket.ts: io.engine's `connection`) */
export function guardConnection(conn: EngineConnection) {
  // The rate: a bucket of PACKETS_PER_SECOND, filled again at PACKETS_PER_SECOND a second (so a steady rate under it is
  // never slowed, whatever its rhythm)
  let tokens = PACKETS_PER_SECOND, filledAt = Date.now()
  /** What came past the rate, in order, each with its transport's own reading */
  let held: { read: (packet: Packet) => void; packet: Packet }[] = []
  let heldBytes = 0
  /** Polling POSTs whose answers wait for what they brought to be read */
  let answers: (() => void)[] = []
  const transports = new Set<EngineTransport>()
  let timer: NodeJS.Timeout | null = null
  // (slowed since runFrom, each wait within a second of the last)
  let runFrom = 0, lastSlowed = -Infinity, countedIn = -1
  let queued = 0

  // Until it connects, closing it doesn't wait (0.10.2): a polling session that never connected, closed by Socket.IO's
  // connectTimeout (10 s) or for what it sent, otherwise waited for its next GET, up to engine.io's 30 s more, and was
  // counted as waiting (Handshakes, below) all the while. Once it has, a close waits for what's queued to go, as before,
  // for CLOSE_WAIT_MS at most (round 3), then it's made at once: an app reading what it's sent drains in milliseconds
  const close = conn.close.bind(conn)
  let closing: NodeJS.Timeout | null = null
  conn.close = (discard?: boolean) => {
    const now = discard || !connectedConns.has(conn)
    close(now)
    if (now || closing || conn.readyState === 'closed') return
    closing = setTimeout(() => {
      closing = null
      if (conn.readyState !== 'closed') end(conn, transports)
    }, CLOSE_WAIT_MS)
    closing.unref?.()
  }

  const fill = () => {
    const now = Date.now()
    tokens = Math.min(PACKETS_PER_SECOND, tokens + ((now - filledAt) * PACKETS_PER_SECOND) / 1000)
    filledAt = now
  }
  /** It waited: false once it has been waiting for more than SLOWED_SECONDS_MOST seconds running (and is closed) */
  const slowed = () => {
    const now = Date.now()
    if (now - lastSlowed > 1000) runFrom = now
    lastSlowed = now
    if (countedIn !== minute) { countedIn = minute; count('slowed', conn) }
    if (now - runFrom <= SLOWED_SECONDS_MOST * 1000) return true
    cut(conn, 'flood', transports)
    return false
  }
  const reading = (on: boolean) => {
    for (const t of transports) if (t.name === 'websocket') { if (on) t.socket?.resume?.(); else t.socket?.pause?.() }
  }
  const answer = () => {
    const waiting = answers
    answers = []
    for (const send of waiting) try { send() } catch { /* its request already went */ }
  }
  const readAgain = () => {
    timer ??= setTimeout(readHeld, Math.max(READ_AGAIN_MS, Math.ceil(((1 - tokens) * 1000) / PACKETS_PER_SECOND)))
  }
  function readHeld() {
    timer = null
    if (conn.readyState !== 'open') return
    fill()
    let n = 0
    while (n < held.length && tokens >= 1) {
      tokens--
      const { read, packet } = held[n++]
      heldBytes -= sizeOf(packet.data)
      read(packet)
      if (conn.readyState !== 'open') return
    }
    held = held.slice(n)
    if (held.length) {
      if (slowed()) readAgain()
      return
    }
    // caught up: read on, and answer what waited
    reading(true)
    answer()
  }

  const watch = (transport: EngineTransport) => {
    if (transports.has(transport) || typeof transport.onPacket !== 'function') return
    transports.add(transport)
    const read = transport.onPacket.bind(transport)
    // (engine.io's transports call this.onPacket for each packet they decode, a WebSocket's and each in a POST)
    transport.onPacket = (packet: Packet) => {
      // Closing or closed: engine.io reads none of it (its onPacket drops what comes after a close), so it isn't passed
      // on; but it counts in the rate still (round 3), and past it a WebSocket isn't read any more until its close is made
      if (conn.readyState !== 'open') {
        if (conn.readyState !== 'closing') return
        fill()
        if (tokens >= 1) tokens--
        else reading(false)
        return
      }
      fill()
      if (!held.length && tokens >= 1) {
        tokens--
        return read(packet)
      }
      held.push({ read, packet })
      heldBytes += sizeOf(packet.data)
      if (held.length > HELD_MOST || heldBytes > HELD_BYTES_MOST) return cut(conn, 'flood', transports)
      if (!slowed()) return
      reading(false)
      readAgain()
    }
    // A POST's answer ("ok") waits while anything is held: socket.io-client sends its next POST only once it's answered
    const onDataRequest = transport.onDataRequest?.bind(transport)
    if (transport.name === 'polling' && onDataRequest) {
      transport.onDataRequest = (req: unknown, res: Answer) => {
        // A POST to a session that's closing is refused unread (round 3: each was read in full and answered at once),
        // and its HTTP connection closed with it
        if (conn.readyState !== 'open') {
          res.writeHead(400, { Connection: 'close' })
          res.end()
          return
        }
        // (another POST while one waits for its answer: socket.io-client never sends one, as engine.io refuses one
        // while the last is still being read)
        if (answers.length) {
          cut(conn, 'flood', transports)
          res.writeHead(400)
          res.end()
          return
        }
        const { writeHead, end } = res
        let late: (() => void)[] | null = null
        const later = (call: () => void) => {
          if (!late && !held.length) return false
          if (!late) {
            const calls: (() => void)[] = (late = [])
            answers.push(() => { late = null; for (const c of calls) c() })
          }
          late.push(call)
          return true
        }
        res.writeHead = (...args: unknown[]) => later(() => writeHead.apply(res, args)) ? res : writeHead.apply(res, args)
        res.end = (...args: unknown[]) => later(() => end.apply(res, args)) ? res : end.apply(res, args)
        onDataRequest(req, res)
      }
    }
    if (held.length) reading(false)
  }

  if (conn.transport) watch(conn.transport)
  // An upgrade's new transport (polling to WebSocket), from its first probe: the probes come in on it, not the engine's
  // connection, and are counted in the same rate
  conn.on('upgrading', (transport: EngineTransport) => watch(transport))
  conn.on('upgrade', (transport: EngineTransport) => watch(transport))
  conn.on('close', () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (closing) clearTimeout(closing)
    closing = null
    held = []
    heldBytes = 0
    answer()
    transports.clear()
  })
  conn.on('packetCreate', (packet: Packet) => {
    queued += sizeOf(packet.data)
    if (conn.writeBuffer.length >= QUEUED_MOST || queued > QUEUED_BYTES_MOST) cut(conn, 'unread', transports)
  })
  // (everything waiting goes to the transport at once: what's counted is what's waited since)
  conn.on('flush', () => { queued = 0 })
}

/**
 * Handshakes (0.10.2): a new engine connection (a polling session, or a WebSocket) costs about 12 kB of heap until it
 * connects or is closed for never asking to (connectTimeout, 10 s), and engine.io answers /socket.io/ before Fastify, so
 * no request limit counts them. Eight keep-alive connections asking back to back ran the server out of memory in about
 * 15 s. Each address may make `perMinute` a minute (with a burst of as many), and hold `pendingMost` that haven't
 * connected yet; an IPv6 address counts by its /64, and its /48 (65,536 of them) counts too, at twice both, as nginx
 * counts it. A person's app makes one for each tab and after each drop, and connects within milliseconds;
 * plugins/socket.ts sizes both from SOCKET_CONNECTS_PER_MINUTE, which counts the CONNECTs. And however many addresses
 * they come from, this process holds `waitingMost` that haven't connected (WAITING_MOST, from its heap) before it's
 * full: then a handshake from an address (and /48) with none waiting is still let in, up to half as many again
 * (WAITING_CEILING), and one from an address already waiting waits for room (plugins/socket.ts: 503, Retry-After).
 * A flood's addresses always hold some; a person's almost never do (round 3: 600 addresses with tokens to spare kept
 * every new live connection out while the cap was full; now each of them adds one at most). One process's memory:
 * Slandr runs one server node.
 */
/** What one session waiting to connect costs this process's heap: about 12 kB (round 3, idle: 20,000 took about 250 MB) */
export const WAITING_COST = 12 * 1024
/** The most waiting at once in any process, whatever its heap (0.10.2's first figure) */
export const WAITING_MOST_EVER = 20_000
/** Sessions waiting to connect for a heap of this many bytes: a quarter of it at WAITING_COST each, WAITING_MOST_EVER at most */
export const waitingMostFor = (heapLimit: number) => Math.max(1, Math.min(WAITING_MOST_EVER, Math.floor(heapLimit / 4 / WAITING_COST)))
/** How many past the cap, from addresses with none waiting: half as many again */
export const ceilingFor = (waitingMost: number) => Math.floor(waitingMost * 1.5)
/**
 * The heap the cap is a quarter of (round 4, N1): the old generation's limit when `--max-old-space-size` is given (in
 * NODE_OPTIONS or the command, which comes after it; the last one counts), else Node's own heap limit. That limit counts
 * V8's young generation too, which isn't sized from the flag but from the machine's memory: with the flag at 200 on a
 * large machine it was 392 MB (192 young), so a quarter of it was half the old space, and tsx ran out of memory under a
 * flood. Without the flag Node sizes both from the container's limit, and the young one is a small part (the image's
 * Node 24: 3 of 259 MB at 512m, 48 of 432 at 768m and of 560 at 1g, 96 of 1,120 at 2g), so that limit is taken whole.
 */
export const heapForWaiting = (heapLimit: number, execArgv: readonly string[], nodeOptions = '') => {
  let mib = 0
  const args = [...nodeOptions.split(/\s+/), ...execArgv]
  args.forEach((arg, i) => {
    const flag = /^--max[-_]old[-_]space[-_]size(?:=(.*))?$/.exec(arg)
    const value = flag && (flag[1] ?? args[i + 1])
    if (value && /^[0-9]+$/.test(value)) mib = Number(value)
  })
  return mib > 0 ? Math.min(heapLimit, mib * 1024 * 1024) : heapLimit
}
/** This process's: on the server's image (no flag) 11,946 with 1 GB, 9,216 at 768m; with --max-old-space-size=200, 4,266 */
export const WAITING_MOST = waitingMostFor(heapForWaiting(v8.getHeapStatistics().heap_size_limit, process.execArgv, process.env.NODE_OPTIONS))
export const WAITING_CEILING = ceilingFor(WAITING_MOST)

interface Entry { tokens: number; at: number; pending: number; scale: number }
/** A handshake let in: what it's counted against, until its engine connection exists (adopt) or it made none (release) */
export interface Ticket { entries: Entry[]; state: 'let in' | 'adopted' | 'released' }

/** The IPv6 /48 a /64's key is in (lib/rateLimit.ts addressKey's form), which counts too; none for IPv4 */
export const blockOf = (key: string) => (key.endsWith('::/64') ? `${key.split(':').slice(0, 3).join(':')}::/48` : undefined)

export class Handshakes {
  private book = new Map<string, Entry>()
  private pendingOf = new WeakMap<object, Ticket>()
  /** Engine connections in this process that haven't connected yet, from every address (and handshakes let in for one) */
  waiting = 0
  readonly ceiling: number

  constructor(readonly perMinute: number, readonly pendingMost: number, private now = () => Date.now(), readonly waitingMost = WAITING_MOST) {
    this.ceiling = ceilingFor(waitingMost)
  }

  private entry(key: string, scale: number, now: number) {
    let entry = this.book.get(key)
    if (!entry) this.book.set(key, (entry = { tokens: this.perMinute * scale, at: now, pending: 0, scale }))
    entry.tokens = Math.min(this.perMinute * scale, entry.tokens + ((now - entry.at) * this.perMinute * scale) / 60_000)
    entry.at = now
    return entry
  }

  /**
   * Whether a handshake from this address (and its /48) may make an engine connection. `limited` (the per-address limits
   * on): refused past its rate or what it may hold waiting (counted). Whatever they say, past `waitingMost` waiting here it
   * waits for room ('busy') unless the address and its /48 hold none, and past the ceiling it waits whatever. Let in, it's
   * counted as waiting at once (so handshakes read in the same moment are each counted): give its ticket to adopt, or to
   * release if no engine connection came of it.
   */
  take(address: string, limited = true): Ticket | 'refused' | 'busy' {
    const now = this.now()
    const block = blockOf(address)
    const entries = [this.entry(address, 1, now), ...(block ? [this.entry(block, 2, now)] : [])]
    if (limited && entries.some((e) => e.pending >= this.pendingMost * e.scale || e.tokens < 1)) {
      count('handshakes')
      return 'refused'
    }
    if (this.waiting >= this.waitingMost) {
      if (this.waiting >= this.ceiling || entries.some((e) => e.pending > 0)) {
        count('busy')
        return 'busy'
      }
      count('past')
    }
    for (const e of entries) {
      if (limited) e.tokens--
      e.pending++
    }
    this.waiting++
    return { entries, state: 'let in' }
  }

  /** The engine connection a handshake made (with its ticket; none: counted here, against no address) */
  adopt(conn: { on(event: 'close', listener: () => void): unknown }, ticket: Ticket | undefined) {
    if (this.pendingOf.has(conn)) return
    const held: Ticket = ticket?.state === 'let in' ? ticket : { entries: ticket?.entries ?? [], state: 'let in' }
    // (one released before its connection came, or none: counted now)
    if (held !== ticket) {
      this.waiting++
      for (const e of held.entries) e.pending++
    }
    held.state = 'adopted'
    this.pendingOf.set(conn, held)
    conn.on('close', () => this.settle(conn))
  }

  /** A handshake let in that made no engine connection after all */
  release(ticket: Ticket) {
    if (ticket.state !== 'let in') return
    ticket.state = 'released'
    this.done(ticket)
  }

  /** It connected (or closed): no longer waiting */
  settle(conn: object) {
    const ticket = this.pendingOf.get(conn)
    if (!ticket) return
    this.pendingOf.delete(conn)
    this.done(ticket)
  }

  private done(ticket: Ticket) {
    this.waiting--
    for (const e of ticket.entries) e.pending--
  }

  /** Addresses with nothing waiting and their minute's handshakes back are forgotten */
  sweep() {
    const now = this.now()
    for (const [key, e] of this.book) {
      if (!e.pending && e.tokens + ((now - e.at) * this.perMinute * e.scale) / 60_000 >= this.perMinute * e.scale) this.book.delete(key)
    }
  }

  get size() { return this.book.size }
}

/** How often the line is said, at most */
const SAID_EVERY_MS = 60_000

const whose = (t: Tally) => {
  const named = [...t.accounts]
  if (!named.length) return t.anonymous ? ' (no account)' : ''
  return ` (account${named.length + t.more > 1 ? 's' : ''} ${named.join(', ')}${t.more ? ` and ${t.more} more` : ''}${t.anonymous ? `; ${t.anonymous} with no account` : ''})`
}

/** The minute's line, or nothing when nothing happened (English: an operator's log) */
export function cutsLine(): string | null {
  const parts: string[] = []
  const { slowed, flood, unread, connects, handshakes, busy, past } = tallies
  if (slowed.count) parts.push(`${slowed.count} slowed for sending more than ${PACKETS_PER_SECOND} packets a second${whose(slowed)}`)
  if (flood.count) parts.push(`${flood.count} closed for staying over it ${SLOWED_SECONDS_MOST} seconds running or getting ${HELD_MOST} packets ahead${whose(flood)}`)
  if (unread.count) parts.push(`${unread.count} closed for not reading what was sent to them${whose(unread)}`)
  if (connects.count) parts.push(`${connects.count} closed for asking to connect again before an answer or too often`)
  if (handshakes.count) parts.push(`${handshakes.count} refused at the handshake for coming too fast from one address (an IPv6 /64, or its /48), or too many at once`)
  if (past.count) parts.push(`${past.count} let in past ${WAITING_MOST} sessions waiting to connect, from addresses with none waiting`)
  if (busy.count) parts.push(`${busy.count} refused at the handshake while ${WAITING_MOST} sessions here waited to connect (from an address already waiting, or past ${WAITING_CEILING})`)
  return parts.length ? `Live connections in the last minute: ${parts.join('; ')}` : null
}

/** A new minute's count */
export function newMinute() {
  minute++
  for (const why of Object.keys(tallies) as Reason[]) tallies[why] = tally()
}

/** A line a minute at most while connections are being slowed, closed or refused here: how many, why, and whose */
export function sayCuts(log: FastifyBaseLogger, handshakes?: Handshakes) {
  const timer = setInterval(() => {
    handshakes?.sweep()
    const line = cutsLine()
    if (line) log.warn(line)
    newMinute()
  }, SAID_EVERY_MS)
  timer.unref()
  return () => clearInterval(timer)
}

/**
 * The WebSocket server engine.io makes (its `wsEngine` option), with a close that isn't answered cut after
 * CLOSE_WAIT_MS. ws as engine.io loads it, so it's the one it would have made anyway.
 */
const ws = createRequire(createRequire(createRequire(import.meta.url).resolve('socket.io')).resolve('engine.io'))('ws') as {
  Server: new (options: Record<string, unknown>) => object
}
export class WsEngine extends ws.Server {
  constructor(options: Record<string, unknown>) {
    super({ ...options, closeTimeout: CLOSE_WAIT_MS })
  }
}
