// Removing an instance from this computer (0.10.0 DA, S106 d and DA-D5): what's asked of the instance and what's dropped
// from the app's own files. Plain JavaScript, no Electron, so its tests run in plain Node; bridge.js does the rest (the
// origin's storage, the HTTP and code caches, the keys but the device's mark).

/** How long the instance gets to end the session before the app stops waiting for an answer (it never waits to remove). */
export const SIGN_OUT_TIMEOUT_MS = 5000

/**
 * Which of the host's cookies are this instance's (fix round 1): cookies tell schemes apart only by Secure, and ports
 * not at all. An https instance's are the Secure ones, and the others too unless this computer also knows the http
 * instance on that host; an http instance's are only the ones that aren't Secure (so removing http://kestrel.lan leaves
 * https://kestrel.lan signed in, and its sign-out never carries the https one's token, even on a loopback address,
 * which Chromium counts as secure). Two instances on one host and two ports can't be told apart (S124).
 * @param {string} origin the instance being removed
 * @param {{ name: string, secure?: boolean }[]} cookies what the session holds for its address
 * @param {string[]} others the origins of the other instances this computer knows
 */
export function ownCookies(origin, cookies, others = []) {
  let u
  try { u = new URL(origin) } catch { return [] }
  const list = Array.isArray(cookies) ? cookies.filter((c) => c && typeof c.name === 'string') : []
  if (u.protocol === 'http:') return list.filter((c) => !c.secure)
  const httpTwin = others.some((o) => { try { const t = new URL(o); return t.protocol === 'http:' && t.hostname === u.hostname } catch { return false } })
  return list.filter((c) => c.secure || !httpTwin)
}

/**
 * The request that ends this computer's session on the instance: POST <origin>/api/auth/sign-out with the session's
 * cookies (read from the app's session before they're cleared) and the instance's own Origin, as its page would send.
 * Null when there's nothing to end (no cookies) or the origin isn't an instance's.
 * @param {string} origin
 * @param {{ name: string, value: string }[]} cookies the cookies the app holds for `${origin}/api/auth/sign-out`
 */
export function signOutRequest(origin, cookies) {
  let o
  try {
    const u = new URL(origin)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    o = u.origin
  } catch { return null }
  const jar = (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string' && c.name && !/[;\r\n]/.test(c.name + c.value))
    .map((c) => `${c.name}=${c.value}`)
  if (!jar.length) return null
  return {
    url: `${o}/api/auth/sign-out`,
    init: {
      method: 'POST',
      bypassCustomProtocolHandlers: true,
      credentials: 'omit',
      headers: { cookie: jar.join('; '), origin: o, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
    },
  }
}

/**
 * The look without this instance's own theme (the client keeps one per instance origin, `instanceThemes`), or null
 * when there's none to drop.
 * @param {unknown} appearance the appearance section as kept
 * @param {string} origin
 */
export function withoutInstanceTheme(appearance, origin) {
  const themes = appearance && typeof appearance === 'object' ? appearance.instanceThemes : null
  if (!themes || typeof themes !== 'object' || !Object.hasOwn(themes, origin)) return null
  const rest = { ...themes }
  delete rest[origin]
  return { ...appearance, instanceThemes: rest }
}
