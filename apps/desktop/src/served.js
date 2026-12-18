// What each instance's view was made to show (0.10.0 P1): the instance's own pages ('network') or the app's copy
// ('copy'). Decided once, as the view is made (callers.js's pagesOf), and kept for as long as that view lives, so the
// page that loaded and what the bridge lets it ask always agree: a marker read later, or instances.json changed, never
// turns a page that came from the network into one the bridge treats as the copy. The handler (client.js) answers the
// instance's client paths from the network only while its view was made so. Plain JavaScript, no Electron.
const kinds = new Map()

/** The instance's view was made to show this kind. */
export const settle = (origin, kind) => { kinds.set(origin, kind === 'network' ? 'network' : 'copy') }
/** The instance's view is gone. */
export const release = (origin) => { kinds.delete(origin) }
/** What the instance's client paths come from now: 'network' only while its view was made for its own pages. */
export const servedAs = (origin) => kinds.get(origin) ?? 'copy'

/**
 * How long a stand-in waits before it looks at its instance again (0.10.0 P1 fix round 2): `base` (30 s) the first
 * time; twice the last wait, up to `cap` (10 min), when the instance's own pages came back and failed again before they
 * loaded (a front page that answers while its own pages answer 503 would otherwise remake the view every 30 s).
 * Reset to `base` once its own pages load (views.js).
 * @param {number | undefined} previous the last wait
 * @param {boolean} failedAgain its own pages failed right after they came back
 */
export function standInWait(previous, failedAgain, base = 30_000, cap = 600_000) {
  if (!failedAgain || !Number.isFinite(previous) || previous < base) return failedAgain ? Math.min(base * 2, cap) : base
  return Math.min(previous * 2, cap)
}
