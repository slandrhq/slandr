import { check, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { HostDoctor, HostMachine } from '@slandr/shared'

// What the host helper (0.9.18, deploy/helper.sh) last said of the machine (lib/hostHelper.ts): one row, written by
// the server as it reads the helper's answers from its outbox.
export const hostState = pgTable('host_state', {
  id: integer('id').primaryKey().default(1),
  // At its last ping: its version, and what it knows of the checkout (the release tag, whether it was changed, the
  // registry its images come from)
  helperVersion: text('helper_version'),
  helper: jsonb('helper').$type<HostMachine>(),
  lastPingAt: timestamp('last_ping_at', { withTimezone: true }),
  // deploy/slandr doctor's checks, and when they ran
  doctor: jsonb('doctor').$type<HostDoctor>(),
  doctorAt: timestamp('doctor_at', { withTimezone: true }),
  // The newest release the helper found (check-release, with updating: later in 0.9.18)
  latestTag: text('latest_tag'),
  latestTagAt: timestamp('latest_tag_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('host_state_one_row', sql`${t.id} = 1`),
])
