import { sql } from 'drizzle-orm'
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { messages } from './messages'
import { user } from './auth'
import { servers } from './servers'
import { channels } from './channels'
import type { FilterAction, FilterScope } from '@slandr/shared'

// Someone banned from a server (3.7): they're removed, and invites stop
// working for them until the ban is lifted. Their messages stay.
export const serverBans = pgTable('server_bans', {
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  reason: text('reason'),
  bannedById: text('banned_by_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // A ban with a length (0.9.12): it ends by itself then; null is until someone lifts it
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // The yearly review of a ban for good (0.9.21, migration 0142): when it's next up (null: timed, or its signals already
  // went unreviewed), when, why and by whom it was last kept, and when what it kept went because nobody reviewed it
  reviewDueAt: timestamp('review_due_at', { withTimezone: true }),
  keptAt: timestamp('kept_at', { withTimezone: true }),
  keptReason: text('kept_reason'),
  keptById: text('kept_by_id').references(() => user.id, { onDelete: 'set null' }),
  signalsDroppedAt: timestamp('signals_dropped_at', { withTimezone: true }),
  // Made by an instance Admin looking in as a moderator (0.10.0 F9, migration 0150): only the Principal or a look
  // changes or lifts it (routes/moderation's mayChangeBan); its maker isn't a member, so their rank says nothing
  byAdmin: boolean('by_admin').notNull().default(false),
  // By the person banned (0137): Earned's and Ask's conditions look for a recent ban for each User
}, (t) => [primaryKey({ columns: [t.serverId, t.userId] }), index('server_bans_user_idx').on(t.userId), index('server_bans_review_idx').on(t.reviewDueAt).where(sql`${t.reviewDueAt} is not null`), index('server_bans_banned_by_idx').on(t.bannedById).where(sql`banned_by_id is not null`), index('server_bans_kept_by_idx').on(t.keptById).where(sql`kept_by_id is not null`)]) // (0185)

// An account an Admin deactivated for abuse (0.9.18, part four): the instance's ban. Its email and sign-in accounts
// can't sign up again, and a device of its flags a new account to the Admins. Restoring the account lifts it.
export const instanceBans = pgTable('instance_bans', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  reason: text('reason'),
  bannedById: text('banned_by_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // The yearly review of a ban for good (0.9.21, migration 0142): when it's next up (null: timed, or its signals already
  // went unreviewed), when, why and by whom it was last kept, and when what it kept went because nobody reviewed it
  reviewDueAt: timestamp('review_due_at', { withTimezone: true }),
  keptAt: timestamp('kept_at', { withTimezone: true }),
  keptReason: text('kept_reason'),
  keptById: text('kept_by_id').references(() => user.id, { onDelete: 'set null' }),
  signalsDroppedAt: timestamp('signals_dropped_at', { withTimezone: true }),
}, (t) => [index('instance_bans_banned_by_idx').on(t.bannedById).where(sql`banned_by_id is not null`), index('instance_bans_kept_by_idx').on(t.keptById).where(sql`kept_by_id is not null`)]) // (0185)

/** What a ban keeps (0.9.18, part four). */
export type BanSignalKind = 'email' | 'provider' | 'device' | 'address'

// A ban whose account was deleted while it held (0.9.18, part four; decided 2026-10-21): a server's, or the
// instance's for abuse (serverId null), as it was, with the name the account had, until it ends: lifted by a moderator
// (an Admin, for the instance's) or its own length running out. Its signals and matches point here instead.
export const keptBans = pgTable('kept_bans', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  reason: text('reason'),
  bannedById: text('banned_by_id').references(() => user.id, { onDelete: 'set null' }),
  bannedAt: timestamp('banned_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  // The account it was kept from, no foreign key (it is gone); a kept ban whose account still exists is undone at start-up
  formerUserId: text('former_user_id'),
  // The yearly review of a ban for good (0.9.21, migration 0142): when it's next up (null: timed, or its signals already
  // went unreviewed), when, why and by whom it was last kept, and when what it kept went because nobody reviewed it
  reviewDueAt: timestamp('review_due_at', { withTimezone: true }),
  keptAt: timestamp('kept_at', { withTimezone: true }),
  keptReason: text('kept_reason'),
  keptById: text('kept_by_id').references(() => user.id, { onDelete: 'set null' }),
  signalsDroppedAt: timestamp('signals_dropped_at', { withTimezone: true }),
  // A server's ban made from an Admin's look (0.10.0 F9), as server_bans.by_admin, carried over when the account went
  byAdmin: boolean('by_admin').notNull().default(false),
}, (t) => [index('kept_bans_server_idx').on(t.serverId, t.bannedAt), index('kept_bans_review_idx').on(t.reviewDueAt).where(sql`${t.reviewDueAt} is not null`), index('kept_bans_banned_by_idx').on(t.bannedById).where(sql`banned_by_id is not null`), index('kept_bans_kept_by_idx').on(t.keptById).where(sql`kept_by_id is not null`)]) // (0185)

// What a ban keeps about the banned account (0.9.18, part four), never shown to anyone: HMACs (lib/evasion.ts) of its
// email in a normalized form (a confirmed one only), its sign-in accounts, its devices' marks and (a server's ban only)
// its sessions' network addresses, pruned 90 days after the session was made. Each belongs to a living account's ban
// (userId: a server's go with it, by the foreign key on server_bans; the instance's when it is restored) or to a kept
// ban (keptBanId), whose account was deleted, and goes when that ends.
export const banSignals = pgTable('ban_signals', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  keptBanId: uuid('kept_ban_id').references(() => keptBans.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<BanSignalKind>().notNull(),
  value: text('value').notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: 'ban_signals_ban_fk', columns: [t.serverId, t.userId], foreignColumns: [serverBans.serverId, serverBans.userId] }).onDelete('cascade'),
  check('ban_signals_one_ban', sql`(${t.userId} is null) <> (${t.keptBanId} is null)`),
  index('ban_signals_value_idx').on(t.kind, t.value),
  index('ban_signals_ban_idx').on(t.serverId, t.userId),
  index('ban_signals_kept_idx').on(t.keptBanId),
  index('ban_signals_user_idx').on(t.userId).where(sql`user_id is not null`), // (0185)
])

