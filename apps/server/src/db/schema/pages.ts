import { sql } from 'drizzle-orm'
import { customType, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { channels } from './channels'
import { messages } from './messages'

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

// Pages (0.7.4): the pages of a pages channel, in the order editors set.
export const pages = pgTable('pages', {
  id: uuid('id').primaryKey().defaultRandom(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  content: text('content').notNull().default(''),
  position: integer('position').notNull().default(0),
  // The current version (page_versions holds every one); a save names the
  // version it started from, so an edit made meanwhile isn't overwritten.
  version: integer('version').notNull().default(1),
  // The page's discussion (3.60): a thread under this message, which lives in
  // the channel but is never shown as a message of its own.
  threadRootId: uuid('thread_root_id').notNull().references(() => messages.id),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  // One editor at a time: whoever holds it until locked_until, renewed while
  // their editor is open.
  lockedBy: text('locked_by').references(() => user.id, { onDelete: 'set null' }),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Search: the title and the text, like messages (no stemming).
  search: tsvector('search').generatedAlwaysAs(sql`to_tsvector('simple', title || ' ' || content)`),
}, (t) => [
  index('pages_channel_idx').on(t.channelId, t.position),
  index('pages_search_idx').using('gin', t.search),
  index('pages_created_by_idx').on(t.createdBy).where(sql`created_by is not null`), // (0185)
  index('pages_locked_by_idx').on(t.lockedBy).where(sql`locked_by is not null`), // (0185)
  index('pages_updated_by_idx').on(t.updatedBy).where(sql`updated_by is not null`), // (0185)
  index('pages_thread_root_idx').on(t.threadRootId), // (0185)
])

// Every saved version of a page (3.59): restoring one saves it again as a
// new version, so nothing is ever lost.
export const pageVersions = pgTable('page_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  pageId: uuid('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  // What changed, in the editor's words (optional)
  note: text('note'),
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  restoredFrom: integer('restored_from'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('page_versions_page_version').on(t.pageId, t.version),
  // A person's own, a page at a time, for their data download (0.10.0 F7, S49)
  index('page_versions_author_idx').on(t.authorId, t.createdAt).where(sql`author_id is not null`),
])

// When each person last read each page: the "Updated" mark is a newer save
// by someone else.
export const pageReads = pgTable('page_reads', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  pageId: uuid('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
  readAt: timestamp('read_at', { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.pageId] }), index('page_reads_page_idx').on(t.pageId)]) // (0185)

export type PageRow = typeof pages.$inferSelect
