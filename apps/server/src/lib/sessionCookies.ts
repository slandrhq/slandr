import { tk } from '@slandr/shared'
import { config } from '../config.js'

/**
 * The same sign-in cookie sent twice (0.10.0, S62). Another site under the same domain (a department's pages beside
 * chat.uni.edu) can set a cookie for the whole domain with the session cookie's name, holding its own session: the
 * browser then sends both, and Better Auth reads one of them, so the person would be using the other site's account
 * without knowing. A request or a socket handshake that carries one of the cookies this server reads twice is refused
 * instead, whichever came first, and the refusal clears every copy it can (expireCopies). The header is read by hand:
 * cookie libraries keep one of the two and say nothing.
 *
 * Only the names this server reads count (fix round 1): on https Better Auth's cookies are __Host-better-auth.<name>,
 * on http better-auth.<name>. A sibling's cookies under any other name are never read, so they can't swap a session in,
 * and refusing them would let a sibling lock everyone out.
 */
const HTTPS = config.BETTER_AUTH_URL.startsWith('https://')
// (__Host- on https since its cookies were renamed, lib/auth.ts: a sibling can't set one of those at all)
export const READ_PREFIX = HTTPS ? '__Host-better-auth.' : 'better-auth.'

/** The names among this server's own cookies that this Cookie header carries more than once. */
export function duplicatedAuthCookies(header: string | string[] | undefined): string[] {
  if (!header) return []
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const part of (Array.isArray(header) ? header.join('; ') : header).split(';')) {
    const eq = part.indexOf('=')
    const name = (eq < 0 ? part : part.slice(0, eq)).trim()
    if (!name.startsWith(READ_PREFIX)) continue
    if (seen.has(name)) twice.add(name)
    seen.add(name)
  }
  return [...twice]
}

/** Whether this Cookie header carries one of this server's cookies more than once. */
export const duplicateAuthCookie = (header: string | string[] | undefined) => duplicatedAuthCookies(header).length > 0

// The instance's public host (where its pages are), and the domains above it a sibling could have set a cookie for
const HOST = (() => { try { return new URL(config.CLIENT_URL).hostname } catch { return 'localhost' } })()
const labels = HOST.split('.')
// (the host itself too, for a copy set with Domain=<host>, which is a cookie apart from the host-only one)
const DOMAINS = /^[\d.]+$|^\[|:/.test(HOST) || labels.length < 2 ? [] : [HOST, ...labels.slice(1, -1).map((_, i) => labels.slice(i + 1).join('.'))]

/**
 * Set-Cookie lines that expire every copy of these names this request could have carried: a cookie sent with a request
 * has a Path that is a prefix of the request's path, and a Domain that is the host or a domain above it. So each name is
 * expired for each of those paths (at most six), host-only and for the host and each domain above it (a browser ignores one for
 * a public suffix). A __Host- name can only be host-only at Path=/.
 */
export function expireCopies(names: string[], requestPath: string): string[] {
  const segments = requestPath.split('?')[0].split('/').filter(Boolean).slice(0, 5)
  const paths = ['/', ...segments.map((_, i) => `/${segments.slice(0, i + 1).join('/')}`)]
  // …and at /socket.io always (0.10.0, K1): a copy set there is sent only with the live connection's requests, never with
  // the page's, so the page's sign-out and refusals cleared every copy but that one and the connection stayed refused
  if (!paths.includes(SOCKET_PATH)) paths.push(SOCKET_PATH)
  const lines: string[] = []
  for (const name of names) {
    const secure = HTTPS || name.startsWith('__Secure-') || name.startsWith('__Host-') ? '; Secure' : ''
    if (name.startsWith('__Host-')) { lines.push(`${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`); continue }
    for (const path of paths) {
      lines.push(`${name}=; Max-Age=0; Path=${path}; HttpOnly; SameSite=Lax${secure}`)
      for (const domain of DOMAINS) lines.push(`${name}=; Max-Age=0; Path=${path}; Domain=${domain}; HttpOnly; SameSite=Lax${secure}`)
    }
  }
  return lines
}

const SOCKET_PATH = '/socket.io'
// The cookies of this server's a sibling could set a copy of (on http, where they have no __Host- prefix)
const SESSION_NAMES = ['session_token', 'session_data', 'dont_remember'].map((n) => `${READ_PREFIX}${n}`)

/**
 * Set-Cookie lines a sign-out sends besides Better Auth's (0.10.0, K1): every copy of the sign-in cookies at the live
 * connection's path, where a copy a sibling set is sent with nothing else the page asks and so is never seen twice there.
 * Nothing on https: a __Host- cookie can only be at Path=/.
 */
export const socketPathCopies = (): string[] => (HTTPS ? [] : expireCopies(SESSION_NAMES, SOCKET_PATH).filter((line) => line.includes(`Path=${SOCKET_PATH};`)))

/** What a refused request says (400 DUPLICATE_SESSION_COOKIE): what happened, and what to do. */
export const DUPLICATE_SESSION_COOKIE = tk('Your browser sent this site’s sign-in cookie twice, so neither was used. Another site under the same domain may have set one. This site has cleared them: sign in again.')
