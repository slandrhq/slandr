import { sql } from 'drizzle-orm'
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { HostHow, HostRequestClosed, HostRequestStatus } from '@slandr/shared'
import { user } from './auth'
import { invites } from './servers'
import { instanceRoles } from './instance'

// How the Host role spreads (0.9.20, migration 0136). How each Host was made, one row an account: by a host invite
// (whose: by_id; a Host's own, counted in their month: by_host_invite), by asking (who said yes), earned, at sign-up
// with New accounts start as Hosts, or by an Admin on Users. Hosts from before 0.9.20 were written 'admin', with the
// Admin's id when the audit log had the change. Taking Host away keeps the row (Users shows the history) with when and
// by whom; a take that also made the Hosts below them Users marks theirs with the same take, for Undo.
export const hostGrants = pgTable('host_grants', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  how: text('how').$type<HostHow>().notNull(),
  byId: text('by_id').references(() => user.id, { onDelete: 'set null' }),
  byHostInvite: boolean('by_host_invite').notNull().default(false),
  inviteCode: text('invite_code'),
  at: timestamp('at', { withTimezone: true }),
  // The Dashboard's line said it (asked or earned), once
  seenAt: timestamp('seen_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedById: text('ended_by_id').references(() => user.id, { onDelete: 'set null' }),
  endedTake: uuid('ended_take'),
  // The take's record (0137): the role they held before it and the one it gave them, so Undo puts back exactly that
  // (never a role the page names) and only while they still hold the one the take gave
  endedFromRoleId: uuid('ended_from_role_id').references(() => instanceRoles.id, { onDelete: 'set null' }),
  endedToRoleId: uuid('ended_to_role_id').references(() => instanceRoles.id, { onDelete: 'set null' }),
  // Ended because the Host above them lost it with "They become Users too"
  endedChain: boolean('ended_chain').notNull().default(false),
}, (t) => [index('host_grants_by_idx').on(t.byId), index('host_grants_ended_by_idx').on(t.endedById).where(sql`ended_by_id is not null`), index('host_grants_ended_from_role_idx').on(t.endedFromRoleId).where(sql`ended_from_role_id is not null`), index('host_grants_ended_to_role_idx').on(t.endedToRoleId).where(sql`ended_to_role_id is not null`)]) // (0185)

// Ask to host: one open request a person (the partial unique index), the note (300 characters), the answer with an
// optional reply, and when the Dashboard's line showed a decline. Withdrawn ones are kept as such (no wait after them).
export const hostRequests = pgTable('host_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  note: text('note').notNull().default(''),
  status: text('status').$type<HostRequestStatus>().notNull().default('open'),
  // 'closed' (0137): they became a Host another way while it was open (how), or stopped being a User
  closedReason: text('closed_reason').$type<HostRequestClosed>(),
  reply: text('reply'),
  answeredById: text('answered_by_id').references(() => user.id, { onDelete: 'set null' }),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  seenAt: timestamp('seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('host_requests_open_idx').on(t.userId).where(sql`${t.status} = 'open'`),
  index('host_requests_status_idx').on(t.status, t.createdAt),
  index('host_requests_answered_by_idx').on(t.answeredById).where(sql`answered_by_id is not null`), // (0185)
  index('host_requests_user_idx').on(t.userId), // (0185)
])

// Hosts invite Hosts: each host invite a Host makes, counted in the calendar month it was made. One that expires, is
// revoked or goes with its server unused is given back (revoking deletes its row; an expired one isn't counted; one
// whose invite is gone counts only if it was used, used_at, 0137).
export const hostInviteCounts = pgTable('host_invite_counts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  inviteId: uuid('invite_id').references(() => invites.id, { onDelete: 'set null' }),
  countedAt: timestamp('counted_at', { withTimezone: true }).notNull().defaultNow(),
  usedAt: timestamp('used_at', { withTimezone: true }),
}, (t) => [index('host_invite_counts_user_idx').on(t.userId, t.countedAt), index('host_invite_counts_invite_idx').on(t.inviteId).where(sql`invite_id is not null`)]) // (0185)
