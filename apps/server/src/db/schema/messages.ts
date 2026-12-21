import { sql } from 'drizzle-orm'
import { bigint, boolean, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'
import type { GroupEvent, VideoFailReason, VideoJobState } from '@slandr/shared'
import { user } from './auth'
import { channels } from './channels'
import { servers } from './servers'
import { pages } from './pages'

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

export const messages = pgTable('messages', {
  // Time-ordered (UUIDv7, 0.7.6), so new rows land at the end of the index.
  // uuidv7() is Postgres 18's; migration 0050 adds it for 16.
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  nonce: uuid('nonce').unique(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  // Nullable so messages survive account deletion (shown as "Deleted User").
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  // An imported message (0.9.2) has no account behind it: the name its
  // author had where it came from, shown in place of "Deleted User".
  importedAuthor: text('imported_author'),
  // A reply in a thread (3.2): the message it replies to, always a
  // top-level one in the same channel. Replies stay out of the channel's
  // history and activity.
  parentId: uuid('parent_id').references((): AnyPgColumn => messages.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  // End-to-end encrypted (0.9.2): the epoch whose key encrypted `content`, which is then ciphertext the server can't read
  e2eeEpoch: integer('e2ee_epoch'),
  // Posted by an instance Admin in the Moderator view (6.3), not as a
  // member: shown in red.
  viaAdmin: boolean('via_admin').notNull().default(false),
  // Held for a moderator before it was posted (0.9.12): when it was really sent
  heldSentAt: timestamp('held_sent_at', { withTimezone: true }),
  // Pinned (3.1): when and by whom; null when it isn't. Turning replies
  // off locks its thread while it stays pinned.
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
  pinnedBy: text('pinned_by').references(() => user.id, { onDelete: 'set null' }),
  repliesLocked: boolean('replies_locked').notNull().default(false),
  // Its thread is locked (0.9.11, Manage threads): no more replies, pinned or not. A forum's post is locked this way.
  threadLockedAt: timestamp('thread_locked_at', { withTimezone: true }),
  threadLockedBy: text('thread_locked_by').references(() => user.id, { onDelete: 'set null' }),
  // Its sender took its link previews away (3.21).
  previewsHidden: boolean('previews_hidden').notNull().default(false),
  // Sensitive (0.9.18): its pictures are blurred until someone chooses Show. Its sender's switch, set or cleared later by
  // anyone with Manage threads or Manage messages.
  sensitive: boolean('sensitive').notNull().default(false),
  // A group DM event (2.8), shown as a line instead of a message: its
  // author did it. { kind: 'started' | 'added' | 'removed' | 'left' |
  // 'renamed', userIds?: the people it's about, name?: the new name }.
  event: jsonb('event').$type<GroupEvent>(),
  editedAt: timestamp('edited_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Search (3.4): the words of the message, in any language (no stemming),
  // kept up to date by Postgres.
  search: tsvector('search').generatedAlwaysAs(sql`to_tsvector('simple', content)`),
}, (t) => [
  index('messages_parent_idx').on(t.parentId, t.createdAt),
  index('messages_pinned_idx').on(t.channelId, t.pinnedAt).where(sql`pinned_at is not null`),
  index('messages_search_idx').using('gin', t.search),
  index('messages_channel_created_idx').on(t.channelId, t.createdAt),
  // (0.10.0 E3-5 fix round 1, migration 0165) Deleted encrypted messages in the history's order: GET /api/dms/:channelId/deleted
  // (the migration also INCLUDEs author_id, which Drizzle's builder can't say)
  index('messages_e2ee_deleted_idx').on(t.channelId, t.createdAt, t.id).where(sql`deleted_at is not null and e2ee_epoch is not null`),
  // (0.10.0 E3-4, migration 0162: a conversation's newest encryption line, read while it isn't encrypted)
  index('messages_encryption_line_idx').on(t.channelId, t.createdAt).where(sql`(event->>'kind') in ('unencrypted', 'encrypted', 'encryption-waiting')`),
  // (1.0.0, migration 0172) Whether a conversation holds any encrypted message (GET /api/dms's hasSealed), without reading
  // through its plain ones
  index('messages_sealed_idx').on(t.channelId).where(sql`e2ee_epoch is not null and deleted_at is null`),
  // Someone's own messages (0.9.13): the threads they started or replied in, for the lists of threads they follow
  index('messages_author_idx').on(t.authorId, t.parentId),
  index('messages_pinned_by_idx').on(t.pinnedBy).where(sql`pinned_by is not null`), // (0185)
  index('messages_thread_locked_by_idx').on(t.threadLockedBy).where(sql`thread_locked_by is not null`), // (0185)
])

// How far each participant has read a thread (the unseen dot on "N
// replies"). Posting in a thread counts as reading it.
export const threadReads = pgTable('thread_reads', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.parentId] }), index('thread_reads_parent_idx').on(t.parentId)]) // (0185)

