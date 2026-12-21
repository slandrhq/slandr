import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'
import { channels } from './channels'
import type { BannerDesign, SafetyRules } from '@slandr/shared'

// Settings locked by an instance Admin (0.9.0): one row per lock, for a
// server (server_id) or as the default for every server (null). The value's
// shape depends on the key (shared's LockValueSchemas).
export const settingLocks = pgTable('setting_locks', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull().default({}),
  reason: text('reason'),
  lockedBy: text('locked_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('setting_locks_scope_key_idx').on(sql`coalesce(${t.serverId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.key),
  index('setting_locks_server_idx').on(t.serverId),
  index('setting_locks_locked_by_idx').on(t.lockedBy).where(sql`locked_by is not null`), // (0185)
])

/** What the last look at someone's Discord membership of an imported server found (0.9.10). */
export interface DiscordRolesLook {
  at: string
  state: 'granted' | 'none' | 'not-member' | 'needs-scope'
  /** The roles here that match their roles there, by name */
  roles: string[]
}

export const servers = pgTable('servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  iconUrl: text('icon_url'),
  // A made icon (4.1): letters or a symbol on a color (null: the initials, and
  // the old accent tile), and whether it or the uploaded image shows (null:
  // the image when there is one).
  iconColor: text('icon_color'),
  iconLabel: text('icon_label'),
  iconStyle: text('icon_style'),
  // Posting needs a confirmed email; only counts while the instance's
  // verification is 'servers'.
  requireVerifiedEmail: boolean('require_verified_email').notNull().default(false),
  // Safety (4.8). New members read for this many minutes before posting
  // (0: off), and optionally until they've confirmed their email.
  newMemberWaitMinutes: integer('new_member_wait_minutes').notNull().default(0),
  newMemberNeedsEmail: boolean('new_member_needs_email').notNull().default(false),
  // People talking at once (0.9.18, part seven): what a new voice channel's own number starts at (null: off)
  talkLimitDefault: integer('talk_limit_default'),
  // Spam limits: too much at once gets a 10-minute timeout and a report.
  spamLimits: boolean('spam_limits').notNull().default(true),
  // Lockdown: every invite and new join paused while set.
  lockedDownAt: timestamp('locked_down_at', { withTimezone: true }),
  // When the server's own link was last set (0.9.2): it changes at most once a day
  vanityChangedAt: timestamp('vanity_changed_at', { withTimezone: true }),
  lockedDownBy: text('locked_down_by').references(() => user.id, { onDelete: 'set null' }),
  // 0.9.12. A lockdown that started by itself lifts by itself then (null: when a moderator lifts it). A raid
  // spotted (a burst of joins) and how many joined, until a moderator puts the alert away or a lockdown is lifted.
  lockedDownUntil: timestamp('locked_down_until', { withTimezone: true }),
  raidAt: timestamp('raid_at', { withTimezone: true }),
  raidCount: integer('raid_count').notNull().default(0),
  // The numbers the spam limits and a raid are judged by, and the link rules: what the server changed (shared's SafetyRules)
  safetyRules: jsonb('safety_rules').$type<SafetyRules>().notNull().default({}),
  // Onboarding (0.7.3): shown as steps to people who join, and as Welcome
  // and rules in the server menu. The rules are Markdown; with
  // rules_required, members accept a version of them before posting.
  // rules_news_at: the last change editors let everyone know about.
  onboardingEnabled: boolean('onboarding_enabled').notNull().default(false),
  // Categories (0.7.5): its default ones (Text channels, Voice channels, Pages)
  // were made, so a server that deletes them isn't given them again.
  categoriesSetUp: boolean('categories_set_up').notNull().default(false),
  welcome: text('welcome').notNull().default(''),
  rules: text('rules').notNull().default(''),
  rulesRequired: boolean('rules_required').notNull().default(false),
  rulesVersion: integer('rules_version').notNull().default(0),
  rulesNewsAt: timestamp('rules_news_at', { withTimezone: true }),
  rulesChangeNote: text('rules_change_note'),
  // Call capacity (0.9.0): this server's own limits, set by an instance
  // Admin (Instance admin → Servers); null takes the instance's default.
  callPeopleLimit: integer('call_people_limit'),
  callCamerasLimit: integer('call_cameras_limit'),
  callScreensLimit: integer('call_screens_limit'),
  cameraQualityLimit: text('camera_quality_limit'),
  screenQualityLimit: text('screen_quality_limit'),
  voiceQualityLimit: text('voice_quality_limit'),
  // The question above the roles people pick, and the channels to start in (ids, in order).
  pickQuestion: text('pick_question').notNull().default(''),
  // Moved from Discord (0.9.10): the Discord server it came from, so a member's roles there
  // can be matched at their sign-in, and the server found by people who were in it.
  discordGuildId: text('discord_guild_id'),
  // Public (0.9.10): listed on Find a server and the instance's front page, joined without an
  // invite. The Principal asks and an Admin decides; a Principal who is an Admin turns it on. The
  // last decision and its reason stay for the Principal to read.
  public: boolean('public').notNull().default(false),
  publicSince: timestamp('public_since', { withTimezone: true }),
  publicAskedAt: timestamp('public_asked_at', { withTimezone: true }),
  publicOutcome: text('public_outcome'), // 'declined' | 'removed' | null
  publicNote: text('public_note'),
  publicDecidedBy: text('public_decided_by').references(() => user.id, { onDelete: 'set null' }),
  publicDecidedAt: timestamp('public_decided_at', { withTimezone: true }),
  // "48 members" on its card, at the Principal's choice
  showMemberCount: boolean('show_member_count').notNull().default(true),
  // Marked by an Admin: off the signed-out front page
  ageRestricted: boolean('age_restricted').notNull().default(false),
  // A banner (0.9.18): one 3 : 1 picture, on its page, its cards and as its preview, and at the top of its channel list
  // when banner_in_app is on. A public server's own search title, description and preview image (null: its name,
  // description, and the card below), and whether search engines are asked to leave its page alone (18+ servers
  // always are). The card is the image it draws itself (lib/serverCard.ts), made again whenever card_key, a digest
  // of what it's drawn from, no longer matches.
  bannerUrl: text('banner_url'),
  bannerInApp: boolean('banner_in_app').notNull().default(false),
  // A banner made in the app (0.9.21), kept beside an uploaded one, which wins
  bannerDesign: jsonb('banner_design').$type<BannerDesign>(),
  searchTitle: text('search_title'),
  searchDescription: text('search_description'),
  searchImage: text('search_image'),
  searchHidden: boolean('search_hidden').notNull().default(false),
  cardUrl: text('card_url'),
  cardKey: text('card_key'),
  startChannelIds: jsonb('start_channel_ids').$type<string[]>().notNull().default([]),
  // Its own theme (0.9.18, part ten): light, dark, midnight, instance:<id> or server:<id> (shared's ServerThemeRef); null
  // is each member's own. The partner, of the other kind, for members whose own theme is that kind.
  theme: text('theme'),
  themePartner: text('theme_partner'),
  // A demo server (0.9.19): marked by an instance admin holding Public servers (Instance admin → Servers), never by its
  // own settings; the Demo tag beside its name wherever it shows. The help channel, optional, is where a real person
  // answers, which its demo accounts' cards point to. Who marked it is in the audit log, not here.
  demoAt: timestamp('demo_at', { withTimezone: true }),
  demoHelpChannelId: uuid('demo_help_channel_id').references((): AnyPgColumn => channels.id, { onDelete: 'set null' }),
  ownerId: text('owner_id').notNull().references(() => user.id),
  // What the server calls its owner (0.9.20): null is "Principal", in each person's language; a chosen title ("President",
  // "Captain") shows as typed. Set by the Principal alone, on their entry in Server settings → Roles; it stays with the
  // server through a transfer.
  ownerTitle: text('owner_title'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('servers_discord_guild_idx').on(t.discordGuildId), index('servers_public_idx').on(t.public),
  index('servers_owner_idx').on(t.ownerId), index('servers_locked_down_by_idx').on(t.lockedDownBy).where(sql`locked_down_by is not null`), // (0179)
  index('servers_public_decided_by_idx').on(t.publicDecidedBy).where(sql`public_decided_by is not null`), // (0179)
  index('servers_demo_help_channel_idx').on(t.demoHelpChannelId).where(sql`demo_help_channel_id is not null`), // (0179)
])

