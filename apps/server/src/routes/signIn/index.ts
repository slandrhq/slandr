import { routePassword, sendTooManyPasswords } from '../../lib/passwordChecks.js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { errorWords } from '../../lib/i18n.js'
import { and, asc, count, eq, ne, sql } from 'drizzle-orm'
import { fromNodeHeaders } from 'better-auth/node'
import {
  BUILTIN_PROVIDERS, InstancePermissions, SaveSignInProviderSchema, SocketEvents, oidcProviderId,
  type ConnectedAccounts, type SignInProviderSettings,
  issueWords,
} from '@slandr/shared'
import { account, instanceSettings, session, signInProviders, user } from '../../db/index.js'
import { requireInstancePermission, requireSignedIn } from '../../middleware/requireAuth.js'
import { activeProviders } from '../../lib/auth.js'
import { clearPending, readPending } from '../../lib/pendingSignIn.js'
import {
  PROVIDER_SECRET, ProviderCheckError, builtinName, checkOidcIssuer, inProviderOrder, redirectUrlFor,
} from '../../lib/signInProviders.js'
import { encryptSecret } from '../../lib/secrets.js'
import { restartSoon } from '../../lib/restart.js'
import { audit } from '../../lib/audit.js'
import { rateLimit, resetRequestAllowed } from '../../lib/rateLimit.js'
import { checkCodeCounted, isProviderFresh, markFresh } from '../../lib/twoFactor.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { syncAdminsRoom } from '../../socket/index.js'
import { hasPassword, strandedAccount } from '../../lib/instanceAccess.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { config } from '../../config.js'
import { dropForeignConnections } from '../../lib/providerLinks.js'

