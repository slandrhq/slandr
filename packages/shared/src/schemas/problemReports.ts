// Report a problem (0.9.19, part eleven): a sibling of 0.9.16's Report a call
// problem, for anything in the app. The person's own words, a few technical
// details their device gathered (Slandr's version, the browser or desktop app
// and its system, the window's size, the theme, the page as a route with its
// ids taken out, the last few errors the app hit, scrubbed), and the last
// things they did in the app as a trail of kinds (opened a channel, pressed
// Send), never what they wrote, whom or where. Everything is shown to them as
// it will be stored before they send it.

import { z } from 'zod'
import { scrubLogLine } from '../logScrub.js'
import { tk } from '../i18n/index.js'

/** The person's own words, at most. */
export const PROBLEM_REPORT_WORDS_MAX = 2000
/** How long a report is kept before the daily retention sweep deletes it. */
export const PROBLEM_REPORT_DAYS = 30
/** Reports one person can send in an hour (always on: each one lands in front of the Admins). */
export const PROBLEM_REPORTS_PER_HOUR = 10
/** The trail's length: the last this many actions, kept in memory on the device only. */
export const PROBLEM_TRAIL_MAX = 20
/** The errors the app hit, the newest this many. */
export const PROBLEM_ERRORS_MAX = 5
/** An error's line, at most (the server's Recent errors cut theirs at 1,000). */
export const PROBLEM_ERROR_MAX = 500

/**
 * The kinds of page a trail entry or the report names: a page's kind, never which one (no server, channel or
 * conversation is named, only that it was one).
 */
export const PROBLEM_PAGE_KINDS = [
  'home', 'channel', 'channel settings', 'conversation', 'account settings', 'server settings', 'instance admin',
  'media', 'search', 'events', 'find servers', 'friends', 'mentions', 'threads', 'guide', 'about', 'sign-in', 'other',
] as const
export type ProblemPageKind = (typeof PROBLEM_PAGE_KINDS)[number]
/**
 * A page's kind as it's shown (0.10.0 R): 'instance admin' stays the value that's kept and sent (installed apps send it),
 * and reads as the panel's name; every other kind reads as it's kept.
 */
export const problemPageName = (page: string) => (page === 'instance admin' ? 'Control panel' : page) // i18n-english: shown as the value is kept, like the other kinds

/** What the trail records, from a handful of places in the app (lib/actionTrail.ts). */
export const PROBLEM_TRAIL_KINDS = ['page', 'channel', 'conversation', 'settings', 'send', 'upload', 'call-join', 'call-leave', 'react'] as const
export type ProblemTrailKind = (typeof PROBLEM_TRAIL_KINDS)[number]

/** A trail entry in words, as the dialog and Instance admin → Problem reports show it (phrases for the catalog, translated there; the GitHub issue keeps them in English). */
export const PROBLEM_TRAIL_WORDS: Record<ProblemTrailKind, string> = {
  page: tk('Opened a page'),
  channel: tk('Opened a channel'),
  conversation: tk('Opened a conversation'),
  settings: tk('Opened settings'),
  send: tk('Pressed Send'),
  upload: tk('Uploaded a file'),
  'call-join': tk('Joined a call'),
  'call-leave': tk('Left a call'),
  react: tk('Reacted'),
}

/**
 * The words a route's segment may keep (every other segment is `:id`): the app's own route words and its settings
 * sections. A segment that isn't one of them (a server's slug, an invite's code, a module's page) is taken out, on the
 * device and again by the server, which trusts nothing the device scrubbed.
 */