export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  // 64-bit (0.7.5): a bigint in JavaScript, a decimal string in JSON
  permissions: bigint('permissions', { mode: 'bigint' }).notNull().default(sql`0`),
  color: text('color'),
  position: integer('position').notNull().default(0),
  // People can pick it for themselves (onboarding, 0.7.3). Never set on a
  // role with moderation or management permissions (canBePicked).
  pickable: boolean('pickable').notNull().default(false),
  // Anyone who can post may @mention it (0.7.5); otherwise only those with
  // Mention everyone.
  mentionable: boolean('mentionable').notNull().default(false),
  // The Discord role it was imported from (0.9.10)
  discordRoleId: text('discord_role_id'),
  // Which of the roles a server is seeded with it is (0.9.21: 'provost', 'proctor'), whatever it's called now, so
  // Slandr finds it by what it is (a transfer's outgoing owner keeps the Provost); one of each a server at most
  seeded: text('seeded').$type<'provost' | 'proctor'>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // A server's roles (1.0.x, migration 0184): before it, a server's roles and its @everyone (read for every message
  // sent) were found by reading up to every role on the instance.
  index('roles_server_idx').on(t.serverId),
  // As migration 0140 made them
  uniqueIndex('roles_seeded_unique').on(t.serverId, t.seeded).where(sql`${t.seeded} is not null`),
  check('roles_seeded_check', sql`${t.seeded} IN ('provost', 'proctor')`),
])

