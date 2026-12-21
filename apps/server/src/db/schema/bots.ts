import { date, index, integer, pgTable, primaryKey, text, timestamp, uuid, uniqueIndex } from 'drizzle-orm/pg-core'
import { user } from './auth'

/**
 * A bot's tokens (0.8.0). Shown once when made; only a SHA-256 hash is
 * kept, with the first characters so the owner can tell them apart. A
 * token stands for the whole bot (no scopes): what it may do is what the
 * bot's roles allow. Revoking one drops its live connections at once.
 * A demo account's tokens (0.9.19) live here too (bot_id is then the demo
 * account's id): the seed tool posts with them, and Instance admin → Users
 * cuts them off.
 */
export const botTokens = pgTable('bot_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  botId: text('bot_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  hash: text('hash').notNull(),
  prefix: text('prefix').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [uniqueIndex('bot_tokens_hash_idx').on(t.hash), index('bot_tokens_bot_idx').on(t.botId)]) // (0185)

export type BotToken = typeof botTokens.$inferSelect

/**
 * A bot's own count of what it did each day (0.10.0, UTC days), kept for it by POST /api/bots/me/usage: a bot counts
 * what it did (replies, rounds of tool use) against its overall daily cap here, so a restart doesn't start it again.
 * Days before yesterday are dropped as it counts.
 */
export const botUsage = pgTable('bot_usage', {
  botId: text('bot_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  n: integer('n').notNull().default(0),
}, (t) => [primaryKey({ name: 'bot_usage_pk', columns: [t.botId, t.day] })])
