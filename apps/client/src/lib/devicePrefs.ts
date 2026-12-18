import { useSyncExternalStore } from 'react'
import { desktop, instancePages } from './desktop'

/**
 * Preferences on the device (0.9.7): in the desktop app, appearance, voice
 * settings and the notification switches live in the app's own storage and
 * apply to every instance, so they're set once. The app's copy is the one
 * that counts; nothing here is written back to an instance. In a browser
 * there is no device layer: the account and this origin's storage hold them
 * as before, and `onDevice` is false.
 */
export interface AppearanceFields {
  theme?: string | null
  darkTheme?: string | null
  accent?: string | null
  density?: string | null
  animatedImages?: string | null
  animatedAvatars?: string | null
  customTheme?: string | null
  accentOverTheme?: boolean | null
  callPeoplePlace?: string | null
  motion?: string | null
  // An instance's own theme (one its Admin installed), for that instance alone: its origin → the theme file as JSON.
  // The rest of the look is the computer's and applies everywhere.
  instanceThemes?: Record<string, string> | null
}
export interface NotificationPrefs { desktop: boolean; sound: boolean }
export interface DevicePrefs {
  appearance?: AppearanceFields
  voice?: Record<string, unknown>
  notifications?: NotificationPrefs
  closing?: { mode: 'tray' | 'quit' }
  updates?: { auto: boolean }
  // Zoom (0.9.16): the window's, one of lib/zoom.ts's steps
  zoom?: number
}

/** True in the desktop app: these preferences live on this computer. */
export const onDevice = desktop !== null

/**
 * On an instance's own pages in the app (0.10.0 P1) the computer's voice and notification settings aren't theirs to
 * change (they're every instance's): those pages start from the computer's and keep their own changes in this origin's
 * storage, for this instance alone, as a browser would.
 */
const OWN = ['voice', 'notifications'] as const
const ownKey = (section: string) => `slandr.devicePrefs.${section}`
const ownSection = (section: string) => instancePages && (OWN as readonly string[]).includes(section)
function readOwn(): Partial<DevicePrefs> {
  const own: Record<string, unknown> = {}
  if (!instancePages) return own
  for (const section of OWN) {
    try { const raw = localStorage.getItem(ownKey(section)); if (raw) own[section] = JSON.parse(raw) } catch { /* the computer's, then */ }
  }
  return own as Partial<DevicePrefs>
}

let prefs: DevicePrefs = desktop ? { ...(desktop.prefs.initial as DevicePrefs), ...readOwn() } : {}
const listeners = new Set<(section: keyof DevicePrefs) => void>()

if (desktop) {
  desktop.prefs.onChange((section, value) => {
    if (ownSection(section)) return
    prefs = { ...prefs, [section]: value }
    listeners.forEach((l) => l(section as keyof DevicePrefs))
  })
}

export function devicePref<K extends keyof DevicePrefs>(section: K): DevicePrefs[K] | undefined {
  return prefs[section]
}

/** Remembers a section on this computer; every instance's page hears of it (on an instance's own pages, voice and notifications for that instance only). */
export async function setDevicePref<K extends keyof DevicePrefs>(section: K, value: NonNullable<DevicePrefs[K]>) {
  prefs = { ...prefs, [section]: value }
  listeners.forEach((l) => l(section))
  if (ownSection(section)) { try { localStorage.setItem(ownKey(section), JSON.stringify(value)) } catch { /* this session only */ } return }
  if (desktop) await desktop.prefs.set(section, value)
}

export function onDevicePrefs(fn: (section: keyof DevicePrefs) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useDevicePref<K extends keyof DevicePrefs>(section: K): DevicePrefs[K] | undefined {
  return useSyncExternalStore(
    (onChange) => onDevicePrefs((s) => { if (s === section) onChange() }),
    () => prefs[section],
  )
}

/**
 * The notification switches: on this computer in the app, else the
 * account's. A computer that has never set them starts with both on (the
 * app is already allowed to notify, so nothing has to ask); one that has
 * its own setting keeps it.
 */
export function notificationPrefs(user: { notifyDesktop?: boolean; notifySound?: boolean } | null): NotificationPrefs {
  if (!onDevice) return { desktop: !!user?.notifyDesktop, sound: !!user?.notifySound }
  const stored = prefs.notifications
  if (stored) return stored
  const seed = { desktop: true, sound: true }
  if (user) void setDevicePref('notifications', seed)
  return seed
}
