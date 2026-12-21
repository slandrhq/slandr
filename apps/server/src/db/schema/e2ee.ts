import { boolean, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'
import { channels } from './channels'

/**
 * End-to-end encryption (0.9.2): what the server keeps. Public keys, and
 * keys wrapped so that only a device or the recovery key opens them; never
 * anything it could read a message with. See @slandr/shared's e2ee.ts.
 */

/** A browser someone is signed in on, with its public key. */
export const e2eeDevices = pgTable('e2ee_devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  publicKey: text('public_key').notNull(),
  // Its MLS signature public key, once it has made its MLS identity (conversations need it)
  signatureKey: text('signature_key'),
  // 'active' | 'pending' | 'limited' | 'revoked' (0.10.0 E2: the account started over on another device)
  status: text('status').notNull().default('active'),
  // The newest backup key handed to this device when the account's key changed (0.10.0 E2-3, lib/e2ee/rotation.ts:
  // sealed to its own key, from the device that made the change); null when it has none waiting
  grant: text('grant'),
  // The sign-in it was made in: removing the device ends that session
  sessionId: text('session_id'),
  // The newest encrypted message format it reads (0.9.18, @slandr/shared's e2eeFormat.ts); 1 until it says
  reads: smallint('reads').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  // Revoked (0.10.0 E2): when the account started over, and the name of the device it started over on
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: text('revoked_by'),
  // Whether it signs each commit it posts (0.10.0 E3-3): true for every device made since, and for one from before once it
  // has posted one signed; while false it may still post unsigned
  signsCommits: boolean('signs_commits').notNull().default(true),
}, (t) => [index('e2ee_devices_user_idx').on(t.userId)])

/** An account's backup key, as the recovery key wraps it; there from the first time its person uses encryption. */
export const e2eeBackups = pgTable('e2ee_backups', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  wrapped: text('wrapped').notNull(),
  // SHA-256 of the verifier a device makes from the backup key
  verifierHash: text('verifier_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // When the recovery key in use was made
  recoveryCreatedAt: timestamp('recovery_created_at', { withTimezone: true }).notNull().defaultNow(),
  // Which backup key this is (0.10.0 E2-3): one more each time it changes (an active device removed, a new recovery key,
  // starting over)
  version: integer('version').notNull().default(1),
  // The account's device list, sealed under this version's key by a device that holds it (lib/e2ee/rotation.ts): the
  // devices the next change hands the new key to, and the keys before this one. Null until a device first writes it
  sealedList: text('sealed_list'),
})

export type E2eeDevice = typeof e2eeDevices.$inferSelect

/** MLS key packages a device published: each lets someone add that device to a conversation once. The last one is kept for whoever comes after. */
export const e2eeKeyPackages = pgTable('e2ee_key_packages', {
  id: uuid('id').primaryKey().defaultRandom(),
  deviceId: uuid('device_id').notNull().references(() => e2eeDevices.id, { onDelete: 'cascade' }),
  data: text('data').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('e2ee_key_packages_device_idx').on(t.deviceId)])

/**
 * Each stored key package's leaf HPKE key and init key (0.10.0 E3-3), unique across the instance: a package whose key is
 * another's is refused when it's put, and a commit whose path takes a stored package's key is refused. Rows go with
 * their package; a package from before gets its rows when it's claimed.
 */
export const e2eePackageKeys = pgTable('e2ee_package_keys', {
  key: text('key').primaryKey(),
  keyPackageId: uuid('key_package_id').notNull().references(() => e2eeKeyPackages.id, { onDelete: 'cascade' }),
}, (t) => [index('e2ee_package_keys_package_idx').on(t.keyPackageId)])

