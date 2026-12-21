import { boolean, check, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'

// One row (id = 1): settings for the whole instance. Migration 0003 creates
// it, marked set up if accounts already existed.
export const instanceSettings = pgTable('instance_settings', {
  id: integer('id').primaryKey().default(1),
  // This instance's own id (0.9.18, migration 0125), written to its storage as .slandr-instance (lib/bucketOwner.ts)
  instanceId: uuid('instance_id').notNull().defaultRandom(),
  name: text('name').notNull().default('Slandr'),
  // Off: sign-up needs an invite (server or instance).
  openRegistration: boolean('open_registration').notNull().default(false),
  // While it's off (0.10.0, migration 0146): whether a server's invite or a public server's Join link can create an
  // account (on: as before), and how many accounts each one may create (null: no limit). Instance invites always can.
  serverInvitesCreateAccounts: boolean('server_invites_create_accounts').notNull().default(true),
  serverInviteSignUps: integer('server_invite_sign_ups'),
  // Whether a server's invite may be a group invite (0.10.0 k4c, migration 0161; S122), ticked by someone holding Manage
  // server there. Off: only an Admin's instance invite can be one.
  serverGroupInvites: boolean('server_group_invites').notNull().default(false),
  // The email-wide count of wrong passwords at sign-in (0.10.0, K1, migration 0147; lib/passwordChecks.ts): on, 50 for
  // one email from every address in 15 minutes and the next refused; off (Instance admin → Sign-in), only the count of
  // 10 for one email from one address. Admin-only: not in the public instance answer.
  passwordCountPerEmail: boolean('password_count_per_email').notNull().default(true),
  // The sign-up check (0.10.0, K4, migration 0148; lib/signUpCheck.ts): 'off', 'altcha' (Built in: proof of work on the
  // person's device), or an outside provider ('turnstile', 'hcaptcha') with its site key and its secret, sealed like the
  // Klipy key. Asked at sign-up (with an invite or without) and the forgotten-password request; never at signing in.
  signUpCheck: text('sign_up_check').notNull().default('off'),
  signUpCheckSiteKey: text('sign_up_check_site_key'),
  signUpCheckSecret: text('sign_up_check_secret'),
  // Servers a new Host can own (Access page).
  defaultServerSlots: integer('default_server_slots').notNull().default(1),
  // Null until first-run setup creates the Creator's account. Until then the
  // only sign-up accepted is the setup one.
  setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
  // Outgoing email (6.5), optional. email_enabled is only true after a save
  // that connected and logged in; the password is encrypted (lib/secrets.ts).
  smtpHost: text('smtp_host'),
  smtpPort: integer('smtp_port'),
  // starttls, tls or none
  smtpEncryption: text('smtp_encryption'),
  smtpUsername: text('smtp_username'),
  smtpPassword: text('smtp_password'),
  // "Name <address>" or just an address
  smtpFrom: text('smtp_from'),
  emailEnabled: boolean('email_enabled').notNull().default(false),
  emailLastTestAt: timestamp('email_last_test_at', { withTimezone: true }),
  // Who must confirm their email to post (6.4): 'off' | 'servers' (servers
  // that ask for it) | 'everywhere'. Only leaves 'off' while email works.
  emailVerification: text('email_verification').notNull().default('off'),
  // Messages (6.7): the largest file people can attach, in MB, and whether
  // links to the trusted sites get previews.
  attachmentLimitMb: integer('attachment_limit_mb').notNull().default(25),
  linkPreviews: boolean('link_previews').notNull().default(true),
  // The looser list of link previews (0.9.15: Reddit, X, Bluesky…): off until an Admin turns it on
  loosePreviews: boolean('loose_previews').notNull().default(false),
  // Twitch previews (0.9.15): the Admin's own Twitch app, its secret sealed like the Klipy key; none, Twitch links stay plain
  twitchClientId: text('twitch_client_id'),
  twitchClientSecret: text('twitch_client_secret'),
  // Whether people may encrypt their DMs end to end (0.9.2); on unless an Admin turns it off
  e2eeEnabled: boolean('e2ee_enabled').notNull().default(true),
  // When this instance took the newer encrypted format (0.9.18, migration 0121): fourteen days on, every conversation writes it
  e2eeFormat2Since: timestamp('e2ee_format2_since', { withTimezone: true }).notNull().defaultNow(),
  // When this instance took format 3, signed bodies (0.10.0 E3-5, migration 0163): fourteen days on, every conversation writes it
  e2eeFormat3Since: timestamp('e2ee_format3_since', { withTimezone: true }).notNull().defaultNow(),
  // When this instance took sealed turn-offs (0.10.0 E3-4, migration 0162): a conversation turned off before then has none
  e2eeSealedOffSince: timestamp('e2ee_sealed_off_since', { withTimezone: true }).notNull().defaultNow(),
  // Each server's own emoji and GIFs (0.7.7): how many it may keep. Read
  // through serverLimits(), the seam backing could raise later (Candr).
  emojiLimit: integer('emoji_limit').notNull().default(100),
  gifLimit: integer('gif_limit').notNull().default(50),
  // Soundboard sounds a server may keep (0.9.11)
  soundLimit: integer('sound_limit').notNull().default(48),
  // GIF search through Klipy (0.7.7): off until an Admin enters a key
  // (sealed like the SMTP password).
  klipyKey: text('klipy_key'),
  // How far its search may go (0.9.14): g, pg, pg-13 or r (GifRatings), sent to Klipy as its content filter
  gifRating: text('gif_rating').notNull().default('pg-13'),
  // Voice and video (6.8): how many people can share a screen at once in
  // one voice channel.
  screenSharesPerChannel: integer('screen_shares_per_channel').notNull().default(1),
  // Bots (0.8.0): how many each account may make; 0 stops new ones.
  botsPerAccount: integer('bots_per_account').notNull().default(5),
  // Call capacity (0.9.0): what one server's calls may take of the machine
  // (the default for every server; a server's own columns override it), and
  // what all servers together may: people in calls at once, cameras on at
  // once, screen shares at once. The defaults are the small VPS's.
  callPeoplePerServer: integer('call_people_per_server').notNull().default(30),
  callCamerasPerServer: integer('call_cameras_per_server').notNull().default(5),
  callScreensPerServer: integer('call_screens_per_server').notNull().default(3),
  callPeople: integer('call_people').notNull().default(150),
  callCameras: integer('call_cameras').notNull().default(25),
  callScreens: integer('call_screens').notNull().default(15),
  // Video quality (0.9.0): the step ids in shared's CAMERA_STEPS and
  // SCREEN_STEPS that every server's calls publish at (a server's own
  // columns override them).
  cameraQuality: text('camera_quality').notNull().default('720p'),
  screenQuality: text('screen_quality').notNull().default('1080p30'),
  // Voice quality: the step id in shared's VOICE_STEPS that microphones send
  // at (a server's own column overrides it). 48k is what calls always sent.
  voiceQuality: text('voice_quality').notNull().default('48k'),
  // People talking at once in one channel (0.9.18, part seven): the ceiling for every voice channel. Null: the
  // machine's own proposal, half of what the load test's "all talking" row carried on a machine with this many cores
  // (lib/talk.ts talkingSize). deploy/voice.sh size sets it, and when, for how many cores.
  callTalking: integer('call_talking'),
  callTalkingSizedAt: timestamp('call_talking_sized_at', { withTimezone: true }),
  callTalkingSizedCores: integer('call_talking_sized_cores'),
  // People in one call (0.9.18, slice 7b): the ceiling on people in any one voice channel's call. Null: the machine's
  // own proposal, the forwarded voices the load test carried on a machine this size over the talking ceiling
  // (lib/talk.ts callPeopleSize). deploy/voice.sh size sets it with the talking ceiling.
  callChannelPeople: integer('call_channel_people'),
  // Push notifications (0.7.1): this instance's VAPID keys, made the first
  // time they're needed. The private key is encrypted (lib/secrets.ts).
  vapidPublicKey: text('vapid_public_key'),
  vapidPrivateKey: text('vapid_private_key'),
  // About <instance> (0.7.2): the rules, terms and news, in Markdown (empty
  // until someone writes it). about_version goes up when an editor asks
  // everyone to accept a change again; people accept a version.
  // Public servers (0.9.10): whether servers can be found and joined without an invite at all, and
  // whether the instance's address shows its landing page (its public servers) to a signed-out visitor
  publicServers: boolean('public_servers').notNull().default(true),
  // Known scam sites (0.9.12): the public list an Admin named, fetched once a day into scam_sites, and what this
  // instance adds to it or never blocks. Off until an Admin turns it on.
  scamList: jsonb('scam_list').$type<{ enabled?: boolean; url?: string; count?: number; fetchedAt?: string | null; error?: string | null; own?: string[]; never?: string[] }>().notNull().default({}),
  landingPage: boolean('landing_page').notNull().default(true),
  // One line on the sign-in page, the front page and the Guide saying who runs the instance (0.10.0, K9's G3): on unless
  // the Front page turns it off
  whoRunsLine: boolean('who_runs_line').notNull().default(true),
  about: text('about').notNull().default(''),
  aboutVersion: integer('about_version').notNull().default(0),
  aboutUpdatedAt: timestamp('about_updated_at', { withTimezone: true }),
  // The last change editors let everyone know about (the Front page card on
  // Home says Updated until people read it): when, who (a user id), and what changed.
  aboutNewsAt: timestamp('about_news_at', { withTimezone: true }),
  aboutNewsBy: text('about_news_by'),
  aboutChangeNote: text('about_change_note'),
  // The record of the exact text (1.0.0, migration 0170): the instance_document_revisions row of the front page's
  // current text, null while it's empty. Every save adds a row, so a version (which only an accept-again raises) and a
  // revision together name what someone read.
  aboutRevision: integer('about_revision'),
  // The privacy notice (1.0.0): Markdown, empty (off) until an Admin writes it, served signed out at /privacy. Shown at
  // sign-up, never accepted; its current row in instance_document_revisions, null while it's empty
  privacy: text('privacy').notNull().default(''),
  privacyUpdatedAt: timestamp('privacy_updated_at', { withTimezone: true }),
  privacyRevision: integer('privacy_revision'),
  // Where this instance's Admins publish its source (1.0.0, migration 0171): null until set, and then /source names only
  // the official archive of the version it runs. Instance admin → Front page; GET /api/instance/source reads it
  sourceUrl: text('source_url'),
  // Check for a newer Slandr (0.9.14): the Admin's switch, off by default (lib/versionCheck.ts asks GitHub's public
  // releases once a day while it's on), the newest version the last answer named, and when that answer came
  versionCheck: boolean('version_check').notNull().default(false),
  latestVersion: text('latest_version'),
  versionCheckedAt: timestamp('version_checked_at', { withTimezone: true }),
  // The address that answer came from: an answer from another address (or from none now) is forgotten (0097)
  versionCheckedUrl: text('version_checked_url'),
  // Room on the disk (0.9.18, lib/storage.ts): Admins are warned when free space falls under the larger of
  // storage_warn_percent of the disk and storage_warn_gb, and uploads are refused under storage_floor_gb (GiB), so
  // Postgres keeps room to run
  storageWarnPercent: integer('storage_warn_percent').notNull().default(10),
  storageWarnGb: integer('storage_warn_gb').notNull().default(2),
  storageFloorGb: integer('storage_floor_gb').notNull().default(1),
  // Search and sharing on the Front page (0.9.18, lib/landing.ts): the title and description search results and shared
  // links use (null: the instance's name, and the welcome's first lines), the preview image (null: Slandr's icon), the
  // Google Search Console and Bing Webmaster Tools codes (plain tokens, a meta tag on the front page only), and whether
  // search engines are asked to leave every public page alone (noindex, no sitemap, robots.txt saying so)
  searchTitle: text('search_title'),
  searchDescription: text('search_description'),
  searchImage: text('search_image'),
  googleVerification: text('google_verification'),
  bingVerification: text('bing_verification'),
  searchHidden: boolean('search_hidden').notNull().default(false),
  // Servers may upload their own themes (0.9.18, part ten; Instance admin → Themes): off stops new uploads, those kept stay
  serverThemeUploads: boolean('server_theme_uploads').notNull().default(true),
  // How many badges each server may make (0.9.19, part nine; Instance admin → Badges), read through server.badges
  serverBadgeLimit: integer('server_badge_limit').notNull().default(10),
  // How the Host role spreads (0.9.20; Instance admin → Hosting): the four ways, each off until an Admin turns it on,
  // and their limits, read through shared's hostingSettingsOf (defaults filled in)
  hosting: jsonb('hosting').$type<Record<string, unknown>>().notNull().default({}),
  // Languages (0.9.20; Instance admin → Front page): the instance's own (its public pages, emails to someone who chose
  // none, everyone's fallback) and those people can choose (English always, whatever this says)
  language: text('language').notNull().default('en'),
  languages: text('languages').array().notNull().default(sql`ARRAY['en', 'es', 'pt-BR', 'fr', 'ja']::text[]`),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('instance_settings_single_row', sql`${t.id} = 1`),
  check('instance_settings_server_invite_sign_ups_check', sql`${t.serverInviteSignUps} is null or ${t.serverInviteSignUps} between 1 and 10000`),
  check('instance_settings_sign_up_check_check', sql`${t.signUpCheck} in ('off', 'altcha', 'turnstile', 'hcaptcha')`),
])

export type InstanceSettings = typeof instanceSettings.$inferSelect

// Signing in with other accounts (6.9): Google, Discord and GitHub by their
// own ids, and OpenID Connect providers (kind 'oidc') by a slug made from
// their name. Read once when the server starts, so saving one restarts
// Slandr. The client secret is encrypted (lib/secrets.ts).
export const signInProviders = pgTable('sign_in_providers', {
  id: text('id').primaryKey(),
  // 'google' | 'discord' | 'github' | 'oidc'
  kind: text('kind').notNull(),
  // What the button says: "Continue with <name>"
  name: text('name').notNull(),
  // OIDC only: its issuer address (the rest comes from its discovery document)
  issuer: text('issuer'),
  clientId: text('client_id').notNull(),
  clientSecret: text('client_secret').notNull(),
  // Off hides the button; connected accounts are kept for when it's back.
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Instance roles (6.x): every account holds one (its rank). Ordered by
// position, higher outranks lower. `builtin` marks the seeded ones: 'user'
// is what new accounts get and can't be deleted; 'host' is what host
// invites give.
export const instanceRoles = pgTable('instance_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  permissions: integer('permissions').notNull().default(0),
  position: integer('position').notNull(),
  builtin: text('builtin'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('instance_roles_builtin_idx').on(t.builtin)])

// Every save of the front page and of the privacy notice (1.0.0, migration 0170): the whole text, its version, when,
// by whom, and whether it asked everyone to accept again. Rows are only ever added; deleting an editor's account empties
// saved_by and keeps the row. before_record marks the front page's text as it stood when the record began (migration
// 0170's backfill: its earlier texts weren't kept).
export const instanceDocumentRevisions = pgTable('instance_document_revisions', {
  id: serial('id').primaryKey(),
  document: text('document').$type<'front' | 'privacy'>().notNull(),
  version: integer('version').notNull(),
  body: text('body').notNull(),
  savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
  savedBy: text('saved_by').references(() => user.id, { onDelete: 'set null' }),
  acceptAgain: boolean('accept_again').notNull().default(false),
  changeNote: text('change_note'),
  beforeRecord: boolean('before_record').notNull().default(false),
}, (t) => [
  index('instance_document_revisions_document_idx').on(t.document, t.id),
  check('instance_document_revisions_document_check', sql`${t.document} in ('front', 'privacy')`),
  index('instance_document_revisions_saved_by_idx').on(t.savedBy).where(sql`saved_by is not null`), // (0185)
])