// A file in a message (3.18, 3.19). Uploaded first (message_id null until it
// goes out with a message; unsent ones are removed after a day), stored under
// storage_key, and only ever served to people who can read the message.
/**
 * A forwarded message (0.9.11): the message is the forwarder's own (its
 * content is what they said with it, its files are copies), and this is
 * the copy of what they forwarded. The source is kept while it exists, so
 * the people who can see it can open the original.
 */
export const messageForwards = pgTable('message_forwards', {
  messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  sourceMessageId: uuid('source_message_id').references((): AnyPgColumn => messages.id, { onDelete: 'set null' }),
  sourceChannelId: uuid('source_channel_id').references(() => channels.id, { onDelete: 'set null' }),
  // Who wrote it, and their name then (shown once the account is gone)
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  authorName: text('author_name').notNull(),
  // What it said, with its mentions written out as plain names: a forward mentions nobody
  content: text('content').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
}, (t) => [
  index('message_forwards_source_idx').on(t.sourceMessageId).where(sql`source_message_id is not null`),
  index('message_forwards_source_channel_idx').on(t.sourceChannelId).where(sql`source_channel_id is not null`), // (0179)
  index('message_forwards_author_idx').on(t.authorId).where(sql`author_id is not null`), // (0185)
])

export const attachments = pgTable('attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  messageId: uuid('message_id').references(() => messages.id, { onDelete: 'cascade' }),
  // A picture or file uploaded to a page (0.9.6), not to a message: kept while the page is
  pageId: uuid('page_id').references((): AnyPgColumn => pages.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  uploaderId: text('uploader_id').references(() => user.id, { onDelete: 'set null' }),
  // The file as stored; images are re-encoded (no location or camera data). Null once it was removed to make room
  storageKey: text('storage_key'),
  // A smaller copy of a large image, for showing in the message
  previewKey: text('preview_key'),
  filename: text('filename').notNull(),
  // What it is; only images are ever served as themselves
  contentType: text('content_type').notNull(),
  bytes: integer('bytes').notNull(),
  // Images only
  width: integer('width'),
  height: integer('height'),
  // Alt text (0.9.18): what's in a picture, for someone who can't see it; up to 1,000 characters, its sender's
  altText: text('alt_text'),
  // Sealed on the sender's device for an encrypted conversation (0.9.2): kept byte for byte, its name and type inside the message
  encrypted: boolean('encrypted').notNull().default(false),
  // Waiting with a held message (0.9.12): not swept as never sent
  heldId: uuid('held_id'),
  // An image scanner (a module's; none ships) asked for a moderator's look: the message that carries it is held
  scanHold: boolean('scan_hold').notNull().default(false),
  // Removed to make room (0.9.18, Instance admin → Storage): the row stays for its message's marker (the name and size
  // it had), its files and keys are gone. removed_reason is 'room'
  removedAt: timestamp('removed_at', { withTimezone: true }),
  removedReason: text('removed_reason').$type<'room'>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // When its message was sent (0.9.18, the Media view): null until then, and for a page's files
  sentAt: timestamp('sent_at', { withTimezone: true }),
  // A video's length in milliseconds (0.9.18): set only for an MP4 or WebM the server recognised and copied, which is
  // what plays in the page (contentType video/mp4 or video/webm, its cover in preview_key)
  durationMs: integer('duration_ms'),
  // A video waiting its turn (0.9.19, part twelve, lib/videoQueue.ts): 'preparing' until its clean copy is stored (no
  // storage key yet, nothing served), 'failed' when none could be made (its original deleted); null once it's ready, and
  // for everything else. state_reason says why it failed, for its sender
  state: text('state').$type<'preparing' | 'failed'>(),
  stateReason: text('state_reason').$type<VideoFailReason>(),
}, (t) => [
  index('attachments_message_idx').on(t.messageId),
  index('attachments_kept_created_idx').on(t.createdAt).where(sql`removed_at is null and message_id is not null`),
  index('attachments_unsent_idx').on(t.uploaderId, t.createdAt).where(sql`message_id is null`),
  index('attachments_page_idx').on(t.pageId).where(sql`page_id is not null`),
  // The Media view (0.9.18): the pictures sent, newest first
  index('attachments_media_idx').on(sql`${t.sentAt} desc`, t.createdAt, t.id).where(sql`sent_at is not null and width is not null and removed_at is null and page_id is null and encrypted = false`),
  index('attachments_channel_idx').on(t.channelId), // (0179)
  index('attachments_uploader_idx').on(t.uploaderId).where(sql`uploader_id is not null`), // (0185)
  index('attachments_held_idx').on(t.heldId).where(sql`held_id is not null`), // (0185)
])

