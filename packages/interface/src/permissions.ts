// Slandr's permission bits and the checks on them (0.9.21): moved here from @slandr/shared (AGPL), which re-exports
// them, so a plugin or a bot checks access with Slandr's own bits and helpers under the MIT License. The same objects
// everywhere: Slandr's code and a plugin's compare the very values the server reads.

// Server permissions are 64-bit (0.7.5): bigints here and in the database,
// decimal strings in JSON (BigInt.prototype.toJSON on the server).
// Frozen (0.9.19): plugins are handed this very object (PluginContext.permissions), so nothing can change a bit for everyone
/** @since 0.9.21 */
export const Permissions = Object.freeze({
  VIEW_CHANNEL:     1n << 0n,
  SEND_MESSAGES:    1n << 1n,
  READ_HISTORY:     1n << 2n,
  MANAGE_MESSAGES:  1n << 3n,
  ATTACH_FILES:     1n << 4n,
  MENTION_EVERYONE: 1n << 5n,
  CONNECT_VOICE:    1n << 6n,
  SPEAK:            1n << 7n,
  MUTE_MEMBERS:     1n << 8n,
  DEAFEN_MEMBERS:   1n << 9n,
  MANAGE_CHANNELS:  1n << 10n,
  MANAGE_ROLES:     1n << 11n,
  MANAGE_SERVER:    1n << 12n,
  KICK_MEMBERS:     1n << 13n,
  BAN_MEMBERS:      1n << 14n,
  ADMINISTRATOR:    1n << 15n,
  CREATE_INVITE:    1n << 16n,
  MANAGE_INVITES:   1n << 17n,
  PIN_MESSAGES:     1n << 18n,
  MOVE_MEMBERS:     1n << 19n,
  VIDEO:            1n << 20n,
  // Pages (0.7.4): create, edit, reorder, delete and restore pages
  EDIT_PAGES:       1n << 21n,
  // Polls (0.7.5): post polls where they can post
  CREATE_POLLS:     1n << 22n,
  // 0.7.7: a server's own emoji and GIFs; your nickname here; anyone's
  MANAGE_EMOJI:     1n << 23n,
  CHANGE_NICKNAME:  1n << 24n,
  MANAGE_NICKNAMES: 1n << 25n,
  // 0.9.11, Discord parity. Two that stood under another until now: timeouts
  // were Kick members', reacting was Send messages'.
  TIMEOUT_MEMBERS:  1n << 26n,
  ADD_REACTIONS:    1n << 27n,
  // Threads, a forum's posts among them: replying in one, and locking,
  // closing, pinning, renaming and retagging anyone's
  SEND_IN_THREADS:  1n << 28n,
  MANAGE_THREADS:   1n << 29n,
  // Stages: running one, and raising a hand in its audience
  MANAGE_STAGE:     1n << 30n,
  REQUEST_TO_SPEAK: 1n << 31n,
  // Events: making them (and running your own), and anyone's
  CREATE_EVENTS:    1n << 32n,
  MANAGE_EVENTS:    1n << 33n,
  USE_SOUNDBOARD:   1n << 34n,
} as const)

/** @since 0.9.21 */
export type Permission = bigint

/**
 * Permissions as they arrive: a bigint, or a decimal string (JSON) or number (older callers).
 * @since 0.9.21
 */
export type PermissionBits = bigint | string | number

/** @since 0.9.21 */
export const toBits = (p: PermissionBits): bigint => (typeof p === 'bigint' ? p : BigInt(p))

/** @since 0.9.21 */
export function hasPermission(userPermissions: PermissionBits, permission: Permission): boolean {
  const bits = toBits(userPermissions)
  if (bits & Permissions.ADMINISTRATOR) return true
  return (bits & permission) !== 0n
}

/**
 * Instance permissions (6.x): what an account's instance role lets it do
 * across the whole instance. Every account holds exactly one instance role;
 * the Creator isn't a role and holds everything.
 */
