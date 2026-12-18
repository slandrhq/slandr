import type { LimitName } from './rateLimit.js'

/**
 * Which of Better Auth's endpoints answer over HTTP (0.10.0, S61). Better Auth opens every endpoint it has, and some Slandr
 * never uses hand out what they shouldn't: a provider's access token (get-access-token, refresh-token, account-info), the
 * list of sessions with their tokens, sign-outs that skip Slandr's own steps, a password check with no count. Only the
 * ones the web app, the desktop app and Slandr's own flows call are open (method and path); every other answers 404 in
 * routes/auth before Better Auth runs. A module's Better Auth plugin keeps all of its own paths.
 *
 * An allowlist, not Better Auth's disabledPaths: that matches exact paths only (/reset-password/:token slipped past it),
 * and an endpoint a Better Auth upgrade adds stays closed until someone opens it here. test/unit/auth-paths.test.mjs fails
 * when Better Auth has an endpoint on neither list, so an upgrade has to choose.
 */

/** Open: what the app calls (lib/auth-client.ts and the pages), the email links, and the providers' callbacks. */
export const OPEN_AUTH_PATHS: readonly (readonly [method: 'GET' | 'POST', path: string])[] = [
  ['GET', '/get-session'],
  ['POST', '/sign-up/email'], ['POST', '/sign-in/email'], ['POST', '/sign-in/social'], ['POST', '/sign-out'],
  // A provider's way back: GET, or POST for a provider that answers with a form (form_post)
  ['GET', '/callback/:id'], ['POST', '/callback/:id'],
  ['GET', '/verify-email'], ['POST', '/send-verification-email'],
  ['POST', '/request-password-reset'], ['POST', '/reset-password'],
  ['POST', '/change-password'], ['POST', '/change-email'], ['POST', '/update-user'], ['POST', '/delete-user'],
  ['POST', '/link-social'], ['POST', '/unlink-account'],
  ['POST', '/two-factor/enable'], ['POST', '/two-factor/disable'], ['POST', '/two-factor/verify-totp'],
  ['POST', '/two-factor/verify-backup-code'], ['POST', '/two-factor/generate-backup-codes'],
  ['GET', '/passkey/generate-register-options'], ['POST', '/passkey/verify-registration'],
  ['GET', '/passkey/generate-authenticate-options'], ['POST', '/passkey/verify-authentication'],
  ['GET', '/passkey/list-user-passkeys'], ['POST', '/passkey/update-passkey'], ['POST', '/passkey/delete-passkey'],
  // Where Better Auth sends a browser after an error, and its health answer
  ['GET', '/error'], ['GET', '/ok'],
]

/**
 * Each open path's limit (0.10.0, K1c): a name in lib/rateLimit.ts's LIMITS, counted per account when signed in and per
 * address when not (routes/auth), or null for the API's own ceiling alone: the session the app asks for at every start
 * (a lecture hall opening it at once was refused at the 101st under Better Auth's limiter, which counted per address),
 * signing out, a provider's way back (its sign-in was counted when it began) and Better Auth's error and health pages.
 * Better Auth's own limiter is off: it counted every path per address. test/unit/auth-paths.test.mjs fails when an
 * open path has no entry here. A module's own paths: authModule.
 */
export const AUTH_LIMITS: Readonly<Record<string, LimitName | null>> = {
  'GET /get-session': null,
  'POST /sign-up/email': 'signUp',
  'POST /sign-in/email': 'signInEmail',
  'POST /sign-in/social': 'signInProvider',
  'POST /sign-out': null,
  'GET /callback/:id': null,
  'POST /callback/:id': null,
  'GET /verify-email': 'authLink',
  // (signed in only since 0.10.0 K4, so per account: a campus's people on one address asking on their first day)
  'POST /send-verification-email': 'authAccount',
  'POST /request-password-reset': 'resetRequest',
  'POST /reset-password': 'authLink',
  'POST /change-password': 'changePassword',
  'POST /change-email': 'changeEmail',
  'POST /update-user': 'authAccount',
  'POST /delete-user': 'deleteUser',
  'POST /link-social': 'linkSocial',
  'POST /unlink-account': 'authAccount',
  'POST /two-factor/enable': 'authAccount',
  'POST /two-factor/disable': 'authAccount',
  'POST /two-factor/verify-totp': 'signInStep',
  'POST /two-factor/verify-backup-code': 'signInStep',
  'POST /two-factor/generate-backup-codes': 'authAccount',
  'GET /passkey/generate-register-options': 'authAccount',
  'POST /passkey/verify-registration': 'authAccount',
  'GET /passkey/generate-authenticate-options': 'signInStep',
  'POST /passkey/verify-authentication': 'signInStep',
  'GET /passkey/list-user-passkeys': 'authAccount',
  'POST /passkey/update-passkey': 'authAccount',
  'POST /passkey/delete-passkey': 'authAccount',
  'GET /error': null,
  'GET /ok': null,
}

