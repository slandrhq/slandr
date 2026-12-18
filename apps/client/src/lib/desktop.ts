/**
 * The desktop app (0.9.7). When the page runs inside it, the shell leaves
 * window.slandrDesktop (apps/desktop/src/preload.cjs): which instance this
 * window shows, the list of instances on this computer, and a few things
 * only a shell can do. Everywhere else it's null, and the client behaves as
 * in a browser.
 */
import type { Binding, ShortcutName } from './shortcuts'

/** What the shell's keychain keeps for the page: the encryption's records (1.0.0: kept from earlier versions, read and
 * removed at sign-out only), and (0.9.18) the device's mark. */
type KeyStore = 'devices' | 'mls' | 'groups' | 'device'

/** What the app was told about an instance's use of the microphone, camera and screen: 'ask' until the first call asks. */
export type MediaAnswer = 'allowed' | 'refused' | 'ask'

/**
 * `plugins` and `pages` (0.10.0 P1): its client has pages of its own (its plugins), and the person's answer about them
 * ('instance', its own; 'copy', the app's own; null, not asked yet). Missing in older apps
 */
// (0.10.0 P1 fix round 2) An instance's own pages hear only the id, origin, host and name of the other instances
export interface DesktopInstance { id: string; origin: string; host: string; name: string; version?: string; plugins?: boolean; pages?: 'instance' | 'copy' | null }

export type ProbeResult =
  | { ok: true; origin: string; name: string; version: string; setupComplete: boolean; tooOld: boolean }
  | { ok: false; reason: 'unreachable' | 'not-slandr' | 'bad-address' | 'too-old'; version?: string }
  /** 0.10.0 DA: an address typed without a scheme whose host isn't on a home network answered only over http (`origin`); nothing was added. Older apps never say it */
  | { ok: false; reason: 'http-only'; origin: string }

/**
 * A capture device as the page offers it to the desktop app's picker (0.10.2): a labelled `videoinput`, capture-looking
 * ones first; `camera`: it's your camera in this call. The app shows the label and gives back the `deviceId`.
 */
export interface OfferedDevice { deviceId: string; label: string; groupId: string; camera?: boolean }