/** A conversation's MLS commits, one per epoch: the order every device applies them in. The server can't read them beyond what MLS leaves public. */
export const e2eeCommits = pgTable('e2ee_commits', {
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  epoch: integer('epoch').notNull(),
  deviceId: uuid('device_id'),
  data: text('data').notNull(),
  // 'commit', or 'restart' (0.10.0 E3-3): a restart is the first commit of a new generation of the group
  kind: text('kind').notNull().default('commit'),
  // The group's generation this commit belongs to (0.10.0 E3-3): 0 until the conversation's encryption is restarted
  generation: integer('generation').notNull().default(0),
  // A generation's first commit: its creator's own leaf HPKE key, as the creator gave it (0.10.0 E3-3); null otherwise
  leafKey: text('leaf_key'),
  // A restart's poster (0.10.0 E3-3 fix round 1): restarts are counted per person too; null for ordinary commits
  userId: text('user_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.epoch] }), index('e2ee_commits_restart_idx').on(t.channelId, t.epoch).where(sql`${t.kind} = 'restart'`)])

/**
 * One leaf of a conversation's MLS group as the instance records it (0.10.0 E3-3, @slandr/shared e2eeLeaves.ts): the
 * device and person its identity names (null when it doesn't parse), its signing key, its HPKE key (null where the
 * instance never saw it); null for a blank leaf.
 */
export type E2eeRecordLeaf = { d: string | null; u: string | null; s: string; h: string | null } | null

/**
 * The instance's record of who is in each encrypted conversation's MLS group (0.10.0 E3-3, S38): derived from the public
 * commits it keeps, kept in each commit's transaction, filled again by replaying the generation's commits when it's
 * missing or behind (a conversation from before the update, a row a database writer put in, a restore). `leaves` null:
 * unknown (a stored row that doesn't decode as a commit), and then only the shape checks apply until a restart.
 */
export const e2eeGroups = pgTable('e2ee_groups', {
  channelId: uuid('channel_id').primaryKey().references(() => channels.id, { onDelete: 'cascade' }),
  generation: integer('generation').notNull().default(0),
  // The server epoch of the generation's first commit
  since: integer('since').notNull().default(1),
  // The newest commit the record is at
  epoch: integer('epoch').notNull(),
  leaves: jsonb('leaves').$type<E2eeRecordLeaf[]>(),
  // The parent nodes' HPKE keys with those leaves (fix round 1): entry k is node 2k + 1 of the tree, null for a blank;
  // null when unknown
  parents: jsonb('parents').$type<(string | null)[]>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** An MLS welcome for a device a commit added: how it joins. */
export const e2eeWelcomes = pgTable('e2ee_welcomes', {
  id: uuid('id').primaryKey().defaultRandom(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull().references(() => e2eeDevices.id, { onDelete: 'cascade' }),
  // The epoch it joins at, and the key package of the device's that it was made for
  epoch: integer('epoch').notNull(),
  keyPackageId: uuid('key_package_id').notNull(),
  data: text('data').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('e2ee_welcomes_idx').on(t.channelId, t.deviceId, t.epoch), index('e2ee_welcomes_device_idx').on(t.deviceId)]) // (0185)

/** A conversation's key for one epoch, wrapped with an account's backup key: that account's way back to what was said then, from any of its devices. */
export const e2eeEpochKeys = pgTable('e2ee_epoch_keys', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  epoch: integer('epoch').notNull(),
  wrapped: text('wrapped').notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId, t.epoch] }), index('e2ee_epoch_keys_channel_idx').on(t.channelId)]) // (0179)

/**
 * A device's record of who could sign format 3 in a conversation (0.10.0 E3-5, migration 0164, decision E35-D1 (b)):
 * sealed by the device under the account's backup key (`version`), so a device of the account reading history from the
 * backup checks a message's signer at an epoch it didn't hold a tree for. One per device per conversation; `deviceId`
 * has no foreign key, so a removed device's record stays. Goes with the account or the conversation.
 */
export const e2eeSignerBooks = pgTable('e2ee_signer_books', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull(),
  version: integer('version').notNull(),
  wrapped: text('wrapped').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.channelId, t.deviceId] }), index('e2ee_signer_books_channel_idx').on(t.channelId)]) // (0179)

/**
 * A sealed event in an encrypted conversation (0.9.18): a reaction, a vote or a poll's result, sealed on a device like
 * a message and padded to one size. The server can't tell which it is, what it says or which message it's about; the
 * conversation's devices fetch them and count them. Its sender's go with their account.
 */
export const e2eeSealed = pgTable('e2ee_sealed', {
  id: uuid('id').primaryKey().defaultRandom(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  authorId: text('author_id').references(() => user.id, { onDelete: 'cascade' }),
  epoch: integer('epoch').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('e2ee_sealed_channel_idx').on(t.channelId, t.createdAt, t.id), index('e2ee_sealed_author_idx').on(t.authorId).where(sql`author_id is not null`)]) // (0185)
