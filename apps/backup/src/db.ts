import pg from 'pg'
import type { JobView } from '@slandr/shared'
import { config } from './config.js'

/**
 * The jobs table (instance_jobs, the server's lib/jobs.ts) from the backup container's side: the server queues a job in
 * the `backup` lane and says NOTIFY instance_jobs; this takes it with FOR UPDATE SKIP LOCKED (the same statement the
 * server's claimJob uses), writes its progress, log and heartbeat, and ends it, each change followed by NOTIFY
 * instance_job_updated, which the server relays to the Creator's open pages. Postgres, not Redis: Redis is shared with
 * every container that needs live state, and only the server, Postgres and this hold Postgres's password.
 */

let pool: pg.Pool | null = null
export function db() {
  if (!pool) {
    pool = new pg.Pool({ connectionString: config.databaseUrl, max: 3 })
    // A connection dropped while idle (Postgres restarted) is replaced on the next query; said here, not thrown
    pool.on('error', (err) => console.error(`The database connection dropped: ${err.message}`))
    // The pool listens only while a connection is idle: one taken out (queueScheduled's transaction) that Postgres ended
    // between two of its queries had no listener, and the whole service exited (1.0.1). Each has its own now, which says
    // so; the next query on it fails and is dealt with as any failed query is.
    // (an idle one's drop is said by the pool's listener above: said here only while it's taken out)
    const inUse = new WeakSet<object>()
    pool.on('acquire', (client) => inUse.add(client))
    pool.on('release', (_err, client) => inUse.delete(client))
    pool.on('connect', (client) => client.on('error', (err) => {
      if (inUse.has(client)) console.error(`A database connection in use dropped: ${err.message}`)
    }))
  }
  return pool
}
export async function closeDb() {
  await pool?.end().catch(() => {})
  pool = null
}

export type Progress = NonNullable<JobView['progress']>
export interface Job { id: string; kind: string; payload: Record<string, unknown>; requestedBy: string | null; createdAt: Date }

const LINES = 200

/** Another backup job holds the lane (the unique index on lane while one is queued or running). */
export class LaneBusy extends Error {
  constructor(readonly startedAt: Date | null) { super('Another backup job is already running.') }
}

const asJob = (r: { id: string; kind: string; payload: Record<string, unknown> | null; requested_by: string | null; created_at: Date }): Job =>
  ({ id: r.id, kind: r.kind, payload: r.payload ?? {}, requestedBy: r.requested_by, createdAt: r.created_at })

/** Take the oldest queued backup job, marking it running; null when there's none. */
export async function claimJob(): Promise<Job | null> {
  const { rows } = await db().query(`
    update instance_jobs set status = 'running', started_at = now(), heartbeat_at = now()
    where id = (
      select id from instance_jobs where status = 'queued' and runner = 'backup'
      order by created_at limit 1 for update skip locked
    )
    returning id, kind, payload, requested_by, created_at`)
  return rows[0] ? asJob(rows[0]) : null
}

/** A job of this lane started here and now, already running (the command line's: it runs in the process that asked). */
export async function startJob(kind: string, payload: Record<string, unknown>): Promise<Job> {
  try {
    const { rows } = await db().query(
      `insert into instance_jobs (lane, runner, kind, status, payload, started_at, heartbeat_at)
       values ('backup', 'backup', $1, 'running', $2, now(), now()) returning id, kind, payload, requested_by, created_at`,
      [kind, payload])
    await notify(rows[0].id)
    return asJob(rows[0])
  } catch (err) {
    if ((err as { code?: string }).code !== '23505') throw err
    throw new LaneBusy(await busySince())
  }
}

/**
 * The nightly backup, queued unless an update from Instance admin is under way (0.9.18): that makes its own backup
 * first and recreates this service partway. 'updating' then, decided under the advisory lock the server takes around
 * an update's start and Back up now (lib/jobs.ts, createJob's exclusiveWith), so neither starts beside the other.
 */
