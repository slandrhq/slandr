import { z } from 'zod'
import type { ThemeBase, ThemeFile } from '@slandr/interface'
import { tk } from '../i18n/index.js'

/**
 * A server's own theme (0.9.18, part ten). A server wears one of the
 * instance's themes (Light, Dark, Midnight, or one an Admin installed) or a
 * theme package uploaded for it alone, and its members see it while they're
 * inside it (its channels, chat, calls and pages); outside it (Home, direct
 * messages, settings) each sees their own. A member keeps their own with
 * "Use servers' themes" (Appearance) or "Use my theme here" (a server's
 * menu), both on the account.
 *
 * What a server wears is a reference, never a copy: `light`, `dark` or
 * `midnight`; `instance:<id>`, one an Admin installed; `server:<id>`, one
 * uploaded for this server. Null is "Each member's own", the instance's
 * default (an instance has no theme of its own). A partner (asks 4) is a
 * second reference, of the other kind (light or dark), worn for members
 * whose own theme is that kind.
 */
export const SERVER_THEME_BUILT_INS = ['light', 'dark', 'midnight'] as const
export type ServerThemeBuiltIn = (typeof SERVER_THEME_BUILT_INS)[number]
export const ServerThemeRefSchema = z.union([
  z.enum(SERVER_THEME_BUILT_INS),
  z.string().regex(/^(instance|server):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, tk('A theme is light, dark, midnight, instance:<id> or server:<id>')),
])
export type ServerThemeRef = z.infer<typeof ServerThemeRefSchema>

/** PUT /api/servers/:serverId/theme: what it wears (null: each member's own) and, optionally, its partner. */
export const SetServerThemeSchema = z.object({
  wears: ServerThemeRefSchema.nullable(),
  partner: ServerThemeRefSchema.nullable().optional(),
}).strict()

/**
 * A server's uploads are smaller than an Admin's install (asks 5): every member downloads its fonts. Three fonts
 * (decided 2026-10-21; two at first), so every one of Candr's eighteen packs can be uploaded by a server.
 */
export const SERVER_THEME_MAX_BYTES = 1024 * 1024
export const SERVER_THEME_FONTS = 3
/** How many themes one server keeps uploaded at once (the one it wears and a couple to switch between) */
export const SERVER_THEMES_PER_SERVER = 3

/** Light or dark: what a theme on this base is for everyone who sees it. Midnight is dark. */
export const themeKind = (base: ThemeBase | string): 'light' | 'dark' => (base === 'light' ? 'light' : 'dark')

/** A theme a server can wear or wears, as the app is given it. */
export interface WornServerTheme {
  ref: ServerThemeRef
  name: string
  base: ThemeBase
  /** Built in (no file), the instance's (an Admin installed it), or this server's own upload */
  kind: 'built-in' | 'instance' | 'server'
  /** The checked theme file, with the package its fonts come from; null for Light, Dark and Midnight */
  file: ThemeFile | null
  /** The contrast checks it fails now (installed before them, or failing one added since): a theme that fails isn't worn */
  fails: string[]
}

/** GET /api/users/me/server-themes: what each of your servers wears, and what you keep on your own. */
export interface MyServerThemes {
  useServerThemes: boolean
  servers: Record<string, {
    wears: WornServerTheme | null
    partner: WornServerTheme | null
    /** You chose Use my theme here (an ISO date), or null */
    own: string | null
  }>
}

/** A theme uploaded for one server, as its Theme page and Instance admin → Themes list it. */
export interface ServerThemeUpload {
  id: string
  name: string
  author: string | null
  fileName: string | null
  bytes: number
  format: number
  fonts: number
  uploadedBy: { id: string; name: string } | null
  createdAt: string
  theme: ThemeFile
  fails: string[]
}

/** GET /api/servers/:serverId/theme (Manage server): the Theme page. */
export interface ServerThemeSettings {
  wears: ServerThemeRef | null
  partner: ServerThemeRef | null
  worn: WornServerTheme | null
  partnerWorn: WornServerTheme | null
  /** The instance's themes a server can pick: Light, Dark and Midnight are the app's own; these are the Admins' installs, in their order */
  instance: (WornServerTheme & { author: string | null })[]
  uploads: ServerThemeUpload[]
  uploadsAllowed: boolean
  maxBytes: number
  maxUploads: number
  members: number
  /** An Admin removed this server's theme (asks 17): what, why and when, until the moderators pick another */
  removed: { name: string; reason: string | null; at: string } | null
}
