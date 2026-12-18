import { useSyncExternalStore } from 'react'

/**
 * A call's picture in full screen (0.9.13). The browser then draws that one
 * element and nothing else of the page, so what must still be seen (a
 * moderator muted you, an invitation to another call, your microphone
 * stopped) has to be drawn inside it. The stage keeps an empty element marked
 * `data-call-notices` for that, and this gives it while the stage is what is
 * full screen: draw into it with createPortal. It is null otherwise, also
 * while something else is full screen (a video in a message).
 */
const listen = (onChange: () => void) => {
  document.addEventListener('fullscreenchange', onChange)
  return () => document.removeEventListener('fullscreenchange', onChange)
}
/** The same, asked once (lib/overlays moves the dialogs' layer in and out with it). */
export const fullStage = () => document.fullscreenElement?.querySelector<HTMLElement>(':scope > [data-call-notices]') ?? null

export const useFullStage = () => useSyncExternalStore(listen, fullStage)

/**
 * A call's own page (0.9.13). The app's notices (an event starting, a report
 * reviewed, a message held) are drawn in the call there, not over it: a place
 * the call keeps for them under its header, in the middle, which the room
 * gives its height. So they lie over none of the call's controls in any form
 * of it. The call hands its place to `setCallNotices` (a ref); this gives it
 * while a call is on the page, and null otherwise.
 */
let place: HTMLElement | null = null
const told = new Set<() => void>()
export const setCallNotices = (el: HTMLElement | null) => { place = el; told.forEach((tell) => tell()) }
const hear = (tell: () => void) => { told.add(tell); return () => { told.delete(tell) } }
export const useCallNotices = () => useSyncExternalStore(hear, () => place)
