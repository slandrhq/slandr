import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useMenu } from '../layout/useMenu'
import { SheetTitle } from '../layout/PhoneSettings'
import { placeBeside } from '../../lib/keepInside'
import { useDesktop } from '../../lib/media'
import { Sheet } from './Sheet'

export interface SelectOption<T extends string | number> {
  value: T
  label: string
  disabled?: boolean
  // A colour's dot before the label (a role's, 0.9.21), or an empty ring ('ring'): in the list and on the button
  dot?: string | null
  // A quieter second line under the label, in the list only ("12 people")
  hint?: string
  // A line apart from the options before it ("None", after every role)
  apart?: boolean
}

/** An option's dot: its colour filled, or an empty ring. */
function Dot({ dot }: { dot: string | null | undefined }) {
  if (dot === undefined) return null
  return dot && dot !== 'ring'
    ? <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full" style={{ background: dot }} />
    : <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full border-2 border-faint" />
}

const LOOK = {
  // The rank button on admin Users, 44 px tall on a phone.
  pill: 'h-11 rounded-pill px-3.5 text-sm font-medium hover:bg-hover md:h-10',
  // A form field, the size of inputClass (ui/Modal).
  field: 'h-12 rounded-10 bg-surface px-4 text-[15px] outline-none focus:border-accent',
}

/**
 * The app's dropdown: one choice from a short list. A button with the choice
 * and a chevron; its list pops beside it, inside the window (a dialog around
 * it would clip a list placed against the button), and rises as a sheet on a phone.
 */
export function Select<T extends string | number>({ id, label, value, options, onChange, placeholder, disabled, variant = 'pill', className = '', autoFocus }: {
  id?: string
  // What it chooses (Microphone): the button is named Microphone: Default, the list Microphone.
  label: string
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  // Shown when value is none of the options (a menu that adds).
  placeholder?: string
  disabled?: boolean
  variant?: 'pill' | 'field'
  // Layout only: a margin, a width, shrink.
  className?: string
  autoFocus?: boolean
}) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const desktop = useDesktop()
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const chosen = options.find((o) => o.value === value)

  // Measured as drawn (hidden), then put beside the button.
  useLayoutEffect(() => {
    const b = button.current, p = popup.current
    if (!open || !desktop || !b || !p) { setPlace(null); return }
    const { left, top } = placeBeside(b.getBoundingClientRect(), { width: p.offsetWidth, height: p.offsetHeight })
    setPlace({ left, top })
  }, [open, desktop])
  // Focus goes to the choice, so the arrow keys and Escape work from there.
  useEffect(() => {
    if (!place) return
    const el = list.current
    ;(el?.querySelector<HTMLElement>('[aria-selected=true]:not(:disabled)') ?? el?.querySelector<HTMLElement>('[role=option]:not(:disabled)'))?.focus()
  }, [place])
  // It is placed against the window: what holds the button scrolling, or the window changing, closes it.
  useEffect(() => {
    if (!open || !desktop) return
    const shut = () => setOpen(false)
    const scrolled = (e: Event) => { if (e.target instanceof Node && e.target.contains(button.current)) shut() }
    window.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', shut)
    return () => { window.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', shut) }
  }, [open, desktop, setOpen])

  const close = () => { setOpen(false); button.current?.focus() }
  const pick = (v: T) => { close(); if (v !== value) onChange(v) }
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target === button.current) { e.preventDefault(); setOpen(true) }
      return
    }
    // Here, not on the document: a dialog around it listens there too and would close with the list.
    if (e.key === 'Escape') { e.stopPropagation(); close(); return }
    if (e.key === 'Tab') { close(); return }
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[role=option]:not(:disabled)') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const to = e.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : e.key === 'ArrowUp' ? Math.max(at - 1, 0) : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1
    if (to >= 0) { e.preventDefault(); items[to]?.focus() }
  }

  const rows = (height: string) => options.map((o) => {
    const on = o.value === value
    return (
      <li key={String(o.value)} role="presentation" className={o.apart ? 'mt-1 border-t border-line pt-1' : undefined}>
        {/* preventDefault: inside a label, the click would go on to the label's own control. */}
        <button type="button" role="option" aria-selected={on} disabled={o.disabled} onClick={(e) => { e.preventDefault(); pick(o.value) }}
          className={`flex w-full items-center gap-2 rounded-10 px-2.5 py-1.5 text-left focus:outline-none disabled:cursor-not-allowed ${height} ${on ? 'bg-selected font-semibold' : o.disabled ? 'font-medium text-muted' : 'font-medium row-bar hover:bg-hover focus:bg-hover'}`}>
          <Dot dot={o.dot} />
          <span className="min-w-0 flex-1">{o.label}{o.hint && <span className="block text-[12px] font-normal text-muted">{o.hint}</span>}</span>
          {on && <svg className="shrink-0 text-accent" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
        </button>
      </li>
    )
  })

  return (
    <div ref={ref} onKeyDown={onKeyDown} className={`relative min-w-0 ${variant === 'field' ? 'flex w-full' : 'inline-flex'} ${className}`}>
      <button ref={button} id={id} type="button" autoFocus={autoFocus} disabled={disabled} onClick={() => setOpen(!open)}
        aria-haspopup="listbox" aria-expanded={open} aria-label={chosen ? t('{{label}}: {{value}}', { label, value: chosen.label }) : label}
        className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 border border-edge text-left text-ink disabled:cursor-not-allowed disabled:opacity-50 ${LOOK[variant]}`}>
        <span className="flex min-w-0 items-center gap-2"><Dot dot={chosen?.dot} /><span className="truncate">{chosen?.label ?? placeholder}</span></span>
        <svg className="shrink-0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && desktop && (
        <div ref={popup} data-leave className="fixed z-[60]" style={place ?? { left: 0, top: 0, visibility: 'hidden' }}>
          <ul ref={list} role="listbox" aria-label={label} tabIndex={-1} style={{ minWidth: Math.max(button.current?.offsetWidth ?? 0, 200) }}
            className="max-h-72 w-max max-w-[min(360px,calc(100vw-16px))] overflow-y-auto rounded-14 border border-edge bg-surface p-2 text-sm shadow-lift-1 outline-none animate-from-top">
            {rows('min-h-10')}
          </ul>
        </div>
      )}
      {open && !desktop && (
        <Sheet label={label} onClose={() => setOpen(false)}>
          <SheetTitle title={label} />
          <ul ref={list} role="listbox" aria-label={label} className="text-base">{rows('min-h-12')}</ul>
        </Sheet>
      )}
    </div>
  )
}
