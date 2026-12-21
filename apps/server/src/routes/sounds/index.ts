import type { FastifyPluginAsync } from 'fastify'
import { and, asc, count, eq } from 'drizzle-orm'
import { Permissions, SOUND_MAX_BYTES, SocketEvents, SoundNameSchema, type ServerSound, issueWords } from '@slandr/shared'
import { serverSounds, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { nameRefusal } from '../../lib/safety.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { auditServer } from '../../lib/audit.js'
import { limits } from '../../lib/entitlements.js'
import { holdsNul } from '../../lib/longLists.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { SoundError, deleteSound, soundInfo, storeSound } from '../../lib/sounds.js'
import { serverRoom } from '../../socket/handlers/presence.js'
import { errorWords } from '../../lib/i18n.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Params = { serverId: string }

// ------------------------------------------------------------------
// A server's soundboard sounds (0.9.11). Mounted at
// /api/servers/:serverId/sounds. Every member sees them (the soundboard
// lists them); Manage emoji adds, renames and removes them, up to the
// server's limit. Playing one is the call's business (routes/voice).
// ------------------------------------------------------------------
const soundRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_EMOJI)]
  // Everyone's soundboard here reads the list again (the emoji event, marked as sounds).
  const announce = (serverId: string) => fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EMOJI_CHANGED, { serverId, sounds: true })
  const limitOf = async (serverId: string) => (await limits(fastify.db, ['server.sounds'], { serverId }))['server.sounds']
  const listed = async (serverId: string): Promise<ServerSound[]> => (await fastify.db
    .select({ id: serverSounds.id, name: serverSounds.name, url: serverSounds.url, durationMs: serverSounds.durationMs, bytes: serverSounds.bytes, makerId: user.id, makerName: user.name })
    .from(serverSounds).leftJoin(user, eq(user.id, serverSounds.createdBy)).where(eq(serverSounds.serverId, serverId)).orderBy(asc(serverSounds.createdAt)))
    .map(({ makerId, makerName, ...s }) => ({ ...s, createdBy: makerId ? { id: makerId, name: makerName ?? '' } : null }))

  fastify.get<{ Params: Params }>('/', { preHandler: [requireAuth, requireMember] }, async (request, reply) => {
    const { serverId } = request.params
    return reply.send({ sounds: await listed(serverId), limit: await limitOf(serverId) })
  })

  // POST / (multipart: "file", and "name")
  fastify.post<{ Params: Params }>('/', { preHandler: [...manage, rateLimit('upload'), requireRoom] }, async (request, reply) => {
    const { serverId } = request.params
    const [{ n }] = await fastify.db.select({ n: count() }).from(serverSounds).where(eq(serverSounds.serverId, serverId))
    const limit = await limitOf(serverId)
    if (n >= limit) return reply.status(409).send({ error: request.t('Full'), code: 'SOUNDS_FULL', message: request.t('This server has all {{count}} sounds it can keep. Delete one to add another.', { count: limit, defaultValue_one: 'This server has {{count}} sound, all it can keep. Delete it to add another.' }) })
    let file
    try { file = await request.file({ limits: { fileSize: SOUND_MAX_BYTES, files: 1, fields: 2 } }) } catch { return reply.status(400).send({ error: request.t('Send the sound as multipart form data') }) }
    if (!file) return reply.status(400).send({ error: request.t('No file') })
    const data = await file.toBuffer().catch(() => null)
    if (!data || file.file.truncated) return reply.status(413).send({ error: request.t('Too large'), message: request.t('That file is over 1 MB. A sound is 1 MB at most.') })
    const given = (file.fields.name as { value?: unknown } | undefined)?.value
    // A NUL in the form's name or the file's: refused as a body's is (app.ts, which sees no form)
    if (holdsNul([given, file.filename])) return reply.status(400).send({ error: request.t('Validation failed') })
    const name = SoundNameSchema.safeParse(typeof given === 'string' && given.trim() ? given : file.filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').slice(0, 24))
    if (!name.success) return reply.status(400).send({ error: request.t('Validation failed'), message: issueWords(name.error.issues[0], request.t) })
    const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [name.data], what: 'name', t: request.t })
    if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
    let info
    try { info = soundInfo(data) } catch (err) {
      if (err instanceof SoundError) return reply.status(400).send({ error: request.t('Bad sound'), code: 'BAD_SOUND', message: errorWords(err, request.t) })
      throw err
    }
    const url = await storeSound(fastify, serverId, info)
    const [row] = await fastify.db.insert(serverSounds).values({ serverId, name: name.data, url, durationMs: info.durationMs, bytes: info.bytes.length, createdBy: request.user!.id }).returning()
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'sound.add', details: { sound: row.name } })
    announce(serverId)
    return reply.status(201).send({ sound: { id: row.id, name: row.name, url: row.url, durationMs: row.durationMs, bytes: row.bytes, createdBy: { id: request.user!.id, name: request.user!.name } } })
  })

  fastify.patch<{ Params: Params & { soundId: string } }>('/:soundId', { preHandler: manage }, async (request, reply) => {
    const { serverId, soundId } = request.params
    const name = SoundNameSchema.safeParse((request.body as { name?: unknown } | null)?.name)
    if (!name.success) return reply.status(400).send({ error: request.t('Validation failed'), message: issueWords(name.error.issues[0], request.t) })
    const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [name.data], what: 'name', t: request.t })
    if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
    const [row] = UUID.test(soundId) ? await fastify.db.update(serverSounds).set({ name: name.data }).where(and(eq(serverSounds.id, soundId), eq(serverSounds.serverId, serverId))).returning() : []
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    announce(serverId)
    return reply.send({ sound: { id: row.id, name: row.name } })
  })

  fastify.delete<{ Params: Params & { soundId: string } }>('/:soundId', { preHandler: manage }, async (request, reply) => {
    const { serverId, soundId } = request.params
    const [gone] = UUID.test(soundId) ? await fastify.db.delete(serverSounds).where(and(eq(serverSounds.id, soundId), eq(serverSounds.serverId, serverId))).returning() : []
    if (!gone) return reply.status(404).send({ error: request.t('Not found') })
    await deleteSound(fastify, gone.url)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'sound.remove', details: { sound: gone.name } })
    announce(serverId)
    return reply.status(204).send()
  })
}

export default soundRoutes
