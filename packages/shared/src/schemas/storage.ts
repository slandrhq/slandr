import { z } from 'zod'
import type { JobView } from './instance.js'
import { tk } from '../i18n/index.js'

/**
 * Instance admin → Storage (0.9.18): what fills the instance's disk, measuring it, and cleaning up old files to make
 * room. Read and cleaned with Manage storage; the audit log is cleaned by the Creator alone.
 */

/** How old a cleanup's files must be: the slider's steps, a month to five years (labels are phrases for the catalog, translated where drawn). */
export const CLEANUP_AGES = [
  { id: '1m', label: tk('1 month'), months: 1 },
  { id: '3m', label: tk('3 months'), months: 3 },
  { id: '6m', label: tk('6 months'), months: 6 },
  { id: '1y', label: tk('1 year'), months: 12 },
  { id: '2y', label: tk('2 years'), months: 24 },
  { id: '3y', label: tk('3 years'), months: 36 },
  { id: '5y', label: tk('5 years'), months: 60 },
] as const
export type CleanupAge = (typeof CLEANUP_AGES)[number]['id']
const AGE_IDS = CLEANUP_AGES.map((a) => a.id) as [CleanupAge, ...CleanupAge[]]
/** The audit log keeps a year at least: an entry younger than that is never cleaned. */
export const AUDIT_CLEANUP_AGES: CleanupAge[] = ['1y', '2y', '3y', '5y']

/**
 * What a cleanup removes, each its own row on the page:
 *  - attachments: files in messages in servers (every server, or the ones chosen), older than an age
 *  - dm-attachments: files in direct messages and groups, encrypted ones too; never part of "every server"
 *  - downloads: data downloads and server archives waiting to be collected, and archives waiting for an import (now)
 *  - avatars: the avatars of deactivated accounts
 *  - orphans: files nothing refers to (left by a crash or a failed import)
 *  - audit: audit log entries older than an age, a year at least (the Creator only; the cleanup's own entries stay)
 */
export const CLEANUP_KINDS = ['attachments', 'dm-attachments', 'downloads', 'avatars', 'orphans', 'audit'] as const
export type CleanupKind = (typeof CLEANUP_KINDS)[number]

export const CleanupSchema = z.object({
  what: z.enum(CLEANUP_KINDS),
  olderThan: z.enum(AGE_IDS).optional(),
  // Attachments only: these servers instead of every one
  serverIds: z.array(z.string().uuid()).min(1).max(500).optional(),
}).superRefine((v, ctx) => {
  const aged = v.what === 'attachments' || v.what === 'dm-attachments' || v.what === 'audit'
  if (aged && !v.olderThan) ctx.addIssue({ code: 'custom', path: ['olderThan'], message: tk('How old must they be?') })
  if (v.what === 'audit' && v.olderThan && !AUDIT_CLEANUP_AGES.includes(v.olderThan)) ctx.addIssue({ code: 'custom', path: ['olderThan'], message: tk('The audit log keeps a year at least.') })
  if (v.serverIds && v.what !== 'attachments') ctx.addIssue({ code: 'custom', path: ['serverIds'], message: tk('Only attachments are chosen by server.') })
})
export type CleanupInput = z.infer<typeof CleanupSchema>

/** A run: the same question, and the answer its preview gave (a run is refused when there is more than 5% more now). */
export const CleanupRunSchema = z.object({
  what: z.enum(CLEANUP_KINDS),
  olderThan: z.enum(AGE_IDS).optional(),
  serverIds: z.array(z.string().uuid()).min(1).max(500).optional(),
  expect: z.object({ count: z.number().int().min(0), bytes: z.number().int().min(0) }),
})
export type CleanupRunInput = z.infer<typeof CleanupRunSchema>

/** What a cleanup would remove: how many, how many bytes, and how many a legal hold or a retention guard keeps. */
export interface CleanupPreview {
  count: number
  bytes: number
  held: number
  /** Where the held ones are and why (the three places with most), for the line under the answer */
  heldIn: { server: string | null; channel: string | null; count: number; reason: string }[]
}

