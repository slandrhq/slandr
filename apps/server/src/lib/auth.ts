import { randomBytes } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx } from 'better-auth/api'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { genericOAuth, twoFactor } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { and, eq, gt, sql } from 'drizzle-orm'
import { SignUpSchema, UpdateProfileSchema, UserNameSchema, ProfileFieldSchemas as profileField, issueWords, runsTheInstance, tk, type SignInProvider, type SignUpInput, type Translate } from '@slandr/shared'
import { account, getDb, instanceJobs, invites, passwordResetRequests, session, user as userTable } from '../db/index.js'
import { adultOnlyRefuses } from './adultOnly.js'
import { claimSetup, getInstanceSettings, releaseSetup, instanceName } from './instance.js'
import { askerLanguage, askerT, emailDateLocale, languageOf, languageOffered, tFor } from './i18n.js'
import type { ZodError } from 'zod'
import { isSetupCode } from './setupCode.js'
import { authEvents } from './authEvents.js'
import { addMember, claimInvite, claimSignUp, deadInviteMessage, inviteKindOf, memberEvents, holdJoin, releaseInvite, releaseSignUp, signUpLimit, signUpRefused, vanityLapsed } from './invites.js'
import { signUpRefusal } from './raids.js'
import { emailRefused, providerRefused } from './evasion.js'
import { judgeForInstance } from './filters.js'
import { publicJoinLapsed } from './publicServers.js'
import { SCOPE, syncDiscordRoles } from './discordRoles.js'
import { config } from '../config.js'
import { composeEmail, logMailFailure, sendLinkEmail } from './mailer.js'
import { cleanForLog, errForLog } from './errorLog.js'
import { cleanLine } from './logClean.js'
import { aboutNeedsAccepting, recordAcceptanceAtSignUp, rememberTerms, rememberedTerms, termsAtSignUp, termsChanged } from './about.js'
import { verificationMode } from './verification.js'
import { builtinRoleId, getInstanceAccess, strandedAccount } from './instanceAccess.js'
import { forgetSignUpHost, hostAtSignUp, recordSignUpHost, rememberSignUpHost } from './hosting.js'
import { discoveryUrlFor, loadSignInProviders, noteProfile } from './signInProviders.js'
import { forgetPasses } from './knownDevice.js'
import { checkCodeCounted, claimCodeCheck, forgetTrustedDevices, giveCodeCheckBack, isProviderFresh, isSecondStepFresh, markFresh, markProviderFresh, provedRecently, rightCode } from './twoFactor.js'
import { PRODUCT_NAME } from './brand.js'
import { pluginAuthPlugins } from '../pluginApi/index.js'
import { listening, tellAccountCreated } from './tell.js'
import { signUpFrom, type SignUpFrom } from './signUpFrom.js'
import { isNoEmail } from './demo.js'
import { OWN_ORIGINS } from './origin.js'
import { TOO_MANY_PASSWORDS, checkPassword, clearSignIns, passwordHashOf, passwordWasRight, passwordWasWrong, reservePasswordCheck } from './passwordChecks.js'

export const RESET_LINK_SECONDS = 3600
export const VERIFY_LINK_SECONDS = 3600
import * as authSchema from '../db/schema/auth.js'
import { afterAccountDelete, beforeAccountDelete } from './accountDeletion.js'
import { sealedIdTokens } from './idTokens.js'
import { noteStoreFailure } from './stores.js'
import { CLIENT_ADDRESS_HEADER } from './trustProxy.js'

/** Whose password a reset request set (onPasswordReset), by the request routes/auth handed Better Auth */
export const resetBy = new WeakMap<Request, string>()

/** An instance whose public address is https: its cookies are Secure and __Host- (see `advanced` below) */
const HTTPS = config.BETTER_AUTH_URL.startsWith('https://')

/** Slandr's refusals here, in the words of whoever is asking (0.9.20: routes/auth runs Better Auth inside lib/i18n.ts's withAsker) */
const t: Translate = (key, options) => askerT()(key, options)

// Signing in with other accounts (0.6.0): read once, now. Better Auth
// builds them into its setup, so saving one on the Sign-in page restarts
// Slandr (lib/restart.ts) rather than changing them while it runs.
const providers = await loadSignInProviders(getDb())
// Modules' Better Auth plugins (0.9.1: SAML, SCIM, requiring SSO…), read
// once here too: the plugin list is built in this one place.
const modulePlugins = await pluginAuthPlugins()
// The paths of their endpoints: a module's own way in (SCIM provisioning, SAML) may make an account without a provider's
// sign-in state, which Slandr's own ways never do (user.create.before)
export const modulePaths: ReadonlySet<string> = new Set(modulePlugins.flatMap((p) => Object.values(p.endpoints ?? {}).map((e) => (e as { path?: string }).path)).filter((p): p is string => !!p))

/** The other ways to sign in this server started with, in their order. */
export const activeProviders: SignInProvider[] = providers.map(({ id, kind, name }) => ({ id, kind, name }))

// Nobody signs up through a provider without asking to (1.8), and accounts
// never join up by matching email (1.9): each is its own choice.
const socialProviders = Object.fromEntries(
  providers
    .filter((p) => p.kind !== 'oidc')
    // Discord (0.9.10): also the scope that lets a person share their own membership of one server, for the
    // roles that follow them from a server moved here (lib/discordRoles).
    // An ID token sent by a client (0.9.21) never signs anyone in: only the provider's own page, whose sign-in carries
    // Slandr's state (the generic OpenID Connect plugin has no such switch: the before-hook refuses it there)
    .map((p) => [p.kind, { clientId: p.clientId, clientSecret: p.clientSecret, disableImplicitSignUp: true, disableIdTokenSignIn: true, mapProfileToUser: noteProfile, ...(p.kind === 'discord' && { scope: [SCOPE] }) }]),
)

const oidcProviders = providers
  .filter((p) => p.kind === 'oidc' && p.issuer)
  .map((p) => ({
    providerId: p.id,
    clientId: p.clientId,
    clientSecret: p.clientSecret,
    discoveryUrl: discoveryUrlFor(p.issuer!),
    scopes: ['openid', 'email', 'profile'],
    pkce: true,
    disableImplicitSignUp: true,
    mapProfileToUser: noteProfile,
  }))

// Backup codes people copy from paper: lower case, without look-alikes
// (0/o, 1/l/i), as xxxxx-xxxxx. The sign-in page lower-cases what's typed.
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const backupCodes = () =>
  Array.from({ length: 10 }, () => {
    const c = Array.from(randomBytes(10), (b) => BACKUP_ALPHABET[b % BACKUP_ALPHABET.length]).join('')
    return `${c.slice(0, 5)}-${c.slice(5)}`
  })

// What a sign-in through a provider may carry along (1.8, 1.10): the
// invite it came from, the name to use for a new account, whether
// About <instance> was accepted (0.7.2), and the public page that led to a
// new account (0.9.19, lib/signUpFrom.ts), and (1.0.0) the record's revisions of
// the front page and the privacy notice the page showed, kept with Better Auth's
// sign-in state in the database, never in a cookie.
const PROVIDER_EXTRAS = new Set(['inviteCode', 'name', 'acceptAbout', 'from', 'aboutRevision', 'privacyRevision'])

/**
 * Accounts and signing in are Better Auth's: passwords, sessions, email
 * links, two-factor codes, passkeys and other providers are easy to get
 * subtly wrong, so Slandr doesn't write them itself. What's Slandr's own is
 * hooked in around it, in this file:
 *
 *  - Who may sign up (gateSignUp): the setup code before first-run setup,
 *    then an invite unless registration is open. Whatever the way in (email
 *    or a provider), the same rules apply.
 *  - Roles and anything else that gives power are never taken from a
 *    request (input: false): only Slandr's own routes and hooks set them.
 *  - A session is a row in the database, looked up on every request and
 *    before a socket sends or joins; there's no signed copy in a cookie. It
 *    costs a query, and in return signing out, a new password or a
 *    deactivation takes effect at once, everywhere.
 *  - Accounts never join up by themselves: a provider signs in to an
 *    account only once its owner has connected it, never because an email
 *    matches.
 *  - Better Auth can't reach Socket.IO, so what changes in here is said on
 *    authEvents and socket/index.ts passes it on.
 *
 * Better Auth builds its providers and plugins once, when the server
 * starts. That's why saving a sign-in provider restarts Slandr
 * (lib/restart.ts) and why modules hand over their plugins before this
 * runs. Its tables (db/schema/auth.ts) only ever gain columns, so its own
 * upgrades keep working.
 */
