import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { InstancePermissions, SocketEvents, tk, hasInstanceAccess, type InstanceAccess, type JobLane, type JobStatus, type JobView } from '@slandr/shared'
import { instanceJobs, user, type InstanceJob, type getDb } from '../db/index.js'
import { isUniqueViolation } from './invites.js'
import { ADMINS_ROOM, CREATOR_ROOM, STORAGE_ROOM } from '../socket/handlers/presence.js'
import { config } from '../config.js'
import { randomUUID } from 'node:crypto'
import { linkKey, signJob } from './seal.js'
import { Refusal } from './i18n.js'

type Db = ReturnType<typeof getDb>
type Runner = InstanceJob['runner']

/**
 * The instance's own jobs (0.9.18): one runner shared by the Storage page
 * (measuring and cleaning the disk), Backups and the host helper, where each
 * job type before it (data downloads, server archives, the webhook queue)
 * kept its own status. A job is a row in instance_jobs, queued in Postgres:
 * the rows are the history the pages list, and they outlive whatever Redis
 * holds (it keeps nothing a restart or an emptied volume can't lose).
 *
 *  - One at a time in each lane (storage, backup, host): the unique index on
 *    the lane while a job is queued or running, so a second asks 409 (LaneBusy).
 *  - Who runs it: the server itself (storage), the backup container, or the
 *    host helper. A runner claims a queued job with FOR UPDATE SKIP LOCKED,
 *    so two can't take the same one.
 *  - While it runs, its runner writes heartbeat_at every 10 seconds and looks
 *    at stop_requested_at between batches. One gone quiet for a minute was cut
 *    off by a restart and is marked stopped: what it did stays done
 *    (reconcileStale, when the server starts, every half minute, and when a
 *    job is read).
 *  - Each change goes to whoever may read the lane, as job:updated: Manage
 *    storage's room for the disk, the Creator's for backups and the host.
 */

/** Its log keeps the newest lines only. */
export const JOB_LINES = 200
const HEARTBEAT_MS = 10_000
// Six heartbeats missed: its runner is gone. Measured by the database's clock alone (now()), as every heartbeat is
// written with it: the server's, the backup container's and the host's clocks needn't agree.
const STALE = sql`now() - interval '60 seconds'`
const RUNNER_OF: Record<JobLane, Runner> = { storage: 'server', backup: 'backup', host: 'host', erasure: 'server' }
export const STOPPED_BY_RESTART = 'Stopped by a restart. What was done before it stays done.'

/** Another job holds the lane (409): the one that does, for the page to show instead. */
export class LaneBusy extends Refusal {
  constructor(readonly job: JobView | null) {
    super(job?.lane === 'storage' ? tk('Something is already being measured or cleaned up. Wait for it to finish.') : tk('Another job is already running. Wait for it to finish.'))
  }
}

/**
 * A job of another lane that this one mustn't run beside (an update and a backup, 0.9.18) is queued or running (409).
 * Each lane's lock is its own unique index, so the two are kept apart by one advisory lock taken around the look and
 * the insert (createJob's `exclusiveWith`).
 */
export class LaneExclusive extends Error {
  constructor(readonly lane: JobLane, readonly job: { id: string; kind: string }) { super(`A ${lane} job is running.`) }
}
// The advisory lock that createJob's `exclusiveWith` takes for the length of its transaction
const EXCLUSIVE_LOCK = 918_010

/** Thrown by a job's work (or ctx.checkStop()) when it was asked to stop: it ends stopped, with what it did so far. */
export class JobStopped extends Error {
  constructor(readonly result: Record<string, unknown> | null = null) { super('Stopped') }
}

/** Who may read (and later act on) a lane: the disk with Manage storage; backups and the host are the Creator's. */
export function mayReadLane(access: InstanceAccess | null | undefined, lane: JobLane) {
  if (lane === 'storage') return hasInstanceAccess(access, InstancePermissions.MANAGE_STORAGE)
  // An account's posts deleted with it (0.9.21, lib/erasure.ts): Manage users, never told whose
  if (lane === 'erasure') return hasInstanceAccess(access, InstancePermissions.MANAGE_USERS)
  return !!access?.isCreator && !access.passwordFirst
}

