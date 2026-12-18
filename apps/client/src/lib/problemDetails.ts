import { PROBLEM_ERRORS_MAX, problemRoute, scrubProblemLine, type ProblemDetails, type ProblemPageKind } from '@slandr/shared'
import { clientName } from './clientName'
import { compareVersions, isDesktopCopy } from './desktop'

/**
 * What Report a problem sends besides the person's words (0.9.19, part eleven), gathered as the dialog opens and shown
 * there exactly as it will be stored: Slandr's version, the browser or desktop app and its system, the window's size,
 * the theme, the page as a route with its ids taken out and its kind, the last few errors the app hit (0.10.0 to 0.10.2 also
 * sent which curves encryption used; 1.0.0 has no encrypted messages, so none). The errors
 * are kept in this tab's memory only (never stored), scrubbed as Health's Recent errors are (@slandr/shared's
 * scrubLogLine: tokens, codes in links, query strings, emails, addresses cut to their network); the server scrubs
 * them again with the same rules, so what's shown is what's kept.
 */

/** The kind of page a path is: never which server, channel or conversation. */
export function pageKind(path: string): ProblemPageKind {
  const p = (path.split(/[?#]/)[0] ?? '').split('/').filter(Boolean)
  const [a, b, c, d] = p
  if (!a || a === 'home') return 'home'
  if (a === 'channels') return d === 'settings' ? 'channel settings' : 'channel'
  if (a === 'dms') return 'conversation'
  if (a === 'settings') return 'account settings'
  if (a === 'admin') return 'instance admin'
  if (a === 'servers') {
    if (b === 'find') return 'find servers'
    if (c === 'settings') return 'server settings'
    if (c === 'media' || c === 'search' || c === 'events') return c
    return 'other'
  }
  if (a === 'friends' || a === 'mentions' || a === 'threads' || a === 'guide' || a === 'about') return a
  if (['login', 'register', 'forgot-password', 'reset-password', 'verified', 'sign-in', 'setup', 'reactivate', 'deactivated'].includes(a)) return 'sign-in'
  return 'other'
}

/**
 * An error's line as it's kept and sent: scrubbed (Health's rules, then, 0.9.19 part twelve, an address's host and every
 * long id), on one line, cut to its length.
 */
export const scrubError = (text: string) => scrubProblemLine(String(text))

/**
 * What's recorded of a thrown thing: its name and message, except a request the server refused (an ApiError), which is
 * only its status and code: its message can echo what was typed (a name taken, say), 0.9.19 part twelve.
 */
export function describeError(err: unknown, prefix = '') {
  if (err instanceof Error && err.name === 'ApiError' && typeof (err as { status?: unknown }).status === 'number') {
    const e = err as Error & { status: number; body?: Record<string, unknown> }
    const code = typeof e.body?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.body.code) ? ` ${e.body.code}` : ''
    return `${prefix}ApiError ${e.status}${code}`
  }
  return err instanceof Error ? `${prefix}${err.name}: ${err.message}` : `${prefix}${String(err)}`
}

let errors: ProblemDetails['errors'] = []

/** An error the app hit (a page that failed to draw, an uncaught error, a request that failed): the newest five kept. */
export function recordError(text: string, at = new Date()) {
  const line = scrubError(text)
  if (!line) return
  errors = [...errors, { at: at.toISOString(), text: line }].slice(-PROBLEM_ERRORS_MAX)
}

/** A request the server failed (a 5xx) or that got no answer: its method and route, never its query or ids. */
export function recordRequestError(method: string, path: string, status: number | null) {
  recordError(`${method.toUpperCase()} ${problemRoute(path)} failed: ${status ? `the server answered ${status}` : 'no answer'}`) // i18n-english: the problem report's details, for whoever reads them
}

/** The errors kept so far, oldest first. */
export const recentErrors = () => errors.map((e) => ({ ...e }))
export const clearRecentErrors = () => { errors = [] }

let watching = false
/** Errors the page itself didn't catch, recorded from now on (main.tsx, once). */
export function watchErrors() {
  if (watching || typeof window === 'undefined') return
  watching = true
  window.addEventListener('error', (e) => recordError(e.error instanceof Error ? describeError(e.error) : e.message))
  window.addEventListener('unhandledrejection', (e) => recordError(describeError(e.reason, 'Unhandled: ')))
}

/**
 * A change of this device's to an encrypted conversation's keys the instance keeps refusing (0.10.0 E3-3, the
 * conversation's state 5): the instance's short reason, which a report carries; null once it's gone
 */
const refusedChanges = new Map<string, string>()
export function noteRefusedChange(channelId: string, why: string | null) {
  if (why) refusedChanges.set(channelId, why)
  else refusedChanges.delete(channelId)
}
/** The newest of them, when it's one of the instance's words (a report's details take nothing else) */
const lastRefused = () => {
  const why = [...refusedChanges.values()].pop()
  return why && /^[a-z]{1,20}$/.test(why) ? why : null
}

/** The first Slandr whose server takes `curves` in the details: 0.9.19 to 0.9.21 refuse a field they don't know (400). */
export const CURVES_SINCE = '0.10.0'

/**
 * Whether the details may carry `curves` (0.10.0 E3-1, fix round 1). The instance's own pages are its own build, so
 * always; the desktop app's copy of the client talks to older instances too, so only when the instance says it runs
 * 0.10.0 or later (its version as the app already knows it, `/api/instance`). An instance that hasn't said gets none.
 */
export function mayCarryCurves(copy: boolean, instanceVersion: string | null | undefined) {
  return !copy || (!!instanceVersion && compareVersions(instanceVersion, CURVES_SINCE) >= 0)
}

/** The details as a report would send them now; `instanceVersion` is the instance's, as the app knows it. */
export function gatherDetails(instanceVersion?: string | null): ProblemDetails {
  // (0.10.0 E3-3: `keysRefused`, 0.10.0's too, goes behind the same gate)
  const newer = mayCarryCurves(isDesktopCopy(), instanceVersion)
  const root = document.documentElement
  const path = window.location.pathname
  return {
    version: __SLANDR_CLIENT_VERSION__,
    client: clientName(),
    screen: { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight), scale: Math.round((window.devicePixelRatio || 1) * 100) / 100 },
    theme: [root.dataset.theme, root.dataset.density].filter(Boolean).join(', ').slice(0, 60) || 'unknown',
    route: problemRoute(path),
    page: pageKind(path),
    errors: recentErrors(),
    // (0.10.0 E3-3: the instance's reason for refusing this device's change to a conversation's keys, the latest one)
    ...(newer && lastRefused() ? { keysRefused: lastRefused()! } : {}),
  }
}
