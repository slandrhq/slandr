// (first: an unset NODE_ENV is production for every module that reads it as it loads, Better Auth among them)
import { nodeEnvWasSet } from './lib/environment.js'
import './lib/bigintJson.js'
import { sql } from 'drizzle-orm'
import { holdsNul, listTooLong } from './lib/longLists.js'
import { refreshAllCards } from './lib/serverCard.js'
import serverRoutes from './routes/servers/index.js'
import channelRoutes from './routes/channels/index.js'
import userRoutes from './routes/users/index.js'
import { inviteRoutes, serverInviteRoutes } from './routes/invites/index.js'
import instanceRoutes from './routes/instance/index.js'
import roleRoutes from './routes/roles/index.js'
import { incomingTransferRoutes, serverTransferRoutes } from './routes/transfers/index.js'
import mediaRoutes, { multipartLimits } from './routes/media/index.js'
import multipart from '@fastify/multipart'


import Fastify, { type FastifyRequest } from 'fastify'
import { TokenVerifier } from 'livekit-server-sdk'
import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import { config } from './config.js'
import dbPlugin from './plugins/db.js'
import redisPlugin, { connectRedis } from './plugins/redis.js'
import authPlugin from './plugins/auth.js'
import socketPlugin from './plugins/socket.js'
import storagePlugin from './plugins/storage.js'
import authRoutes from './routes/auth/index.js'
import passwordResetRoutes from './routes/passwordResets/index.js'
import signUpCheckRoutes from './routes/signUpCheck/index.js'
import { hostChainRoutes, instanceHostingRoutes, myHostingRoutes } from './routes/hosting/index.js'
import { sweepEarned } from './lib/hosting.js'
import moderationRoutes from './routes/moderation/index.js'
import instanceAdminRoutes from './routes/instanceAdmin/index.js'
import { registerSocketHandlers } from './socket/index.js'
import channelAccessRoutes from './routes/channelAccess/index.js'
import channelPermissionRoutes from './routes/channelPermissions/index.js'
import forumRoutes from './routes/forums/index.js'
import serverEventRoutes from './routes/serverEvents/index.js'
import soundRoutes from './routes/sounds/index.js'
import forwardRoutes from './routes/forwards/index.js'
import mediaZipRoutes from './routes/mediaZips/index.js'
import { sweepEvents } from './lib/serverEvents.js'
import { sweepUnsent } from './lib/attachments.js'
import linkPreviewRoutes from './routes/linkPreviews/index.js'
import attachmentRoutes from './routes/attachments/index.js'
import reactionRoutes from './routes/reactions/index.js'
import dmRoutes from './routes/dms/index.js'
import dmCallRoutes from './routes/dms/calls.js'
import friendRoutes from './routes/friends/index.js'
import threadRoutes from './routes/threads/index.js'
import homeRoutes from './routes/home/index.js'
import searchRoutes from './routes/search/index.js'
import mediaViewRoutes from './routes/mediaView/index.js'
import voiceRoutes from './routes/voice/index.js'
import callReportRoutes from './routes/callReports/index.js'
import problemReportRoutes from './routes/problemReports/index.js'
import { sweepCallReports } from './lib/callReports.js'
import { pruneAddresses, undoUnfinishedKeptBans } from './lib/evasion.js'
import { CLIENT_ADDRESS_HEADER, bareAddress, proxies } from './lib/trustProxy.js'
import signInRoutes from './routes/signIn/index.js'
import safetyRoutes from './routes/safety/index.js'
import heldRoutes from './routes/held/index.js'
import instanceSafetyRoutes from './routes/instanceSafety/index.js'
import instanceBadgeRoutes from './routes/badges/instance.js'
import serverBadgeRoutes from './routes/badges/server.js'
import myBadgeRoutes from './routes/badges/me.js'
import instanceJobRoutes from './routes/instanceJobs/index.js'
import instanceStorageRoutes from './routes/instanceStorage/index.js'
import instanceBackupRoutes from './routes/instanceBackups/index.js'
import instanceHostRoutes from './routes/instanceHost/index.js'
import { sweepHeld } from './lib/held.js'
import { sweepSafety } from './lib/raids.js'
import { endStaleAdminViews } from './lib/adminViews.js'
import { sweepScamList } from './lib/scamSites.js'
import { sweepVersionCheck } from './lib/versionCheck.js'
import onboardingRoutes from './routes/onboarding/index.js'
import pageRoutes from './routes/pages/index.js'
import pollRoutes from './routes/polls/index.js'
import { setUpAllCategories } from './lib/categories.js'
import { dropForeignConnections } from './lib/providerLinks.js'
import reportRoutes from './routes/reports/index.js'
import dataExportRoutes from './routes/dataExport/index.js'
import pushRoutes from './routes/push/index.js'
import profileRoutes from './routes/profiles/index.js'
import emojiRoutes from './routes/emoji/index.js'
import gifRoutes from './routes/gifs/index.js'
import desktopRoutes from './routes/desktop/index.js'
import botRoutes from './routes/bots/index.js'
import serverBotRoutes from './routes/serverBots/index.js'
import { channelWebhookRoutes, webhookRoutes } from './routes/webhooks/index.js'
import { outgoingWebhookRoutes } from './routes/outgoingWebhooks/index.js'
import { startOutgoing } from './lib/outgoing.js'
import { eventReceiverRoutes } from './routes/events/index.js'
import { serverExportRoutes, serverImportRoutes } from './routes/archives/index.js'
import { adminPublicServerRoutes, publicServerRoutes, serverPublicRoutes } from './routes/publicServers/index.js'
import { serverTourRoutes } from './routes/serverTours/index.js'
import { publicPageRoutes } from './routes/public/index.js'
import { discordRoleRoutes } from './routes/discordRoles/index.js'
import { sweepArchives } from './lib/archive.js'
import { instanceThemeRoutes, myInstanceThemeRoutes, themeRoutes } from './routes/themes/index.js'
import { myServerThemeRoutes, serverThemeRoutes } from './routes/serverThemes/index.js'
import e2eeRoutes from './routes/e2ee/index.js'
import { sweepExports } from './lib/dataExport.js'
import { handleStops } from './lib/restart.js'
import { syncVoiceState } from './lib/voice.js'
import { startTalkSweeps } from './lib/talk.js'
import { resumeCalls, startCallSweeps } from './lib/dmCalls.js'
import { claimBucket } from './lib/bucketOwner.js'
import { allowed, addressKey, limitKeyOf, namedLimitsOn, spent, tooMany } from './lib/rateLimit.js'
import { FOREIGN_ORIGIN, foreignWrite } from './lib/origin.js'
import { DUPLICATE_SESSION_COOKIE, duplicatedAuthCookies, expireCopies, socketPathCopies } from './lib/sessionCookies.js'
import { bearerToken } from './lib/bots.js'
import { getInstanceSettings } from './lib/instance.js'
import { applyCallSizes } from './lib/callSizes.js'
import { setupCode } from './lib/setupCode.js'
import { startPlugins } from './pluginApi/index.js'
import { inventoryName } from './middleware/guardName.js'
import { DeletionHeld } from './lib/deletions.js'
import { LaneBusy, reconcileStale, relayJobUpdates } from './lib/jobs.js'
import { StorageFull, freeSpace } from './lib/storage.js'
import { every } from './lib/sweeps.js'
import { STORE_RETRY_SECONDS, STORE_UNAVAILABLE, sayFailed, storeFailure } from './lib/stores.js'
import { ownConnection, storesAnswer } from './lib/storesAnswer.js'
import { applyNightlyFromEnv, sayScheduleEachMinute, ServiceDown } from './lib/backups.js'
import { HelperUnavailable, checkOnUpdate, mergeHostJobs, recordRestoredUpdates, sweepHost } from './lib/hostHelper.js'
import { cleanLogArgs, errForLog, keepError, keepErrorsIn, requestForLog } from './lib/errorLog.js'
import { sweepRetention } from './lib/retention.js'
import { erasureTick } from './lib/erasure.js'
import { useVideoTestLane } from './lib/imageEncode.js'
import { startVideoQueue, stopVideoQueue } from './lib/videoQueue.js'
import { cleanStoredSounds } from './lib/sounds.js'
import { auth } from './lib/auth.js'
import { sealStoredIdTokens } from './lib/idTokens.js'
import { learnStoredSecrets } from './lib/storedSecrets.js'
import { resealUnderCurrent } from './lib/rootSecret.js'
import { bindReports } from './lib/reports.js'
import { bindMailer } from './lib/mailer.js'
import { bindLanguages, errorWords } from './lib/i18n.js'
import { READINGS_BUSY, READINGS_RETRY_SECONDS, ReadingsBusy } from './lib/heavyTurns.js'
import { ignoredProviderLine } from './lib/signUpCheck.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** LiveKit's call events (routes/voice): the route itself, as Fastify found it (whatever query string), only while voice is on */
const callEvent = (request: FastifyRequest) => request.method === 'POST' && request.routeOptions.url === '/api/voice/webhook'
// …whose token LiveKit signed for an event: signed with its key, unexpired, and carrying the body's sha256 (the route
// checks it against the body). The server signs a call's join tokens with the same key (voice, DM calls, the voice
// check, the meter), so a member can hold one; none of them carries a sha256, and each carries a video grant.
const callEventTokens = config.VOICE ? new TokenVerifier(config.LIVEKIT_API_KEY!, config.LIVEKIT_API_SECRET!) : null
const callEventToken = (auth: string | undefined) => !!auth && !!callEventTokens && callEventTokens.verify(auth)
  .then((claims) => typeof claims.sha256 === 'string' && claims.sha256.length > 0 && !claims.video, () => false)