export const auth = betterAuth({
  baseURL: config.BETTER_AUTH_URL,
  secret: config.BETTER_AUTH_SECRET,
  // The instance's own origins, as Slandr's own check reads them (lib/origin.ts)
  trustedOrigins: [...OWN_ORIGINS],
  // Closed over HTTP (0.10.0, S59): the authenticator app's secret, read with a password alone, and codes by email,
  // which Slandr doesn't use (auth.api inside the server still has them). routes/auth's allowlist keeps them closed too.
  disabledPaths: ['/two-factor/get-totp-uri', '/two-factor/send-otp', '/two-factor/verify-otp'],
  // Better Auth's own limiter is off (0.10.0, K1c): it counted every path per address (the session the app asks for at
  // each start included, so a lecture hall opening the app at once was refused), couldn't count per account, and went
  // off with RATE_LIMITS=off. routes/auth limits each path with Slandr's own (lib/authPaths.ts's AUTH_LIMITS), and counts
  // wrong passwords at sign-in (lib/passwordChecks.ts).
  rateLimit: { enabled: false },
  // Its log as its own (warnings and errors), but a store not answering inside a request is left to that request, which
  // answers 503 STORE_UNAVAILABLE and is said in the log at most once a minute (0.10.0, F7: lib/stores.ts)
  logger: {
    log: (level, message, ...args) => {
      if (level === 'error' && noteStoreFailure(args)) return
      // Its words and what it was given cleaned as the server's own errors are (0.10.0, F7, S99: lib/errorLog.ts)
      ;(level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`${new Date().toISOString()} ${level.toUpperCase()} [Better Auth]: ${cleanLine(String(message))}`, ...args.map(cleanForLog))
    },
  },
  advanced: {
    // A session's address: the one the server believes (0.10.0, S123), which app.ts's first hook and the live connection
    // write into this header over anything a client sent; X-Real-IP and X-Forwarded-For aren't read here
    ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    // On an https instance every one of Better Auth's cookies is __Host-better-auth.<name> (0.10.0, S62): Secure, Path=/,
    // no Domain, so no other site under the same domain can set one by that name (a sibling's cookie could swap in its
    // own session: lib/sessionCookies.ts refuses one sent twice, and this stops one sent alone). Better Auth would put
    // __Secure- in front of any name it is given when useSecureCookies is on, so that's off and the prefix and Secure are
    // set here instead. The name keeps better-auth.session_token in it (nginx's signed-out map reads that). The update
    // signs everyone out once: the old __Secure- cookie is no longer read. http instances (a LAN) are as before.
    useSecureCookies: false,
    cookiePrefix: HTTPS ? '__Host-better-auth' : 'better-auth',
    ...(HTTPS && { defaultCookieAttributes: { secure: true, path: '/' } }),
    // Its Origin and CSRF checks on in every mode (0.10.0, W1 N1): Better Auth turns both off by itself under
    // NODE_ENV=test, so no suite ever ran with them. A write here with a cookie needs the instance's Origin; a sign-in
    // or sign-up from another site's page is refused too.
    disableOriginCheck: false,
    disableCSRFCheck: false,
  },
  // No `transaction: true` here: the session hook below reads the user row on its own connection, and inside a
  // transaction a sign-up's new row wouldn't be seen yet, so every sign-up would be refused (round 3 of 0.9.21's read)
  database: drizzleAdapter(getDb(), {
    provider: 'pg',
    schema: {
      user: authSchema.user,
      session: authSchema.session,
      account: authSchema.account,
      verification: authSchema.verification,
      twoFactor: authSchema.twoFactor,
      passkey: authSchema.passkey,
    },
  }),
  socialProviders,
  account: {
    // Linking only ever happens while signed in, from Security or right
    // after signing in to connect (1.9); never because an email matches.
    // A different email than yours is fine: it's yours to connect.
    accountLinking: {
      enabled: true,
      disableImplicitLinking: true,
      allowDifferentEmails: true,
      trustedProviders: providers.map((p) => p.id),
    },
    encryptOAuthTokens: true,
  },
  plugins: [
    // An authenticator app and 10 backup codes (5.13, 5.14), asked for
    // after the password. "Don't ask again" lasts 30 days. Better Auth 1.7
    // adds its own limits: a sign-in's challenge ends after 5 wrong codes
    // (sign in again), and 10 wrong ones lock the account's codes for 15
    // minutes, the same as Slandr's own count in lib/twoFactor.ts, which
    // also covers connecting an account.
    twoFactor({ backupCodeOptions: { amount: 10, customBackupCodesGenerate: backupCodes } }),
    genericOAuth({ config: oidcProviders }),
    // The ID token a provider returns, sealed like the other tokens (0.9.19, part ten; after genericOAuth, whose
    // end-session pages it hands the opened token)
    sealedIdTokens(),
    // Passkeys (5.16, 1.11): a way to sign in, no password or code. Tied to
    // the site's own name, so they work only on this instance's address.
    passkey({ rpID: new URL(config.CLIENT_URL).hostname, rpName: PRODUCT_NAME, origin: config.CLIENT_URL }),
    ...modulePlugins,
  ],
  emailAndPassword: {
    enabled: true,
    // Forgot password with email on (1.4). The link goes straight to the
    // client's reset page, like the ones Admins hand out. Sent in the
    // background and failures only logged, so the reply (and how long it
    // takes) never says whether the address has an account.
    sendResetPassword: async ({ user: to, token }) => {
      void sendResetEmail(to, token)
    },
    resetPasswordTokenExpiresIn: RESET_LINK_SECONDS,
    revokeSessionsOnPasswordReset: true,
    // A new password signs out everywhere (Better Auth deletes the sessions
    // right after this; do it first so the sockets see them gone), counts
    // as "Last changed", and answers any open request to the Admins.
    onPasswordReset: async ({ user: reset }, request) => {
      // (whose reset it was, for routes/auth to give that browser its pass: lib/knownDevice.ts)
      if (request) resetBy.set(request, reset.id)
      const db = getDb()
      await db.delete(session).where(eq(session.userId, reset.id))
      // (the database's clock, as for sessions_revoked_at: lib/knownDevice.ts compares device passes with both)
      await db
        .update(account)
        .set({ updatedAt: sql`now()` })
        .where(and(eq(account.userId, reset.id), eq(account.providerId, 'credential')))
      await db
        .update(passwordResetRequests)
        .set({ status: 'handled', handledAt: new Date() })
        .where(and(eq(passwordResetRequests.userId, reset.id), eq(passwordResetRequests.status, 'open')))
      await forgetTrustedDevices(reset.id)
      // …and every device pass given before it (lib/knownDevice.ts; fix round 2)
      await forgetPasses(reset.id)
      // A completed reset clears the email's wrong sign-ins (0.10.0, K1c): the owner's way back past them
      await clearSignIns(reset.email).catch(() => {})
      // …and the account hears of it (0.10.0, W1 N3)
      void sendSecurityNotice(reset.id, 'password-reset')
      authEvents.emit('sessionsChanged', { userId: reset.id })
      authEvents.emit('resetRequestsChanged', {})
    },
  },
  // Confirming your email (6.4). The link is Better Auth's (a signed token),
  // good for an hour and only once (routes/auth keeps the used ones), and
  // it doesn't sign in the device that opens it: an email opened on someone
  // else's computer mustn't leave them signed in to your account. Only
  // offered while the instance asks for it; sent at sign-up at
  // 'everywhere', otherwise when you ask from the banner.
  emailVerification: {
    // Also confirms a new address when you change yours (5.2): then `to`
    // carries the new address and the token says what it replaces.
    sendVerificationEmail: async ({ user: to, url, token }) => {
      void sendVerificationEmail(to, url, !!tokenPayload(token).updateTo)
    },
    expiresIn: VERIFY_LINK_SECONDS,
    autoSignInAfterVerification: false,
    // After an email change, the old address hears about it.
    afterEmailVerification: async (verified, request) => {
      authEvents.emit('emailVerified', { userId: verified.id, email: verified.email })
      const changed = tokenPayload(request ? new URL(request.url).searchParams.get('token') : null)
      if (changed.updateTo && changed.email && changed.updateTo === verified.email) void sendEmailChangedNotice(changed.email, verified)
    },
  },
  session: {
    // Signed in for thirty days from the last use (0.9.13; Better Auth's own
    // seven until then). A session used after a day gets its thirty again:
    // the row's new end here, the cookie's in plugins/auth.ts.
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    // No signed copy of the session in a cookie (0.9.4; it lasted 30 seconds
    // since 0.7.6). It carried the whole account, a theme file included, and
    // an answer could set it twice: more header than nginx would pass on, so
    // saving a setting came back a 502 though it had saved. Slandr's routes,
    // its sockets and the app never read it; now Better Auth's own endpoints
    // read the session table too, and a revoked session stops there at once.
    cookieCache: {
      enabled: false,
    },
  },
  user: {
    // Everything an account may set itself (input: true) is checked by its field in the profile schema, at sign-up as
    // at update-user (0.9.20: sign-up stored any language, theme or motion it was sent; the hook below parsed only
    // update-user's body against the profile schema, and sign-up's against SignUpSchema, which has none of them)
    additionalFields: {
      // 'creator' or 'member', and everyone else's instance role (6.x).
      // input: false means sign-up and update-user can't set them; setup
      // makes the Creator and invites pick the role (databaseHooks).
      role: { type: 'string', input: false, required: false, defaultValue: 'member' },
      instanceRoleId: { type: 'string', input: false, required: false },
      // "About" on the profile; set with update-user (validated by the hook below).
      bio: { type: 'string', input: true, required: false, validator: { input: profileField.bio } },
      // Letter avatars (validated by the hook below)
      avatarLetter: { type: 'string', input: true, required: false, validator: { input: profileField.avatarLetter } },
      avatarColor: { type: 'string', input: true, required: false, validator: { input: profileField.avatarColor } },
      avatarStyle: { type: 'string', input: true, required: false, validator: { input: profileField.avatarStyle } },
      // Deactivation, only ever set by our own routes.
      deactivatedAt: { type: 'date', input: false, required: false },
      // Online or invisible, set by PUT /api/users/me/status.
      presenceStatus: { type: 'string', input: false, required: false, defaultValue: 'online' },
      // A banner (0.7.7), set by the media routes.
      banner: { type: 'string', input: false, required: false },
      bannerColor: { type: 'string', input: false, required: false },
      // A custom status (0.7.7), set by PUT /api/users/me/custom-status.
      statusEmoji: { type: 'string', input: false, required: false },
      statusText: { type: 'string', input: false, required: false },
      statusExpiresAt: { type: 'date', input: false, required: false },
      // Appearance, private to you (validated by the hook below).
      theme: { type: 'string', input: true, required: false, validator: { input: profileField.theme } },
      darkTheme: { type: 'string', input: true, required: false, validator: { input: profileField.darkTheme } },
      accent: { type: 'string', input: true, required: false, validator: { input: profileField.accent } },
      density: { type: 'string', input: true, required: false, validator: { input: profileField.density } },
      animatedImages: { type: 'string', input: true, required: false, validator: { input: profileField.animatedImages } },
      animatedAvatars: { type: 'string', input: true, required: false, validator: { input: profileField.animatedAvatars } },
      accentOverTheme: { type: 'boolean', input: true, required: false, validator: { input: profileField.accentOverTheme } },
      callPeoplePlace: { type: 'string', input: true, required: false, validator: { input: profileField.callPeoplePlace } },
      motion: { type: 'string', input: true, required: false, validator: { input: profileField.motion } },
      // The app's language (0.9.20; validated by the hook below, and refused when the instance turned it off)
      language: { type: 'string', input: true, required: false, validator: { input: profileField.language } },
      speakMessages: { type: 'boolean', input: true, required: false, defaultValue: true, validator: { input: profileField.speakMessages } },
      // Your own theme file (0.8.0), set by PUT /api/users/me/theme.
      customTheme: { type: 'string', input: false, required: false },
      // Notifications (5.6)
      notifyDesktop: { type: 'boolean', input: true, required: false, defaultValue: true, validator: { input: profileField.notifyDesktop } },
      notifySound: { type: 'boolean', input: true, required: false, defaultValue: true, validator: { input: profileField.notifySound } },
      // Link previews for you (3.21)
      linkPreviews: { type: 'boolean', input: true, required: false, defaultValue: true, validator: { input: profileField.linkPreviews } },
      // Pictures marked Sensitive shown without the blur (0.9.18)
      showSensitive: { type: 'boolean', input: true, required: false, defaultValue: false, validator: { input: profileField.showSensitive } },
      // The Media view's masonry or grid (0.9.18), across servers
      mediaView: { type: 'string', input: true, required: false, defaultValue: 'masonry', validator: { input: profileField.mediaView } },
      // A server's own theme while you're in it (0.9.18, part ten), or always your own
      useServerThemes: { type: 'boolean', input: true, required: false, defaultValue: true, validator: { input: profileField.useServerThemes } },
      // One-time hints dismissed (POST /api/users/me/tips)
      tipsSeen: { type: 'string', input: false, required: false, defaultValue: '' },
      // About <instance> (0.7.2): set at sign-up and by our own routes.
      aboutAcceptedVersion: { type: 'number', input: false, required: false },
      aboutSeenAt: { type: 'date', input: false, required: false },
      // A bot (0.8.0) and its owner: only ever set by lib/bots.ts.
      isBot: { type: 'boolean', input: false, required: false, defaultValue: false },
      botOwnerId: { type: 'string', input: false, required: false },
    },
    // POST /api/auth/delete-user — requires { password } unless the session
    // is fresh. Sessions, accounts, memberships and invites cascade; messages
    // are kept with author_id set to null ("Deleted User").
    // Changing your email (5.2): the link goes to the new address, and the
    // change happens when it's opened. Needs your password (before-hook) and
    // working email.
    changeEmail: {
      enabled: true,
    },
    deleteUser: {
      enabled: true,
      // Owners must delete (or, later, transfer) their servers first —
      // servers.owner_id doesn't cascade, and silently wiping a server
      // would destroy every other member's history.
      // Their files go with them: the picture, and (0.9.19) the banner, server profiles' pictures and banners and data
      // downloads, read before the rows went.
      // Factored into lib/accountDeletion.ts (0.9.21), where the erasure job (lib/erasure.ts) runs the same steps
      afterDelete: async (deleted) => afterAccountDelete(deleted),
      beforeDelete: async (user) => beforeAccountDelete(user),
    },
  },
  databaseHooks: {
    // A demo account (0.9.19) can't be signed in to, however a session is asked for (a password put in by hand, a
    // provider, a passkey, a reset link): refused here, once, where every sign-in makes its session. Its posts come
    // with its token (lib/bots.ts), which makes no session.
    session: {
      create: {
        before: async (made) => {
          const [owner] = await getDb().select({ demoAt: userTable.demoAt, erasingAt: userTable.erasingAt }).from(userTable).where(eq(userTable.id, made.userId)).limit(1)
          // Gone between the password check and the session: refused, not a failed write. The erasure's words only when an
          // erasure ran for it (it finished just then); any other account deleted meanwhile gets the plain refusal.
          // (This reads the user row on its own connection: it relies on Better Auth's adapter running without
          // transactions, the default here. Turned on, a sign-up's new row wouldn't be seen yet and every sign-up would
          // be refused.)
          if (!owner) {
            const [erased] = await getDb().select({ id: instanceJobs.id }).from(instanceJobs).where(and(eq(instanceJobs.lane, 'erasure'), sql`${instanceJobs.payload}->>'userId' = ${made.userId}`)).limit(1)
            if (erased) throw new APIError('FORBIDDEN', { message: t('This account is being deleted, with everything it posted. It can’t be signed in to; an email comes when it’s finished.'), code: 'ERASING' })
            throw new APIError('UNAUTHORIZED', { message: t('That account isn’t there any more.'), code: 'ACCOUNT_GONE' })
          }
          if (owner.demoAt) throw new APIError('FORBIDDEN', { message: t('A demo account can’t be signed in to.'), code: 'DEMO' })
          // Being deleted with everything it posted (0.9.21, lib/erasure.ts): no sign-in of any kind until it's gone
          if (owner.erasingAt) throw new APIError('FORBIDDEN', { message: t('This account is being deleted, with everything it posted. It can’t be signed in to; an email comes when it’s finished.'), code: 'ERASING' })
        },
      },
    },
    // An OpenID Connect connection keeps the issuer it was made through (0.9.18, part five): one whose provider later
    // points elsewhere is dropped (lib/providerLinks.ts), not signed in by whoever answers there now. Written just after
    // it is made; a connection left without one is dropped at the next start, so a missed write locks nobody's account
    // open to another issuer.
    account: {
      create: {
        // A sign-in account of someone an Admin deactivated for abuse (0.9.18, part four) can't make a new account, nor
        // be connected to another one. An account made a moment ago in this same sign-in (the user row comes first)
        // goes again, and its invite's use is given back.
        before: async (made) => {
          if (made.providerId === 'credential') return
          const db = getDb()
          if (!(await providerRefused(db, made.providerId, made.accountId, made.userId))) return
          // Better Auth runs a new user's after-hooks once its sign-in account is in, so the user row made a moment ago
          // in this sign-in is known by having nothing else yet: no other sign-in account, no session. This relies on
          // the Drizzle adapter's transaction: false (Better Auth 1.7's default): the user row is already written and
          // stays unless it's deleted here (with transactions on, the throw alone would undo it, and this delete would do no harm)
          const [fresh] = await db.select({ id: userTable.id }).from(userTable)
            .where(and(eq(userTable.id, made.userId), gt(userTable.createdAt, new Date(Date.now() - 120_000)),
              sql`not exists (select 1 from ${account} where ${account.userId} = ${userTable.id})`, sql`not exists (select 1 from ${session} where ${session.userId} = ${userTable.id})`))
            .limit(1)
          if (fresh) {
            newProviderUsers.delete(made.userId)
            const state = await getOAuthState()
            const code = typeof state?.inviteCode === 'string' ? state.inviteCode : null
            const [invite] = code ? await db.select({ id: invites.id }).from(invites).where(eq(invites.code, code)).limit(1) : []
            if (invite) await releaseInvite(db, invite.id)
            await db.delete(userTable).where(eq(userTable.id, made.userId))
          }
          throw new APIError('FORBIDDEN', { message: 'account_refused' })
        },
        after: async (made) => {
          // A new account through a provider: what its sign-up does, once its sign-in account is in (0.9.18, part four)
          const from = newProviderUsers.get(made.userId) ?? null
          if (newProviderUsers.delete(made.userId)) await afterProviderSignUp(made.userId, from)
          const oidc = providers.find((p) => p.id === made.providerId && p.kind === 'oidc')
          if (!oidc?.issuer) return
          await getDb().update(account).set({ issuer: oidc.issuer }).where(eq(account.id, made.id))
            .catch((err) => console.warn(`Couldn't note the issuer of a new ${oidc.name} connection; it is dropped at the next start:`, errForLog(err)))
        },
      },
    },
    user: {
      // The before-hook only validates; store names and bios trimmed, and an
      // empty bio as none.
      update: {
        before: async (data) => {
          const tidy = { ...data }
          if (typeof tidy.name === 'string') tidy.name = tidy.name.trim()
          if ('bio' in tidy) tidy.bio = typeof tidy.bio === 'string' && tidy.bio.trim() ? tidy.bio.trim() : null
          return { data: tidy }
        },
      },
      create: {
        // The sign-up hook lets a body with instanceName through only for the
        // one request that claimed first-run setup, so that account is the
        // Creator. Set here rather than afterwards so the session made at
        // sign-up already carries the role.
        //
        // Signing up with a host invite gives the Host role (can own
        // servers); everyone else starts with the User role. The gate has
        // already claimed the invite by now. It only counts if whoever made
        // it can still make host invites.
        before: async (data, ctx) => {
          if (ctx?.path !== '/sign-up/email') {
            // Through a provider (1.8, 1.10): the same rules as signing up.
            const state = await getOAuthState()
            if (state) return { data: await gateProviderSignUp(data, state) }
            // Any other way, closed (0.9.21): an ID token sent to /sign-in/social made an account with no sign-in state,
            // so past every rule. Only a module's own endpoint makes one so (bots and demo accounts are written directly).
            if (ctx?.path && modulePaths.has(ctx.path)) return undefined
            throw new APIError('FORBIDDEN', { message: 'sign_up_refused' })
          }
          const db = getDb()
          const body = ctx.body as SignUpInput | undefined
          // About <instance> (0.7.2): the box was ticked, or there's nothing to accept; the revisions the page showed
          // (1.0.0), checked current by the gate, for the after-hook to record
          const settings = await getInstanceSettings(db)
          // …asked again here, just before the account is written, so a save that landed since the gate is refused too
          // (the after-hook gives back an invite the gate claimed)
          const changed = termsChanged(settings, !!body?.acceptAbout, body ?? {})
          if (changed) throw termsRefusal(changed)
          const terms = await termsAtSignUp(db, settings, !!body?.acceptAbout, body ?? {})
          rememberTerms(ctx.body, terms.record)
          data = { ...data, ...terms.fields }
          if (body?.instanceName) return { data: { ...data, role: 'creator', instanceRoleId: null } }
          // A host invite whose maker may still make Hosts (Make host invites, or a Host's own while Hosts invite Hosts
          // is on, 0.9.20), or New accounts start as Hosts: Host, and how is written down once the account has an id
          const [invite] = body?.inviteCode
            ? await db.select({ id: invites.id, code: invites.code, grantsHost: invites.grantsHost, createdById: invites.createdById, reachesUsers: invites.reachesUsers }).from(invites).where(eq(invites.code, body.inviteCode)).limit(1)
            : []
          const host = await hostAtSignUp(db, invite ?? null)
          if (host && typeof data.email === 'string') {
            rememberSignUpHost(data.email, host)
            return { data: { ...data, role: 'member', instanceRoleId: await builtinRoleId(db, 'host') } }
          }
          // A User: an earlier try at this address that would have made a Host mustn't be written down for this one
          if (typeof data.email === 'string') forgetSignUpHost(data.email)
          return { data: { ...data, role: 'member', instanceRoleId: await builtinRoleId(db, 'user') } }
        },
        // After an account made through a provider: its sign-up steps wait for its sign-in account (account.create
        // above, 0.9.18 part four), which the instance may refuse; then afterProviderSignUp. (Email sign-ups do theirs
        // in the after-hook below.)
        after: async (created, ctx) => {
          // How a new Host became one (0.9.20): their host invite, or New accounts start as Hosts
          await recordSignUpHost(getDb(), created).catch((err) => console.error('Writing down how a new Host became one failed:', errForLog(err)))
          // When they accepted About <instance> (0.9.19): the same box the before-hook read
          // (and which revisions, 1.0.0)
          if (ctx?.path === '/sign-up/email') {
            await recordAcceptanceAtSignUp(getDb(), created, rememberedTerms(ctx.body))
            return
          }
          const state = await getOAuthState()
          if (state) {
            await recordAcceptanceAtSignUp(getDb(), created, rememberedTerms(state))
            // The public page that led here (0.9.19), carried in the sign-in's state as the invite is
            newProviderUsers.set(created.id, listening('account.created') ? await signUpFrom(getDb(), state.from).catch(() => null) : null)
          }
        },
      },
    },
  },
  hooks: {
    // Better Auth doesn't validate profile fields itself, so enforce the
    // shared schemas on sign-up and profile updates.
    before: createAuthMiddleware(async (ctx) => {
      // Delete account always asks for the password of an account that has one (0.10.0, S60)
      if (ctx.path === '/delete-user') await checkDeleting(ctx)
      // Turning 2FA off and new backup codes need a current code, or a sign-in with one in the last 5 minutes (S59)
      if (ctx.path === '/two-factor/disable' || ctx.path === '/two-factor/generate-backup-codes') await checkCodeOrFresh(ctx)
      // Better Auth checks the password on these: counted per account (0.10.0, S22; lib/passwordChecks.ts). Last, so
      // nothing refuses after the check is reserved.
      if (PASSWORD_PATHS.has(ctx.path)) return reservePassword(ctx)
      if (ctx.path === '/change-email') return checkEmailChange(ctx)
      if (ctx.path === '/link-social') return checkLinking(ctx)
      if (ctx.path === '/passkey/generate-register-options') return checkRecentProof(ctx)
      if (ctx.path === '/unlink-account') return checkUnlinking(ctx)
      if (ctx.path === '/two-factor/verify-totp' || ctx.path === '/two-factor/verify-backup-code') return checkCodeAttempts(ctx)
      if (ctx.path === '/sign-in/social') {
        // Only the provider's own page signs in (0.9.21): an ID token sent here skipped the sign-up rules
        if ((ctx.body as { idToken?: unknown } | undefined)?.idToken !== undefined) {
          throw new APIError('BAD_REQUEST', { message: t('Signing in with an ID token isn’t supported here. Use the sign-in button.') })
        }
        const extra = (ctx.body as { additionalData?: unknown } | undefined)?.additionalData
        if (extra !== undefined && (typeof extra !== 'object' || extra === null || Object.keys(extra).some((k) => !PROVIDER_EXTRAS.has(k)))) {
          throw new APIError('BAD_REQUEST', { message: t('Only an invite code, a name, accepting the rules and the page that led here can come along.') })
        }
        return
      }
      const schema =
        ctx.path === '/sign-up/email' ? SignUpSchema :
        ctx.path === '/update-user' ? UpdateProfileSchema :
        null
      if (!schema) return

      // Avatars will only come from the upload route, which stores them on
      // this instance. Accepting a URL here would let someone point their
      // avatar at a tracking pixel that logs everyone who views it.
      if (ctx.body && typeof ctx.body === 'object' && 'image' in ctx.body) {
        throw new APIError('BAD_REQUEST', { message: t('Avatars are set by uploading an image, not by URL.') })
      }

      const result = schema.safeParse(ctx.body)
      if (!result.success) {
        throw new APIError('BAD_REQUEST', {
          message: t('Validation failed'),
          issues: (result.error as ZodError).flatten((i) => issueWords(i, t)),
        })
      }

      // A language the instance turned off can't be chosen (0.9.20); English and the suites' pseudo-language always can
      const language = (result.data as { language?: string | null }).language
      if (ctx.path === '/update-user' && language && !languageOffered(language, await getInstanceSettings(getDb()))) {
        throw new APIError('BAD_REQUEST', { message: t('That language isn’t offered on this instance.'), code: 'LANGUAGE_OFF' })
      }

      // An account's name and its About are read by the instance's filters (0.9.12): they belong to no server.
      const written = result.data as { name?: string; bio?: string | null }
      const caught = await judgeForInstance(getDb(), [written.name, written.bio])
      if (caught && caught.action !== 'report') {
        throw new APIError('BAD_REQUEST', { message: t('That can’t be used: {{instance}} doesn’t allow a word in it.', { instance: instanceName() }), code: 'WORD_FILTER' })
      }

      if (ctx.path === '/sign-up/email') await gateSignUp(result.data as SignUpInput)
    }),
    // A sign-up that got past gateSignUp claimed something: setup (with
    // instanceName) or an invite use (with inviteCode). Give it back if the
    // sign-up failed; otherwise a server invite joins its server. (If the
    // gate itself throws, Better Auth skips after-hooks, so nothing is
    // released that wasn't claimed.)
    after: createAuthMiddleware(async (ctx) => {
      await settlePassword(ctx)
      await announceAccountChanges(ctx)
      await afterSignInSteps(ctx)
      // Back from Discord, signing in or connecting it (0.9.10): the roles that follow them, in the background.
      if (ctx.path === '/callback/discord' || ctx.path === '/oauth2/callback/discord') {
        const who = ctx.context.newSession?.user.id ?? ctx.context.session?.user.id
        if (who) syncDiscordRoles(getDb(), auth.api, who).catch((err) => console.error('Looking at Discord roles after a sign-in failed:', errForLog(err)))
      }
      if (ctx.path !== '/sign-up/email') return
      const parsed = SignUpSchema.safeParse(ctx.body)
      if (!parsed.success) return
      const { instanceName, inviteCode } = parsed.data
      const db = getDb()
      const newUser = ctx.context.newSession?.user

      if (newUser && verificationMode(await getInstanceSettings(db)) === 'everywhere') {
        await sendVerificationLink(newUser.email)
      }
      // A new account (0.9.19, the bus's account.created), with the kind of invite it came by and the public page that
      // led here: Better Auth has saved it
      if (newUser && listening('account.created')) {
        const from = parsed.data.from
        void Promise.all([inviteKindOf(db, inviteCode).catch(() => null), signUpFrom(db, from).catch(() => null)])
          .then(([invite, page]) => tellAccountCreated(db, { userId: newUser.id, via: 'email', invite, from: page }))
      }

      if (instanceName) {
        if (!newUser) await releaseSetup(db)
        return
      }
      if (!inviteCode) return

      const [invite] = await db
        .select({ id: invites.id, serverId: invites.serverId })
        .from(invites)
        .where(eq(invites.code, inviteCode))
        .limit(1)
      if (!invite) return // revoked in the meantime
      if (!newUser) {
        await releaseInvite(db, invite.id)
      } else if (invite.serverId && (await adultOnlyRefuses(db, invite.serverId, newUser.id))) {
        // An 18+ server's invite makes the account but doesn't join it (fix rounds 3 to 5): a new account hasn't said
        // it's 18 or older. The use stays taken; the place is held for this account, and the invite's page asks
        await holdJoin(db, newUser.id, invite.id, invite.serverId)
      } else if (invite.serverId) {
        await addMember(db, newUser.id, invite.serverId, inviteCode)
        memberEvents.emit('joined', { userId: newUser.id, serverId: invite.serverId })
      }
    }),
  },
})