/**
 * The limits of signing up and signing in, counted per address whoever is signed in (fix round 1): a session cookie or a
 * bot's token on the request must not move them to that account's own count (each new account's cookie in turn gave
 * one address another 25 sign-ups, and a spray a fresh count). The rest of AUTH_LIMITS count per account when signed in.
 */
export const SIGNED_OUT_LIMITS: ReadonlySet<LimitName> = new Set<LimitName>(['signUp', 'signUpInvite', 'signInEmail', 'signInProvider', 'signInStep', 'resetRequest', 'authLink', 'authModule'])

/**
 * What each open path asks besides its limit (0.10.0, K4): the sign-up check (lib/signUpCheck.ts) for one that makes an
 * account (`sign-up`) or mails a reset link to a typed address (`reset`), its answer in the X-Slandr-Check header and
 * checked before the path's limit, the counts and Better Auth; `signed-in` for one that mails a typed address only for
 * the account asking, to its own address (the confirmation link: signed out it mailed any unconfirmed address, W1 N2);
 * `{ skip }` for one that makes an account or mails a typed address and isn't asked, with why; null for the rest, which
 * do neither. Every open path has an entry (test/unit/sign-up-check-paths.test.mjs), so a path opened later says which.
 */
export type AuthCheck = 'sign-up' | 'reset' | 'signed-in'
export const AUTH_CHECKS: Readonly<Record<string, AuthCheck | { skip: string } | null>> = {
  'GET /get-session': null,
  // (skipped while the instance isn't set up: the setup code is first-run setup's check, with its own limit, setupCode)
  'POST /sign-up/email': 'sign-up',
  'POST /sign-in/email': null,
  'POST /sign-in/social': { skip: "A provider's sign-up: the provider's own page is its check, and an idToken sign-in that would make an account here is refused (lib/auth.ts)" },
  'POST /sign-out': null,
  'GET /callback/:id': { skip: "A provider's way back, where a provider's sign-up makes its account: the provider's page was its check" },
  'POST /callback/:id': { skip: 'As GET /callback/:id, for a provider that answers with a form' },
  'GET /verify-email': null,
  'POST /send-verification-email': 'signed-in',
  'POST /request-password-reset': 'reset',
  'POST /reset-password': null,
  'POST /change-password': null,
  'POST /change-email': { skip: "Signed in, with the account's password: mails the new address, counted per account (changeEmail) and per address" },
  'POST /update-user': null,
  'POST /delete-user': null,
  'POST /link-social': null,
  'POST /unlink-account': null,
  'POST /two-factor/enable': null,
  'POST /two-factor/disable': null,
  'POST /two-factor/verify-totp': null,
  'POST /two-factor/verify-backup-code': null,
  'POST /two-factor/generate-backup-codes': null,
  'GET /passkey/generate-register-options': null,
  'POST /passkey/verify-registration': null,
  'GET /passkey/generate-authenticate-options': null,
  'POST /passkey/verify-authentication': null,
  'GET /passkey/list-user-passkeys': null,
  'POST /passkey/update-passkey': null,
  'POST /passkey/delete-passkey': null,
  'GET /error': null,
  'GET /ok': null,
}

/** Closed, each on purpose (the unit test reads this list too). */
export const CLOSED_AUTH_PATHS: readonly string[] = [
  // A provider's tokens and accounts: Slandr reads them inside the server only (lib/discordRoles's getAccessToken)
  '/get-access-token', '/refresh-token', '/account-info', '/list-accounts',
  // Sessions: Slandr's own Sessions routes (routes/users) sign devices out with every step that goes with it
  '/list-sessions', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions', '/update-session',
  // A password check with nothing done: an oracle beside the counted ones (lib/passwordChecks)
  '/verify-password',
  // 2FA by email, which Slandr doesn't use, and the authenticator's secret read with a password alone (S59)
  '/two-factor/get-totp-uri', '/two-factor/send-otp', '/two-factor/verify-otp',
  // Delete account by an emailed link, which Slandr doesn't send, and Better Auth's own reset-link page (Slandr's reset
  // emails go to the app's page, which posts /reset-password)
  '/delete-user/callback', '/reset-password/:token',
]

