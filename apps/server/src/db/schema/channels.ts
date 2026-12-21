import { sql } from 'drizzle-orm'
import { bigint, boolean, index, integer, pgEnum, pgTable, primaryKey, smallint, text, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { servers } from './servers'

// category (0.7.5): a named group of channels in the channel list, whose
// permissions its synced channels follow.
// 0.9.11: 'forum' (a channel of posts, each with its own replies) and 'stage' (a voice channel with an audience)
export const channelTypeEnum = pgEnum('channel_type', ['text', 'voice', 'video', 'pages', 'category', 'forum', 'stage'])

export const channels = pgTable('channels', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Null for a direct message (2.3): a channel of exactly two people, in
  // dm_participants, outside any server.
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: channelTypeEnum('type').notNull().default('text'),
  topic: text('topic'),
  position: integer('position').notNull().default(0),
  // The category it's in (0.7.5); null: above every category.
  parentId: uuid('parent_id').references((): AnyPgColumn => channels.id, { onDelete: 'set null' }),
  // Synced with its category: its permissions are the category's (0.7.5).
  // Changing its own unsyncs it.
  permissionsSynced: boolean('permissions_synced').notNull().default(true),
  // @everyone can't see it (4.1): a View channel deny for @everyone in its
  // permissions, kept here for the lock beside its name. The roles and
  // people let in are View channel allows (0.7.5).
  isPrivate: boolean('is_private').notNull().default(false),
  // A voice channel's limit on people at once (4.5); null is none.
  memberLimit: integer('member_limit'),
  // People talking at once (0.9.18, part seven): a voice channel's own number, 2 to 10 (null: off, the instance's
  // ceiling holds). Never above the instance's ceiling: the lower of the two holds.
  talkLimit: integer('talk_limit'),
  // Slow mode (4.9): seconds each person waits between messages (0: off).
  // Moderators aren't slowed.
  slowModeSeconds: integer('slow_mode_seconds').notNull().default(0),
  // The Discord channel it was imported from (0.9.10)
  discordChannelId: text('discord_channel_id'),
  // A forum (0.9.11): whether every post needs a tag, and how its list starts out ('activity' or 'newest').
  // Its guidelines are its topic; its tags are forum_tags.
  forumRequireTag: boolean('forum_require_tag').notNull().default(false),
  forumSort: text('forum_sort').notNull().default('activity'),
  // Its layout (0.9.18): 'list', or 'gallery' (each post shown by its first picture; a new post carries one), and where a
  // gallery's view starts ('masonry', 'grid', 'large' or 'list'); each person's own choice is gallery_views.
  forumLayout: text('forum_layout').notNull().default('list'),
  forumGalleryView: text('forum_gallery_view').notNull().default('masonry'),
  // Age-restricted (0.9.12): nothing in it is shown to an account that hasn't said it is 18 or older
  ageRestricted: boolean('age_restricted').notNull().default(false),
  // A DM's two people, sorted and joined ("idA:idB"), so there's only one
  // conversation per pair.
  dmKey: text('dm_key').unique(),
  // A group DM (2.8): no server, no dm_key, up to 10 people in
  // dm_participants. Its name is `name` ('' until someone names it), and
  // the person who manages it (renames, removes people) is owner_id.
  isGroup: boolean('is_group').notNull().default(false),
  // A DM's end-to-end encryption (0.9.2): 'off', 'waiting' (asked for, but someone in it has no keys yet) or 'on'
  encryption: text('encryption').notNull().default('off'),
  // The encrypted message format it writes once it has written the newer one (0.9.18): it never goes back down
  e2eeFormat: smallint('e2ee_format').notNull().default(1),
  // The sealed event of its last turn-off (0.10.0 E3-4, migration 0162): an e2ee_sealed id, with no foreign key on purpose
  // (fix round 1): a row gone with its author's erased account leaves the id, and the devices say they can't check it.
  // Null when it's on, and for a turn-off before the update
  e2eeOffEvent: uuid('e2ee_off_event'),
  // The group's epoch when it was last turned on (0.10.0 E3-4 fix round 3, R4-B1, migration 0162): a turn-off sealed at
  // that epoch or before is refused, and devices there make one commit, so a turn-off stored before it never counts again
  e2eeOnEpoch: integer('e2ee_on_epoch').notNull().default(0),
  ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // A server's channels, and a category's (1.0.x, migration 0184): before them every read or write that named a server's
  // or a category's channels read every channel on the instance, DMs included. Neither holds `position`, so a reorder Postgres
  // writes in place (a HOT update) adds no index entry; one it can't, and a move between categories, do.
  index('channels_server_idx').on(t.serverId),
  index('channels_parent_idx').on(t.parentId).where(sql`parent_id is not null`),
  index('channels_owner_idx').on(t.ownerId).where(sql`owner_id is not null`), // (0185)
])

// The people in a direct message (2.3): two, or up to 10 in a group (2.8).
export const dmParticipants = pgTable('dm_participants', {
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  // Who's been in a group longest takes over when its manager leaves.
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  // Muted for this person (0.9.18): no notification, sound or push, and no count toward the badge, until then; far
  // in the future (MUTED_FOREVER) means until they turn it back on.
  mutedUntil: timestamp('muted_until', { withTimezone: true }),
  // Closed by this person (0.9.18): off their list until someone writes in it after this, or they open it again.
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index('dm_participants_user_idx').on(t.userId)]) // (0185)

// Per-channel permissions (0.7.5): for a role (subject_id is its id) or a
// person (their user id), the permissions allowed and denied in this channel
// (or category) on top of what their roles give them server-wide. @everyone
// first, then their roles (a deny beats an allow), then the person.
export const channelOverrides = pgTable('channel_overrides', {
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  subjectId: text('subject_id').notNull(),
  allow: bigint('allow', { mode: 'bigint' }).notNull().default(sql`0`),
  deny: bigint('deny', { mode: 'bigint' }).notNull().default(sql`0`),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.kind, t.subjectId] })])

// Categories each person has folded (0.7.5), so every device shows them so.
export const categoryFolds = pgTable('category_folds', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  categoryId: uuid('category_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.userId, t.categoryId] }), index('category_folds_category_idx').on(t.categoryId)]) // (0179)

// Voice channels each person shows as avatars only (0.7.7), on every device.
export const voiceCompact = pgTable('voice_compact', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId] }), index('voice_compact_channel_idx').on(t.channelId)]) // (0179)

// The view each person keeps in a gallery (0.9.18): 'masonry', 'grid', 'large' or 'list', on every device. None: the
// forum's own (channels.forum_gallery_view).
export const galleryViews = pgTable('gallery_views', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  view: text('view').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId] }), index('gallery_views_channel_idx').on(t.channelId)]) // (0179)

// Channel moderators (4.1): they delete anyone's messages in this channel
// only, and always see it.
export const channelModerators = pgTable('channel_moderators', {
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index('channel_moderators_user_idx').on(t.userId)]) // (0185)

// How far each person has read in each channel: the created_at of the
// newest message when they last had it open. No row means nothing read since
// they joined the server, so unread counts from their join time.
export const channelReads = pgTable('channel_reads', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId] }), index('channel_reads_channel_idx').on(t.channelId)]) // (0179)

export type Channel = typeof channels.$inferSelect
export type NewChannel = typeof channels.$inferInsert
