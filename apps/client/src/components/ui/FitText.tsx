import { createElement, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

/** One step a fitted name can take: its size in px, and whether the bar around it compacts for it. */
export type FitStep = { size: number; compact?: boolean }

// The phone bar's server name (0.9.16): 20 px, 18, then the bar compacts, then 16, and only then the ellipsis
export const barName: FitStep[] = [{ size: 20 }, { size: 18 }, { size: 18, compact: true }, { size: 16, compact: true }]
// A computer's header, the channel's name: 34, 30, 26, then the ellipsis
export const headName: FitStep[] = [{ size: 34 }, { size: 30 }, { size: 26 }]
// The channel column's foot, your own name: 15, 14, then the row compacts (your picture 32 px, the status line 12), then 13
export const rowName: FitStep[] = [{ size: 15 }, { size: 14 }, { size: 14, compact: true }, { size: 13, compact: true }]
// The server switcher in a computer's header: 22, 20, then it compacts (its icon 36 px), then 18 (a phone's drawer takes barName)
export const switchName: FitStep[] = [{ size: 22 }, { size: 20 }, { size: 20, compact: true }, { size: 18, compact: true }]
// The voice bar's "channel · server" line: 13, 12, then the ellipsis
export const placeLine: FitStep[] = [{ size: 13 }, { size: 12 }]

// The display face's own properties on <html> (lib/appearance.ts): a theme that changes them changes every name's width
const FACE = ['--font-display', '--display-weight', '--display-case', '--display-tracking', '--display-size']
const faceWatchers = new Set<() => void>()
let faceKey = ''
let faceWatched = false
// (and the page's language, 0.9.20: in Japanese a name's Japanese draws in the Japanese faces appearance.ts adds)
const faceNow = () => `${FACE.map((p) => document.documentElement.style.getPropertyValue(p)).join('|')}|${document.documentElement.lang}`
export function onFaceChange(fn: () => void) {
  if (!faceWatched) {
    faceWatched = true
    faceKey = faceNow()
    new MutationObserver(() => {
      const now = faceNow()
      if (now === faceKey) return
      faceKey = now
      faceWatchers.forEach((w) => w())
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-display', 'lang'] })
  }
  faceWatchers.add(fn)
  return () => { faceWatchers.delete(fn) }
}

/**
 * A name that shrinks before it's cut (0.9.16): one line of text at the first
 * of its steps that fits its box, and at the last with an ellipsis when none
 * does. Each step is measured in the box itself, the text at its natural
 * width (max-content) against the room its row gives (flex 1 1 0), both in
 * the same units, so a theme's display zoom and the clip's own padding
 * (index.css, the 0.9.14 rule) cancel. A step that compacts is tried with
 * data-fit-compact set, which a bar around it reads to close its gaps and
 * narrow its buttons (the compact: variant, tailwind.config.js), so the room
 * it measures is the room it would have; the channel column's rows and the
 * server switcher read it the same way at every width (fit-compact:). A box
 * that sizes to its text (the switcher in a computer's header) fits a step
 * whose text it gives exactly its own width. Measured again when the box or the
 * room changes (a ResizeObserver), when fonts arrive, and when a theme
 * changes the display face. No animation between steps. The whole name is
 * always in the text, so a screen reader hears it, and in the title.
 */
export function FitText({ text, steps, as = 'span', className = '', style, title, own = false }: {
  text: string; steps: FitStep[]; as?: 'span' | 'h1' | 'h2'; className?: string; style?: CSSProperties; title?: string
  // A name as its people wrote it (0.9.20): marked data-own, so browser-languages leaves it out. Not for the app's own
  // words drawn in its place ("Your servers" before there's a server)
  own?: boolean
}) {
  const box = useRef<HTMLElement>(null)
  // The step chosen, and whether it fit (none did: the last step, cut with the ellipsis)
  const [fit, setFit] = useState({ step: 0, fits: true })

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const was = { fontSize: el.style.fontSize, flex: el.style.flex, width: el.style.width, compact: el.hasAttribute('data-fit-compact') }
      // A box that sizes to its text (the server switcher in a computer's header: the room it has is only taken
      // when the name is too long for it) grows when the text does; a bar or a row of a set width does not
      const parent = el.parentElement
      el.style.flex = 'none'
      el.style.width = '1px'
      const least = parent?.getBoundingClientRect().width ?? 0
      el.style.width = 'max-content'
      const sizesToText = Math.abs((parent?.getBoundingClientRect().width ?? 0) - least) > 1 / 16
      let chosen = steps.length - 1
      let fits = false
      for (let i = 0; i < steps.length; i++) {
        el.style.fontSize = `${steps[i].size}px`
        el.toggleAttribute('data-fit-compact', !!steps[i].compact)
        el.style.flex = 'none'
        el.style.width = 'max-content'
        const natural = el.getBoundingClientRect().width
        el.style.flex = '1 1 0px'
        el.style.width = 'auto'
        const room = el.getBoundingClientRect().width
        // Not drawn (a hidden bar): nothing to measure; the observer measures when it shows
        if (room === 0) { chosen = -1; break }
        // A hair in the text's favour, so a step is never chosen by less than the layout's own rounding. A box that
        // sizes to its text gives the text its own width back, to the layout's rounding (a theme's display zoom
        // rounds it to whole pixels in WebKit), unless its own room has run out: there, equal within a pixel is a fit
        if (natural <= room - 1 / 32 || (sizesToText && Math.abs(natural - room) <= 1)) { chosen = i; fits = true; break }
      }
      el.style.fontSize = was.fontSize
      el.style.flex = was.flex
      el.style.width = was.width
      el.toggleAttribute('data-fit-compact', was.compact)
      if (chosen >= 0) setFit((was) => (was.step === chosen && was.fits === fits ? was : { step: chosen, fits }))
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    void document.fonts.ready.then(measure)
    document.fonts.addEventListener('loadingdone', measure)
    const unwatchFace = onFaceChange(measure)
    return () => {
      watch.disconnect()
      document.fonts.removeEventListener('loadingdone', measure)
      unwatchFace()
    }
  }, [text, steps])

  const at = steps[Math.min(fit.step, steps.length - 1)]
  // A step that fit is drawn whole: text-overflow clip, so a box that sizes to its text and lands a hair narrow (WebKit
  // under a theme's zoom) shows no ellipsis for it (the hair lies in the clip rule's end padding). Only a name no step
  // fit gets the ellipsis.
  return createElement(as, {
    ref: box, className: `truncate ${className}`, style: { ...style, fontSize: at.size, textOverflow: fit.fits ? 'clip' : 'ellipsis' }, title: title ?? text,
    'data-fit-state': fit.step, 'data-fit-compact': at.compact ? '' : undefined, 'data-fit-cut': fit.fits ? undefined : '',
    'data-own': own ? '' : undefined,
  }, text)
}
