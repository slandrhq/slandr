import type { FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { PROBLEM_REPORT_DAYS } from '@slandr/shared'
import { audit } from './audit.js'
import { sweepBanReviews } from './banReview.js'
import { allowedToDelete } from './deletions.js'
import type { DeletionKind } from './events.js'
import { problemReportsChanged } from './problemReports.js'
import { removeReportFiles, reportsChanged } from './reports.js'
import { getStorage } from './storage.js'
import { textArray } from './storageRefs.js'
import { sweepVideoQueue } from './videoQueue.js'

/**
 * How long the instance keeps what it doesn't need for good (0.9.19, part ten: the periods slandr.app's privacy policy
 * promises), swept once a day:
 *  - a report, a year after it was closed (handled), with the picture it kept of the person reported; an open one stays
 *    however old, so a moderator's backlog is never emptied by itself (decided 2026-10-26);
 *  - a held message's record (posted, turned down, deleted or dropped, its words included), a year after it was settled;
 *  - the audit log, the instance's and every server's, two years after each entry;
 *  - an invite, 90 days after it expired (by its index on expires_at, migration 0131);
 *  - a sign-in, as soon as it has run out (the same), with its network address and browser (Better Auth deletes one only when its
 *    device comes back with it);
 *  - a problem report (0.9.19, part eleven), 30 days after it was sent (a call report goes by its own hourly sweep,
 *    lib/callReports.ts);
 *  - a video's original left in the queue's folder with no job (0.9.19, part twelve), at once, with any attachment left
 *    preparing with no job (failed), and finished video jobs' records a week after they ended (lib/videoQueue.ts);
 *  - a ban for good nobody reviewed within 30 days of its yearly review (0.9.21, lib/banReview.ts): what a living
 *    account's ban keeps to spot a new account of theirs, and a deleted account's kept ban entirely, each in the
 *    audit log as the instance's own doing;
 *  - a link's preview nobody has had fetched in 30 days (0.10.0, S26), with its picture: a preview still asked for is
 *    fetched again every 7 days, so this is one nobody asked for in at least 23; the next look fetches it again;
 *  - an instance job's record (0.10.0, F7, W11-11: a backup, a cleanup, an update, an erasure, with who asked, what it
 *    was given and its log), 90 days after it ended, but never the newest of its lane and kind (Health and Instance
 *    admin read the last one's result), nor the newest done one (fix round 1: Backups reads the last good backup and
 *    whether its offsite key was confirmed from it, lib/backups.ts);
 *  - a request for a password reset link an Admin handled or dismissed (the same), 30 days after;
 *  - a sign-in link or code (confirming an address, resetting a password, a magic link, a device trusted for two-factor:
 *    Better Auth's verification rows; the same), a day after it ran out (a day, so a link opened just late still says
 *    it ran out rather than that it's unknown).
 * What a module's guard holds (a legal hold) stays: reports, held records and audit entries are asked about one by one,
 * with their server and channel (lib/deletions.ts). Each kind goes in batches; the counts are logged, and one audit
 * entry says what went of reports, held records and the audit log (records about people), never one per row.
 *
 * Once a day: the hourly timer runs it when the day's mark in Redis has lapsed, and an advisory lock on its own
 * connection keeps two server processes from sweeping at once. A server's own rows go sooner, with the server.
 */
export const RETENTION = { reports: '1 year', held: '1 year', audit: '2 years', invites: '90 days', problemReports: `${PROBLEM_REPORT_DAYS} days`, previews: '30 days', jobs: '90 days', resetRequests: '30 days', verifications: '1 day' } as const

const BATCH = 500
// A Postgres advisory lock's key: "retention" as an int4 (any constant no other lock uses)
const LOCK = 0x7265_7465
// The day's mark: set when a sweep starts, for 23 hours, so the next hourly tick a day later sweeps again
const DAY_MARK = 'slandr:retention:swept'
const DAY_SECONDS = 23 * 60 * 60

export interface RetentionCounts { reports: number; held: number; audit: number; invites: number; sessions: number; problemReports: number; videoOriginals: number; videosStuck: number; videoRecords: number; videosStranded: number; banSignalsDropped: number; bansEnded: number; previews: number; jobs: number; resetRequests: number; verifications: number; kept: number }

type Row = { id: string; server_id: string | null; channel_id: string | null }

/** The rows of one batch that may go, a guard asked about each with its server and channel. */
async function mayGo(rows: Row[], kind: DeletionKind) {
  const groups = new Map<string, Row[]>()
  for (const r of rows) groups.set(`${r.server_id ?? ''}:${r.channel_id ?? ''}`, [...(groups.get(`${r.server_id ?? ''}:${r.channel_id ?? ''}`) ?? []), r])
  const allowed: Row[] = []
  for (const part of groups.values()) {
    allowed.push(...await allowedToDelete(part, { kind, actorId: null, reason: 'swept', serverId: part[0]!.server_id, channelId: part[0]!.channel_id }))
  }
  return allowed
}

/**
 * One kind, a batch at a time: `find` the next batch past the last id (ordered by id), the guards asked, `remove` what
 * may go. Returns how many went and how many a guard kept.
 */
async function sweepKind(find: (after: string | null) => Promise<Row[]>, kind: DeletionKind, remove: (ids: string[]) => Promise<number>) {
  let gone = 0, kept = 0
  let after: string | null = null
  for (;;) {
    const rows = await find(after)
    if (!rows.length) break
    after = rows[rows.length - 1]!.id
    const allowed = await mayGo(rows, kind)
    kept += rows.length - allowed.length
    if (allowed.length) gone += await remove(allowed.map((r) => r.id))
    if (rows.length < BATCH) break
  }
  return { gone, kept }
}

const after = (id: string | null, column = sql`id`) => (id ? sql`and ${column} > ${id}::uuid` : sql``)

/** The sweep itself, under the advisory lock (null when another process holds it). Exported for the tests. */
export async function runRetention(fastify: Pick<FastifyInstance, 'db' | 'log'> & { io?: FastifyInstance['io'] }): Promise<RetentionCounts | null> {
  const client = await fastify.db.$client.connect()
  try {
    const [{ locked }] = (await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [LOCK])).rows
    if (!locked) return null
    try {
      return await sweep(fastify)
    } finally {
      await client.query('select pg_advisory_unlock($1)', [LOCK]).catch(() => {})
    }
  } finally {
    client.release()
  }
}