// Link previews (3.21), cached a week (a failed one, an hour), one row per
// link as matchPreviewLink() writes it. The thumbnail, if any, is ours.
export const linkPreviews = pgTable('link_previews', {
  url: text('url').primaryKey(),
  ok: boolean('ok').notNull(),
  data: jsonb('data'),
  thumbnailKey: text('thumbnail_key'),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
})

// Reactions (3.17): one row per person per emoji on a message.
export const messageReactions = pgTable('message_reactions', {
  messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  emoji: text('emoji').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.userId, t.emoji] }), index('message_reactions_message_idx').on(t.messageId, t.createdAt),
  // A person's own, a page at a time, for their data download (0.10.0 F7, S49)
  index('message_reactions_user_idx').on(t.userId, t.createdAt),
])

// A voice invitation (3.13): a direct message whose card offers to join a
// call. It ends for good when that call empties (or the channel goes).
export const voiceInvites = pgTable('voice_invites', {
  messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
  channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'set null' }),
  inviterId: text('inviter_id').references(() => user.id, { onDelete: 'set null' }),
  inviteeId: text('invitee_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
}, (t) => [index('voice_invites_open_idx').on(t.channelId).where(sql`ended_at is null`), index('voice_invites_channel_idx').on(t.channelId).where(sql`channel_id is not null`), index('voice_invites_server_idx').on(t.serverId).where(sql`server_id is not null`), index('voice_invites_invitee_idx').on(t.inviteeId), index('voice_invites_inviter_idx').on(t.inviterId).where(sql`inviter_id is not null`)]) // (0179, 0185, 0185)

export type Message = typeof messages.$inferSelect
export type NewMessage = typeof messages.$inferInsert
export type Attachment = typeof attachments.$inferSelect

