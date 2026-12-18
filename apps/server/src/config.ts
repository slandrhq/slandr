import { createRequire } from 'module'
import { existsSync } from 'fs'
import { dirname, resolve } from 'path'

// The nearest .env from where the server runs (the repo root in development).
// In a container the settings come from the environment and there is none.
function findEnvFile(dir = process.cwd()): string | undefined {
  const file = resolve(dir, '.env')
  if (existsSync(file)) return file
  return dirname(dir) === dir ? undefined : findEnvFile(dirname(dir))
}
const envFile = findEnvFile()
if (envFile) createRequire(import.meta.url)('dotenv').config({ path: envFile, quiet: true })
import { z } from 'zod'
import { defaultRedisPrefix } from './lib/redisPrefix.js'
import { parseTrustProxy } from './lib/trustProxy.js'

// The test hooks: each turns on a stand-in or a route only the suites use (development and test only, K1-D1)
const TEST_HOOKS = ['PUSH_TEST_ENDPOINTS', 'WEBHOOK_TEST_ENDPOINTS', 'DISCORD_TEST_ENDPOINTS', 'RELEASES_TEST_ENDPOINTS', 'KLIPY_TEST_ENDPOINTS',
  'PREVIEW_TEST_ENDPOINTS', 'STORAGE_TEST_ENDPOINTS', 'HEALTH_TEST_ENDPOINTS', 'ROUTES_TEST_ENDPOINTS', 'VIDEO_TEST_ENDPOINTS', 'HOSTING_TEST_ENDPOINTS',
  'SIGN_UP_CHECK_TEST_ENDPOINTS'] as const