/**
 * What a deactivated account may not change (0.10.0 F9, "W0-4, extended"; F9-D1: every deactivated account, an Admin's
 * deactivation or its own). It can sign in, but only to reach what brings it back (middleware/requireAuth's
 * requireSignedIn), so its session reached Better Auth's account paths too: an account an Admin deactivated for abuse
 * renamed itself (the new name on every message it ever posted), changed its email away from the address the Admins knew
 * it by, and added a provider or a passkey the ban's signals didn't hold. These answer 403 DEACTIVATED in routes/auth,
 * before the path's limit or Better Auth. Still open to it: the session, signing in and out, changing its password,
 * a reset, confirming an email, its passkeys' list, and deleting the account (each a way out or a way back).
 * test/unit/auth-paths.test.mjs: every one is an open path.
 */
export const DEACTIVATED_CLOSED: readonly (readonly [method: 'GET' | 'POST', path: string])[] = [
  ['POST', '/update-user'], ['POST', '/change-email'], ['POST', '/link-social'], ['POST', '/unlink-account'],
  ['GET', '/passkey/generate-register-options'], ['POST', '/passkey/verify-registration'],
  ['POST', '/passkey/update-passkey'], ['POST', '/passkey/delete-passkey'],
  ['POST', '/two-factor/enable'], ['POST', '/two-factor/disable'], ['POST', '/two-factor/generate-backup-codes'],
]

const pattern = (path: string) => new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/:[^/]+/g, '/[^/]+')}$`)
const OPEN = OPEN_AUTH_PATHS.map(([method, path]) => ({ method, re: pattern(path) }))
const modulePatterns = new Map<string, RegExp>()
const modulePattern = (path: string) => modulePatterns.get(path) ?? modulePatterns.set(path, pattern(path)).get(path)!

/**
 * The limit a request to Better Auth counts against (AUTH_LIMITS), or null for the API's ceiling alone. A module's own
 * paths count against authModule. An open path missing from AUTH_LIMITS counts against authAccount (the unit test
 * fails on one first).
 */
export function authLimitOf(method: string, path: string, modulePaths: ReadonlySet<string>): LimitName | null {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path
  for (const own of modulePaths) if (own === p || modulePattern(own).test(p)) return 'authModule'
  const m = method.toUpperCase()
  const open = OPEN_AUTH_PATHS.find(([om], i) => om === m && OPEN[i].re.test(p))
  if (!open) return 'authAccount'
  const name = AUTH_LIMITS[`${open[0]} ${open[1]}`]
  return name === undefined ? 'authAccount' : name
}

/**
 * Whether a request to Better Auth may go on: its method and its path under /api/auth (as the URL it's handed is
 * parsed, a trailing slash left off). A module's own paths, any method.
 */
export function authPathOpen(method: string, path: string, modulePaths: ReadonlySet<string>): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path
  // (a module's path may have parameters too: /sso/saml2/callback/:providerId)
  for (const own of modulePaths) if (own === p || modulePattern(own).test(p)) return true
  const m = method.toUpperCase()
  return OPEN.some((o) => o.method === m && o.re.test(p))
}

/**
 * What a request to Better Auth asks besides its limit (AUTH_CHECKS): a check, or null. Read from the open list alone, so
 * a module's path that also matches one of these (none does) can't take its check away; a module's own paths ask
 * nothing (a module's sign-in is its own, as a provider's is).
 */
export function authCheckOf(method: string, path: string): AuthCheck | null {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path
  const m = method.toUpperCase()
  const open = OPEN_AUTH_PATHS.find(([om], i) => om === m && OPEN[i].re.test(p))
  const row = open ? AUTH_CHECKS[`${open[0]} ${open[1]}`] : null
  return typeof row === 'string' ? row : null
}

/** Whether a deactivated account is refused this request to Better Auth (DEACTIVATED_CLOSED; a module's paths never). */
export function deactivatedClosed(method: string, path: string): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path
  const m = method.toUpperCase()
  return DEACTIVATED_CLOSED.some(([cm, cp]) => cm === m && cp === p)
}
