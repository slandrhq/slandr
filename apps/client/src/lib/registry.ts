import type { ReactNode } from 'react'
import type { InstancePermission } from '@slandr/shared'
import type { ServerAccess } from './types'

/**
 * Page registries (0.9.1): the lists of Instance admin pages and Server
 * settings sections that a build can add to. Slandr's own pages are
 * declared where they live (AdminLayout.tsx, lib/serverSettings.ts); a
 * module's client code (Candr's) calls register…() once, before the app
 * renders (from an import in main.tsx), and its pages take their place in
 * the navigation, the phone menus and the routes.
 */

export interface ExtraAdminPage {
  /** The route, under /admin: '/admin/compliance'. */
  to: string
  label: string
  /** The instance permission that opens it; null for anyone in Instance admin. */
  permission: InstancePermission | null
  icon: ReactNode
  /** What the route renders (inside the admin frame it draws itself, as the core pages do). */
  element: ReactNode
  /** The phone menu's group it joins: 'People', 'Servers and chat', 'The instance', or a new one. */
  group?: string
}

export interface ExtraServerSettingsSection {
  /** The section's id in the URL: /servers/:id/settings/<id>. Lower case, letters and dashes. */
  id: string
  label: string
  icon: ReactNode
  /** Whether this person sees it, from their access in the server. */
  visible: (access: ServerAccess) => boolean
  /** The section's content, inside the Server settings frame. */
  render: (props: { serverId: string; serverName: string; access: ServerAccess }) => ReactNode
  /** Needs the full width (as the roles editor does). */
  wide?: boolean
}

/**
 * Slandr's own Server settings sections, in their order (lib/serverSettings.ts reads them). A module's section can't
 * take one of these ids (0.9.19): it would open Slandr's page to whoever the module's section shows to.
 */
export const SETTINGS_SECTIONS = ['overview', 'theme', 'members', 'roles', 'badges', 'emoji', 'invites', 'bots', 'webhooks', 'export', 'onboarding', 'bans', 'reports', 'safety'] as const

export const extraAdminPages: ExtraAdminPage[] = []
export const extraServerSettingsSections: ExtraServerSettingsSection[] = []

export function registerAdminPage(page: ExtraAdminPage) {
  if (!page.to.startsWith('/admin/')) throw new Error(`An admin page's route starts with /admin/: ${page.to}`) // i18n-english: a module's developer reads it
  if (extraAdminPages.some((p) => p.to === page.to)) throw new Error(`An admin page is already registered at ${page.to}`) // i18n-english: a module's developer reads it
  extraAdminPages.push(page)
}

export function registerServerSettingsSection(section: ExtraServerSettingsSection) {
  if (!/^[a-z][a-z0-9-]*$/.test(section.id)) throw new Error(`A settings section's id is lower-case letters, digits and dashes: ${section.id}`) // i18n-english: a module's developer reads it
  if ((SETTINGS_SECTIONS as readonly string[]).includes(section.id)) throw new Error(`A settings section's id can't be one of Slandr's own: ${section.id}`) // i18n-english: a module's developer reads it
  if (extraServerSettingsSections.some((s) => s.id === section.id)) throw new Error(`A settings section is already registered as ${section.id}`) // i18n-english: a module's developer reads it
  extraServerSettingsSections.push(section)
}
