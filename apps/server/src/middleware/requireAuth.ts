import type { FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { INSTANCE_ADMIN_PERMISSIONS, canOpenInstanceAdmin, hasInstanceAccess, type InstancePermission, tk } from '@slandr/shared'
import { getDb, user } from '../db/index.js'
import { isProviderFresh, provedRecently } from '../lib/twoFactor.js'
import { PASSWORD_FIRST, hasPassword as passwordOf, strandedAccount } from '../lib/instanceAccess.js'
import { getInstanceSettings } from '../lib/instance.js'
import { guardName, instancePermissionNames, signInGuard } from './guardName.js'

/**
 * Signed in, with an active account. A deactivated account (5.8) can sign in
 * but only reach what brings it back (requireSignedIn routes).
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
  }
  if (request.user.deactivatedAt) {
    return reply.status(403).send({ error: request.t('Deactivated'), message: request.t('This account is deactivated.') })
  }
}

/**
 * A person, not a bot (0.8.0). Bots can't make servers or bots, ask to be
 * friends, start conversations, accept invites or ask for their data:
 * what they do, they do inside the servers they were added to.
 */
export async function requirePerson(request: FastifyRequest, reply: FastifyReply) {
  if (request.user?.bot) {
    return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("Bots can't do this."), code: 'BOT' })
  }
}

/**
 * Not a demo account (0.9.19): a demo account posts in the servers it's in and nothing more. No pictures of its own
 * (it wears the demo picture), no messages or friend requests either way, no calls, no status.
 */
export async function requireNotDemo(request: FastifyRequest, reply: FastifyReply) {
  if (request.user?.demo) {
    return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_REFUSED), code: 'DEMO' })
  }
}

/** What a demo account is told (and what's said of one) when it's refused. */
export const DEMO_REFUSED = tk('A demo account can’t do this. It shows the features and nothing more.')

/** Signed in, deactivated or not: reactivating, and what it needs. */
export async function requireSignedIn(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
  }
}

/** Anyone instance admin opens for (any administrative instance permission). */
export async function requireInstanceAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
  }
  // An account that runs the instance with no password (0.9.13): told what to do
  if (request.user.instance.passwordFirst && !request.user.deactivatedAt) {
    return reply.status(403).send({ error: request.t('Forbidden'), code: 'PASSWORD_FIRST', message: request.t(PASSWORD_FIRST) })
  }
  if (!canOpenInstanceAdmin(request.user.instance) || request.user.deactivatedAt) {
    return reply.status(403).send({ error: request.t('Forbidden') })
  }
}

/**
 * The Creator, signed in as a person (0.9.18): backups and the host are theirs alone. Until now each route asked
 * `request.user.instance.isCreator` itself. Refused: a deactivated account, a Creator with no password yet (as
 * Instance admin refuses them), and a bot's token, which is never the Creator's session.
 */
export async function requireCreator(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
  }
  if (request.user.deactivatedAt) {
    return reply.status(403).send({ error: request.t('Deactivated'), message: request.t('This account is deactivated.') })
  }
  if (request.user.bot || request.sessionId?.startsWith('token:') || !request.user.instance.isCreator) {
    return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only the Creator can do this.') })
  }
  if (request.user.instance.passwordFirst) {
    return reply.status(403).send({ error: request.t('Forbidden'), code: 'PASSWORD_FIRST', message: request.t(PASSWORD_FIRST) })
  }
}

/**
 * Proved it's you in the last 5 minutes (0.9.13), for what changes where the
 * instance's mail goes: a sign-in with your password (and code), or Confirm
 * it's you (POST /api/users/me/reauth). An account with no password must
 * have signed in through its provider in that time. Otherwise 403
 * CONFIRM_FIRST, with what the page should ask for. A bot's token never
 * passes. A preHandler: it runs before the handler, so an unproved session
 * makes the server connect nowhere and tell no one (Fastify has parsed the
 * body by then, but nothing reads it).
 */
export async function confirmedRecently(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
  }
  const needs = await confirmationNeeded(request)
  if (needs) return reply.status(403).send({ error: request.t('Forbidden'), code: 'CONFIRM_FIRST', message: request.t('Confirm it’s you first.'), ...needs })
}

/**
 * What confirmedRecently would ask for now: null when this session proved it's you in the last 5 minutes, else whether
 * there's a password to give and a 2FA code with it (a page that asks before it's refused: Update now, 0.9.18).
 */
export async function confirmationNeeded(request: FastifyRequest): Promise<{ hasPassword: boolean; twoFactor: boolean; stranded?: boolean; emailOn?: boolean } | null> {
  const sessionId = request.sessionId
  if (!request.user || !sessionId || request.user.bot || sessionId.startsWith('token:')) return { hasPassword: false, twoFactor: false }
  const db = getDb()
  const [me] = await db.select({ twoFactor: user.twoFactorEnabled }).from(user).where(eq(user.id, request.user.id)).limit(1)
  // With 2FA on, a proof that gave the second step (0.10.0: a sign-in on a device trusted to skip the code doesn't)
  if (await provedRecently(sessionId, !!me?.twoFactor)) return null
  const hasPassword = await passwordOf(db, request.user.id)
  if (!hasPassword && (await isProviderFresh(sessionId))) return null
  // Nothing left to sign in again with (0.9.18, part five): the page says how to get a password instead
  if (!hasPassword && (await strandedAccount(db, request.user.id))) {
    return { hasPassword, twoFactor: !!me?.twoFactor, stranded: true, emailOn: (await getInstanceSettings(db)).emailEnabled }
  }
  return { hasPassword, twoFactor: !!me?.twoFactor }
}

/** Holders of one instance permission (the Creator holds them all). Named `requireInstancePermission(MANAGE_EMAIL)` for the route inventory. */
export function requireInstancePermission(permission: InstancePermission) {
  return signInGuard(guardName(async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user) {
      return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('You must be logged in.') })
    }
    if (request.user.instance.passwordFirst && (permission & INSTANCE_ADMIN_PERMISSIONS) !== 0 && !request.user.deactivatedAt) {
      return reply.status(403).send({ error: request.t('Forbidden'), code: 'PASSWORD_FIRST', message: request.t(PASSWORD_FIRST) })
    }
    if (!hasInstanceAccess(request.user.instance, permission) || request.user.deactivatedAt) {
      return reply.status(403).send({ error: request.t('Forbidden') })
    }
  }, `requireInstancePermission(${instancePermissionNames(permission)})`))
}

// The sign-in guards, known by what they are to the route inventory (guardName.ts)
for (const guard of [requireAuth, requireSignedIn, requireInstanceAdmin, requireCreator]) signInGuard(guard)
