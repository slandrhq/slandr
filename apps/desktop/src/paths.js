// Which addresses of an instance are the app's copy of the client (0.9.7) and which are the instance's own, and what
// may load in a view's main frame (0.10.0 DA): only the copy, on its own origin. An instance's own answers (its API,
// media, sign-in, the socket, voice, its packages) never run as a page beside the app's bridge. Plain JavaScript, no
// Electron, so its tests run in plain Node. preload.cjs keeps its own copy of the path rule (a sandboxed preload can't
// import a file); test/paths.test.mjs holds the two together.

import { FRAME_SANDBOX } from './policy.js'

/** Paths that are the instance's, never the copy's. */
export const INSTANCE_PATHS = ['/api/', '/auth/', '/media/', '/socket.io/', '/livekit/', '/desktop/']
/** The copy has no service worker: the app updates itself, and a worker would cache the instance's old pages. */
export const NEVER = ['/sw.js']

// paths:begin (preload.cjs carries this block as it is: test/paths.test.mjs compares the two)
/**
 * The path as an instance's server might read it: percent-decoded (a few times over at most), backslashes as slashes,
 * repeated slashes as one, dot segments resolved, in lower case (a server's routes may ignore case).
 * @param {string} pathname
 */
function canonicalPath(pathname) {
  let p = String(pathname)
  for (let i = 0; i < 4; i++) {
    let d
    try { d = decodeURIComponent(p) } catch { break }
    if (d === p) break
    p = d
  }
  p = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  try { p = new URL(p.startsWith('/') ? p : `/${p}`, 'http://x').pathname } catch { /* kept as it is */ }
  return p.toLowerCase()
}
const instancePath = (p) => ['/sw.js'].includes(p) || ['/api/', '/auth/', '/media/', '/socket.io/', '/livekit/', '/desktop/'].some((pre) => p.startsWith(pre) || p === pre.slice(0, -1))
/** Is this path the copy's to answer (the page, its files, a route of the app), or the instance's? Any reading of it counts. */
function isClientPath(pathname) {
  const p = String(pathname)
  return !instancePath(p) && !instancePath(p.toLowerCase()) && !instancePath(canonicalPath(p))
}
/**
 * The sign-up check's frame page (0.10.0 k4d), by any reading of it: a page of the copy, but one an outside provider's
 * script runs in, so only ever a sandboxed frame inside the copy's page, never a main frame beside the bridge (read
 * round 1, B1).
 */
function isFramePage(pathname) {
  const p = String(pathname)
  return [p, p.toLowerCase(), canonicalPath(p)].some((q) => q.startsWith('/sign-up-check.html'))
}
// paths:end
export { canonicalPath, isClientPath, isFramePage }

/**
 * May a view of the instance at `origin` show this address in its main frame? Only the copy: a client path on the
 * instance's own origin (http or https). Not a blob of that origin (fix round 1: the copy only makes blobs to download
 * them, and a blob page would share the copy's storage), nor the sign-up check's frame page (k4d read round 1, B1: it
 * loads only as the copy's sandboxed frame), nor anything else: the system browser's (views.js).
 * @param {string} url
 * @param {string} origin
 */
export function mayNavigate(url, origin) {
  let u
  try { u = new URL(url) } catch { return false }
  if (!origin || u.origin !== origin) return false
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  return isClientPath(u.pathname) && !isFramePage(u.pathname)
}

/** Is it the same instance's address, just not one of the copy's (the one log line views.js writes)? */
export function sameOriginRefused(url, origin) {
  try { return !!origin && new URL(url).origin === origin && !mayNavigate(url, origin) } catch { return false }
}

/** The copy's own scripts (fix round 1): what the built index.html loads, its chunks and workers, the voice gate's worklet. */
export const COPY_SCRIPTS = Object.freeze(['/assets/', '/appearance.js', '/voice-gate.worklet.js', '/share-sound.worklet.js'])
const FLOOR_REST = "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
/**
 * The shell's own floor under the copy's page (0.10.0 DA, W9-8 c), sent as a second policy beside the instance's: two
 * policies are both enforced, so an instance's looser one can't loosen it. The copy runs no inline script (index.html
 * loads /appearance.js) and LiveKit's worker is one of its files. Script and workers only from the copy's own paths
 * (fix round 1), not any path of the origin: a script on one of the instance's own addresses (/api/…) doesn't run.
 * Those paths are answered from the copy's files (client.js), never the network.
 */
export const baselinePolicy = (origin) => `script-src ${COPY_SCRIPTS.map((p) => `${origin}${p}`).join(' ')}; worker-src ${origin}/assets/; ${FLOOR_REST}`
/** The sign-up check's frame page (0.10.0 k4d): the one path of the copy an outside provider's script may run in */
export const FRAME_PAGE = '/sign-up-check.html'
/**
 * The floor's one exception (0.10.0 k4d, K4D-D2): under FRAME_PAGE alone, while the instance's public answer names a
 * provider, its script runs beside the copy's own frame script, and the page may be framed by its own origin (the copy
 * frames it, sandboxed). The floor sandboxes the page itself as well, so it runs in an opaque origin however it's opened
 * (read round 1, B1). Every other page keeps baselinePolicy, which no provider's origin reaches.
 * @param {string} origin
 * @param {readonly string[]} hosts the provider's origins (policy.js's PROVIDER_ORIGINS)
 */
export const framePageFloor = (origin, hosts) => `sandbox ${FRAME_SANDBOX}; script-src ${origin}/sign-up-check.js ${hosts.join(' ')}; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`
/** The floor without its script rule, for a page under test from Vite's dev server (SLANDR_DEV_CLIENT), which writes a script into its page. */
export const DEV_BASELINE = FLOOR_REST
/** What every other answer from an instance gets: it can't run as a page, in the main frame or in a frame. */
export const SANDBOX_POLICY = 'sandbox'

// Statuses whose response has no body (the Fetch standard's null body statuses).
const NULL_BODY = new Set([101, 103, 204, 205, 304])

/**
 * The same answer with one more security policy: its status (a 206 stays a 206), headers (content-length,
 * content-range, set-cookie) and body (streamed, not read) kept. An answer that can't be remade (no status a Response
 * can carry) is refused rather than passed on without the policy.
 * @param {Response} res
 * @param {string} policy
 */
export function withPolicy(res, policy) {
  if (!(res.status >= 200 && res.status <= 599)) return new Response('Bad gateway', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': SANDBOX_POLICY } })
  const headers = new Headers(res.headers)
  headers.append('content-security-policy', policy)
  return new Response(NULL_BODY.has(res.status) ? null : res.body, { status: res.status, statusText: res.statusText, headers })
}
