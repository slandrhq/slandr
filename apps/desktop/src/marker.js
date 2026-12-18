// What an instance's client build says of itself (0.10.0 P1): /client.json, `{ "version": "0.10.0", "plugins": true }`,
// which every client build writes since 0.10.0 (apps/client/vite.config.ts). `plugins` is true when the build carries
// client plugins, pages the app's own copy doesn't have. The app reads it as an instance is added, at each start and as
// its view loads (instances.js), and keeps what it read in instances.json (`client`). Only a boolean `true` counts, from
// a build of 0.10.0 or later; anything else (no file, the app's page in its place, another shape, a redirect, a file
// too big) reads as no plugins. An instance that doesn't answer, or answers 5xx (restarting), leaves what was read
// before. Plain JavaScript, no Electron, so its tests run in plain Node.
import { compareVersions } from './addresses.js'

export const MARKER_PATH = '/client.json'
/** The most of it that's read: the real file is about 40 bytes. */
export const MARKER_BYTES = 4096
export const MARKER_TIMEOUT_MS = 6000
/** The first client that writes the marker, and the oldest whose own pages the app shows. */
export const OWN_PAGES_SINCE = '0.10.0'
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$/

/** What a read that found no marker says: no plugins, no version. */
export const NONE = Object.freeze({ version: null, plugins: false })

/**
 * The marker's text as the app keeps it: `{ version, plugins }`, the version only when it reads as one, plugins only
 * when it's the boolean true.
 * @param {string} text
 * @returns {{ version: string | null, plugins: boolean }}
 */
export function parseMarker(text) {
  let v
  try { v = JSON.parse(String(text)) } catch { return { ...NONE } }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...NONE }
  const version = typeof v.version === 'string' && VERSION.test(v.version) ? v.version : null
  return { version, plugins: v.plugins === true }
}

/**
 * Does what was read say this instance has pages of its own: plugins, from a client of 0.10.0 or later?
 * @param {unknown} client the `client` kept in instances.json
 */
export function hasOwnPages(client) {
  if (!client || typeof client !== 'object') return false
  const { version, plugins } = /** @type {{ version?: unknown, plugins?: unknown }} */ (client)
  return plugins === true && typeof version === 'string' && VERSION.test(version) && compareVersions(version, OWN_PAGES_SINCE) >= 0
}

/** The body, or null when it runs past `max` bytes (the read stops there). */
async function capped(res, max) {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { await reader.cancel().catch(() => {}); return null }
    parts.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(parts.map((p) => Buffer.from(p))))
}

/**
 * Reads an instance's marker: `{ version, plugins }`, or null when the instance didn't answer (then what was read
 * before stands). No redirect is followed and no cookie goes with it.
 * @param {(url: string, init: object) => Promise<Response>} fetch
 * @param {string} origin
 */
export async function readMarker(fetch, origin) {
  let res
  try {
    res = await fetch(`${origin}${MARKER_PATH}`, { method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(MARKER_TIMEOUT_MS) })
  } catch { return null }
  try {
    if (res.status >= 500) { await res.body?.cancel().catch(() => {}); return null }
    if (res.status < 200 || res.status > 299) { await res.body?.cancel().catch(() => {}); return { ...NONE } }
    const text = await capped(res, MARKER_BYTES)
    return text === null ? { ...NONE } : parseMarker(text)
  } catch { return null }
}

/** Whether two reads say the same. */
export const sameMarker = (a, b) => !!a && !!b && a.version === b.version && a.plugins === b.plugins
