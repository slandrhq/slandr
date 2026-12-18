import { useSyncExternalStore } from 'react'

/**
 * The devices this browser lists (0.10.2), held for the call's Share: whether there is any camera decides its menu,
 * and the desktop app's picker is offered the list from the click itself, so it has to be at hand already, never
 * awaited. One list for the page, read again when a device comes or goes, and when asked (the call's microphone or
 * camera allowed: the names come with it).
 */
let devices: MediaDeviceInfo[] = []
const listeners = new Set<() => void>()

export function refreshDevices(): Promise<MediaDeviceInfo[]> {
  const md = navigator.mediaDevices
  if (!md?.enumerateDevices) return Promise.resolve(devices)
  return md.enumerateDevices().then((list) => {
    devices = list
    listeners.forEach((l) => l())
    return list
  }, () => devices)
}

const onChange = () => void refreshDevices()

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    navigator.mediaDevices?.addEventListener?.('devicechange', onChange)
    void refreshDevices()
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) navigator.mediaDevices?.removeEventListener?.('devicechange', onChange)
  }
}

const unsubscribed = () => () => {}

/**
 * The devices as last listed; kept up to date while anything uses it. `listen` false: the list as held, nothing asked of
 * the browser (the voice bar, mounted on every page, listens only while there's a call: with the list asked for on
 * every page's load, WebKit started the page's own animations late, and nothing outside a call needs it).
 */
export const useMediaDevices = (listen = true) => useSyncExternalStore(listen ? subscribe : unsubscribed, () => devices)

/** The list as last read, outside React (Share's click). */
export const heldDevices = () => devices
