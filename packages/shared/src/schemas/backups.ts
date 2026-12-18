import { z } from 'zod'
import type { JobView } from './instance.js'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'

/**
 * Instance admin → Backups (0.9.18): whether the instance can be recovered, for the Creator alone (a backup holds
 * every message, the password hashes and deploy/.env's secrets). The backups are made by the backup container
 * (apps/backup), which takes its work from the jobs table (the `backup` lane) and keeps its own schedule; the server
 * only reads what it reports and queues what the page asks for. Restoring stays on the command line (it stops the
 * server the page runs on): the page shows the command.
 */

/** A backup's folder name: when it was made, in UTC (`2026-10-17T031500Z`), as deploy/backup.sh names them too. */
export const BACKUP_STAMP = /^\d{4}-\d{2}-\d{2}T\d{6}Z$/
/** How many backups the machine keeps: the newest of them, the older ones removed after each new one. */
export const BACKUP_KEEP_MIN = 1
export const BACKUP_KEEP_MAX = 90
/** The nightly backup's time, in UTC, as HH:MM. */
export const BACKUP_TIME = /^([01]\d|2[0-3]):[0-5]\d$/
/** A last backup older than this is "No backup in 3 days" on Home's Instance health card. */
export const BACKUP_STALE_DAYS = 3

/** PUT /api/instance/backups/schedule. Turning the nightly backup off asks for the password again (confirmedRecently). */
export const BackupScheduleSchema = z.object({
  nightly: z.boolean(),
  timeUtc: z.string().regex(BACKUP_TIME, tk('A time like 03:15')),
  keep: z.number().int().min(BACKUP_KEEP_MIN, tk('Keep {{min}} at least', FILLED_IN_LATER)).max(BACKUP_KEEP_MAX, tk('Keep {{max}} at most', FILLED_IN_LATER)),
})
export type BackupScheduleInput = z.infer<typeof BackupScheduleSchema>

/** One backup on the machine, as the backup container last found it in deploy/backups. */
export interface BackupItemView {
  stamp: string
  /** When it was made (from its name) */
  at: string
  bytes: number
  databaseBytes: number | null
  /** Null when the uploads weren't in it (they're in an S3 bucket) */
  uploadsBytes: number | null
  /** Whether deploy/.env went with it (its secrets unlock the data) */
  hasEnv: boolean
  /** Its database and VERSION are there: a folder missing them can't be restored */
  complete: boolean
  /** The Slandr that made it */
  version: string | null
  /** How long it took, when the backup service made it */
  seconds: number | null
  /** Its copy off the machine: sent, failed, or none (made before copies were set up, or by deploy/backup.sh alone) */
  offsite: 'copied' | 'failed' | null
}

/** Why a backup failed, in a word the health card can say ("not enough room"); null for anything else. */
export type BackupFailure = 'room' | 'database' | 'uploads' | 'env' | 'stopped' | null

// ---------------------------------------------------------------- copies off the machine

/**
 * Copies off the machine (0.9.18): after each backup the backup service sends a copy with restic, encrypted before it
 * leaves with a key the Creator is shown once, to an S3-compatible bucket or to another server over SFTP. Only what
 * changed since the last copy is sent. Setting it up, changing it and turning it off ask for the password again, test
 * before anything is kept, and email the Creators. Where a copy may go: offsiteAddress.ts.
 */
export const OFFSITE_KEEP_DAYS_MIN = 1
export const OFFSITE_KEEP_DAYS_MAX = 3650
/** An S3 bucket's name, as the providers allow them */
export const OFFSITE_BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
/** A folder in the bucket, or on the server (from its root, or from the user's home without a leading /): letters, digits and . _ - / @ +, no spaces, no `..` */
export const OFFSITE_FOLDER = /^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._@+/-]*$/
/** A user on the SSH server */
export const OFFSITE_SSH_USER = /^[a-z_][a-z0-9_.-]{0,31}$/i
/** A host key's fingerprint as ssh-keygen -l prints it */
export const OFFSITE_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/

// The repository's key, when the Creator already has it (a new machine, after a restore): tried before a new one is made
const existingKey = z.string().max(200).optional()
const keepDays = z.number().int().min(OFFSITE_KEEP_DAYS_MIN, tk('Keep copies a day at least')).max(OFFSITE_KEEP_DAYS_MAX, tk('Keep copies ten years at most'))
const host = z.string().trim().min(1, tk('Enter the server')).max(253)

/**
 * PUT /api/instance/backups/offsite: where copies go. The bucket's secret key (and a repository key the Creator
 * already has) is sealed to the backup service before it's stored; left empty on a change, the one the service
 * already holds is kept, if the address and key ID are the same. A server over SSH needs the fingerprint of its host
 * key, as the Creator checked it.
 */
