import i18n from 'i18next'
import { useEffect } from 'react'
import { onDevice, onDevicePrefs, devicePref, setDevicePref, useDevicePref } from './devicePrefs'
import { say } from './spoken'

/**
 * Zoom (0.9.16): the whole app bigger or smaller, kept on this device. In the
 * desktop app it is the window's real zoom: the app keeps it with its own
 * preferences and puts it on every instance's page (apps/desktop/src/zoom.js),
 * and Ctrl and + / − / 0 step through the same list. In a browser the page
 * leaves it to the browser's own zoom: CSS `zoom` on the page would leave
 * everything that measures (a popover's place, a drag, the drawer) out by the
 * zoom, and the window's height with it, in every engine.
 */
export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const
export type Zoom = (typeof ZOOMS)[number]

const kept = (value: unknown): Zoom => (ZOOMS as readonly unknown[]).includes(value) ? value as Zoom : 1

/** The zoom kept on this computer (100% in a browser, which zooms by itself). */
export function useZoom(): Zoom {
  return kept(useDevicePref('zoom'))
}

export const setZoom = (zoom: Zoom) => setDevicePref('zoom', zoom)

/** "125%", for people. */
export const zoomLabel = (zoom: number) => `${Math.round(zoom * 100)}%`

/** The desktop app: a screen reader hears the new zoom, whether it came from Appearance, the keys or the menu. */
export function useZoomSpoken() {
  useEffect(() => {
    if (!onDevice) return
    let last = kept(devicePref('zoom'))
    return onDevicePrefs((section) => {
      if (section !== 'zoom') return
      const now = kept(devicePref('zoom'))
      if (now !== last) say(i18n.t('Zoom {{zoom}}', { zoom: zoomLabel(now) }))
      last = now
    })
  }, [])
}
