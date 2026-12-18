import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { CleanupRunSchema, CleanupSchema, InstancePermissions, SocketEvents, StorageThresholdsSchema, type CleanupInput, issueWords, tk } from '@slandr/shared'
import { instanceSettings } from '../../db/index.js'
import { confirmedRecently, requireCreator, requireInstancePermission, requirePerson } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { audit } from '../../lib/audit.js'
import { forgetRoom } from '../../lib/storage.js'
import { createJob, laneFree, readJob, runJob } from '../../lib/jobs.js'
import { measureStorage, storageView } from '../../lib/storageUsage.js'
import { previewCleanup, runCleanup } from '../../lib/storageCleanup.js'
import { BucketNotOurs, bucketOwner, claimByCreator, ownerRefusal } from '../../lib/bucketOwner.js'
import { errorWords, type Refusal } from '../../lib/i18n.js'
import { STORAGE_ROOM } from '../../socket/handlers/presence.js'

// A run is refused when there's more to remove now than its preview said, by more than this: preview again first
const DRIFT = 1.05
const drifted = (fresh: { count: number; bytes: number }, expect: { count: number; bytes: number }) =>
  fresh.count > Math.floor(expect.count * DRIFT) || fresh.bytes > Math.floor(expect.bytes * DRIFT)
const PREVIEW_CHANGED = tk('There’s more to remove than the preview said. Look at the new numbers first.')