// Polls (0.7.5): a message can carry one. Results show once you've voted or
// it ends; an anonymous poll never shows who voted for what, to anyone (the
// votes are kept only so each person votes once and can change it).
export const polls = pgTable('polls', {
  id: uuid('id').primaryKey().defaultRandom(),
  messageId: uuid('message_id').notNull().unique().references(() => messages.id, { onDelete: 'cascade' }),
  question: text('question').notNull(),
  multiple: boolean('multiple').notNull().default(false),
  anonymous: boolean('anonymous').notNull().default(false),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  // Ended early by the person who made it
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const pollAnswers = pgTable('poll_answers', {
  id: uuid('id').primaryKey().defaultRandom(),
  pollId: uuid('poll_id').notNull().references(() => polls.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  text: text('text').notNull(),
  emoji: text('emoji'),
}, (t) => [index('poll_answers_poll_idx').on(t.pollId, t.position)])

export const pollVotes = pgTable('poll_votes', {
  pollId: uuid('poll_id').notNull().references(() => polls.id, { onDelete: 'cascade' }),
  answerId: uuid('answer_id').notNull().references(() => pollAnswers.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.pollId, t.userId, t.answerId] }), index('poll_votes_answer_idx').on(t.answerId),
  // A person's own, a page at a time, for their data download (0.10.0 F7, S49)
  index('poll_votes_user_idx').on(t.userId, t.createdAt),
])

// Forums (0.9.11): a channel of posts. A post is a top-level message in a
// forum channel plus this row: its title, whether it's closed (out of the
// open list; a reply opens it again) and whether it's pinned to the top
// (two a forum at most). Its replies are its thread; locking it is the
// message's thread_locked_at.
export const forumPosts = pgTable('forum_posts', {
  messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: text('closed_by').references(() => user.id, { onDelete: 'set null' }),
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
}, (t) => [index('forum_posts_channel_idx').on(t.channelId, t.closedAt), index('forum_posts_closed_by_idx').on(t.closedBy).where(sql`closed_by is not null`)]) // (0185)

// A forum's tags, up to 20: a name, a color, and whether only moderators
// (Manage threads) set it ("Solved").
export const forumTags = pgTable('forum_tags', {
  id: uuid('id').primaryKey().defaultRandom(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color'),
  moderated: boolean('moderated').notNull().default(false),
  position: integer('position').notNull().default(0),
  // The Discord tag it was imported from
  discordTagId: text('discord_tag_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('forum_tags_channel_idx').on(t.channelId, t.position)])

export const forumPostTags = pgTable('forum_post_tags', {
  messageId: uuid('message_id').notNull().references(() => forumPosts.messageId, { onDelete: 'cascade' }),
  tagId: uuid('tag_id').notNull().references(() => forumTags.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.messageId, t.tagId] }), index('forum_post_tags_tag_idx').on(t.tagId)])


/**
 * Videos waiting their turn (0.9.19, part twelve, lib/videoQueue.ts): one row a video, a message's (attachment_id) or a
 * public server's tour (server_id). Its original, metadata and all, is a file in the queue's folder on the server's own
 * disk (`original`: its name there; never in the bucket, never served, never backed up), deleted the moment its clean copy
 * exists or its job ends. Taken in order (first tries before second ones) by the server's worker under FOR UPDATE SKIP
 * LOCKED; a 'preparing' job whose heartbeat went quiet (a restart) goes back to waiting. The row stays a while as the
 * job's record (Instance admin → Health), the daily sweep takes it.
 */
export const videoJobs = pgTable('video_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<'attachment' | 'tour'>().notNull(),
  attachmentId: uuid('attachment_id').references(() => attachments.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
  // Whose it is (told when it's ready or failed); null for an archive's videos, which come from nobody's account
  ownerId: text('owner_id').references(() => user.id, { onDelete: 'cascade' }),
  // 'upload', or 'import' (a server archive's): an import's aren't counted against a person's limit
  source: text('source').$type<'upload' | 'import'>().notNull().default('upload'),
  // The original's name in the queue's folder
  original: text('original').notNull(),
  fileName: text('file_name'),
  // What its first bytes said: mp4 or webm (played in the page), or another container's (a download)
  videoKind: text('video_kind').notNull(),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  // The largest its copy may be (the attachment limit where it was sent, or a tour's)
  maxBytes: bigint('max_bytes', { mode: 'number' }).notNull(),
  state: text('state').$type<VideoJobState>().notNull().default('waiting'),
  // How many times it was started: a step cut off is tried once more, after the queue empties
  tries: integer('tries').notNull().default(0),
  // How many times a stop cut it off mid-way and it was taken up again (migration 0134): not a try of its own, but a
  // video that keeps bringing the server down fails after three
  restarts: integer('restarts').notNull().default(0),
  // Which queue holds its original (migration 0134): the uploads disk's own id (.video/queue/.queue-id), so a server
  // process on another machine never takes a job whose original it can't reach
  queue: text('queue'),
  error: text('error').$type<VideoFailReason>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => [
  index('video_jobs_waiting_idx').on(t.createdAt).where(sql`state = 'waiting'`),
  index('video_jobs_attachment_idx').on(t.attachmentId).where(sql`attachment_id is not null`),
  index('video_jobs_server_idx').on(t.serverId).where(sql`server_id is not null`),
  index('video_jobs_owner_idx').on(t.ownerId).where(sql`state in ('waiting', 'preparing')`),
  index('video_jobs_owner_any_idx').on(t.ownerId).where(sql`owner_id is not null`), // (0185)
])
export type VideoJobRow = typeof videoJobs.$inferSelect

// What a deletion guard (a legal hold) kept back of an account deleted with everything it posted (0.9.21, migration
// 0143, lib/erasure.ts): each message, whose it was (the account's id, no foreign key: the account goes) and its name
// then, until the guard lets it go and it's deleted. The message's own author goes to null with the account, so this is
// the only record of whose it was.
export const erasureHeld = pgTable('erasure_held', {
  messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull(),
  serverId: uuid('server_id'),
  accountId: text('account_id').notNull(),
  name: text('name').notNull(),
  heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
  // 'message': one of its own; 'forward': someone else's forward of one, whose copied words, name and files are blanked
  kind: text('kind').$type<'message' | 'forward'>().notNull().default('message'),
  // When the guard was last asked, and how many times: asked again after 2^tries minutes, at most a day apart
  askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
  tries: integer('tries').notNull().default(0),
}, (t) => [index('erasure_held_account_idx').on(t.accountId)])
