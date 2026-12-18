import type { FastifyInstance } from 'fastify'
import { count, isNull, lt } from 'drizzle-orm'
import { CALL_REPORT_DAYS, SocketEvents } from '@slandr/shared'
import { callReports, type getDb } from '../db/index.js'
import { ACCESS_ROOM } from '../socket/handlers/presence.js'

type Db = ReturnType<typeof getDb>

/** Call problems reported that no Admin has opened yet: the count beside Call reports and on Home's Instance health. */
export async function unreadCallReports(db: Db) {
  const [{ n }] = await db.select({ n: count() }).from(callReports).where(isNull(callReports.readAt))
  return n
}

/**
 * Whoever holds Manage access hears that the call reports changed (0.9.16):
 * Call reports' count and page, and Home's Instance health, ask again. No
 * details: each is answered only what its permissions show.
 */
export function callReportsChanged(fastify: FastifyInstance) {
  fastify.io.to(ACCESS_ROOM).emit(SocketEvents.CALL_REPORTS_CHANGED, {})
  fastify.io.to(ACCESS_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
}

/** Hourly: reports older than 30 days are deleted. */
export async function sweepCallReports(fastify: FastifyInstance) {
  const gone = await fastify.db.delete(callReports)
    .where(lt(callReports.createdAt, new Date(Date.now() - CALL_REPORT_DAYS * 24 * 60 * 60 * 1000)))
    .returning({ id: callReports.id })
  if (gone.length) callReportsChanged(fastify)
}
