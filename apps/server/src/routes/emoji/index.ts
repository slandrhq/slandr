import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { and, asc, count, eq } from 'drizzle-orm'
import { EmojiNameSchema, Permissions, RenameEmojiSchema, SocketEvents, type ServerEmoji, issueWords } from '@slandr/shared'
import { serverEmoji, user } from '../../db/index.js'
import { limits } from '../../lib/entitlements.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { nameRefusal } from '../../lib/safety.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { deleteImage, storeImage } from '../../lib/media.js'
import { readUpload } from '../media/index.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { auditServer } from '../../lib/audit.js'
import { serverRoom } from '../../socket/handlers/presence.js'

/**
 * How many emoji and GIFs a server may keep (0.7.7): the instance's settings,
 * unless a module grants the server more (lib/entitlements.ts, 0.9.1).
 */
export async function serverLimits(fastify: FastifyInstance, serverId: string) {
  const got = await limits(fastify.db, ['server.emoji', 'server.gifs'], { serverId })
  return { emoji: got['server.emoji'], gifs: got['server.gifs'] }
}

/** A server's emoji, alphabetical, with who added each (or, since 0.9.19, the import that brought it). */
export async function emojiOf(fastify: FastifyInstance, serverId: string): Promise<ServerEmoji[]> {
  const rows = await fastify.db
    .select({ id: serverEmoji.id, name: serverEmoji.name, url: serverEmoji.url, animated: serverEmoji.animated, createdAt: serverEmoji.createdAt, importedFrom: serverEmoji.importedFrom, byId: user.id, byName: user.name })
    .from(serverEmoji)
    .leftJoin(user, eq(user.id, serverEmoji.createdBy))
    .where(eq(serverEmoji.serverId, serverId))
    .orderBy(asc(serverEmoji.name))
  return rows.map((r) => ({ id: r.id, name: r.name, url: r.url, animated: r.animated, createdAt: r.createdAt.toISOString(), createdBy: r.byId ? { id: r.byId, name: r.byName! } : null, importedFrom: r.importedFrom ?? null }))
}

const announce = (fastify: FastifyInstance, serverId: string) => fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EMOJI_CHANGED, { serverId })

// ------------------------------------------------------------------
// A server's own emoji (0.7.7): everyone in it uses them; Manage emoji and
// GIFs adds, renames and removes them, up to the server's limit.
// ------------------------------------------------------------------
const emojiRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/servers/:serverId/emoji
  fastify.get('/', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      return reply.send({ emoji: await emojiOf(fastify, serverId), limit: (await serverLimits(fastify, serverId)).emoji })
    },
  })

  // POST /api/servers/:serverId/emoji  (multipart: name, file)
  fastify.post('/', {
    preHandler: [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_EMOJI), requireRoom],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const [{ n }] = await fastify.db.select({ n: count() }).from(serverEmoji).where(eq(serverEmoji.serverId, serverId))
      const { emoji: limit } = await serverLimits(fastify, serverId)
      if (n >= limit) return reply.status(409).send({ error: request.t('Full'), message: request.t('This server has {{count}} of {{count}} emoji. Remove one to add another.', { count: limit, defaultValue_one: 'This server has {{count}} of {{count}} emoji. Remove it to add another.' }) })
      const image = await readUpload(request, reply, 'emoji')
      if (!image) return reply
      const name = EmojiNameSchema.safeParse(image.name ?? '')
      if (!name.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (name.error.issues[0] && issueWords(name.error.issues[0], request.t)) ?? request.t('Name it with letters, numbers and _.') })
      const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [name.data.replace(/_/g, ' ')], what: 'name', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      const [taken] = await fastify.db.select({ id: serverEmoji.id }).from(serverEmoji).where(and(eq(serverEmoji.serverId, serverId), eq(serverEmoji.name, name.data))).limit(1)
      if (taken) return reply.status(409).send({ error: request.t('Taken'), message: request.t(':{{data}}: is taken here. Pick another name.', { data: name.data }) })
      const url = await storeImage(fastify, 'emoji', serverId, image)
      const [row] = await fastify.db.insert(serverEmoji).values({ serverId, name: name.data, url, animated: image.animated, createdBy: request.user!.id }).returning({ id: serverEmoji.id })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'emoji.add', details: { name: name.data } })
      announce(fastify, serverId)
      return reply.status(201).send({ emoji: (await emojiOf(fastify, serverId)).find((e) => e.id === row.id) })
    },
  })

  // PATCH /api/servers/:serverId/emoji/:emojiId  { name }
  fastify.patch('/:emojiId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_EMOJI)],
    async handler(request, reply) {
      const { serverId, emojiId } = request.params as { serverId: string; emojiId: string }
      const body = RenameEmojiSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) ?? request.t('Name it with letters, numbers and _.') })
      const [before] = await fastify.db.select({ name: serverEmoji.name }).from(serverEmoji).where(and(eq(serverEmoji.id, emojiId), eq(serverEmoji.serverId, serverId))).limit(1)
      if (!before) return reply.status(404).send({ error: request.t('Not found') })
      const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [body.data.name.replace(/_/g, ' ')], what: 'name', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      const [taken] = await fastify.db.select({ id: serverEmoji.id }).from(serverEmoji).where(and(eq(serverEmoji.serverId, serverId), eq(serverEmoji.name, body.data.name))).limit(1)
      if (taken && taken.id !== emojiId) return reply.status(409).send({ error: request.t('Taken'), message: request.t(':{{name}}: is taken here. Pick another name.', { name: body.data.name }) })
      await fastify.db.update(serverEmoji).set({ name: body.data.name }).where(eq(serverEmoji.id, emojiId))
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'emoji.rename', details: { from: before.name, to: body.data.name } })
      announce(fastify, serverId)
      return reply.send({ emoji: (await emojiOf(fastify, serverId)).find((e) => e.id === emojiId) })
    },
  })

  // DELETE /api/servers/:serverId/emoji/:emojiId — messages show it as :name: from then on.
  fastify.delete('/:emojiId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_EMOJI)],
    async handler(request, reply) {
      const { serverId, emojiId } = request.params as { serverId: string; emojiId: string }
      const [gone] = await fastify.db.delete(serverEmoji).where(and(eq(serverEmoji.id, emojiId), eq(serverEmoji.serverId, serverId))).returning({ name: serverEmoji.name, url: serverEmoji.url })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      await deleteImage(fastify, gone.url)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'emoji.remove', details: { name: gone.name } })
      announce(fastify, serverId)
      return reply.status(204).send()
    },
  })
}

export default emojiRoutes