// ------------------------------------------------------------------
// /api/instance/storage — Instance admin → Storage (0.9.18), for whoever
// holds Manage storage: what fills the disk (lib/storageUsage.ts), measuring
// what has no size on record, the thresholds where Admins are told and
// uploads stop, and cleaning up (lib/storageCleanup.ts): a preview first,
// then a run in the storage lane (one at a time, stoppable: POST
// /api/instance/jobs/:id/stop), each run in the audit log. The audit log
// itself is cleaned by the Creator alone. Nothing here removes messages.
// Files are removed only from this instance's own storage (lib/bucketOwner.ts):
// elsewhere, every cleanup but the audit log's is 409 BUCKET_NOT_OURS, until
// the Creator says it is (POST /claim).
// ------------------------------------------------------------------
const instanceStorageRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireInstancePermission(InstancePermissions.MANAGE_STORAGE), requirePerson]
  const creator = (request: FastifyRequest) => !!request.user!.instance.isCreator && !request.user!.instance.passwordFirst
  const parse = (body: unknown) => CleanupSchema.safeParse(body ?? {})
  // Removing files from storage that isn't this instance's (0.9.18): 409 BUCKET_NOT_OURS, with why
  const bucketRefused = (request: FastifyRequest, why: Refusal) => ({ error: request.t('Conflict'), code: 'BUCKET_NOT_OURS', message: errorWords(why, request.t) })
  const auditRefused = (request: FastifyRequest) => ({ error: request.t('Forbidden'), code: 'CREATOR_ONLY', message: request.t('Only the Creator can clean the audit log, so nobody can wipe their own trail.') })

  // GET /api/instance/storage → StorageView
  fastify.get('/', { preHandler: [...manage, rateLimit('storageRead')] }, async (request, reply) => {
    return reply.send(await storageView(fastify, request.user!.instance))
  })

  // ----------------------------------------------------------------
  // POST /api/instance/storage/claim → { bucketOwner }
  // "This storage is this instance's": the Creator's, having confirmed it's
  // them, when the storage has no mark, another instance's, or this one's at
  // another address (lib/bucketOwner.ts). Written whatever the mark said, in
  // the audit log; 409 while the storage can't be read.
  // ----------------------------------------------------------------
  fastify.post('/claim', { preHandler: [requireCreator, confirmedRecently, rateLimit('storageClaim')] }, async (request, reply) => {
    const after = await claimByCreator(fastify, request.user!.id)
    if (after === 'unreadable') return reply.status(409).send({ error: request.t('Conflict'), code: 'BUCKET_UNREADABLE', message: request.t('Whose storage this is can’t be read right now, so nothing was written. Try again once the storage answers.') })
    if (after === 'unwritable') return reply.status(503).send({ error: request.t('Service Unavailable'), code: 'BUCKET_UNWRITABLE', message: request.t('The storage refused the write, so nothing changed. Check that Slandr can write to it, then try again.') })
    forgetRoom()
    fastify.io.to(STORAGE_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
    return reply.send({ bucketOwner: after })
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/storage/thresholds { warnPercent, warnGb, floorGb }
  // When Admins are told the disk is low, and where uploads stop. The room is
  // measured again at once (it's kept 30 seconds), and Home's cards hear it.
  // ----------------------------------------------------------------
  fastify.put('/thresholds', { preHandler: manage }, async (request, reply) => {
    const parsed = StorageThresholdsSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Check the numbers.') })
    const t = parsed.data
    const [before] = await fastify.db.select({ warnPercent: instanceSettings.storageWarnPercent, warnGb: instanceSettings.storageWarnGb, floorGb: instanceSettings.storageFloorGb })
      .from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
    await fastify.db.update(instanceSettings).set({ storageWarnPercent: t.warnPercent, storageWarnGb: t.warnGb, storageFloorGb: t.floorGb, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
    forgetRoom()
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'storage.thresholds', details: { ...t, before } })
    fastify.io.to(STORAGE_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
    return reply.send({ thresholds: t })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/storage/measure → 202 { job }
  // Walk the files for what has no size on record (avatars, emoji, previews,
  // orphans). 409 while anything else runs in the storage lane.
  // ----------------------------------------------------------------
  fastify.post('/measure', { preHandler: [...manage, rateLimit('storageCleanup')] }, async (request, reply) => {
    const job = await createJob(fastify, { lane: 'storage', kind: 'measure', requestedBy: request.user!.id })
    void runJob(fastify, job.id, (ctx) => measureStorage(fastify, ctx))
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/storage/cleanup/preview { what, olderThan?, serverIds? }
  // → { count, bytes, held, heldIn }: what a run would remove now, and what a
  // legal hold or a retention guard keeps. Changes nothing.
  // ----------------------------------------------------------------
  fastify.post('/cleanup/preview', { preHandler: [...manage, rateLimit('storageCleanup')] }, async (request, reply) => {
    const parsed = parse(request.body)
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Say what to clean up.') })
    if (parsed.data.what === 'audit' && !creator(request)) return reply.status(403).send(auditRefused(request))
    if (parsed.data.what !== 'audit') {
      const why = ownerRefusal(await bucketOwner(fastify))
      if (why) return reply.status(409).send(bucketRefused(request, why))
    }
    try {
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await previewCleanup(fastify, parsed.data, request.user!.id))
    } catch (err) {
      if (err instanceof BucketNotOurs) return reply.status(409).send(bucketRefused(request, err))
      throw err
    }
  })

  // ----------------------------------------------------------------
  // POST /api/instance/storage/cleanup { what, olderThan?, serverIds?, expect: { count, bytes } } → 202 { job }
  // The run, as previewed: refused while anything else runs in the storage
  // lane (409 LANE_BUSY, with that job), and when there's more than 5% more to
  // remove now (409 PREVIEW_CHANGED, with the fresh preview; for files
  // nothing refers to, the job itself ends failed, removing nothing).
  // ----------------------------------------------------------------
  fastify.post('/cleanup', { preHandler: [...manage, rateLimit('storageCleanup')] }, async (request, reply) => {
    const run = CleanupRunSchema.safeParse(request.body ?? {})
    const parsed = parse(run.success ? { what: run.data.what, olderThan: run.data.olderThan, serverIds: run.data.serverIds } : request.body)
    if (!run.success || !parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.success ? (run.error?.issues[0] && issueWords(run.error.issues[0], request.t)) : (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t))) ?? request.t('Preview it first.') })
    const input: CleanupInput = parsed.data
    if (input.what === 'audit' && !creator(request)) return reply.status(403).send(auditRefused(request))
    const { expect } = run.data
    // Files go only from this instance's own storage (lib/bucketOwner.ts; the run asks again itself): the audit log alone
    // is cleaned whatever the storage says
    if (input.what !== 'audit') {
      const why = ownerRefusal(await bucketOwner(fastify))
      if (why) return reply.status(409).send(bucketRefused(request, why))
    }
    // The lane first: a fresh preview is slow work to do only to be told to wait
    await laneFree(fastify, 'storage')
    // Files nothing refers to are found by walking every file, which can outlast a proxy's patience: that run looks
    // again itself, first thing, and ends failed (removing nothing) when there's more now
    let total = expect
    if (input.what !== 'orphans') {
      const fresh = await previewCleanup(fastify, input, request.user!.id)
      if (drifted(fresh, expect)) {
        return reply.status(409).send({ error: request.t('Conflict'), code: 'PREVIEW_CHANGED', message: request.t(PREVIEW_CHANGED), preview: fresh })
      }
      total = { count: fresh.count, bytes: fresh.bytes }
    }
    const job = await createJob(fastify, { lane: 'storage', kind: 'cleanup', requestedBy: request.user!.id, payload: { ...input, expect } })
    void runJob(fastify, job.id, async (ctx) => {
      if (input.what === 'orphans') {
        const fresh = await previewCleanup(fastify, input, request.user!.id)
        if (drifted(fresh, expect)) throw new Error(PREVIEW_CHANGED)
        total = { count: fresh.count, bytes: fresh.bytes }
      }
      return runCleanup(fastify, ctx, input, total)
    })
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })
}

export default instanceStorageRoutes
