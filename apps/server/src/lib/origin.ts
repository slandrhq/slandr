import { tk } from '@slandr/shared'
import { config } from '../config.js'
import { bearerToken } from './bots.js'

/**
 * Where a request comes from (0.10.0, S19): a page on another site, or another address under the same domain (a
 * university's department pages beside chat.uni.edu), gets the person's session cookie sent along with a form, an
 * upload or a script's simple request, and the WebSocket handshake. Writes made that way are refused before anything is
 * read, and so is such a handshake.
 *
 * One rule for HTTP and the socket. A request that carries a session cookie and no bot or demo token is refused when:
 *  - its Origin is another site or address than the instance's own (normalized: scheme, host lower-cased, default
 *    port dropped), or Origin is the word `null` (a sandboxed frame, a data: page, some redirects); or
 *  - it has no Origin and Sec-Fetch-Site says `cross-site` or `same-site` (a browser or an extension that dropped it).
 * With neither header it passes (no browser sends a write that way; a script with a copied cookie keeps working, and the
 * API docs point scripts at bot tokens).
 *
 * The instance's own: CLIENT_URL (where its pages are) and BETTER_AUTH_URL (the API's own address; the same one behind
 * nginx), the origins Better Auth trusts as well (lib/auth.ts).
 */

/** An origin as a browser writes it, or null for anything that isn't an http(s) URL. */
export function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

/** The instance's own origins: its pages' and its API's (usually the same). */
export const OWN_ORIGINS: readonly string[] = [...new Set([config.CLIENT_URL, config.BETTER_AUTH_URL].map(normalizeOrigin).filter((o): o is string => !!o))]

type Headers = Record<string, string | string[] | undefined>

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value.join(', ') : value)

/** Whether the headers say another site or address sent this (see above). Origin wins over Sec-Fetch-Site. */
export function fromElsewhere(headers: Headers): boolean {
  const origin = one(headers.origin)
  if (origin !== undefined) {
    // (a header sent twice comes joined with a comma and is no origin at all)
    const normal = origin === 'null' ? null : normalizeOrigin(origin)
    return !normal || !OWN_ORIGINS.includes(normal)
  }
  const site = one(headers['sec-fetch-site'])?.trim().toLowerCase()
  return site === 'cross-site' || site === 'same-site'
}

/** Whether a request (or a handshake) would be signed in by a cookie: it carries one and no bot or demo token. */
export const cookieSignedIn = (headers: Headers) => !!one(headers.cookie) && !bearerToken(headers as { authorization?: string | string[] })

/** What a refused write or handshake says: it came from a page that isn't this instance's. */
export const FOREIGN_ORIGIN = tk('This came from a page that isn’t this instance’s, so it wasn’t done. Open the app at its own address and try again.')

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * A write to Slandr's API that another site or address sent with the person's cookie. Better Auth's own routes
 * (/api/auth/) have its check instead, which lib/auth.ts keeps on in every mode.
 */
export function foreignWrite(method: string, url: string, headers: Headers): boolean {
  if (SAFE.has(method.toUpperCase())) return false
  if (!url.startsWith('/api/') || url.startsWith('/api/auth/')) return false
  return cookieSignedIn(headers) && fromElsewhere(headers)
}

/** A socket handshake (always a GET) that another site or address sent with the person's cookie. */
export const foreignHandshake = (headers: Headers) => cookieSignedIn(headers) && fromElsewhere(headers)
