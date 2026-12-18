import { randomUUID } from 'node:crypto'
import { interfaceManifest } from '../../lib/interfaceManifest.js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { AcceptAboutSchema, UpdatePrivacySchema, CreateInstanceInviteSchema, DASHBOARD, EmailSettingsSchema, EmailTestSchema, UpdateAboutSchema, UpdateLanguagesSchema, UpdateSearchSchema, InstancePermissions, SOURCE_LANGUAGE, LanguageCodes, SocketEvents, UpdateInstanceSchema, canOpenInstanceAdmin, hasInstanceAccess, type HealthRow, issueWords, sourceArchiveUrl, tk, type InstanceSource } from '@slandr/shared'
import { auditLog, instanceJobs, instanceRoles, instanceSettings, invites, mailServerProposals, serverMembers, servers, user } from '../../db/index.js'
import { confirmationNeeded, confirmedRecently, requireAuth, requireInstancePermission, requireSignedIn } from '../../middleware/requireAuth.js'
import { guardName } from '../../middleware/guardName.js'
import { getInstanceSettings, instanceName } from '../../lib/instance.js'
import { answeredIn, noteInstanceLanguages } from '../../lib/i18n.js'
import { countPublicServers, hasPublicServers, hasVisitorPage, whenPublicServersChange } from '../../lib/publicServers.js'
import { instanceSearch, landingHtml } from '../../lib/landing.js'
import { isSetupCode } from '../../lib/setupCode.js'
import { mailChangeAllowed, mailTestAllowed, rateLimit } from '../../lib/rateLimit.js'
import { EmailOffError, SMTP_SECRET, composeEmail, describeSmtpError, envelopeFor, logoFor, senderOf, sendEmail, transportFor } from '../../lib/mailer.js'
import {
  creatorsChanged, proposalInfo, proposalServer, proposalSmtp, proposalWaiting, readProposal, sameLogin, savedSmtp, tellCreatorInApp,
  tellOldServer, waitsForTheCreator, whatChanged,
} from '../../lib/mailServer.js'
import { notify, noticeSubject } from '../../lib/reports.js'
import { decryptSecret, encryptSecret } from '../../lib/secrets.js'
import { generateCode, groupInviteSized, groupNeedsUses, inviteState, isUniqueViolation } from '../../lib/invites.js'
import { verificationMode } from '../../lib/verification.js'
import { activeProviders, sendVerificationLink } from '../../lib/auth.js'
import { audit } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { config } from '../../config.js'
import { VERSION } from '../../lib/version.js'
import { pluginSources } from '../../lib/pluginSources.js'
import { aboutInfo, aboutNeedsAccepting, aboutPage, acceptanceCount, listRevisions, privacyInfo, privacyNotice, readRevision, saveDocument } from '../../lib/about.js'
import { checkForNewerVersion, newerRelease, releaseSource, sourceKey, versionCheckView } from '../../lib/versionCheck.js'
import { availability, canUpdate } from '../../lib/hostHelper.js'
import { unreadCallReports } from '../../lib/callReports.js'
import { unreadProblemReports } from '../../lib/problemReports.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { freeSpace } from '../../lib/storage.js'
import { bucketOwnerKept } from '../../lib/bucketOwner.js'
import { backupHealthRows } from '../../lib/backups.js'
import { healthProblems } from '../../lib/hostHealth.js'
import { videoQueueView } from '../../lib/videoQueue.js'
import { talkCeilingChanged } from '../../lib/talk.js'
import { HCAPTCHA_TEST_SECRET, KEYS_REFUSED, SECRET_KEY, SIGN_UP_CHECK_SECRET, SITE_KEY, allowedProvider, askProvider, checkKind, hcaptchaOffered, signUpCheckInfo } from '../../lib/signUpCheck.js'

type Settings = Awaited<ReturnType<typeof getInstanceSettings>>

// PUT /api/instance/sign-up-check's body (0.10.0 k4d): which provider, its site key, and its secret (null or left out keeps
// the saved one); each checked for its form in the handler, in words of its own
const SignUpCheckBody = z.object({ provider: z.string().max(40), siteKey: z.string().max(200).optional(), secret: z.string().max(400).nullable().optional() })

const publicInfo = (s: Settings, anyPublic = false, visitorPage = false) => ({
  name: instanceName(),
  setupComplete: s.setupCompletedAt !== null,
  openRegistration: s.openRegistration,
  serverInvitesCreateAccounts: s.serverInvitesCreateAccounts,
  serverInviteSignUps: s.serverInviteSignUps,
  // Whether a server's invite may be a group invite (0.10.0 k4c, S122)
  serverGroupInvites: s.serverGroupInvites,
  // The sign-up check (0.10.0, K4): which one the sign-up and forgotten-password pages draw
  signUpCheck: signUpCheckInfo(s),
  defaultServerSlots: s.defaultServerSlots,
  emailEnabled: s.emailEnabled,
  emailVerification: verificationMode(s),
  // Voice channels work (LiveKit is set up)
  voiceEnabled: config.VOICE,
  attachmentLimitMb: s.attachmentLimitMb,
  linkPreviews: s.linkPreviews,
  // The looser list of link previews (0.9.15), off until an Admin turns it on
  loosePreviews: s.loosePreviews,
  // People may encrypt their DMs end to end (0.9.2): never in 1.0.0, which has no encrypted messages. The Admin's
  // setting stays stored as it was (instance_settings.e2ee_enabled), for a later version that brings them back
  e2eeEnabled: false,
  // GIF search through Klipy (0.7.7): on once an Admin entered a key
  gifSearch: !!s.klipyKey,
  screenSharesPerChannel: s.screenSharesPerChannel,
  // TURN on port 443, when voice is on (the name, which callers get anyway)
  turnDomain: config.VOICE ? config.TURN_DOMAIN : null,
  // Other ways to sign in (0.6.0): what this server started with, in order
  signInProviders: activeProviders,
  // About <instance> (0.7.2)
  about: aboutInfo(s),
  // The privacy notice (1.0.0): empty (off) until an Admin writes it
  privacy: privacyInfo(s),
  // Bots (0.8.0): how many each account may make
  botsPerAccount: s.botsPerAccount,
  // Public servers (0.9.10): allowed at all, and whether there is one to find (kept up to date by lib/publicServers)
  publicServers: s.publicServers,
  hasPublicServers: anyPublic,
  landingPage: s.landingPage,
  // Who runs it, said on three pages (0.10.0, K9)
  whoRunsLine: s.whoRunsLine,
  // Whether a signed-out visitor gets the front page at / (0.9.19, lib/publicServers: the page's own test)
  visitorPage,
  // Call capacity (0.9.0): each server's default limits, and the whole instance's
  callLimits: {
    perServer: { people: s.callPeoplePerServer, cameras: s.callCamerasPerServer, screens: s.callScreensPerServer },
    instance: { people: s.callPeople, cameras: s.callCameras, screens: s.callScreens },
  },
  // Video quality (0.9.0): the steps every server publishes at
  videoQuality: { camera: s.cameraQuality, screen: s.screenQuality },
  voiceQuality: s.voiceQuality,
  // Languages (0.9.20, Instance admin → Front page): the instance's own, and those people can choose (English first, always)
  language: s.language,
  languages: offeredOf(s),
  // Which Slandr, and so which API (docs/api)
  version: VERSION,
})

/** The languages people can choose here, in the list's order: English, then those the instance hasn't turned off */
const offeredOf = (s: Settings): string[] => LanguageCodes.filter((code) => code === SOURCE_LANGUAGE || s.languages.includes(code))

// The Email page's view of the settings: never the password itself.
const emailInfo = (s: Settings) => ({
  host: s.smtpHost,
  port: s.smtpPort,
  encryption: s.smtpEncryption,
  username: s.smtpUsername,
  from: s.smtpFrom,
  passwordSet: !!s.smtpPassword,
  enabled: s.emailEnabled,
  lastTestAt: s.emailLastTestAt,
})