export async function queueScheduled(kind: string, payload: Record<string, unknown>, id: string): Promise<string | null | 'updating'> {
  const client = await db().connect()
  try {
    await client.query('begin')
    await client.query('select pg_advisory_xact_lock(918010)')
    const { rows: updating } = await client.query(`select 1 from instance_jobs where lane = 'host' and kind = 'update' and status in ('queued', 'running') limit 1`)
    if (updating.length) { await client.query('rollback'); return 'updating' }
    const { rows } = await client.query(`insert into instance_jobs (id, lane, runner, kind, payload) values ($3, 'backup', 'backup', $1, $2) on conflict do nothing returning id`, [kind, payload, id])
    await client.query('commit')
    if (!rows[0]) return null
    await notify(rows[0].id)
    return rows[0].id
  } catch (err) {
    await client.query('rollback').catch(() => {})
    if ((err as { code?: string }).code === '23505') return null
    throw err
  } finally {
    client.release()
  }
}

/** What holds the backup lane now (a backup, or old ones being removed), or null. */
export async function busyKind(): Promise<string | null> {
  const { rows } = await db().query(`select kind from instance_jobs where lane = 'backup' and status in ('queued', 'running') limit 1`)
  return rows[0]?.kind ?? null
}

async function busySince(): Promise<Date | null> {
  const { rows } = await db().query(`select coalesce(started_at, created_at) as at from instance_jobs where lane = 'backup' and status in ('queued', 'running') limit 1`)
  return rows[0]?.at ?? null
}

/** Tell the server a job changed (it relays the job to the Creator's open pages). */
export async function notify(id: string) {
  await db().query(`select pg_notify('instance_job_updated', $1)`, [id])
}

/**
 * How far it's got, and a line for its log (the newest 200 kept), its heartbeat with them. False when the job is no
 * longer running here: stopped by the server while its heartbeat lagged, so its lane may be another's.
 */
export async function report(id: string, progress?: Progress, line?: string): Promise<boolean> {
  const sets = ['heartbeat_at = now()']
  const values: unknown[] = [id]
  if (progress !== undefined) { values.push(progress); sets.push(`progress = $${values.length}`) }
  if (line !== undefined) {
    values.push(line.slice(0, 500))
    sets.push(`lines = (lines || array[$${values.length}::text])[greatest(1, cardinality(lines) - ${LINES - 2}):]`)
  }
  const { rowCount } = await db().query(`update instance_jobs set ${sets.join(', ')} where id = $1 and status = 'running'`, values)
  return (rowCount ?? 0) > 0
}

/** Whether the Creator asked it to stop (POST /api/instance/jobs/:id/stop), or it's no longer running at all. */
export async function stopAsked(id: string) {
  const { rows } = await db().query(`select status, stop_requested_at from instance_jobs where id = $1`, [id])
  return !rows[0] || rows[0].stop_requested_at !== null || rows[0].status !== 'running'
}

/** End a job, unless it ended already. */
export async function finishJob(id: string, status: 'done' | 'failed' | 'stopped', result: Record<string, unknown> | null, error: string | null) {
  await db().query(
    `update instance_jobs set status = $2, result = $3, error = $4, finished_at = now(), heartbeat_at = now()
     where id = $1 and status in ('queued', 'running')`,
    [id, status, result, error?.slice(0, 1000) ?? null])
  await notify(id)
}

export interface Settings { nightly: boolean; timeUtc: string; keep: number; lastScheduledOn: string | null; savedAt: Date | null; sig: string | null }

/**
 * The one row of backup settings (made by migration 0106; made again here if it went), as it is: schedule.ts's
 * readSchedule is what the service goes by (the number kept, checked against the server's signature).
 */
export async function readSettings(): Promise<Settings> {
  await db().query(`insert into backup_settings (id) values (1) on conflict do nothing`)
  const { rows } = await db().query(`select nightly, time_utc, keep, to_char(last_scheduled_on, 'YYYY-MM-DD') as last, schedule_saved_at, schedule_sig from backup_settings where id = 1`)
  return { nightly: rows[0].nightly, timeUtc: rows[0].time_utc, keep: rows[0].keep, lastScheduledOn: rows[0].last, savedAt: rows[0].schedule_saved_at, sig: rows[0].schedule_sig }
}
