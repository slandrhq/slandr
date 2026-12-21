/**
 * Better Auth manages its own session/account tables.
 * This file re-exports them so Drizzle Kit can include
 * them in migrations via the wildcard schema glob.
 *
 * Run `npx @better-auth/cli generate --output src/db/schema/auth.ts`
 * to regenerate if you change your Better Auth config.
 */
import { sql } from 'drizzle-orm'
import { pgTable, text, timestamp, boolean, integer, uuid, index, jsonb, type AnyPgColumn } from 'drizzle-orm/pg-core'
import type { BannerDesign } from '@slandr/shared'
import { instanceRoles } from './instance'

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  // "About" on the profile (5.2); public to people who share a server
  bio: text('bio'),
  // A banner at the top of the profile card (0.7.7): an image (/media/…)
  // or, without one, a color (#rrggbb); both null: the accent's band.
  banner: text('banner'),
  bannerColor: text('banner_color'),
  // A banner made in the app (0.9.21): a colour, a gradient or a pattern, with a line of text (@slandr/interface's BannerDesign)
  bannerDesign: jsonb('banner_design').$type<BannerDesign>(),
  // A letter avatar (5.2): the letter and its color (null: the first letter
  // of the name, on a color picked from the id), and whether the photo or
  // the letter shows (null: the photo when there is one).
  avatarLetter: text('avatar_letter'),
  avatarColor: text('avatar_color'),
  avatarStyle: text('avatar_style'),
  // Appearance (5.5), saved to the account so it follows you: light, dark,
  // midnight (0.7.7) or system; one of the nine accents (Accents); cozy or
  // compact. Null = the default.
  theme: text('theme'),
  accent: text('accent'),
  density: text('density'),
  // What System uses on a dark device: dark or midnight (0.7.7; null: dark).
  darkTheme: text('dark_theme'),
  // Animated images (0.7.7): always, hover or never; null follows the
  // device's reduced-motion setting.
  animatedImages: text('animated_images'),
  // Animated avatars: 'speaking' plays them only while their person is
  // talking in your call; 'same' or null follows Animated images.
  animatedAvatars: text('animated_avatars'),
  // Your own theme (0.8.0): a theme file (ThemeFileSchema) as JSON, shown
  // when theme is 'custom'. Set by PUT /api/users/me/theme.
  customTheme: text('custom_theme'),
  // Your accent over a theme's (0.9.8): a theme file that fixes its accent
  // gives way to the accent you picked. Null is off.
  accentOverTheme: boolean('accent_over_theme'),
  // In a call, where the others sit while a share or the speaker is on stage
  // (0.9.13): 'beside' or 'under' pins them; 'auto' or null is wherever
  // leaves the picture bigger.
  callPeoplePlace: text('call_people_place'),
  // How much of the app moves (0.9.13): 'full', 'calm' (fades, no slides) or
  // 'off'. Null follows each device's own reduce-motion setting.
  motion: text('motion'),
  // The app's language (0.9.20): a code from shared's LANGUAGES, or en-XA (the suites' pseudo-language). Null follows
  // the browser (among those the instance offers).
  language: text('language'),
  // Spoken updates (0.9.13): whether a screen reader is given each new message in the channel being read.
  speakMessages: boolean('speak_messages').notNull().default(true),
  // Notifications (5.6): both start on for a new account (desktop also needs
  // each browser's permission, which the app asks for the first time
  // something would notify). Accounts from before that keep what they had.
  notifyDesktop: boolean('notify_desktop').notNull().default(true),
  notifySound: boolean('notify_sound').notNull().default(true),
  // Link previews (3.21) for you; the instance can turn them off for everyone.
  linkPreviews: boolean('link_previews').notNull().default(true),
  // Pictures marked Sensitive shown without the blur (0.9.18), off unless they turn it on
  showSensitive: boolean('show_sensitive').notNull().default(false),
  // How the Media view shows its pictures (0.9.18): 'masonry' or 'grid', in every server
  mediaView: text('media_view').notNull().default('masonry'),
  // Use servers' themes (0.9.18, part ten): inside a server that wears a theme, see it; off, every server is in your own
  useServerThemes: boolean('use_server_themes').notNull().default(true),
  // Set while the account is deactivated (5.8): signed out everywhere, hidden
  // from member lists, messages marked "Deactivated". Self-reactivation works
  // for REACTIVATE_WINDOW_DAYS; after that an Admin or a new invite.
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  // Who deactivated it: null when they did it themselves. Deactivated by an
  // Admin (6.1), only an Admin brings it back.
  deactivatedBy: text('deactivated_by'),
  // Your status (5.11): 'online', 'away' (chosen by hand; Online also turns
  // Away after 10 minutes idle) or 'invisible' (others see you offline while
  // you're connected). Set with PUT /api/users/me/status.
  presenceStatus: text('presence_status').notNull().default('online'),
  // A custom status (0.7.7): an emoji and up to 128 characters, until
  // statusExpiresAt (null: until cleared). Shown only while they're seen
  // online or away.
  statusEmoji: text('status_emoji'),
  statusText: text('status_text'),
  statusExpiresAt: timestamp('status_expires_at', { withTimezone: true }),
  // When they last did something on any device (2.9: "Active 25 min ago"
  // while Away). Kept in Redis while connected; saved here when they go.
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }),
  // Who can send them friend requests (5.12): 'everyone' (anyone who can
  // open their profile card), 'servers' (people in a server with them now)
  // or 'nobody'. Their friend link works whatever this says.
  friendRequests: text('friend_requests').notNull().default('servers'),
  // Who can ring them with a call in a DM or a group (0.9.18, part two): 'everyone' (anyone who may message them in
  // the conversation), 'friends' or 'nobody'. A block either way stops a call whatever this says.
  ringFrom: text('ring_from').notNull().default('everyone'),
  // Their friend link's code (2.5), made the first time they ask for it;
  // resetting it makes a new one, and the old link stops working.
  friendCode: text('friend_code').unique(),
  friendCodeAt: timestamp('friend_code_at', { withTimezone: true }),
  // One-time hints they've dismissed (0.7.0: 'home', the pointer at Home),
  // comma-separated, so each shows once per account, not once per device.
  tipsSeen: text('tips_seen').notNull().default(''),
  // Home's cards (0.9.14): their order and the ones pushed away, as JSON
  // ({ order, hidden }, HomeCardsSchema); null is Slandr's order with
  // nothing hidden. Read and written by /api/users/me/home-cards only: not
  // one of the session's fields.
  homeCards: text('home_cards'),
  // About <instance> (0.7.2): the version of it they accepted (null: none
  // yet), and when they last read it (the Home button stops glowing).
  aboutAcceptedVersion: integer('about_accepted_version'),
  aboutSeenAt: timestamp('about_seen_at', { withTimezone: true }),
  // When they accepted that version (0.9.19), for the record: null before
  // 0.9.19 (not known), for accounts the system makes (bots, webhooks, demo
  // accounts: nobody accepted), and with no version. Not one of the
  // session's fields, nor in any public payload; in their data download.
  aboutAcceptedAt: timestamp('about_accepted_at', { withTimezone: true }),
  // The record of the exact text (1.0.0, migration 0170): the front page's revision (instance_document_revisions) they
  // accepted, and the privacy notice's revision in force when they signed up (shown, not accepted). Null before
  // 1.0.0, for accounts the system makes, and with nothing written. Like about_accepted_at, not one of the session's
  // fields, nor in any public payload; in their data download and on the Users page.
  aboutAcceptedRevision: integer('about_accepted_revision'),
  privacyRevisionAtSignUp: integer('privacy_revision_at_sign_up'),
  // 'creator' for the account that set the instance up (holds every
  // instance permission and isn't a role), 'member' for everyone else.
  // Declared to Better Auth with input: false, so sign-up and update-user
  // can't set it.
  role: text('role').notNull().default('member'),
  // Everyone else's rank: one instance role (instance_roles). Null counts as
  // the default User role. Also input: false.
  instanceRoleId: uuid('instance_role_id').references(() => instanceRoles.id, { onDelete: 'set null' }),
  // How many servers they may own with Own servers; null means the instance
  // default. Unlimited servers (and the Creator) ignore it.
  serverSlots: integer('server_slots'),
  // Two-factor authentication (5.13): on once the first code from the
  // authenticator app is confirmed. Better Auth's two-factor plugin keeps
  // it (input: false), the secret and backup codes live in two_factor.
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  // A bot (0.8.0): an account that never signs in and connects with a
  // token (bot_tokens) instead. Made and owned by botOwnerId, which answers
  // for it; the owner's deletion takes the bot with it. Its email is a
  // made-up address under bot.invalid that nothing is ever sent to.
  isBot: boolean('is_bot').notNull().default(false),
  // An incoming webhook's author (0.8.0): a bot that belongs to a channel
  // (webhooks.user_id) rather than to an account; never listed as a bot.
  isWebhook: boolean('is_webhook').notNull().default(false),
  botOwnerId: text('bot_owner_id').references((): AnyPgColumn => user.id, { onDelete: 'cascade' }),
  // A public bot (0.10.0): anyone with Manage server may add it to their server. Off (the default): only its owner, or
  // an instance Admin who holds Manage users, may add it anywhere.
  botPublic: boolean('bot_public').notNull().default(false),
  // A demo account (0.9.19): when it became one, null for every ordinary account. Made to show the features (the
  // showcase server's cast): no email (an address under demo.invalid), no password, never signed in to (lib/auth.ts
  // refuses its sessions); it posts with a token (bot_tokens) an Admin can cut off, wears the demo picture and is left
  // out of every count (lib/demo.ts). Not one of Better Auth's fields: only lib/demo.ts sets it.
  demoAt: timestamp('demo_at', { withTimezone: true }),
  // Being deleted with everything it posted (0.9.21, Delete account → Also delete everything I posted): signed out and
  // refused every sign-in since then, until the erasure job (lib/erasure.ts) deletes the account. Not one of Better
  // Auth's fields: only routes/users' erase sets it.
  erasingAt: timestamp('erasing_at', { withTimezone: true }),
  // "Are you 18 or older?" (0.9.12), asked once before an age-restricted channel: the answer and its date, nothing else. Null: not asked.
  adult: boolean('adult'),
  adultAnsweredAt: timestamp('adult_answered_at', { withTimezone: true }),
  // When this account's sessions were last signed out (0.10.0, K1 fix round 2): a device, every other device, a reset.
  // A device pass given before it (lib/knownDevice.ts) counts for nothing. Not one of Better Auth's fields.
  sessionsRevokedAt: timestamp('sessions_revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('user_bot_owner_idx').on(t.botOwnerId), index('user_demo_idx').on(t.demoAt).where(sql`demo_at is not null`), index('user_erasing_idx').on(t.erasingAt).where(sql`erasing_at is not null`), index('user_instance_role_idx').on(t.instanceRoleId).where(sql`instance_role_id is not null`)]) // (0185)

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  // The device's mark (0.9.18, part four: ban evasion), as an HMAC (lib/evasion.ts): a random id the app keeps on the
  // device, sent at sign-in and as it joins a server. Read only when this account is banned, or joins a server.
  deviceMark: text('device_mark'),
}, (t) => [
  // The daily retention sweep finds run-out ones by it (0.9.19, migration 0131)
  index('session_expires_at_idx').on(t.expiresAt),
  // A banned person's sessions (the marks their ban keeps) and a deleted account's, by whose they are (migration 0179)
  index('session_user_idx').on(t.userId),
])

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  // An OpenID Connect connection's issuer, as its provider had it when it was made (0.9.18, part five; lib/providerLinks.ts):
  // one whose provider now points elsewhere is dropped, so another issuer can't sign in as whoever connected the first
  issuer: text('issuer'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('account_user_id_idx').on(t.userId)])