const EnvObject = z.object({
  // development or test while working on Slandr (.env.example sets development), or production; any other value stops
  // the server at start, saying so. Unset (or empty) is production (0.10.0, K1-D2: it was development, so a server run
  // from source without it had every test hook on and every limit off): limits on, test hooks off, logs as JSON. The
  // server's first import (lib/environment.ts) sets it, so modules that read it themselves (Better Auth) agree.
  NODE_ENV: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['development', 'production', 'test']).optional()),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  // This instance's name in Redis (0.9.21): the start of its pub/sub channels (the restart channel, the Socket.IO
  // adapter's). Pub/sub ignores the database number, so two instances sharing one Redis would otherwise restart each
  // other and hear each other's live events. Unset: slandr:<database>: from REDIS_URL, since instances on one database
  // share its keys anyway.
  REDIS_PREFIX: z.string().optional(),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  // Earlier values of BETTER_AUTH_SECRET (0.10.0, S97), comma-separated, newest first: what was sealed or signed under
  // one is still read (stored secrets, two-step sign-in, the backup service's and the helper's signatures), and written
  // again under the current one as the server starts (lib/rootSecret.ts). deploy/slandr rotate-secret sets it, and its
  // --finish empties it. Empty: only the current secret, as before.
  BETTER_AUTH_PREVIOUS_SECRETS: z.string().optional(),
  // When the rotation was made (seconds since 1970; rotate-secret writes it): a signature under an earlier secret (the
  // backup service's jobs and schedule, its published key, the helper's requests) is taken only in the 15 minutes after,
  // so whoever holds a leaked secret can't sign with it while it stays listed. Unset: never.
  BETTER_AUTH_ROTATED_AT: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().nonnegative().optional()),
  BETTER_AUTH_URL: z.string().default('http://localhost:3000'),
  // Uploads: 'disk' (a folder, the default everywhere) or 's3' (any S3-compatible
  // server, MINIO_* below; development's .env sets it, for SeaweedFS)
  STORAGE_DRIVER: z.enum(['disk', 's3']).default('disk'),
  UPLOADS_DIR: z.string().default('./uploads'),
  MINIO_ENDPOINT: z.string().default('localhost'),
  MINIO_PORT: z.coerce.number().default(9000),
  MINIO_USE_SSL: z.string().transform(v => v === 'true').default('false'),
  MINIO_ACCESS_KEY: z.string().optional(),
  MINIO_SECRET_KEY: z.string().optional(),
  MINIO_BUCKET: z.string().default('slandr-uploads'),
  CLIENT_URL: z.string().default('http://localhost:5173'),
  // The API's ceilings (requests a minute per address and per account): on unless working on Slandr, and
  // RATE_LIMITS=off lifts them in production too. Every other limit is a named one, always on in production
  // (lib/rateLimit.ts, namedLimitsOn).
  RATE_LIMITS: z.enum(['on', 'off']).optional(),
  // Push notifications to http://localhost (the integration tests' stand-in
  // push service): on in development, off in production. CI's throwaway
  // container turns it on. Never on a real instance.
  PUSH_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Outgoing webhooks may call this machine over plain HTTP (the integration
  // tests' receiver): on in development, off in production. CI's throwaway
  // container turns it on. Never on a real instance.
  WEBHOOK_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Discord's API stood in for by a server on this machine (0.9.10): a bot token of the form
  // test:<port>:… points the import at http://localhost:<port>. On outside production, as CI sets.
  DISCORD_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Where the check for a newer Slandr asks (0.9.14, lib/versionCheck.ts): GitHub's `releases/latest` for Slandr's
  // public repository, https only. No default here: unset or empty, the Admin's switch can't be turned on (unless the host
  // helper asks instead). Slandr's released images set it (the Dockerfile's server stage); deploy/.env's line, even
  // empty, wins over theirs. (An empty one stopped the server before 1.0.0: the https check threw on it.)
  SLANDR_RELEASES_URL: z.string().url().refine((u) => { try { return new URL(u).protocol === 'https:' } catch { return false } }, 'SLANDR_RELEASES_URL must be an https:// address')
    .optional().or(z.literal('').transform(() => undefined)),
  // The integration tests stand in for GitHub with a server on this machine (0.9.14): the address in Redis under
  // slandr:test:releases-url is asked instead ('none': as if unset), and may be plain http on 127.0.0.1 (only there).
  // On outside production, as CI sets.
  RELEASES_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Klipy's GIF search stood in for by a server on this machine (0.9.14, lib/klipy.ts): the address in Redis under
  // slandr:test:klipy-url (plain http on 127.0.0.1 only) is asked instead. On outside production, as CI sets.
  KLIPY_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Link previews' sites stood in for by one server on this machine (0.9.15, lib/previewFetch.ts): the address in Redis
  // under slandr:test:previews-url (plain http on 127.0.0.1 only) is asked instead of every site. On outside production,
  // as CI sets.
  PREVIEW_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // A full disk stood in for (0.9.18, lib/storage.ts): Redis says how much room there is (slandr:test:storage-free)
  // and that the next write runs out of room (slandr:test:storage-enospc). On outside production, as CI sets.
  STORAGE_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // A route that fails on purpose (0.9.18, routes/instanceHost: GET /api/instance/host/test-error), so the suites can
  // see an error the server logs reach Health's Recent errors, cleaned. On outside production, as CI sets.
  HEALTH_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Every route the server registered, as it registered it (0.9.21: GET /api/test/routes), so the public-interface suite
  // checks PUBLIC_ROUTES' paths exactly, parameters' names and all. On outside production, as CI sets. It answers anyone,
  // signed in or not, with every route a plugin added too. Never on a real instance.
  ROUTES_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // ffmpeg missing, or too busy to get a video ready in time, stood in for (0.9.19, lib/imageEncode.ts): Redis says which
  // (slandr:test:video-lane, 'off' or 'busy'). On outside production, as CI sets.
  VIDEO_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // Earned automatically's daily check run now (0.9.20, POST /api/instance/hosting/test/earned-check), so the suites
  // needn't wait a day. On outside production, as CI sets.
  HOSTING_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // The sign-up check's challenges made easier and shorter-lived for the suites (0.10.0, K4, lib/signUpCheck.ts): Redis
  // says how (slandr:test:sign-up-check, {"range": …, "seconds": …}). On outside production, as CI sets.
  SIGN_UP_CHECK_TEST_ENDPOINTS: z.enum(['on', 'off']).optional(),
  // The outside provider Instance admin → Access may offer for the sign-up check (0.10.0 k4d, D5): hcaptcha, or empty for
  // none (Off and Built in only). The web image's policies admit its origins only while it's set, for the sandboxed
  // frame its widget runs in (docker/nginx/19-slandr-sign-up-check.envsh). Cloudflare Turnstile isn't offered: it doesn't
  // run in a sandboxed frame. Any other value stops the server at start, saying so. While hCaptcha isn't offered at all
  // (@slandr/shared's HCAPTCHA_OFFERED, false in 0.10.0: k4d-hide), hcaptcha is taken and changes nothing; the server
  // says so once at start (app.ts).
  SIGN_UP_CHECK_PROVIDER: z.string().optional().transform((v) => (v ?? '').trim().toLowerCase()),
  // hCaptcha offered for the suites while HCAPTCHA_OFFERED is false (0.10.0 k4d-hide), so its paths stay tested for k4e:
  // on only where it's set on, and only in development and test (never in production, whatever it's set to). Not a
  // test hook that's on by default: a working copy offers what a release does unless a suite asks.
  SIGN_UP_CHECK_TEST_HCAPTCHA: z.enum(['on', 'off']).optional(),
  // Docker's log rotation for every service (0.9.18, deploy/compose.yml's x-logging): passed on so Instance admin →
  // Storage can say how much the logs may take. Unset outside Compose.
  LOG_MAX_SIZE: z.string().optional(),
  LOG_MAX_FILE: z.string().optional(),
  // The host helper (0.9.18, lib/hostHelper.ts, deploy/helper.sh): the folder its inbox and outbox are mounted under
  // (/helper in deploy/compose.yml). Unset where there's no such machine to ask (a one-click platform, development):
  // restarting a service, the machine's checks and its logs then stay with whoever runs it. HOST_HELPER=off turns it
  // off even so (deploy/slandr helper uninstall writes it; a managed host sets it).
  HELPER_DIR: z.string().optional(),
  // The video service's work folder (0.10.0, S104, lib/video.ts): set by the server image (/video, the volume it shares
  // with deploy/compose.yml's video service), where ffmpeg and ffprobe run as a user of their own with no network and no
  // secrets. Set, every run goes there, and while the service isn't answering videos are refused and Health says so.
  // Unset (from source, the lanes, CI's test server), they run in the server's own process as before 0.10.0.
  VIDEO_SERVICE_DIR: z.string().optional().transform((v) => v?.trim() || undefined),
  // Only 'off' means anything: any other value (a typo) is as if unset, so it can't stop the server starting
  HOST_HELPER: z.string().optional().transform((v) => (v?.trim() === 'off' ? ('off' as const) : undefined)),
  // A domain of your own (0.9.18, Instance admin → Health): the names under this suffix may be moved to although
  // they're a wildcard-DNS service's (nip.io), for a drill on a machine with no DNS of its own; never on an instance
  // people use. deploy/helper.sh reads the same setting from deploy/.env. A value that isn't a plain suffix is ignored.
  // A domain's shape (shared's PUBLIC_DOMAIN and deploy/lib.sh's good_public_domain), 40 characters at most
  DOMAIN_TEST_SUFFIX: z.string().optional().transform((v) => {
    const t = v?.trim()
    return t && t.length <= 40 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(t) ? t : undefined
  }),
  // Whom X-Forwarded-For is believed from (0.10.0, S123; lib/trustProxy.ts): `true` anyone (the leftmost entry), unset or
  // `false` no one, or addresses, ranges and names (deploy/compose.yml: `web`), whose rightmost entry is taken. An entry
  // that's none of these stops the server at start, naming it.
  TRUST_PROXY: z.string().optional().transform((v, ctx) => {
    const spec = parseTrustProxy(v)
    if ('error' in spec) {
      ctx.addIssue({ code: 'custom', message: spec.error })
      return z.NEVER
    }
    return spec
  }),
  // New live connections a minute from one address (0.10.0), whatever RATE_LIMITS says (a named limit: on in
  // production always). A campus or an office behind one address needs more: after a restart everyone there
  // connects again, and that many a minute get through. Read as Slandr's nginx reads it (0.10.2, round 3:
  // docker/nginx/17-slandr-sockets.sh, which stops the web container at start for anything else): empty is 120, else a
  // whole number from 1 to 1000000 written plainly, or the server stops at start with the same words.
  SOCKET_CONNECTS_PER_MINUTE: z.string().optional().transform((v, ctx) => {
    const value = v || '120'
    if (/^[1-9][0-9]{0,6}$/.test(value) && Number(value) <= 1_000_000) return Number(value)
    ctx.addIssue({ code: 'custom', message: `SOCKET_CONNECTS_PER_MINUTE must be a whole number from 1 to 1000000 (new live connections a minute from one address; 120 by default), not "${value}".` })
    return z.NEVER
  }),
  // Signed-out API requests a minute from one address (0.10.0), with RATE_LIMITS on, and, whatever RATE_LIMITS says,
  // the scale of every other signed-out per-address limit (signing in, invite previews, the links in emails: each grows
  // with this over 600, never below its own figure). A campus or an office behind one address raises it
  // (docs/self-hosting/troubleshooting.md). Signed-in requests are counted per account, not per address.
  API_REQUESTS_PER_ADDRESS: z.coerce.number().int().min(1).max(1_000_000).default(600),
  // Voice (LiveKit): on when the key and secret are set. LIVEKIT_HOST is
  // where this server reaches LiveKit's API; LIVEKIT_URL is where browsers
  // connect, by default /livekit on the app's own address (nginx, or Vite in
  // development, passes it on). A LiveKit elsewhere (0.7.4) sets both; empty
  // means unset (Compose passes them through either way).
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  LIVEKIT_HOST: z.string().optional().transform((v) => v || 'http://localhost:7880'),
  LIVEKIT_URL: z.string().optional(),
  // How long a call's LiveKit token lasts, in seconds: long enough to connect, since LiveKit keeps a connected
  // client's token fresh. Shorter only for the call tests (test/calls: a call outliving its token).
  LIVEKIT_TOKEN_TTL: z.coerce.number().int().min(5).max(86400).default(600),
  // The video meter (0.10.0, K11, apps/meter): a hidden listener in each call that counts what each camera, screen and
  // sound really sends, and asks this server (POST /api/voice/meter, signed with this secret) which calls to be in.
  // Empty: no meter, the endpoint answers 404. At least 32 characters. VIDEO_METER: off (the default since 0.10.0's
  // k11f: the endpoint answers 404, and a secret alone never turns the meter on; deploy/voice.sh meter on), on (a
  // camera, a microphone or a share's sound really sending past its step is taken down, as a claim past it is) or
  // watch (logged and counted only). VIDEO_METER_SHARES: what happens to a screen share's video past its step under
  // VIDEO_METER=on: ceiling (the default: taken down past the shares' ceiling, SHARE_CEILING, or for a picture past
  // its size or a flood of tiny packets; between the margin and the ceiling logged and counted only, since WebKit
  // doesn't hold a sender's maxBitrate and a share of per-pixel noise sent 8.6 times its step), watch (logged and
  // counted only, whatever it sends) or on (taken down past the margin, as a camera is).
  VIDEO_METER_SECRET: z.string().optional(),
  VIDEO_METER: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['on', 'watch', 'off']).default('off')),
  VIDEO_METER_SHARES: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['on', 'ceiling', 'watch']).default('ceiling')),
  // How long a call in a DM or a group rings before it's a missed call (0.9.18), in seconds: 20 unless set. The
  // integration tests set it short.
  DM_RING_SECONDS: z.coerce.number().int().min(1).max(120).optional(),
  // A call in a DM left with one person in it ends after this long alone, in seconds (the reconnect grace; 180 unless
  // set), and how often each server node looks over the calls ringing or running in conversations (10 unless set).
  DM_CALL_ALONE_SECONDS: z.coerce.number().int().min(1).max(3600).optional(),
  DM_CALL_SWEEP_SECONDS: z.coerce.number().int().min(1).max(300).optional(),
  // Calls through strict networks (0.5.0): TURN on port 443 as TURN_DOMAIN,
  // set up in Caddy and LiveKit (deploy/.env); here only to say so (6.8).
  TURN: z.string().optional(),
  TURN_DOMAIN: z.string().optional(),
  // Plugins (0.9.21, the Plugin API; server modules since 0.9.1): comma-separated package names or paths, loaded at
  // start (pluginApi/index.ts). Empty: none. SLANDR_MODULES is the old name, read this release with a warning.
  SLANDR_PLUGINS: z.string().optional(),
  SLANDR_MODULES: z.string().optional(),
  // OpenID Connect issuers that may be on a private network (0.10.0, S103): host names (or addresses), comma-separated,
  // as the issuer's address writes them. Any other issuer, each redirect on the way to its settings and each address
  // they name must be on the open internet when a provider is saved (lib/signInProviders.ts), so the Sign-in page
  // can't be used to ask what the machine's own network answers. Set in deploy/.env by whoever runs the machine.
  OIDC_PRIVATE_ISSUERS: z.string().optional().transform((v) => [...new Set((v ?? '').split(',').map((h) => h.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')).filter(Boolean))]),
})

/** Every setting the server reads from its environment, by name (0.10.0, K9: a support report lists them, set or unset). */
export const SETTING_NAMES = Object.keys(EnvObject.shape)

const EnvSchema = EnvObject.transform((env) => {
  const NODE_ENV = env.NODE_ENV ?? 'production'
  // Working on Slandr (0.10.0, D6 and D7): only here may the test hooks be on, and only here are limits off unless asked
  const TESTING = NODE_ENV === 'development' || NODE_ENV === 'test'
  // A test hook (the stand-ins and routes the suites use): on in development and test unless set off, and never in
  // production, whatever it's set to (K1-D1): a flag set on there is ignored, and named at start (app.ts)
  const hook = (v: 'on' | 'off' | undefined) => (TESTING ? v ?? 'on' : 'off')
  const flags = TEST_HOOKS.filter((k) => env[k] === 'on')
  return {
    ...env,
    NODE_ENV,
    TESTING,
    // Rate limits (D7): on unless working on Slandr. RATE_LIMITS=off in production lifts only the API's ceilings (the
    // requests a minute per address and per account); every named limit stays on (lib/rateLimit.ts's namedLimitsOn)
    RATE_LIMITS: env.RATE_LIMITS ?? (TESTING ? 'off' : 'on'),
    // The test hooks set on where they're never on: named once at start
    IGNORED_TEST_HOOKS: TESTING ? [] : [...flags, ...(env.SIGN_UP_CHECK_TEST_HCAPTCHA === 'on' ? ['SIGN_UP_CHECK_TEST_HCAPTCHA'] : [])],
    // The test hooks on: named at start in development and test (app.ts)
    TEST_HOOKS_ON: [...TEST_HOOKS.filter((k) => hook(env[k]) === 'on'), ...(TESTING && env.SIGN_UP_CHECK_TEST_HCAPTCHA === 'on' ? ['SIGN_UP_CHECK_TEST_HCAPTCHA'] : [])],
    PUSH_TEST_ENDPOINTS: hook(env.PUSH_TEST_ENDPOINTS),
    WEBHOOK_TEST_ENDPOINTS: hook(env.WEBHOOK_TEST_ENDPOINTS),
    DISCORD_TEST_ENDPOINTS: hook(env.DISCORD_TEST_ENDPOINTS),
    RELEASES_TEST_ENDPOINTS: hook(env.RELEASES_TEST_ENDPOINTS),
    KLIPY_TEST_ENDPOINTS: hook(env.KLIPY_TEST_ENDPOINTS),
    PREVIEW_TEST_ENDPOINTS: hook(env.PREVIEW_TEST_ENDPOINTS),
    STORAGE_TEST_ENDPOINTS: hook(env.STORAGE_TEST_ENDPOINTS),
    HEALTH_TEST_ENDPOINTS: hook(env.HEALTH_TEST_ENDPOINTS),
    ROUTES_TEST_ENDPOINTS: hook(env.ROUTES_TEST_ENDPOINTS),
    VIDEO_TEST_ENDPOINTS: hook(env.VIDEO_TEST_ENDPOINTS),
    HOSTING_TEST_ENDPOINTS: hook(env.HOSTING_TEST_ENDPOINTS),
    SIGN_UP_CHECK_TEST_ENDPOINTS: hook(env.SIGN_UP_CHECK_TEST_ENDPOINTS),
    SIGN_UP_CHECK_TEST_HCAPTCHA: TESTING && env.SIGN_UP_CHECK_TEST_HCAPTCHA === 'on',
    VOICE: !!(env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET),
    TURN_DOMAIN: env.TURN === 'true' && env.TURN_DOMAIN ? env.TURN_DOMAIN : null,
    LIVEKIT_URL: env.LIVEKIT_URL || `${env.CLIENT_URL.replace(/^http/, 'ws').replace(/\/$/, '')}/livekit`,
    REDIS_PREFIX: env.REDIS_PREFIX?.trim() || defaultRedisPrefix(env.REDIS_URL),
    // Each earlier secret once, never the current one (a rotation half undone by hand lists it twice)
    BETTER_AUTH_PREVIOUS_SECRETS: [...new Set((env.BETTER_AUTH_PREVIOUS_SECRETS ?? '').split(',').map((v) => v.trim()).filter((v) => v && v !== env.BETTER_AUTH_SECRET))],
  }
})
.superRefine((env, ctx) => {
  if (env.SIGN_UP_CHECK_PROVIDER === 'turnstile') {
    ctx.addIssue({ code: 'custom', path: ['SIGN_UP_CHECK_PROVIDER'], message: 'SIGN_UP_CHECK_PROVIDER can\'t be turnstile: Cloudflare Turnstile doesn\'t run in the sandboxed frame Slandr gives a provider, so it isn\'t offered. Leave it empty (docs/admins/sign-up-check.md).' })
  } else if (env.SIGN_UP_CHECK_PROVIDER && env.SIGN_UP_CHECK_PROVIDER !== 'hcaptcha') {
    ctx.addIssue({ code: 'custom', path: ['SIGN_UP_CHECK_PROVIDER'], message: `SIGN_UP_CHECK_PROVIDER must be hcaptcha, or empty for none, not "${env.SIGN_UP_CHECK_PROVIDER}"` })
  }
  // LiveKit refuses shorter secrets.
  if (env.LIVEKIT_API_SECRET && env.LIVEKIT_API_SECRET.length < 32) {
    ctx.addIssue({ code: 'custom', path: ['LIVEKIT_API_SECRET'], message: 'LIVEKIT_API_SECRET must be at least 32 characters' })
  }
  if (env.VIDEO_METER_SECRET && env.VIDEO_METER_SECRET.length < 32) {
    ctx.addIssue({ code: 'custom', path: ['VIDEO_METER_SECRET'], message: 'VIDEO_METER_SECRET must be at least 32 characters' })
  }
  if (env.STORAGE_DRIVER !== 's3') return
  for (const key of ['MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'] as const) {
    if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when STORAGE_DRIVER is s3` })
  }
})

/** The settings from an environment (config.ts's own derivations: test/unit/config.test.mjs reads them for every mode). */
export const readConfig = (env: Record<string, string | undefined>) => EnvSchema.safeParse(env)

const parsed = readConfig(process.env)

if (!parsed.success) {
  console.error('❌ Invalid environment variables:')
  console.error(parsed.error.flatten().fieldErrors)
  process.exit(1)
}

export const config = parsed.data
export type Config = typeof config
