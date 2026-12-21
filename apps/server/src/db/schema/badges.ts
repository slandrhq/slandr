import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Accent, BuiltinBadge } from '@slandr/shared'
import { user } from './auth'
import { serverMembers, servers } from './servers'

// Badges (0.9.19, part nine, migration 0129): the instance's (serverId null) and each server's. The four built in are
// seeded rows (builtin set; their name and look come from shared's BUILTIN_BADGES, their description is the instance's
// own words or null for shared's); a made one has an icon and a colour, or a picture (/media/badges/...), never both.
export const badges = pgTable('badges', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  builtin: text('builtin').$type<BuiltinBadge>(),
  name: text('name').notNull(),
  description: text('description'),
  icon: text('icon'),
  colour: text('colour').$type<Accent>(),
  picture: text('picture'),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('badges_builtin_instance', sql`${t.builtin} IS NULL OR ${t.serverId} IS NULL`),
  check('badges_builtin_kind', sql`${t.builtin} IS NULL OR ${t.builtin} IN ('founder', 'bug_hunter', 'staff', 'years')`),
  check('badges_look', sql`${t.builtin} IS NOT NULL OR (${t.icon} IS NOT NULL AND ${t.colour} IS NOT NULL AND ${t.picture} IS NULL) OR (${t.icon} IS NULL AND ${t.colour} IS NULL AND ${t.picture} IS NOT NULL)`),
  uniqueIndex('badges_builtin_idx').on(t.builtin).where(sql`builtin IS NOT NULL`),
  uniqueIndex('badges_name_idx').using('btree', sql`coalesce(${t.serverId}::text, 'instance')`, sql`lower(${t.name})`),
  index('badges_server_idx').on(t.serverId),
  index('badges_created_by_idx').on(t.createdBy).where(sql`created_by is not null`), // (0185)
])

// A badge given by hand: when, by whom, and when its holder saw it (their dashboard's line). serverId is the badge's,
// copied by a trigger on every write (migration 0129, badge_holders_server): with the membership key, a server's badge
// goes with the membership however it ends (null skips the key, so the instance's stay), and a second trigger
// (badge_holders_unhide) takes its badge_hidden row with it. Bots, webhooks and demo accounts are never given one; a
// holding kept from before is left out (and can still be taken).
export const badgeHolders = pgTable('badge_holders', {
  badgeId: uuid('badge_id').notNull().references(() => badges.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id'),
  givenBy: text('given_by').references(() => user.id, { onDelete: 'set null' }),
  givenAt: timestamp('given_at', { withTimezone: true }).notNull().defaultNow(),
  seenAt: timestamp('seen_at', { withTimezone: true }),
}, (t) => [
  primaryKey({ name: 'badge_holders_pk', columns: [t.badgeId, t.userId] }),
  foreignKey({ name: 'badge_holders_member_fk', columns: [t.userId, t.serverId], foreignColumns: [serverMembers.userId, serverMembers.serverId] }).onDelete('cascade'),
  index('badge_holders_user_idx').on(t.userId),
  index('badge_holders_given_by_idx').on(t.givenBy).where(sql`given_by is not null`), // (0185)
])

// A badge its holder keeps off their card (Profile → Your badges). Staff is shown whatever this says while it's theirs.
export const badgeHidden = pgTable('badge_hidden', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  badgeId: uuid('badge_id').notNull().references(() => badges.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ name: 'badge_hidden_pk', columns: [t.userId, t.badgeId] }), index('badge_hidden_badge_idx').on(t.badgeId)]) // (0185)