/** When Admins are told, and when uploads stop (GiB, and a percentage of the disk). */
export const StorageThresholdsSchema = z.object({
  warnPercent: z.number().int().min(1).max(50),
  warnGb: z.number().int().min(1).max(10_000),
  floorGb: z.number().int().min(1).max(1_000),
}).refine((t) => t.floorGb < t.warnGb, { path: ['floorGb'], message: tk('Uploads should stop below where admins are told.') })
export type StorageThresholds = z.infer<typeof StorageThresholdsSchema>

export interface StorageDiskView {
  free: number
  total: number
}

/** A row of what Slandr holds: how many, the oldest, how big (null: not known until measured). */
export interface StorageRowView {
  key: string
  count: number | null
  oldest: string | null
  bytes: number | null
  /** Its size comes from measuring the files (no size on record): shown as waiting while a measure runs */
  measured?: boolean
}

export interface StorageAttachmentGroup {
  /** A server's id; null for direct messages and groups */
  id: string | null
  name: string
  count: number
  bytes: number
  oldest: string | null
}

/** GET /api/instance/storage */
export interface StorageView {
  driver: 'disk' | 's3'
  /** With S3: the bucket, and where it is */
  bucket: { name: string; endpoint: string } | null
  /** The machine's disk (the server's temporary folder, Postgres and Redis beside it), and the uploads' when it's another */
  disk: StorageDiskView | null
  uploadsDisk: StorageDiskView | null
  /** Whether the uploads are on `disk` (the disk driver, on the same disk) */
  uploadsOnDisk: boolean
  /** What the disk holds that Slandr can name, in bytes (null: unknown) */
  parts: { uploads: number | null; database: number | null; redis: number | null }
  thresholds: StorageThresholds
  low: boolean
  full: boolean
  attachments: { count: number; bytes: number; oldest: string | null; byServer: StorageAttachmentGroup[]; byYear: { year: number; count: number; bytes: number; oldest: string | null }[] }
  /** Pages, avatars, emoji, themes, previews, downloads, imports and orphans, in the page's order */
  rows: StorageRowView[]
  database: {
    bytes: number
    messages: { count: number; bytes: number; oldest: string | null }
    audit: { count: number; bytes: number; oldest: string | null }
    other: number
  } | null
  redis: { bytes: number; memory: number } | null
  /**
   * Beside Slandr: the backups on the machine, as the backup service last found them (0.9.18; null before it reported,
   * and then only how many deploy/backup.sh keeps is named), and Docker's logs (the most each service's take)
   */
  beside: { backupsKept: number; backups: { count: number; bytes: number; oldest: string | null; keep: number } | null; logs: { services: number; maxBytes: number } | null }
  /** The last measure that finished (its time; its rows are in `rows`), and the job running in the lane now, if any */
  measuredAt: string | null
  job: JobView | null
  /** What each cleanup row says before its preview */
  cleanup: {
    downloads: { count: number; bytes: number }
    avatars: { accounts: number }
    orphans: { count: number; bytes: number } | null
    /** The Creator only */
    audit: { count: number } | null
  }
  /** The audit log is the Creator's to clean */
  canCleanAudit: boolean
  /** Whose the storage is (0.9.18): cleaning up files runs only on this instance's own */
  bucketOwner: BucketOwnerView
}

/**
 * Whose the storage is (0.9.18, server lib/bucketOwner.ts): 'ours' when its .slandr-instance names this instance at its
 * address; 'other' when it names another (`marker`, or null when it can't be read as one), or this one at another
 * address (`reason`: 'address', a copy's perhaps); 'missing' when there's none and the storage has files (`check` says
 * what the look at start found: how many of its newest files this database names); 'unreadable' when the storage can't be asked. Anything but
 * 'ours' turns off every cleanup but the audit log's, until the Creator says the storage is this instance's.
 */
export interface BucketOwnerView {
  state: 'ours' | 'other' | 'missing' | 'unreadable'
  /** This instance's own id */
  instanceId: string | null
  marker: string | null
  /** The address the marker was written for (null when it has none, or there's no marker) */
  markerUrl: string | null
  /** This instance's own address */
  url: string
  /** 'other': another instance's id, or this one's at another address */
  reason?: 'instance' | 'address'
  /** 'missing': what the last start's look through the storage found (null when it hasn't looked since) */
  check?: { decision: 'empty' | 'ask'; sampled: number; named: number } | null
}
