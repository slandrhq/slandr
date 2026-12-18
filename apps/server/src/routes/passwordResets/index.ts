import type { FastifyPluginAsync } from 'fastify'
import { and, asc, count, eq } from 'drizzle-orm'
import { z } from 'zod'
import { passwordResetRequests, user } from '../../db/index.js'
import { confirmedRecently, requireInstancePermission } from '../../middleware/requireAuth.js'
import { InstancePermissions, canAnswerResetRequest } from '@slandr/shared'
import { getInstanceAccess } from '../../lib/instanceAccess.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { resetRequestAllowed } from '../../lib/rateLimit.js'
import { createResetLink, resetLinkUser } from '../../lib/resetLinks.js'
import { authEvents } from '../../lib/authEvents.js'
import { audit } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { isNoEmail } from '../../lib/demo.js'
import { checkCounts, checkFailure, refuseUnchecked } from '../../lib/signUpCheck.js'

const RequestSchema = z.object({ email: z.string().trim().email().max(255) })

// ------------------------------------------------------------------
// Forgot password without email (1.4). The person asks; anyone with Reset
// passwords ranked above them creates a one-time link to hand over, as for
// resetting from the Users page, unasked (0.9.13). The person never sees
// who runs the instance, and the reply never says whether the address has
// an account.
// ------------------------------------------------------------------
const passwordResetRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/password-resets/request  { email }
  // Public. Always the same reply. Only for when email is off; with email
  // on, Better Auth's request-password-reset sends the link instead.
  // Creates a request for an existing account other than the Creator's
  // (the Creator uses the server command), unless one is already open.
  // ----------------------------------------------------------------
  fastify.post('/password-resets/request', async (request, reply) => {
    const parsed = RequestSchema.safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Enter a valid email address.') })
    const settings = await getInstanceSettings(fastify.db)
    if (settings.emailEnabled) {
      return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This instance sends reset links by email.') })
    }

    // The sign-up check (0.10.0, K4; lib/signUpCheck.ts), as routes/auth asks it of the request by email: before the
    // counts, so a flood with no answer uses up nobody's
    const unchecked = await checkFailure(request, 'reset', settings)
    if (unchecked) return refuseUnchecked(request, reply, unchecked)

    const email = parsed.data.email.toLowerCase()
    // A reserved address (0.9.19: a bot's or a demo account's) has nobody behind it to ask: answered as for an unknown one
    // (its per-address count grows with API_REQUESTS_PER_ADDRESS while the check is on, and not with hCaptcha's test keys: lib/rateLimit.ts, K4-D2)
    if (!isNoEmail(email) && (await resetRequestAllowed(fastify, request.ip, email, checkCounts(settings)))) {
      const [account] = await fastify.db.select({ id: user.id, role: user.role }).from(user).where(eq(user.email, email)).limit(1)
      if (account && account.role !== 'creator') {
        const [open] = await fastify.db
          .select({ id: passwordResetRequests.id })
          .from(passwordResetRequests)
          .where(and(eq(passwordResetRequests.userId, account.id), eq(passwordResetRequests.status, 'open')))
          .limit(1)
        if (!open) {
          await fastify.db.insert(passwordResetRequests).values({ id: crypto.randomUUID(), userId: account.id })
          authEvents.emit('resetRequestsChanged', {})
        }
      }
    }
    return reply.send({ ok: true })
  })

  // ----------------------------------------------------------------
  // GET /api/password-resets/token?token=
  // Public. Whose reset link this is (for the reset page), or 404 if it's
  // used up, expired or never existed.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { token?: string } }>('/password-resets/token', async (request, reply) => {
    const token = request.query.token
    const userId = token ? await resetLinkUser(token) : null
    const [account] = userId
      ? await fastify.db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      : []
    if (!account) return reply.status(404).send({ error: request.t('Not found'), message: request.t('This reset link has expired or was already used.') })
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
    return reply.send(account)
  })

  // ----------------------------------------------------------------
  // GET /api/instance/reset-requests
  // Open requests, oldest first, with who asked.
  // ----------------------------------------------------------------
  fastify.get('/instance/reset-requests', {
    preHandler: [requireInstancePermission(InstancePermissions.RESET_PASSWORDS)],
    async handler(_request, reply) {
      const requests = await fastify.db
        .select({
          id: passwordResetRequests.id,
          createdAt: passwordResetRequests.createdAt,
          user: { id: user.id, name: user.name, email: user.email, image: avatarOf(user), role: user.role },
        })
        .from(passwordResetRequests)
        .innerJoin(user, eq(passwordResetRequests.userId, user.id))
        .where(eq(passwordResetRequests.status, 'open'))
        .orderBy(asc(passwordResetRequests.createdAt))
      return reply.send({ requests })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/reset-requests/:id/link
  // Answer a request with a one-time link (valid an hour) to hand over.
  // Never for the Creator, and not for yourself (use Change password).
  // ----------------------------------------------------------------
  fastify.post<{ Params: { id: string } }>('/instance/reset-requests/:id/link', {
    preHandler: [requireInstancePermission(InstancePermissions.RESET_PASSWORDS)],
    async handler(request, reply) {
      const [found] = await fastify.db
        .select({ id: passwordResetRequests.id, status: passwordResetRequests.status, userId: user.id, role: user.role, demoAt: user.demoAt })
        .from(passwordResetRequests)
        .innerJoin(user, eq(passwordResetRequests.userId, user.id))
        .where(eq(passwordResetRequests.id, request.params.id))
        .limit(1)
      if (!found || found.status !== 'open') return reply.status(404).send({ error: request.t('Not found'), message: request.t('This request was already answered.') })
      if (found.role === 'creator') return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("Only the Creator can reset the Creator's password.") })
      if (found.userId === request.user!.id) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Change your own password in your account settings.') })
      // A demo account (0.9.19) is never signed in to: no link for one
      if (found.demoAt) return reply.status(400).send({ error: request.t('Bad request'), code: 'DEMO', message: request.t('A demo account can’t be signed in to. Turn it back into an ordinary account first.') })
      // Only someone ranked above them (0.9.13): an Admin's own request is the
      // Creator's, or a higher role's, to answer.
      const target = await getInstanceAccess(fastify.db, found.userId)
      if (!target || !canAnswerResetRequest(request.user!.instance, target)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only someone ranked above them can answer their request.') })
      }
      // A link is a way into their account (0.9.18, part five): Confirm it's you first, before the request is claimed
      await confirmedRecently(request, reply)
      if (reply.sent) return reply

      const [claimed] = await fastify.db
        .update(passwordResetRequests)
        .set({ status: 'handled', handledById: request.user!.id, handledAt: new Date() })
        .where(and(eq(passwordResetRequests.id, found.id), eq(passwordResetRequests.status, 'open')))
        .returning({ id: passwordResetRequests.id })
      if (!claimed) return reply.status(404).send({ error: request.t('Not found'), message: request.t('This request was already answered.') })

      const url = await createResetLink(found.userId)
      authEvents.emit('resetRequestsChanged', {})
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, found.userId)).limit(1)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.password-reset', targetUserId: found.userId, details: { name: who?.name, method: 'request' } })
      return reply.send({ url })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/reset-requests/:id
  // Dismiss a request without a link.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { id: string } }>('/instance/reset-requests/:id', {
    preHandler: [requireInstancePermission(InstancePermissions.RESET_PASSWORDS)],
    async handler(request, reply) {
      const [dismissed] = await fastify.db
        .update(passwordResetRequests)
        .set({ status: 'dismissed', handledById: request.user!.id, handledAt: new Date() })
        .where(and(eq(passwordResetRequests.id, request.params.id), eq(passwordResetRequests.status, 'open')))
        .returning({ id: passwordResetRequests.id, userId: passwordResetRequests.userId })
      if (!dismissed) return reply.status(404).send({ error: request.t('Not found'), message: request.t('This request was already answered.') })
      // In the audit log beside the links an Admin makes (0.10.0 F9, W11-9): the account by its name, never its address
      const [who] = dismissed.userId ? await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, dismissed.userId)).limit(1) : []
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.reset-request-dismissed', targetUserId: dismissed.userId ?? null, details: { name: who?.name ?? null } })
      authEvents.emit('resetRequestsChanged', {})
      return reply.status(204).send()
    },
  })
}

/** How many requests are waiting, for the Admins' badge. */
export async function openResetRequests(fastify: Parameters<FastifyPluginAsync>[0]) {
  const [row] = await fastify.db
    .select({ n: count() })
    .from(passwordResetRequests)
    .where(eq(passwordResetRequests.status, 'open'))
  return row?.n ?? 0
}

export default passwordResetRoutes