// An account that may belong to someone banned (0.9.18, part four): joining the server that banned them, or (serverId
// null, for the Admins) on a device of an account deactivated for abuse. 'strong' (an email, a sign-in account or a
// device) holds them as the new-member wait does until a moderator answers; 'weak' (a network address alone) only
// flags. 'let-in' stays, so they aren't held again (a weak one dismissed is raised again by a strong signal). It
// points at a living account's ban (bannedUserId) or a kept ban, and goes with it.
export const banMatches = pgTable('ban_matches', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  bannedUserId: text('banned_user_id').references(() => user.id, { onDelete: 'cascade' }),
  keptBanId: uuid('kept_ban_id').references(() => keptBans.id, { onDelete: 'cascade' }),
  strength: text('strength').$type<'strong' | 'weak'>().notNull(),
  status: text('status').$type<'waiting' | 'let-in'>().notNull().default('waiting'),
  handledById: text('handled_by_id').references(() => user.id, { onDelete: 'set null' }),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: 'ban_matches_ban_fk', columns: [t.serverId, t.bannedUserId], foreignColumns: [serverBans.serverId, serverBans.userId] }).onDelete('cascade'),
  check('ban_matches_one_ban', sql`(${t.bannedUserId} is null) <> (${t.keptBanId} is null)`),
  uniqueIndex('ban_matches_server_one').on(t.serverId, t.userId, t.bannedUserId).where(sql`${t.serverId} is not null and ${t.bannedUserId} is not null`),
  uniqueIndex('ban_matches_instance_one').on(t.userId, t.bannedUserId).where(sql`${t.serverId} is null and ${t.bannedUserId} is not null`),
  uniqueIndex('ban_matches_kept_one').on(t.userId, t.keptBanId).where(sql`${t.keptBanId} is not null`),
  index('ban_matches_server_idx').on(t.serverId, t.status, t.createdAt),
  index('ban_matches_user_idx').on(t.userId, t.serverId),
  index('ban_matches_banned_user_idx').on(t.bannedUserId).where(sql`banned_user_id is not null`), // (0185)
  index('ban_matches_handled_by_idx').on(t.handledById).where(sql`handled_by_id is not null`), // (0185)
  index('ban_matches_kept_ban_idx').on(t.keptBanId).where(sql`kept_ban_id is not null`), // (0185)
])

// What was done, by whom, to what (6.6). Entries outlive the people and
// servers they mention: those references go null, and `details` keeps the
// names as they were.
export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
  // Where it happened: a server, or null for the instance itself
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
  // The design's filters: 'roles' | 'moderation' | 'servers' | 'access'
  category: text('category').notNull(),
  // e.g. 'member.kick', 'member.ban', 'member.unban'
  action: text('action').notNull(),
  targetUserId: text('target_user_id').references(() => user.id, { onDelete: 'set null' }),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  // By the person it names (0137): Earned's and Ask's conditions look for trouble there for each User
}, (t) => [index('audit_log_created_at_idx').on(t.createdAt), index('audit_log_server_idx').on(t.serverId, t.createdAt), index('audit_log_target_idx').on(t.targetUserId, t.createdAt), index('audit_log_actor_idx').on(t.actorId).where(sql`actor_id is not null`)]) // (0185)