// ------------------------------------------------------------------
// /api/instance — the instance as a whole: its public info, the Access
// settings and instance invites. Everything but the public info is for the
// Creator and Admins.
// ------------------------------------------------------------------
const instanceRoutes: FastifyPluginAsync = async (fastify) => {
  // Open tabs pick up changes to the public info (who must verify, whether
  // email works) without a reload.
  // The public info with what it asks the database: whether any server is public, and whether visitors get a front page
  const infoOf = async (s: Settings) => publicInfo(s, await hasPublicServers(fastify.db), await hasVisitorPage(fastify.db, s))
  const announce = (s: Settings) => { infoOf(s).then((instance) => fastify.io.emit(SocketEvents.INSTANCE_UPDATED, { instance })).catch(() => fastify.io.emit(SocketEvents.INSTANCE_UPDATED, { instance: publicInfo(s) })) }
  // A server went public or stopped being (0.9.19): the open tabs hear it, and read the front page's count again
  whenPublicServersChange(() => { getInstanceSettings(fastify.db).then(announce).catch((err) => fastify.log.warn({ err }, 'announcing public servers failed')) })

  // ----------------------------------------------------------------
  // GET /api/instance
  // Public (no sign-in): picks the setup, sign-in or invite-only screens.
  // ----------------------------------------------------------------
  fastify.get('/', async (_request, reply) => {
    return reply.send({ instance: await infoOf(await getInstanceSettings(fastify.db)) })
  })

  // ----------------------------------------------------------------
  // GET /api/instance/interface
  // Public (0.9.21): the Public Interface's manifest for this release (lib/interfaceManifest.ts): its entry points,
  // the Plugin API's operations, events, routes and schemas, each with the release it's designated since.
  // ----------------------------------------------------------------
  fastify.get('/interface', async (request, reply) => {
    const text = interfaceManifest()
    if (!text) return reply.status(404).send({ error: request.t('This server carries no interface manifest.') })
    return reply.header('Cache-Control', 'public, max-age=3600').type('application/json; charset=utf-8').send(text)
  })

  // ----------------------------------------------------------------
  // GET /api/instance/manifest.webmanifest
  // The installed app's manifest (0.7.1), named after the instance.
  // ----------------------------------------------------------------
  fastify.get('/manifest.webmanifest', async (request, reply) => {
    const { name } = await getInstanceSettings(fastify.db)
    // In the language the browser asks for (0.9.20; its words vary with Accept-Language, lib/i18n.ts)
    const { t } = request
    const icon = (src: string, size: number, purpose: 'any' | 'maskable' | 'monochrome') => ({ src, sizes: `${size}x${size}`, type: 'image/png', purpose })
    return reply
      .type('application/manifest+json')
      .header('Cache-Control', 'no-cache')
      .send({
        id: '/',
        name,
        short_name: name,
        description: t('Chat, voice and video on {{instance}}.', { instance: name }),
        lang: answeredIn(request),
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f6f3ec',
        theme_color: '#7B1B4E',
        // The app's own icon is the mark alone (0.9.3): on a taskbar the tile
        // draws the S too small to read. New names, so installed apps see
        // the change. Android's maskable icons and the shortcuts keep the tile.
        icons: [
          icon('/icon-mark-192.png', 192, 'any'),
          icon('/icon-mark-512.png', 512, 'any'),
          icon('/icon-maskable-192.png', 192, 'maskable'),
          icon('/icon-maskable-512.png', 512, 'maskable'),
          icon('/badge-96.png', 96, 'monochrome'),
        ],
        shortcuts: [
          // The dashboard (0.9.19: "Home" until then; its address stays /home)
          { name: t(DASHBOARD), short_name: t(DASHBOARD), description: t('What’s new, your messages, friends and servers'), url: '/home', icons: [icon('/icon-192.png', 192, 'any')] },
          { name: t('Notifications'), short_name: t('Notifications'), description: t('What reaches you, and on which devices'), url: '/settings/notifications', icons: [icon('/icon-192.png', 192, 'any')] },
        ],
        screenshots: [
          { src: '/screenshots/wide.png', sizes: '1600x1000', type: 'image/png', form_factor: 'wide', label: t('A channel on {{instance}}', { instance: name }) },
          { src: '/screenshots/narrow.png', sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: t('A channel on {{instance}}, on a phone', { instance: name }) },
        ],
      })
  })

  // ----------------------------------------------------------------
  // GET /api/instance/about
  // About <instance> (0.7.2): public, so it can be read before signing up. With (0.9.19) how many public
  // servers this person would find listed, which signed in /about shows under the page and the card names.
  // ----------------------------------------------------------------
  fastify.get('/about', async (request, reply) => {
    const about = await aboutPage(fastify.db, await getInstanceSettings(fastify.db))
    return reply.send({ about: { ...about, publicServers: await countPublicServers(fastify.db, request.user?.id ?? null) } })
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/about  { body, letEveryoneKnow, acceptAgain, changeNote? }
  // Writing it (6.13). "Let everyone know" marks the Front page card Updated
  // until people read it; "Ask everyone to accept it again" (which implies it)
  // raises the version, so everyone accepts before posting again. The
  // editor has read and accepted what they saved.
  // ----------------------------------------------------------------
  fastify.put('/about', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const result = UpdateAboutSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: result.error.issues[0] && issueWords(result.error.issues[0], request.t), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { body, acceptAgain, changeNote } = result.data
      const letEveryoneKnow = result.data.letEveryoneKnow || acceptAgain
      if (acceptAgain && !body.trim()) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Write something before asking everyone to accept it.') })
      }
      await getInstanceSettings(fastify.db) // makes sure the row exists
      const now = new Date()
      // The settings and the record's new row together (1.0.0, lib/about.ts saveDocument)
      const { settings: updated, revision } = await saveDocument(fastify.db, 'front', { body, by: request.user!.id, acceptAgain, changeNote, letEveryoneKnow }, now)
      const mine = { aboutAcceptedVersion: updated.aboutVersion, aboutSeenAt: now }
      // The editor accepts what they saved, and when (0.9.19), kept off what the socket says: a page saved empty has
      // nothing to accept, so it leaves their time alone (and, 1.0.0, the revision they accepted)
      await fastify.db.update(user).set({ ...mine, ...(body.trim() !== '' && { aboutAcceptedAt: now, aboutAcceptedRevision: revision }) }).where(eq(user.id, request.user!.id))
      fastify.io.to(userRoom(request.user!.id)).emit(SocketEvents.ABOUT_READ, { aboutAcceptedVersion: mine.aboutAcceptedVersion, aboutSeenAt: now.toISOString() })
      announce(updated)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'about.update',
        details: { letEveryoneKnow, acceptAgain, revision, ...(letEveryoneKnow && changeNote && { changeNote }) },
      })
      return reply.send({ about: await aboutPage(fastify.db, updated) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/privacy       PUT { body }
  // The privacy notice (1.0.0): public, so it's read before signing up (/privacy, and the sign-up box names it).
  // Written by whoever holds Edit the front page. Shown, never accepted: saving it asks nobody anything and holds
  // nobody back (a change people should hear about goes through the front page's Let everyone know). Every save adds a
  // row to the record.
  // ----------------------------------------------------------------
  fastify.get('/privacy', async (_request, reply) => {
    return reply.send({ privacy: privacyNotice(await getInstanceSettings(fastify.db)) })
  })

  fastify.put('/privacy', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const result = UpdatePrivacySchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: result.error.issues[0] && issueWords(result.error.issues[0], request.t), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      await getInstanceSettings(fastify.db) // makes sure the row exists
      const { settings: updated, revision } = await saveDocument(fastify.db, 'privacy', { body: result.data.body, by: request.user!.id })
      announce(updated)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'privacy.update', details: { revision, empty: result.data.body.trim() === '' } })
      return reply.send({ privacy: privacyNotice(updated) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/about/revisions?document=front|privacy&before=<id>     GET /api/instance/about/revisions/:id
  // The record (1.0.0), Front page → History: every save, newest first (100 a page), with who saved it and whether it
  // asked everyone to accept again; one with its whole text; and how many accounts hold the current version.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { document?: string; before?: string } }>('/about/revisions', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const document = request.query.document === 'privacy' ? 'privacy' : 'front'
      const before = Number(request.query.before)
      const page = await listRevisions(fastify.db, document, Number.isSafeInteger(before) && before > 0 ? before : undefined)
      const s = await getInstanceSettings(fastify.db)
      return reply.send({
        ...page,
        current: document === 'front' ? (aboutNeedsAccepting(s) ? s.aboutRevision : null) : (s.privacy.trim() ? s.privacyRevision : null),
        ...(document === 'front' && { version: s.aboutVersion, accepted: aboutNeedsAccepting(s) ? await acceptanceCount(fastify.db, s) : null }),
      })
    },
  })

  fastify.get<{ Params: { id: string } }>('/about/revisions/:id', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const id = Number(request.params.id)
      const revision = Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647 ? await readRevision(fastify.db, id) : null
      if (!revision) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ revision })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/source
  // Public (1.0.0): what /source shows of the server. The version it runs and that version's official archive, the
  // address where this instance's Admins publish its source (PATCH /api/instance { sourceUrl }, Manage access; null
  // until set), and the server's plugins by name, with what their package.json says (never a path).
  // ----------------------------------------------------------------
  fastify.get('/source', async (_request, reply) => {
    const s = await getInstanceSettings(fastify.db)
    const source: InstanceSource = { version: VERSION, sourceUrl: s.sourceUrl ?? null, official: sourceArchiveUrl(VERSION), plugins: await pluginSources() }
    return reply.send({ source })
  })

  // ----------------------------------------------------------------
  // GET /api/instance/search    PUT { title?, description?, google?, bing? }
  // Search and sharing on the Front page (0.9.18; the routes keep "about"'s neighbourhood, the page is the Front
  // page): the words search results and shared links use, and the Google and Bing codes, with Edit the front page.
  // "Keep this instance out of search engines" and the Front page switch are PATCH /api/instance's, with Manage
  // access. Reading needs either: whoever can change any of it sees the page. The preview image is
  // POST/DELETE /api/instance/search/image (routes/media).
  // ----------------------------------------------------------------
  const searchReaders = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user) return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
    const a = request.user.instance
    if (request.user.deactivatedAt || !(hasInstanceAccess(a, InstancePermissions.EDIT_ABOUT) || hasInstanceAccess(a, InstancePermissions.MANAGE_ACCESS))) return reply.status(403).send({ error: request.t('Forbidden') })
  }
  // (requireAuth first, 0.10.0 K2: the sign-in guard the route inventory counts; a deactivated account is told so)
  fastify.get('/search', {
    preHandler: [requireAuth, searchReaders],
    async handler(_request, reply) {
      return reply.send({ search: await instanceSearch(fastify.db, await getInstanceSettings(fastify.db)) })
    },
  })
  // GET /api/instance/front-page: the front page as a visitor gets it, for an editor (signed in, they get the app at /)
  fastify.get('/front-page', {
    preHandler: [requireAuth, searchReaders],
    async handler(request, reply) {
      const page = await landingHtml(fastify.db, { preview: true })
      if (!page) return reply.status(404).type('text/plain; charset=utf-8').send((await getInstanceSettings(fastify.db)).publicServers ? request.t('There’s no front page yet: it shows once a server is public.') : request.t('There’s no front page yet: it shows once a server is public and public servers are on.'))
      return reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').send(page)
    },
  })
  fastify.put('/search', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const result = UpdateSearchSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: result.error.issues[0] && issueWords(result.error.issues[0], request.t), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { title, description, google, bing } = result.data
      await getInstanceSettings(fastify.db) // makes sure the row exists
      const [updated] = await fastify.db.update(instanceSettings).set({
        ...(title !== undefined && { searchTitle: title }),
        ...(description !== undefined && { searchDescription: description }),
        ...(google !== undefined && { googleVerification: google }),
        ...(bing !== undefined && { bingVerification: bing }),
        updatedAt: new Date(),
      }).where(eq(instanceSettings.id, 1)).returning()
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'front.search',
        details: Object.fromEntries(Object.entries({ title, description, google, bing }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, k === 'google' || k === 'bing' ? (v ? 'set' : 'removed') : v])),
      })
      return reply.send({ search: await instanceSearch(fastify.db, updated) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/language  { language?, languages? }
  // Languages (0.9.20; Front page → Language): the front page's language (the public pages, emails to someone who chose
  // none, everyone's fallback) and the languages people can choose. English can't be turned off (it's the source), nor
  // can the front page's own language. Someone whose language is turned off gets their browser's again.
  // ----------------------------------------------------------------
  fastify.put('/language', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      const result = UpdateLanguagesSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: result.error.issues[0] && issueWords(result.error.issues[0], request.t), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const before = await getInstanceSettings(fastify.db) // also makes sure the row exists
      const language = result.data.language ?? before.language
      const languages = result.data.languages ? LanguageCodes.filter((c) => c === SOURCE_LANGUAGE || result.data.languages!.includes(c)) : offeredOf(before)
      if (!(languages as string[]).includes(language)) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('The front page’s language has to be one people can choose.') })
      }
      const off = offeredOf(before).filter((c) => !languages.includes(c))
      const on = languages.filter((c) => !offeredOf(before).includes(c))
      // A save that changes nothing changes nothing: no write, no entry in the audit log
      if (language === before.language && !on.length && !off.length) return reply.send({ language: before.language, languages: offeredOf(before) })
      const [updated] = await fastify.db.update(instanceSettings).set({ language, languages, updatedAt: new Date() }).where(eq(instanceSettings.id, 1)).returning()
      // This process's own copy of what's offered (lib/i18n), at once: requests here answer by the new list
      noteInstanceLanguages(updated)
      announce(updated)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'front.language',
        // What changed: the front page's language (and what it was), the languages turned on and off
        details: { ...(language !== before.language && { language, was: before.language }), ...(on.length && { on }), ...(off.length && { off }) },
      })
      return reply.send({ language: updated.language, languages: offeredOf(updated) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/about/accept  { version }
  // Accepting it (2.14): the version you read. If it changed meanwhile, read
  // it again first.
  // ----------------------------------------------------------------
  fastify.post('/about/accept', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const result = AcceptAboutSchema.safeParse(request.body ?? {})
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      const { version, revision } = result.data
      const now = new Date()
      // One statement (1.0.0): the version and, when the page sent it, the revision are compared with the settings as
      // they stand when it runs, so a save that lands while someone reads is refused, never accepted unseen. (A body
      // without a revision, from an older app, is checked by the version only, as before.) The revision accepted is
      // the current one. The time is kept from when they first accepted this version: accepting a later revision of
      // the same version (a quiet save) moves the revision, not the time. An empty page has nothing to accept, so it
      // leaves the time and the revision as they were.
      const settings = sql`(select about_version, about_revision, about from instance_settings where id = 1)`
      const done = await fastify.db.execute<{ v: number }>(sql`
        update "user" u set
          about_accepted_version = s.about_version,
          about_accepted_at = case when btrim(s.about) = '' then u.about_accepted_at
            when u.about_accepted_version is distinct from s.about_version then ${now} else u.about_accepted_at end,
          about_accepted_revision = case when btrim(s.about) = '' then u.about_accepted_revision else s.about_revision end,
          about_seen_at = ${now}
        from ${settings} s
        where u.id = ${request.user!.id} and s.about_version = ${version}
          ${revision != null ? sql`and btrim(s.about) <> '' and s.about_revision = ${revision}` : sql``}
        returning s.about_version as v`)
      if (!done.rows[0]) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('It changed while you were reading. Have a look at the new version.') })
      }
      const mine = { aboutAcceptedVersion: Number(done.rows[0].v), aboutSeenAt: now.toISOString() }
      fastify.io.to(userRoom(request.user!.id)).emit(SocketEvents.ABOUT_READ, mine)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(mine)
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/about/seen
  // You opened it: the Front page card stops saying Updated.
  // ----------------------------------------------------------------
  fastify.post('/about/seen', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const now = new Date()
      const [row] = await fastify.db.update(user).set({ aboutSeenAt: now }).where(eq(user.id, request.user!.id))
        .returning({ aboutAcceptedVersion: user.aboutAcceptedVersion })
      const mine = { aboutAcceptedVersion: row?.aboutAcceptedVersion ?? null, aboutSeenAt: now.toISOString() }
      fastify.io.to(userRoom(request.user!.id)).emit(SocketEvents.ABOUT_READ, mine)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(mine)
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/setup-code  { code }
  // Public, before first-run setup only: whether the setup code is right,
  // so the setup screen can say so before the account step. 204 or 403.
  // ----------------------------------------------------------------
  fastify.post<{ Body: { code?: unknown } }>('/setup-code', { preHandler: rateLimit('setupCode') }, async (request, reply) => {
    const settings = await getInstanceSettings(fastify.db)
    if (settings.setupCompletedAt) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This instance has already been set up.') })
    if (!isSetupCode(request.body?.code)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("That setup code isn't right.") })
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // GET /api/instance/admins
  // Who runs the instance: for people who need one (a deactivated account
  // past its window, a forgotten password without email).
  // ----------------------------------------------------------------
  // ----------------------------------------------------------------
  // GET /api/instance/me
  // Your instance role and permissions (what instance admin shows you).
  // ----------------------------------------------------------------
  const twoFactorOn = async (userId: string) =>
    !!(await fastify.db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)).limit(1))[0]?.on
  fastify.get('/me', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const access = request.user!.instance
      // Infinity doesn't survive JSON; the Creator's rank is null.
      // The version is for those who open instance admin (it shows there).
      return reply.send({
        access: { ...access, rank: access.isCreator ? null : access.rank },
        ...(canOpenInstanceAdmin(access) && { version: VERSION }),
        // A mail server waits for the Creator's answer (0.9.13): the count beside Email
        ...(access.isCreator && (await proposalWaiting(fastify.db)) && { mailServerWaiting: true }),
        // E5 (0.9.18, part five): Instance admin asks whoever runs the instance to turn on two-step sign-in. A reset
        // link sets a new password and signs nobody in; with two-step sign-in on, it is not enough to get in
        ...(canOpenInstanceAdmin(access) && !request.user!.bot && !(await twoFactorOn(request.user!.id)) && { twoFactorAdvised: true }),
      })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/health (0.9.14)
  // What needs an instance admin now, for Home's Instance health card: each
  // row only for whoever can answer it. A server locked down or under a raid
  // alert: Manage safety (named only to its members and to View servers;
  // anyone else hears how many, in one nameless row). Email off, or never tested, while sign-up asks
  // people to confirm their address: Manage email. A mail server change
  // waiting: the Creator, who alone answers it. A newer Slandr: the Creator
  // and Manage access, while the check is on. Call problems reported that no
  // Admin has opened (0.9.16): Manage access. The disk low (0.9.18): Manage
  // storage, and so is storage that isn't this instance's (orphan cleanup off). A backup that failed, or none in 3
  // days (0.9.18): the Creator.
  // What Instance admin → Health found wrong (0.9.18): the Creator.
  // Anyone else: no rows.
  // ----------------------------------------------------------------
  fastify.get('/health', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const access = request.user!.instance
      const has = (bit: number) => hasInstanceAccess(access, bit)
      const rows: HealthRow[] = []
      if (!canOpenInstanceAdmin(access)) return reply.send({ rows })
      if (has(InstancePermissions.MANAGE_SAFETY)) {
        const troubled = await fastify.db
          .select({ id: servers.id, name: servers.name, lockedDownAt: servers.lockedDownAt, raidAt: servers.raidAt, raidCount: servers.raidCount })
          .from(servers).where(sql`${servers.lockedDownAt} is not null or ${servers.raidAt} is not null`)
          .orderBy(sql`coalesce(${servers.raidAt}, ${servers.lockedDownAt}) desc`).limit(20)
        // Named only to its members and to View servers (who can list every server); to anyone else, counted
        const seesAll = has(InstancePermissions.VIEW_SERVERS)
        const yours = troubled.length && !seesAll
          ? new Set((await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers)
            .where(and(eq(serverMembers.userId, request.user!.id), inArray(serverMembers.serverId, troubled.map((s) => s.id))))).map((m) => m.serverId))
          : new Set<string>()
        const elsewhere = { servers: 0, lockedDown: 0 }
        for (const s of troubled) {
          if (!seesAll && !yours.has(s.id)) {
            elsewhere.servers++
            if (s.lockedDownAt) elsewhere.lockedDown++
            continue
          }
          rows.push({ kind: 'safety', serverId: s.id, serverName: s.name, lockedDownAt: s.lockedDownAt?.toISOString() ?? null, raidAt: s.raidAt?.toISOString() ?? null, raidCount: s.raidCount })
        }
        if (elsewhere.servers) rows.push({ kind: 'safety-elsewhere', ...elsewhere })
      }
      // The disk running low (0.9.18): Manage storage, who makes room (Instance admin → Storage), before
      // the rows below it: a full disk stops everything at once
      if (has(InstancePermissions.MANAGE_STORAGE)) {
        const room = await freeSpace(fastify)
        if (room.low && room.least) rows.push({ kind: 'disk', free: room.least.free, total: room.least.total, level: room.full ? 'full' : 'low', floorBytes: room.floorBytes })
        // The storage isn't this instance's (0.9.18): files nothing refers to stay where they are until it's put right
        const owner = await bucketOwnerKept(fastify)
        if (owner.state !== 'ours') rows.push({ kind: 'bucket', state: owner.state, ...(owner.reason && { reason: owner.reason }) })
      }
      // Backups (0.9.18): the Creator, whose page Backups is; the last one failed, none in 3 days, or the last copy off
      // the machine failed, and beside it, backups that never leave the machine
      if (access.isCreator && !access.passwordFirst) {
        rows.push(...(await backupHealthRows(fastify.db)))
        // Health (0.9.18): what Instance admin → Health found wrong, in one row (the view kept, looked at again in the
        // background; never holds Home up for long, never fails it)
        const problems = await healthProblems(fastify)
        if (problems.length) rows.push({ kind: 'host', problems })
        // Videos waiting their turn (0.9.19, part twelve): once the oldest has waited 10 minutes, a backlog worth a look
        const videos = await videoQueueView(fastify).catch(() => null)
        if (videos?.oldestAt && Date.now() - Date.parse(videos.oldestAt) >= 10 * 60_000) rows.push({ kind: 'video-queue', waiting: videos.waiting + videos.preparing, oldestAt: videos.oldestAt })
      }
      const settings = await getInstanceSettings(fastify.db)
      // Sign-up asks for a confirmed address (Access → email verification); turning email off turns that off too, so
      // in practice it's the test that was never sent
      if (has(InstancePermissions.MANAGE_EMAIL) && settings.emailVerification !== 'off') {
        if (!settings.emailEnabled) rows.push({ kind: 'email', state: 'off' })
        else if (!settings.emailLastTestAt) rows.push({ kind: 'email', state: 'untested' })
      }
      if (access.isCreator) {
        const proposal = await readProposal(fastify)
        if (proposal) {
          const [by] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, proposal.proposedById)).limit(1)
          rows.push({ kind: 'mail-server', proposedBy: by?.name ?? null, host: proposal.smtpHost })
        }
      }
      const source = has(InstancePermissions.MANAGE_ACCESS) ? await releaseSource(fastify) : null
      const latest = source ? newerRelease(settings, sourceKey(source)) : null
      // To the Creator where the helper can install it (0.9.18): Update now
      if (latest) {
        const helper = access.isCreator && !access.passwordFirst ? await availability() : null
        rows.push({ kind: 'version', running: VERSION, latest, ...(helper?.state === 'installed' && canUpdate(helper.status) && { update: true }) })
      }
      // An account's posts being deleted with it (0.9.21, lib/erasure.ts): Manage users, how far, never whose
      if (has(InstancePermissions.MANAGE_USERS)) {
        const [running] = await fastify.db.select({ progress: instanceJobs.progress, startedAt: instanceJobs.startedAt }).from(instanceJobs)
          .where(and(eq(instanceJobs.lane, 'erasure'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
        const [{ n: marked }] = await fastify.db.select({ n: sql<number>`count(*)::int` }).from(user).where(isNotNull(user.erasingAt))
        if (running || marked) rows.push({ kind: 'erasure', done: running?.progress?.done ?? 0, total: running?.progress?.total ?? 0, waiting: Math.max(0, marked - (running ? 1 : 0)), startedAt: running?.startedAt?.toISOString() ?? null })
      }
      // Call problems reported that no Admin has opened yet (0.9.16): Manage access, who reads them
      if (has(InstancePermissions.MANAGE_ACCESS)) {
        const unread = await unreadCallReports(fastify.db)
        if (unread) rows.push({ kind: 'call-reports', unread })
        // …and problems reported from anywhere in the app (0.9.19, part eleven), beside them
        const problems = await unreadProblemReports(fastify.db)
        if (problems) rows.push({ kind: 'problem-reports', unread: problems })
      }
      return reply.send({ rows })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/version (0.9.14)
  // Instance admin → Health's "Slandr here" (About's until 0.9.18): the version this instance runs,
  // and the check for a newer one (turned on and off with PATCH
  // /api/instance { versionCheck }). The Creator and Manage access; the
  // Creator also gets updating from here (0.9.18, `update`).
  // ----------------------------------------------------------------
  fastify.get('/version', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const access = request.user!.instance
      const creator = !!access.isCreator && !access.passwordFirst
      const view = await versionCheckView(fastify, creator)
      // What Update now's dialog asks for (the password again, a 2FA code), before it's refused
      if (creator) view.update.confirm = await confirmationNeeded(request)
      return reply.send(view)
    },
  })

  fastify.get('/admins', {
    preHandler: [requireSignedIn],
    async handler(_request, reply) {
      // The Creator, and everyone whose role can manage users (and so
      // restore a deactivated account), highest first.
      const rows = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user), role: user.role, roleName: instanceRoles.name, position: instanceRoles.position, permissions: instanceRoles.permissions })
        .from(user)
        .leftJoin(instanceRoles, eq(user.instanceRoleId, instanceRoles.id))
        .where(isNull(user.deactivatedAt))
        .orderBy(desc(instanceRoles.position), user.createdAt)
      const admins = rows
        .filter((r) => r.role === 'creator' || ((r.permissions ?? 0) & InstancePermissions.MANAGE_USERS) !== 0)
        .sort((a, b) => Number(b.role === 'creator') - Number(a.role === 'creator'))
        .map((r) => ({ id: r.id, name: r.name, image: r.image, roleName: r.role === 'creator' ? 'Creator' : r.roleName }))
      return reply.send({ admins })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/instance
  // Open or close registration, and the other access settings. The name is
  // the domain and can't be changed here.
  // ----------------------------------------------------------------
  fastify.patch('/', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const result = UpdateInstanceSchema.safeParse(request.body ?? {})
      if (!result.success) {
        // (and the first issue in words, which the page shows: fix round 3, a source address too long as the URL reads it)
        return reply.status(400).send({ error: request.t('Validation failed'), message: issueWords(result.error.issues[0], request.t), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const before = await getInstanceSettings(fastify.db) // also makes sure the row exists
      const { emailVerification, versionCheck } = result.data
      if (emailVerification && emailVerification !== 'off' && !before.emailEnabled) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Set up email before asking people to confirm theirs.') })
      }
      // The check for a newer Slandr (0.9.14) needs somewhere to ask: the address Slandr's public build names, or (0.9.18)
      // the host helper, which asks the repository this copy came from
      if (versionCheck && !before.versionCheck && !(await releaseSource(fastify))) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This copy of Slandr doesn’t name where to ask for releases, and there’s no helper on the machine to ask its repository, so it can’t check.') })
      }
      const [updated] = await fastify.db
        .update(instanceSettings)
        .set({ ...result.data, ...(versionCheck === false && { latestVersion: null, versionCheckedAt: null, versionCheckedUrl: null }), updatedAt: new Date() })
        .where(eq(instanceSettings.id, 1))
        .returning()
      // A new ceiling on people talking at once reaches the calls running now (0.9.18, part seven)
      if (result.data.callTalking !== undefined && result.data.callTalking !== before.callTalking) await talkCeilingChanged(fastify)
      // Turned on: it asks at once, then once a day (lib/versionCheck.ts); turned off, what it was told is forgotten
      if (versionCheck && !before.versionCheck) void checkForNewerVersion(fastify).catch((err) => fastify.log.warn({ err }, 'checking for a newer Slandr failed'))
      // Everyone confirms at 'everywhere', you included: your link goes out now.
      if (emailVerification === 'everywhere' && before.emailVerification !== 'everywhere' && !request.user!.emailVerified) {
        await sendVerificationLink(request.user!.email)
      }
      announce(updated)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.settings', details: result.data })
      return reply.send({ instance: await infoOf(updated) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/sign-up-check
  // The sign-up check's provider (0.10.0 k4d), for Access: which one
  // deploy/.env allows (SIGN_UP_CHECK_PROVIDER), which check is chosen
  // and which is asked now (Built in when the chosen provider is no
  // longer allowed), its site key, whether a secret is kept (never the
  // secret), whether they're the provider's test keys, and when the
  // provider last refused them. offered: whether hCaptcha is offered in
  // this version at all (k4d-hide: not in 0.10.0, and then allowed is
  // null whatever deploy/.env says).
  // ----------------------------------------------------------------
  fastify.get('/sign-up-check', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(_request, reply) {
      const s = await getInstanceSettings(fastify.db)
      let refused: { at: string; codes: string[] } | null = null
      try { refused = JSON.parse((await fastify.redis.get(KEYS_REFUSED)) ?? 'null') } catch { /* none kept */ }
      const secretSet = !!s.signUpCheckSecret
      return reply.header('Cache-Control', 'no-store').send({
        offered: hcaptchaOffered(),
        allowed: allowedProvider(),
        chosen: s.signUpCheck,
        asking: checkKind(s),
        siteKey: s.signUpCheckSiteKey,
        secretSet,
        testKeys: secretSet && decryptSecret(s.signUpCheckSecret, SIGN_UP_CHECK_SECRET) === HCAPTCHA_TEST_SECRET,
        keysRefusedAt: refused?.at ?? null,
      })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/sign-up-check  { provider: 'hcaptcha', siteKey, secret? }
  // Chooses the provider deploy/.env allows, with the instance's own
  // keys (409 while it allows none). The secret may be left out to keep
  // the one saved. Only its form can be checked first: hCaptcha answers
  // a made-up token the same with a right secret and a wrong one (the
  // k4d trial), so a wrong secret shows at the first sign-up (Access
  // says so, and Health's Recent errors). It is asked once anyway, so
  // a provider this server can't reach is said now, and a secret it
  // calls wrong is refused. Sealed, never sent back, audited without it.
  // While hCaptcha isn't offered in this version (k4d-hide), 400
  // PROVIDER_NOT_OFFERED for any provider, before anything is read.
  // ----------------------------------------------------------------
  fastify.put('/sign-up-check', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      if (!hcaptchaOffered()) {
        return reply.status(400).send({ error: request.t('Bad request'), code: 'PROVIDER_NOT_OFFERED', message: request.t('hCaptcha isn’t available in this version of Slandr, so it can’t be chosen. The sign-up check can be Off or Built in.') })
      }
      const parsed = SignUpCheckBody.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const body = parsed.data
      const allowedNow = allowedProvider()
      if (!allowedNow || body.provider !== allowedNow) {
        return reply.status(409).send({ error: request.t('Conflict'), code: 'PROVIDER_NOT_ALLOWED', message: request.t('This instance’s deploy/.env doesn’t allow an outside provider for the sign-up check (SIGN_UP_CHECK_PROVIDER).') })
      }
      // (kept in lower case, as hCaptcha shows it, so a test key typed in capitals is still seen as the test key: read round 2, N1)
      const siteKey = typeof body.siteKey === 'string' ? body.siteKey.trim().toLowerCase() : ''
      if (!SITE_KEY.test(siteKey)) {
        return reply.status(400).send({ error: request.t('Validation failed'), code: 'SITE_KEY', message: request.t('Paste the site key from your hCaptcha account: letters and digits in groups, like 10000000-ffff-ffff-ffff-000000000001.') })
      }
      const before = await getInstanceSettings(fastify.db)
      const given = typeof body.secret === 'string' ? body.secret.trim() : body.secret == null ? null : undefined
      if (given === undefined || (given !== null && !SECRET_KEY.test(given))) {
        return reply.status(400).send({ error: request.t('Validation failed'), code: 'SECRET_KEY', message: request.t('That isn’t an hCaptcha secret key. Copy it whole from your hCaptcha account’s settings (it starts with 0x or ES_).') })
      }
      const secret = given ?? decryptSecret(before.signUpCheckSecret, SIGN_UP_CHECK_SECRET)
      if (!secret) return reply.status(400).send({ error: request.t('Validation failed'), code: 'SECRET_KEY', message: request.t('Paste the secret key too.') })
      // Asked once with a made-up token: no answer is a provider this server can't reach
      const answer = await askProvider(fastify, secret, 'slandr-key-check', siteKey)
      if (!answer) {
        return reply.status(502).send({ error: request.t('Bad gateway'), code: 'PROVIDER_UNREACHABLE', message: request.t('hCaptcha couldn’t be reached from this server, so nothing was saved. Check the server can reach api.hcaptcha.com, then try again.') })
      }
      const codes = Array.isArray(answer['error-codes']) ? answer['error-codes'] : []
      if (codes.includes('invalid-input-secret') || codes.includes('missing-input-secret')) {
        return reply.status(400).send({ error: request.t('Validation failed'), code: 'SECRET_KEY', message: request.t('hCaptcha says that secret key isn’t right.') })
      }
      const [updated] = await fastify.db.update(instanceSettings).set({
        signUpCheck: 'hcaptcha', signUpCheckSiteKey: siteKey,
        ...(given && { signUpCheckSecret: encryptSecret(given, SIGN_UP_CHECK_SECRET) }), updatedAt: new Date(),
      }).where(eq(instanceSettings.id, 1)).returning()
      await fastify.redis.del(KEYS_REFUSED).catch(() => {})
      announce(updated)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.sign-up-check', details: { provider: allowedNow, siteKey, secretReplaced: !!given } })
      return reply.send({ instance: await infoOf(updated) })
    },
  })

  // ----------------------------------------------------------------
  // The outgoing email settings (6.5), and the mail path (0.9.13): a new
  // server, port, encryption, username or password chosen by anyone but
  // the Creator waits as a proposal until the Creator approves it
  // (lib/mailServer.ts). Saving, turning email off and approving ask for
  // the 5-minute Confirm it's you, before the form is read.
  // ----------------------------------------------------------------
  const MAIL = requireInstancePermission(InstancePermissions.MANAGE_EMAIL)
  const NO_PROPOSAL = tk('There is no proposed mail server.')
  const REPLACED = tk('That proposal was replaced while you were reading. Read the new one before you answer.')
  const STILL_WAITING = tk('Nothing was changed. The proposal is still waiting.')
  const IdSchema = z.object({ id: z.string().uuid() })
  const SETTINGS_MOVED = tk('The email settings changed while you were saving. Read them again before you save.')
  /** The page's answer: the settings in use, and whatever waits. */
  const answer = async (request: FastifyRequest, s?: Settings) => {
    const settings = s ?? await getInstanceSettings(fastify.db)
    return { email: emailInfo(settings), proposal: await proposalInfo(fastify.db, await readProposal(fastify), request.user!, settings) }
  }
  /** Where mail goes, whose account sends it, and as whom: as they were read (`IS NOT DISTINCT FROM`, so nulls compare too). */
  const asRead = (s: Settings) => and(eq(instanceSettings.id, 1),
    sql`${instanceSettings.smtpHost} IS NOT DISTINCT FROM ${s.smtpHost}`, sql`${instanceSettings.smtpPort} IS NOT DISTINCT FROM ${s.smtpPort}`,
    sql`${instanceSettings.smtpEncryption} IS NOT DISTINCT FROM ${s.smtpEncryption}`, sql`${instanceSettings.smtpUsername} IS NOT DISTINCT FROM ${s.smtpUsername}`,
    sql`${instanceSettings.smtpPassword} IS NOT DISTINCT FROM ${s.smtpPassword}`, sql`${instanceSettings.smtpFrom} IS NOT DISTINCT FROM ${s.smtpFrom}`,
    eq(instanceSettings.emailEnabled, s.emailEnabled))
  const sameAsRead = (a: Settings, b: Settings) => a.smtpHost === b.smtpHost && a.smtpPort === b.smtpPort && a.smtpEncryption === b.smtpEncryption
    && a.smtpUsername === b.smtpUsername && a.smtpPassword === b.smtpPassword && a.smtpFrom === b.smtpFrom && a.emailEnabled === b.emailEnabled
  /**
   * Email is off because the Creator turned it off (the latest of the email settings' entries in the Audit log): as it was
   * when they did, which the entry says, not who is Creator now (the Creator may have handed the role on, or be gone). An
   * entry from before that was written counts as the Creator's.
   */
  const offByTheCreator = async () => {
    const [last] = await fastify.db.select({ action: auditLog.action, byCreator: sql<string | null>`${auditLog.details}->>'byCreator'` }).from(auditLog)
      .where(sql`${auditLog.action} in ('email.off', 'email.update', 'email.proposal-approved')`)
      .orderBy(desc(auditLog.createdAt)).limit(1)
    return last?.action === 'email.off' && last.byCreator !== 'false'
  }
  /** Only the Creator answers a proposal: said before anything else is asked (a password included). */
  const creatorOnly = (answer: 'approve' | 'refuse') => guardName(async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user?.instance.isCreator) return reply.status(403).send({ error: request.t('Forbidden'), message: answer === 'approve' ? request.t('Only the Creator approves a mail server.') : request.t('Only the Creator refuses a mail server.') })
  }, `creatorOnly(${answer})`)

  // GET /api/instance/email
  fastify.get('/email', {
    preHandler: [MAIL],
    async handler(request, reply) {
      return reply.send(await answer(request))
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/email
  // Connects and logs in with the new settings first; only a working setup
  // is saved (and turns email on). An empty password keeps the saved one,
  // for the server it was saved for and no other (0.9.13): with another
  // server, port, username or encryption the password is asked for again,
  // before anything connects anywhere. The Creator's save is at once;
  // anyone else's new server, port, encryption, username, password or
  // Send as address is kept as a proposal (202) and the instance goes on as
  // it was. Before the mail path changes, the Creator and the old Send as
  // address are told through the server in use until then, once nothing
  // read has changed; the save itself only writes over what it read (409).
  // ----------------------------------------------------------------
  fastify.put('/email', {
    preHandler: [MAIL, confirmedRecently],
    async handler(request, reply) {
      const result = EmailSettingsSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const input = result.data
      const me = request.user!
      // Each change by someone who isn't the Creator mails the Creator: ten an hour (always on, lib/rateLimit.ts)
      if (!me.instance.isCreator && !(await mailChangeAllowed(fastify, me.id))) {
        return reply.status(429).send({ error: request.t('That’s a lot of changes to the mail server for one hour. Wait a while and try again.') })
      }
      const current = await getInstanceSettings(fastify.db)
      const same = sameLogin(current, input)
      if (input.username && !input.password && current.smtpPassword && !same) {
        return reply.status(400).send({ error: request.t('Enter the password again: the server, port, username or encryption changed.') })
      }
      const password = input.password || (input.username && same ? decryptSecret(current.smtpPassword, SMTP_SECRET) ?? '' : '')
      if (input.username && !password) {
        return reply.status(400).send({ error: request.t('Enter the password for that username.') })
      }

      const smtp = { host: input.host, port: input.port, encryption: input.encryption, username: input.username, password, from: input.from }
      try {
        await transportFor(smtp).verify()
      } catch (err) {
        return reply.status(400).send({ error: describeSmtpError(err, input.host, input.port, request.t) })
      }

      // Nothing is told about settings that someone else changed while this one was being checked
      if (!sameAsRead(current, await getInstanceSettings(fastify.db))) return reply.status(409).send({ error: request.t(SETTINGS_MOVED) })
      const old = savedSmtp(current)
      const changed = whatChanged(current, input)
      // Where mail went before, for the Audit log (never a password).
      const was = {
        ...(current.smtpHost && current.smtpHost.trim().toLowerCase() !== input.host.toLowerCase() && { hostWas: current.smtpHost }),
        ...(current.smtpHost && current.smtpPort !== input.port && { portWas: current.smtpPort }),
        ...(current.smtpHost && (current.smtpEncryption ?? 'starttls') !== input.encryption && { encryptionWas: current.smtpEncryption ?? 'starttls' }),
        ...(current.smtpHost && (current.smtpUsername ?? '') !== input.username && { usernameWas: current.smtpUsername }),
        ...(changed.from && current.smtpFrom && { fromWas: current.smtpFrom }),
      }
      const passwordNote = !input.username ? 'none' : input.password ? 'replaced' : 'kept'

      // Turned off by the Creator (perhaps because the server or its login leaked): only the Creator turns it back on at once
      if (waitsForTheCreator(me.instance, changed) || (!me.instance.isCreator && changed.turningOn && (await offByTheCreator()))) {
        const after = { host: input.host, port: input.port, encryption: input.encryption, username: input.username || null, from: input.from }
        const toldOldServer = old ? await tellOldServer(fastify.db, { kind: 'proposed', who: me.name, before: old, after, emailWasOn: current.emailEnabled }) : false
        const replaced = await readProposal(fastify)
        const values = {
          id: randomUUID(), smtpHost: input.host, smtpPort: input.port, smtpEncryption: input.encryption,
          smtpUsername: input.username || null, smtpPassword: input.username ? encryptSecret(password, SMTP_SECRET) : null, smtpFrom: input.from,
          proposedById: me.id, proposedAt: new Date(), toldOldServer,
        }
        await fastify.db.insert(mailServerProposals).values({ slot: 1, ...values })
          .onConflictDoUpdate({ target: mailServerProposals.slot, set: values })
        const [replacedBy] = replaced && replaced.proposedById !== me.id
          ? await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, replaced.proposedById)).limit(1) : []
        await audit(fastify.db, {
          actorId: me.id, category: 'access', action: 'email.proposed',
          details: {
            host: input.host, port: input.port, encryption: input.encryption, username: input.username || null, from: input.from,
            password: passwordNote, ...was, emailWasOn: current.emailEnabled, ...(replacedBy && { replaced: replacedBy.name }), toldOldServer,
          },
        })
        await tellCreatorInApp(fastify, (t) => (toldOldServer
          ? t('{{name}} proposed a new mail server ({{host}}). Nothing changes until you approve it in Control panel → Email.', { name: me.name, host: input.host })
          : t('{{name}} proposed a new mail server ({{host}}). Nothing changes until you approve it in Control panel → Email. The email about it could not be sent.', { name: me.name, host: input.host })), me.id)
        if (replaced && replaced.proposedById !== me.id) {
          await notify(fastify, replaced.proposedById, (t) => t('{{name}} proposed a different mail server, which replaced yours ({{host}}).', { name: me.name, host: replaced.smtpHost }), 'mail-server', noticeSubject.instance)
        }
        return reply.status(202).send(await answer(request, current))
      }

      // Saved at once: told first when where mail goes, Send as, or whether it goes at all changes
      // (not for the Creator replacing only the password, and not for a save that changes nothing).
      let toldOldServer: boolean | undefined
      if (old) {
        const after = { host: input.host, port: input.port, encryption: input.encryption, username: input.username || null, from: input.from }
        const notices = changed.destination
          ? [{ kind: 'changed' as const, who: me.name, before: old, after }]
          : [
              ...(changed.turningOn ? [{ kind: 'on-again' as const, who: me.name, before: old }] : []),
              ...(changed.from ? [{ kind: 'send-as' as const, who: me.name, before: old, after: input.from }] : []),
            ]
        // Side by side: a dead old server costs one notice's 12 seconds, not one each
        if (notices.length) toldOldServer = (await Promise.all(notices.map((n) => tellOldServer(fastify.db, n)))).some(Boolean)
      }

      const [updated] = await fastify.db
        .update(instanceSettings)
        .set({
          smtpHost: input.host,
          smtpPort: input.port,
          smtpEncryption: input.encryption,
          smtpUsername: input.username || null,
          smtpPassword: input.username ? encryptSecret(password, SMTP_SECRET) : null,
          smtpFrom: input.from,
          emailEnabled: true,
          updatedAt: new Date(),
        })
        // Only over what was read: a slower save never writes an older server back over a newer change
        .where(asRead(current))
        .returning()
      if (!updated) return reply.status(409).send({ error: request.t(SETTINGS_MOVED) })
      announce(updated)
      // Where mail goes now and where it went before; whether the password was entered or the saved one kept, never the password.
      await audit(fastify.db, {
        actorId: me.id, category: 'access', action: 'email.update',
        details: {
          host: input.host, port: input.port, encryption: input.encryption, username: input.username || null, from: input.from,
          password: passwordNote, ...was, ...(changed.turningOn && { turnedOn: true }), ...(toldOldServer !== undefined && { toldOldServer }),
        },
      })
      if (!me.instance.isCreator) {
        if (changed.turningOn) await tellCreatorInApp(fastify, (t) => t('{{name}} turned email back on, through {{host}} as before.', { name: me.name, host: input.host }), me.id)
        if (changed.from) await tellCreatorInApp(fastify, (t) => t('{{name}} changed the name email is sent as to {{from}}.', { name: me.name, from: input.from }), me.id)
      } else if (changed.destination) {
        // The Creator's own new server answers a proposal still waiting: approving it later would undo this change
        const waiting = await readProposal(fastify)
        const [gone] = waiting ? await fastify.db.delete(mailServerProposals).where(eq(mailServerProposals.id, waiting.id)).returning({ id: mailServerProposals.id }) : []
        if (waiting && gone) {
          const [proposer] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, waiting.proposedById)).limit(1)
          await audit(fastify.db, {
            actorId: me.id, category: 'access', action: 'email.proposal-refused', targetUserId: waiting.proposedById,
            details: { name: proposer?.name ?? null, host: waiting.smtpHost, from: waiting.smtpFrom, byChange: true },
          })
          await notify(fastify, waiting.proposedById, (t) => t('The Creator changed the mail server, so the one you proposed ({{host}}) was dropped.', { host: waiting.smtpHost }), 'mail-server', noticeSubject.instance)
          creatorsChanged(fastify)
        }
      }
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await answer(request, updated))
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/email/test  { which?: 'current' | 'proposed' }
  // A test email to your own address, through the server in use, or
  // through the one waiting for the Creator (0.9.13). A test carries no
  // link, so sending one through a server not yet approved gives nothing away.
  // ----------------------------------------------------------------
  fastify.post('/email/test', {
    preHandler: [MAIL],
    async handler(request, reply) {
      const parsed = EmailTestSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      // Each goes through the instance's mail server (or a proposed one): ten an hour (always on, lib/rateLimit.ts)
      if (!(await mailTestAllowed(fastify, request.user!.id))) return reply.status(429).send({ error: request.t('That’s a lot of test emails for one hour. Wait a while and try again.') })
      const settings = await getInstanceSettings(fastify.db)
      const to = request.user!.email
      // In the asker's language (0.9.20): it's theirs
      const message = (subject: string) => ({
        to, subject,
        ...composeEmail({
          instanceName: settings.name,
          language: answeredIn(request),
          heading: request.t('Email works'),
          paragraphs: [request.t('This is a test from {{instance}}. Password reset links and other emails will arrive like this one.', { instance: settings.name })],
        }),
      })
      if (parsed.data.which === 'proposed') {
        const row = await readProposal(fastify)
        if (!row) return reply.status(404).send({ error: request.t(NO_PROPOSAL) })
        const smtp = proposalSmtp(row)
        if (!smtp) return reply.status(502).send({ error: request.t('The proposed server’s password can’t be read any more. Propose it again.') })
        const email = message(request.t('Test email from {{instance}} (proposed server)', { instance: settings.name }))
        const attachments = logoFor(email.html)
        try {
          await transportFor(smtp).sendMail({ ...email, from: senderOf(smtp.from), envelope: envelopeFor(smtp.from, email.to), ...(attachments && { attachments }) })
        } catch (err) {
          return reply.status(502).send({ error: describeSmtpError(err, smtp.host, smtp.port, request.t, null) })
        }
        return reply.send({ ...(await answer(request, settings)), sentTo: to, through: smtp.host })
      }
      try {
        await sendEmail(fastify.db, message(request.t('Test email from {{instance}}', { instance: settings.name })))
      } catch (err) {
        if (err instanceof EmailOffError) return reply.status(409).send({ error: request.t('Set up email first.') })
        return reply.status(502).send({ error: describeSmtpError(err, settings.smtpHost ?? '', settings.smtpPort ?? 0, request.t, null) })
      }
      const [updated] = await fastify.db
        .update(instanceSettings)
        .set({ emailLastTestAt: new Date() })
        .where(eq(instanceSettings.id, 1))
        .returning()
      return reply.send({ ...(await answer(request, updated)), sentTo: to, through: settings.smtpHost })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/email — turn email off, at once, for anyone with
  // Manage email. The settings stay, so saving them again turns it back on.
  // Verification goes back to Off: nobody could get a link. The Creator and
  // the Send as address are told first, through the server being turned off.
  // Past the hourly limit of changes it still goes through (the safe
  // direction): counted, told in the app only, and no mail is sent about it.
  // ----------------------------------------------------------------
  fastify.delete('/email', {
    preHandler: [MAIL, confirmedRecently],
    async handler(request, reply) {
      const me = request.user!
      const current = await getInstanceSettings(fastify.db)
      if (!current.emailEnabled) return reply.send(await answer(request, current))
      // Counted with the changes (0.9.13), as it mails the Creator too; past the limit only that mail is left out
      const mayMail = me.instance.isCreator || (await mailChangeAllowed(fastify, me.id))
      const old = mayMail ? savedSmtp(current) : null
      const toldOldServer = old ? await tellOldServer(fastify.db, { kind: 'off', who: me.name, before: old }) : false
      const [updated] = await fastify.db
        .update(instanceSettings)
        .set({ emailEnabled: false, emailVerification: 'off', updatedAt: new Date() })
        .where(eq(instanceSettings.id, 1))
        .returning()
      announce(updated)
      // Whether the Creator turned it off is kept as it is now: it decides who may turn it back on at once
      await audit(fastify.db, { actorId: me.id, category: 'access', action: 'email.off', details: { host: current.smtpHost, toldOldServer, byCreator: me.instance.isCreator } })
      if (!me.instance.isCreator) {
        await tellCreatorInApp(fastify, (t) => t('{{name}} turned email off. People who forget their password ask an Admin now. Control panel → Email turns it back on.', { name: me.name }), me.id)
      }
      return reply.send(await answer(request, updated))
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/email/proposal/approve  { id }
  // The Creator only, the proposal they read. The proposed server is
  // checked once more; then the Creator and the old Send as address are
  // told through the server in use until now, and the settings switch.
  // ----------------------------------------------------------------
  fastify.post('/email/proposal/approve', {
    preHandler: [MAIL, creatorOnly('approve'), confirmedRecently],
    async handler(request, reply) {
      const me = request.user!
      const body = IdSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
      const row = await readProposal(fastify)
      if (!row) return reply.status(404).send({ error: request.t(NO_PROPOSAL) })
      if (row.id !== body.data.id) return reply.status(409).send({ error: request.t(REPLACED) })
      const smtp = proposalSmtp(row)
      if (!smtp) return reply.status(400).send({ error: `${request.t('The proposed server’s password can’t be read any more.')} ${request.t(STILL_WAITING)}` })
      try {
        await transportFor(smtp).verify()
      } catch (err) {
        return reply.status(400).send({ error: describeSmtpError(err, smtp.host, smtp.port, request.t, STILL_WAITING) })
      }
      const current = await getInstanceSettings(fastify.db)
      const [proposer] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, row.proposedById)).limit(1)
      const old = savedSmtp(current)
      // The proposal row is held from here to the switch, so the switch is made only for the proposal still waiting. The
      // notice through the old server goes after it (0.10.0 F9a fix round 1: sent inside, it held a second connection and
      // the row's lock across up to 12 seconds of SMTP); it carries the old server's settings read above
      const switched = await fastify.db.transaction(async (tx) => {
        const [still] = await tx.select().from(mailServerProposals).for('update')
        if (!still || still.id !== row.id) return null
        const [saved] = await tx.update(instanceSettings).set({
          smtpHost: still.smtpHost, smtpPort: still.smtpPort, smtpEncryption: still.smtpEncryption, smtpUsername: still.smtpUsername,
          smtpPassword: still.smtpPassword, smtpFrom: still.smtpFrom, emailEnabled: true, updatedAt: new Date(),
        }).where(eq(instanceSettings.id, 1)).returning()
        await tx.delete(mailServerProposals).where(eq(mailServerProposals.id, still.id))
        const entry = await audit(tx, {
          actorId: me.id, category: 'access', action: 'email.proposal-approved', targetUserId: still.proposedById,
          details: {
            name: proposer?.name ?? null, host: still.smtpHost, port: still.smtpPort, encryption: still.smtpEncryption, username: still.smtpUsername, from: still.smtpFrom,
            hostWas: current.smtpHost, portWas: current.smtpPort, encryptionWas: current.smtpEncryption, usernameWas: current.smtpUsername, fromWas: current.smtpFrom,
            // (not known yet: the notice goes after the commit, and this says so if the process stops before it's sent)
            emailWasOn: current.emailEnabled, toldOldServer: null,
          },
        })
        return { saved, still, entry }
      })
      if (!switched) return reply.status(409).send({ error: request.t(REPLACED) })
      const updated = switched.saved
      const toldOldServer = old ? await tellOldServer(fastify.db, { kind: 'approved', who: me.name, proposer: proposer?.name ?? 'Someone', before: old, after: proposalServer(switched.still) }) : false
      // (the audit row says whether the old server was told, as before: null until then)
      if (switched.entry) await fastify.db.update(auditLog).set({ details: sql`${auditLog.details} || ${JSON.stringify({ toldOldServer })}::jsonb` }).where(eq(auditLog.id, switched.entry.id))
      announce(updated)
      await notify(fastify, row.proposedById, (t) => t('The Creator approved the mail server you proposed ({{host}}). Email goes through it now.', { host: row.smtpHost }), 'mail-server', noticeSubject.instance)
      creatorsChanged(fastify)
      return reply.send({ email: emailInfo(updated), proposal: null })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/email/proposal/refuse  { id }
  // The Creator only. Nothing about the mail path changes, so nothing is
  // asked and no email is sent; whoever proposed it is told.
  // ----------------------------------------------------------------
  fastify.post('/email/proposal/refuse', {
    preHandler: [MAIL, creatorOnly('refuse')],
    async handler(request, reply) {
      const me = request.user!
      const body = IdSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
      const row = await readProposal(fastify)
      if (!row) return reply.status(404).send({ error: request.t(NO_PROPOSAL) })
      if (row.id !== body.data.id) return reply.status(409).send({ error: request.t(REPLACED) })
      const [gone] = await fastify.db.delete(mailServerProposals).where(eq(mailServerProposals.id, row.id)).returning({ id: mailServerProposals.id })
      if (!gone) return reply.status(409).send({ error: request.t(REPLACED) })
      const [proposer] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, row.proposedById)).limit(1)
      await audit(fastify.db, {
        actorId: me.id, category: 'access', action: 'email.proposal-refused', targetUserId: row.proposedById,
        details: { name: proposer?.name ?? null, host: row.smtpHost, from: row.smtpFrom },
      })
      await notify(fastify, row.proposedById, (t) => t('The Creator refused the mail server you proposed ({{host}}). The instance keeps the one it had.', { host: row.smtpHost }), 'mail-server', noticeSubject.instance)
      creatorsChanged(fastify)
      return reply.send(await answer(request))
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/email/proposal — whoever proposed it takes it back.
  // ----------------------------------------------------------------
  fastify.delete('/email/proposal', {
    preHandler: [MAIL],
    async handler(request, reply) {
      const me = request.user!
      const row = await readProposal(fastify)
      if (!row) return reply.status(404).send({ error: request.t(NO_PROPOSAL) })
      if (row.proposedById !== me.id) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only whoever proposed it can withdraw it. The Creator can refuse it.') })
      }
      // Counted once: only what this request deleted is withdrawn (one answered or replaced meanwhile is not there)
      const [gone] = await fastify.db.delete(mailServerProposals).where(eq(mailServerProposals.id, row.id)).returning({ id: mailServerProposals.id })
      if (!gone) return reply.status(404).send({ error: request.t(NO_PROPOSAL) })
      await audit(fastify.db, { actorId: me.id, category: 'access', action: 'email.proposal-withdrawn', details: { host: row.smtpHost, from: row.smtpFrom } })
      creatorsChanged(fastify)
      return reply.send(await answer(request))
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/invites
  // An invite that creates an account without joining any server.
  // ----------------------------------------------------------------
  fastify.post('/invites', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const result = CreateInstanceInviteSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { maxUses, expiresInHours, grantsHost, forGroup } = result.data
      if (grantsHost && !hasInstanceAccess(request.user!.instance, InstancePermissions.HOST_INVITES)) {
        // (its code since fix round 2, N5: the invite dialog shows a refusal's own words only for a host or group code)
        return reply.status(403).send({ error: request.t('Forbidden'), code: 'HOST_INVITES_ROLE', message: request.t("Your role can't make invites that let people host servers.") })
      }
      // A group invite (0.10.0 k4c, S122): ticked for a group signing up together, so its sign-ups from one address aren't
      // held to that address's 10 an hour; it needs max uses (K4C-D2)
      if (forGroup && request.user!.bot) return reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITE_BOT', message: request.t('A bot can’t make a group invite.') })
      if (forGroup && request.user!.demo) return reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITE_DEMO', message: request.t('A demo account can’t make a group invite.') })
      if (forGroup && !groupInviteSized(maxUses)) return groupNeedsUses(request, reply)
      const expiresAt = expiresInHours ? new Date(Date.now() + expiresInHours * 3_600_000) : null

      // A code collision is astronomically unlikely, but retry rather than 500.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const [invite] = await fastify.db
            .insert(invites)
            .values({ code: generateCode(), serverId: null, createdById: request.user!.id, maxUses: maxUses ?? null, expiresAt, grantsHost: grantsHost ?? false, forGroup: forGroup ?? false })
            .returning()
          await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'invite.create', details: { code: invite.code, grantsHost: invite.grantsHost, forGroup: invite.forGroup } })
          return reply.status(201).send({ invite })
        } catch (err) {
          if (!isUniqueViolation(err)) throw err
        }
      }
      return reply.status(500).send({ error: request.t('Could not create an invite, try again') })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/invites
  // Every instance invite, newest first.
  // ----------------------------------------------------------------
  fastify.get('/invites', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(_request, reply) {
      const rows = await fastify.db
        .select({
          id: invites.id,
          code: invites.code,
          maxUses: invites.maxUses,
          useCount: invites.useCount,
          expiresAt: invites.expiresAt,
          createdAt: invites.createdAt,
          grantsHost: invites.grantsHost,
          forGroup: invites.forGroup,
          creator: { id: user.id, name: user.name },
        })
        .from(invites)
        .innerJoin(user, eq(invites.createdById, user.id))
        .where(isNull(invites.serverId))
        .orderBy(desc(invites.createdAt))

      return reply.send({
        invites: rows.map((row) => {
          const { expired, usedUp } = inviteState(row)
          return { ...row, expired, usedUp }
        }),
      })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/invites/:inviteId
  // ----------------------------------------------------------------
  fastify.delete('/invites/:inviteId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const { inviteId } = request.params as { inviteId: string }
      const [deleted] = await fastify.db
        .delete(invites)
        .where(and(eq(invites.id, inviteId), isNull(invites.serverId)))
        .returning({ id: invites.id, code: invites.code })
      if (!deleted) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'invite.revoke', details: { code: deleted.code } })
      return reply.status(204).send()
    },
  })
}

export default instanceRoutes
