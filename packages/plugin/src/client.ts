/**
 * @slandr/plugin/client: what a plugin's pages in the browser are written against (the Plugin API, version 1).
 *
 * A plugin's browser code imports only this entry (and React, React Router and its own files). Inside a Slandr build
 * (SLANDR_CLIENT_PLUGINS) the build points it at Slandr's own implementation, and stops on an import of Slandr's own code
 * from any of the plugin's files: a guard rail that catches a plugin's mistakes, not a sandbox (it reads imports, so
 * code written to get round it isn't stopped). Anywhere else this file is the stub you're reading: its types, and an
 * error when it's imported, since there's no Slandr for it to reach.
 *
 * Registrations are made once, as the plugin's entry is imported, before the app renders.
 */
import type { ReactElement, ReactNode, ComponentType } from 'react'
import type { InstanceAccess, InstancePermission } from '@slandr/interface'

throw new Error('@slandr/plugin/client works only inside a Slandr build: name the plugin in SLANDR_CLIENT_PLUGINS and build Slandr\'s client.')

// ---------------------------------------------------------------- registrations

/**
 * A page of the Control panel.
 * @since 0.9.21
 */
export interface AdminPageEntry {
  /** Its route, under /admin: '/admin/compliance'. */
  to: string
  /** Its name in the navigation, in the reader's language. */
  label: string
  /** The instance permission that opens it; null for anyone the Control panel opens for. */
  permission: InstancePermission | null
  icon: ReactNode
  /** What the route renders: draw it inside `AdminPage`. */
  element: ReactNode
  /** The phone menu's group it joins: 'People', 'Servers and chat', 'The instance', or a new one. */
  group?: string
}

/**
 * What a person may do in a server, as a Server settings section is told.
 * @since 0.9.21
 */
export interface ServerAccessView {
  /** The server is theirs (its Principal). */
  isOwner: boolean
  /** Their server permissions, 64-bit, as a decimal string. */
  permissions: string
  /** Bits an instance Admin has locked in this server, as a decimal string: nobody holds them there. */
  withheld: string
  /** Not a member: an instance Admin looking in, read-only ('view') or as a moderator ('moderate'); null for a member. */
  adminView: 'view' | 'moderate' | null
}

/**
 * A section of a server's Server settings.
 * @since 0.9.21
 */
export interface ServerSettingsSectionEntry {
  /** Its id in the address, /servers/:id/settings/<id>: lower-case letters, digits and dashes, none of Slandr's own. */
  id: string
  label: string
  icon: ReactNode
  /** Whether this person sees it. */
  visible: (access: ServerAccessView) => boolean
  /** Its content, inside the Server settings frame. */
  render: (props: { serverId: string; serverName: string; access: ServerAccessView }) => ReactNode
  /** It needs the full width. */
  wide?: boolean
}

/**
 * Who is looking, for a Home card's `for`.
 * @since 0.9.21
 */
export interface HomeCardViewer {
  /** Their instance access (null while signed out). */
  instance: InstanceAccess | null
  /** Any server's Reports page is theirs. */
  moderates: boolean
}

/**
 * A card of Home (the dashboard).
 * @since 0.9.21
 */
export interface HomeCardEntry {
  /** Its id: lower-case letters, digits and dashes, 40 at most. */
  id: string
  /** Its title, in the reader's language, or a function giving it when it's read (for a name not known yet). */
  title: string | (() => string)
  /**
   * Its place in Home's order: lower comes first, ties by id. Slandr's own step by 10 (Live now 0 … Themes 90), so a
   * plugin's can sit between two.
   */
  place: number
  /** What it reads (a request, an address): for whoever reads the list of cards. */
  reads: string
  /** 'always': on every Home, saying `empty` when it has nothing. 'news': only while it has something new. */
  shows: 'always' | 'news'
  /** A 'news' card's hook (required there): whether it has something to show now; while `wanted` it may ask for what it reads. */
  useShowing?: (wanted: boolean) => boolean
  /** When it shows, in a line, for Appearance → Home's cards ("Always"). */
  when: string
  /** The one line an empty card says. */
  empty: string | null
  /** Where its foot link leads, if it has one. */
  foot: string | null
  /** Whether the card is ever for this person (left out: everyone's). */
  for?: (viewer: HomeCardViewer) => boolean
  /** The card, drawn with `HomeCardFrame`. A 'news' card draws nothing while it has no news. */
  Card: ComponentType
}