export const OffsiteS3Schema = z.object({
  kind: z.literal('s3'),
  endpoint: z.string().trim().min(1, tk('Enter the bucket’s address')).max(300),
  bucket: z.string().trim().regex(OFFSITE_BUCKET, tk('A bucket’s name: 3 to 63 lowercase letters, digits, dots and dashes')),
  prefix: z.string().trim().max(200).regex(OFFSITE_FOLDER, tk('A folder: letters, digits and . _ - / only')).transform((v) => v.replace(/^\/+|\/+$/g, '')),
  keyId: z.string().trim().min(1, tk('Enter the key ID')).max(200).regex(/^[\x21-\x7e]+$/, tk('A key ID has no spaces')),
  secret: z.string().max(500).optional(),
  existingKey,
  keepDays,
  onMyNetwork: z.boolean(),
})
export const OffsiteSftpSchema = z.object({
  kind: z.literal('sftp'),
  host,
  port: z.number().int().min(1).max(65535),
  user: z.string().trim().regex(OFFSITE_SSH_USER, tk('A user name on that server')),
  path: z.string().trim().min(1, tk('Enter the folder on it')).max(255).regex(OFFSITE_FOLDER, tk('A folder: letters, digits and . _ - / only')).refine((v) => !v.startsWith('-'), tk('A folder can’t start with a dash')),
  hostKey: z.string().regex(OFFSITE_FINGERPRINT, tk('Check the server’s key first')),
  existingKey,
  keepDays,
  onMyNetwork: z.boolean(),
})
export const OffsiteSchema = z.discriminatedUnion('kind', [OffsiteS3Schema, OffsiteSftpSchema])
export type OffsiteInput = z.infer<typeof OffsiteSchema>

/** POST /api/instance/backups/offsite/host-key: what key the server says it has, before it's pinned. */
export const OffsiteHostKeySchema = z.object({ host, port: z.number().int().min(1).max(65535), onMyNetwork: z.boolean() })
export type OffsiteHostKeyInput = z.infer<typeof OffsiteHostKeySchema>
export interface OffsiteHostKey { type: string; fingerprint: string }

/** Why a copy off the machine failed, in a word: the address refused, the key refused, the server's key changed… */
export type OffsiteFailure = 'address' | 'auth' | 'host-key' | 'bucket' | 'tls' | 'network' | 'password' | 'error'

export interface OffsiteView {
  /** The backup service can make copies (restic is there, and it has published the key credentials are sealed to) */
  available: boolean
  /** Where copies go, or null: never set up, or turned off */
  kind: 's3' | 'sftp' | null
  /** "Backblaze B2 · kestrel-backups/slandr", "slandr@nas.home.arpa:/volume1/slandr-backups" */
  label: string | null
  keepDays: number
  onMyNetwork: boolean
  /** The last test found the key can't delete: copies older than keepDays then stay until removed another way */
  noDelete: boolean
  testedAt: string | null
  /** What the form shows on Change: never the secret (the key ID names the key, as a user name does) */
  settings: { endpoint: string; bucket: string; prefix: string; keyId: string } | { host: string; port: number; user: string; path: string; hostKey: string } | null
  /** The backup service's own SSH key, for authorized_keys on the server copies go to */
  sshPublicKey: string | null
  /**
   * The Creator said they kept the key the last setup (or new key) showed: false while the page's Done never came back
   * (the answer was lost, or the tab closed), so the page can offer a new key
   */
  keyConfirmed: boolean
  /** The last copy: when, whether it went, what was sent, and why not */
  last: { at: string; ok: boolean; bytes: number | null; reason: OffsiteFailure | null; error: string | null } | null
}

/** How a backup job was started: from the page (Back up now), by the nightly schedule, or on the machine (deploy/backup.sh, an update). */
export type BackupOrigin = 'page' | 'schedule' | 'command line'
export type BackupJobView = JobView & { origin: BackupOrigin }

export interface BackupsView {
  /** The backup service: whether it's running (it reports every half minute), when it last did, and its version */
  service: { running: boolean; seenAt: string | null; version: string | null }
  /** The backups on the machine, newest first */
  backups: BackupItemView[]
  /** Where they're kept: deploy/backups on the machine, its free and total bytes as the service last saw them */
  disk: { free: number; total: number } | null
  schedule: { nightly: boolean; timeUtc: string; keep: number }
  /** A backup queued or running now (or old ones being removed: kind `prune`) */
  job: BackupJobView | null
  /**
   * The last backup that didn't happen, when it's newer than the newest backup on the machine (the page's "The last
   * backup failed"): failed, or cut off before it finished (the service stopped under it) without anyone asking
   */
  failed: (BackupJobView & { reason: BackupFailure }) | null
  /** The last backup job that finished, for "finished in 4 minutes" */
  lastDone: BackupJobView | null
  /** Copies off the machine */
  offsite: OffsiteView
}
