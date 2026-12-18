/**
 * The routes anyone may ask without signing in (0.10.0, K2), each with why. Every other route the server registers
 * carries one of SIGN_IN_GUARDS: test/unit/route-guards.test.mjs fails on a route in test/routes.json (the inventory,
 * every route with its guards' names in order) that has neither, and on an entry here that has gained one, so a route
 * that forgot `requireAuth` can't arrive unnoticed and this list can't keep what's no longer open. The API suite
 * route-guards.test.mjs checks test/routes.json against the running server and asks every other route signed out.
 *
 * Not here: a loaded plugin's routes (/api/plugins/<its name>/…, the Plugin API's own business: a plugin checks
 * request.viewer itself) and HEAD (each answered by its GET, with the same guards). The labels are identifiers, not
 * words anyone reads. This file imports nothing, so the API suite reads it as it is (Node's type stripping).
 *
 * What a name can't tell: a guard is known by its name, and a sign-in guard's name on a function that isn't the
 * middleware's own is recorded as `requireAuth(not the middleware's)` (app.ts asks middleware/guardName.ts' list), so
 * it counts as none; but a guard whose own body is wrong, or a handler that answers before checking, is A3's to find.
 */

/** The guards that need someone signed in: middleware only, so a route's local check never counts as one. */
export const SIGN_IN_GUARDS: readonly string[] = ['requireAuth', 'requireSignedIn', 'requireInstanceAdmin', 'requireCreator', 'requireInstancePermission(*)']

/** Whether a guard's name is one of SIGN_IN_GUARDS (`requireInstancePermission(MANAGE_EMAIL)` for the last). */
export const signsIn = (guard: string) => SIGN_IN_GUARDS.includes(guard) || /^requireInstancePermission\([A-Za-z0-9_|]+\)$/.test(guard)

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'

/** Method, path as registered, why it is open, and the test flag it needs, if any. */
export const OPEN_ROUTES: readonly (readonly [method: Method, path: string, why: string, flag?: string])[] = [
  // Better Auth, and the app's own session read
  ['GET', '/api/auth*', "Better Auth's catch-all: which of its endpoints answer is lib/authPaths.ts' OPEN_AUTH_PATHS (each with its limit, AUTH_LIMITS), tested by test/unit/auth-paths.test.mjs; every other path answers 404"],
  ['POST', '/api/auth*', 'As GET /api/auth*'],
  ['GET', '/api/auth/me', 'Reads the session itself (Better Auth, cache off) and answers 401 without one'],
  // Before signing in: the app's start, the instance's pages, invites
  ['GET', '/api/instance', 'What the app needs before sign-in (name, sign-up mode, providers); PUBLIC_ROUTES'],
  ['GET', '/api/instance/interface', 'The Public Interface manifest; PUBLIC_ROUTES'],
  ['GET', '/api/instance/manifest.webmanifest', "The installed app's manifest (the instance's name)"],
  ['GET', '/api/instance/about', "About the instance before sign-in (its rules), and how many public servers"],
  ['GET', '/api/instance/privacy', "The instance's privacy notice (1.0.0), read before signing up"],
  ['GET', '/api/instance/source', "What the signed-out /source page shows (1.0.0): the version, its official archive, the Admins' source address and the plugins' names (the AGPL's offer of source to anyone who uses it)"],
  ['POST', '/api/instance/setup-code', 'First-run setup code check; 409 once set up; its own limit'],
  ['GET', '/api/invites/:code', "An invite's preview before sign-in; its own limit"],
  ['GET', '/api/public-servers', 'The public directory, signed out or in; its own limit'],
  ['GET', '/api/public-servers/:key', "One public server's card by slug or id; only public servers answer"],
  ['GET', '/landing', "The signed-out front page, rendered with the Admins' text and pictures; nginx sends / here"],
  ['GET', '/s/:slug', "A public server's page, rendered"],
  ['GET', '/api/public/press/join/:slug', "A 303 to the server's join link that counts the press"],
  ['GET', '/api/public/press/register', 'A 303 to /register that counts the press'],
  ['GET', '/sitemap.xml', "Public servers' pages for crawlers"],
  ['GET', '/robots.txt', 'Crawler rules'],
  ['GET', '/media/*', 'Public files by an unguessable name (avatars, icons, banners, emoji, GIFs, badges, sounds, link-preview images, server cards, tour videos: lib/media.ts), never attachments'],
  ['GET', '/api/themes/:themeId/fonts/:file', "A theme's font by the theme's id and a listed file name, so a page can load it"],
  // Signing in without a password, and getting back in
  ['POST', '/api/password-resets/request', 'A forgotten password with email off: queued for the Admins, the same answer for any address, its own limit'],
  ['GET', '/api/password-resets/token', "A reset link's token (the token is the capability) to its account's email and name"],
  ['GET', '/api/sign-in/pending', 'A provider sign-in waiting for a choice, behind its httpOnly cookie'],
  ['DELETE', '/api/sign-in/pending', "Clears that cookie's record"],
  // The sign-up check (0.10.0, K4)
  ['GET', '/api/sign-up-check/challenge', "The sign-up check's challenge, asked before there is an account (sign-up, a forgotten password): an HMAC, nothing stored, its own limit; 404 while the instance asks no check"],
  ['GET', '/api/users/erasure/:ticket', "An account erasure's progress by its ticket (a capability); its own limit"],
  // Other programs
  ['POST', '/api/voice/webhook', "LiveKit's webhook, checked against LiveKit's key and secret"],
  ['POST', '/api/voice/meter', "The video meter's report (0.10.0, K11), signed with VIDEO_METER_SECRET (lib/meter.ts meterSigned), else 401 and nothing changed; 404 while no meter is set up"],
  ['GET', '/api/desktop/allowed', "nginx's auth_request for /desktop/: checks request.user itself, 401 or 204"],
  ['POST', '/api/webhooks/:id/:token', 'An incoming webhook by its token; a limit per webhook before the token is checked; PUBLIC_ROUTES'],
  ['POST', '/api/events/:source', "The Plugin API's signed events (HMAC, a time window, a replay key); PUBLIC_ROUTES"],
  // The server itself
  ['OPTIONS', '*', "CORS preflights (@fastify/cors): the allowed origin and methods, no body read, nothing done"],
  ['GET', '/health', "The container's health check; not routed by nginx"],
  ['GET', '/api/test/routes', 'This inventory, live: outside production only', 'ROUTES_TEST_ENDPOINTS'],
]

/**
 * Routes registered only with a setting on (0.10.0, K2 round 1): absent from a server without it, kept in
 * test/routes.json all the same. VOICE is LiveKit's key and secret (config.VOICE; GET /api/instance says voiceEnabled).
 */
export const CONDITIONAL_ROUTES: readonly (readonly [method: Method, path: string, setting: 'VOICE'])[] = [
  ['POST', '/api/voice/webhook', 'VOICE'],
]

/** Routes registered only with a test flag on (outside production), open or not: absent from a server without it. */
export const TEST_ONLY_ROUTES: readonly (readonly [method: Method, path: string, flag: string])[] = [
  ['GET', '/api/test/routes', 'ROUTES_TEST_ENDPOINTS'],
  ['GET', '/api/instance/host/test-error', 'HEALTH_TEST_ENDPOINTS'],
  ['POST', '/api/instance/hosting/test/earned-check', 'HOSTING_TEST_ENDPOINTS'],
]