/**
 * How the server is put together.
 *
 * One process does everything: the API, the live connections (Socket.IO on
 * the same port), and the background work (the outgoing webhooks' queue and
 * the hourly sweeps in start() below). Slandr is meant for one small
 * machine, a Raspberry Pi or a small VPS, so there's no separate worker to
 * deploy, watch or keep in step.
 *
 * What has to be shared is kept outside the process all the same: accounts,
 * servers and messages in Postgres; who is online and in voice, rate
 * limits and the webhook queue in Redis. A restart loses nothing that
 * matters, and most of the code is already written for more than one server
 * node (where it isn't, a comment says so: socket/index.ts's presence
 * counts).
 *
 * The order below matters. The plugins come first, each adding one thing to
 * `fastify` (db, redis, auth, io, storage) that everything after reads.
 * Then one route plugin per feature, each with its own prefix, so a feature
 * is found in routes/<feature> and its rules in lib/<feature>. Plugins
 * (pluginApi/index.ts) register last, when every route of Slandr's exists and
 * before the server listens.
 */
// The logger's error serializer, typed as Fastify's options want it (lib/errorLog.ts)
const loggedError = (err: Error) => errForLog(err) as { type: string; message: string; stack: string }

async function buildApp() {
  const fastify = Fastify({
    // Behind nginx, the client's address is the one it forwards (0.10.0, S123: lib/trustProxy.ts): `true` believes anyone,
    // a list only the connection's own peer, when it's named (its rightmost entry), unset no one
    trustProxy: config.TRUST_PROXY.kind === 'all' ? true : config.TRUST_PROXY.kind === 'list' ? (address: string, hop: number) => proxies().trusts(address, hop) : false,
    // Each request is nginx's to log (0.9.19, part ten: its files are cut daily and kept 30 days at most, docker/nginx);
    // the server's own log, which Docker keeps by size alone, has no line a request and no visitor's address (its errors
    // are still logged, by the error handler below). In development each request is still logged, without its address.
    disableRequestLogging: config.NODE_ENV === 'production',
    logger: {
      level: config.NODE_ENV === 'production' ? 'info' : 'debug',
      // A request's method and path: never its query string (a magic link's token, a provider's code), address or body
      // An error, cleaned as Health's copy is, without what a failed query was given (0.10.0, F7, S99: lib/errorLog.ts)
      serializers: { req: requestForLog, err: loggedError, error: loggedError },
      transport:
        config.NODE_ENV !== 'production'
          ? { target: 'pino-pretty', options: { colorize: true } }
          : undefined,
      // Every error is also kept, cleaned, for Instance admin → Health → Recent errors (0.9.18, lib/errorLog.ts)
      hooks: {
        logMethod(args, method, level) {
          keepError(args, level)
          // A warning's or an error's words cleaned as its error is (0.10.0, F7, S99): a database error's message, which
          // the error handler below makes a line's, carries its query and what it was given
          return method.apply(this, (level >= 40 ? cleanLogArgs(args) : args) as typeof args)
        },
      },
    },
  })

  // Every route as it's registered (0.9.21), for GET /api/test/routes below; since 0.10.0 (K2) with its guards' names, in
  // the order they run (onRequest, preValidation, preHandler): read once here, at registration, never per request
  const registered: { method: string; url: string; guards: string[] }[] = []
  if (config.ROUTES_TEST_ENDPOINTS === 'on') {
    fastify.addHook('onRoute', (route) => {
      const guards = [route.onRequest, route.preValidation, route.preHandler].flatMap((hooks) => [hooks ?? []].flat().map(inventoryName))
      for (const method of [route.method].flat()) registered.push({ method, url: route.url, guards })
    })
  }

  // Whom the address is believed from, first of every hook (0.10.0, S123): a request with X-Forwarded-For from a peer
  // TRUST_PROXY's set doesn't hold has its names looked up again before anything reads request.ip (a getter, read at use),
  // so a web container made again with a new address is believed at once. Then the address the server believes is
  // written into the one header Better Auth reads (lib/auth.ts), over whatever a client sent there.
  proxies().useLog(fastify.log)
  await proxies().refresh()
  fastify.addHook('onRequest', async (request) => {
    await proxies().ensure(request.raw.socket?.remoteAddress, request.headers['x-forwarded-for'])
    const ip = bareAddress(request.ip)
    if (ip) request.raw.headers[CLIENT_ADDRESS_HEADER] = ip
    else delete request.raw.headers[CLIENT_ADDRESS_HEADER]
  })
  await fastify.register(cors, {
    origin: config.CLIENT_URL,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
  // A write sent with someone's cookie from another site or address (0.10.0, S19; lib/origin.ts): refused first, before
  // the session is read, a body or upload is taken in, or the per-address ceiling below counts it. Better Auth's own
  // routes have its check (lib/auth.ts).
  fastify.addHook('onRequest', async (request, reply) => {
    if (!foreignWrite(request.method, request.url, request.headers)) return
    return reply.status(403).send({ error: request.t('Forbidden'), code: 'FOREIGN_ORIGIN', message: request.t(FOREIGN_ORIGIN) })
  })
  // A sign-in cookie sent twice (0.10.0, S62; lib/sessionCookies.ts): refused on every path before either is read, so no
  // request is answered as whoever set the other one. A bot's token signs in without cookies, and is left alone.
  // Every copy it can is expired with the answer (fix round 1), so the next request is signed out rather than refused
  // again; and signing out goes through, clearing them the same way, so nobody is stuck behind it.
  fastify.addHook('onRequest', async (request, reply) => {
    const twice = duplicatedAuthCookies(request.headers.cookie)
    const signingOut = request.method === 'POST' && request.url.split('?')[0] === '/api/auth/sign-out'
    // (a copy at the live connection's path is never sent here, so a sign-out clears it whatever this request carried)
    if (signingOut && !twice.length) for (const line of socketPathCopies()) reply.header('set-cookie', line)
    if (!twice.length || bearerToken(request.headers)) return
    for (const line of expireCopies(twice, request.url)) reply.header('set-cookie', line)
    if (signingOut) return
    return reply.status(400).send({ error: request.t('Bad request'), code: 'DUPLICATE_SESSION_COOKIE', message: request.t(DUPLICATE_SESSION_COOKIE) })
  })
  await fastify.register(cookie)
  await fastify.register(multipart, { limits: multipartLimits })
  await fastify.register(dbPlugin)
  // Redis waited for, as long as it's away (0.10.0, F7, S45): here rather than in the plugin, which Fastify gives 10 s
  await fastify.register(redisPlugin, { redis: await connectRedis(fastify.log) })
  keepErrorsIn(fastify.redis)
  useVideoTestLane(fastify.redis)
  // Videos waiting their turn (0.9.19, part twelve): any being prepared when the server stops wait again for its next start
  fastify.addHook('onClose', async () => stopVideoQueue(fastify))
  await fastify.register(authPlugin)
  // req.t and req.language (0.9.20): the server's words in the language of whoever asked (after auth: their account's)
  bindLanguages(fastify)
  await getInstanceSettings(fastify.db).catch(() => null) // (its languages, read before the first request)
  await fastify.register(socketPlugin)
  await fastify.register(storagePlugin)

  // A ceiling on API requests (RATE_LIMITS=on); busier routes have their own, tighter limits. Signed in (the session or
  // a bot's token, read above), per account whatever the address (0.10.0, K1c: a campus behind one address shared one
  // count); signed out, per address (API_REQUESTS_PER_ADDRESS). LiveKit's call events aren't counted (1.0.0): it posts
  // every one from nginx's address, so a busy minute of calls, or one member publishing and unpublishing in a loop,
  // filled that address's 600 and every call's events after it were refused and lost. A post with a token LiveKit signed
  // for an event (callEventToken: it carries the body's sha256) goes straight on to the route and is never counted,
  // whatever the route answers it (a 5xx while the database is down, a 4xx). A call's join token doesn't count as one.
  // Every other post is counted, per address (callEventRefused): no token, a join token, one not signed with LiveKit's
  // key, or an expired one. It's counted as it comes, so many at once can't pass before any is counted, and refused
  // here with its body unread: past 60 a minute from one address, 429; before that, 401. LiveKit's own events from that
  // address are still taken.
  fastify.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return
    if (callEvent(request)) {
      if (await callEventToken(request.headers.authorization)) return
      const who = `ip:${addressKey(request.ip)}`
      if (await spent(fastify, 'callEventRefused', who)) return tooMany(fastify, reply, 'callEventRefused', who, { code: 'TOO_MANY_REQUESTS' })
      if (!(await allowed(fastify, 'callEventRefused', who))) return tooMany(fastify, reply, 'callEventRefused', who, { code: 'TOO_MANY_REQUESTS' })
      return reply.status(401).send({ error: request.t('Unauthorized') })
    }
    const [name, who] = request.user ? ['apiAccount', limitKeyOf(request.user)] as const : ['api', `ip:${addressKey(request.ip)}`] as const
    if (await allowed(fastify, name, who, false)) return
    // (0.10.0 E3-4 fix round 6, R7-S3: said as the ceiling's, so a client can tell it from one route's own limit)
    return tooMany(fastify, reply, name, who, { code: 'TOO_MANY_REQUESTS' })
  })

  // Server, channel, invite, role and message ids are UUIDs (and reports', filters', polls', held messages', emoji's and
  // pages'). Anything else can't exist, and letting it reach Postgres turns a bad URL into a 500 (invalid uuid syntax).
  fastify.decorateRequest('serverAccess', null)
  // Reports about a server's only moderator go to the Admins after changes made where no app is at hand (0.9.18)
  bindReports(fastify)
  bindMailer(fastify)
  fastify.addHook('preValidation', async (request, reply) => {
    // A list longer than any Slandr takes (0.10.0, lib/longLists.ts), before a schema reads it element by element
    if (request.body && typeof request.body === 'object' && listTooLong(request.body)) {
      return reply.status(400).send({ error: request.t('Validation failed'), code: 'LIST_TOO_LONG' })
    }
    const params = request.params as Record<string, string> | undefined
    // A NUL in any part of the path (1.0.1) names nothing: Postgres can't hold it in text, so it would be a 500 (an
    // account's id, a reset request's)
    if (params && Object.values(params).some((v) => typeof v === 'string' && v.includes('\0'))) {
      return reply.status(404).send({ error: request.t('Not found') })
    }
    // …nor can what's in a body or a query string be kept or looked up with one (1.0.1). A body read as text (a signed
    // event's, LiveKit's) is left as it came, for its signature: its route parses it.
    if (holdsNul(request.query) || (request.body && typeof request.body === 'object' && holdsNul(request.body))) {
      return reply.status(400).send({ error: request.t('Validation failed') })
    }
    for (const key of ['serverId', 'channelId', 'inviteId', 'roleId', 'messageId', 'reportId', 'filterId', 'pollId', 'heldId', 'emojiId', 'pageId']) {
      if (params?.[key] !== undefined && !UUID.test(params[key])) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
    }
    // A role named in a channel's permissions or access is a UUID too (a person there is their account's id, any text)
    if (params?.kind === 'role' && params.subjectId !== undefined && !UUID.test(params.subjectId)) {
      return reply.status(404).send({ error: request.t('Not found') })
    }
  })

  // A deletion a module holds (lib/deletions.ts) answers 423 with the reason. A write that ran out of room
  // (lib/storage.ts, 0.9.18) answers 507, its half-written file already removed; a job whose lane is busy (lib/jobs.ts)
  // answers 409 with the one that holds it; a backup asked for with no backup service running, 503 (lib/backups.ts); the
  // host helper asked where there's none to ask, 409 with which (lib/hostHelper.ts). Set before the routes (0.9.18): a route takes the error handler there is
  // when it is registered, so one set after them reached only what was registered later (modules).
  fastify.setErrorHandler((error, request, reply) => {
    // Filters too busy to read what was written (0.10.0): nothing went through, and a webhook or an app can come back
    if (error instanceof ReadingsBusy) return reply.status(429).header('Retry-After', String(READINGS_RETRY_SECONDS)).send({ error: request.t('Too many requests'), code: error.code, message: request.t(READINGS_BUSY) })
    if (error instanceof DeletionHeld) return reply.status(423).send({ error: request.t('Held'), code: error.code, message: errorWords(error, request.t) })
    if (error instanceof StorageFull) return reply.status(507).send({ error: request.t('Insufficient storage'), code: 'STORAGE_FULL', message: errorWords(error, request.t) })
    if (error instanceof LaneBusy) return reply.status(409).send({ error: request.t('Conflict'), code: 'LANE_BUSY', message: errorWords(error, request.t), job: error.job })
    if (error instanceof ServiceDown) return reply.status(503).send({ error: request.t('Unavailable'), code: 'BACKUP_SERVICE_DOWN', message: errorWords(error, request.t) })
    if (error instanceof HelperUnavailable) return reply.status(409).send({ error: request.t('Conflict'), code: 'HELPER_UNAVAILABLE', helper: error.state, message: errorWords(error, request.t) })
    // A route's failure, logged here (0.9.19, in production: with request logging off there, Fastify's own error handler
    // logs nothing, and the server's log and Health's Recent errors would lose every 500; since 0.9.21 in every mode, as
    // Fastify's handler no longer sees it). The request as the logger's serializer gives it (its method and address,
    // never the visitor's address or the body). The answer is fixed words, never the error's (0.9.21): a database
    // error's message carries its query and the values in it. A refusal (4xx) still says what was wrong.
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status >= 500) {
      // A store that didn't answer in the time it's given (0.10.0, F7, S98: db/index.ts, lib/redisClient.ts): 503 with
      // a wait, not 500, and said in the log at most once a minute rather than once a request (lib/stores.ts)
      if (storeFailure(error)) {
        sayFailed(request.log, 'Answering a request', error, 'error')
        return reply.status(503).header('Retry-After', String(STORE_RETRY_SECONDS)).send({ statusCode: 503, error: request.t('Unavailable'), code: 'STORE_UNAVAILABLE', message: request.t(STORE_UNAVAILABLE) })
      }
      request.log.error({ req: request, res: reply, err: error }, (error as Error).message)
      return reply.status(status).send({ statusCode: status, error: request.t('Server error'), message: request.t('Something went wrong on the server. Try again in a moment.') })
    }
    return reply.send(error)
  })

  // Auth routes (/api/auth/* catch-all + GET /auth/me)
  await fastify.register(authRoutes, { prefix: '/api/auth' })
  await fastify.register(serverRoutes, { prefix: '/api/servers' })
  await fastify.register(channelRoutes, { prefix: '/api/servers/:serverId/channels' })
  await fastify.register(channelAccessRoutes, { prefix: '/api/servers/:serverId/channels' })
  await fastify.register(channelPermissionRoutes, { prefix: '/api/servers/:serverId/channels' })
  await fastify.register(forumRoutes, { prefix: '/api/servers/:serverId/channels' })
  await fastify.register(serverEventRoutes, { prefix: '/api/servers/:serverId/events' })
  await fastify.register(soundRoutes, { prefix: '/api/servers/:serverId/sounds' })
  await fastify.register(mediaZipRoutes, { prefix: '/api/servers/:serverId' })
  await fastify.register(userRoutes, { prefix: '/api/users' })
  await fastify.register(serverInviteRoutes, { prefix: '/api/servers/:serverId/invites' })
  await fastify.register(roleRoutes, { prefix: '/api/servers/:serverId/roles' })
  await fastify.register(serverTransferRoutes, { prefix: '/api/servers/:serverId/transfer' })
  await fastify.register(serverPublicRoutes, { prefix: '/api/servers/:serverId/public' })
  // A public server's tour video (0.9.19)
  await fastify.register(serverTourRoutes, { prefix: '/api/servers/:serverId/tour' })
  await fastify.register(publicServerRoutes, { prefix: '/api/public-servers' })
  await fastify.register(adminPublicServerRoutes, { prefix: '/api/instance/public-servers' })
  await fastify.register(publicPageRoutes)
  await fastify.register(discordRoleRoutes, { prefix: '/api' })
  await fastify.register(incomingTransferRoutes, { prefix: '/api/users' })
  await fastify.register(mediaRoutes)
  await fastify.register(inviteRoutes, { prefix: '/api/invites' })
  await fastify.register(instanceRoutes, { prefix: '/api/instance' })
  await fastify.register(passwordResetRoutes, { prefix: '/api' })
  // The sign-up check's challenges (0.10.0, K4)
  await fastify.register(signUpCheckRoutes, { prefix: '/api/sign-up-check' })
  // How the Host role spreads (0.9.20): Instance admin → Hosting, a Host's chain on Users, and your own side
  await fastify.register(instanceHostingRoutes, { prefix: '/api/instance/hosting' })
  await fastify.register(hostChainRoutes, { prefix: '/api/instance' })
  await fastify.register(myHostingRoutes, { prefix: '/api/users' })
  await fastify.register(moderationRoutes, { prefix: '/api/servers/:serverId' })
  await fastify.register(instanceAdminRoutes, { prefix: '/api/instance' })
  await fastify.register(dmRoutes, { prefix: '/api/dms' })
  await fastify.register(dmCallRoutes, { prefix: '/api/dms' })
  await fastify.register(friendRoutes, { prefix: '/api/friends' })
  await fastify.register(reactionRoutes, { prefix: '/api/messages' })
  await fastify.register(forwardRoutes, { prefix: '/api/messages' })
  await fastify.register(attachmentRoutes, { prefix: '/api/attachments' })
  await fastify.register(linkPreviewRoutes, { prefix: '/api' })
  await fastify.register(searchRoutes, { prefix: '/api/servers/:serverId/search' })
  await fastify.register(mediaViewRoutes, { prefix: '/api/servers/:serverId/media' })
  await fastify.register(threadRoutes, { prefix: '/api/servers/:serverId/threads' })
  await fastify.register(homeRoutes, { prefix: '/api/users' })
  await fastify.register(voiceRoutes)
  await fastify.register(callReportRoutes)
  // Report a problem (0.9.19, part eleven)
  await fastify.register(problemReportRoutes)
  await fastify.register(signInRoutes, { prefix: '/api' })
  await fastify.register(safetyRoutes, { prefix: '/api/servers/:serverId' })
  await fastify.register(heldRoutes, { prefix: '/api' })
  await fastify.register(instanceSafetyRoutes, { prefix: '/api/instance/safety' })
  await fastify.register(instanceBadgeRoutes, { prefix: '/api/instance/badges' })
  await fastify.register(instanceJobRoutes, { prefix: '/api/instance/jobs' })
  await fastify.register(instanceStorageRoutes, { prefix: '/api/instance/storage' })
  await fastify.register(instanceBackupRoutes, { prefix: '/api/instance/backups' })
  await fastify.register(instanceHostRoutes, { prefix: '/api/instance/host' })
  await fastify.register(onboardingRoutes, { prefix: '/api/servers/:serverId' })
  await fastify.register(pageRoutes, { prefix: '/api/channels/:channelId/pages' })
  await fastify.register(pollRoutes, { prefix: '/api/polls' })
  await fastify.register(reportRoutes, { prefix: '/api' })
  await fastify.register(dataExportRoutes, { prefix: '/api/users/me/export' })
  await fastify.register(pushRoutes, { prefix: '/api/push' })
  await fastify.register(profileRoutes, { prefix: '/api/servers/:serverId/profiles' })
  await fastify.register(emojiRoutes, { prefix: '/api/servers/:serverId/emoji' })
  await fastify.register(serverBadgeRoutes, { prefix: '/api/servers/:serverId/badges' })
  await fastify.register(myBadgeRoutes, { prefix: '/api/users/me/badges' })
  await fastify.register(gifRoutes, { prefix: '/api' })
  // The desktop app's packages behind sign-in (0.9.21): nginx asks before serving /desktop/
  await fastify.register(desktopRoutes, { prefix: '/api/desktop' })
  await fastify.register(botRoutes, { prefix: '/api/bots' })
  await fastify.register(serverBotRoutes, { prefix: '/api/servers/:serverId/bots' })
  await fastify.register(channelWebhookRoutes, { prefix: '/api/servers/:serverId/channels/:channelId/webhooks' })
  await fastify.register(webhookRoutes, { prefix: '/api/webhooks' })
  await fastify.register(outgoingWebhookRoutes, { prefix: '/api/servers/:serverId/outgoing-webhooks' })
  await fastify.register(eventReceiverRoutes, { prefix: '/api/events' })
  await fastify.register(serverExportRoutes, { prefix: '/api/servers/:serverId/export' })
  await fastify.register(serverImportRoutes, { prefix: '/api/server-imports' })
  await fastify.register(themeRoutes, { prefix: '/api/themes' })
  await fastify.register(e2eeRoutes, { prefix: '/api/e2ee' })
  await fastify.register(myInstanceThemeRoutes, { prefix: '/api/users' })
  await fastify.register(instanceThemeRoutes, { prefix: '/api/instance' })
  // A server's own theme (0.9.18, part ten)
  await fastify.register(myServerThemeRoutes, { prefix: '/api/users' })
  await fastify.register(serverThemeRoutes, { prefix: '/api/servers' })

  registerSocketHandlers(fastify)
  // The backup container's word on its jobs (0.9.18), passed on to the Creator's open pages
  relayJobUpdates(fastify)
  // …and the server's word to it of when the schedule was last saved, each minute (0.10.0)
  sayScheduleEachMinute(fastify)

  // Plugins (0.9.21; server modules since 0.9.1): after everything of Slandr's, before listening.
  const plugins = await startPlugins(fastify)
  if (plugins.length) fastify.log.info(`Plugins: ${plugins.join(', ')}`)

  // GET /api/test/routes (ROUTES_TEST_ENDPOINTS=on, outside production): every route the server registered, method and
  // path as registered, so the public-interface suite checks PUBLIC_ROUTES' paths exactly; and its guards' names
  // (0.10.0, K2), which route-guards checks against test/routes.json and lib/openRoutes.ts
  // (and, 0.10.0 K2 round 1, the plugins loaded, whose own routes under /api/plugins/<name>/ the inventory leaves out)
  // (and, 0.10.0 E1 fix round 1, the database this server is connected to, as Postgres names it: a lane's test can tell
  // it is talking to a lane's API, it_…, whatever port or forwarder sits in front of it; the encryption harness that
  // read it is parked with encrypted messages in 1.0.0)
  if (config.ROUTES_TEST_ENDPOINTS === 'on') {
    fastify.get('/api/test/routes', async () => {
      const database = (await fastify.db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name ?? null
      return { routes: registered, plugins, database }
    })
  }

  // The disk too (0.9.18), so a watcher sees it filling: the free and total bytes of whichever disk has less room (the
  // uploads' or the temporary folder's), and whether it is under the instance's warning. Null when it can't be read.
  // And whether Postgres (on a connection of its own, not behind the pool's queue) and Redis answer, within 2 seconds
  // each (0.10.0, F8): 503 when either doesn't, so Docker's healthcheck marks the container unhealthy; yes or no only,
  // no error's words.
  const healthDb = ownConnection(config.DATABASE_URL)
  fastify.addHook('onClose', () => healthDb.close())
  fastify.get('/health', async (_req, reply) => {
    const [stores, room] = await Promise.all([
      storesAnswer({ database: healthDb.probe, redis: () => fastify.redis.ping() }),
      freeSpace(fastify),
    ])
    const ok = stores.database && stores.redis
    if (!ok) reply.code(503)
    return {
      status: ok ? 'ok' : 'unavailable', timestamp: new Date().toISOString(), database: stores.database, redis: stores.redis,
      disk: room.least ? { free: room.least.free, total: room.least.total, low: room.low } : null,
    }
  })

  return fastify
}

