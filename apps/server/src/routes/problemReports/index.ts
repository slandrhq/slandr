import type { FastifyPluginAsync } from 'fastify'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  CreateProblemReportSchema, InstancePermissions, PROBLEM_PAGE_KINDS, PROBLEM_REPORTS_PER_HOUR, ProblemDetailsSchema, ProblemTrailSchema,
  type ProblemDetails, type ProblemReportView, type ProblemTrail,
  issueWords,
} from '@slandr/shared'
import { problemReports, user } from '../../db/index.js'
import { requireAuth, requireInstancePermission, requirePerson } from '../../middleware/requireAuth.js'
import { withinLimit } from '../../lib/rateLimit.js'
import { audit } from '../../lib/audit.js'
import { problemReportsChanged, roundTrail, scrubDetails, unreadProblemReports } from '../../lib/problemReports.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ReadSchema = z.object({ before: z.string().datetime() }).strict()

/** Kept details as the page shows them; ones that no longer read (a change of shape) show what they can. */
function detailsOf(raw: unknown): ProblemDetails {
  const parsed = ProblemDetailsSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  const d = (raw ?? {}) as Partial<ProblemDetails>
  return {
    version: String(d.version ?? ''), client: String(d.client ?? ''), screen: { width: 0, height: 0, scale: 0 }, theme: String(d.theme ?? ''),
    route: String(d.route ?? ''), page: PROBLEM_PAGE_KINDS.includes(d.page as never) ? d.page! : 'other', errors: [],
  }
}
const trailOf = (raw: unknown): ProblemTrail => {
  const parsed = ProblemTrailSchema.safeParse(raw)
  return parsed.success ? parsed.data : []
}

// ------------------------------------------------------------------
// Report a problem (0.9.19, part eleven), beside Report a call problem
// (routes/callReports). Mounted at the root (the paths are whole). Anyone
// signed in sends the instance's Admins their own words, a few technical
// details and their last actions as kinds; Instance admin → Problem reports
// (Manage access, as call reports) reads them, newest first, and deletes them
// (audited). Kept 30 days (lib/retention.ts, the daily sweep), in the person's
// data download, gone with their account.
// ------------------------------------------------------------------
const problemReportRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/problem-reports  { words, details, trail }
  // Ten an hour per person, always (each one lands in front of the Admins).
  // The shape is checked strictly, so nothing else rides along; the details
  // are scrubbed again here (lib/problemReports.ts's scrubDetails).
  // ----------------------------------------------------------------
  fastify.post('/api/problem-reports', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const parsed = CreateProblemReportSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      if (!(await withinLimit(fastify, `problem-report:${me}`, PROBLEM_REPORTS_PER_HOUR, 3600))) {
        return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('That’s a lot of problem reports for one hour. The Admins have the ones you sent; try again later.') })
      }
      const { words, details, trail } = parsed.data
      const [row] = await fastify.db.insert(problemReports).values({ userId: me, words, details: scrubDetails(details), trail: roundTrail(trail) })
        .returning({ id: problemReports.id })
      problemReportsChanged(fastify)
      return reply.status(201).send({ id: row.id })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/problem-reports (Manage access)
  // The latest 200, newest first, and how many no Admin has opened yet.
  // ?only=unread: the count alone (the number beside Problem reports).
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { only?: string } }>('/api/instance/problem-reports', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      if (request.query.only === 'unread') return reply.send({ unread: await unreadProblemReports(fastify.db) })
      const rows = await fastify.db
        .select({ r: problemReports, name: user.name })
        .from(problemReports).innerJoin(user, eq(user.id, problemReports.userId))
        .orderBy(desc(problemReports.createdAt), desc(problemReports.id)).limit(200)
      const reports: ProblemReportView[] = rows.map(({ r, name }) => ({
        id: r.id, createdAt: r.createdAt.toISOString(), readAt: r.readAt?.toISOString() ?? null,
        from: { id: r.userId, name }, words: r.words, details: detailsOf(r.details), trail: trailOf(r.trail),
      }))
      return reply.send({ reports, unread: await unreadProblemReports(fastify.db) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/problem-reports/read  { before } (Manage access)
  // The page was opened with these on it: every unread report sent up to
  // `before` (the newest it listed) is read, for every Admin.
  // ----------------------------------------------------------------
  fastify.post('/api/instance/problem-reports/read', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const parsed = ReadSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const read = await fastify.db.update(problemReports).set({ readAt: new Date() })
        // To the millisecond, as the page was told the time
        .where(and(isNull(problemReports.readAt), sql`date_trunc('milliseconds', ${problemReports.createdAt}) <= ${parsed.data.before}`))
        .returning({ id: problemReports.id })
      if (read.length) problemReportsChanged(fastify)
      return reply.send({ read: read.length, unread: await unreadProblemReports(fastify.db) })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/problem-reports/:reportId (Manage access), audited
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { reportId: string } }>('/api/instance/problem-reports/:reportId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const { reportId } = request.params
      if (!UUID_RE.test(reportId)) return reply.status(404).send({ error: request.t('Not found') })
      const [gone] = await fastify.db.delete(problemReports).where(eq(problemReports.id, reportId))
        .returning({ userId: problemReports.userId, createdAt: problemReports.createdAt })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      const [from] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, gone.userId)).limit(1)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'problem-report.delete', targetUserId: gone.userId,
        details: { name: from?.name ?? null, sentAt: gone.createdAt.toISOString() },
      })
      problemReportsChanged(fastify)
      return reply.status(204).send()
    },
  })
}

export default problemReportRoutes
