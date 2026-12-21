import { sql } from 'drizzle-orm'
import { pgTable, text, timestamp, uuid, integer, boolean, uniqueIndex, index } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { channels } from './channels'
import { servers } from './servers'

/**
 * Incoming webhooks (0.8.0): a URL per channel, POST /api/webhooks/:id/:token.
 * Each posts as its own author: a user row with is_bot and is_webhook set,
 * owned by nobody and a member of nothing (userId). A trigger (migration
 * 0059) deletes that user when the webhook goes, so deleting a channel or a
 * server takes the authors with it.
 */
export const webhooks = pgTable('webhooks', {
  id: uuid('id').primaryKey().defaultRandom(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  // The token's SHA-256, and its first characters for the list
  hash: text('hash').notNull(),
  prefix: text('prefix').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  messageCount: integer('message_count').notNull().default(0),
}, (t) => [uniqueIndex('webhooks_hash_idx').on(t.hash), index('webhooks_channel_idx').on(t.channelId), index('webhooks_server_idx').on(t.serverId), index('webhooks_created_by_idx').on(t.createdBy).where(sql`created_by is not null`), index('webhooks_user_idx').on(t.userId)]) // (0179, 0185, 0185)

export type Webhook = typeof webhooks.$inferSelect

/**
 * Outgoing webhooks (0.9.2): an address the instance calls when something
 * happens in a server. `events` and `channelIds` say what; `privateIds` are
 * the ticked channels that were private when someone who could see them
 * ticked them, so a channel that turns private later stops sending until
 * it's ticked again. The secret signs every call, so it's kept encrypted
 * (lib/secrets.ts), not hashed.
 */
export const outgoingWebhooks = pgTable('outgoing_webhooks', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  secret: text('secret').notNull(),
  events: text('events').array().notNull(),
  channelIds: uuid('channel_ids').array().notNull().default([]),
  privateIds: uuid('private_ids').array().notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  // Set by the instance when it gives up (WEBHOOK_GIVE_UP_HOURS of failures)
  disabledReason: text('disabled_reason'),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  // The first failure since the last success
  failingSince: timestamp('failing_since', { withTimezone: true }),
  lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('outgoing_webhooks_server_idx').on(t.serverId), index('outgoing_webhooks_created_by_idx').on(t.createdBy).where(sql`created_by is not null`)]) // (0185)

/** What happened to each call: the last WEBHOOK_DELIVERIES_KEPT per webhook, never the body. */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  webhookId: uuid('webhook_id').notNull().references(() => outgoingWebhooks.id, { onDelete: 'cascade' }),
  event: text('event').notNull(),
  status: integer('status'),
  error: text('error'),
  ms: integer('ms'),
  tries: integer('tries').notNull().default(0),
  ok: boolean('ok').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastTriedAt: timestamp('last_tried_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('webhook_deliveries_webhook_idx').on(t.webhookId, t.createdAt)])

export type OutgoingWebhook = typeof outgoingWebhooks.$inferSelect
