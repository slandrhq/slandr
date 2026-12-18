import { timingSafeEqual } from 'node:crypto'
import { signature } from './outgoing.js'

/**
 * The signed-event receiver (0.9.2): an outside service a module has
 * registered delivers signed events at POST /api/events/<source>, and they
 * go onto the event bus as `<module>:<event>`. It's how Candr Pay will tell
 * an instance "subscription X, paid until Y"; Slandr itself registers no
 * source, so without a module the route answers 404 to everything.
 *
 * The signing is the same as outgoing webhooks' (docs/api/webhooks.md):
 * `X-Slandr-Signature: v1=<HMAC-SHA256 of "<timestamp>.<body>">` with the
 * source's own secret, and `X-Slandr-Timestamp` within a few minutes of now.
 */
export interface EventSource {
  /** The module it belongs to: its events are emitted as `<module>:<event>`. */
  module: string
  /** The secret the service signs with; a function when it's kept in the database. */
  secret: string | (() => string | null | Promise<string | null>)
}

const sources = new Map<string, EventSource>()
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
/** How far a call's timestamp may be from now, in seconds; a repeat is remembered at least this long. */
export const EVENT_TOLERANCE_SECONDS = 300

/** Called by a module's register(): from then on the source's signed events are taken. */
export function registerEventSource(source: string, entry: EventSource) {
  if (!NAME.test(source)) throw new Error(`An event source's name is lowercase letters, digits and hyphens: "${source}"`)
  if (sources.has(source)) throw new Error(`The event source "${source}" is already registered.`)
  sources.set(source, entry)
}

export const eventSource = (source: string) => sources.get(source)

/** Whether this body, at this timestamp, was signed with the source's secret. */
export async function signedBy(entry: EventSource, timestamp: string | undefined, given: string | undefined, body: string) {
  if (!timestamp || !given || !/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > EVENT_TOLERANCE_SECONDS) return false
  const secret = typeof entry.secret === 'function' ? await entry.secret() : entry.secret
  if (!secret) return false
  const expected = Buffer.from(signature(secret, Number(timestamp), body)), got = Buffer.from(given)
  return expected.length === got.length && timingSafeEqual(expected, got)
}