export interface SlandrDesktop {
  platform: 'win32' | 'linux' | 'darwin' | string
  version: string
  oldestInstance: string
  /**
   * `pages` (0.10.0 P1): whose pages these are, the app's own copy of the client or the instance's own (its plugins),
   * which may ask the app for less (no adding or looking up an address, no start at login, shortcuts or updates).
   * Missing in older apps, which show only the copy
   */
  instance: { id: string; origin: string; pages?: 'copy' | 'instance'; /** (0.10.0 P1) the copy standing in while the instance's own pages can't be reached */ standIn?: boolean }
  /** What the app's bridge offers (0.10.0 P1: 1); missing in older apps */
  bridgeVersion?: number
  instances: {
    list: () => Promise<{ instances: DesktopInstance[]; current: string | null }>
    probe: (address: string) => Promise<ProbeResult>
    add: (address: string) => Promise<{ ok: true; instance: DesktopInstance } | Extract<ProbeResult, { ok: false }>>
    remove: (id: string) => Promise<boolean>
    switchTo: (id: string) => Promise<boolean>
    /** The app's own page for adding an instance (0.10.0 P1), where an instance's own pages add one. Missing in older apps */
    openAdd?: () => Promise<boolean>
    /** Whose pages this instance shows (0.10.0 P1): the app's copy only, for its own instance. Missing in older apps */
    setPages?: (answer: 'instance' | 'copy') => Promise<boolean>
    /** This computer on the app's own pages (0.10.0 P1), from an instance's own pages. Missing in older apps */
    openAppPages?: () => Promise<boolean>
    onChange: (callback: () => void) => () => void
  }
  /** The microphone, camera and screen per instance (0.10.0 DA): what was answered, by instance id, and a reset to asking again. Missing in older apps */
  media?: {
    list: () => Promise<Record<string, MediaAnswer>>
    reset: (id: string) => Promise<boolean>
  }
  prefs: {
    initial: Record<string, unknown>
    set: (section: string, value: unknown) => Promise<boolean>
    read: () => Promise<Record<string, unknown>>
    onChange: (callback: (section: string, value: unknown) => void) => () => void
  }
  /** The page's colors (SHELL_THEME_TOKENS), for the Windows title strip and the app's own dialogs. */
  setTheme: (theme: ShellTheme) => void
  shortcuts: {
    get: () => Promise<ShortcutsState>
    set: (name: ShortcutName, binding: Binding | null) => Promise<ShortcutsState>
    onEvent: (callback: (name: ShortcutName, state: 'down' | 'up') => void) => () => void
  }
  startup: {
    get: () => Promise<StartupState>
    set: (change: { on?: boolean; hidden?: boolean }) => Promise<StartupState>
  }
  window: {
    show: () => void
    onCloseAsk: (callback: () => void) => () => void
    closeAnswer: (answer: { mode: 'tray' | 'quit'; remember: boolean } | null) => void
    /** This page has changes it hasn't saved, or no longer (0.9.18): the app's quit and update ask first. Not in apps before 0.9.18. */
    holding?: (on: boolean) => void
    onTrayAction: (callback: (name: 'mute' | 'deafen' | 'leave') => void) => () => void
    onNavigate: (callback: (path: string) => void) => () => void
    /** Help → Report a problem… (0.9.19, part eleven); a shell older than that has none */
    onReportProblem?: (callback: () => void) => () => void
  }
  links: {
    onUnknown: (callback: (link: { host: string; path: string }) => void) => () => void
    answer: (answer: 'add' | 'browser' | 'cancel') => void
  }
  /** `device` (0.9.18, part four): this device's mark, so clearing the page's storage keeps it. An older app refuses it. */
  keys: {
    backend: 'dpapi' | 'keychain' | 'gnome_libsecret' | 'kwallet' | 'kwallet5' | 'kwallet6' | 'basic_text' | 'none' | string
    get: (store: KeyStore, key: string) => Promise<unknown>
    put: (store: KeyStore, key: string, value: unknown) => Promise<boolean>
    remove: (store: KeyStore, key: string) => Promise<boolean>
    removePrefix: (store: KeyStore, prefix: string) => Promise<boolean>
  }
  /**
   * The screen share picker's choice: whether it was the app's own window, what others are told it is, and whether its
   * sound carries the call (Windows 10). `device` (0.10.2): a capture device chosen in its Devices row, one the page
   * offered; the page's getDisplayMedia is then refused as on a cancel, and the page opens its capture dialog on it.
   * `sound` (0.10.2, Windows 10): 'app' when the share's sound comes from the app's own helper (the computer's sound
   * with Slandr's left out; its port follows as a window message for `soundId`), 'none' when that helper couldn't
   * start and the share goes out with its picture alone.
   */
  share: {
    onPicked: (callback: (info: { ownWindow: boolean; name?: string; echo?: boolean; device?: { deviceId: string; label: string }; sound?: 'app' | 'none'; soundId?: number }) => void) => () => void
    /**
     * (0.10.2, Windows 10) Called once as the page starts: says this page takes the helper's sound (without it the app
     * offers Windows 10's box as before), and hears when a share's sound ends by itself. Missing in older apps.
     */
    onSound?: (callback: (info: { id: number; ended: boolean; reason?: string }) => void) => () => void
    /** Stops this page's share's sound from the helper (`id`, the share's; none: whichever is this page's). */
    stopSound?: (id?: number | null) => void
    /**
     * The page's capture devices for the picker's Devices row (0.10.2), offered from Share's click just before the
     * picker is asked for. Present only where the app's own picker is used (Windows, Linux X11; not Wayland's portal),
     * and missing in an app older than 0.10.2: then Share offers its own small menu, as in a browser.
     */
    devices?: { offer: (list: OfferedDevice[]) => void }
  }
  updates: {
    get: () => Promise<UpdateState>
    check: () => Promise<UpdateState>
    download: () => Promise<UpdateState>
    restart: () => Promise<boolean>
    onState: (callback: (state: UpdateState) => void) => () => void
  }
  // For the tests, in an unpackaged app only (0.10.0 DA)
  debug?: { tray: () => Promise<unknown>; link: (url: string) => Promise<string>; share: () => Promise<unknown> }
  state: {
    unread: (n: number) => void
    call: (call: { channel: string; server: string; muted: boolean; deafened: boolean } | null) => void
    // A call ringing you (0.9.18): the window comes forward without the keyboard, its taskbar button flashes and the
    // tray icon changes, until it stops (null). Missing in a desktop app older than 0.9.18
    ring?: (ring: { from: string; video: boolean } | null, ended?: 'answered' | 'other') => void
    // Signed in or not (0.9.19, part twelve): Help → Report a problem… is offered only while it is. Missing in older apps
    signedIn?: (on: boolean) => void
  }
}
export interface StartupState { on: boolean; hidden: boolean; supported: boolean }
/** `admin` (0.9.18, Windows): installed for everyone, so Windows asks to allow each update. Missing in older apps. */
// unverified (0.10.0 K10): the update file was refused, and why (unsigned, bad-signature, wrong-file, unknown-key,
// malformed, replayed, older-than-app, expired), with feedHost the folder's host; stale: days since the update files
// were signed, once past 90 (or, refused as expired, how old they were). Missing in older apps
export interface UpdateState { status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'; version: string | null; progress: number | null; error: string | null; checkedAt: number | null; current: string; admin?: boolean; unverified?: string | null; stale?: number | null; feedHost?: string | null }

/** How many instances this computer knows (DesktopShell keeps it current): notifications name the instance when there are several. */
let knownInstances = 1
export const setKnownInstances = (n: number) => { knownInstances = n }
export const severalInstances = () => knownInstances > 1

/** What's bound and how shortcuts work on this desktop: the portal (Wayland), a key hook (Windows, X11), press only, or not at all. */
export interface ShortcutsState {
  bindings: Record<ShortcutName, Binding | null>
  how: 'portal' | 'hook' | 'press-only' | 'none'
  error: string | null
  bound: Record<string, string>
}

export const desktop: SlandrDesktop | null = (window as unknown as { slandrDesktop?: SlandrDesktop }).slandrDesktop ?? null

/** These are the instance's own pages in the desktop app (0.10.0 P1), not the app's copy: the app offers them less. */
export const instancePages = desktop?.instance.pages === 'instance'

/**
 * This page is the desktop app's copy of the client, not the instance's own pages (0.10.0 P1): a copy may be newer than
 * the instance it talks to, so what an older instance lacks is offered only when the instance says it has it.
 */
export const isDesktopCopy = () => !!desktop && (!instancePages || !!desktop.instance.standIn)

/** "0.9.7" and "0.10.0" compared by their numbers: -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0), pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1
  return 0
}

/**
 * The color board the shell paints with (0.9.7): the Windows title strip
 * and the app's own dialogs (the share picker). The names are index.css's;
 * the picker's stylesheet lists the same ones. Add a token in both places.
 */
export const SHELL_THEME_TOKENS = ['paper', 'panel', 'surface', 'ink', 'ink-soft', 'muted', 'line', 'edge', 'selected', 'hover', 'accent', 'accent-soft', 'accent-ink', 'on-accent', 'danger'] as const
export type ShellTheme = Record<(typeof SHELL_THEME_TOKENS)[number], string>

/** The page's colors as "r g b" tokens (index.css) turned into hex for the shell. */
const hexOf = (triplet: string) => {
  const parts = triplet.trim().split(/\s+/).map((n) => Math.max(0, Math.min(255, Math.round(Number(n)))))
  return parts.length === 3 && parts.every((n) => !Number.isNaN(n)) ? '#' + parts.map((n) => n.toString(16).padStart(2, '0')).join('') : null
}

/** The shell learns the page's theme (appearance.ts calls this): on Windows the title strip and its buttons take it, everywhere the app's own dialogs do. */
export function reportThemeToShell() {
  if (!desktop) return
  const style = getComputedStyle(document.documentElement)
  const theme = {} as ShellTheme
  for (const name of SHELL_THEME_TOKENS) {
    const hex = hexOf(style.getPropertyValue(`--${name}`))
    if (!hex) return
    theme[name] = hex
  }
  desktop.setTheme(theme)
}

/** The desktop app with a keychain to seal the encryption's keys: they go to the shell. Without one, the page keeps them as a browser does. */
export const shellKeys = desktop !== null && desktop.keys.backend !== 'none'
