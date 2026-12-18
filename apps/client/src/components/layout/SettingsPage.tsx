import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { Bone, useSettle } from '../ui/Bones'
import { markSaving, markUnsaved, saveLanded } from '../../lib/leaveGuard'
import { say } from '../../lib/spoken'
import { formatNumber } from '../../lib/clock'

// One page for Your account, Server settings, Channel settings and Instance
// admin (0.9.13): the title 48 px from the nav on every page, forms and cards
// in a 720 px column and only a table wider, one header, serif section
// headings, and one way to save.
//
// Wide windows (0.9.16): from a window of 1,440 px the column grows with the
// window, forms to 1,280 px and tables and the two-pane editors to 1,920 px,
// both reaching it at 2,560 px (a 4K screen at 150%). The two lines are half
// and three quarters of the window: at 1,440 px exactly the 720 and 1,080 of
// before, so a narrower window is drawn as it was; a line, not steps, so
// nothing jumps as a window is dragged wider. Each page
// lays itself out for the room in its column (col-wide:, col-2:, .flow-2 and
// .list-2 in index.css).

/** A page's column: forms and cards, or a table (and the editors with two panes). */
export const columnWidth = (wide?: boolean) => (wide ? 'max-w-[clamp(1080px,75vw,1920px)]' : 'max-w-[clamp(720px,50vw,1280px)]')
/** The space beside the column: the same for the page and for the save bar under it. */
export const columnGutter = 'px-4 md:px-6 lg:px-12'

// A section's heading and the line under it. They carry no margin: add it where they're used.
export const sectionHeading = 'font-display text-[22px] font-semibold'
export const sectionLead = 'text-sm leading-normal text-muted'
// A page's one headline (0.9.13): 44 px from 1024 px wide, 34 px as before from 768, two lines at most. Door pages set the same by hand.
export const pageHeadline = 'font-display text-[34px] font-semibold tracking-tight lg:text-[44px] lg:leading-[1.1]'

/**
 * A page's count and its word, said whole: "48 members". Since 0.9.20 a function that returns the page's own count
 * message, `(count) => t('{{count, number}} members', { count, defaultValue_one: '{{count, number}} member' })`, so a
 * language can put the number where it goes and choose its own forms. The English pair (['member', 'members']) is
 * still read, drawn as before, until the page that passes it moves.
 */
export type Noun = ((count: number) => string) | [one: string, more: string]

/**
 * A page's header: its title, a line about it, and at most one action at the
 * column's right edge. A phone's top bar already names the page, so the title
 * is left out there, and the action sits under the line.
 *
 * A page that is one list of one kind of thing gives its number (0.9.13):
 * "48 members" is then the headline and `subCounted` the line under it, which
 * no longer has to say how many. While the number isn't known (`count`
 * undefined) the headline's place is held by a bone, and the number arrives
 * with the list; null, or zero, leaves the page's name (the empty place says
 * the rest). A phone's top bar stays the headline, so `sub` is what it shows.
 */
export function PageHeader({ title, sub, action, onPhone, tight, count, noun, subCounted }: {
  title: ReactNode
  sub?: ReactNode
  // How many of the page's one kind of thing, and how it's said: count={48} noun={(count) => t('{{count, number}} members', …)}
  count?: number | null
  noun?: Noun
  // The line under a headline that carries the number, from 768 px wide
  subCounted?: ReactNode
  action?: ReactNode
  // A page under a section (a filter, the link rules): the phone's top bar names the section, so the title stays
  onPhone?: boolean
  // What follows brings its own space above it (tabs, a heading)
  tight?: boolean
}) {
  const waiting = !!noun && count === undefined
  const counted = !!noun && typeof count === 'number' && count > 0
  const settle = useSettle(!waiting)
  const line = counted && subCounted !== undefined ? <><span className="md:hidden">{sub}</span><span className="hidden md:inline">{subCounted}</span></> : sub
  return (
    <header className={`flex flex-col gap-3 md:flex-row md:items-start md:gap-4 ${tight ? 'mb-2' : 'mb-6 md:mb-7'}`}>
      <div className="min-w-0 flex-1">
        <h1 aria-busy={waiting || undefined} className={`${pageHeadline} ${onPhone ? '' : 'hidden md:block'}`}>
          {/* Waiting: a bone on the headline's own line, so the box is the height it will be. A number is short and
              stands on that line as it is: it settles by its own width, and nothing around it cuts the start of its
              slide (inside the two-line limit it was cut). A title takes two lines at most (a server's name can be
              100 letters); the limit is on a span so the h1 keeps its own display, and since the limit hides what
              overflows, the span has room above its first line for an accent on a capital (É, Å: 0.12 em at the
              1.1 line). */}
          {waiting ? <><span className="sr-only">{title}</span><span aria-hidden="true" className="bones inline-flex h-[1em] items-center align-top"><Bone className="h-[0.6em] w-[5em] rounded-md" /></span></>
            : counted ? <span className={settle ? 'settle inline-block' : undefined}>{typeof noun === 'function' ? noun(count) : `${formatNumber(count)} ${count === 1 ? noun[0] : noun[1]}`}</span>
            : <span className="-mt-[0.12em] line-clamp-2 break-words pt-[0.12em]">{title}</span>}
        </h1>
        {line && <p className={`text-sm leading-normal text-muted ${onPhone ? 'mt-1' : 'md:mt-1'}`}>{line}</p>}
      </div>
      {action && <div className="shrink-0 md:mt-1">{action}</div>}
    </header>
  )
}

// Where the layout draws a page's save bar (under the part that scrolls), and which column it lines up with.
const SaveSlot = createContext<{ el: HTMLElement | null; wide: boolean }>({ el: null, wide: false })
export const SaveSlotProvider = SaveSlot.Provider