// An instance Admin looking into a server they aren't a member of (6.3):
// 'view' (read-only) or 'moderate' (post, delete, remove and ban; what they
// post is marked). Started from the Servers page, audited, and ends when
// they exit or it expires.
export const adminViews = pgTable('admin_views', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.serverId] }), index('admin_views_server_idx').on(t.serverId)]) // (0179)

// Filters (0.9.12; a server's word filters, 4.8, before that): a named set of
// words with one answer ('refuse', 'timeout', 'hold' for a moderator, or
// 'report' and let through), the channels it reads ('all', 'only' these or
// all 'except' these) and the roles it skips. Whole words, or a trailing *
// for any ending; `loose` also catches dressed-up spellings. A null server
// is the instance's own filter, read in every server.
export const filters = pgTable('filters', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  words: jsonb('words').$type<string[]>().notNull().default([]),
  allowed: jsonb('allowed').$type<string[]>().notNull().default([]),
  loose: boolean('loose').notNull().default(true),
  action: text('action').$type<FilterAction>().notNull().default('refuse'),
  timeoutMinutes: integer('timeout_minutes').notNull().default(10),
  report: boolean('report').notNull().default(false),
  scope: text('scope').$type<FilterScope>().notNull().default('all'),
  channelIds: jsonb('channel_ids').$type<string[]>().notNull().default([]),
  exemptRoleIds: jsonb('exempt_role_ids').$type<string[]>().notNull().default([]),
  // The ready-made list it started from, and that list's version then
  preset: text('preset'),
  presetVersion: text('preset_version'),
  createdById: text('created_by_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('filters_server_idx').on(t.serverId, t.createdAt), index('filters_created_by_idx').on(t.createdById).where(sql`created_by_id is not null`)]) // (0185)

// A message held for a moderator (0.9.12) by a filter or a link rule. It
// is no message yet, so nothing that reads messages finds it: only its
// sender and the channel's moderators see it. Posted, it becomes a message
// (message_id); turned down, deleted by its sender or dropped after three
// days, the row stays as the record.
export const heldMessages = pgTable('held_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  authorId: text('author_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id'),
  nonce: text('nonce').notNull(),
  content: text('content').notNull(),
  // A forum post's title and tags
  title: text('title'),
  tagIds: jsonb('tag_ids').$type<string[]>().notNull().default([]),
  attachmentIds: jsonb('attachment_ids').$type<string[]>().notNull().default([]),
  // Its sender marked it Sensitive (0.9.18)
  sensitive: boolean('sensitive').notNull().default(false),
  heldBy: text('held_by').$type<'filter' | 'links'>().notNull(),
  filterId: uuid('filter_id'),
  filterName: text('filter_name').notNull(),
  // The filter's word that caught it, and how it was written in the message (null: a dressed-up spelling)
  word: text('word'),
  hit: text('hit'),
  status: text('status').$type<'waiting' | 'posted' | 'refused' | 'deleted' | 'dropped'>().notNull().default('waiting'),
  note: text('note'),
  messageId: uuid('message_id'),
  handledById: text('handled_by_id').references(() => user.id, { onDelete: 'set null' }),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('held_messages_server_idx').on(t.serverId, t.status, t.createdAt), index('held_messages_author_idx').on(t.authorId, t.channelId, t.status), index('held_messages_channel_idx').on(t.channelId), index('held_messages_handled_by_idx').on(t.handledById).where(sql`handled_by_id is not null`)]) // (0179, 0185)

// The instance's list of known scam sites (0.9.12), as fetched: one host a row.
export const scamSites = pgTable('scam_sites', { host: text('host').primaryKey() })

// A report (3.47, 4.7, 6.12): about a message or a person, from people, or
// from the word filters and spam limits. Server ones go to that server's
// moderators (scope 'server') until they pass one up; DMs, group DMs and
// profiles go to Instance admin (scope 'instance'). Everyone who reports
// the same thing while it's open joins the same report (report_reporters).
// `snapshot` keeps what was reported as it was: the message may be deleted.
export const reports = pgTable('reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  scope: text('scope').notNull(), // 'server' | 'instance'
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  // 'message' | 'user' (from people), 'filter' | 'spam' (automatic)
  kind: text('kind').notNull(),
  messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
  channelId: uuid('channel_id'),
  targetUserId: text('target_user_id').references(() => user.id, { onDelete: 'set null' }),
  reason: text('reason').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').notNull().default('open'), // 'open' | 'closed'
  outcome: text('outcome'), // 'acted' | 'dismissed'
  passedUpAt: timestamp('passed_up_at', { withTimezone: true }),
  passedUpById: text('passed_up_by_id').references(() => user.id, { onDelete: 'set null' }),
  handledById: text('handled_by_id').references(() => user.id, { onDelete: 'set null' }),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('reports_server_idx').on(t.serverId, t.status, t.createdAt), index('reports_scope_idx').on(t.scope, t.status, t.createdAt), index('reports_handled_by_idx').on(t.handledById).where(sql`handled_by_id is not null`), index('reports_passed_up_by_idx').on(t.passedUpById).where(sql`passed_up_by_id is not null`), index('reports_target_user_idx').on(t.targetUserId).where(sql`target_user_id is not null`), index('reports_message_idx').on(t.messageId).where(sql`message_id is not null`)]) // (0185)