// A promise that fails with nothing to catch it (0.10.0, S79): logged, and the server keeps serving. Node's default ends
// the process, which took every live connection and every request in flight down with one listener's slip. A thrown
// error nobody catches (uncaughtException) still ends it: the process may be in a state nothing planned for.
let logRejection = (err: unknown) => console.error('A promise failed with nothing to catch it:', errForLog(err))
process.on('unhandledRejection', (err) => logRejection(err))

async function start() {
  // A server that can't be built (a plugin that won't load, a setting it can't use) still stops, with its reason: the
  // handler above would otherwise keep a process that will never listen
  const app = await buildApp().catch((err: unknown) => {
    console.error(err)
    process.exit(1)
  })
  logRejection = (err) => app.log.error({ err }, 'a promise failed with nothing to catch it; still serving')
  // Test hooks set on in production are ignored (0.10.0, K1-D1: config.ts): said once, by name
  if (config.IGNORED_TEST_HOOKS.length) app.log.warn(`Ignored in production (NODE_ENV is ${nodeEnvWasSet ? config.NODE_ENV : 'unset, which is production'}): ${config.IGNORED_TEST_HOOKS.join(', ')}. Test hooks are only ever on in development and test.`)
  // deploy/.env's SIGN_UP_CHECK_PROVIDER=hcaptcha while hCaptcha isn't offered (0.10.0 k4d-hide): taken, changes nothing, said once
  const providerIgnored = ignoredProviderLine()
  if (providerIgnored) app.log.info(providerIgnored)
  // Working on Slandr (0.10.0, the seams batch): said at start, so a server built from source with .env.example's
  // development line isn't taken for one people can use (docs/self-hosting/building.md)
  if (config.TESTING) app.log.warn(`NODE_ENV is ${config.NODE_ENV}: this server is for working on Slandr, not for people to use. Test hooks on: ${config.TEST_HOOKS_ON.join(', ') || 'none'}. ${namedLimitsOn ? 'Limits on (RATE_LIMITS=on).' : 'Limits off (RATE_LIMITS=on turns them on).'} For an instance people use, leave NODE_ENV unset (production).`)
  try {
    // Stop cleanly on SIGTERM, and restart when a sign-in provider is saved.
    handleStops(app)
    // Servers from before 0.7.5 get their default categories, once, before
    // anyone asks for a channel list.
    const categorized = await setUpAllCategories(app.db)
    if (categorized) app.log.info(`Gave ${categorized} server${categorized === 1 ? '' : 's'} their default categories.`)
    // A connection made through an issuer its OpenID Connect provider no longer points at (0.9.18, part five) goes
    // before anyone can sign in with it: the providers this server runs were read as it started
    const dropped = await dropForeignConnections(app, { actorId: null }).catch((err) => { app.log.error({ err }, 'dropping connections to an old issuer failed'); return [] })
    if (dropped.length) app.log.info(`Dropped ${dropped.length} connection${dropped.length === 1 ? '' : 's'} made through an issuer a sign-in provider no longer points at.`)
    // A rotated root secret (0.10.0, S97): what was sealed or signed under an earlier one (BETTER_AUTH_PREVIOUS_SECRETS) is
    // written again under the current one, before anyone is let in (lib/rootSecret.ts); nothing to do with none listed
    if (config.BETTER_AUTH_PREVIOUS_SECRETS.length) {
      const n = config.BETTER_AUTH_PREVIOUS_SECRETS.length
      const r = await resealUnderCurrent(app.db).catch((err) => { app.log.error({ err }, 'writing values again under the current BETTER_AUTH_SECRET failed'); return null })
      if (r) app.log.info({ resealed: r.resealed, earlier: r.earlier }, `BETTER_AUTH_PREVIOUS_SECRETS lists ${n} earlier secret${n === 1 ? '' : 's'}: wrote ${r.resealed} value${r.resealed === 1 ? '' : 's'} again under the current one; ${r.earlier} still under an earlier one.`)
    }
    // Every secret kept in the database, opened once so the logs' cleaning knows it before its first use, and before anyone is let in (0.10.0, K1d)
    await learnStoredSecrets(app.db).catch((err) => app.log.warn({ err }, 'reading the stored secrets for the logs\' cleaning failed'))
    await app.listen({ port: config.PORT, host: config.HOST })
    // Whose the storage is (0.9.18): marked as this instance's when nothing says otherwise (lib/bucketOwner.ts)
    void claimBucket(app).catch((err) => app.log.warn({ err }, 'checking whose the storage is failed'))
    // Until first-run setup is done, whoever runs the server needs its code,
    // and the call sizes setup worked out for the machine (0.9.0) go on the
    // instance, so the Creator starts with them.
    const settings = await getInstanceSettings(app.db)
    if (!settings.setupCompletedAt) {
      app.log.info(`First-run setup code: ${setupCode()} (open the app to set up this instance)`)
      const sized = await applyCallSizes(app.db)
      if (Object.keys(sized).length) app.log.info({ sized }, 'Call sizes from the environment')
      // …and the nightly backup setup.sh chose (0.9.18), on unless it was told not to
      const nightly = await applyNightlyFromEnv(app.db, process.env, app.redis)
      if (nightly) app.log.info({ nightly }, 'The nightly backup from the environment')
    }
    // Outgoing webhooks (0.9.2): the queue's worker.
    startOutgoing(app)
    // Videos waiting their turn (0.9.19, part twelve): the worker takes up what waits, a restart's included
    startVideoQueue(app)
    // Sounds kept before 0.10.0 were stored as they came, tags and all: each is cleaned where it lies (F6, S72), by
    // one node at a time; a clean one is left as it is, so this rewrites nothing once it has run
    void cleanStoredSounds(app).then((done) => {
      if (done) app.log.info(done, `Stored sounds checked: ${done.checked}, cleaned of their tags: ${done.cleaned}, left as they were: ${done.left}, missing: ${done.missing}`)
    }).catch((err) => app.log.warn({ err }, 'cleaning the stored sounds failed'))
    // The cards public servers draw themselves (0.9.18): any missing or out of date (a new drawing, a new domain)
    void refreshAllCards(app.db, app.log).catch((err) => app.log.warn({ err }, 'drawing the public servers’ cards failed'))
    // The instance's own jobs (0.9.18): one whose runner a restart cut off is marked stopped, what it did kept; again
    // every half minute, for a job whose heartbeat was still fresh when this started. The host helper's are read from
    // its outbox: an answer that came while this was down is taken up now.
    // An update's end a restore took from the database is recorded again (0.10.0, K1f: lib/hostHelper.ts)
    // Each sweep below runs through every() (0.10.0, F7: lib/sweeps.ts): a turn that comes while its last run is still
    // going is skipped, and a store that doesn't answer is said at most once a minute
    const reconcileJobs = every(app.log, 'marking cut-off jobs stopped', 30 * 1000, () => reconcileStale(app).then(() => mergeHostJobs(app)).then(() => recordRestoredUpdates(app)))
    // …and an update still open as this starts is checked on: the helper ends one whose run is gone (the machine
    // restarted partway), and leaves one still going alone (lib/hostHelper.ts's checkOnUpdate)
    void reconcileJobs.now().then(() => checkOnUpdate(app, { by: null, atStart: true })).catch((err) => app.log.warn({ err }, 'checking on an open update failed'))
    // Ban evasion (0.9.18, part four): a deleted account's kept bans whose account is still there (its delete failed after
    // they were kept) go back to its bans
    void undoUnfinishedKeptBans(app.db).then((n) => { if (n) app.log.warn({ n }, 'undid kept bans of accounts that were not deleted') })
      .catch((err) => app.log.warn({ err }, 'checking kept bans failed'))
    // The ID tokens providers returned, kept as they came before 0.9.19, sealed like the other tokens (lib/idTokens.ts)
    void auth.$context.then(() => sealStoredIdTokens(app.db)).then((n) => { if (n) app.log.info({ n }, 'sealed the ID tokens kept as they came') })
      .catch((err) => app.log.warn({ err }, 'sealing the stored ID tokens failed'))
    // Keeping servers safe (0.9.12). Every half minute: lockdowns that started by themselves lift when their time
    // is up, and bans with a length end. Hourly: held messages nobody answered in three days are dropped, and the
    // list of scam sites is fetched again once it is a day old.
    every(app.log, 'sweeping lockdowns and bans', 30 * 1000, () => sweepSafety(app))
    // An instance Admin's look into a server (6.3) ends with its two hours, their open connections included.
    every(app.log, 'ending admin views', 30 * 1000, () => endStaleAdminViews(app))
    // Hourly, now and then each hour, each on its own (one slow one doesn't hold up the rest)
    const hourly = (what: string, run: () => Promise<unknown>) => void every(app.log, what, 60 * 60 * 1000, run).now()
    hourly('dropping old held messages', () => sweepHeld(app))
    hourly('fetching the scam sites list', () => sweepScamList(app))
    // Check for a newer Slandr (0.9.14): once a day, only while an Admin has it on
    hourly('checking for a newer Slandr', () => sweepVersionCheck(app))
    // The host helper (0.9.18): a ping every six hours while it's installed
    hourly('pinging the host helper', () => sweepHost(app))
    // Call reports (0.9.16): kept 30 days
    hourly('deleting old call reports', () => sweepCallReports(app))
    // Ban evasion (0.9.18, part four): a network address kept with a ban goes 90 days after it was last used
    hourly('pruning network addresses kept with bans', () => pruneAddresses(app.db))
    // What's kept for a time (0.9.19, part ten): reports and held messages' records a year, the audit log two, expired
    // invites 90 days, run-out sign-ins at once; once a day, one process at a time (lib/retention.ts)
    hourly('sweeping what has passed its time', () => sweepRetention(app))
    // Earned automatically (0.9.20): once a day, while it's on, the Users who meet its conditions become Hosts
    hourly('checking who has earned Host', () => sweepEarned(app))
    // Files uploaded for messages that were never sent (3.18): gone after a day. Hourly.
    hourly('removing unsent attachments', () => sweepUnsent(app.db, app.log))
    // Data downloads past their 7 days (5.17), and ones a restart cut off.
    // Scheduled events (0.9.11): the people interested in one are told when its time comes
    every(app.log, 'announcing events', 30 * 1000, () => sweepEvents(app))
    // Accounts being deleted with everything they posted (0.9.21, lib/erasure.ts): the next one taken up whenever the
    // erasure lane is free, now (one cut off by a restart carries on) and every minute after the jobs' reconcile
    const sweepErasures = every(app.log, 'taking up account deletions', 60 * 1000, () => erasureTick(app))
    setTimeout(() => void sweepErasures.now(), 5 * 1000).unref()

    hourly('sweeping data downloads', () => sweepExports(app))
    // Server archives past their week (0.9.2), and jobs a restart cut off.
    hourly('sweeping server archives', () => sweepArchives(app))
    // Who is in voice, from LiveKit: its webhooks while this was down are lost.
    if (config.VOICE) {
      // People talking at once and the new-member wait in calls (0.9.18, part seven): kept places, waits and LiveKit's view, every few seconds
      startTalkSweeps(app)
      // Then the calls in DMs and groups (0.9.18): one whose room LiveKit no longer has anyone in is over, rings that ran
      // out meanwhile are settled, the rest timed again. LiveKit out of reach: nothing is known to be over, they're timed
      syncVoiceState(app)
        .then(async (n) => {
          app.log.info(`Voice is on (LiveKit at ${config.LIVEKIT_HOST}); ${n} in voice now`)
          await resumeCalls(app, { restarted: true })
        }, async (err) => {
          app.log.warn({ err }, `Voice is on, but LiveKit at ${config.LIVEKIT_HOST} can't be reached yet`)
          await resumeCalls(app)
        })
        .catch((err) => app.log.warn({ err }, 'picking up the calls in conversations failed'))
      startCallSweeps(app)
    }
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

start()
