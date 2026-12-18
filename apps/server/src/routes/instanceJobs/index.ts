import type { FastifyPluginAsync } from 'fastify'
import { requireInstanceAdmin, requirePerson } from '../../middleware/requireAuth.js'
import { mayReadLane, readJob, reconcileStale, requestStop } from '../../lib/jobs.js'
import { mergeHostJobs } from '../../lib/hostHelper.js'
import { audit } from '../../lib/audit.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ------------------------------------------------------------------
// /api/instance/jobs — the instance's own jobs (0.9.18, lib/jobs.ts), each
// read by whoever may read its lane: the disk's (measuring, cleaning up)
// with Manage storage, backups and the host's by the Creator alone. The
// pages that start them (Storage, Backups, Health) come with their own
// routes; these follow any of them, and stop one.
// ------------------------------------------------------------------
const instanceJobRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/instance/jobs/:id → { job: JobView }
  // A job whose runner went away is marked stopped first (a restart: what it
  // did stays done), so a page never waits on one that can't finish, and the
  // host helper's answers are read (lib/hostHelper.ts). A job of
  // a lane they may not read is refused (403).
  // ----------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/:id', {
    preHandler: [requireInstanceAdmin, requirePerson],
    async handler(request, reply) {
      if (!UUID_RE.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      await reconcileStale(fastify)
      await mergeHostJobs(fastify)
      const found = await readJob(fastify.db, request.params.id)
      if (!found) return reply.status(404).send({ error: request.t('Not found') })
      if (!mayReadLane(request.user!.instance, found.job.lane)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: found.job.lane === 'storage' ? request.t('Reading this takes Manage storage.') : request.t('Only the Creator can read this.') })
      }
      return reply.send({ job: found.view })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/jobs/:id/stop → { job: JobView }
  // Ask a job to stop, for whoever may read its lane: a queued one ends now,
  // a running one at its next look between batches, keeping what it did. 409
  // for one that already ended.
  // ----------------------------------------------------------------
  fastify.post<{ Params: { id: string } }>('/:id/stop', {
    preHandler: [requireInstanceAdmin, requirePerson],
    async handler(request, reply) {
      if (!UUID_RE.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      const found = await readJob(fastify.db, request.params.id)
      if (!found) return reply.status(404).send({ error: request.t('Not found') })
      if (!mayReadLane(request.user!.instance, found.job.lane)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: found.job.lane === 'storage' ? request.t('Stopping this takes Manage storage.') : request.t('Only the Creator can stop this.') })
      }
      const job = await requestStop(fastify, found.job.id)
      if (!job) return reply.status(409).send({ error: request.t('Conflict'), code: 'JOB_ENDED', message: request.t('It already finished.'), job: (await readJob(fastify.db, found.job.id))?.view ?? null })
      // In the audit log (0.10.0 F9, W11-9): which kind of job, never its payload (a backup's can name where copies go)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'job.stop', details: { lane: found.job.lane, kind: found.job.kind, jobId: found.job.id } })
      return reply.send({ job })
    },
  })
}

export default instanceJobRoutes
