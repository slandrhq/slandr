import { tk } from '../i18n/index.js'

/**
 * Instance permissions (6.x): what an account's instance role lets it do
 * across the whole instance. The bits, INSTANCE_ADMIN_PERMISSIONS and hasInstancePermission are the Interface
 * Definitions' since 0.9.21 (MIT, packages/interface/src/permissions.ts), the same objects re-exported here.
 */
import { ALL_INSTANCE_PERMISSIONS, InstancePermissions } from '@slandr/interface'
export { ALL_INSTANCE_PERMISSIONS, INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, hasInstancePermission } from '@slandr/interface'
export type { InstancePermission } from '@slandr/interface'

/** The instance permission bits kept for Candr (24–30); Slandr never defines one here. */
export const RESERVED_INSTANCE_PERMISSION_BITS = { first: 24, last: 30 } as const
export const RESERVED_INSTANCE_PERMISSIONS = ((1 << 31) - 1) & ~((1 << 24) - 1)

// The seeded roles, matching the ranks from before instance roles existed.
// Admins can promote to Admin but not demote Admins, and have no unlimited
// servers; both are the Creator's unless a role is given them.
export const DEFAULT_ADMIN_PERMISSIONS = ALL_INSTANCE_PERMISSIONS & ~InstancePermissions.REMOVE_ADMINS & ~InstancePermissions.UNLIMITED_SERVERS
export const DEFAULT_HOST_PERMISSIONS = InstancePermissions.OWN_SERVERS | InstancePermissions.MAKE_BOTS
export const DEFAULT_USER_PERMISSIONS = 0

/**
 * For the Roles page: groups, labels and what each permission does. Phrases for the catalog (0.9.20), translated where
 * they're drawn (`t(p.label)`); a group's English is also its id.
 */
export const INSTANCE_PERMISSION_INFO: { key: keyof typeof InstancePermissions; group: string; label: string; description: string }[] = [
  { key: 'MANAGE_USERS', group: tk('People'), label: tk('Manage users'), description: tk('Change the role and server slots of people below you, deactivate or restore their accounts, and make and give the instance’s badges.') },
  { key: 'ADD_ADMINS', group: tk('People'), label: tk('Add admins'), description: tk('Give someone your own role.') },
  { key: 'REMOVE_ADMINS', group: tk('People'), label: tk('Remove admins'), description: tk('Take your own role away from someone.') },
  { key: 'RESET_PASSWORDS', group: tk('People'), label: tk('Reset passwords'), description: tk('Send or hand over one-time reset links, answer reset requests, and turn off someone’s 2FA. Together that is enough to sign in as them.') },
  { key: 'REMOVE_AVATARS', group: tk('People'), label: tk('Remove avatars'), description: tk("Remove someone's avatar.") },
  { key: 'MANAGE_ROLES', group: tk('People'), label: tk('Manage instance roles'), description: tk('Create, edit, reorder and delete roles below yours.') },
  { key: 'OWN_SERVERS', group: tk('Hosting'), label: tk('Own servers'), description: tk('Create and own servers, up to their server slots.') },
  { key: 'UNLIMITED_SERVERS', group: tk('Hosting'), label: tk('Unlimited servers'), description: tk('No server slot limit.') },
  { key: 'HOST_INVITES', group: tk('Hosting'), label: tk('Make host invites'), description: tk('Invites that make whoever opens them a Host, with no monthly limit.') },
  { key: 'MAKE_BOTS', group: tk('Hosting'), label: tk('Make bots'), description: tk("Make bot accounts, up to the instance's number for each account. Bots already made keep working without it.") },
  { key: 'IMPORT_SERVERS', group: tk('Hosting'), label: tk('Import servers'), description: tk('Bring a server in from an archive or from Discord, as a new server of their own. An import can write a great deal at once.') },
  { key: 'PUBLIC_SERVERS', group: tk('Servers'), label: tk('Public servers'), description: tk('Decide which servers are public: approve a Principal’s request, take a server off the list, mark one age-restricted or a demo server. Their own servers go public without asking.') },
  { key: 'MANAGE_ACCESS', group: tk('Instance'), label: tk('Manage access'), description: tk('Registration, instance invites, email verification and default slots; sign-in providers; the largest attachment, link previews, GIF search and encryption; bots for each account; public servers; call limits and quality, and the call problems people report; themes.') },
  { key: 'MANAGE_EMAIL', group: tk('Instance'), label: tk('Manage email'), description: tk('Turn outgoing email off, change the name it is sent as, and propose a mail server or a new address. A new server or address waits for the Creator’s approval.') },
  { key: 'EDIT_ABOUT', group: tk('Instance'), label: tk('Edit the front page'), description: tk('Write the welcome, rules, terms and news on the front page, and how it shows in search, and ask everyone to accept a change.') },
  { key: 'VIEW_AUDIT_LOG', group: tk('Instance'), label: tk('View audit log'), description: tk('See every moderation and permission change.') },
  { key: 'MANAGE_STORAGE', group: tk('Instance'), label: tk('Manage storage'), description: tk('See how much room the instance has left and what fills it, and clean up old files to make room, with a preview of what would go first.') },
  { key: 'VIEW_SERVERS', group: tk('Servers'), label: tk('View servers'), description: tk('See every server and open any of them, private channels included, without changing anything.') },
  { key: 'MODERATE_SERVERS', group: tk('Servers'), label: tk('Moderate servers'), description: tk('Open any server as a moderator: post, delete messages, time out, remove and ban, lock the server down, and handle its reports and held messages. Shown in red.') },
  { key: 'DELETE_SERVERS', group: tk('Servers'), label: tk('Delete servers'), description: tk('Delete any server.') },
  { key: 'HANDLE_REPORTS', group: tk('Servers'), label: tk('Handle reports'), description: tk('See and act on reports about DMs, group DMs and profiles, and reports servers pass on.') },
  { key: 'MANAGE_SAFETY', group: tk('Servers'), label: tk('Manage safety'), description: tk('Keep the filters that read every server, add ready-made lists, name the list of scam sites, and clear an answer to the 18-or-older question.') },
  { key: 'LOCK_SETTINGS', group: tk('Servers'), label: tk('Lock server settings'), description: tk("Set and lock a server's name, icon, invites, video, files or onboarding, for one server or every server, and put a server's owner title back to Principal.") },
]