// Composite keys make a membership (and a role grant) unique, so two
// concurrent invite accepts can't create duplicate rows.
export const serverMembers = pgTable('server_members', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  // The invite's code they came in by (0.9.12; null: a public server's door, Discord, or before then)
  joinedVia: text('joined_via'),
  // Roles that followed this person from Discord (0.9.10): the last look, for the welcome page and Security
  discordRoles: jsonb('discord_roles').$type<DiscordRolesLook>(),
  // Timed out (3.49): reads, but doesn't post, react, join calls or speak
  // until then. Set by a moderator or by the spam limits.
  timedOutUntil: timestamp('timed_out_until', { withTimezone: true }),
  // Onboarding (0.7.3): when they finished or closed the steps (null: shown
  // when they open the server), the rules version they accepted, and when
  // they last read Welcome and rules.
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  rulesAcceptedVersion: integer('rules_accepted_version'),
  rulesSeenAt: timestamp('rules_seen_at', { withTimezone: true }),
  // Where this server sits in their server list (0.7.7), on every device;
  // null (a server joined since they last ordered them) goes at the end.
  position: integer('position'),
  // Their profile in this server (0.7.7), shown only here; null: the
  // account's own. Set by themselves with Change nickname, or by someone
  // with Manage nicknames above them.
  nickname: text('nickname'),
  avatar: text('avatar'),
  banner: text('banner'),
  bannerColor: text('banner_color'),
  // This server's own made banner for them (0.9.21)
  bannerDesign: jsonb('banner_design').$type<BannerDesign>(),
  bio: text('bio'),
  // Use my theme here (0.9.18, part ten): when they chose to see this server in their own theme; null, in what it wears
  ownThemeAt: timestamp('own_theme_at', { withTimezone: true }),
}, (t) => [
  primaryKey({ columns: [t.userId, t.serverId] }),
  // A server's members (0.9.0): every list and count asks by server
  index('server_members_server_idx').on(t.serverId),
])

