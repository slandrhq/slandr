import { createRequire } from 'node:module'
import { SOCKET_MOST, jsonTooLong } from './longLists.js'
import { countCut } from './socketGuard.js'

/**
 * Socket.IO's own parser (socket.io-parser, socket.io's dependency, loaded through it), with two changes. (0.10.0, S17
 * T4) An event's JSON is read for its width before it's parsed, and one past a live event's ceilings
 * (lib/longLists.ts's SOCKET_MOST) isn't parsed at all. JSON.parse of a 64 kB event of a few thousand keys took about as
 * long as its ack's whole round trip, on the server's one thread, for every such event on every connection; reading its
 * text for commas and colons is a single pass. Such an event reaches the middleware as [its name, a TOO_LONG mark],
 * keeping its ack (socket/index.ts answers it LIST_TOO_LONG). A binary event too: the mark is a fresh object each time,
 * which Socket.IO's binary reconstruction walks and leaves as it is (its mark is a symbol, never enumerated). An ack
 * or a connect that wide arrives empty, and a name that isn't JSON's is refused as Socket.IO refuses bad JSON.
 * (0.10.2) A connection's CONNECT packets are counted before they're parsed (CONNECTS_PER_CONNECTION, below).
 */
const base = createRequire(createRequire(import.meta.url).resolve('socket.io'))('socket.io-parser') as {
  protocol: number
  Encoder: new (...args: unknown[]) => unknown
  Decoder: new (...args: unknown[]) => { tryParse(str: string): unknown; decodeString(str: string): unknown }
}

const TOO_LONG = Symbol('too long')
/** Whether an event's argument is the mark a too-wide event carries in place of its arguments */
export const isTooLong = (value: unknown) => !!value && typeof value === 'object' && TOO_LONG in value

const EVENT_NAME = /^\s*\[\s*"((?:[^"\\]|\\.){1,200})"/

/**
 * The CONNECT packets one engine connection (one WebSocket, or one polling session) may send (0.10.2): one at a time,
 * and this many in all. Socket.IO starts a namespace connection for each CONNECT that arrives while none is connected
 * yet, a Socket and its middlewares (socket/index.ts's sign-in check, with its per-address limit through Redis) each,
 * so CONNECTs sent faster than the first is answered were each started and none finished: four connections with no
 * account ran the server out of memory in under 20 s. Slandr's app and socket.io-client send one per engine connection
 * (a refused one closes it, and asking again opens a new one); a few in all leave room for a client that asks again on
 * the same one after a refusal. Past either, the connection is closed before the packet is parsed, so nothing starts.
 */
export const CONNECTS_PER_CONNECTION = 3

/** Socket.IO's packet type, from the first character as its parser reads it (an empty packet is a CONNECT, too) */
const isConnect = (str: string) => Number(str.charAt(0)) === 0

class Decoder extends base.Decoder {
  private connects = 0
  private connecting = false

  decodeString(str: string): unknown {
    if (isConnect(str)) {
      // (thrown: Socket.IO's Client takes a decoder's error as a protocol violation and closes the engine connection)
      if (this.connecting || ++this.connects > CONNECTS_PER_CONNECTION) {
        countCut('connects')
        throw new Error(this.connecting ? 'CONNECT while another was being answered' : 'too many CONNECT packets')
      }
      this.connecting = true
    }
    return super.decodeString(str)
  }

  /** The connection's CONNECT was answered (connected or refused): it may send another, up to the count above */
  answered() {
    this.connecting = false
  }

  tryParse(str: string): unknown {
    if (!jsonTooLong(str, SOCKET_MOST)) return super.tryParse(str)
    const list = str.trimStart().startsWith('[')
    const name = EVENT_NAME.exec(str)?.[1]
    if (!list) return {}
    if (!name) return []
    try {
      return [JSON.parse(`"${name}"`), { [TOO_LONG]: true }]
    } catch {
      return false
    }
  }
}

/** A connection's CONNECT answered (socket/index.ts: as it connects, or as a middleware refuses it) */
export function connectAnswered(socket: { client: unknown }) {
  ;(socket.client as { decoder?: { answered?: () => void } }).decoder?.answered?.()
}

export const socketParser = { protocol: base.protocol, Encoder: base.Encoder, Decoder }