const roomOf = (lane: JobLane) => (lane === 'storage' ? STORAGE_ROOM : lane === 'erasure' ? ADMINS_ROOM : CREATOR_ROOM)

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** A result as a browser sees it: without anything sealed (a new repository's password, sealed to the request that waits for it). */
const shownResult = (result: Record<string, unknown> | null) => {
  if (!result || !Object.keys(result).some((k) => k.startsWith('sealed'))) return result
  return Object.fromEntries(Object.entries(result).filter(([k]) => !k.startsWith('sealed')))
}

/** A job as a browser sees it (its payload, for its runner only, left out). */
export function jobView(job: InstanceJob, requester: { name: string | null } | null = null): JobView {
  return {
    id: job.id, lane: job.lane, kind: job.kind, status: job.status,
    // An erasure (0.9.21) never says whose: it's asked by nobody, and its payload stays the runner's
    requestedBy: job.requestedBy && requester?.name != null && job.lane !== 'erasure' ? { id: job.requestedBy, name: requester.name } : null,
    progress: job.progress ?? null, result: shownResult(job.result ?? null), error: job.error, lines: job.lines,
    stopRequested: job.stopRequestedAt !== null,
    createdAt: job.createdAt.toISOString(), startedAt: iso(job.startedAt), finishedAt: iso(job.finishedAt),
  }
}

/** One job with who asked for it, or null. */
export async function readJob(db: Db, id: string): Promise<{ job: InstanceJob; view: JobView } | null> {
  const [row] = await db.select({ job: instanceJobs, name: user.name }).from(instanceJobs)
    .leftJoin(user, eq(user.id, instanceJobs.requestedBy)).where(eq(instanceJobs.id, id)).limit(1)
  return row ? { job: row.job, view: jobView(row.job, { name: row.name }) } : null
}

/** Tell whoever may read its lane how a job stands now. */
export async function emitJob(fastify: FastifyInstance, id: string) {
  const found = await readJob(fastify.db, id)
  if (found) fastify.io.to(roomOf(found.job.lane)).emit(SocketEvents.JOB_UPDATED, { job: found.view })
}

const emitQuietly = (fastify: FastifyInstance, id: string) =>
  emitJob(fastify, id).catch((err) => fastify.log.warn({ err, jobId: id }, 'announcing a job failed'))

/**
 * Queue a job in its lane, or throw LaneBusy while another is queued or running there. A job for the backup
 * container or the host helper is announced with NOTIFY instance_jobs (the container LISTENs, and polls besides).
 */
export async function createJob(fastify: FastifyInstance, input: {
  lane: JobLane; kind: string; requestedBy: string | null; payload?: Record<string, unknown>; id?: string
  /** Refuse (LaneExclusive) while a job of that lane (of that kind, if named) is queued or running, decided atomically */
  exclusiveWith?: { lane: JobLane; kind?: string }
}) {
  const runner = RUNNER_OF[input.lane]
  // The backup container takes only jobs signed with the link's key (lib/seal.ts): someone who can write to the
  // database but hasn't deploy/.env can't queue work for it
  const id = input.id ?? randomUUID()
  let payload = input.payload ?? {}
  if (runner === 'backup') {
    // …until it expires, ten minutes on by the database's clock (the one the container compares with), so a finished
    // job put back in the queue by someone who can write to the database isn't run again (the container also
    // remembers the ids it ran)
    const expiry = await fastify.db.execute<{ at: string }>(sql`select (extract(epoch from now()) * 1000 + 600000)::bigint::text as at`)
    payload = { ...payload, expires: Number(expiry.rows[0]!.at) }
  }
  const signed = runner === 'backup' ? { ...payload, sig: signJob(linkKey(config.BETTER_AUTH_SECRET), id, input.kind, payload) } : payload
  let job: InstanceJob
  try {
    const values = { id, lane: input.lane, runner, kind: input.kind, requestedBy: input.requestedBy, payload: signed }
    const ex = input.exclusiveWith
    if (ex) {
      ;[job] = await fastify.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${EXCLUSIVE_LOCK})`)
        const [other] = await tx.select({ id: instanceJobs.id, kind: instanceJobs.kind }).from(instanceJobs)
          .where(and(eq(instanceJobs.lane, ex.lane), ex.kind ? eq(instanceJobs.kind, ex.kind) : undefined, inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
        if (other) throw new LaneExclusive(ex.lane, other)
        return tx.insert(instanceJobs).values(values).returning()
      })
    } else {
      ;[job] = await fastify.db.insert(instanceJobs).values(values).returning()
    }
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    const [busy] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
      .where(and(eq(instanceJobs.lane, input.lane), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
    throw new LaneBusy(busy ? (await readJob(fastify.db, busy.id))?.view ?? null : null)
  }
  if (runner !== 'server') await fastify.db.execute(sql`select pg_notify('instance_jobs', ${job.id})`)
  emitQuietly(fastify, job.id)
  return job
}

/**
 * Throw LaneBusy (409) now if another job holds the lane: for a route with slow work to do before it can queue its
 * own (createJob still decides a race between two that both passed).
 */
export async function laneFree(fastify: FastifyInstance, lane: JobLane) {
  const [busy] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, lane), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  if (busy) throw new LaneBusy((await readJob(fastify.db, busy.id))?.view ?? null)
}

/** Take the oldest queued job for `runner` (or that one job), marking it running; null when there's none to take. */
export async function claimJob(db: Db, runner: Runner, id?: string): Promise<InstanceJob | null> {
  const result = await db.execute<{ id: string }>(sql`
    update ${instanceJobs} set status = 'running', started_at = now(), heartbeat_at = now()
    where id = (
      select id from ${instanceJobs}
      where status = 'queued' and runner = ${runner} ${id ? sql`and id = ${id}` : sql``}
      order by created_at limit 1 for update skip locked
    )
    returning id`)
  const claimed = result.rows[0]?.id
  if (!claimed) return null
  const [job] = await db.select().from(instanceJobs).where(eq(instanceJobs.id, claimed)).limit(1)
  return job ?? null
}

/** How far a job has got, and a line for its log if there's one; also its heartbeat. */
export async function reportProgress(fastify: FastifyInstance, id: string, progress: JobView['progress'] | undefined, line?: string) {
  await fastify.db.update(instanceJobs).set({
    ...(progress !== undefined && { progress }),
    ...(line !== undefined && { lines: sql`(${instanceJobs.lines} || array[${line.slice(0, 500)}]::text[])[greatest(1, cardinality(${instanceJobs.lines}) - ${JOB_LINES - 2}):]` }),
    heartbeatAt: sql`now()`,
  }).where(and(eq(instanceJobs.id, id), eq(instanceJobs.status, 'running')))
}

/** End a job, unless it ended already (stopped by a restart while its runner was away, say). Returns whether it did. */
export async function finishJob(fastify: FastifyInstance, id: string, end: { status: Extract<JobStatus, 'done' | 'failed' | 'stopped'>; result?: Record<string, unknown> | null; error?: string | null }) {
  const ended = await fastify.db.update(instanceJobs).set({
    status: end.status, result: end.result ?? null, error: end.error?.slice(0, 1000) ?? null, finishedAt: sql`now()`, heartbeatAt: sql`now()`,
  }).where(and(eq(instanceJobs.id, id), inArray(instanceJobs.status, ['queued', 'running']))).returning({ id: instanceJobs.id })
  if (ended.length) emitQuietly(fastify, id)
  return ended.length > 0
}

// Stops asked for on this node, so its own jobs hear at once (another node's hear from the column)
const stopping = new Set<string>()

/**
 * Ask a job to stop. A queued one ends at once; a running one at its runner's next look (between batches), keeping
 * what it did. Returns the job as it stands, or null when there's no such job or it already ended.
 */
export async function requestStop(fastify: FastifyInstance, id: string) {
  const [queued] = await fastify.db.update(instanceJobs).set({ status: 'stopped', stopRequestedAt: sql`now()`, finishedAt: sql`now()` })
    .where(and(eq(instanceJobs.id, id), eq(instanceJobs.status, 'queued'))).returning({ id: instanceJobs.id })
  const asked = queued ? [{ ...queued, runner: null }] : await fastify.db.update(instanceJobs).set({ stopRequestedAt: sql`now()` })
    .where(and(eq(instanceJobs.id, id), eq(instanceJobs.status, 'running'), isNull(instanceJobs.stopRequestedAt))).returning({ id: instanceJobs.id, runner: instanceJobs.runner })
  if (!asked.length) return null
  // A running job of the server's hears at once (a queued one has already ended, and another runner reads the column;
  // runJob forgets the id when it ends)
  if (asked[0].runner === 'server') stopping.add(id)
  emitQuietly(fastify, id)
  return (await readJob(fastify.db, id))?.view ?? null
}

/**
 * Whether a job should stop: asked to, or no longer running at all (marked stopped while its heartbeat lagged, so its
 * lane may already be another job's).
 */
export async function stopWasRequested(db: Db, id: string) {
  if (stopping.has(id)) return true
  const [row] = await db.select({ at: instanceJobs.stopRequestedAt, status: instanceJobs.status }).from(instanceJobs).where(eq(instanceJobs.id, id)).limit(1)
  return !row || row.at !== null || row.status !== 'running'
}

/**
 * Jobs whose runner is gone, marked stopped: a running job (the server's or the backup container's) whose heartbeat
 * is a minute old, and one of the server's own still queued after a minute (its process ended before taking it). The
 * host helper's jobs are read from its outbox instead (lib/hostHelper.ts, mergeHostJobs). Returns how many.
 */
export async function reconcileStale(fastify: FastifyInstance) {
  // A backup job still queued is left for five minutes (the container may be starting, or busy with a backup of its
  // own); after that nobody is coming, and it fails saying so, so a container that isn't there doesn't hold the lane
  const unclaimed = await fastify.db.update(instanceJobs).set({ status: 'failed', error: BACKUP_UNCLAIMED, finishedAt: sql`now()` })
    .where(and(eq(instanceJobs.status, 'queued'), eq(instanceJobs.runner, 'backup'), lt(instanceJobs.createdAt, sql`now() - interval '5 minutes'`)))
    .returning({ id: instanceJobs.id })
  for (const { id } of unclaimed) emitQuietly(fastify, id)
  // A bucket's sealed secret never outlives its job (the backup container takes it out as it reads it; a job it never
  // took, or a request that stopped waiting, could leave it)
  await fastify.db.execute(sql`update ${instanceJobs} set payload = payload - 'sealed' where payload ? 'sealed' and status not in ('queued', 'running')`)
  // …nor does a new repository's password sealed to a request that's gone (a server restarted while it waited)
  await fastify.db.execute(sql`update ${instanceJobs} set result = result - 'sealedKey' where result ? 'sealedKey' and finished_at < now() - interval '2 minutes'`)
  const stale = await fastify.db.update(instanceJobs).set({ status: 'stopped', error: STOPPED_BY_RESTART, finishedAt: sql`now()` })
    .where(or(
      and(eq(instanceJobs.status, 'running'), inArray(instanceJobs.runner, ['server', 'backup']), or(lt(instanceJobs.heartbeatAt, STALE), isNull(instanceJobs.heartbeatAt))),
      and(eq(instanceJobs.status, 'queued'), eq(instanceJobs.runner, 'server'), lt(instanceJobs.createdAt, STALE)),
    ))
    .returning({ id: instanceJobs.id })
  for (const { id } of stale) emitQuietly(fastify, id)
  if (stale.length) fastify.log.info(`Marked ${stale.length} job${stale.length === 1 ? '' : 's'} stopped: their runner went away (a restart).`)
  return stale.length + unclaimed.length
}

/**
 * What happens when a job of the backup container's ends, besides telling the Creator's pages (lib/backups.ts adds its
 * own: an email when a copy off the machine met a changed host key). Each runs on every server node that hears it.
 */
export const jobFinished: ((fastify: FastifyInstance, job: InstanceJob) => Promise<void>)[] = []

/**
 * NOTIFY slandr_backup_settings (0.10.0): the backup service found the schedule changed outside Instance admin. Only a
 * nudge: lib/backups.ts reads the row again and checks its signature itself, and the service's word that a signed row
 * is an old one put back (its payload) only with the link's key.
 */
export const backupSettingsNudged: ((fastify: FastifyInstance, word: string) => Promise<unknown>)[] = []

export const BACKUP_UNCLAIMED = 'The backup service didn’t take this up in five minutes: it isn’t running. On the machine, deploy/slandr update starts it (it came with 0.9.18), and deploy/slandr status shows whether it stopped.'

/**
 * The backup container's word (NOTIFY instance_job_updated, with a job's id, after each change it writes), passed on
 * as job:updated to whoever may read the job's lane, and a finished backup to Home's Instance health card. Every
 * server node listens on its own connection and tells its own sockets only (io.local), so each tab hears it once.
 * The connection is made again when it drops (Postgres restarted).
 */
export function relayJobUpdates(fastify: FastifyInstance) {
  let client: pg.Client | null = null
  let closing = false
  const connect = () => {
    if (closing) return
    // (asked whether it's there when idle 10 s, as the pool's are: a LISTEN that only waits would never see its route go dead; db/index.ts)
    const c = new pg.Client({ connectionString: config.DATABASE_URL, keepAlive: true, keepAliveInitialDelayMillis: 10_000 })
    client = c
    const again = (err?: Error) => {
      if (closing || client !== c) return
      if (err) fastify.log.warn({ err }, 'listening for the backup service dropped; again in 5 seconds')
      client = null
      c.end().catch(() => {})
      setTimeout(connect, 5000).unref()
    }
    c.on('error', again)
    c.on('end', () => again())
    c.on('notification', (n) => {
      if (n.channel === 'slandr_backup_settings') {
        for (const hook of backupSettingsNudged) hook(fastify, (n.payload ?? '').slice(0, 200)).catch((err) => fastify.log.warn({ err }, 'checking the backup schedule failed'))
        return
      }
      if (n.channel !== 'instance_job_updated' || !n.payload || !UUID.test(n.payload)) return
      readJob(fastify.db, n.payload).then((found) => {
        if (!found) return
        fastify.io.local.to(roomOf(found.job.lane)).emit(SocketEvents.JOB_UPDATED, { job: found.view })
        if (found.job.lane === 'backup' && !['queued', 'running'].includes(found.job.status)) {
          fastify.io.local.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
          for (const hook of jobFinished) hook(fastify, found.job).catch((err) => fastify.log.warn({ err, jobId: found.job.id }, 'after a backup job failed'))
        }
      }).catch((err) => fastify.log.warn({ err, jobId: n.payload }, 'passing on a job failed'))
    })
    c.connect().then(() => c.query('LISTEN instance_job_updated')).then(() => c.query('LISTEN slandr_backup_settings')).catch(again) // i18n-english: SQL
  }
  connect()
  fastify.addHook('onClose', async () => {
    closing = true
    await client?.end().catch(() => {})
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What a job's work is handed. */
export interface JobContext {
  readonly job: InstanceJob
  /** How far it has got (sent on at most once a second), with a line for its log if there's one */
  progress(progress: JobView['progress'], line?: string): Promise<void>
  /** A line for its log */
  log(line: string): Promise<void>
  /** Whether it was asked to stop: look between batches (of 500, say) */
  stopped(): Promise<boolean>
  /** Throws JobStopped, carrying what it did so far, when it was asked to stop */
  checkStop(soFar?: Record<string, unknown>): Promise<void>
}

/**
 * Run one of the server's own jobs here, now: claimed (so no other node takes it), its heartbeat kept, and ended with
 * what its work returns (done), the reason it threw (failed), or what it did before it was asked to stop (stopped).
 * Callers don't wait for it (`void runJob(...)`); what it says goes to the job's row and its lane's room.
 */
export async function runJob(fastify: FastifyInstance, jobId: string, work: (ctx: JobContext) => Promise<Record<string, unknown> | null | void>) {
  const job = await claimJob(fastify.db, 'server', jobId)
  if (!job) return
  emitQuietly(fastify, job.id)
  let ended = false
  const beat = setInterval(() => {
    // A beat that finds it no longer running (marked stopped while its heartbeat lagged): the work stops at its next look
    fastify.db.update(instanceJobs).set({ heartbeatAt: sql`now()` }).where(and(eq(instanceJobs.id, job.id), eq(instanceJobs.status, 'running')))
      .returning({ id: instanceJobs.id })
      .then((beat) => { if (!beat.length && !ended) stopping.add(job.id) })
      .catch((err) => fastify.log.warn({ err, jobId: job.id }, 'a job’s heartbeat failed'))
  }, HEARTBEAT_MS)
  beat.unref()
  let lastSent = 0
  const ctx: JobContext = {
    job,
    async progress(progress, line) {
      await reportProgress(fastify, job.id, progress, line)
      if (Date.now() - lastSent >= 1000) { lastSent = Date.now(); emitQuietly(fastify, job.id) }
    },
    async log(line) { await reportProgress(fastify, job.id, undefined, line) },
    stopped: () => stopWasRequested(fastify.db, job.id),
    async checkStop(soFar) { if (await stopWasRequested(fastify.db, job.id)) throw new JobStopped(soFar ?? null) },
  }
  try {
    const result = await work(ctx)
    await finishJob(fastify, job.id, { status: 'done', result: result ?? null })
  } catch (err) {
    if (err instanceof JobStopped) await finishJob(fastify, job.id, { status: 'stopped', result: err.result })
    else {
      fastify.log.error({ err, jobId: job.id, kind: job.kind }, 'a job failed')
      await finishJob(fastify, job.id, { status: 'failed', error: err instanceof Error ? err.message : String(err) })
    }
  } finally {
    ended = true
    clearInterval(beat)
    stopping.delete(job.id)
  }
}