// Frozen (0.9.19): plugins are handed this very object (PluginContext.permissions), so nothing can change a bit for everyone
/** @since 0.9.21 */
export const InstancePermissions = Object.freeze({
  // Change the role of accounts whose role is below yours and their server
  // slots, deactivate them and restore them; and (0.9.19) make the instance's
  // badges and give them, by the same rank rule or to yourself
  MANAGE_USERS:      1 << 0,
  // Also give someone your own role
  ADD_ADMINS:        1 << 1,
  // Also take your own role away from someone
  REMOVE_ADMINS:     1 << 2,
  // Reset passwords (per account, and answering forgotten-password requests),
  // and turn off someone's 2FA
  RESET_PASSWORDS:   1 << 3,
  REMOVE_AVATARS:    1 << 4,
  // Create, edit, reorder and delete roles below your own
  MANAGE_ROLES:      1 << 5,
  // Own servers, up to your slots (or the instance default)
  OWN_SERVERS:       1 << 6,
  // No server slot limit
  UNLIMITED_SERVERS: 1 << 7,
  // Invites that make whoever opens them a Host (a new account, or since 0.9.20 a User), with no monthly limit
  HOST_INVITES:      1 << 8,
  // Registration, instance invites, verification, default slots; and the
  // rest of the instance's own settings: sign-in providers, the attachment
  // limit, link previews, GIF search, encryption, bots for each account,
  // public servers, call limits and quality, themes; and the call problems
  // people report (0.9.16)
  MANAGE_ACCESS:     1 << 9,
  MANAGE_EMAIL:      1 << 10,
  VIEW_AUDIT_LOG:    1 << 11,
  // The Servers page, and opening any server read-only (6.3): everything a
  // member who sees every channel sees, and nothing changed
  VIEW_SERVERS:      1 << 12,
  // Opening any server as a moderator: post, delete messages, time out,
  // remove and ban, lock it down, and handle its reports and held messages
  MODERATE_SERVERS:  1 << 13,
  DELETE_SERVERS:    1 << 14,
  // Reports on DMs, group DMs and profiles, and what servers pass on (6.12)
  HANDLE_REPORTS:    1 << 15,
  // The front page (0.7.2 as About <instance>, renamed in 0.9.18): the welcome, rules, terms and news everyone reads,
  // and since 0.9.18 how it shows in search. The key keeps its old name, as the routes (/about) and fields do, so
  // links, roles and programs keep working.
  EDIT_ABOUT:        1 << 16,
  // Make bot accounts (0.9.0), up to the instance's number for each account
  MAKE_BOTS:         1 << 17,
  // Lock a server's settings (0.9.0): name, icon, invites, video, files, onboarding
  // Shown as Lock server settings (0.9.20 and 0.9.21 showed it by another name); the code name stays, modules use it
  LOCK_SETTINGS:     1 << 18,
  // Import a server from an archive (0.9.2): one import can write gigabytes
  IMPORT_SERVERS:    1 << 19,
  // Public servers (0.9.10): approve a server going public, take one off the list, mark it age-restricted
  PUBLIC_SERVERS:    1 << 20,
  // Safety (0.9.12): the filters every server is read by, the ready-made lists, and the list of scam sites
  MANAGE_SAFETY:     1 << 21,
  // Storage (0.9.18): what fills the instance's disk, measuring it, and cleaning up old files to make room
  MANAGE_STORAGE:    1 << 22,
  // Bit 23 is free for Slandr's next permission. Bits 24–30 are
  // reserved for Candr's (0.9.1), so the two never collide; bit 31 is the
  // sign bit of the integer column and stays unused.
} as const)

/** @since 0.9.21 */
export type InstancePermission = (typeof InstancePermissions)[keyof typeof InstancePermissions]

/** @since 0.9.21 */
export const ALL_INSTANCE_PERMISSIONS = Object.values(InstancePermissions).reduce((acc, bit) => acc | bit, 0)

/**
 * The permissions that open instance admin (the rest are about hosting).
 * @since 0.9.21
 */
export const INSTANCE_ADMIN_PERMISSIONS =
  ALL_INSTANCE_PERMISSIONS & ~InstancePermissions.OWN_SERVERS & ~InstancePermissions.UNLIMITED_SERVERS & ~InstancePermissions.HOST_INVITES & ~InstancePermissions.MAKE_BOTS & ~InstancePermissions.IMPORT_SERVERS

/** @since 0.9.21 */
export function hasInstancePermission(permissions: number, permission: InstancePermission) {
  return (permissions & permission) !== 0
}

/**
 * What an account may do across the instance (6.x). Every account holds one
 * instance role (its rank); the Creator, who set the instance up, isn't a
 * role and holds everything. `rank` is the role's position (higher outranks
 * lower); the Creator's is null, above every role.
 * @since 0.9.21
 */
export interface InstanceAccess {
  isCreator: boolean
  permissions: number
  role: { id: string; name: string; position: number } | null
  rank: number | null
  /**
   * 0.9.13: their role opens Instance admin (or they are the Creator) but the account has no password, so none of what
   * runs the instance is theirs until they set one (`permissions` then holds none of INSTANCE_ADMIN_PERMISSIONS).
   */
  passwordFirst?: boolean
}

/** @since 0.9.21 */
export function hasInstanceAccess(access: InstanceAccess | null | undefined, permission: InstancePermission) {
  if (!access) return false
  if (access.passwordFirst && (permission & INSTANCE_ADMIN_PERMISSIONS) !== 0) return false
  return access.isCreator || hasInstancePermission(access.permissions, permission)
}
