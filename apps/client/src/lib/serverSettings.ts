import { Permissions, hasPermission, type Permission } from '@slandr/shared'
import type { ServerAccess } from './types'

import { SETTINGS_SECTIONS, extraServerSettingsSections } from './registry'

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

/** Which server settings sections you can open (empty: no settings for you). */
export function settingsSections(access: ServerAccess | undefined): SettingsSection[] {
  if (!access) return []
  const has = (bit: Permission) => access.isOwner || hasPermission(access.permissions, bit)
  return [
    ...(has(Permissions.MANAGE_SERVER) ? ['overview' as const] : []),
    // Its own theme (0.9.18, part ten): how it looks while people are in it, for those who manage it, as its icon
    ...(has(Permissions.MANAGE_SERVER) ? ['theme' as const] : []),
    // Who's in it and their roles: for those who give roles, remove or ban
    ...(has(Permissions.MANAGE_ROLES) || has(Permissions.TIMEOUT_MEMBERS) || has(Permissions.KICK_MEMBERS) || has(Permissions.BAN_MEMBERS) ? ['members' as const] : []),
    // (an instance Admin looking in to moderate reads them too, and may put the owner's title back to Principal: 0.9.20)
    ...(has(Permissions.MANAGE_ROLES) || access.adminView === 'moderate' ? ['roles' as const] : []),
    // The server's own badges (0.9.19, part nine): made and given by whoever gives roles
    ...(has(Permissions.MANAGE_ROLES) ? ['badges' as const] : []),
    // A server's own emoji and GIFs (0.7.7)
    ...(has(Permissions.MANAGE_EMOJI) ? ['emoji' as const] : []),
    ...(has(Permissions.MANAGE_INVITES) ? ['invites' as const] : []),
    // Bots (0.8.0): adding programs to the server
    ...(has(Permissions.MANAGE_SERVER) ? ['bots' as const] : []),
    // Outgoing webhooks (0.9.2): addresses the instance calls when something happens here
    ...(has(Permissions.MANAGE_SERVER) ? ['webhooks' as const] : []),
    // Export (0.9.2): the whole server as an archive, for its Principal only
    ...(access.isOwner ? ['export' as const] : []),
    // Onboarding (4.11): the welcome, rules, roles to pick and channels to start in
    ...(has(Permissions.MANAGE_SERVER) ? ['onboarding' as const] : []),
    ...(has(Permissions.BAN_MEMBERS) ? ['bans' as const] : []),
    // Reports (4.7): for those who can delete messages, remove or ban
    ...(has(Permissions.MANAGE_MESSAGES) || has(Permissions.KICK_MEMBERS) || has(Permissions.BAN_MEMBERS) ? ['reports' as const] : []),
    // Safety (4.8): lockdown for those who can remove people, the rest with Manage server
    ...(has(Permissions.MANAGE_SERVER) || has(Permissions.KICK_MEMBERS) || has(Permissions.BAN_MEMBERS) ? ['safety' as const] : []),
  ]
}

/**
 * Whether Server settings opens for this person at all (0.9.19): Slandr's sections, or any section a module registered
 * that they see (lib/registry.ts). Someone a module gives a section to, and Slandr none, still finds the entry.
 */
export function canOpenServerSettings(access: ServerAccess | undefined): boolean {
  if (!access) return false
  return settingsSections(access).length > 0 || extraServerSettingsSections.some((x) => x.visible(access))
}

/**
 * What /servers/:id/settings/:section shows (0.9.19), from the sections this person can open: Slandr's (`sections`)
 * and a module's they see (`extras`). 'render' the section; 'menu' a phone's list of them (no section named);
 * 'back' to the server (nothing to open); 'redirect' to the first section they can open, Slandr's first, else a
 * module's, when the named one is neither (a computer with no section named, or one they can't open).
 */
export type ServerSettingsTarget = { kind: 'render' } | { kind: 'menu' } | { kind: 'back' } | { kind: 'redirect'; section: string }

export function serverSettingsTarget(section: string | undefined, sections: readonly string[], extras: readonly { id: string }[], { desktop }: { desktop: boolean }): ServerSettingsTarget {
  if (sections.length === 0 && extras.length === 0) return { kind: 'back' }
  if (!section && !desktop) return { kind: 'menu' }
  if (section && (sections.includes(section) || extras.some((x) => x.id === section))) return { kind: 'render' }
  return { kind: 'redirect', section: sections[0] ?? extras[0].id }
}
