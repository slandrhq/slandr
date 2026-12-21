import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { JobLane, JobStatus, JobView } from '@slandr/shared'
import { user } from './auth'

// The instance's own jobs (0.9.18, lib/jobs.ts): measuring and cleaning the disk (run by the server), backups (the
// backup container) and operations on the host (the host helper). One at a time in each lane, which the unique index
// keeps while a job is queued or running; the row stays as the job's record when it ends. Its own file, not
// instance.ts: auth.ts reads that one, and this one reads auth.ts. (Not named jobs or backups: e2ee_backups exists.)
export const instanceJobs = pgTable('instance_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  lane: text('lane').$type<JobLane>().notNull(),
  // Who runs it: 'server' (claimed in this process), 'backup' (the backup container) or 'host' (the host helper)
  runner: text('runner').$type<'server' | 'backup' | 'host'>().notNull(),
  kind: text('kind').notNull(),
  status: text('status').$type<JobStatus>().notNull().default('queued'),
  // Who asked; null for the schedule, or once the account is deleted (the record stays)
  requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
  // What it was asked to do, for its runner only (never sent to a browser)
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  progress: jsonb('progress').$type<JobView['progress']>(),
  result: jsonb('result').$type<Record<string, unknown>>(),
  error: text('error'),
  // Its log, at most 200 lines kept (the newest)
  lines: text('lines').array().notNull().default(sql`'{}'::text[]`),
  stopRequestedAt: timestamp('stop_requested_at', { withTimezone: true }),
  // Written by its runner every 10 seconds while it runs: one gone quiet for a minute was cut off by a restart
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('instance_jobs_lane_busy_idx').on(t.lane).where(sql`${t.status} in ('queued', 'running')`),
  index('instance_jobs_lane_idx').on(t.lane, t.createdAt),
  index('instance_jobs_queued_idx').on(t.runner, t.createdAt).where(sql`${t.status} = 'queued'`),
  index('instance_jobs_requested_by_idx').on(t.requestedBy).where(sql`requested_by is not null`), // (0185)
])

export type InstanceJob = typeof instanceJobs.$inferSelect
