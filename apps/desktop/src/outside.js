// Addresses that leave the app (0.9.18): only a web or mail address goes to
// the system's browser or mail program. Anything else the operating system
// would hand to whatever claims its scheme (file:, a network share, a
// settings page, any program's own protocol), so it goes nowhere. A slandr://
// link is the app's own (links.js). No Electron here, so the tests can run it.
const OUT = new Set(['https:', 'http:', 'mailto:'])

/** 'open' for a web or mail address, 'app' for a slandr:// link, null for anything else (or not an address). */
export function outsideKind(url) {
  let scheme
  try { scheme = new URL(url).protocol } catch { return null }
  if (OUT.has(scheme)) return 'open'
  if (scheme === 'slandr:') return 'app'
  return null
}

/** An address's origin, or null when it isn't one. */
export function originOf(url) {
  try { return new URL(url).origin } catch { return null }
}
