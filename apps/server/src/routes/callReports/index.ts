import type { FastifyPluginAsync } from 'fastify'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  CALL_REPORTS_PER_HOUR, CallDiagnosticSchema, CreateCallReportSchema, InstancePermissions, Permissions, callReportLine,
  type CallDiagnostic, type CallReportView,
  issueWords,
} from '@slandr/shared'
import { callReports, channels, servers, user } from '../../db/index.js'
import { requireAuth, requireInstancePermission, requirePerson } from '../../middleware/requireAuth.js'
import { can, getChannelAccess } from '../../lib/access.js'
import { withinLimit } from '../../lib/rateLimit.js'
import { audit } from '../../lib/audit.js'
import { callReportsChanged, unreadCallReports } from '../../lib/callReports.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ReadSchema = z.object({ before: z.string().datetime() }).strict()

/** A kept diagnostic as the page shows it; one that no longer reads (a change of shape) shows what it can. */
function diagnosticOf(raw: unknown): CallDiagnostic {
  const parsed = CallDiagnosticSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  const d = (raw ?? {}) as Partial<CallDiagnostic>
  return {
    startedAt: d.startedAt ?? new Date(0).toISOString(), endedAt: d.endedAt ?? null, path: { relayed: null, protocol: null }, minutes: 0,
    rttMs: null, lossDownPct: null, lossUpPct: null, jitterMs: null, codec: null, microphone: null, speakers: null, client: String(d.client ?? ''),
    settings: { mode: 'voiceActivity', noiseGate: false, autoSensitivity: false, noiseSuppression: false, echoCancellation: false }, events: [], others: 0,
  }
}

// ------------------------------------------------------------------
// Report a call problem (0.9.16). Mounted at the root (the paths are whole).
// Anyone who was in a call sends the instance's Admins a diagnostic their
// device gathered, with their own words; Instance admin → Call reports
// (Manage access) reads them, newest first, and deletes them (audited).
// Kept 30 days (lib/callReports.ts, the hourly sweep), and in the person's
// data download.
// ------------------------------------------------------------------
const callReportRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/voice/reports  { channelId, diagnostic, words? }
  // Ten an hour per person, always (each one lands in front of the Admins).
  // The channel is named only while you can see it; the diagnostic's shape
  // is checked strictly, so nothing else rides along.
  // ----------------------------------------------------------------
  fastify.post('/api/voice/reports', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const parsed = CreateCallReportSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      if (!(await withinLimit(fastify, `call-report:${me}`, CALL_REPORTS_PER_HOUR, 3600))) {
        return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('That’s a lot of call reports for one hour. The Admins have the ones you sent; try again later.') })
      }
      const { channelId, diagnostic, words } = parsed.data
      let where: { serverName: string; channelName: string } | null = null
      if (channelId) {
        const access = await getChannelAccess(fastify.db, me, channelId)
        if (access?.channel.serverId && can(access, Permissions.VIEW_CHANNEL)) {
          const [row] = await fastify.db.select({ channelName: channels.name, serverName: servers.name })
            .from(channels).innerJoin(servers, eq(servers.id, channels.serverId)).where(eq(channels.id, channelId)).limit(1)
          if (row) where = row
        }
      }
      const [row] = await fastify.db.insert(callReports).values({
        userId: me, channelId: where ? channelId : null, serverName: where?.serverName ?? null, channelName: where?.channelName ?? null,
        diagnostic, words: words || null,
      }).returning({ id: callReports.id })
      callReportsChanged(fastify)
      return reply.status(201).send({ id: row.id })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/call-reports (Manage access)
  // The latest 200, newest first, each with its line of plain words; and how
  // many no Admin has opened yet. ?only=unread: the count alone (the number
  // beside Call reports on every Instance admin page).
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { only?: string } }>('/api/instance/call-reports', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      if (request.query.only === 'unread') return reply.send({ unread: await unreadCallReports(fastify.db) })
      const rows = await fastify.db
        .select({ r: callReports, name: user.name })
        .from(callReports).innerJoin(user, eq(user.id, callReports.userId))
        .orderBy(desc(callReports.createdAt), desc(callReports.id)).limit(200)
      const reports: CallReportView[] = rows.map(({ r, name }) => {
        const diagnostic = diagnosticOf(r.diagnostic)
        return {
          id: r.id, createdAt: r.createdAt.toISOString(), readAt: r.readAt?.toISOString() ?? null,
          from: { id: r.userId, name },
          where: r.serverName && r.channelName ? { serverName: r.serverName, channelName: r.channelName } : null,
          line: callReportLine(diagnostic), words: r.words, diagnostic,
        }
      })
      return reply.send({ reports, unread: await unreadCallReports(fastify.db) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/call-reports/read  { before } (Manage access)
  // The page was opened with these on it: every unread report sent up to
  // `before` (the newest it listed) is read, for every Admin.
  // ----------------------------------------------------------------
  fastify.post('/api/instance/call-reports/read', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const parsed = ReadSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const read = await fastify.db.update(callReports).set({ readAt: new Date() })
        // To the millisecond, as the page was told the time
        .where(and(isNull(callReports.readAt), sql`date_trunc('milliseconds', ${callReports.createdAt}) <= ${parsed.data.before}`))
        .returning({ id: callReports.id })
      if (read.length) callReportsChanged(fastify)
      return reply.send({ read: read.length, unread: await unreadCallReports(fastify.db) })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/call-reports/:reportId (Manage access), audited
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { reportId: string } }>('/api/instance/call-reports/:reportId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const { reportId } = request.params
      if (!UUID_RE.test(reportId)) return reply.status(404).send({ error: request.t('Not found') })
      const [gone] = await fastify.db.delete(callReports).where(eq(callReports.id, reportId))
        .returning({ userId: callReports.userId, createdAt: callReports.createdAt })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      const [from] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, gone.userId)).limit(1)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'call-report.delete', targetUserId: gone.userId,
        details: { name: from?.name ?? null, sentAt: gone.createdAt.toISOString() },
      })
      callReportsChanged(fastify)
      return reply.status(204).send()
    },
  })
}

export default callReportRoutes
