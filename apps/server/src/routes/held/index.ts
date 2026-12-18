import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { Permissions, RefuseHeldSchema, issueWords } from '@slandr/shared'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember } from '../../middleware/serverAccess.js'
import { can, getChannelAccess } from '../../lib/access.js'
import { HeldRefused, deleteHeldMine, heldFor, heldMineIn, postHeld, refuseHeld } from '../../lib/held.js'
import { errorWords } from '../../lib/i18n.js'

// ------------------------------------------------------------------
// Held messages (0.9.12): what a filter or a link rule holds for a
// moderator. The sender sees their own in the channel and can take one
// back; whoever holds Manage messages in its channel posts it or doesn't.
// Mounted at /api.
// ------------------------------------------------------------------
const heldRoutes: FastifyPluginAsync = async (fastify) => {
  const answer = (reply: FastifyReply, err: unknown) => {
    if (err instanceof HeldRefused) return reply.status(err.status).send({ error: err.status === 404 ? reply.request.t('Not found') : reply.request.t('Refused'), message: errorWords(err, reply.request.t) })
    throw err
  }

  // GET /api/channels/:channelId/held: your own waiting messages here.
  fastify.get<{ Params: { channelId: string } }>('/channels/:channelId/held', { preHandler: [requireAuth] }, async (request, reply) => {
    const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
    if (!access || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
    return reply.send({ held: await heldMineIn(fastify, request.user!.id, request.params.channelId) })
  })

  // DELETE /api/held/:heldId: take your own back.
  fastify.delete<{ Params: { heldId: string } }>('/held/:heldId', { preHandler: [requireAuth] }, async (request, reply) => {
    try {
      await deleteHeldMine(fastify, request.params.heldId, request.user!.id)
      return reply.status(204).send()
    } catch (err) { return answer(reply, err) }
  })

  // GET /api/servers/:serverId/held: what waits for you to answer (in the channels where you hold Manage messages).
  fastify.get<{ Params: { serverId: string } }>('/servers/:serverId/held', { preHandler: [requireAuth, requireMember] }, async (request, reply) => {
    return reply.send({ held: await heldFor(fastify, request.params.serverId, request.user!.id, request.t) })
  })

  // POST /api/servers/:serverId/held/:heldId/post
  fastify.post<{ Params: { serverId: string; heldId: string } }>('/servers/:serverId/held/:heldId/post', { preHandler: [requireAuth, requireMember] }, async (request, reply) => {
    try {
      const message = await postHeld(fastify, request.params.serverId, request.params.heldId, request.user!.id)
      return reply.send({ messageId: message.id })
    } catch (err) { return answer(reply, err) }
  })

  // POST /api/servers/:serverId/held/:heldId/refuse  { note?, timeoutMinutes? }
  fastify.post<{ Params: { serverId: string; heldId: string } }>('/servers/:serverId/held/:heldId/refuse', { preHandler: [requireAuth, requireMember] }, async (request, reply) => {
    const parsed = RefuseHeldSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    try {
      await refuseHeld(fastify, request.params.serverId, request.params.heldId, { id: request.user!.id, access: request.serverAccess! }, parsed.data)
      return reply.status(204).send()
    } catch (err) { return answer(reply, err) }
  })
}

export default heldRoutes
