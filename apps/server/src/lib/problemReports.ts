import type { FastifyInstance } from 'fastify'
import { count, isNull } from 'drizzle-orm'
import { PROBLEM_ERROR_MAX, SocketEvents, problemRoute, scrubProblemLine, toTheMinute, type ProblemDetails, type ProblemTrail } from '@slandr/shared'
import { problemReports, type getDb } from '../db/index.js'
import { ACCESS_ROOM } from '../socket/handlers/presence.js'
import { cleanLine } from './logClean.js'

type Db = ReturnType<typeof getDb>

/** Problems reported that no Admin has opened yet: the count beside Problem reports and on Home's Instance health. */
export async function unreadProblemReports(db: Db) {
  const [{ n }] = await db.select({ n: count() }).from(problemReports).where(isNull(problemReports.readAt))
  return n
}

/**
 * Whoever holds Manage access hears that the problem reports changed (0.9.19, part eleven), as with call reports:
 * Problem reports' count and page, and Home's Instance health, ask again. No details.
 */
export function problemReportsChanged(fastify: Pick<FastifyInstance, 'io'>) {
  fastify.io.to(ACCESS_ROOM).emit(SocketEvents.PROBLEM_REPORTS_CHANGED, {})
  fastify.io.to(ACCESS_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
}

/**
 * The details as they're kept: scrubbed again here, whatever the device did (the server trusts nothing it scrubbed).
 * Every line of words goes through Health's Recent errors' cleaner (tokens, codes in links, query strings, emails,
 * addresses cut to their network, this server's own secrets), and the route loses every segment that isn't one of the
 * app's own words. The device scrubs with the same rules (@slandr/shared's scrubLogLine), so what the person was shown
 * is what's kept; where it wasn't, it's the server's that's kept.
 */
export function scrubDetails(d: ProblemDetails): ProblemDetails {
  const clean = (text: string, max: number) => cleanLine(text).slice(0, max)
  return {
    version: clean(d.version, 40),
    client: clean(d.client, 200),
    screen: d.screen,
    theme: clean(d.theme, 60),
    route: problemRoute(d.route),
    page: d.page,
    // …and an error line's host and long ids (0.9.19, part twelve), as the device did
    errors: d.errors.map((e) => ({ at: e.at, text: scrubProblemLine(clean(e.text, PROBLEM_ERROR_MAX)) })),
    ...(d.curves ? { curves: d.curves } : {}),
    ...(d.keysRefused ? { keysRefused: d.keysRefused } : {}),
  }
}

/** The trail as it's kept: each time to the minute (0.9.19, part twelve). */
export const roundTrail = (trail: ProblemTrail): ProblemTrail => trail.map((t) => ({ ...t, at: toTheMinute(t.at) }))
