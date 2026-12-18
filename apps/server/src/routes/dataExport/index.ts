import type { FastifyPluginAsync } from 'fastify'
import { desc, eq } from 'drizzle-orm'
import { dataExports } from '../../db/index.js'
import { requireNotDemo, requirePerson, requireSignedIn } from '../../middleware/requireAuth.js'
import { startExport } from '../../lib/dataExport.js'
import { getStorage, requireRoom } from '../../lib/storage.js'
import { rateLimit } from '../../lib/rateLimit.js'

const DAY = 86_400_000

const view = (e: typeof dataExports.$inferSelect | undefined) => e
  ? { id: e.id, status: e.status, size: e.size, createdAt: e.createdAt, readyAt: e.readyAt, expiresAt: e.expiresAt }
  : null

// ------------------------------------------------------------------
// Download your data (5.17). Mounted at /api/users/me/export.
// ------------------------------------------------------------------
const dataExportRoutes: FastifyPluginAsync = async (fastify) => {
  const latest = async (userId: string) =>
    (await fastify.db.select().from(dataExports).where(eq(dataExports.userId, userId)).orderBy(desc(dataExports.createdAt)).limit(1))[0]

  // GET /api/users/me/export: your latest download, if any.
  fastify.get('/', { preHandler: [requireSignedIn] }, async (request, reply) => {
    return reply.send({ export: view(await latest(request.user!.id)) })
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/export: make one. One a day; not while one is
  // being made (two asked for at once: the database's unique index on
  // the one being made answers the second, 0.10.0 F7, S48).
  // ----------------------------------------------------------------
  fastify.post('/', { preHandler: [requireSignedIn, requirePerson, requireNotDemo, rateLimit('dataExport'), requireRoom] }, async (request, reply) => {
    const beingMade = () => reply.status(409).send({ error: request.t('Conflict'), message: request.t('Your download is being made. It won’t be long.') })
    const last = await latest(request.user!.id)
    if (last?.status === 'making') return beingMade()
    if (last && last.status === 'ready' && Date.now() - last.createdAt.getTime() < DAY) {
      return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('One download a day. The one you made is still ready below.') })
    }
    const made = await startExport(fastify, request.user!.id)
    if (!made) return beingMade()
    return reply.status(202).send({ export: view(made) })
  })

  // GET /api/users/me/export/download: the zip, to you only.
  fastify.get('/download', { preHandler: [requireSignedIn] }, async (request, reply) => {
    const last = await latest(request.user!.id)
    if (!last || last.status !== 'ready' || !last.fileKey || (last.expiresAt && last.expiresAt.getTime() < Date.now())) {
      return reply.status(404).send({ error: request.t('Not found'), message: request.t('There’s no download ready. Make a new one.') })
    }
    const date = last.createdAt.toISOString().slice(0, 10)
    const host = new URL(request.headers.origin ?? `http://${request.headers.host}`).hostname.replace(/[^a-z0-9.-]/gi, '')
    reply.header('Content-Type', 'application/zip')
    reply.header('Content-Disposition', `attachment; filename="${host || 'slandr'}-data-${date}.zip"`)
    if (last.size) reply.header('Content-Length', String(last.size))
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(await getStorage().get(last.fileKey))
  })
}

export default dataExportRoutes
