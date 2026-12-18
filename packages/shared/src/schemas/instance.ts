import { z } from 'zod'
import { RegisterSchema, UpdateProfileSchema } from './user.js'
import { LanguageCodes } from '../i18n/languages.js'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'
import { CreateInviteSchema, InviteCodeSchema } from './invite.js'
import { SignInProviderKinds } from './signIn.js'
import { BotsPerAccountSchema } from './bots.js'
import { isSourceAddress } from '../brand.js'
import { CALL_CHANNEL_PEOPLE_MAX, CALL_CHANNEL_PEOPLE_MIN, CALL_TALKING_MAX, CallLimitSchema, CameraQualitySchema, ScreenQualitySchema, VoiceQualitySchema } from './voice.js'
import {
  ALL_INSTANCE_PERMISSIONS, INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, hasInstancePermission,
} from '../constants/instancePermissions.js'
import type { InstanceAccess } from '@slandr/interface'

// What an account may do across the instance (InstanceAccess) and the check on it: the Interface Definitions' since
// 0.9.21 (MIT, packages/interface/src/permissions.ts), the same function re-exported here.
export { hasInstanceAccess } from '@slandr/interface'
export type { InstanceAccess } from '@slandr/interface'

/** Whether instance admin opens for them at all. */
export function canOpenInstanceAdmin(access: InstanceAccess | null | undefined) {
  return !!access && !access.passwordFirst && (access.isCreator || (access.permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0)
}

/** A role (its permissions) that runs the instance, so its holder must have a password (0.9.13). */
export const runsTheInstance = (permissions: number) => (permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0

/**
 * How many servers someone may own: null for no limit (the Creator, or a
 * role with Unlimited servers). With Own servers, up to their own slot
 * count, or the instance default if they have none; otherwise none.
 */
export function serverLimit(access: Pick<InstanceAccess, 'isCreator' | 'permissions'>, slots: number | null | undefined, defaultSlots: number): number | null {
  if (access.isCreator || hasInstancePermission(access.permissions, InstancePermissions.UNLIMITED_SERVERS)) return null
  if (hasInstancePermission(access.permissions, InstancePermissions.OWN_SERVERS)) return slots ?? defaultSlots
  return 0
}

// The Creator outranks every role.
const rankOf = (access: InstanceAccess) => (access.isCreator ? Infinity : access.rank ?? 0)

/**
 * The rank rule for managing an account (6.1): only accounts whose role is
 * below yours, never the Creator, never yourself. At your own level, only
 * to take the role away, and only with Remove admins.
 */
export function canManageAccount(actor: InstanceAccess, target: InstanceAccess, { removingOwnLevel = false } = {}) {
  if (target.isCreator) return false
  if (actor.isCreator) return true
  const mine = rankOf(actor), theirs = rankOf(target)
  if (theirs < mine) return true
  return removingOwnLevel && theirs === mine && hasInstancePermission(actor.permissions, InstancePermissions.REMOVE_ADMINS)
}

/**
 * Whether someone sees accounts' email addresses and the abuse flags (deactivated for abuse, flagged) in Instance admin
 * (0.10.0 F9, S68): the Creator, or Manage users, Reset passwords or Handle reports, the permissions that act on an
 * account by its address. Any other role that opens Instance admin (View audit log alone, say) sees names only.
 */
export function seesPrivateDetails(access: InstanceAccess) {
  return access.isCreator || (access.permissions & (InstancePermissions.MANAGE_USERS | InstancePermissions.RESET_PASSWORDS | InstancePermissions.HANDLE_REPORTS)) !== 0
}

/** ...and the answer to "are you 18 or older?": those, or Manage safety, which clears an answer (F9-D4). */
export function seesAdultAnswer(access: InstanceAccess) {
  return seesPrivateDetails(access) || hasInstancePermission(access.permissions, InstancePermissions.MANAGE_SAFETY)
}

/**
 * Whether you may hand out this role: below your own, or your own with Add
 * admins. The Creator hands out any.
 */
export function canGrantRole(actor: InstanceAccess, rolePosition: number) {
  if (actor.isCreator) return true
  const mine = rankOf(actor)
  if (rolePosition < mine) return true
  return rolePosition === mine && hasInstancePermission(actor.permissions, InstancePermissions.ADD_ADMINS)
}

/** Whether you may edit, reorder or delete a role: only below your own. */
export function canEditRole(actor: InstanceAccess, rolePosition: number) {
  return actor.isCreator || rolePosition < rankOf(actor)
}

/** ...and only switch on or off permissions you hold yourself. */
export function canChangeInstanceBits(actor: InstanceAccess, before: number, after: number) {
  // The column is int4 and `^` and `&` are 32-bit: a value outside it would be judged by its low half (S67)
  if (!Number.isInteger(after) || after < 0 || after > 0x7fffffff) return false
  return actor.isCreator || ((before ^ after) & ~actor.permissions) === 0
}

/**
 * Answering someone's forgotten-password request (1.4): as resetting from
 * the Users page, only those ranked below you (0.9.13; it reached your own
 * level before). Never the Creator.
 */
export function canAnswerResetRequest(actor: InstanceAccess, target: InstanceAccess) {
  if (target.isCreator) return false
  if (actor.isCreator) return true
  // Only someone ranked below (0.9.13): a reset link is enough to sign in as them, and giving a role says it reaches
  // "everyone ranked below them"; an Admin's own request is the Creator's, or a higher role's, to answer
  return rankOf(target) < rankOf(actor)
}

export const InstanceRoleNameSchema = z.string().trim().min(1, tk('Give the role a name')).max(32)

// A role's permissions fit the column (a signed 32-bit integer) and JavaScript's bit operators (0.10.0 F9, S67: a larger
// number reached the insert, Postgres said "integer out of range", and the answer was a 500)
const InstanceRolePermissionsSchema = z.number().int().min(0).max(0x7fffffff)
export const CreateInstanceRoleSchema = z.object({
  name: InstanceRoleNameSchema,
  permissions: InstanceRolePermissionsSchema.default(0),
})
export const UpdateInstanceRoleSchema = z.object({
  name: InstanceRoleNameSchema.optional(),
  permissions: InstanceRolePermissionsSchema.optional(),
})

/**
 * The bits a create (before 0) or a change newly sets that are no instance permission (0.10.0 F9, S67): bit 23, Candr's
 * 24–30 and the sign bit, which only the Creator could store until then. Refused as UNKNOWN_PERMISSION. A bit already on
 * the role may stay, so the Roles page, which sends the whole value back, keeps working for such a role.
 */
export function unknownInstanceBits(before: number, after: number) {
  return after & ~before & ~ALL_INSTANCE_PERMISSIONS
}
// The roles you may reorder, highest first (only roles below your own).
// (1000 at most, 0.10.0: far past any instance's roles, so a list can't be thousands of ids read one by one)
export const ReorderInstanceRolesSchema = z.object({ roleIds: z.array(z.string().uuid()).min(1).max(1000) })

// Users page: change someone's role or server slots.
export const UpdateAccountSchema = z.object({
  roleId: z.string().uuid().optional(),
  // null: back to the instance default
  serverSlots: z.number().int().min(0).max(100).nullable().optional(),
  // Taking Host away from someone whose invites made Hosts (0.9.20): they keep it (the default), or become Users too
  madeHosts: z.enum(['keep', 'demote']).optional(),
})
// Undo taking Host away (0.9.20): back to the role they had, and the Hosts below them who became Users with them
// Undo puts back the role written down with the take (never one the client names): a roleId, if sent, must be that one
export const UndoTakeHostSchema = z.object({ roleId: z.string().uuid().optional(), take: z.string().uuid() })

// Who must confirm their email before posting (6.4): nobody, people in
// servers that switch it on, or everyone everywhere.
export const EmailVerificationModes = ['off', 'servers', 'everywhere'] as const
export type EmailVerificationMode = (typeof EmailVerificationModes)[number]

export const ServerSlotsSchema = z.number().int().min(0).max(100)

// GIF ratings (0.9.14): how far Klipy's search may go, as films are rated, chosen by an Admin
// (Instance admin → Messages). PG-13 unless one chooses; R only ever by the Admin's choice, or in a
// channel marked 18 and over for someone who has said they are.
export const GifRatings = ['g', 'pg', 'pg-13', 'r'] as const
export type GifRating = (typeof GifRatings)[number]
export const DEFAULT_GIF_RATING: GifRating = 'pg-13'

export const InstanceNameSchema = z.string().trim().min(1, tk('Instance name is required')).max(64)

/** The limits Access offers on the accounts each server invite may create (0.10.0); none is null. */
export const SERVER_INVITE_SIGN_UPS = [1, 5, 10, 25, 100] as const

/**
 * The sign-up check (0.10.0, K4): off, Built in ('altcha', proof of work the person's device does, nothing loaded from
 * elsewhere), or an outside provider an instance's deploy/.env allows. Asked at sign-up, with an invite or without, and
 * at the forgotten-password request; never at signing in or at a provider's sign-up.
 */
export const SignUpCheckKinds = ['off', 'altcha', 'turnstile', 'hcaptcha'] as const
export type SignUpCheckKind = (typeof SignUpCheckKinds)[number]
/**
 * Whether hCaptcha is offered as the sign-up check at all (0.10.0 k4d-hide): false in 0.10.0. The real-key check on a
 * droplet failed (2026-11-17): the frame
 * page's sandbox passes to hCaptcha's own frames, whose challenge scripts are then refused, so a real key never
 * passes. Off, the server never asks hCaptcha (an instance that saved it asks Built in, its keys kept), refuses saving
 * it, ignores deploy/.env's SIGN_UP_CHECK_PROVIDER=hcaptcha (and so does the web image), Access offers Off and Built in
 * only, and the desktop app never lets hCaptcha's script run. k4e moves the frame page to its own address and turns this
 * on after a real-key check. Read by the server (lib/signUpCheck.ts's hcaptchaOffered); the web image's
 * 19-slandr-sign-up-check.envsh and the desktop app's policy.js keep copies, which packages/shared/test/policies.test.mjs
 * holds to this one. The suites turn it on for themselves outside production (SIGN_UP_CHECK_TEST_HCAPTCHA, the desktop
 * app's SLANDR_TEST_HCAPTCHA), so the hCaptcha paths stay tested for k4e.
 */
export const HCAPTCHA_OFFERED: boolean = false
/** What the purpose of a check is: an account made, or a reset link asked for. An answer for one never passes the other. */
export const SignUpCheckPurposes = ['sign-up', 'reset'] as const
export type SignUpCheckPurpose = (typeof SignUpCheckPurposes)[number]
/** The request header that carries the answer (GET /api/sign-up-check/challenge's, solved), never the body. */
export const SIGN_UP_CHECK_HEADER = 'X-Slandr-Check'

/**
 * Whether servers may make group invites (0.10.0 k4c, S122): Access's "Servers can make group invites", which counts only
 * while "Server invites can create accounts" is on too (fix round 2, S1). Access hides the switch while server invites
 * make no accounts, so a switch left on there can't be seen or turned off; it's off with it. Asked by sign-up
 * (lib/invites.ts's groupInvite), a server's invite route (groupInviteRefused) and the invite dialog.
 */
export const serverGroupInvitesOn = (s: { serverGroupInvites?: boolean | null; serverInvitesCreateAccounts?: boolean | null } | null | undefined) =>
  !!s?.serverGroupInvites && !!s?.serverInvitesCreateAccounts

// What anyone (signed in or not) can learn about the instance: enough to
// show the right sign-in, registration and setup screens.
export const InstanceInfoSchema = z.object({
  name: z.string(),
  setupComplete: z.boolean(),
  openRegistration: z.boolean(),
  // While registration is invite-only (0.10.0): whether a server's invite (or a public server's Join link) can create an
  // account, and how many accounts each one may create (null: no limit). Instance invites always can.
  serverInvitesCreateAccounts: z.boolean(),
  serverInviteSignUps: z.number().int().nullable(),
  // Whether a server's invite may be a group invite (0.10.0 k4c, S122): Access's switch, off by default
  serverGroupInvites: z.boolean(),
  // The sign-up check (0.10.0, K4): which one sign-up and the forgotten-password request ask, and an outside provider's
  // site key (null for off and Built in)
  signUpCheck: z.object({ kind: z.enum(SignUpCheckKinds), siteKey: z.string().nullable() }),
  // Servers a new Host can own
  defaultServerSlots: z.number().int(),
  // Outgoing email works (6.5): password reset links, verification…
  emailEnabled: z.boolean(),
  emailVerification: z.enum(EmailVerificationModes),
  // Voice channels work (LiveKit is set up)
  voiceEnabled: z.boolean(),
  // Messages (6.7): the largest file people can attach, in MB, and whether
  // links to the trusted sites get previews
  attachmentLimitMb: z.number().int(),
  // GIF search through Klipy (0.7.7)
  gifSearch: z.boolean().optional(),
  linkPreviews: z.boolean(),
  // The looser list of link previews (0.9.15: Reddit, X, Bluesky…), off until an Admin turns it on
  loosePreviews: z.boolean().optional(),
  // Whether people here may encrypt their DMs end to end (0.9.2)
  e2eeEnabled: z.boolean().optional(),
  // Voice and video (6.8): how many people can share a screen at once in one channel
  screenSharesPerChannel: z.number().int(),
  // Calls through strict networks (TURN on port 443): its name, or null when off
  turnDomain: z.string().nullable(),
  // Other ways to sign in (0.6.0), in the order they're offered
  signInProviders: z.array(z.object({ id: z.string(), kind: z.enum(SignInProviderKinds), name: z.string() })).max(100),
  // About <instance> (0.7.2): whether it's written, the version people
  // accept (raised when a change needs accepting again), and when the
  // Admins last let everyone know about a change (the Front page card says Updated), and (0.9.19) when it was last saved.
  // revision (1.0.0): the record's row of the text in force, null while it's empty; a sign-up sends it back
  about: z.object({ written: z.boolean(), version: z.number().int(), newsAt: z.string().nullable(), updatedAt: z.string().nullable().optional(), revision: z.number().int().nullable().optional() }),
  // The privacy notice (1.0.0): empty (off) until an Admin writes it; shown at sign-up and at /privacy, never accepted
  privacy: z.object({ written: z.boolean(), revision: z.number().int().nullable(), updatedAt: z.string().nullable() }).optional(),
  // Public servers (0.9.10): whether any can be found and joined without an invite, and whether there is one to find
  publicServers: z.boolean().optional(),
  hasPublicServers: z.boolean().optional(),
  landingPage: z.boolean().optional(),
  // Who runs this instance, said on the sign-in page, the front page and the Guide (0.10.0, K9): on unless turned off
  whoRunsLine: z.boolean().optional(),
  // Whether a signed-out visitor gets the front page at / (0.9.19): the visitor's page is on and lists a server (an
  // age-restricted one isn't listed there), the test the page itself makes
  visitorPage: z.boolean().optional(),
  // Bots (0.8.0): how many each account may make; 0 means nobody makes new ones
  botsPerAccount: z.number().int().optional(),
  // Call capacity (0.9.0): each server's default limits, and the whole instance's
  callLimits: z.object({
    perServer: z.object({ people: z.number().int(), cameras: z.number().int(), screens: z.number().int() }),
    instance: z.object({ people: z.number().int(), cameras: z.number().int(), screens: z.number().int() }),
  }).optional(),
  // Video quality (0.9.0): the steps every server publishes at unless given its own
  videoQuality: z.object({ camera: z.string(), screen: z.string() }).optional(),
  // Voice quality: the step every server's microphones send at unless given its own
  voiceQuality: z.string().optional(),
  // Languages (0.9.20): the instance's own (its public pages, emails, the fallback) and those people can choose, English first
  language: z.string().optional(),
  languages: z.array(z.string()).max(500).optional(),
  // Slandr's version (0.8.0), so a program knows which API it talks to
  version: z.string().optional(),
})

// About <instance> (0.7.2): the page itself, in Markdown. Anyone can read it.
export const ABOUT_MAX_LENGTH = 20_000
export const AboutPageSchema = z.object({
  body: z.string(),
  version: z.number().int(),
  updatedAt: z.string().nullable(),
  // The last change the Admins let everyone know about
  newsAt: z.string().nullable(),
  newsBy: z.string().nullable(),
  changeNote: z.string().nullable(),
  // How many public servers this person would find listed (0.9.19; 0 while public servers are off, and signed
  // out the age-restricted ones aren't counted). GET's alone: what PUT returns leaves it out
  publicServers: z.number().int().optional(),
  // The record's row of this text (1.0.0), null while it's empty
  revision: z.number().int().nullable().optional(),
})
export type AboutPage = z.infer<typeof AboutPageSchema>

// The privacy notice (1.0.0): an instance document in Markdown, empty (off) until an Admin writes it. Anyone reads it,
// signed out too; sign-up names it beside the front page. It's shown, not accepted: an account keeps the revision in
// force when it was made.
export const PRIVACY_MAX_LENGTH = 60_000
export const PrivacyNoticeSchema = z.object({
  body: z.string(),
  revision: z.number().int().nullable(),
  updatedAt: z.string().nullable(),
})
export type PrivacyNotice = z.infer<typeof PrivacyNoticeSchema>
export const UpdatePrivacySchema = z.object({
  body: z.string().max(PRIVACY_MAX_LENGTH, tk('Keep it under {{max, number}} characters', FILLED_IN_LATER)),
})
export type UpdatePrivacyInput = z.infer<typeof UpdatePrivacySchema>

// The record (1.0.0): every save of the front page or the privacy notice, as History lists it. version is the front
// page's (0 for the privacy notice, which has none); beforeRecord marks the text as it stood when the record began.
export interface DocumentRevision {
  id: number
  document: 'front' | 'privacy'
  version: number
  savedAt: string
  savedBy: { id: string; name: string } | null
  acceptAgain: boolean
  changeNote: string | null
  beforeRecord: boolean
  /** Saved empty: the page was taken down */
  empty: boolean
  /** The whole text: only when one revision is read */
  body?: string
}

// Saving it (6.13): "Let everyone know" marks the Front page card Updated until
// people read it; "Ask everyone to accept it again" (which implies it)
// stops everyone posting until they accept.
export const UpdateAboutSchema = z.object({
  body: z.string().max(ABOUT_MAX_LENGTH, tk('Keep it under {{max, number}} characters', FILLED_IN_LATER)),
  letEveryoneKnow: z.boolean().default(false),
  acceptAgain: z.boolean().default(false),
  changeNote: z.string().trim().max(200).optional(),
})
export type UpdateAboutInput = z.infer<typeof UpdateAboutSchema>

// Accepting it: the version you read, so a change made meanwhile isn't
// accepted unseen.
// revision (1.0.0): the record's row the page showed; a quiet save made meanwhile is refused too. Left out by an older
// app, which is checked by the version only.
// Both are compared in the database (an int column), so held to what one holds.
const DOCUMENT_ID_MAX = 2_147_483_647
export const AcceptAboutSchema = z.object({ version: z.number().int().min(0).max(DOCUMENT_ID_MAX), revision: z.number().int().min(1).max(DOCUMENT_ID_MAX).optional() })

// ------------------------------------------------------------------
// Search and sharing (0.9.18): how the front page, and each public server's page, show in search results and in a
// link someone shares. Empty words are made from the name and the welcome (or the server's description), as before.
// ------------------------------------------------------------------
export const SEARCH_TITLE_MAX = 70
/** Past this, search results cut the title short: the field says so */
export const SEARCH_TITLE_HINT = 60
export const SEARCH_DESCRIPTION_MAX = 160
// (each field's whole message, its limit named: issueValues fills in {{max}})
const searchWords = (max: number, message: string) => z.string().trim().max(max, message).nullable()
  .transform((t) => t || null)
/**
 * A search engine's verification code: letters, digits, - and _, up to 100. A pasted meta tag is fine (only its
 * content="…" is kept); anything else isn't a code, so nothing an Admin types can reach the page's markup.
 */
export const VERIFICATION_CODE = /^[A-Za-z0-9_-]{1,100}$/
export function verificationCode(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  const tag = /^<meta\b[^>]*\bcontent\s*=\s*(["'])([^"']*)\1[^>]*>$/i.exec(text)
  const code = tag ? tag[2].trim() : text
  return VERIFICATION_CODE.test(code) ? code : null
}
const VerificationSchema = z.string().max(400).nullable()
  .refine((t) => !t?.trim() || verificationCode(t) !== null, tk('That isn’t a code: letters, digits, - and _ only. Paste the HTML tag, or only the code in it.'))
  .transform((t) => (t?.trim() ? verificationCode(t) : null))
// Front page → Language (0.9.20): the front page's language and the languages people can choose (English always)
export const UpdateLanguagesSchema = z.object({
  language: z.enum(LanguageCodes).optional(),
  languages: z.array(z.enum(LanguageCodes)).max(LanguageCodes.length).optional(),
})
export type UpdateLanguagesInput = z.infer<typeof UpdateLanguagesSchema>

export const UpdateSearchSchema = z.object({
  title: searchWords(SEARCH_TITLE_MAX, tk('Keep the title under {{max}} characters', FILLED_IN_LATER)).optional(),
  description: searchWords(SEARCH_DESCRIPTION_MAX, tk('Keep the description under {{max}} characters', FILLED_IN_LATER)).optional(),
  google: VerificationSchema.optional(),
  bing: VerificationSchema.optional(),
})
export type UpdateSearchInput = z.input<typeof UpdateSearchSchema>
/** Instance admin → Front page's Search and sharing, as saved, with what an empty field becomes. */
export interface InstanceSearch {
  title: string | null
  description: string | null
  /** The preview image an Admin uploaded (null: Slandr's icon) */
  image: string | null
  google: string | null
  bing: string | null
  /** Keep this instance out of search engines */
  hidden: boolean
  /** What goes out for an empty title or description */
  auto: { title: string; description: string }
  /** Whether the front page shows at all: the switch on, public servers allowed, and one to show */
  showing: boolean
  /** How many public servers it would show */
  publicServers: number
}

// The instance's own source address (1.0.0): a plain http or https web address, 500 characters at most; kept as the
// URL reads it (fix round 2, N4: https://ＧＩＴ.example.edu is kept as https://git.example.edu/, the host its link goes to)
export const SOURCE_URL_MAX = 500
export const SourceUrlSchema = z.string().trim()
  .max(SOURCE_URL_MAX, tk('Keep it under {{max, number}} characters', FILLED_IN_LATER))
  .refine(isSourceAddress, tk('Give a web address that starts with https:// or http://'))
  .transform((v) => new URL(v).href)
  .pipe(z.string().max(SOURCE_URL_MAX, tk('Keep it under {{max, number}} characters', FILLED_IN_LATER)))

/**
 * GET /api/instance/source (1.0.0), public: what this instance runs and where its source is. `official` is the
 * archive of the version the server runs; `sourceUrl` the Admins' own address, when they set one; `plugins` the
 * server's plugins (SLANDR_PLUGINS), each with what its package.json says, never a path.
 */
export interface SourcePlugin { name: string; version?: string; license?: string; source?: string }
export interface InstanceSource { version: string; sourceUrl: string | null; official: string; plugins: SourcePlugin[] }

export const UpdateInstanceSchema = z.object({
  openRegistration: z.boolean().optional(),
  serverInvitesCreateAccounts: z.boolean().optional(),
  serverInviteSignUps: z.number().int().nullable().refine((n) => n === null || (SERVER_INVITE_SIGN_UPS as readonly number[]).includes(n)).optional(),
  serverGroupInvites: z.boolean().optional(),
  // The sign-up check (0.10.0, K4): off or Built in here; an outside provider has its keys and its own route
  signUpCheck: z.enum(['off', 'altcha']).optional(),
  // Public servers (0.9.10), and the landing page a signed-out visitor sees when there is one
  publicServers: z.boolean().optional(),
  landingPage: z.boolean().optional(),
  whoRunsLine: z.boolean().optional(),
  defaultServerSlots: ServerSlotsSchema.optional(),
  emailVerification: z.enum(EmailVerificationModes).optional(),
  attachmentLimitMb: z.union([z.literal(5), z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).optional(),
  linkPreviews: z.boolean().optional(),
  loosePreviews: z.boolean().optional(),
  // (1.0.0: whether people may encrypt their DMs isn't set here any more; an older app's e2eeEnabled is dropped unread,
  // so the Admin's setting stays as it was stored, instance_settings.e2ee_enabled)
  screenSharesPerChannel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5), z.literal(10)]).optional(), // SCREEN_SHARE_LIMITS
  botsPerAccount: BotsPerAccountSchema.optional(),
  // Call capacity (0.9.0): the defaults for each server, and the whole instance's
  callPeoplePerServer: CallLimitSchema.optional(),
  callCamerasPerServer: CallLimitSchema.optional(),
  callScreensPerServer: CallLimitSchema.optional(),
  callPeople: CallLimitSchema.optional(),
  callCameras: CallLimitSchema.optional(),
  callScreens: CallLimitSchema.optional(),
  // Video quality (0.9.0)
  cameraQuality: CameraQualitySchema.optional(),
  screenQuality: ScreenQualitySchema.optional(),
  // Voice quality
  voiceQuality: VoiceQualitySchema.optional(),
  // People talking at once in one channel (0.9.18, part seven): the ceiling for every voice channel
  // null (0.9.18, slice 7b): back to the machine's own proposal
  callTalking: z.number().int().min(1).max(CALL_TALKING_MAX).nullable().optional(),
  // People in one call (0.9.18, slice 7b): the ceiling on people in any one voice channel's call
  callChannelPeople: z.number().int().min(CALL_CHANNEL_PEOPLE_MIN).max(CALL_CHANNEL_PEOPLE_MAX).nullable().optional(),
  // Check for a newer Slandr (0.9.14): once a day, off by default
  versionCheck: z.boolean().optional(),
  // Keep this instance out of search engines (0.9.18, Instance admin → Front page)
  searchHidden: z.boolean().optional(),
  // Where this instance's Admins publish its source (1.0.0, Instance admin → Front page): for a changed Slandr, the
  // GNU AGPL asks them to offer it to everyone who uses it. null clears it (then /source names the official archive only)
  sourceUrl: SourceUrlSchema.nullable().optional(),
})

// Body of Better Auth's POST /api/auth/sign-up/email, enforced by the
// before-hook in apps/server/src/lib/auth.ts:
// - instanceName: only during first-run setup, and makes you the Creator;
//   setupCode must come with it (printed by deploy/setup.sh and the server).
//   It marks the setup sign-up; its value is ignored, as the instance is
//   named for its domain;
// - inviteCode: a server or instance invite, needed while registration is
//   closed. A server invite also joins you to that server;
// - acceptAbout: accepting About <instance>, needed once it's written.
export const SignUpSchema = RegisterSchema.extend({
  instanceName: InstanceNameSchema.optional(),
  setupCode: z.string().max(32).optional(),
  inviteCode: InviteCodeSchema.optional(),
  // "I've read and accept About <instance>" (0.7.2): needed once it's written
  acceptAbout: z.boolean().optional(),
  // The record's rows of the front page and the privacy notice the page showed (1.0.0): one that's no longer current is
  // refused (ABOUT_CHANGED, PRIVACY_CHANGED), so what's recorded is what was read; left out, the current ones. A page
  // that showed no privacy notice sends 0 (fix round 1): a notice written since is refused too
  aboutRevision: z.number().int().min(1).max(2_147_483_647).optional(),
  privacyRevision: z.number().int().min(0).max(2_147_483_647).optional(),
  // The public page that led here (0.9.19), from the address the press sent the browser to: 'front' or a public
  // server's id, read by the server (lib/signUpFrom.ts); anything else is dropped, never refused
  from: z.string().max(64).optional().catch(undefined),
  // The settings an account may set itself, which Better Auth also takes at sign-up (lib/auth.ts' additionalFields with
  // input: true), each checked as at update-user; and Better Auth's own keys for this path besides name, email and
  // password (image is refused before this, with its own words)
  ...UpdateProfileSchema.omit({ name: true }).shape,
  callbackURL: z.string().max(2048).optional(),
  rememberMe: z.boolean().optional(),
// Nothing else (0.10.0 F9a): a key none of the app's pages, the desktop app (0.9.21's pages too), first-run setup, an
// invite's page or a provider's return sends is refused, 400 Validation failed (isAdmin, role, emailVerified…), where
// Better Auth's additionalFields only left it out of the row
}).strict()

// Instance invites create an account without joining any server, so there's
// no landing channel.
export const CreateInstanceInviteSchema = CreateInviteSchema.omit({ channelId: true })

/**
 * The instance's own jobs (0.9.18, the server's lib/jobs.ts), one at a time in each lane: `storage` (measuring and
 * cleaning the disk, run by the server; read with Manage storage), `backup` (the backup container) and `host` (the host
 * helper), both the Creator's only, and (0.9.21) `erasure` (an account's posts deleted with it, run by the server; read
 * with Manage users, never naming whose). A job's row stays as its record when it ends.
 */
export const JobLanes = ['storage', 'backup', 'host', 'erasure'] as const
export type JobLane = (typeof JobLanes)[number]
/** queued → running → done, failed, or stopped (asked to stop, or cut off by a restart: what was done stays done) */
export const JobStatuses = ['queued', 'running', 'done', 'failed', 'stopped'] as const
export type JobStatus = (typeof JobStatuses)[number]

export interface JobView {
  id: string
  lane: JobLane
  /** What it does, named by its lane's code (`measure`, `cleanup`, `backup-now`, `update`…) */
  kind: string
  status: JobStatus
  /** Who asked for it; null for the schedule, or an account since deleted */
  requestedBy: { id: string; name: string } | null
  /**
   * How far it has got: the step it is on, and a percentage, counts or bytes where it knows them; a backup's also the
   * steps it finished (with their bytes and seconds) and about how long the one it's on has left
   */
  progress: {
    step?: string; percent?: number; done?: number; total?: number; bytes?: number
    steps?: { step: string; bytes?: number; seconds?: number }[]; secondsLeft?: number
    /** An update's two versions (the host lane, 0.9.18) */
    from?: string; to?: string
  } | null
  /** What it found or did, once it ended */
  result: Record<string, unknown> | null
  /** Why it failed or stopped, in plain words */
  error: string | null
  /** Its log, newest last, at most 200 lines */
  lines: string[]
  stopRequested: boolean
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type InstanceInfo = z.infer<typeof InstanceInfoSchema>
export type CreateInstanceRoleInput = z.infer<typeof CreateInstanceRoleSchema>
export type UpdateAccountInput = z.infer<typeof UpdateAccountSchema>
export type UpdateInstanceInput = z.infer<typeof UpdateInstanceSchema>
export type SignUpInput = z.infer<typeof SignUpSchema>
export type CreateInstanceInviteInput = z.infer<typeof CreateInstanceInviteSchema>
