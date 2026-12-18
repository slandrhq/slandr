import type { FastifyPluginAsync, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify'
import { eq } from 'drizzle-orm'
import { InstancePermissions, type E2eeHeld } from '@slandr/shared'
import { e2eeBackups } from '../../db/index.js'
import { confirmedRecently, requireAuth, requireInstancePermission, requireNotDemo, requirePerson } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'

// ------------------------------------------------------------------
// /api/e2ee (1.0.0): encrypted messages aren't in this version of Slandr. Every route an app of 0.9.2 to 0.10.2 calls is
// still here, with the guards it had, and answers 409 E2EE_OFF in the words those apps already show: GET / too, since an
// older app that read an account with its device missing from the list would delete its own keys (so no answer here
// carries an `account` or a device list), and a 4xx leaves its plain conversations working. GET /held is 1.0.0's own:
// whether the account has a recovery key, for Account → Security's note. Nothing here writes or deletes a device, a
// backup, a key or a sealed row: they stay stored as they are, for a later version that brings encrypted messages back.
// ------------------------------------------------------------------
const e2eeRoutes: FastifyPluginAsync = async (fastify) => {
  // Not a bot, nor a demo account (0.9.19), as before
  const person = [requireAuth, requirePerson, requireNotDemo]
  const db = fastify.db

  const off = async (request: FastifyRequest, reply: FastifyReply) =>
    reply.status(409).send({ error: request.t('Conflict'), message: request.t('Encryption is turned off on this instance.'), code: 'E2EE_OFF' })

  // Whether the account has a recovery key (1.0.0): Account → Security keeps a note while it does
  fastify.get('/held', { preHandler: person }, async (request, reply) => {
    const [backup] = await db.select({ at: e2eeBackups.recoveryCreatedAt }).from(e2eeBackups).where(eq(e2eeBackups.userId, request.user!.id)).limit(1)
    return reply.send({ hasBackup: !!backup, recoveryCreatedAt: backup?.at.toISOString() ?? null } satisfies E2eeHeld)
  })

  // Every route of 0.10.2's, each with the guards it had (test/routes.json, test/route-access.json)
  const refused: [method: 'get' | 'post' | 'put' | 'delete', path: string, guards: preHandlerHookHandler[]][] = [
    ['get', '/', person],
    ['get', '/stats', [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)]],
    ['post', '/devices', [...person, rateLimit('e2eeDevice')]],
    ['post', '/devices/:deviceId/seen', person],
    ['put', '/backup', person],
    ['get', '/backup', [...person, rateLimit('e2eeDevice')]],
    ['post', '/backup/rotate', [...person, confirmedRecently]],
    ['put', '/backup/list', person],
    ['get', '/devices/:deviceId/keys', person],
    ['post', '/devices/:deviceId/approval', person],
    ['get', '/approvals', person],
    ['get', '/approvals/:approvalId', person],
    ['post', '/approvals/:approvalId/answer', [...person, confirmedRecently]],
    ['post', '/approvals/:approvalId/reveal', person],
    ['post', '/approvals/:approvalId/confirm', person],
    ['delete', '/approvals/:approvalId', person],
    ['post', '/devices/:deviceId/approve', [...person, confirmedRecently]],
    ['get', '/devices/:deviceId/grant', person],
    ['post', '/start-over', [...person, confirmedRecently]],
    ['delete', '/devices/:deviceId', person],
    ['put', '/devices/:deviceId/mls', [...person, rateLimit('e2eeDevice')]],
    ['get', '/devices/:deviceId/key-packages', person],
    ['post', '/channels/:channelId/encryption', [...person, rateLimit('e2eeDevice')]],
    ['post', '/stamps', person],
    ['get', '/channels/:channelId', person],
    ['post', '/channels/:channelId/key-packages', [...person, rateLimit('e2eeClaim')]],
    ['get', '/channels/:channelId/commits', person],
    ['post', '/channels/:channelId/commits', [...person, rateLimit('e2eeCommit')]],
    ['post', '/channels/:channelId/restart', [...person, rateLimit('e2eeCommit')]],
    ['get', '/channels/:channelId/welcome', person],
    ['get', '/channels/:channelId/epoch-keys', person],
    ['put', '/channels/:channelId/epoch-keys', person],
    ['post', '/channels/:channelId/sealed', [...person, rateLimit('react')]],
    ['get', '/channels/:channelId/sealed', person],
    ['get', '/export', person],
    ['get', '/channels/:channelId/export', person],
  ]
  for (const [method, path, preHandler] of refused) fastify[method](path, { preHandler }, off)
}

export default e2eeRoutes
