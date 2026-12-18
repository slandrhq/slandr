import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'

/**
 * Why a control can't be used now (0.9.13), drawn over it: the call's toolbar,
 * the voice bar and a phone's call banner all say it with this. It goes inside
 * whatever is `group/slot relative` (the toolbar's slot around its control; in
 * the voice bar and the banner the control itself): hovering that, or focus in
 * it, shows the reason by CSS alone, and `open` shows it after a tap. `kept`
 * is useKeptInside's ref (lib/keepInside.ts), called by the owner with what
 * the reason must stay inside; it lands on the inner span, so the rise stays
 * on the outer one. `max`: its greatest width, as a class. `under`: drawn
 * below the control, for one at the top of the page (the banner).
 */
export function Reason({ id, open, kept, max = 'max-w-[260px]', under = false, children }: { id: string; open: boolean; kept: Ref<HTMLSpanElement>; max?: string; under?: boolean; children: ReactNode }) {
  // Escape puts it away even while the focus or the pointer that shows it is still there (a pressed control keeps the
  // focus, and the reason covers what is behind it). It is back when the focus has left, the pointer comes in again, or on a press
  const [away, setAway] = useState(false)
  const outer = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const slot = outer.current?.parentElement
    if (!slot) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && (slot.contains(document.activeElement) || slot.matches(':hover'))) setAway(true) }
    const back = () => setAway(false)
    document.addEventListener('keydown', onKey)
    slot.addEventListener('focusout', back)
    slot.addEventListener('pointerenter', back)
    return () => {
      document.removeEventListener('keydown', onKey)
      slot.removeEventListener('focusout', back)
      slot.removeEventListener('pointerenter', back)
    }
  }, [])
  useEffect(() => { if (open) setAway(false) }, [open])
  return (
    <span ref={outer} className={`pointer-events-none absolute ${under ? 'top-full' : 'bottom-full'} left-1/2 z-30 w-0 animate-tip justify-center ${under ? 'pt-2.5' : 'pb-2.5'} ${away ? 'hidden' : `group-hover/slot:flex group-focus-within/slot:flex ${open ? 'flex' : 'hidden'}`}`}>
      <span ref={kept} id={id} role="tooltip" className={`w-max ${max} shrink-0 rounded-10 bg-ink px-3 py-2 text-left text-[13px] font-medium leading-snug text-paper shadow-lift-1`}>{children}</span>
    </span>
  )
}