export const memberRoles = pgTable('member_roles', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
}, (t) => [
  primaryKey({ columns: [t.userId, t.roleId] }),
  // Someone's roles in a server (0.9.0): each member's top role and color
  index('member_roles_server_idx').on(t.serverId, t.userId),
  index('member_roles_role_idx').on(t.roleId), // (0179)
])

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  // Null for an instance invite: it creates an account without joining any
  // server (Access page). Server invite routes always filter by server id.
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  createdById: text('created_by_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  // Where the new member lands; if the channel is deleted they land in the
  // server's first channel instead.
  channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'set null' }),
  maxUses: integer('max_uses'),
  // Made by an Admin or the Creator: an account created with it is a Host
  // (can own servers) instead of a User.
  grantsHost: boolean('grants_host').notNull().default(false),
  // A host invite made since 0.9.20 (0137) also makes a User who already has an account a Host; one made before keeps
  // its old meaning (a new account only). Every invite made now is true.
  reachesUsers: boolean('reaches_users').notNull().default(true),
  useCount: integer('use_count').notNull().default(0),
  // Accounts made through it (0.10.0, migration 0146), for Access's limit on each server invite; from 0146 on
  signUps: integer('sign_ups').notNull().default(0),
  // A group invite (0.10.0 k4c, migration 0161; S122): ticked "for a group signing up together" when made, with max uses.
  // Only such an invite lifts a sign-up address's hourly count (lib/invites.ts's groupInvite). False on every invite
  // made before 0161.
  forGroup: boolean('for_group').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // A public server's own way in (0.9.10): made when it goes public, gone when it stops, never
  // listed with the server's invites. Its page sends a stranger here to sign up and land there.
  publicJoin: boolean('public_join').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // The server's own link (0.9.2): its code is a word the server chose.
  // One per server, never listed with the others, made in the Principal's name.
  vanity: boolean('vanity').notNull().default(false),
}, (t) => [
  uniqueIndex('invites_vanity_idx').on(t.serverId).where(sql`${t.vanity}`),
  // The daily retention sweep finds long-expired ones by it (0.9.19, migration 0131)
  index('invites_expires_at_idx').on(t.expiresAt),
  index('invites_channel_idx').on(t.channelId).where(sql`channel_id is not null`), // (0179)
  index('invites_server_idx').on(t.serverId).where(sql`server_id is not null`), // (0179)
  index('invites_created_by_idx').on(t.createdById), // (0185)
])

// A join held for an account (0.10.0, F4 fix round 5, migration 0149): a sign-up through an 18+ server's invite takes the
// invite's use and makes the account, but doesn't join (a new account hasn't said it's 18 or older). The place is the
// account's alone: once it says so, accepting that invite joins it, used up or expired since, without taking another
// use; any join of that server clears it. One per account (an account is made by one invite); it goes with the account,
// the invite or the server, and lapses 30 days after the sign-up (HELD_JOIN_DAYS, lib/invites.ts).
export const heldJoins = pgTable('held_joins', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  inviteId: uuid('invite_id').notNull().references(() => invites.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('held_joins_server_idx').on(t.serverId), index('held_joins_invite_idx').on(t.inviteId)]) // (0179, 0185)

export type Server = typeof servers.$inferSelect
export type Role = typeof roles.$inferSelect
export type ServerMember = typeof serverMembers.$inferSelect
export type Invite = typeof invites.$inferSelect

// Handing a server to someone else (4.4). The recipient has to accept; until
// then the current owner stays Principal and can cancel. At most one pending
// request per server (partial unique index in migration 0008).
export const ownershipTransfers = pgTable('ownership_transfers', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  fromUserId: text('from_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  toUserId: text('to_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  // pending, accepted, declined, cancelled
  status: text('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // The role the outgoing Principal keeps (0.9.21, migration 0141), given when it's accepted: null with keepNone false
  // means the role they chose was deleted meanwhile (keepRoleName still names it), so they get none
  keepRoleId: uuid('keep_role_id').references(() => roles.id, { onDelete: 'set null' }),
  keepRoleName: text('keep_role_name'),
  keepNone: boolean('keep_none').notNull().default(false),
}, (t) => [uniqueIndex('ownership_transfers_one_pending').on(t.serverId).where(sql`${t.status} = 'pending'`), index('ownership_transfers_server_idx').on(t.serverId), index('ownership_transfers_keep_role_idx').on(t.keepRoleId).where(sql`keep_role_id is not null`), index('ownership_transfers_from_user_idx').on(t.fromUserId), index('ownership_transfers_to_user_idx').on(t.toUserId)]) // (0179, 0185, 0185)

export type OwnershipTransfer = typeof ownershipTransfers.$inferSelect

// How much of a server reaches you as notifications (5.6): all, mentions or
// nothing. No row means the default (mentions).
export const notificationSettings = pgTable('notification_settings', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  level: text('level').notNull().default('mentions'),
  // @everyone and @here, and mentions of your roles, don't count here (0.7.5)
  ignoreEveryone: boolean('ignore_everyone').notNull().default(false),
  ignoreRoles: boolean('ignore_roles').notNull().default(false),
  // Muted (0.7.5): nothing from the server notifies you or shows a dot until
  // then; far in the future means until you turn it back on.
  mutedUntil: timestamp('muted_until', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.userId, t.serverId] }), index('notification_settings_server_idx').on(t.serverId)]) // (0179)