export const reportReporters = pgTable('report_reporters', {
  reportId: uuid('report_id').notNull().references(() => reports.id, { onDelete: 'cascade' }),
  reporterId: text('reporter_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  details: text('details'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // A person reported (0.9.18): their profile as this reporter saw it when they last reported it (the picture copied to
  // reports/<report>/…, a key the report owns), every note this reporter added with its time, and when they last did
  profile: jsonb('profile').$type<ReporterProfile | null>(),
  notes: jsonb('notes').$type<{ text: string; at: string }[]>().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.reportId, t.reporterId] }), index('report_reporters_reporter_idx').on(t.reporterId)]) // (0185)

/** A person's profile as a reporter saw it (0.9.18). `image` is what their avatar was (a URL, a letter, or null);
 * `picture` the copy the report keeps of an uploaded one (a storage key under reports/), served to those handling it. */
export type ReporterProfile = { name: string; bio: string | null; image: string | null; picture: string | null; at: string }

// Things to tell someone once (3.50): shown as a notice when it happens,
// or when they're next here. 'report-reviewed' says their report was
// reviewed, and whether action was taken; never what, or by whom.
export const userNotices = pgTable('user_notices', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  text: text('text').notNull(),
  // What it carries besides the sentence (0.9.12): a held message turned down, with its text
  data: jsonb('data').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  seenAt: timestamp('seen_at', { withTimezone: true }),
}, (t) => [index('user_notices_user_idx').on(t.userId, t.seenAt)])

// Download your data (5.17): one zip at a time, made in the background,
// kept for 7 days.
export const dataExports = pgTable('data_exports', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('making'), // 'making' | 'ready' | 'failed'
  fileKey: text('file_key'),
  size: bigint('size', { mode: 'number' }),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readyAt: timestamp('ready_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // Written by the process making it every 5 minutes (fix round 1): one that stopped for an hour was cut off
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).defaultNow(),
}, (t) => [
  index('data_exports_user_idx').on(t.userId, t.createdAt),
  // One being made per person at a time (0.10.0 F7, S48)
  uniqueIndex('data_exports_one_making').on(t.userId).where(sql`status = 'making'`),
])

// Report a call problem (0.9.16): a diagnostic of one call, gathered on the
// device that was in it (how it connected, loss, round trip, devices, the
// app; never audio, video or anyone else's names), with the person's own
// words. For Instance admin → Call reports (Manage access); read once any
// Admin has opened the page with it on; deleted after 30 days.
export const callReports = pgTable('call_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Theirs alone: it goes with their account
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  // Where the call was, as it was named when sent (the channel may be renamed or deleted)
  channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'set null' }),
  serverName: text('server_name'),
  channelName: text('channel_name'),
  diagnostic: jsonb('diagnostic').$type<Record<string, unknown>>().notNull(),
  words: text('words'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, (t) => [index('call_reports_created_idx').on(t.createdAt), index('call_reports_user_idx').on(t.userId), index('call_reports_channel_idx').on(t.channelId).where(sql`channel_id is not null`)]) // (0179)

// Report a problem (0.9.19, part eleven): a sibling of the call report, for
// anything in the app. The person's words; the technical details their device
// gathered (version, app and system, window, theme, the page as a route with
// its ids taken out, the last few errors, scrubbed again here); and their last
// actions as kinds (no content, names or ids). For Instance admin → Problem
// reports (Manage access); read once any Admin has opened the page with it on;
// deleted after 30 days by the daily retention sweep (lib/retention.ts).
export const problemReports = pgTable('problem_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Theirs alone: it goes with their account
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  words: text('words').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull(),
  trail: jsonb('trail').$type<unknown[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, (t) => [index('problem_reports_created_idx').on(t.createdAt), index('problem_reports_user_idx').on(t.userId)])