export const PROBLEM_ROUTE_WORDS = new Set([
  'about', 'admin', 'access', 'audit', 'backups', 'badges', 'call-reports', 'problem-reports', 'email', 'encryption', 'health', 'errors',
  'messages', 'reports', 'reset-requests', 'roles', 'safety', 'servers', 'sign-in', 'storage', 'themes', 'users', 'voice',
  'bots', 'channels', 'settings', 'deactivated', 'dms', 'call', 'search', 'forgot-password', 'friend', 'friends', 'guide',
  'home', 'i', 'import', 'login', 'mentions', 'reactivate', 'register', 'removed', 'reset-password', 's', 'events', 'media',
  'welcome', 'find', 'setup', 'provider', 'threads', 'verified',
  // Account settings' sections
  'profile', 'security', 'appearance', 'accessibility', 'notifications', 'privacy', 'sessions', 'install', 'computer',
  // Server settings' sections
  'overview', 'theme', 'members', 'emoji', 'invites', 'webhooks', 'export', 'onboarding', 'bans',
  // A channel's
  'permissions', 'tags',
  // The API's own words, for a failed request's line
  'api', 'auth', 'me', 'messages', 'reactions', 'attachments', 'pins', 'thread', 'members', 'instance', 'pages', 'files', 'join', 'read',
  'download', 'home-cards', 'gifs', 'sounds', 'soundboard', 'polls', 'votes', 'posts', 'access', 'link-previews', 'status', 'presence', 'versions',
])

