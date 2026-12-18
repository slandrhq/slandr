import { isAppPath } from '@slandr/shared'

/**
 * Where to go after signing in: ?next= when it's a path on this site, else Home (0.10.0, S55). Read as the browser will
 * read it, after decoding: one leading slash and no second (`//host` is another site), no backslash anywhere (a browser
 * reads `/\host` as `//host`), and no control character or whitespace (URL parsing drops a tab or a newline, so
 * `/<tab>/host` would become `//host`). The rule is the shared `isAppPath`, which page links use too (S74).
 */
export function nextPath(search: string) {
  const next = new URLSearchParams(search).get('next')
  return next && isAppPath(next) ? next : '/'
}

/**
 * The sign-in page's address for someone sent there from the page they're on (0.10.1): ?next= is the address the browser
 * shows, with its ?… and #… (a message's link comes back to that message). Not the router's location: in the middle of a
 * page change it can still be the page being left (in WebKit, as the tests run it, the new one was committed later), and a
 * session that ended then brought the person back, once signed in, to the channel before the one they had just opened.
 * A browser leaves a backslash raw in ?… and #… (never in the path, where it reads as /), and isAppPath refuses any, so
 * it's written %5C there (URLSearchParams reads it back as \).
 */
export function signInFrom(at: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location) {
  const raw = (s: string) => s.replace(/\\/g, '%5C')
  return `/login?next=${encodeURIComponent(`${at.pathname}${raw(at.search)}${raw(at.hash)}`)}`
}
