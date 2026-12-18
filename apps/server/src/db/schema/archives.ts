import { bigint, boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { servers } from './servers'

/** How far a job has got: what it's on, and how much of it. */
export interface ArchiveProgress {
  step: 'structure' | 'messages' | 'files' | 'finishing'
  /** What's being written or read now, e.g. "#chat" */
  label?: string
  done: number
  total: number
}
/** What an import couldn't carry, for the person who ran it. */
export interface ArchiveReport {
  channels: number
  roles: number
  emoji: number
  messages: number
  files: number
  /** Soundboard sounds and scheduled events made (0.9.11) */
  sounds?: number
  events?: number
  /** Its messages' videos (0.9.19, part twelve): still waiting their turn when it finished, and failed by then */
  videos?: { preparing: number; failed: number }
  skipped: { what: string; why: string }[]
  /** What came along as something else (0.9.18): a Discord media channel as a gallery, an announcement channel as a text channel */
  changed?: { what: string; why: string }[]
}

/** What an import will make, shown before it's confirmed. */
export interface ArchivePreview {
  name: string
  instance: string
  exportedAt: string
  includesFiles: boolean
  channels: number
  roles: number
  emoji: number
  messages: number
  files: number
  /** Soundboard sounds and upcoming events it holds (0.9.11) */
  sounds?: number
  events?: number
  source?: 'archive' | 'discord'
  /** From Discord (0.9.10): what the bot saw that the counts don't say */
  discord?: { guildId: string; members: number | null; since: string; stages: number; forums: number; media?: number; mediaNames?: string[]; icon: string | null }
}

/**
 * Server archives (0.9.2): a whole server as one zip (lib/archive.ts). An
 * export is made in the background and kept a week for its Principal; an
 * import reads an uploaded one into a new server. One row per job.
 */
export const serverArchives = pgTable('server_archives', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(), // 'export' | 'import'
  // The server exported, or the one an import made (null until it has)
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('working'), // 'uploaded' (an import, not confirmed yet) | 'working' | 'ready' | 'failed' | 'cancelled'
  includeFiles: boolean('include_files').notNull().default(true),
  progress: jsonb('progress').$type<ArchiveProgress>(),
  report: jsonb('report').$type<ArchiveReport>(),
  // An uploaded archive's own account of itself, read when it arrived; or a Discord server's, as the bot saw it
  preview: jsonb('preview').$type<ArchivePreview>(),
  // Where an import reads from (0.9.10): an uploaded archive, or Discord with the owner's bot
  source: text('source').notNull().default('archive'), // 'archive' | 'discord'
  // The Discord server's id
  sourceRef: text('source_ref'),
  // The bot token, encrypted (lib/secrets) for the length of the job and cleared when it ends
  sourceSecret: text('source_secret'),
  // Where an uploaded archive waits on this machine's disk
  uploadPath: text('upload_path'),
  fileKey: text('file_key'),
  // Archives pass 2 GB, which an integer can't hold
  size: bigint('size', { mode: 'number' }),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readyAt: timestamp('ready_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
}, (t) => [index('server_archives_server_idx').on(t.serverId, t.kind, t.createdAt), index('server_archives_user_idx').on(t.userId, t.kind, t.createdAt)])

export type ServerArchive = typeof serverArchives.$inferSelect