/** A route with everything that could name something taken out: "/channels/:id/:id", "/settings/voice". */
export function problemRoute(path: string) {
  const bare = path.split(/[?#]/)[0] ?? ''
  const parts = bare.split('/').filter(Boolean).slice(0, 8).map((p) => (PROBLEM_ROUTE_WORDS.has(p) ? p : ':id'))
  return `/${parts.join('/')}`
}

// An address with its host: the host goes, its path is a route (0.9.19, part twelve)
const URL_IN_LINE = /\bhttps?:\/\/[^\s"'<>()]+/gi
// A UUID; and any other id: a run of 8 or more letters and digits (between - or . : a Vite chunk keeps its readable
// name, `ChatPage-‹id›`) with two digits or more mixed in (one, from 16 characters on), never an all-capitals code (`ERR_HTTP2_PROTOCOL_ERROR`) or a
// word (`getElementById`, `CamelCase`), which have none
const UUID_IN_LINE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const SEGMENT = /(?<![A-Za-z0-9_‹›])[A-Za-z0-9_]{8,}(?![A-Za-z0-9_‹›])/g
// (a long one, 16 characters or more, needs only one digit; JavaScript's own names stay: Float32Array, base64url…)
const JS_NAME = /^(?:(?:Big)?(?:Int|Uint|Float)\d+(?:Clamped)?Array|base(?:64|32|16)(?:url)?|ECMAScript\d+|ES\d{4}|utf(?:8|16|32)(?:le|be)?|sha\d+|md5)$/i
const looksLikeId = (s: string) => /[A-Za-z]/.test(s) && (s.match(/\d/g)?.length ?? 0) >= (s.length >= 16 ? 1 : 2) && !/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(s) && !JS_NAME.test(s)

/**
 * One of a problem report's error lines as it's kept (0.9.19, part twelve), on the device and again by the server:
 * Health's rules (scrubLogLine: tokens, codes, query strings, emails, addresses), and then an address's host as ‹host›
 * with its path through problemRoute, every UUID and other id (two digits or more among letters) as ‹id›, on one line,
 * cut to PROBLEM_ERROR_MAX.
 * Scrubbing a scrubbed line changes nothing.
 */
export function scrubProblemLine(text: string) {
  const routed = String(text).replace(URL_IN_LINE, (url) => {
    let path = '/'
    try { path = new URL(url).pathname } catch { /* not one that parses: its host goes all the same */ }
    return `‹host›${problemRoute(path) === '/' ? '' : problemRoute(path)}`
  })
  return scrubLogLine(routed).replace(UUID_IN_LINE, '‹id›').replace(SEGMENT, (s) => (looksLikeId(s) ? '‹id›' : s)).replace(/\s+/g, ' ').trim().slice(0, PROBLEM_ERROR_MAX)
}

/** A trail's time as it's kept: to the minute (0.9.19, part twelve), so the trail says the order and roughly when, no more. */
export const toTheMinute = (at: string) => {
  const t = Date.parse(at)
  return Number.isFinite(t) ? new Date(Math.floor(t / 60_000) * 60_000).toISOString() : at
}

/** Which code did the encryption's curves on the page (0.10.0 E3-1 to 0.10.2): the browser's, or built in. Kept so stored reports still read */
export const PROBLEM_CURVES = ['web-crypto', 'noble'] as const
export type ProblemCurves = typeof PROBLEM_CURVES[number]
/** How a report's details name each, in English (an issue's lines; the app translates its own) */
export const PROBLEM_CURVES_WORDS: Record<ProblemCurves, string> = { 'web-crypto': 'Web Crypto', noble: 'Built in (Web Crypto refused a key)' }

const Text = (max: number) => z.string().trim().max(max)
const At = z.string().datetime()

export const ProblemDetailsSchema = z.object({
  // Slandr's version as this app has it ("0.9.19")
  version: Text(40),
  // The browser or the desktop app, its version, and the system ("Firefox 145 on Linux", "Slandr desktop 0.9.19 (Chrome 140) on Windows")
  client: Text(200),
  // The window's size in CSS pixels, and its pixel ratio
  screen: z.object({ width: z.number().int().min(0).max(100_000), height: z.number().int().min(0).max(100_000), scale: z.number().min(0).max(16) }).strict(),
  // The theme as chosen ("dark", "Papyrus"), and whether the page was drawn light or dark
  theme: Text(60),
  // The page as a route, ids taken out (problemRoute), and its kind
  route: Text(200),
  page: z.enum(PROBLEM_PAGE_KINDS),
  // The last few errors the app hit, oldest first, scrubbed as Health's Recent errors are
  errors: z.array(z.object({ at: At, text: Text(PROBLEM_ERROR_MAX) }).strict()).max(PROBLEM_ERRORS_MAX),
  // Which code did the curves for encrypted conversations on the page (0.10.0 E3-1 to 0.10.2), from an app of then:
  // 1.0.0's sends none
  curves: z.enum(PROBLEM_CURVES).optional(),
  // The instance's short reason for refusing this device's change to an encrypted conversation's keys, when it keeps
  // refusing it (0.10.0 E3-3: BAD_COMMIT's `why`, a word like "member" or "copied")
  keysRefused: z.string().regex(/^[a-z]{1,20}$/).optional(),
}).strict()
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>

export const ProblemTrailSchema = z.array(z.object({ at: At, kind: z.enum(PROBLEM_TRAIL_KINDS), page: z.enum(PROBLEM_PAGE_KINDS) }).strict()).max(PROBLEM_TRAIL_MAX)
export type ProblemTrail = z.infer<typeof ProblemTrailSchema>

/** POST /api/problem-reports */
export const CreateProblemReportSchema = z.object({
  words: Text(PROBLEM_REPORT_WORDS_MAX).min(1),
  details: ProblemDetailsSchema,
  trail: ProblemTrailSchema,
}).strict()
export type CreateProblemReport = z.infer<typeof CreateProblemReportSchema>

/** A report as Instance admin → Problem reports shows it (GET /api/instance/problem-reports). */
export interface ProblemReportView {
  id: string
  createdAt: string
  // When an Admin first opened the page with it on; null: new
  readAt: string | null
  from: { id: string | null; name: string }
  words: string
  details: ProblemDetails
  trail: ProblemTrail
}

/**
 * Send to Slandr's developers (Instance admin → Problem reports): the public repository a prefilled issue opens on,
 * as "owner/name". Slandr's public repository names its own; a copy that names none (empty) hides the button.
 */
export const SLANDR_ISSUES_REPOSITORY: string = 'slandrhq/slandr'

/**
 * The issue Send to Slandr's developers opens: the technical details and the trail only, never the person's words, name
 * or anything naming them (the Admin can add words in the form GitHub shows). Null while there's no repository.
 *
 * (1.0.0) The repository's new-issue page is its bug form only (.github/ISSUE_TEMPLATE/bug.yml, blank issues off): the
 * link names the form (`template`) and fills its fields by their ids, since a form ignores `body` and, with blank issues
 * off, a link without `template` can land on the template chooser.
 */
export function problemIssueUrl(r: Pick<ProblemReportView, 'details' | 'trail'>, repository = SLANDR_ISSUES_REPOSITORY) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) return null
  // Short enough for GitHub to take as a link (0.9.19, part twelve): each error line cut shorter, then the oldest left
  // out, until the whole address is under ISSUE_URL_MAX bytes
  for (const [cut, keep] of [[PROBLEM_ERROR_MAX, PROBLEM_ERRORS_MAX], [240, PROBLEM_ERRORS_MAX], [120, PROBLEM_ERRORS_MAX], [120, 2], [80, 0]] as const) {
    const url = issueUrl(r, repository, cut, keep)
    if (url.length <= ISSUE_URL_MAX) return url
  }
  return issueUrl(r, repository, 0, 0)
}
/** The longest a prefilled issue's address is let be (GitHub refuses some past about 8,000). */
export const ISSUE_URL_MAX = 7500
/** The bug form the link opens, and the ids of the fields it fills (bug.yml's own; a unit test holds them to it). */
export const ISSUE_TEMPLATE = 'bug.yml'
export const ISSUE_FIELDS = ['what', 'steps', 'version', 'where', 'report'] as const
/** bug.yml's "Where it happens", from the app's name (clientName): only where it says for sure. */
function issueWhere(client: string) {
  if (/^Slandr desktop /.test(client)) return 'In the desktop app'
  if (/, installed app on (iOS|Android)$/.test(client)) return 'In the installed app on a phone'
  if (!client || /installed app/.test(client)) return null
  return 'In the browser'
}
function issueUrl(r: Pick<ProblemReportView, 'details' | 'trail'>, repository: string, cut: number, keep: number) {
  const d = r.details
  const errors = keep ? d.errors.slice(-keep) : []
  // What happened: the errors, under a line for the Admin's own words
  const what = [
    '<!-- Sent from an instance’s Problem reports. Describe what went wrong here; the person’s own words were left out. -->',
    '',
    '### Errors the app hit',
    ...(errors.length ? errors.map((e) => `- ${e.text.replace(/\s+/g, ' ').slice(0, cut)}`) : [d.errors.length ? `- ${d.errors.length} left out for length` : '- None']),
  ]
  // In order only: no times (0.9.19, part twelve)
  const steps = [
    '### What they did before (oldest first)',
    // (only the table's own kinds: a step named "constructor" or "toString" is as unknown as any other, shown by its name)
    ...(r.trail.length ? r.trail.map((step, i) => `${i + 1}. ${Object.prototype.hasOwnProperty.call(PROBLEM_TRAIL_WORDS, step.kind) ? PROBLEM_TRAIL_WORDS[step.kind as keyof typeof PROBLEM_TRAIL_WORDS] : step.kind} (${problemPageName(step.page)})`) : ['- Nothing recorded']),
  ]
  const report = [
    '### Technical details',
    `- Slandr: ${d.version || 'unknown'}`,
    `- App: ${d.client || 'unknown'}`,
    `- Window: ${d.screen.width} × ${d.screen.height} at ${d.screen.scale}×`,
    `- Theme: ${d.theme || 'unknown'}`,
    `- Page: ${problemPageName(d.page)} (${d.route})`,
    ...(d.curves ? [`- Encryption curves: ${PROBLEM_CURVES_WORDS[d.curves]}`] : []),
    ...(d.keysRefused ? [`- Encryption change refused by the instance: ${d.keysRefused}`] : []),
  ]
  const title = `Problem report: ${problemPageName(d.page)} on ${d.client || 'an unknown app'}`.slice(0, 200)
  const query = new URLSearchParams({ template: ISSUE_TEMPLATE, title, what: what.join('\n'), steps: steps.join('\n') })
  if (d.version) query.set('version', d.version.slice(0, 100))
  const where = issueWhere(d.client || '')
  if (where) query.set('where', where)
  query.set('report', report.join('\n'))
  return `https://github.com/${repository}/issues/new?${query.toString()}`
}
