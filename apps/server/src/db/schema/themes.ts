import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { ThemeFile } from '@slandr/shared'
import { user } from './auth'
import { servers } from './servers'

/**
 * Themes an Admin installed for everyone here (0.9.2): a theme package's
 * theme.json, checked, with its fonts kept in storage under
 * themes/<id>/. People pick one in Appearance, "From <instance>".
 */
export const instanceThemes = pgTable('instance_themes', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  theme: jsonb('theme').$type<ThemeFile>().notNull(),
  // Offered in Appearance; off keeps it installed but hidden
  enabled: boolean('enabled').notNull().default(true),
  bytes: integer('bytes').notNull().default(0),
  // Where it stands in the instance's order (0.9.14): Instance admin → Themes orders them, Appearance follows
  position: integer('position').notNull().default(0),
  installedBy: text('installed_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export type InstanceTheme = typeof instanceThemes.$inferSelect

/**
 * Themes uploaded for one server (0.9.18, part ten; Server settings → Theme): a package's theme.json, checked as an
 * Admin's install is, its fonts in storage under themes/<id>/ beside the instance's. Worn in that server alone.
 */
export const serverThemes = pgTable('server_themes', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  theme: jsonb('theme').$type<ThemeFile>().notNull(),
  // The file it came in, as the Theme page lists it (pit-neon.zip)
  fileName: text('file_name'),
  bytes: integer('bytes').notNull().default(0),
  uploadedBy: text('uploaded_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('server_themes_server_idx').on(t.serverId)])

export type ServerThemeRow = typeof serverThemes.$inferSelect

/** An Admin removed a server's theme (asks 17): what and why, for its moderators until they pick another. */
export const serverThemeRemovals = pgTable('server_theme_removals', {
  serverId: uuid('server_id').primaryKey().references(() => servers.id, { onDelete: 'cascade' }),
  themeName: text('theme_name').notNull(),
  reason: text('reason'),
  removedBy: text('removed_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
