import { bigint, boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { instanceJobs } from './jobs'

// Backups (0.9.18, lib/backups.ts), made by the backup container (apps/backup), which reads and writes these tables
// itself: the server never sees deploy/backups. One row of settings, and the list of backup folders as the container
// last found them (its own and deploy/backup.sh's alike).
export const backupSettings = pgTable('backup_settings', {
  id: integer('id').primaryKey().default(1),
  // Written by the server (the page): the nightly backup, its time in UTC (HH:MM), how many the machine keeps
  nightly: boolean('nightly').notNull().default(false),
  timeUtc: text('time_utc').notNull().default('03:15'),
  keep: integer('keep').notNull().default(14),
  // …and when the schedule was last set by anyone (migration 0109: the environment at the first start, the page, the
  // command line through the container), so deploy/.env's BACKUP_NIGHTLY is taken once (lib/nightlyFromEnv.ts)
  scheduleSavedAt: timestamp('schedule_saved_at', { withTimezone: true }),
  // …and the server's signature over the four (0.10.0, migration 0151, seal.ts's signSchedule): a row written to the
  // database by anyone without deploy/.env's secret isn't signed, and the backup service then keeps at least 3
  scheduleSig: text('schedule_sig'),
  // Written by the container: the UTC day its schedule last queued a backup, so it runs once a night
  lastScheduledOn: date('last_scheduled_on'),
  // …and every half minute: that it's running, its version, and the room where backups go
  serviceSeenAt: timestamp('service_seen_at', { withTimezone: true }),
  serviceVersion: text('service_version'),
  diskFree: bigint('disk_free', { mode: 'number' }),
  diskTotal: bigint('disk_total', { mode: 'number' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Copies off the machine (0.9.18, migration 0107), all written by the container, which holds where copies go, their
  // credentials and the repository's password in its own /state, never here. Its public keys: the X25519 key the
  // server seals a bucket's secret to (raw, base64; null while restic isn't there), and its SSH key's public half
  servicePublicKey: text('service_public_key'),
  serviceSshKey: text('service_ssh_key'),
  // What the page shows of the setup: s3 or sftp (null: none), its name, the form's fields without any secret, how
  // many days copies are kept, the "on my own network" switch, the pinned host key's fingerprint
  offsiteKind: text('offsite_kind').$type<'s3' | 'sftp'>(),
  offsiteLabel: text('offsite_label'),
  offsiteSettings: jsonb('offsite_settings').$type<Record<string, unknown>>(),
  offsiteKeepDays: integer('offsite_keep_days').notNull().default(30),
  offsitePrivate: boolean('offsite_private').notNull().default(false),
  offsiteHostKey: text('offsite_host_key'),
  // What the last test found: the key can't delete (old copies then stay), and when it passed
  offsiteNoDelete: boolean('offsite_no_delete').notNull().default(false),
  offsiteTestedAt: timestamp('offsite_tested_at', { withTimezone: true }),
  // The last copy: when, whether it went, the bytes it sent, and why not (a word, and plain words)
  offsiteLastAt: timestamp('offsite_last_at', { withTimezone: true }),
  offsiteLastOk: boolean('offsite_last_ok'),
  offsiteLastBytes: bigint('offsite_last_bytes', { mode: 'number' }),
  offsiteLastReason: text('offsite_last_reason'),
  offsiteLastError: text('offsite_last_error'),
}, (t) => [
  check('backup_settings_one_row', sql`${t.id} = 1`),
  check('backup_settings_time_utc', sql`${t.timeUtc} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  check('backup_settings_keep', sql`${t.keep} BETWEEN 1 AND 90`),
  check('backup_settings_offsite_kind', sql`${t.offsiteKind} IS NULL OR ${t.offsiteKind} IN ('s3', 'sftp')`),
  check('backup_settings_offsite_keep_days', sql`${t.offsiteKeepDays} BETWEEN 1 AND 3650`),
])

export const instanceBackups = pgTable('instance_backups', {
  // Its folder's name in deploy/backups: when it was made, in UTC (2026-10-17T031500Z)
  stamp: text('stamp').primaryKey(),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  databaseBytes: bigint('database_bytes', { mode: 'number' }),
  // Null when the uploads weren't in it (in an S3 bucket)
  uploadsBytes: bigint('uploads_bytes', { mode: 'number' }),
  hasEnv: boolean('has_env').notNull().default(false),
  // Its database.dump and VERSION are there
  complete: boolean('complete').notNull().default(true),
  version: text('version'),
  // The job that made it and how long it took; null for one deploy/backup.sh made before the service
  jobId: uuid('job_id').references(() => instanceJobs.id, { onDelete: 'set null' }),
  seconds: integer('seconds'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
  // Its copy off the machine (migration 0107): sent or failed, when, and the bytes sent (only what changed); null when
  // none was tried (before copies were set up)
  offsiteState: text('offsite_state').$type<'copied' | 'failed'>(),
  offsiteAt: timestamp('offsite_at', { withTimezone: true }),
  offsiteBytes: bigint('offsite_bytes', { mode: 'number' }),
}, (t) => [
  index('instance_backups_created_idx').on(t.createdAt),
  check('instance_backups_offsite_state', sql`${t.offsiteState} IS NULL OR ${t.offsiteState} IN ('copied', 'failed')`),
  index('instance_backups_job_idx').on(t.jobId).where(sql`job_id is not null`), // (0185)
])

export type InstanceBackup = typeof instanceBackups.$inferSelect