/** @since 0.9.21 */
export declare function registerAdminPage(page: AdminPageEntry): void
/** @since 0.9.21 */
export declare function registerServerSettingsSection(section: ServerSettingsSectionEntry): void
/** @since 0.9.21 */
export declare function registerHomeCard(card: HomeCardEntry): void

// ---------------------------------------------------------------- data

/**
 * A request that came back with an error: its status, its words, and the whole body (a `code`, the fields).
 * @since 0.9.21
 */
export declare class ApiError extends Error {
  status: number
  body: Record<string, unknown>
  constructor(status: number, message: string, body?: Record<string, unknown>)
}

/**
 * Slandr's API, as the app asks it: the same session, the same errors (ApiError), JSON both ways.
 * @since 0.9.21
 */
export declare const api: {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  put<T>(path: string, body?: unknown): Promise<T>
  patch<T>(path: string, body?: unknown): Promise<T>
  delete<T>(path: string, body?: unknown): Promise<T>
}

// ---------------------------------------------------------------- who and where

/**
 * The person signed in.
 * @since 0.9.21
 */
export interface ViewerView {
  id: string
  name: string
  instance: InstanceAccess | null
}

/**
 * The instance, as its public info says it.
 * @since 0.9.21
 */
export interface InstanceView {
  /** Its name, as people see it. */
  name: string
  /** Its front page's language (a code: 'en', 'es'…). */
  language: string
}

/**
 * The person signed in, or null; drawn again when it changes.
 * @since 0.9.21
 */
export declare function useViewer(): ViewerView | null
/**
 * The instance, or null until its info has loaded; drawn again when it changes.
 * @since 0.9.21
 */
export declare function useInstance(): InstanceView | null
/**
 * The instance as it is now, outside a component (a card's title read as it's drawn).
 * @since 0.9.21
 */
export declare function getInstance(): InstanceView | null
/**
 * The app's language now (a code: 'en', 'es'…): a plugin translates its own words.
 * @since 0.9.21
 */
export declare function useLanguage(): string

// ---------------------------------------------------------------- components

/**
 * How a page's one kind of thing is counted: a function of the count, or its two forms.
 * @since 0.9.21
 */
export type NounWords = ((count: number) => string) | [one: string, more: string]

/** @since 0.9.21 */
export interface AdminPageProps {
  title: string
  subtitle: ReactNode
  /** A table, or two panes: the wider column. */
  wide?: boolean
  /** The header's one action, at the column's right edge. */
  action?: ReactNode
  /** A page that is one list: its number for the headline, and how it's said. */
  count?: number | null
  noun?: NounWords
  children: ReactNode
}

/** @since 0.9.21 */
export interface SectionHeaderProps {
  title: ReactNode
  sub?: ReactNode
  action?: ReactNode
}

/** @since 0.9.21 */
export interface HomeCardFrameProps {
  /** The card's id, as registered. */
  id: string
  title: string
  /** A count beside the title, or other quieter words. */
  count?: string
  aside?: ReactNode
  /** The card's one action, beside its title. */
  act?: ReactNode
  /** While loading: bone rows, and what they say. */
  loading?: boolean
  loadingLabel?: string
  rows?: number
  /** The one line it says when it has nothing. */
  empty?: string | null
  /** A link to a page of them all, or the rest opened in place. */
  more?: { to: string; label: string } | { onClick: () => void; label: string; expanded: boolean } | null
  children?: ReactNode
}

/**
 * A Control panel page's frame: its title, the line under it, the column.
 * @since 0.9.21
 */
export declare function AdminPage(props: AdminPageProps): ReactElement
/**
 * A section's heading, as Slandr's settings pages have them.
 * @since 0.9.21
 */
export declare function SectionHeader(props: SectionHeaderProps): ReactElement
/**
 * A Home card's frame: its heading, its rows, its foot link.
 * @since 0.9.21
 */
export declare function HomeCardFrame(props: HomeCardFrameProps): ReactElement
