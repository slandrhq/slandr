// How the app sends a page's request on to an instance (0.10.0 DA, S43). Every instance's cookies are in the one
// session, and the app makes each request to an instance itself (client.js), so the instance can't tell which page
// asked: before this, a page of instance A (or a player's frame inside it) reached instance B with B's cookies and,
// for a write, B's own Origin. Now a request goes with the instance's cookies only when that instance's own page made
// it; from anyone else it goes signed out, with the asker's Origin (or `null`) on every method, so even a cookie that
// rode along anyway is one the instance refuses for a write or a handshake (its check against other sites, F3).
// Plain JavaScript, no Electron, so its tests run in plain Node.
import { originOf } from './origins.js'

/**
 * Who asked: the origin of the page the request came from (Electron gives a protocol handler the request's
 * referrer, which a page can drop but not forge), or null when there's none or it isn't an http(s) page.
 * @param {string | null | undefined} referrer
 */
export const initiatorOf = (referrer) => (referrer ? originOf(referrer) : null)

/**
 * The plan for one request to a known instance.
 * @param {{ method: string, referrer?: string | null, hasOrigin?: boolean }} request
 * @param {{ origin: string }} inst the instance whose origin (whole) is the request's
 * @returns {{ own: boolean, initiator: string | null, credentials: 'include' | 'omit', origin: string | null, mode?: 'no-cors' }}
 *   `origin`: the Origin header to set (null: leave the request's as it is). `mode`: a GET or HEAD from anyone else is
 *   made as a picture or a video is (no-cors), so it still loads, signed out: made the default way with a foreign
 *   Origin, Electron's own CORS check fails it (net::ERR_FAILED, measured on 44.10.2), images and range requests too.
 */
export function planFor({ method, referrer, hasOrigin = false }, inst) {
  const initiator = initiatorOf(referrer)
  const target = originOf(inst?.origin)
  const own = !!target && initiator === target
  if (own) {
    const write = !['GET', 'HEAD'].includes(String(method).toUpperCase())
    return { own, initiator, credentials: 'include', origin: write && !hasOrigin ? target : null }
  }
  const read = ['GET', 'HEAD'].includes(String(method).toUpperCase())
  return { own, initiator, credentials: 'omit', origin: initiator ?? 'null', ...(read && { mode: 'no-cors' }) }
}

/**
 * The plan for one request to a host that isn't a known instance (fix round 1, SHOULD 1): from a page of that host
 * itself, as it came; from anyone else (a player frame inside an instance's page, the copy loading a picture), signed
 * out, with its own Origin, a write as a CORS request (so a preflight comes first, and the answer is read only if the
 * host says so: Electron's own check), a read as a picture is (a local host's as CORS too). And a host on this computer or the local network
 * (`isLocal`: addresses.js's class) answers nothing to a page that isn't on one itself, as a browser's Private Network
 * Access rule has it: a public instance's player can't reach a router, a NAS or a Docker API at home.
 * @param {{ method: string, referrer?: string | null, url: string }} request
 * @param {(host: string) => boolean} isLocal
 * @returns {{ refuse: true } | { refuse: false, same: boolean, credentials?: 'omit', origin?: string, mode?: 'cors' | 'no-cors' }}
 */
export function foreignPlan({ method, referrer, url }, isLocal) {
  let target
  try { target = new URL(url) } catch { return { refuse: true } }
  const initiator = initiatorOf(referrer)
  let fromLocal = false
  try { fromLocal = !!initiator && isLocal(new URL(initiator).host) } catch { /* not local */ }
  if (isLocal(target.host) && !fromLocal) return { refuse: true }
  if (initiator === target.origin) return { refuse: false, same: true }
  const read = ['GET', 'HEAD'].includes(String(method).toUpperCase())
  // (a local host's answer is read only with its say-so, CORS, even by a local page: a LAN instance can't read the router)
  return { refuse: false, same: false, credentials: 'omit', origin: initiator ?? 'null', mode: read && !isLocal(target.host) ? 'no-cors' : 'cors' }
}
