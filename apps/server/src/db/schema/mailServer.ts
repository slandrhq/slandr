import { boolean, check, index, integer, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'

// A mail server proposed by someone who isn't the Creator (0.9.13). It is
// checked when it is made and kept here, apart from instance_settings (all
// the mailer reads), until the Creator approves it: then its values move
// there and the row goes. One row at most (slot = 1): a second proposal
// replaces the first. The password is sealed as the saved one is
// (lib/secrets.ts, purpose "smtp-password"). The row goes with the account
// that proposed it; the Audit log keeps the history.
export const mailServerProposals = pgTable('mail_server_proposals', {
  slot: smallint('slot').primaryKey().default(1),
  // Which proposal this is: the Creator approves the one they read
  id: uuid('id').notNull().defaultRandom(),
  smtpHost: text('smtp_host').notNull(),
  smtpPort: integer('smtp_port').notNull(),
  smtpEncryption: text('smtp_encryption').notNull(),
  smtpUsername: text('smtp_username'),
  smtpPassword: text('smtp_password'),
  smtpFrom: text('smtp_from').notNull(),
  proposedById: text('proposed_by_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull().defaultNow(),
  // Whether the notice went out through the server in use when it was proposed
  toldOldServer: boolean('told_old_server').notNull().default(false),
}, (t) => [check('mail_server_proposals_one', sql`${t.slot} = 1`), index('mail_server_proposals_proposed_by_idx').on(t.proposedById)]) // (0185)