async function sweep(fastify: Pick<FastifyInstance, 'db' | 'log'> & { io?: FastifyInstance['io'] }): Promise<RetentionCounts> {
  const db = fastify.db
  const rows = async (q: ReturnType<typeof sql>) => (await db.execute<Row>(q)).rows
  const count = async (q: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(q)).rows.length

  // Reports: a year after they were closed, with the pictures they kept (an open one stays, however old)
  const touched = new Set<string>()
  const reports = await sweepKind((id) => rows(sql`
    select r.id, r.server_id, r.channel_id from reports r
    where r.status <> 'open' and coalesce(r.handled_at, r.created_at) < now() - ${RETENTION.reports}::interval ${after(id, sql`r.id`)}
    order by r.id limit ${BATCH}`), 'report', async (ids) => {
    const gone = (await db.execute<{ id: string; scope: string; server_id: string | null }>(sql`delete from reports where id = any(${textArray(ids)}::uuid[]) and status <> 'open' returning id, scope, server_id`)).rows
    await removeReportFiles(fastify as FastifyInstance, gone.map((r) => r.id))
    for (const r of gone) touched.add(`${r.scope}:${r.server_id ?? ''}`)
    return gone.length
  })
  if (fastify.io) for (const t of touched) { const [scope, serverId] = t.split(':'); reportsChanged(fastify as FastifyInstance, scope as 'server' | 'instance', serverId || null) }

  // Held messages' records: a year after they were settled (a waiting one is dropped after three days, lib/held.ts)
  const held = await sweepKind((id) => rows(sql`
    select id, server_id, channel_id from held_messages
    where status <> 'waiting' and coalesce(handled_at, created_at) < now() - ${RETENTION.held}::interval ${after(id)}
    order by id limit ${BATCH}`), 'held',
  (ids) => count(sql`delete from held_messages where id = any(${textArray(ids)}::uuid[]) and status <> 'waiting' returning id`))

  // The audit log: two years, the instance's and every server's entries
  const auditLog = await sweepKind((id) => rows(sql`
    select id, server_id, null::uuid as channel_id from audit_log
    where created_at < now() - ${RETENTION.audit}::interval ${after(id)}
    order by id limit ${BATCH}`), 'audit',
  (ids) => count(sql`delete from audit_log where id = any(${textArray(ids)}::uuid[]) returning id`))

  // Invites 90 days after they expired, and sign-ins that have run out: nothing a hold is about
  let invites = 0
  for (;;) {
    const n = await count(sql`delete from invites where id in (select id from invites where expires_at < now() - ${RETENTION.invites}::interval limit ${BATCH}) returning id`)
    invites += n
    if (n < BATCH) break
  }
  let sessions = 0
  for (;;) {
    const n = await count(sql`delete from session where id in (select id from session where expires_at < now() limit ${BATCH}) returning id`)
    sessions += n
    if (n < BATCH) break
  }

  // Problem reports 30 days after they were sent: the person's own, about nothing a hold is about
  let problems = 0
  for (;;) {
    const n = await count(sql`delete from problem_reports where id in (select id from problem_reports where created_at < now() - ${RETENTION.problemReports}::interval limit ${BATCH}) returning id`)
    problems += n
    if (n < BATCH) break
  }
  if (problems && fastify.io) problemReportsChanged(fastify as FastifyInstance)

  // Link previews nobody had fetched in 30 days (0.10.0, S26), and their pictures: nothing about people, so no audit
  // entry. A picture goes only while no row names it (a fetch that kept it again since keeps it)
  let previews = 0
  for (;;) {
    const gone = (await db.execute<{ key: string | null }>(sql`delete from link_previews where url in (select url from link_previews where fetched_at < now() - ${RETENTION.previews}::interval limit ${BATCH}) and fetched_at < now() - ${RETENTION.previews}::interval returning thumbnail_key as key`)).rows
    previews += gone.length
    const keys = [...new Set(gone.map((r) => r.key).filter((k): k is string => !!k))]
    if (keys.length) {
      const named = new Set((await db.execute<{ key: string }>(sql`select thumbnail_key as key from link_previews where thumbnail_key = any(${textArray(keys)})`)).rows.map((r) => r.key))
      for (const key of keys) if (!named.has(key)) await getStorage().remove(key).catch((err) => fastify.log.warn({ err, key }, 'retention: could not remove a link preview’s picture'))
    }
    if (gone.length < BATCH) break
  }

  // The instance's jobs' records, reset requests an Admin settled, and sign-in links and codes that ran out (0.10.0, F7,
  // W11-11): nothing a hold is about. A job goes 90 days after it ended unless it's the newest of its lane and kind, or its newest done one
  const repeat = async (q: ReturnType<typeof sql>) => {
    let n = 0
    for (;;) {
      const some = await count(q)
      n += some
      if (some < BATCH) return n
    }
  }
  const jobs = await repeat(sql`delete from instance_jobs where id in (select j.id from instance_jobs j
    where j.status not in ('queued', 'running') and coalesce(j.finished_at, j.created_at) < now() - ${RETENTION.jobs}::interval
    and exists (select 1 from instance_jobs newer where newer.lane = j.lane and newer.kind = j.kind and newer.created_at > j.created_at)
    and (j.status <> 'done' or exists (select 1 from instance_jobs newer where newer.lane = j.lane and newer.kind = j.kind and newer.status = 'done' and newer.created_at > j.created_at))
    limit ${BATCH}) returning id`)
  const resetRequests = await repeat(sql`delete from password_reset_requests where id in (select id from password_reset_requests
    where status <> 'open' and coalesce(handled_at, created_at) < now() - ${RETENTION.resetRequests}::interval limit ${BATCH}) returning id`)
  const verifications = await repeat(sql`delete from verification where id in (select id from verification
    where expires_at < now() - ${RETENTION.verifications}::interval limit ${BATCH}) returning id`)

  // Videos waiting their turn (0.9.19, part twelve): originals no job names, attachments left preparing with no job,
  // and finished jobs' records past their week
  const videos = await sweepVideoQueue(db, fastify.log)

  // Bans for good nobody reviewed in time (0.9.21): each written in the audit log by itself
  const bans = await sweepBanReviews(fastify)

  const counts = { reports: reports.gone, held: held.gone, audit: auditLog.gone, invites, sessions, problemReports: problems, videoOriginals: videos.originals, videosStuck: videos.stuck, videoRecords: videos.records, videosStranded: videos.stranded, banSignalsDropped: bans.signalsDropped, bansEnded: bans.ended, previews, jobs, resetRequests, verifications, kept: reports.kept + held.kept + auditLog.kept }
  fastify.log.info(counts, 'retention: removed what had passed its time')
  if (counts.reports || counts.held || counts.audit) {
    await audit(db, { actorId: null, category: 'access', action: 'instance.retention', details: { reports: counts.reports, held: counts.held, audit: counts.audit, ...(counts.kept && { kept: counts.kept }) } })
      .catch((err) => fastify.log.error({ err }, 'could not write the retention sweep to the audit log'))
  }
  return counts
}

/** The hourly tick (app.ts): sweeps when the day's mark has lapsed. */
export async function sweepRetention(fastify: FastifyInstance) {
  if ((await fastify.redis.set(DAY_MARK, new Date().toISOString(), 'EX', DAY_SECONDS, 'NX')) !== 'OK') return
  let counts: RetentionCounts | null
  try {
    counts = await runRetention(fastify)
  } catch (err) {
    // Tried again at the next tick, not a day later
    await fastify.redis.del(DAY_MARK).catch(() => {})
    throw err
  }
  // Another process held the lock: it's sweeping, and the mark stands for both
  if (counts === null) fastify.log.debug('retention: another process is sweeping')
}
