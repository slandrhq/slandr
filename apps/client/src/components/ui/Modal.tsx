import { useEffect, useId, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { keptInside, overlayLayer, useOverlay } from '../../lib/overlays'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  width?: number
  // The id of the text that says what the dialog asks: read out after the title
  describedBy?: string
  // A dialog that is there to be typed in, its field first at its top (a poll's question, a status, a password or a
  // code to confirm it's you): on a touch phone too the keyboard goes straight to it, where every other dialog opens
  // on itself (0.9.18, 5d)
  typeFirst?: boolean
}

/**
 * What a dialog stands on: the dimmed page, drawn on the page itself (0.9.13)
 * and not inside whatever opened the dialog, so a dialog opened from a sheet,
 * the drawer, a menu or someone's card outlives it and stands in front of it.
 * It is marked `data-sheet`, as a sheet is: a menu that opened it does not take
 * a press inside it for a press outside the menu. Escape closes the newest
 * one alone, Tab stays inside, the keyboard goes back where it was
 * (lib/overlays). Pressing the dimmed page closes it; with `onClose` null
 * neither that nor Escape does (the steps after joining). `Modal` is this with
 * the app's panel in it; a dialog with a look of its own uses this directly,
 * with `takeFocus` if it does not place the keyboard itself.
 */
export function Scrim({ onClose, takeFocus, children, ...rest }: { onClose: (() => void) | null; takeFocus?: boolean; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, 'onClick' | 'onDoubleClick' | 'onContextMenu' | 'onMouseDown'>) {
  const root = useRef<HTMLDivElement>(null)
  useOverlay(root, onClose, takeFocus)
  return createPortal(
    <div ref={root} data-sheet {...rest} {...keptInside} onMouseDown={onClose ? (e) => e.target === e.currentTarget && onClose() : undefined}>
      {children}
    </div>,
    overlayLayer(),
  )
}

/** Centered dialog over a dimmed page. Escape or the backdrop closes it. */
export function Modal({ title, onClose, children, width = 480, describedBy, typeFirst = false }: Props) {
  const { t } = useTranslation()
  const panel = useRef<HTMLDivElement>(null)
  // Its own id for the title: two dialogs can be up at once (a question over a dialog), and with one shared id the
  // second was read out, and found, by the first one's title
  const titleId = useId()

  // Focus goes inside as the dialog opens: to its first field, so a form can
  // be typed into at once; with no field, to Close, the button that does
  // nothing (it comes first, so this used to take the focus every time, and
  // a form's first field was a Tab away). A field that asked for focus
  // itself keeps it. Once, as the dialog opens (0.9.4): with the effect above
  // it ran again each time the page behind drew again (callers pass a new
  // onClose every time), and took focus away from a field someone was typing in.
  //
  // Not a field to type in on a touch phone (0.9.18, 5d): it raised the on-screen keyboard as the dialog opened and
  // scrolled to it (Time out, New event…). There the dialog itself takes the keyboard, its title read first, and the
  // on-screen keyboard waits for a tap on the field (as Ban had done for itself); unless the dialog is there to be
  // typed in (`typeFirst`).
  useEffect(() => {
    const el = panel.current
    if (!el || el.contains(document.activeElement)) return
    const fields = el.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button[aria-haspopup="listbox"]:not([disabled])')
    // Not one that isn't drawn (a file input behind a button).
    const field = [...fields].find((f) => f.getClientRects().length > 0)
    const typed = !!field?.matches('textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=button], [type=submit])')
    if (typed && !typeFirst && matchMedia('(hover: none) and (max-width: 767px)').matches) { el.focus({ preventScroll: true }); return }
    ;(field ?? el.querySelector<HTMLElement>('button'))?.focus()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Scrim onClose={onClose} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-scrim">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className="max-h-full w-full overflow-y-auto rounded-2xl bg-panel p-7 shadow-lift-2 outline-none animate-dialog"
        style={{ maxWidth: width }}
      >
        <div className="mb-4 flex items-start gap-4">
          <h2 id={titleId} className="flex-1 font-display text-2xl font-semibold">{title}</h2>
          <button aria-label={t('Close')} onClick={onClose} className="-mr-2 -mt-1 flex h-10 w-10 items-center justify-center rounded-pill hover:bg-hover">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        {children}
      </div>
    </Scrim>
  )
}

// Shared field and button styles for forms in dialogs and pages.
/** The main button of a step that destroys something: primaryButton's size and shape in the danger tokens. Written out in full,
 *  never `${primaryButton} bg-danger`: a class added after a constant wins only where the stylesheet happens to put it later. */
export const dangerButton =
  'inline-flex h-11 items-center justify-center rounded-pill bg-danger px-5 text-[15px] font-semibold text-on-danger hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'
export const inputClass =
  'box-border h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent'
export const labelClass = 'mb-1.5 block text-[13px] font-semibold text-muted'
export const primaryButton =
  'glow inline-flex h-11 items-center justify-center rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50'
export const secondaryButton =
  'glow inline-flex h-11 items-center justify-center rounded-pill border border-edge px-5 text-[15px] font-semibold text-ink hover:bg-hover'
// A small button that acts at once (it removes, revokes, declines, or sits beside its opposite) keeps its look on a phone and
// takes a tap in 44 px of height (0.9.13): nothing is drawn and nothing moves. The insets count from inside a border, so the
// bordered ones name one px less than they reach.
export const reach = "relative before:absolute before:content-[''] md:before:hidden"
/** A 36 px pill with no border. */
export const reachPill = `${reach} before:inset-x-0 before:-inset-y-1`
/** A 36 px pill with a border. */
export const reachPillEdged = `${reach} before:-inset-x-px before:-inset-y-[5px]`
/** A 32 px pill with a border. */
export const reachSmallEdged = `${reach} before:-inset-x-px before:-inset-y-[7px]`
/** A line of text that is a button: 44 px around its middle. */
export const reachText = `${reach} before:inset-x-0 before:top-1/2 before:h-11 before:-translate-y-1/2`