/**
 * After a successful profile edit, password change or session revocation,
 * tell the socket layer (authEvents) so other people's views and this
 * person's other connections catch up at once. A password change also
 * records when it happened (Profile shows "Last changed …").
 */
async function announceAccountChanges(ctx: { path: string; body?: unknown; context: { returned?: unknown; session?: { user: { id: string } } | null } }) {
  const userId = ctx.context.session?.user.id
  if (!userId || ctx.context.returned instanceof APIError) return
  // Only the public parts (not appearance) are worth telling anyone about.
  const body = (ctx.body ?? {}) as Record<string, unknown>
  if (ctx.path === '/update-user' && ['name', 'bio', 'avatarLetter', 'avatarColor', 'avatarStyle'].some((k) => k in body)) authEvents.emit('profileChanged', { userId })
  // Use servers' themes (0.9.18, part ten) is on the account: your other devices change at once
  if (ctx.path === '/update-user' && 'useServerThemes' in body) authEvents.emit('serverThemesChanged', { userId })
  // The language (0.9.20) is on the account too: their other tabs and devices change at once
  if (ctx.path === '/update-user' && 'language' in body) authEvents.emit('languageChanged', { userId, language: (body.language as string | null | undefined) ?? null })
  if (ctx.path === '/change-password') {
    await getDb()
      .update(account)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
  }
  if (['/change-password', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions'].includes(ctx.path)) {
    authEvents.emit('sessionsChanged', { userId })
  }
}

/**
 * A server's invite that can't make an account here (0.10.0): Access turned that off while registration is invite-only,
 * or this invite has made as many as Access lets each one. Someone with an account can still sign in and join with it.
 */
function signUpsRefusal(why: 'off' | 'used', instance: string) {
  return why === 'off'
    ? new APIError('FORBIDDEN', { message: t('Accounts aren’t made through a server’s invite on {{instance}}. If you have an account here, sign in to join.', { instance }), code: 'SERVER_INVITE_NO_ACCOUNTS' })
    : new APIError('FORBIDDEN', { message: t('This invite has made as many accounts as it may. If you have an account on {{instance}}, sign in to join.', { instance }), code: 'INVITE_SIGN_UPS_USED' })
}

/** What signing up with the email of an account an Admin deactivated for abuse is told (0.9.18, part four). */
const ACCOUNT_REFUSED = tk('An account can’t be made here with that email address.')

// Accounts made through a provider in this server process whose sign-in account isn't in yet (0.9.18, part four), each
// with the public page that led to it (0.9.19)
const newProviderUsers = new Map<string, SignUpFrom | null>()

/**
 * A new account through a provider, once its sign-in account is in: a server invite joins its server, and an address
 * the provider hasn't confirmed gets a link where everyone must confirm.
 */
async function afterProviderSignUp(userId: string, from: SignUpFrom | null) {
  const state = await getOAuthState()
  const db = getDb()
  const [created] = await db.select({ email: userTable.email, emailVerified: userTable.emailVerified }).from(userTable).where(eq(userTable.id, userId)).limit(1)
  if (!created) return
  if (!created.emailVerified && verificationMode(await getInstanceSettings(db)) === 'everywhere') {
    await sendVerificationLink(created.email)
  }
  const code = typeof state?.inviteCode === 'string' ? state.inviteCode : null
  if (listening('account.created')) void inviteKindOf(db, code).catch(() => null).then((invite) => tellAccountCreated(db, { userId, via: 'provider', invite, from }))
  if (!code) return
  const [invite] = await db.select({ id: invites.id, serverId: invites.serverId }).from(invites).where(eq(invites.code, code)).limit(1)
  // (an 18+ server's: the account made, not joined, its place held; it lands on the invite's page, which asks)
  if (invite?.serverId && (await adultOnlyRefuses(db, invite.serverId, userId))) await holdJoin(db, userId, invite.id, invite.serverId)
  else if (invite?.serverId) {
    await addMember(db, userId, invite.serverId, code)
    memberEvents.emit('joined', { userId, serverId: invite.serverId })
    syncDiscordRoles(db, auth.api, userId, [invite.serverId]).catch((err) => console.error('Looking at Discord roles after a sign-up failed:', errForLog(err)))
  }
}

/**
 * Who may sign up right now:
 * - before first-run setup, only the setup sign-up (with an instance name
 *   and the setup code), which becomes the Creator;
 * - after it, anyone while registration is open, otherwise only someone
 *   holding a usable server or instance invite.
 * Claims setup or one invite use atomically; the after-hook gives it back if
 * the sign-up then fails.
 */
async function gateSignUp(body: SignUpInput) {
  const db = getDb()
  const instance = await getInstanceSettings(db)

  if (!instance.setupCompletedAt) {
    if (!body.instanceName) {
      throw new APIError('FORBIDDEN', { message: t("This instance hasn't been set up yet.") })
    }
    if (!isSetupCode(body.setupCode)) {
      throw new APIError('FORBIDDEN', { message: t("That setup code isn't right.") })
    }
    if (!(await claimSetup(db))) {
      throw new APIError('CONFLICT', { message: t('This instance has already been set up.') })
    }
    return
  }
  if (body.instanceName) {
    throw new APIError('CONFLICT', { message: t('This instance has already been set up.') })
  }
  // About <instance> (0.7.2): once it's written, accepting it comes first.
  if (aboutNeedsAccepting(instance) && !body.acceptAbout) {
    throw new APIError('FORBIDDEN', { message: t('Accept the rules and terms on {{instance}}’s front page to create your account.', { instance: instance.name }), code: 'ABOUT_NOT_ACCEPTED' })
  }
  // The record of the exact text (1.0.0): a front page or privacy notice saved since the page showed it is refused, so
  // the account never holds a text it wasn't shown. Before an invite is claimed, so a refusal costs it no use.
  const changed = termsChanged(instance, !!body.acceptAbout, body)
  if (changed) throw termsRefusal(changed)
  // The email of an account an Admin deactivated for abuse (0.9.18, part four), however it's dressed up
  if (await emailRefused(db, body.email)) throw new APIError('FORBIDDEN', { message: t(ACCOUNT_REFUSED), code: 'ACCOUNT_REFUSED' })
  // A reserved address (0.9.19): bots and demo accounts have one, and nobody else may
  if (isNoEmail(body.email)) throw new APIError('BAD_REQUEST', { message: t('That email address can’t be used here.'), code: 'NO_EMAIL' })

  if (body.inviteCode) {
    const [invite] = await db.select().from(invites).where(eq(invites.code, body.inviteCode)).limit(1)
    if (!invite || (await vanityLapsed(db, invite)) || (await publicJoinLapsed(db, invite))) throw new APIError('NOT_FOUND', { message: t('Invite not found') })
    const refused = await signUpRefusal(db, invite.serverId)
    if (refused) throw new APIError('LOCKED', { message: refused === 'too-new' ? t('That server isn’t taking new accounts right now. If you have an account here, sign in first.') : t('That server isn’t taking new members right now. Try the link again later.') })
    // Whether this invite makes accounts at all, and how many (0.10.0, Instance admin → Access)
    const noAccounts = await signUpRefused(db, invite, instance)
    if (noAccounts) throw signUpsRefusal(noAccounts, instance.name)
    // (the sign-up check, 0.10.0 K4, was asked before this hook ran: routes/auth asks it of every email sign-up, with an
    // invite or without, before the body is read, so nothing here is claimed for a sign-up without an answer)
    if (!(await claimSignUp(db, invite.id, signUpLimit(invite, instance)))) throw signUpsRefusal('used', instance.name)
    if (!(await claimInvite(db, invite.id))) {
      await releaseSignUp(db, invite.id)
      throw new APIError('GONE', { message: deadInviteMessage(invite, t) })
    }
    return
  }

  if (!instance.openRegistration) {
    throw new APIError('FORBIDDEN', {
      message: t('Registration is invite-only. Open an invite link to create your account.'),
    })
  }
}

/** An email sign-up whose front page or privacy notice was saved since its page showed it (1.0.0). */
function termsRefusal(changed: 'about' | 'privacy') {
  return changed === 'about'
    ? new APIError('CONFLICT', { message: t('The rules changed while you were reading. Have a look at the new version.'), code: 'ABOUT_CHANGED' })
    : new APIError('CONFLICT', { message: t('The privacy notice changed while you were reading. Have a look at the new version.'), code: 'PRIVACY_CHANGED' })
}

/**
 * A new account through a provider (1.8, 1.10) follows the sign-up rules:
 * after first-run setup only, with the rules and terms accepted once the
 * front page is written (0.9.21), and with an invite unless registration is
 * open. A host invite gives the Host role, as it does for email sign-ups.
 * The provider's picture is never used (avatars are uploaded here), and
 * the name can be the one chosen on the "New here?" page. Refusals come
 * back to the client as ?error=<code>.
 */
async function gateProviderSignUp<T extends { name?: string; image?: string | null }>(data: T, state: Record<string, unknown>) {
  const db = getDb()
  const instance = await getInstanceSettings(db)
  if (!instance.setupCompletedAt) throw new APIError('FORBIDDEN', { message: 'not_set_up' })
  const chosen = UserNameSchema.safeParse(typeof state.name === 'string' ? state.name.trim() : '')
  const fromProvider = UserNameSchema.safeParse((data.name ?? '').trim())
  const name = chosen.success ? chosen.data : fromProvider.success ? fromProvider.data : 'New member' // i18n-english: the account's name when a provider gave none, stored (a seeded name)
  // Accepting About <instance> on the "New here?" page (0.7.2), or the invite page; refused below without it while the
  // front page is written.
  // The revisions the page showed (1.0.0), kept for the after-hook with this sign-in's state
  const terms = await termsAtSignUp(db, instance, state.acceptAbout === true, state)
  rememberTerms(state, terms.record)
  const base = { ...data, name, image: null, role: 'member', ...terms.fields }
  // The email of an account an Admin deactivated for abuse (0.9.18, part four); its sign-in account is account.create's
  if (await emailRefused(db, (data as { email?: string }).email)) throw new APIError('FORBIDDEN', { message: 'account_refused' })
  // A reserved address (0.9.19: a bot's or a demo account's), as email sign-up and changing your email refuse it
  if (isNoEmail((data as { email?: string }).email)) throw new APIError('FORBIDDEN', { message: 'account_refused' })

  // The rules and terms (0.9.21): once the front page is written, a provider sign-up needs them accepted, as an email
  // one does (gateSignUp's ABOUT_NOT_ACCEPTED). Asked after what the invite or registration says (invite_only sends
  // the "New here?" page back to its choices), and before an invite is claimed, so a refusal costs it no use.
  const rulesUnaccepted = aboutNeedsAccepting(instance) && state.acceptAbout !== true
  // …and (1.0.0) the front page or privacy notice saved since the page showed it, as gateSignUp's ABOUT_CHANGED
  const changed = rulesUnaccepted ? null : termsChanged(instance, state.acceptAbout === true, state)
  const termsRefusal = changed === 'about' ? 'about_changed' : changed === 'privacy' ? 'privacy_changed' : null
  const code = typeof state.inviteCode === 'string' ? state.inviteCode : null
  if (code) {
    const [invite] = await db.select().from(invites).where(eq(invites.code, code)).limit(1)
    if (!invite || (await vanityLapsed(db, invite)) || (await publicJoinLapsed(db, invite))) throw new APIError('NOT_FOUND', { message: 'invite_not_found' })
    if (await signUpRefusal(db, invite.serverId)) throw new APIError('LOCKED', { message: 'server_locked_down' })
    // (0.10.0, Instance admin → Access, as gateSignUp has it)
    const noAccounts = await signUpRefused(db, invite, instance)
    if (noAccounts) throw new APIError('FORBIDDEN', { message: noAccounts === 'off' ? 'invite_no_accounts' : 'invite_sign_ups_used' })
    if (rulesUnaccepted) throw new APIError('FORBIDDEN', { message: 'rules_not_accepted' })
    if (termsRefusal) throw new APIError('FORBIDDEN', { message: termsRefusal })
    // (no sign-up check here, 0.10.0 K4: a provider's sign-up had the provider's own page for its check, as the threat
    // model says; one made from a token instead, /sign-in/social with an idToken, is refused in the before hook)
    if (!(await claimSignUp(db, invite.id, signUpLimit(invite, instance)))) throw new APIError('FORBIDDEN', { message: 'invite_sign_ups_used' })
    if (!(await claimInvite(db, invite.id))) {
      await releaseSignUp(db, invite.id)
      throw new APIError('GONE', { message: 'invite_used_up' })
    }
  } else if (!instance.openRegistration) {
    throw new APIError('FORBIDDEN', { message: 'invite_only' })
  } else if (rulesUnaccepted) {
    throw new APIError('FORBIDDEN', { message: 'rules_not_accepted' })
  } else if (termsRefusal) {
    throw new APIError('FORBIDDEN', { message: termsRefusal })
  }
  const [invite] = code ? await db.select({ id: invites.id, code: invites.code, grantsHost: invites.grantsHost, createdById: invites.createdById, reachesUsers: invites.reachesUsers }).from(invites).where(eq(invites.code, code)).limit(1) : []
  const host = await hostAtSignUp(db, invite ?? null)
  const email = (data as { email?: string }).email
  if (host && email) {
    rememberSignUpHost(email, host)
    return { ...base, instanceRoleId: await builtinRoleId(db, 'host') }
  }
  if (email) forgetSignUpHost(email)
  return { ...base, instanceRoleId: await builtinRoleId(db, 'user') }
}

type HookCtx = Parameters<typeof getSessionFromCtx>[0]

/** Too many wrong passwords for this account (0.10.0, S22): 429, and when to come back. */
const tooManyPasswords = (retryAfter: number) =>
  new APIError('TOO_MANY_REQUESTS', { message: t(TOO_MANY_PASSWORDS), code: 'TOO_MANY_PASSWORDS' }, { 'Retry-After': String(retryAfter) })

/**
 * Better Auth's own endpoints that check a signed-in account's password (0.10.0, S22). Change email and connecting a
 * provider check it in Slandr's hooks below. (verify-password closes with the allowlist in routes/auth.)
 */
const PASSWORD_PATHS = new Set(['/change-password', '/delete-user', '/two-factor/enable', '/two-factor/disable', '/two-factor/generate-backup-codes', '/two-factor/get-totp-uri', '/verify-password'])
// Whose check each request reserved, for the after-hook to settle (one per request; a server-side call has none)
const reservedFor = new WeakMap<Request, string>()

/** Before Better Auth checks a password: refused past the account's count, else one check reserved (lib/passwordChecks). */
async function reservePassword(ctx: HookCtx) {
  if (!ctx.request) return
  const session = await getSessionFromCtx(ctx)
  if (!session) return
  const body = (ctx.body ?? {}) as { password?: unknown; currentPassword?: unknown }
  const password = ctx.path === '/change-password' ? body.currentPassword : body.password
  // (none sent: Better Auth refuses it without hashing anything, or a fresh session needs none)
  if (typeof password !== 'string' || !password) return
  const wait = await reservePasswordCheck(session.user.id)
  if (wait) throw tooManyPasswords(wait)
  reservedFor.set(ctx.request, session.user.id)
}

/** After: Better Auth's answer says whether it was a wrong password, which stays counted; anything else gives it back. */
async function settlePassword(ctx: HookCtx & { context: { returned?: unknown } }) {
  const userId = ctx.request && reservedFor.get(ctx.request)
  if (!userId) return
  reservedFor.delete(ctx.request!)
  const returned = ctx.context.returned
  if (returned instanceof APIError && (returned.body as { code?: string } | undefined)?.code === 'INVALID_PASSWORD') await passwordWasWrong(userId)
  else await passwordWasRight(userId)
}

/**
 * Delete account (0.10.0, S60): an account with a password sends it, whenever it signed in (Better Auth asked for none
 * for a day after a sign-in: whoever held a session could delete the account). One with no password must have signed
 * in through its provider in the last 5 minutes, as for connecting one.
 */
async function checkDeleting(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (!session) return
  if (!(await passwordHashOf(session.user.id))) return needsProviderSignIn(session.session.id, session.user.id)
  const password = (ctx.body as { password?: unknown } | undefined)?.password
  if (typeof password !== 'string' || !password) throw new APIError('BAD_REQUEST', { message: t("That isn't your password."), code: 'INVALID_PASSWORD' })
}

/**
 * Connecting a provider (5.15) adds a way into your account, so it needs
 * your password, and your code when 2FA is on, unless you proved both in
 * the last 5 minutes (signing in to connect, 1.9). An account with no
 * password (made through a provider) must have signed in through its
 * provider in the last 5 minutes (0.9.13): otherwise whoever holds one of
 * its sessions could connect a provider of their own and sign in with it.
 */
async function checkLinking(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (!session) throw new APIError('UNAUTHORIZED', { message: t('Sign in first.') })
  const accounts = await ctx.context.internalAdapter.findAccounts(session.user.id)
  const credential = accounts.find((a) => a.providerId === 'credential' && a.password)
  if (!credential) return needsProviderSignIn(session.session.id, session.user.id)
  // (with 2FA on, only a recent proof that gave the second step: a sign-in on a trusted device didn't, 0.10.0)
  if (await provedRecently(session.session.id, !!(session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled)) return
  // A provider that's already yours, connected again (0.9.10: Discord asked for one more scope), asks nothing only right
  // after signing in (above): Better Auth connects a second account of the same provider too, which is a new way in.
  const body = (ctx.body ?? {}) as { password?: unknown; code?: unknown }
  const checked = await checkPassword(session.user.id, body.password, ctx.context.password.verify)
  if (!checked.ok && !checked.wrong) throw tooManyPasswords(checked.retryAfter)
  if (!checked.ok) throw new APIError('BAD_REQUEST', { message: t("That isn't your password."), code: 'INVALID_PASSWORD' })
  if ((session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) {
    // (counted as it's checked, 0.10.0: many at once can't all slip in under the count)
    const said = await checkCodeCounted(session.user.id, body.code)
    if (said === 'too-many') throw new APIError('TOO_MANY_REQUESTS', { message: t('Too many wrong codes. Try again in 15 minutes.'), code: 'TOO_MANY_CODES' })
    if (said === 'wrong') throw new APIError('BAD_REQUEST', { message: t("That code didn't work. Try the newest one."), code: 'INVALID_CODE' })
  }
}

/**
 * Adding a passkey adds a way into your account: it needs you to have
 * proved it's you in the last 5 minutes (signing in, or Confirm it's you:
 * POST /api/users/me/reauth). An account with no password must have signed
 * in through its provider in that time (0.9.13), as for connecting one.
 */
async function checkRecentProof(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (!session) throw new APIError('UNAUTHORIZED', { message: t('Sign in first.') })
  const credential = (await ctx.context.internalAdapter.findAccounts(session.user.id)).find((a) => a.providerId === 'credential' && a.password)
  // An account with no password (0.9.13): a fresh sign-in through its provider, as for connecting one
  if (!credential) return needsProviderSignIn(session.session.id, session.user.id)
  // (with 2FA on, the second step too: a sign-in on a trusted device skipped it, 0.10.0)
  if (!(await provedRecently(session.session.id, !!(session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled))) {
    throw new APIError('FORBIDDEN', { message: t('Confirm it’s you first.'), code: 'CONFIRM_FIRST' })
  }
}

/** An account with no password proves it's them by signing in through its provider: in the last 5 minutes (0.9.13). */
async function needsProviderSignIn(sessionId: string, userId: string) {
  if (await isProviderFresh(sessionId)) return
  // Nothing left to sign in again with (0.9.18, part five): a password comes first, which Security gets it
  if (await strandedAccount(getDb(), userId)) {
    throw new APIError('FORBIDDEN', {
      message: t('Your account has nothing left to sign in with, so this needs a password first. Set one under Security.'),
      code: 'PASSWORD_FIRST_NEEDED',
    })
  }
  throw new APIError('FORBIDDEN', {
    message: t('Your account has no password, so this needs a fresh sign-in. Sign out, sign in again the way you usually do, and come back within 5 minutes.'),
    code: 'SIGN_IN_AGAIN',
  })
}

/**
 * An account that runs the instance (its role opens Instance admin, or the Creator) keeps its password (0.9.13):
 * Better Auth would remove it like any other way in. Removing another way in is as before.
 */
async function checkUnlinking(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (!session) throw new APIError('UNAUTHORIZED', { message: t('Sign in first.') })
  // Better Auth names the account by its own row id
  const accountId = (ctx.body as { accountId?: unknown } | undefined)?.accountId
  const unlinking = (await ctx.context.internalAdapter.findAccounts(session.user.id)).find((a) => a.id === accountId)
  if (unlinking?.providerId !== 'credential') return
  const access = await getInstanceAccess(getDb(), session.user.id)
  if (access && (access.isCreator || access.passwordFirst || runsTheInstance(access.permissions))) {
    throw new APIError('FORBIDDEN', { message: t('Your role runs the instance, so your account keeps its password.'), code: 'PASSWORD_KEPT' })
  }
}

/** Who a 2FA code is for: you, or whoever is halfway through signing in. */
async function codeOwner(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (session) return session.user.id
  const cookie = ctx.context.createAuthCookie('two_factor')
  const pending = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
  if (!pending) return null
  return (await ctx.context.internalAdapter.findVerificationValue(pending))?.value ?? null
}

// Whose code check each request claimed, for the after-hook to settle (one per request)
const codeClaims = new WeakMap<Request, string>()

/**
 * 10 wrong codes in 15 minutes per person, wherever they come from (lib/twoFactor.ts). A check is claimed before Better
 * Auth reads the code (0.10.0: reading the count first let a burst of guesses all through), and settled after.
 * With a session, these two pages only finish turning 2FA on: once it's on, a signed-in session can't use them to try
 * codes (an oracle for the current code, which Turn off then takes).
 */
async function checkCodeAttempts(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (session && (session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) {
    throw new APIError('FORBIDDEN', { message: t('Two-factor authentication is already on.'), code: 'TWO_FACTOR_ON' })
  }
  const userId = session?.user.id ?? (await codeOwner(ctx))
  if (!userId || !ctx.request) return
  if (!(await claimCodeCheck(userId))) {
    throw new APIError('TOO_MANY_REQUESTS', { message: t('Too many wrong codes. Try again in 15 minutes, or use a backup code later.'), code: 'TOO_MANY_CODES' })
  }
  codeClaims.set(ctx.request, userId)
}

/**
 * After signing in, 2FA and "sign out everywhere": count wrong codes, note
 * a fresh sign-in (connecting an account right after needn't ask again),
 * and forget trusted devices when signing out everywhere or turning 2FA
 * off. Turning 2FA on or off gives this browser a new session, so the
 * live connection on the old one is dropped (the page reconnects).
 */
async function afterSignInSteps(ctx: HookCtx & { context: { returned?: unknown; newSession?: { session: { id: string }; user: { id: string } } | null } }) {
  const failed = ctx.context.returned instanceof APIError
  const path = ctx.path
  if (path === '/sign-in/passkey' || path === '/passkey/verify-authentication') {
    const made = ctx.context.newSession
    // A passkey is the second step itself
    if (!failed && made) await markFresh(made.session.id, true)
    return
  }
  if (path === '/sign-up/email') {
    // A new account's first session: the password was just chosen (no 2FA yet).
    if (!failed && ctx.context.newSession) await markFresh(ctx.context.newSession.session.id, true)
    return
  }
  if (path === '/sign-in/email') {
    const made = ctx.context.newSession
    // With 2FA on, the plugin deletes this session and asks for a code; on a device trusted to skip it (0.10.0), the
    // session is made here with the password alone, which proves the password and not the second step.
    if (!failed && made && !(ctx.context.returned as { twoFactorRedirect?: boolean } | undefined)?.twoFactorRedirect) {
      const [me] = await getDb().select({ tf: userTable.twoFactorEnabled }).from(userTable).where(eq(userTable.id, made.user.id)).limit(1)
      await markFresh(made.session.id, !me?.tf)
    }
    return
  }
  if (path === '/two-factor/verify-totp' || path === '/two-factor/verify-backup-code') {
    // The check claimed before (checkCodeAttempts): a wrong code keeps it counted, a refusal for anything else gives it
    // back, and a right one clears the count
    const claimed = ctx.request ? codeClaims.get(ctx.request) : undefined
    if (ctx.request) codeClaims.delete(ctx.request)
    const made = ctx.context.newSession
    const userId = made?.user.id ?? claimed ?? (await codeOwner(ctx))
    if (!userId) return
    if (failed) {
      const code = (ctx.context.returned as APIError).body?.code
      if (claimed && code !== 'INVALID_CODE' && code !== 'INVALID_BACKUP_CODE') await giveCodeCheckBack(claimed)
      return
    }
    await rightCode(userId)
    if (made) await markFresh(made.session.id, true)
    // Confirming the first code turns 2FA on, with a new session.
    authEvents.emit('sessionsChanged', { userId })
    return
  }
  if (/^\/(oauth2\/)?callback\/[^/]+$/.test(path)) {
    // Back from a sign-in provider (0.9.13). Only a sign-in makes a session here (connecting a provider
    // to the account you're in makes none), and only that counts as an account with no password
    // proving it's you. The callback always answers with a redirect, so a session is the sign of success.
    const made = ctx.context.newSession
    if (made) await markProviderFresh(made.session.id)
    return
  }
  if (failed) return
  const userId = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id
  if (!userId) return
  if (path === '/two-factor/disable') {
    await forgetTrustedDevices(userId)
    await forgetPasses(userId)
    authEvents.emit('sessionsChanged', { userId })
    // The account hears of it (0.10.0, S59), as when an Admin does it
    void sendSecurityNotice(userId, 'two-factor-off')
  }
  if (path === '/two-factor/generate-backup-codes') void sendSecurityNotice(userId, 'backup-codes')
  if (path === '/revoke-sessions' || path === '/revoke-other-sessions') await forgetTrustedDevices(userId)
  // A new password with the other sessions signed out (0.10.0, S21): every trusted device asks for the code again
  if (path === '/change-password' && (ctx.body as { revokeOtherSessions?: unknown } | undefined)?.revokeOtherSessions === true) await forgetTrustedDevices(userId)
  // Any session signed out this way, or a new password that signs the others out: every device pass given before it
  // stops counting (lib/knownDevice.ts; fix round 2. A new password alone does too: the credential account's time)
  if (path === '/revoke-session' || path === '/revoke-sessions' || path === '/revoke-other-sessions'
    || (path === '/change-password' && (ctx.body as { revokeOtherSessions?: unknown } | undefined)?.revokeOtherSessions === true)) await forgetPasses(userId)
  // The account hears of a new password (0.10.0, W1 N3), as of the second step's changes
  if (path === '/change-password') void sendSecurityNotice(userId, 'password-changed')
}

/**
 * Turning 2FA off, or new backup codes (0.10.0, S59): besides the password, a current code from the authenticator app,
 * or a sign-in in the last 5 minutes that asked for one (a password and code, a backup code, or Confirm it's you with
 * its code). A borrowed session with a known password no longer turns the second step off. Wrong codes count in the
 * same 10 in 15 minutes as everywhere else. (Someone who lost their phone signs in with a backup code, then does it.)
 */
async function checkCodeOrFresh(ctx: HookCtx) {
  const session = await getSessionFromCtx(ctx)
  if (!session || !(session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return
  const code = (ctx.body as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && code.trim()) {
    const said = await checkCodeCounted(session.user.id, code)
    if (said === 'too-many') throw new APIError('TOO_MANY_REQUESTS', { message: t('Too many wrong codes. Try again in 15 minutes.'), code: 'TOO_MANY_CODES' })
    if (said === 'wrong') throw new APIError('BAD_REQUEST', { message: t("That code didn't work. Try the newest one."), code: 'INVALID_CODE' })
    return
  }
  // (a sign-in that gave the second step; one on a device trusted to skip the code doesn't count, 0.10.0)
  if (await isSecondStepFresh(session.session.id)) return
  throw new APIError('BAD_REQUEST', { message: t('Enter a code from your authenticator app as well.'), code: 'CODE_NEEDED' })
}

/** What an account is told by email when its second step changes (0.10.0, S59), when the instance has email. */
async function sendSecurityNotice(userId: string, what: 'two-factor-off' | 'backup-codes' | 'password-changed' | 'password-reset') {
  try {
    const db = getDb()
    const settings = await getInstanceSettings(db)
    if (!settings.emailEnabled) return
    const [to] = await db.select({ email: userTable.email, name: userTable.name, language: userTable.language }).from(userTable).where(eq(userTable.id, userId)).limit(1)
    if (!to || isNoEmail(to.email)) return
    const language = languageOf(to)
    const t = tFor(language)
    const instance = settings.name
    const time = t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date()) })
    const words = what === 'password-changed'
      ? {
          subject: t('Your password on {{instance}} was changed', { instance }),
          heading: t('Your password was changed'),
          said: t('Hi {{name}}, the password of your account on {{instance}} was changed ({{time}}).', { name: to.name, instance, time }),
        }
      : what === 'password-reset'
      ? {
          subject: t('Your password on {{instance}} was reset', { instance }),
          heading: t('Your password was reset'),
          said: t('Hi {{name}}, the password of your account on {{instance}} was reset with a reset link ({{time}}), and every device was signed out.', { name: to.name, instance, time }),
        }
      : what === 'two-factor-off'
      ? {
          subject: t('Two-factor authentication on {{instance}} was turned off', { instance }),
          heading: t('Two-factor authentication turned off'),
          said: t('Hi {{name}}, two-factor authentication was turned off on your account on {{instance}} ({{time}}). Your password alone signs you in now.', { name: to.name, instance, time }),
        }
      : {
          subject: t('New backup codes were made on {{instance}}', { instance }),
          heading: t('New backup codes made'),
          said: t('Hi {{name}}, new backup codes for two-factor authentication were made on your account on {{instance}} ({{time}}). The old ones no longer work.', { name: to.name, instance, time }),
        }
    await sendLinkEmail(db, {
      to: to.email,
      subject: words.subject,
      ...composeEmail({ instanceName: instance, language, heading: words.heading, paragraphs: [words.said, what === 'password-changed' || what === 'password-reset'
        ? t('If this wasn’t you, use Forgot password on the sign-in page to choose a new one, and tell the instance’s Admins.')
        : t('If this wasn’t you, change your password and tell the instance’s Admins.')] }),
    }, { 'two-factor-off': 'a 2FA-off notice', 'backup-codes': 'a new-backup-codes notice', 'password-changed': 'a password-changed notice', 'password-reset': 'a password-reset notice' }[what])
  } catch (err) {
    logMailFailure('Could not send a security notice', err)
  }
}

/**
 * Email someone their confirmation link (if the address has an unconfirmed
 * account), through Better Auth so the link is one it accepts.
 */
export async function sendVerificationLink(email: string) {
  try {
    await auth.api.sendVerificationEmail({ body: { email, callbackURL: `${config.CLIENT_URL}/verified` } })
  } catch (err) {
    logMailFailure('Could not send a verification email', err)
  }
}

/** Whom an account email goes to: their address and name, and (0.9.20) their language, else the asker's */
type Recipient = { email: string; name: string; language?: string | null }

async function sendVerificationEmail(to: Recipient, url: string, change: boolean) {
  try {
    const { name: instanceName } = await getInstanceSettings(getDb())
    const language = languageOf(to, askerLanguage())
    const t = tFor(language)
    const name = to.name
    // Tried again if the mail server doesn't answer in time, and logged (0.9.18, lib/mailer.ts)
    await sendLinkEmail(getDb(), {
      to: to.email,
      subject: change ? t('Confirm your new email on {{instance}}', { instance: instanceName }) : t('Confirm your email on {{instance}}', { instance: instanceName }),
      ...composeEmail(change
        ? {
            instanceName,
            language,
            heading: t('Confirm your new email'),
            paragraphs: [t('Hi {{name}}, you asked to sign in to {{instance}} with this address from now on. Confirm it and the change is made.', { name, instance: instanceName })],
            action: { label: t('Use this address'), url },
            footnote: t("The link works once, for an hour. If you didn't ask for this, ignore this email; nothing changes."),
          }
        : {
            instanceName,
            language,
            heading: t('Confirm your email'),
            paragraphs: [t('Hi {{name}}, confirm this is your address so you can post on {{instance}}.', { name, instance: instanceName })],
            action: { label: t('Confirm my email'), url },
            footnote: t("The link works once, for an hour. If you don't have an account there, ignore this email."),
          }),
    }, change ? 'a new address’s confirmation' : 'an address confirmation')
  } catch (err) {
    logMailFailure('Could not send a verification email', err)
  }
}

async function sendEmailChangedNotice(oldEmail: string, to: Recipient) {
  try {
    const { name: instanceName } = await getInstanceSettings(getDb())
    // (the account's language, else the instance's: whoever asks may not be the account's holder)
    const language = languageOf(to)
    const t = tFor(language)
    await sendLinkEmail(getDb(), {
      to: oldEmail,
      subject: t('Your email on {{instance}} was changed', { instance: instanceName }),
      ...composeEmail({
        instanceName,
        language,
        heading: t('Your email was changed'),
        paragraphs: [
          t('Hi {{name}}, your account on {{instance}} now signs in with {{email}} instead of this address.', { name: to.name, instance: instanceName, email: to.email }),
          t("If you didn't do this, contact the instance's Admins right away."),
        ],
      }),
    }, 'an email-changed notice')
  } catch (err) {
    logMailFailure('Could not send an email-changed notice', err)
  }
}

/**
 * What a Better Auth email token says (who, and the new address for an
 * email change). Only read from tokens Better Auth has issued or already
 * verified; it checks the signature itself.
 */
function tokenPayload(token: string | null | undefined): { email?: string; updateTo?: string; requestType?: string; userId?: string } {
  try {
    return JSON.parse(Buffer.from(token!.split('.')[1], 'base64url').toString())
  } catch {
    return {}
  }
}

/**
 * A new address confirmed from its link (routes/auth, after Better Auth has checked the token and answered without an
 * error): the account's address is confirmed, the old address hears of the change and open tabs are told, as for an
 * account whose address was already confirmed. Better Auth 1.7.20 keeps an unconfirmed account unconfirmed through
 * the change and skips afterEmailVerification for it (0.10.0 K6 k6f); Slandr's rule is that opening the link sent to
 * the new address confirms it (5.2). Once: only while the row has that new address and isn't confirmed.
 */
export async function confirmChangedEmail(token: string) {
  const changed = tokenPayload(token)
  if (changed.requestType !== 'change-email-verification' || !changed.userId || !changed.updateTo || !changed.email) return
  const [row] = await getDb().update(userTable).set({ emailVerified: true, updatedAt: new Date() })
    .where(and(eq(userTable.id, changed.userId), sql`lower(${userTable.email}) = ${changed.updateTo.toLowerCase()}`, eq(userTable.emailVerified, false)))
    .returning({ id: userTable.id, email: userTable.email, name: userTable.name, language: userTable.language })
  if (!row) return
  authEvents.emit('emailVerified', { userId: row.id, email: row.email })
  void sendEmailChangedNotice(changed.email, row)
}

/**
 * Before a change of email: outgoing email must work (the link goes to the
 * new address) and the current password must be right.
 */
async function checkEmailChange(ctx: Parameters<typeof getSessionFromCtx>[0]) {
  if (!(await getInstanceSettings(getDb())).emailEnabled) {
    throw new APIError('CONFLICT', { message: t('Changing your email needs outgoing email, which this instance doesn’t have.') })
  }
  // Nor to the email of an account an Admin deactivated for abuse (0.9.18, part four)
  if (await emailRefused(getDb(), (ctx.body as { newEmail?: string } | undefined)?.newEmail)) {
    throw new APIError('FORBIDDEN', { message: t('That email address can’t be used here.'), code: 'ACCOUNT_REFUSED' })
  }
  // Nor to a reserved address (0.9.19), which bots and demo accounts have
  if (isNoEmail((ctx.body as { newEmail?: string } | undefined)?.newEmail)) {
    throw new APIError('BAD_REQUEST', { message: t('That email address can’t be used here.'), code: 'NO_EMAIL' })
  }
  const password = (ctx.body as { password?: unknown } | undefined)?.password
  const session = await getSessionFromCtx(ctx)
  if (!session) throw new APIError('UNAUTHORIZED', { message: t('Sign in first.') })
  const checked = await checkPassword(session.user.id, password, ctx.context.password.verify)
  if (!checked.ok && !checked.wrong) throw tooManyPasswords(checked.retryAfter)
  if (!checked.ok) throw new APIError('BAD_REQUEST', { message: t("That isn't your current password."), code: 'INVALID_PASSWORD' })
}

async function sendResetEmail(to: Recipient, token: string) {
  try {
    const { name: instanceName } = await getInstanceSettings(getDb())
    // (the account's language, else the instance's: whoever asks for a reset may not be the account's holder)
    const language = languageOf(to)
    const t = tFor(language)
    const url = `${config.CLIENT_URL}/reset-password?token=${encodeURIComponent(token)}`
    await sendLinkEmail(getDb(), {
      to: to.email,
      subject: t('Reset your password on {{instance}}', { instance: instanceName }),
      ...composeEmail({
        instanceName,
        language,
        heading: t('Reset your password'),
        paragraphs: [t('Hi {{name}}, someone (hopefully you) asked to reset the password for this address on {{instance}}.', { name: to.name, instance: instanceName })],
        action: { label: t('Choose a new password'), url },
        footnote: t("The link works once, for an hour. If you didn't ask, ignore this email; your password stays the same."),
      }),
    }, 'a password reset')
  } catch (err) {
    logMailFailure('Could not send a password reset email', err)
  }
}

export type Auth = typeof auth
