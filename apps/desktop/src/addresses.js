// The address someone types to add an instance (0.10.0 DA, S89): which addresses are tried, and in what order. Typed
// with a scheme, it's tried as typed (an explicit http:// is the person's choice). Without one, https first; http
// after it only for a host on a home or private network (localhost, a name with no dot, .lan, .local, .home.arpa,
// .internal, a private, loopback, link-local or CGNAT address), where a certificate is often missing. For any other
// host, http is asked only to word the answer: if a Slandr instance answers there, the answer is 'http-only' and
// nothing is added. Plain JavaScript, no Electron, so its tests run in plain Node (the fetch is passed in).

/** The oldest instance the app's copy of the client can talk to. Raised when a release drops support. */
export const OLDEST_INSTANCE = '0.9.6'

/** "0.9.7" and "0.10.0" compared by their numbers. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0), pb = String(b).split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1
  return 0
}

const LOCAL_SUFFIXES = ['.localhost', '.lan', '.local', '.home.arpa', '.internal']

/** An IPv4 address's four numbers, or null. */
function ipv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const n = m.slice(1).map(Number)
  return n.every((x) => x <= 255) ? n : null
}

// (0.0.0.0/8 too, fix round 2: 0.0.0.0 reaches this computer on Linux and macOS)
function privateIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
}

/** An IPv6 address (no brackets) as eight 16-bit numbers, or null. */
function ipv6(host) {
  if (!host.includes(':') || !/^[0-9a-f:.]+$/i.test(host)) return null
  let text = host
  // An IPv4 tail (::ffff:192.168.1.20) becomes two groups
  const tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text)
  if (tail) {
    const v4 = ipv4(tail[1])
    if (!v4) return null
    text = text.slice(0, -tail[1].length) + `${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const part = (s) => (s ? s.split(':') : [])
  const head = part(halves[0]), rest = halves.length === 2 ? part(halves[1]) : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null
  const groups = [...head, ...Array(fill).fill('0'), ...rest]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
  return groups.map((g) => parseInt(g, 16))
}

function privateIpv6(g) {
  if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 1 || g[7] === 0)) return true // ::1, and :: (fix round 2: it reaches this computer)
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7, unique local (fd00::…)
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10, link-local
  // ::ffff:a.b.c.d, an IPv4 address written as IPv6
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return privateIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff])
  return false
}

/**
 * Is this address (as Chromium's resolver gives it: dotted IPv4, or IPv6 without brackets) on this computer or a
 * private network? (fix round 2: what a name resolves to is judged, not only the name)
 * @param {string} address
 */
export function isLocalAddress(address) {
  const a = String(address ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  const v4 = ipv4(a)
  if (v4) return privateIpv4(v4)
  const g = ipv6(a)
  return !!g && privateIpv6(g)
}

/**
 * May an address without a scheme fall back to http on this host? Only on a home or private network: the host as a URL
 * gives it (a hostname, lower case, IPv6 in brackets), with or without its port.
 * @param {string} host
 */
export function mayFallBackToHttp(host) {
  let h = String(host ?? '').toLowerCase()
  if (h.startsWith('[')) {
    const end = h.indexOf(']')
    if (end < 0) return false
    const g = ipv6(h.slice(1, end))
    return !!g && privateIpv6(g)
  }
  h = h.replace(/:\d*$/, '').replace(/\.$/, '')
  if (!h) return false
  const v4 = ipv4(h)
  if (v4) return privateIpv4(v4)
  if (/^[\d.]+$/.test(h)) return false // not an address, and no name either
  if (h === 'localhost' || !h.includes('.')) return true
  return LOCAL_SUFFIXES.some((s) => h.endsWith(s))
}

/**
 * The addresses to try for what someone typed, in order: [{ origin, wording }] where `wording` marks an http try made
 * only to word the answer (nothing is added from it). Null for something that isn't an address.
 * @param {unknown} typed
 */
export function candidates(typed) {
  const raw = String(typed ?? '').trim()
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw)
  if (scheme && !/^https?$/i.test(scheme[1])) return null
  const text = raw.replace(/\/+$/, '')
  if (!text || /\s/.test(text) || (scheme && text.length <= scheme[0].length)) return null
  const parse = (s) => {
    try {
      const u = new URL(s)
      return u.hostname && !u.username && !u.password ? u : null
    } catch { return null }
  }
  if (scheme) {
    const u = parse(text)
    return u ? [{ origin: u.origin, wording: false }] : null
  }
  const u = parse(`https://${text}`)
  if (!u) return null
  const http = `http://${u.host}`
  return [{ origin: u.origin, wording: false }, { origin: new URL(http).origin, wording: !mayFallBackToHttp(u.host) }]
}

/**
 * Looks for a Slandr instance at an address someone typed: "kestrel.lan", "https://slandr.app", "localhost:5173".
 * Returns { ok: true, origin, name, version, setupComplete, tooOld } or { ok: false, reason: 'unreachable' |
 * 'not-slandr' | 'bad-address' | 'http-only', origin? } ('http-only' carries the http origin that answered).
 * @param {(url: string, init: object) => Promise<Response>} fetch the main process's net.fetch, or a test's
 * @param {unknown} address
 */
export async function probeWith(fetch, address) {
  const tries = candidates(address)
  if (!tries) return { ok: false, reason: 'bad-address' }
  let lastReason = 'unreachable'
  for (const { origin, wording } of tries) {
    let info = null
    try {
      const res = await fetch(`${origin}/api/instance`, { bypassCustomProtocolHandlers: true, credentials: 'omit', signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } })
      if (res.ok) {
        const body = await res.json().catch(() => null)
        if (body?.instance && typeof body.instance.version === 'string') info = body.instance
      }
      if (!info) { if (!wording) lastReason = 'not-slandr'; continue }
    } catch {
      if (!wording) lastReason = 'unreachable'
      continue
    }
    if (wording) return { ok: false, reason: 'http-only', origin }
    return { ok: true, origin, name: info.name || new URL(origin).host, version: info.version, setupComplete: info.setupComplete !== false, tooOld: compareVersions(info.version, OLDEST_INSTANCE) < 0 }
  }
  return { ok: false, reason: lastReason }
}
