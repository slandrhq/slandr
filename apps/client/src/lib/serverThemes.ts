import i18n from 'i18next'
import { useEffect } from 'react'
import { matchPath, useLocation } from 'react-router-dom'
import { create } from 'zustand'
import { themeKind, type Accent, type MyServerThemes, type ThemeBase, type WornServerTheme } from '@slandr/shared'
import { api } from './api'
import { canDrawTheme, deviceTheme, placeProperties, setPlaceTheme, useAppearance, type Appearance } from './appearance'
import { useAuthStore } from '../stores/authStore'

/**
 * A server's own theme (0.9.18, part ten). Inside a server that wears a theme (its channels, chat, calls and its own
 * pages) the app wears it; outside it (Home, direct messages, settings, a server's settings too) each person's own.
 * What each of your servers wears comes once, from GET /api/users/me/server-themes, and again when a server's theme
 * changes (server:theme), when your switches change on another device (server-themes:mine), or when the instance's
 * themes do (themes:changed). Kept on the account: "Use servers' themes" (Appearance) and, per server, "Use my theme
 * here" (its menu).
 */
type Entry = MyServerThemes['servers'][string]
interface State {
  loaded: boolean
  servers: Record<string, Entry>
  /** Servers asked about because they weren't in an answer (joined since, or wearing nothing): each once */
  asked: Set<string>
}
export const useServerThemes = create<State>(() => ({ loaded: false, servers: {}, asked: new Set() }))

let asking: Promise<void> | null = null
let again = false
// Tries since the last answer: a request cut off (a reload, a moment offline) is asked again, never taken for "none"
let tries = 0
/** Ask what every server of yours wears (one request at a time; one asked for meanwhile follows it). */
export function loadServerThemes(): Promise<void> {
  if (asking) { again = true; return asking }
  asking = api.get<MyServerThemes>('/api/users/me/server-themes')
    .then((r) => {
      tries = 0
      // (`asked` stays: a server that wears nothing isn't in the answer, and is asked about once a session, not again)
      useServerThemes.setState({ loaded: true, servers: r.servers })
      // The account's switch, as the server has it (another device may have changed it)
      const user = useAuthStore.getState().user
      if (user && user.useServerThemes !== r.useServerThemes) useAuthStore.getState().updateUser({ useServerThemes: r.useServerThemes })
    })
    // No answer: what's on screen stays (a page loaded inside a server keeps its look), and it's asked again 2, 4, 8… s later
    .catch(() => { if (tries < 6 && useAuthStore.getState().user) setTimeout(() => void loadServerThemes(), 2000 * 2 ** tries++) })
    .finally(() => { asking = null; if (again) { again = false; void loadServerThemes() } })
  return asking
}
/** Something changed (a socket event): asked again if it was ever asked. */
export function refreshServerThemes() {
  if (useServerThemes.getState().loaded) void loadServerThemes()
}

/** The server whose own page this is, or null: a channel, a server's search, media, events or welcome; never settings. */
export function serverOfPath(pathname: string): string | null {
  if (/\/settings(\/|$)/.test(pathname)) return null
  const channel = matchPath('/channels/:serverId/*', pathname)
  const page = matchPath('/servers/:serverId/:page', pathname)
  const id = channel?.params.serverId ?? (page && ['search', 'media', 'events', 'welcome'].includes(page.params.page ?? '') ? page.params.serverId : undefined)
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : null
}

/** Light or dark: the kind of your own theme as it's drawn now (System on a dark device is dark). */
export function ownKind(a: Appearance): 'light' | 'dark' {
  if (a.theme === 'custom' && a.custom) return themeKind(a.custom.base)
  if (a.theme === 'system') return deviceTheme() === 'dark' ? 'dark' : 'light'
  return themeKind(a.theme)
}

/** What a server shows you, or null for your own: its theme (or its partner for your kind), unless you keep your own. */
export function shownIn(entry: Entry | undefined, use: boolean, kind: 'light' | 'dark'): WornServerTheme | null {
  if (!use || !entry || entry.own || !entry.wears) return null
  const pick = entry.partner && themeKind(entry.partner.base) === kind && themeKind(entry.wears.base) !== kind ? entry.partner : entry.wears
  // One that fails a contrast check isn't worn (asks 11), nor one this copy of the app can't draw
  if (pick.fails.length || (pick.file && !canDrawTheme(pick.file))) return null
  return pick
}

/**
 * The page wears what this server shows you. Mounted once, beside the routes. Each server's look is also remembered
 * for the script that runs before the page draws (public/appearance.js), so a reload inside a server doesn't flash
 * your own theme first.
 */