// A channel's own notifications for someone (0.7.5): its level instead of
// the server's (null: the server's), and muted until when.
export const channelNotifications = pgTable('channel_notifications', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  level: text('level'),
  mutedUntil: timestamp('muted_until', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId] }), index('channel_notifications_channel_idx').on(t.channelId)]) // (0179)

// A server's own emoji (0.7.7): :name: in its messages and reactions, only
// there. Stored small as WebP (animated ones stay animated).
export const serverEmoji = pgTable('server_emoji', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  animated: boolean('animated').notNull().default(false),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  // Brought in by an import (0.9.19): 'discord' or 'archive'; null for one uploaded here
  importedFrom: text('imported_from').$type<'discord' | 'archive'>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('server_emoji_name_idx').on(t.serverId, t.name), index('server_emoji_created_by_idx').on(t.createdBy).where(sql`created_by is not null`)]) // (0185)

// A server's own GIFs (0.7.7), in its GIF picker; added and removed with
// Manage emoji and GIFs. Stored as animated WebP.
export const serverGifs = pgTable('server_gifs', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  alt: text('alt').notNull().default(''),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('server_gifs_server_idx').on(t.serverId), index('server_gifs_created_by_idx').on(t.createdBy).where(sql`created_by is not null`)]) // (0179, 0185)

// Your GIFs (0.7.7): uploaded, or saved from a message (a copy, so it stays
// when the message or the server's GIF goes). Klipy's can't be kept.
export const savedGifs = pgTable('saved_gifs', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  // Where it was saved from (its address in the message), so the star shows as saved
  source: text('source'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('saved_gifs_user_idx').on(t.userId)]) // (0185)

// Scheduled events (0.9.11): something happening in a server at a time, in
// a stage, a voice channel or a place outside Slandr. One-off; Duplicate
// makes the next one. People mark Interested and are told when it starts
// (notified_at: once). Cancelling deletes the row.
export const serverEvents = pgTable('server_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  // 'stage' or 'voice' (channel_id is where), or 'place' (place says where)
  kind: text('kind').notNull(),
  channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'set null' }),
  place: text('place'),
  // The people who marked it Interested were told it started
  notifiedAt: timestamp('notified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('server_events_server_idx').on(t.serverId, t.startsAt), index('server_events_channel_idx').on(t.channelId).where(sql`channel_id is not null`), index('server_events_created_by_idx').on(t.createdBy).where(sql`created_by is not null`)]) // (0179, 0185)

export const serverEventInterest = pgTable('server_event_interest', {
  eventId: uuid('event_id').notNull().references(() => serverEvents.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('server_event_interest_user_idx').on(t.userId)]) // (0185)

// A server's soundboard sounds (0.9.11): short audio (5 seconds and 1 MB at
// most) played into a call from a button. Added, renamed and removed with
// Manage emoji; played with Use soundboard.
export const serverSounds = pgTable('server_sounds', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  durationMs: integer('duration_ms').notNull(),
  bytes: integer('bytes').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('server_sounds_server_idx').on(t.serverId, t.createdAt), index('server_sounds_created_by_idx').on(t.createdBy).where(sql`created_by is not null`)]) // (0185)


/**
 * A public server's tour video (0.9.19): one per server, shown under Join on its page and marked on its cards while
 * it's public. The video and its poster are /media/tours/<server>/<random>.<mp4|webm|webp> (lib/media.ts); the poster
 * starts as the video lane's cover and may be a frame or a picture chosen later (poster_at_ms: the frame's time, null
 * for the cover or a picture). Its own table, so nothing that sends a server's row sends it.
 */
export const serverTours = pgTable('server_tours', {
  serverId: uuid('server_id').primaryKey().references(() => servers.id, { onDelete: 'cascade' }),
  videoUrl: text('video_url').notNull(),
  posterUrl: text('poster_url').notNull(),
  contentType: text('content_type').notNull(),
  durationMs: integer('duration_ms').notNull(),
  width: integer('width'),
  height: integer('height'),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  codec: text('codec'),
  fileName: text('file_name'),
  posterAtMs: integer('poster_at_ms'),
  uploadedBy: text('uploaded_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('server_tours_uploaded_by_idx').on(t.uploadedBy).where(sql`uploaded_by is not null`)]) // (0185)
export type ServerTourRow = typeof serverTours.$inferSelect
