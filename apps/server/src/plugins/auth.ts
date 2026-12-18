import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { fromNodeHeaders } from 'better-auth/node'
import type { InstanceAccess } from '@slandr/shared'
import { auth } from '../lib/auth.js'
import { eq } from 'drizzle-orm'
import { user } from '../db/index.js'
import { getInstanceAccess } from '../lib/instanceAccess.js'
import { accountFromToken, bearerToken, tokenSessionId } from '../lib/bots.js'
import { noticingStoreFailures } from '../lib/stores.js'

declare module 'fastify' {
  interface FastifyInstance {
    auth: typeof auth
  }
  interface FastifyRequest {
    // bot (0.8.0): connected with a bot token rather than a session, so
    // sessionId is `token:<tokenId>` (isSessionActive understands it).
    // demo (0.9.19): a demo account, which only ever comes with its token too.
    // language (0.9.20): the account's own choice for the app's words (null: what the browser accepts; lib/i18n.ts)
    user: { id: string; name: string; email: string; emailVerified: boolean; role: string; deactivatedAt: Date | null; instance: InstanceAccess; bot: boolean; demo: boolean; language: string | null } | null
    sessionId: string | null
    // When the request began (ms), stamped before its session is read: a device pass's "given" (lib/knownDevice.ts)
    startedAt: number
  }
}

const authPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.decorate('auth', auth)
  fastify.decorateRequest('user', null)
  fastify.decorateRequest('sessionId', null)
  fastify.decorateRequest('startedAt', 0)
  fastify.addHook('onRequest', async (request) => {
    request.startedAt = Date.now()
  })

  // Validate session on every request, against the session table. There is
  // no signed cookie cache since 0.9.4 (lib/auth.ts); were one turned on, it
  // would be skipped here: it stays valid after a sign-out, a revoked
  // session or even account deletion.
  //
  // A session used after a day gets its thirty days again (lib/auth.ts), and
  // that renewal has two halves: the row's new end and the cookie's. Reading
  // the session here does the first, so the second must leave from here too
  // (0.9.13: it didn't, the row lived on while the cookie ran out, and every
  // browser was signed out a week after signing in, however much it was
  // used). On Better Auth's own routes nothing is renewed here: they do both
  // halves themselves, and would find nothing left to renew.
  fastify.addHook('onRequest', async (request, reply) => {
    // A bot's token (0.8.0), or a demo account's (0.9.19), stands in for a
    // session. Nothing else is tried when one is presented: a bad token is
    // simply not signed in. Better Auth's own routes never see it as anyone.
    const token = bearerToken(request.headers)
    if (token) {
      const holder = await accountFromToken(fastify.db, token)
      if (holder) {
        request.user = {
          id: holder.id, name: holder.name, email: holder.email, emailVerified: holder.emailVerified, role: holder.role, deactivatedAt: holder.deactivatedAt,
          instance: (await getInstanceAccess(fastify.db, holder.id))!, bot: holder.kind === 'bot', demo: holder.kind === 'demo', language: null,
        }
        request.sessionId = tokenSessionId(holder.tokenId)
      }
      return
    }
    const own = !request.url.startsWith('/api/auth/')
    // (a store that didn't answer, which Better Auth hides behind its own 500, thrown as itself: 503, lib/stores.ts)
    const box: { err?: unknown } = {}
    const { headers, response: session } = await noticingStoreFailures(box, () => auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableCookieCache: true, disableRefresh: !own },
      returnHeaders: true,
    })).catch((err: unknown) => { throw box.err ?? err })
    if (own) for (const cookie of headers.getSetCookie()) reply.header('set-cookie', cookie)
    if (session?.user && session?.session) {
      // Read fresh each request (like the session): a role change applies at once. And (0.9.19) whether it's a demo
      // account: never through a session (lib/auth.ts makes none), so one made while it became one (a sign-in racing
      // Make a demo account) is not signed in
      const [instance, [kind]] = await Promise.all([
        getInstanceAccess(fastify.db, session.user.id),
        fastify.db.select({ demoAt: user.demoAt }).from(user).where(eq(user.id, session.user.id)).limit(1),
      ])
      if (kind?.demoAt) return
      request.user = {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
        emailVerified: session.user.emailVerified,
        role: session.user.role ?? 'member',
        deactivatedAt: (session.user.deactivatedAt as Date | null | undefined) ?? null,
        instance: instance!,
        bot: false,
        demo: false,
        language: (session.user.language as string | null | undefined) ?? null,
      }
      request.sessionId = session.session.id
    }
  })
}

export default fp(authPlugin, { name: 'auth', dependencies: ['db'] })