// ------------------------------------------------------------------
// Signing in with other accounts (0.6.0): the page after a provider
// sign-in that couldn't finish, your connected accounts (Security), and
// Instance admin → Sign-in. Mounted at /api.
// ------------------------------------------------------------------
const signInRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/sign-in/pending
  // Who just came back from a provider without an account here, or with
  // an email that already has one (1.8, 1.9). 404 when there's nobody.
  // ----------------------------------------------------------------
  fastify.get('/sign-in/pending', async (request, reply) => {
    const pending = await readPending(fastify, request)
    if (!pending) return reply.status(404).send({ error: request.t('Not found') })
    return reply.send({ pending })
  })

  // DELETE /api/sign-in/pending: Cancel on those pages.
  fastify.delete('/sign-in/pending', async (request, reply) => {
    await clearPending(fastify, request, reply)
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/sign-in
  // Security (5.13): whether you have a password, your 2FA, and which of
  // the instance's providers you've connected.
  // ----------------------------------------------------------------
  fastify.get('/users/me/sign-in', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const userId = request.user!.id
      const accounts = await fastify.db
        .select({ id: account.id, providerId: account.providerId, password: account.password, createdAt: account.createdAt })
        .from(account)
        .where(eq(account.userId, userId))
      const [me] = await fastify.db.select({ twoFactorEnabled: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)).limit(1)
      let backupCodesLeft: number | null = null
      if (me?.twoFactorEnabled) {
        const codes = await fastify.auth.api.viewBackupCodes({ body: { userId } }).catch(() => null)
        backupCodesLeft = codes?.backupCodes.length ?? null
      }
      const result: ConnectedAccounts = {
        hasPassword: accounts.some((a) => a.providerId === 'credential' && !!a.password),
        twoFactorEnabled: !!me?.twoFactorEnabled,
        backupCodesLeft,
        providers: activeProviders.map((p) => {
          const linked = accounts.find((a) => a.providerId === p.id)
          return { ...p, connected: linked ? { id: linked.id, since: linked.createdAt.toISOString() } : null }
        }),
      }
      return reply.send(result)
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/password  { newPassword }
  // Set a password when you signed up through a provider (5.13). Once you
  // have one, Change password is the way. Every account sets its first one
  // only within 5 minutes of signing in through its provider (an account
  // that runs the instance since 0.9.13, everyone since 0.9.18): a borrowed
  // session can't give it one, then Confirm it's you with it.
  // ----------------------------------------------------------------
  fastify.post<{ Body: { newPassword?: unknown } }>('/users/me/password', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const newPassword = request.body?.newPassword
      if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Use 8 to 128 characters.') })
      }
      if (await hasPassword(fastify.db, request.user!.id)) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('You already have a password. Change it instead.') })
      if (!(request.sessionId && (await isProviderFresh(request.sessionId)))) {
        // Nothing left to sign in again with (0.9.18, part five: its only connection dropped, or its provider turned off):
        // the email path, a link to choose a password sent to the account's own address (what Forgot password does,
        // so a session someone else holds gets nothing from it); with email off, a reset link from an Admin
        if (await strandedAccount(fastify.db, request.user!.id)) {
          const settings = await getInstanceSettings(fastify.db)
          if (!settings.emailEnabled) {
            return reply.status(403).send({
              error: request.t('Forbidden'), code: 'ASK_ADMIN',
              message: request.t('Your account has nothing left to sign in with. Ask an Admin for a reset link (Forgot password on the sign-in page asks them), and choose a password with it.'),
            })
          }
          const email = request.user!.email
          if (await resetRequestAllowed(fastify, request.ip, email)) {
            await fastify.auth.api.requestPasswordReset({ body: { email, redirectTo: `${config.CLIENT_URL.replace(/\/$/, '')}/reset-password` } }).catch((err) => fastify.log.warn({ err }, 'sending a first-password link failed'))
          }
          return reply.status(202).send({ code: 'LINK_SENT', sentTo: email, message: request.t('Your account has nothing left to sign in with, so a link to choose your password was sent to {{email}}. It works once, for an hour.', { email }) })
        }
        return reply.status(403).send({
          error: request.t('Forbidden'), code: 'SIGN_IN_AGAIN',
          message: request.user!.instance.passwordFirst
            ? request.t('Your role runs the instance, so its first password needs a fresh sign-in. Sign out, sign in again the way you usually do, and set it within 5 minutes.')
            : request.t('A first password needs a fresh sign-in. Sign out, sign in again the way you usually do, and set it within 5 minutes.'),
        })
      }
      try {
        await fastify.auth.api.setPassword({ body: { newPassword }, headers: fromNodeHeaders(request.headers) })
      } catch (err) {
        const message = (err as { body?: { code?: string } }).body?.code === 'PASSWORD_ALREADY_SET'
          ? request.t('You already have a password. Change it instead.')
          : request.t('Your password couldn’t be set. Sign in again and try once more.')
        return reply.status(400).send({ error: request.t('Bad request'), message })
      }
      if (request.user!.instance.passwordFirst) {
        // Instance admin opens for them now: their tabs read what they may do again, and join the Admins' room
        fastify.io.to(userRoom(request.user!.id)).emit(SocketEvents.INSTANCE_ACCESS_CHANGED, {})
        syncAdminsRoom(fastify, request.user!.id).catch((err) => fastify.log.error({ err }, 'moving sockets into the admin room failed'))
      }
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/reauth  { password, code? }
  // Confirm it's you (before adding a passkey, or changing the mail
  // server): your password, and your code when 2FA is on. Counts for 5
  // minutes.
  // ----------------------------------------------------------------
  fastify.post<{ Body: { password?: unknown; code?: unknown } }>('/users/me/reauth', {
    preHandler: [requireSignedIn, rateLimit('reauth')],
    async handler(request, reply) {
      const userId = request.user!.id
      // Counted per account with every other password asked of someone signed in (0.10.0, lib/passwordChecks.ts)
      const checked = await routePassword(fastify, userId, request.body?.password)
      if (!checked.ok && !checked.wrong) return sendTooManyPasswords(request, reply, checked.retryAfter)
      if (!checked.ok) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t("That isn't your password."), code: 'INVALID_PASSWORD' })
      }
      const [me] = await fastify.db.select({ tf: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)).limit(1)
      if (me?.tf) {
        // (counted as it's checked, 0.10.0: many at once can't all slip in under the count)
        const said = await checkCodeCounted(userId, request.body?.code)
        if (said === 'too-many') return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('Too many wrong codes. Try again in 15 minutes.'), code: 'TOO_MANY_CODES' })
        if (said === 'wrong') return reply.status(400).send({ error: request.t('Bad request'), message: request.t("That code didn't work. Try the newest one."), code: 'INVALID_CODE' })
      }
      // (the second step proved too when the account has 2FA: its code was checked above)
      await markFresh(request.sessionId!, !!me?.tf)
      // Better Auth's own check wants a recently used session too.
      await fastify.db.update(session).set({ updatedAt: new Date() }).where(eq(session.id, request.sessionId!))
      return reply.status(204).send()
    },
  })

  // ================================================================
  // Instance admin → Sign-in (6.9, 6.10)
  // ================================================================

  const manage = { preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)] }

  /** Everything the Sign-in page shows: the three built in (set up or not), then OIDC ones. */
  async function describeProviders(): Promise<SignInProviderSettings[]> {
    const rows = await fastify.db.select().from(signInProviders).orderBy(asc(signInProviders.createdAt))
    const linked = await fastify.db
      .select({ providerId: account.providerId, userId: account.userId })
      .from(account)
      .where(ne(account.providerId, 'credential'))
    const ways = await fastify.db
      .select({ userId: account.userId, n: count() })
      .from(account)
      .groupBy(account.userId)
    const onlyOne = new Set(ways.filter((w) => w.n === 1).map((w) => w.userId))
    const described = rows.map((r) => {
      const people = linked.filter((l) => l.providerId === r.id)
      return {
        id: r.id, kind: r.kind as SignInProviderSettings['kind'], name: r.name, issuer: r.issuer, clientId: r.clientId, enabled: r.enabled,
        connected: people.length,
        onlyWay: people.filter((l) => onlyOne.has(l.userId)).length,
        redirectUrl: redirectUrlFor(r.id, r.kind),
        createdAt: r.createdAt,
      }
    })
    // The three built in are always listed, set up or not.
    for (const b of BUILTIN_PROVIDERS) {
      if (!described.some((d) => d.id === b.kind)) {
        described.push({
          id: b.kind, kind: b.kind, name: b.name, issuer: null, clientId: '', enabled: false,
          connected: 0, onlyWay: 0, redirectUrl: redirectUrlFor(b.kind, b.kind), createdAt: new Date(0),
        })
      }
    }
    return inProviderOrder(described).map(({ createdAt: _, ...d }) => d)
  }

  // Which of them the running server has (the rest wait for a restart).
  const running = () => activeProviders.map((p) => p.id)

  // ----------------------------------------------------------------
  // GET /api/instance/sign-in
  // ----------------------------------------------------------------
  fastify.get('/instance/sign-in', {
    ...manage,
    async handler(_request, reply) {
      const { passwordCountPerEmail } = await getInstanceSettings(fastify.db)
      return reply.send({ providers: await describeProviders(), running: running(), removed: await removedConnections(), passwordCountPerEmail })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/instance/sign-in  { passwordCountPerEmail }
  // The email-wide count of wrong passwords (0.10.0, K1; lib/passwordChecks.ts), on or off. Holds from the next sign-in.
  // ----------------------------------------------------------------
  fastify.patch<{ Body: { passwordCountPerEmail?: unknown } }>('/instance/sign-in', {
    ...manage,
    async handler(request, reply) {
      const on = request.body?.passwordCountPerEmail
      if (typeof on !== 'boolean') return reply.status(400).send({ error: request.t('Validation failed') })
      const { passwordCountPerEmail: was } = await getInstanceSettings(fastify.db)
      // A save that changes nothing changes nothing: no write, no entry in the audit log
      if (was !== on) {
        await fastify.db.update(instanceSettings).set({ passwordCountPerEmail: on, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
        await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'sign-in.password-count', details: { on } })
      }
      return reply.send({ passwordCountPerEmail: on })
    },
  })

  /**
   * Connections kept from OpenID Connect providers that were removed (0.9.18, part five): adding one again with the
   * same name at another address drops them, and the page says so before. Each with the issuer they were made through
   * (null: from before 0.9.18, which never comes back), how many, and how many have no other way in.
   */
  async function removedConnections() {
    const rows = await fastify.db.execute<{ id: string; issuer: string | null; connected: number; only_way: number }>(sql`
      select a.provider_id as id, max(a.issuer) as issuer, count(distinct a.user_id)::int as connected,
        count(distinct a.user_id) filter (where (select count(*) from account b where b.user_id = a.user_id) = 1)::int as only_way
      from account a
      where a.provider_id <> 'credential' and a.provider_id not in ('google', 'discord', 'github')
        and not exists (select 1 from sign_in_providers p where p.id = a.provider_id)
      group by a.provider_id`)
    return rows.rows.map((r) => ({ id: r.id, issuer: r.issuer, connected: r.connected, onlyWay: r.only_way }))
  }

  /** Check it, save it, audit it, and restart to take it up. */
  async function save(request: FastifyRequest, reply: FastifyReply, actorId: string, id: string, body: unknown, isNew: boolean) {
    const parsed = SaveSignInProviderSchema.safeParse(body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const input = parsed.data
    const [existing] = await fastify.db.select().from(signInProviders).where(eq(signInProviders.id, id)).limit(1)
    if (isNew && existing) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('There’s already a provider with that name.') })
    if (!isNew && existing && existing.kind !== input.kind) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A provider’s kind can’t change.') })
    if (!isNew && !existing && input.kind === 'oidc') return reply.status(404).send({ error: request.t('Not found') })
    if (!input.clientSecret && !existing) {
      return reply.status(400).send({ error: request.t('Validation failed'), issues: { fieldErrors: { clientSecret: [request.t('The client secret is required')] }, formErrors: [] } })
    }
    // A kept secret stays with the issuer it was saved for (0.9.13): at the next sign-in it is sent to the issuer's
    // token endpoint, so another address needs the secret entered again, before anything asks that address a thing.
    // (Google, Discord and GitHub are always asked at their own addresses.)
    const sameIssuer = (a: string | null, b: string) => (a ?? '').replace(/\/+$/, '') === b.replace(/\/+$/, '')
    if (existing && input.kind === 'oidc' && !input.clientSecret && !sameIssuer(existing.issuer, input.issuer)) {
      const message = request.t('Enter the client secret again: the issuer’s address changed.')
      return reply.status(400).send({ error: request.t('Validation failed'), message, issues: { fieldErrors: { clientSecret: [message] }, formErrors: [] } })
    }
    if (input.kind === 'oidc' && input.enabled) {
      try {
        await checkOidcIssuer(input.issuer)
      } catch (err) {
        if (err instanceof ProviderCheckError) return reply.status(422).send({ error: request.t('Unprocessable'), message: errorWords(err, request.t) })
        throw err
      }
    }
    const values = {
      kind: input.kind,
      name: input.kind === 'oidc' ? input.name : builtinName(input.kind),
      issuer: input.kind === 'oidc' ? input.issuer.replace(/\/+$/, '') : null,
      clientId: input.clientId,
      clientSecret: input.clientSecret ? encryptSecret(input.clientSecret, PROVIDER_SECRET) : existing!.clientSecret,
      enabled: input.enabled,
      updatedAt: new Date(),
    }
    if (existing) await fastify.db.update(signInProviders).set(values).where(eq(signInProviders.id, id))
    else await fastify.db.insert(signInProviders).values({ id, ...values })
    // A connection belongs to the issuer it was made through (0.9.18, part five): another address, or the name of a
    // removed provider given to one somewhere else, drops the connections made with the old one (each person told), so
    // the new issuer can't sign in as them. The page warns before saving; the answer says how many went.
    const dropped = values.kind === 'oidc' ? await dropForeignConnections(fastify, { providerId: id, actorId }) : []
    await audit(fastify.db, {
      actorId, category: 'access', action: existing ? 'sign-in.provider-changed' : 'sign-in.provider-added',
      details: {
        name: values.name, enabled: values.enabled, secretChanged: !!input.clientSecret,
        // Where sign-ins go now, and where they went before when that changed (0.9.13)
        ...(values.issuer && { issuer: values.issuer }), ...(existing?.issuer && values.issuer && existing.issuer !== values.issuer && { issuerWas: existing.issuer }),
      },
    })
    restartSoon(fastify, `the ${values.name} sign-in`)
    return reply.status(202).send({ restarting: true, id, ...(dropped.length && { disconnected: new Set(dropped.map((d) => d.userId)).size }) })
  }

  // ----------------------------------------------------------------
  // POST /api/instance/sign-in  { kind: 'oidc', name, issuer, clientId, clientSecret, enabled }
  // Add an OpenID Connect provider. Restarts Slandr.
  // ----------------------------------------------------------------
  fastify.post('/instance/sign-in', {
    ...manage,
    async handler(request, reply) {
      const body = request.body as { kind?: unknown; name?: unknown } | undefined
      if (body?.kind !== 'oidc') return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Google, Discord and GitHub are set up in place.') })
      return save(request, reply, request.user!.id, oidcProviderId(typeof body.name === 'string' ? body.name : ''), request.body, true)
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/sign-in/:providerId
  // Set up or change Google, Discord or GitHub (by kind), or change an
  // OIDC provider. Restarts Slandr.
  // ----------------------------------------------------------------
  fastify.put<{ Params: { providerId: string } }>('/instance/sign-in/:providerId', {
    ...manage,
    async handler(request, reply) {
      const { providerId } = request.params
      const body = request.body as { kind?: unknown } | undefined
      if (['google', 'discord', 'github'].includes(providerId) && body?.kind !== providerId) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('That provider’s kind can’t change.') })
      }
      return save(request, reply, request.user!.id, providerId, request.body, false)
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/sign-in/:providerId
  // Remove a provider. People who connected it keep the connection (it
  // comes back if the provider does, at the same issuer: added back
  // somewhere else, the connections are dropped); those who could only
  // sign in with it need a password reset. Restarts Slandr.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { providerId: string } }>('/instance/sign-in/:providerId', {
    ...manage,
    async handler(request, reply) {
      const [existing] = await fastify.db.select().from(signInProviders).where(eq(signInProviders.id, request.params.providerId)).limit(1)
      if (!existing) return reply.status(404).send({ error: request.t('Not found') })
      await fastify.db.delete(signInProviders).where(and(eq(signInProviders.id, existing.id)))
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'sign-in.provider-removed', details: { name: existing.name } })
      restartSoon(fastify, `removing the ${existing.name} sign-in`)
      return reply.status(202).send({ restarting: true })
    },
  })
}

export default signInRoutes