// Two-factor authentication (5.13), Better Auth's two-factor plugin: the
// authenticator app's secret and the backup codes, both encrypted with
// BETTER_AUTH_SECRET. One row per person, made when they start turning it on.
export const twoFactor = pgTable('two_factor', {
  id: text('id').primaryKey(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  // Better Auth 1.7 (0.9.1): whether the first code was confirmed (rows
  // from before are taken as confirmed), and its own lockout after wrong
  // codes, beside Slandr's 10-in-15-minutes (lib/twoFactor.ts).
  verified: boolean('verified').default(true),
  failedVerificationCount: integer('failed_verification_count').default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
}, (t) => [index('two_factor_user_id_idx').on(t.userId)])

// Passkeys (5.16), Better Auth's passkey plugin: a way to sign in with
// your fingerprint, face or device PIN, instead of a password and code.
export const passkey = pgTable('passkey', {
  id: text('id').primaryKey(),
  name: text('name'),
  publicKey: text('public_key').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  credentialID: text('credential_id').notNull(),
  counter: integer('counter').notNull(),
  deviceType: text('device_type').notNull(),
  backedUp: boolean('backed_up').notNull(),
  transports: text('transports'),
  createdAt: timestamp('created_at', { withTimezone: true }),
  aaguid: text('aaguid'),
}, (t) => [index('passkey_user_id_idx').on(t.userId), index('passkey_credential_id_idx').on(t.credentialID)])

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Forgot password without email (1.4): the person asks, an Admin (or the
// Creator) creates a one-time link and hands it over. open → handled or
// dismissed.
export const passwordResetRequests = pgTable('password_reset_requests', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('open'),
  handledById: text('handled_by_id').references(() => user.id, { onDelete: 'set null' }),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('password_reset_requests_handled_by_idx').on(t.handledById).where(sql`handled_by_id is not null`), index('password_reset_requests_user_idx').on(t.userId)]) // (0185)

// Push notifications (0.7.1): one row per device that turned them on, tied
// to the session that did it, so signing that device out (here or from
// Sessions) stops them. The push service's address and keys are the
// browser's; the message itself is never sent, only who and where.
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => session.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('push_subscriptions_user_idx').on(t.userId), index('push_subscriptions_session_idx').on(t.sessionId)]) // (0185)
