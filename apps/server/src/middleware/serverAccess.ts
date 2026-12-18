import type { FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import type { Permission } from '@slandr/shared'
import { servers } from '../db/index.js'
import { getServerAccess, can, type ServerAccess } from '../lib/access.js'
import { guardName, permissionNames } from './guardName.js'

declare module 'fastify' {
  interface FastifyRequest {
    // Set by requireMember / requirePermission so handlers can reuse it
    // instead of querying roles again.
    serverAccess: ServerAccess | null
  }
}

/**
 * Verifies the current user is a member of the server identified by :serverId.
 * Use this as a preHandler on any read route where membership is required.
 *
 * Intentionally returns 404 instead of 403 for non-members on get/list routes —
 * leaking that a server *exists* to non-members is itself an information disclosure.
 */
export async function requireMember(request: FastifyRequest, reply: FastifyReply) {
  const { serverId } = request.params as { serverId?: string }

  if (!serverId || !request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized') })
  }

  const access = await getServerAccess(request.server.db, request.user.id, serverId)
  if (!access) {
    return reply.status(404).send({ error: request.t('Not found') })
  }
  request.serverAccess = access
}

/**
 * requireMember for what is a member's own business in the server: leaving
 * it, its welcome and rules, their profile there, an event they mean to
 * come to. An instance Admin looking in (6.3) has no membership to act on,
 * in either mode: 404, as for anyone who isn't in the server.
 */
export async function requireMembership(request: FastifyRequest, reply: FastifyReply) {
  await requireMember(request, reply)
  if (reply.sent) return
  if (request.serverAccess?.adminView) return reply.status(404).send({ error: request.t('Not found') })
}

/**
 * Verifies the current user owns the server identified by :serverId.
 * Ownership is checked directly on servers.ownerId — no role join needed.
 * Use this as a preHandler on destructive/administrative routes (delete server, etc.)
 * where even ADMINISTRATOR role isn't sufficient — only the owner can act.
 * Someone else is told 403 only if the server is theirs to see (a member, or an
 * instance Admin's standing look); anyone else 404, as for no such server
 * (0.10.0 F9a, S114: an outsider told a real server's id from a made-up one).
 */
export async function requireOwner(request: FastifyRequest, reply: FastifyReply) {
  const { serverId } = request.params as { serverId?: string }

  if (!serverId || !request.user) {
    return reply.status(401).send({ error: request.t('Unauthorized') })
  }

  const [server] = await request.server.db
    .select({ ownerId: servers.ownerId })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1)

  if (!server) {
    return reply.status(404).send({ error: request.t('Not found') })
  }

  if (server.ownerId !== request.user.id) {
    if (!(await getServerAccess(request.server.db, request.user.id, serverId))) return reply.status(404).send({ error: request.t('Not found') })
    return reply.status(403).send({ error: request.t('Forbidden') })
  }
}

/**
 * Factory that returns a preHandler checking whether the current user has
 * a specific permission bit in any of their roles for :serverId.
 *
 * The server owner implicitly has every permission (same as Discord).
 * Non-members get 404, not 403, for the same reason as requireMember.
 *
 * Example:
 *   preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)]
 *
 * Named `requirePermission(MANAGE_CHANNELS)` (`A|B` for several) for the route inventory.
 */
export function requirePermission(permission: Permission) {
  return guardName(async (request: FastifyRequest, reply: FastifyReply) => {
    const { serverId } = request.params as { serverId?: string }

    if (!serverId || !request.user) {
      return reply.status(401).send({ error: request.t('Unauthorized') })
    }

    const access = await getServerAccess(request.server.db, request.user.id, serverId)
    if (!access) {
      return reply.status(404).send({ error: request.t('Not found') })
    }
    request.serverAccess = access

    if (!can(access, permission)) {
      return reply.status(403).send({ error: request.t('Forbidden') })
    }
  }, `requirePermission(${permissionNames(permission)})`)
}
