// The instances this computer knows (0.9.7): their address, name and
// version, kept in the app's own data folder. Sessions, passwords and
// encryption keys never come here: each instance's origin keeps its own in
// the web view's storage, as in a browser. Optional fields: `media`, the answer about
// the microphone, camera and screen (0.10.0 DA, permissions.js), and `pages`: 'instance'
// when the instance's own pages are shown rather than the app's copy (no switch in the
// app yet; callers.js says what those pages may ask), and `client` (0.10.0 P1), what the
// instance's client build last said of itself at /client.json (marker.js).
import { app, net } from 'electron'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { findByOrigin, findForLink } from './origins.js'
import { probeWith } from './addresses.js'
import { readMarker, sameMarker } from './marker.js'

export { OLDEST_INSTANCE, compareVersions } from './addresses.js'

const events = new EventEmitter()
let state = null

const file = () => path.join(app.getPath('userData'), 'instances.json')

function load() {
  if (state) return state
  try {
    const read = JSON.parse(readFileSync(file(), 'utf8'))
    state = { instances: Array.isArray(read.instances) ? read.instances : [], current: read.current ?? null }
  } catch {
    state = { instances: [], current: null }
  }
  return state
}

function save() {
  mkdirSync(path.dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(state, null, 2))
  events.emit('change')
}

export const onChange = (fn) => { events.on('change', fn); return () => events.off('change', fn) }

export function list() { return load().instances }

export function get(id) { return load().instances.find((i) => i.id === id) ?? null }

/** The instance at this origin, whole: scheme, host and port (0.10.0 DA: http and https on one host are two). */
export function byOrigin(origin) { return findByOrigin(load().instances, origin) }

/** The instance a slandr:// link's host names: the https one when this computer knows it, else the http one. */
export function forLink(host) { return findForLink(load().instances, host) }

export function current() {
  const s = load()
  return s.instances.find((i) => i.id === s.current) ?? s.instances[0] ?? null
}

export function setCurrent(id) {
  const s = load()
  if (!s.instances.some((i) => i.id === id)) return
  s.current = id
  save()
}

/** Adds what probe() found, or refreshes an instance already here; it becomes the current one. */
export function add(found) {
  const s = load()
  let inst = s.instances.find((i) => i.origin === found.origin)
  if (inst) Object.assign(inst, { name: found.name, version: found.version })
  else {
    inst = { id: randomUUID(), origin: found.origin, name: found.name, version: found.version, addedAt: new Date().toISOString() }
    s.instances.push(inst)
  }
  s.current = inst.id
  save()
  return inst
}

export function remove(id) {
  const s = load()
  const inst = s.instances.find((i) => i.id === id)
  if (!inst) return null
  s.instances = s.instances.filter((i) => i.id !== id)
  if (s.current === id) s.current = s.instances[0]?.id ?? null
  save()
  return inst
}

export function remember(inst, fields) {
  Object.assign(inst, fields)
  save()
}

/**
 * Looks for a Slandr instance at an address someone typed: "kestrel.lan",
 * "https://slandr.app", "localhost:5173". Without a scheme, https is tried
 * first, and http after it only on a home or private network (addresses.js,
 * 0.10.0 DA). Returns { ok: true, origin, name, version, tooOld } or
 * { ok: false, reason: 'unreachable' | 'not-slandr' | 'bad-address' | 'http-only' }.
 */
export const probe = (address, fetch = (url, init) => net.fetch(url, init)) => probeWith(fetch, address)

/**
 * What the instance's client build says of itself (0.10.0 P1, marker.js): `{ version, plugins }`, or null when it
 * didn't answer. Read by the shell itself, past the app's own answers (the copy has a /client.json too).
 */
export const clientOf = (origin, fetch = (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true })) => readMarker(fetch, origin)

/**
 * Whether the instance's front page answers (0.10.0 P1 slice 4): not a network error, and not 502, 503 or 504 (nginx
 * while Slandr restarts). Asked as a signed-out visitor, past the app's own answers, no redirect followed.
 */
export async function frontPageAnswers(origin) {
  try {
    const res = await net.fetch(`${origin}/`, { bypassCustomProtocolHandlers: true, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(6000) })
    await res.body?.cancel().catch(() => {})
    return ![502, 503, 504].includes(res.status)
  } catch { return false }
}

// When each instance's marker was last read: a view that loads again soon after doesn't read it again
const READ_EVERY_MS = 30_000
const lastRead = new Map()

/**
 * Reads the instance's marker again and keeps it in instances.json when the instance answered and it changed (an
 * unanswered read keeps what was read before). As an instance is added, at each start, and as its view loads; at most
 * once in 30 seconds an instance unless `force`. True when what's kept changed.
 */
export async function refreshClient(inst, { force = false } = {}) {
  if (!inst?.origin) return false
  const now = Date.now()
  if (!force && now - (lastRead.get(inst.origin) ?? 0) < READ_EVERY_MS) return false
  lastRead.set(inst.origin, now)
  try {
    const read = await clientOf(inst.origin)
    const kept = read && byOrigin(inst.origin)
    if (!kept || sameMarker(kept.client, read)) return false
    console.log(`client: ${new URL(kept.origin).host}'s client says ${read.plugins ? 'it has plugins' : 'no plugins'} (${read.version ?? 'no version'})`)
    remember(kept, { client: { version: read.version, plugins: read.plugins } })
    return true
  } catch (err) {
    console.error(`client: ${inst.origin}'s marker not kept: ${err?.message ?? err}`)
    return false
  }
}