/** For a layout: the value to put around its page, and the ref of the element after its scroller. */
export function useSaveSlot(wide?: boolean) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const slot = useMemo(() => ({ el, wide: !!wide }), [el, wide])
  return { slot, slotRef: setEl }
}

/**
 * The one way to save (0.9.13): a bar at the foot of the page that is there
 * only while something is unsaved, says "Saved." for a moment, and goes. The
 * page keeps its own draft; the bar is drawn in the layout, so a long form
 * never hides it. What saves as it's switched (a toggle, an icon) never
 * brings it up.
 */
export function SaveBar({ dirty, busy, saved, error, disabled, form, onSave, onUndo, message, children }: {
  dirty: boolean
  busy?: boolean
  // The last save went through
  saved?: boolean
  // Why the last save didn't
  error?: string
  // Changed, but not something that can be saved as it is (an empty name)
  disabled?: boolean
  // A form's id: Save changes submits it, so Enter in one of its fields still saves
  form?: string
  onSave?: () => void
  onUndo: () => void
  // Something to answer before saving (who is told), above the row
  children?: ReactNode
  // What saving will do, in place of "You have changes that aren't saved." (0.9.18: a server's theme, for its members)
  message?: ReactNode
}) {
  const { t } = useTranslation()
  const { el, wide } = useContext(SaveSlot)
  // "Saved." from the very render the save lands in, then for 1.5 s. Both are worked out while
  // rendering, not in an effect, so the bar never drops out for a frame between the two.
  const [justSaved, setJustSaved] = useState(false)
  const [wasSaved, setWasSaved] = useState(!!saved)
  if (!!saved !== wasSaved) { setWasSaved(!!saved); setJustSaved(!!saved) }
  // A save that began with the bar up keeps it up until it ends: the stored value can arrive a render before "saved" does.
  const [held, setHeld] = useState(false)
  if (dirty && busy && !held) setHeld(true)
  if (!busy && held) setHeld(false)
  useEffect(() => {
    if (!justSaved) return
    const timer = setTimeout(() => setJustSaved(false), 1500)
    return () => clearTimeout(timer)
  }, [justSaved])
  const unsaved = dirty || (held && !!busy)
  // While the bar is showing, leaving the page asks first (lib/leaveGuard.ts); while it saves, the question waits for the save.
  const showing = !!el && unsaved
  useEffect(() => { if (showing) return markUnsaved() }, [showing])
  useEffect(() => { if (showing && busy) return markSaving() }, [showing, busy])
  useEffect(() => { if (justSaved) saveLanded() }, [justSaved])
  // The bar comes with its words already in it, which not every screen reader speaks: they are said through the app's
  // one live region (lib/spoken.tsx), and the bar's own lines are marked as not live
  useEffect(() => { if (showing) say(t('You have changes that aren’t saved.')) }, [showing, t])
  useEffect(() => { if (justSaved && el) say(t('Saved.')) }, [justSaved, el, t])
  // Saved or undone with the keyboard, its buttons go with the bar: the keyboard goes back to the field it came from,
  // or to the page's heading, not to the page's body (0.9.18, 5d). Not after a press with the pointer or a finger
  // (Chromium gives a pressed button the focus too): a field taking it then would raise a phone's keyboard; nor ever
  // on a touch screen.
  const bar = useRef<HTMLDivElement>(null)
  const inBar = useRef(false)
  const before = useRef<HTMLElement | null>(null)
  const byKey = useRef(false)
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const to = e.target instanceof HTMLElement ? e.target : null
      inBar.current = !!to && !!bar.current?.contains(to)
      if (to && !inBar.current && to.closest('main')) before.current = to
    }
    const onKey = () => { byKey.current = true }
    const onPointer = () => { byKey.current = false }
    document.addEventListener('focusin', onFocus)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])
  useEffect(() => {
    if (unsaved || !inBar.current) return
    inBar.current = false
    if (!byKey.current || matchMedia('(hover: none)').matches) return
    const id = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return
      const field = before.current?.isConnected && !before.current.closest('[inert]') ? before.current : null
      const h1 = document.querySelector<HTMLElement>('main h1')
      if (h1 && !field && !h1.hasAttribute('tabindex')) h1.tabIndex = -1
      ;(field ?? h1)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(id)
  }, [unsaved])
  if (!el || !(unsaved || justSaved)) return null
  return createPortal(
    <div ref={bar} className={`border-t border-line bg-panel ${columnGutter}`}>
      <div className={columnWidth(wide)}>
        {unsaved ? (
          <>
            {children && <div className="border-b border-line py-3.5">{children}</div>}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 py-3 md:min-h-[72px] md:py-0">
              <p role={error ? 'alert' : 'status'} aria-live={error ? undefined : 'off'} className={`min-w-0 flex-1 basis-full text-sm md:basis-0 md:text-[15px] ${error ? 'text-danger' : ''}`}>{error || message || t('You have changes that aren’t saved.')}</p>
              <button type="button" onClick={onUndo} disabled={busy} className={`${secondaryButton} flex-1 disabled:opacity-50 md:flex-none`}>{t('Undo')}</button>
              <button type={form ? 'submit' : 'button'} form={form} onClick={form ? undefined : onSave} disabled={busy || disabled} className={`${primaryButton} flex-1 md:flex-none`}>{t('Save changes')}</button>
            </div>
          </>
        ) : (
          <div className="flex min-h-[60px] items-center gap-2.5 md:min-h-[72px]">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ok"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            <p role="status" aria-live="off" className="text-sm md:text-[15px]">{t('Saved.')}</p>
          </div>
        )}
      </div>
    </div>,
    el,
  )
}