export function ServerThemeOnScreen() {
  const { pathname } = useLocation()
  const signedIn = useAuthStore((s) => !!s.user)
  const use = useAuthStore((s) => s.user?.useServerThemes ?? true)
  const appearance = useAppearance()
  const { loaded, servers, asked } = useServerThemes()
  const initialized = useAuthStore((s) => s.isInitialized)
  const serverId = serverOfPath(pathname)
  useEffect(() => { if (signedIn && !loaded) void loadServerThemes() }, [signedIn, loaded])
  // A server not in the answer may have been joined since: asked about once
  useEffect(() => {
    if (!signedIn || !serverId || !loaded || servers[serverId] || asked.has(serverId)) return
    useServerThemes.setState({ asked: new Set(asked).add(serverId) })
    void loadServerThemes()
  }, [signedIn, serverId, loaded, servers, asked])
  const kind = ownKind(appearance)
  const shown = serverId ? shownIn(servers[serverId], use, kind) : null
  const key = shown && serverId ? placeKey(serverId, shown) : null
  // Until what the servers wear is known, a page loaded inside one keeps what it was drawn in (lib/appearance.ts bootPlace)
  const settled = signedIn && (loaded || !serverId)
  useEffect(() => {
    if (settled) setPlaceTheme(shown && serverId ? { key: key!, base: shown.base as ThemeBase, file: shown.file } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `shown`
  }, [key, settled])
  // Signed out (once that's known): nothing of a server's stays on, nor anything known of the account's servers
  useEffect(() => {
    if (!initialized || signedIn) return
    setPlaceTheme(null)
    useServerThemes.setState({ loaded: false, servers: {}, asked: new Set() })
    try { localStorage.removeItem(PLACES_KEY) } catch { /* no storage */ }
  }, [initialized, signedIn])
  // (again when your accent changes: a server's theme may draw it in a shade of its own, 0.10.0)
  useEffect(() => { if (loaded) rememberPlaces(servers, use, appearance.accent) }, [loaded, servers, use, appearance.accent])
  return null
}

/** What says a server's look changed: the server, the theme, and its file */
const placeKey = (serverId: string, shown: WornServerTheme) => `${serverId} ${shown.ref} ${shown.file ? JSON.stringify(shown.file).length : 0}`
const PLACES_KEY = 'slandr:places'
/**
 * Each server's look as this account sees it, for the first paint of a page inside it: for a member whose own theme is
 * light and for one whose own is dark, since a server may wear a partner for the other kind and System can change kind
 * between visits (public/appearance.js picks by what the device says then).
 */
function rememberPlaces(servers: Record<string, Entry>, use: boolean, accent: Accent) {
  type Kept = { key: string; base: string; props: Record<string, string>; file: WornServerTheme['file'] }
  const kept = (id: string, shown: WornServerTheme | null): Kept | null => (shown ? { key: placeKey(id, shown), base: shown.base, props: shown.file ? placeProperties(shown.file, accent) : {}, file: shown.file } : null)
  const out: Record<string, { light: Kept | null; dark: Kept | null }> = {}
  for (const [id, entry] of Object.entries(servers)) {
    const light = kept(id, shownIn(entry, use, 'light')), dark = kept(id, shownIn(entry, use, 'dark'))
    if (light || dark) out[id] = { light, dark }
  }
  try {
    if (Object.keys(out).length) localStorage.setItem(PLACES_KEY, JSON.stringify(out))
    else localStorage.removeItem(PLACES_KEY)
  } catch {
    // No storage (a private window): the page still switches once it's drawn
  }
}

/** Use my theme here, for one server: shown at once, saved to the account, put back if saving fails. */
export async function setOwnTheme(serverId: string, on: boolean) {
  const before = useServerThemes.getState().servers[serverId]
  const set = (own: string | null) => useServerThemes.setState((s) => ({ servers: { ...s.servers, [serverId]: { ...(s.servers[serverId] ?? { wears: null, partner: null }), own } } }))
  set(on ? new Date().toISOString() : null)
  try {
    const r = await api.put<{ own: string | null }>(`/api/servers/${serverId}/own-theme`, { on })
    set(r.own)
  } catch (err) {
    set(before?.own ?? null)
    throw err
  }
}

/** Your own theme's name as it's drawn now: Light, Dark, Midnight, or your theme's ("your Light"). */
export function ownThemeName(a: Appearance): string {
  if (a.theme === 'custom' && a.custom) return a.custom.name
  const id = a.theme === 'system' ? (deviceTheme() === 'dark' ? a.darkTheme : 'light') : a.theme
  return id === 'midnight' ? 'Midnight' : id === 'dark' ? 'Dark' : 'Light'
}

/**
 * Use my theme here as a server's menus show it (board 18.76): whether it's on, why it can't change anything now (Use
 * servers' themes is off, the theme fails a check, the server wears none), and the line under it. Null: the server
 * wears no theme and you keep none there, so there's no switch.
 */
export function ownThemeSwitch(serverName: string, entry: Entry | undefined, use: boolean, a: Appearance): { on: boolean; why: string; sub: string } | null {
  if (!entry || (!entry.wears && !entry.own)) return null
  const wears = entry.wears
  // (theme names are names: they stay as their makers wrote them, inside the sentences)
  const server = serverName
  const why = !use ? i18n.t('Use servers’ themes is off in Appearance, so every server is in your own.')
    : wears && wears.fails.length ? i18n.t('{{server}}’s theme, {{theme}}, doesn’t pass Slandr’s contrast checks, so everyone sees their own here for now.', { server, theme: wears.name })
    : !wears ? i18n.t('{{server}} has no theme of its own now.', { server }) : ''
  const sub = why || (entry.own ? i18n.t('You see your {{own}} here. {{server}} wears {{theme}}.', { own: ownThemeName(a), server, theme: wears!.name }) : i18n.t('{{server}} wears {{theme}}. On, you see your own theme here.', { server, theme: wears!.name }))
  return { on: !!entry.own && !why, why, sub }
}
