import { boolean, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { messages } from './messages'

// Friends (2.4): one row each way, so "my friends" is a single lookup.
export const friends = pgTable('friends', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  friendId: text('friend_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.friendId] }), index('friends_friend_idx').on(t.friendId)]) // (0185)

// A friend request waiting for an answer (2.4, 2.9).
export const friendRequests = pgTable('friend_requests', {
  fromId: text('from_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  toId: text('to_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.fromId, t.toId] }), index('friend_requests_to_idx').on(t.toId)]) // (0185)

// Blocking (2.10): the blocked person can't message the blocker, send them
// a friend request or add them to a group, and isn't told.
export const blocks = pgTable('blocks', {
  blockerId: text('blocker_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  blockedId: text('blocked_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('blocks_blocked_idx').on(t.blockedId)]) // (0185)

// Following a thread by hand (3.23). Whoever started a thread or replied
// follows it without a row; a row says otherwise: following = false after
// unfollowing, true after following one you never took part in.
export const threadFollows = pgTable('thread_follows', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  following: boolean('following').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.parentId] }), index('thread_follows_parent_idx').on(t.parentId)]) // (0185)
