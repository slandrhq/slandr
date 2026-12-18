import { useSyncExternalStore } from 'react'

/** Whether a media query matches, re-rendering when that changes. */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    () => matchMedia(query).matches,
  )
}

/**
 * How much moves (0.9.13): the person's Motion choice as the page wears it,
 * <html data-motion> (lib/appearance.ts puts it there; with no choice made it
 * is 'off' where the device asks for less motion and 'full' elsewhere). The
 * stylesheet reads the attribute; this is for code that moves things itself.
 * Calm: nothing changes place or size, things fade. Off: nothing plays.
 */
export type Motion = 'full' | 'calm' | 'off'
export const motionNow = (): Motion => (document.documentElement.dataset.motion as Motion | undefined) ?? 'full'
const motionWatchers = new Set<() => void>()
let motionWatched = false
/** The same, re-rendering when it changes. */
export function useMotion(): Motion {
  return useSyncExternalStore(
    (onChange) => {
      if (!motionWatched) {
        motionWatched = true
        new MutationObserver(() => motionWatchers.forEach((w) => w())).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] })
      }
      motionWatchers.add(onChange)
      return () => { motionWatchers.delete(onChange) }
    },
    motionNow,
  )
}

// Tailwind's breakpoints: md (768px) and up has the channel list as a column,
// lg (1024px) and up the right-hand panels too.
export const useDesktop = () => useMediaQuery('(min-width: 768px)')
export const useWide = () => useMediaQuery('(min-width: 1024px)')
// A settings page beside its nav has room for a list next to its editor from xl (1280px) up. From lg
// to there (the 1080 px portrait display) the list is a strip above the editor instead (0.9.13).
export const useStrip = () => {
  const wide = useWide()
  const roomy = useMediaQuery('(min-width: 1280px)')
  return wide && !roomy
}
// A touch screen, where nothing hovers: message tools open from a tap.
export const useTouch = () => useMediaQuery('(hover: none)')
