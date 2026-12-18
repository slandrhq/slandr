import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import type { ChatMessage } from '../../lib/types'
import { useMessageStore } from '../../stores/messageStore'
import { useMenu } from '../layout/useMenu'
import { ForwardIcon } from './Forwarded'
import { AddReaction, clipBox } from './Reactions'

// The bar's two quick reactions (0.9.13); a phone's sheet has room for five.
const QUICK: [string, string][] = [['👍', tk('thumbs up')], ['🙌', tk('raising hands')]]

// A tool is 28 × 26 in a bar 32 high. The colours are written out per state:
// two colour classes on one button would be settled by the stylesheet's order.
const toolShape = 'flex h-[26px] w-7 shrink-0 items-center justify-center rounded-7 text-[15px] leading-none'
const tool = `${toolShape} text-ink-soft hover:bg-selected hover:text-ink`
const toolOn = `${toolShape} bg-selected text-ink`

const glyph = (d: string) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>

/** The glyphs of the list behind the ^: the phone sheet's, at 16 px. */
export const TOOL_ICONS = {
  pin: glyph('M9 4h6l-1 6 4 4H6l4-4zM12 14v6'),
  edit: glyph('M4 20h4L19 9l-4-4L4 16z'),
  forward: <ForwardIcon size={16} />,
  link: glyph('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'),
  // Mark unread (0.9.18): the boards' envelope
  unread: glyph('M4 6h16v12H4zM4 7l8 6 8-6'),
  report: glyph('M5 21V4h11l-1.5 4L16 12H5'),
  sensitive: glyph('M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2'),
  trash: glyph('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'),
}

/** A row behind the ^. `name` is how it reads aloud; `stay` keeps the list open (Copy link turns to Copied). */
export interface MoreItem { label: string; name: string; icon: ReactNode; run: () => void; danger?: boolean; stay?: boolean }

// The list's size: 212 wide, rows of 36, 6 of padding and a hairline all round, 6 from the bar.
const LIST = { width: 212, row: 36, frame: 14, gap: 6 }
// From the ^ to the bar's outer edge: the bar's padding and its hairline.
const INSET = 3

/**
 * A message's toolbar (0.9.13): one small bar in one step. Two
 * quick reactions, the picker, Reply where there are threads, and a ^ that
 * opens the rest as a labelled list. It shows while the pointer rests on the
 * message (the caller's `group`), while the keyboard is inside the message,
 * and while its list or the picker is open. Where it sits is the caller's
 * (`className`).
 * Its layer: 10, the same as the round button to the newest message, which comes later in the page and so
 * stands over a bar the pointer brought up on its way there; 20 while the keyboard is on one of its tools
 * (over that button); 30 while its list or the picker is open.
 */
export function MessageTools({ label, message, canReact, onReply, more, className = '' }: {
  label: string
  message: ChatMessage
  canReact: boolean
  onReply?: () => void
  more: (MoreItem | false)[]
  className?: string
}) {
  const { t } = useTranslation()
  const react = useMessageStore((s) => s.react)
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const bar = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // The keyboard is inside the message: on something there (a link, a reaction) or on the bar itself. Kept
  // here, not left to :focus-within: a click's focus would hold the bar up after the pointer has gone, and
  // Chrome can't land on a bar that CSS hides for the instant between leaving one control and reaching the next.
  const [keyed, setKeyed] = useState(false)
  useEffect(() => {
    const row = bar.current?.closest('.group')
    if (!row) return
    const on = (e: Event) => setKeyed((e.target as Element).matches(':focus-visible'))
    const off = (e: Event) => { if (!row.contains((e as FocusEvent).relatedTarget as Node | null)) setKeyed(false) }
    row.addEventListener('focusin', on)
    row.addEventListener('focusout', off)
    // The keyboard got here first (after an edit it is put on More as the bar is drawn again: MessageList's toolsAfterEdit)
    const at = document.activeElement
    if (at && bar.current?.contains(at) && at.matches(':focus-visible')) setKeyed(true)
    return () => { row.removeEventListener('focusin', on); row.removeEventListener('focusout', off) }
  }, [])
  // A focused control that leaves the page (your own reaction, taken away) says nothing as it goes: the next move of the keyboard settles it.
  useEffect(() => {
    if (!keyed) return
    const check = () => { if (!bar.current?.closest('.group')?.contains(document.activeElement)) setKeyed(false) }
    document.addEventListener('focusin', check)
    return () => document.removeEventListener('focusin', check)
  }, [keyed])
  // Where the list's corner goes, from the ^'s own corner
  const [place, setPlace] = useState({ top: 0, right: 0 })
  const items = more.filter((i): i is MoreItem => !!i)

  // Opened from the keyboard, the list hands the keyboard back to the ^ as it closes; opened with the pointer, it lets go of it,
  // or the ^ would keep a focus ring and hold the bar up after the pointer has gone on to another message.
  const byKeys = useRef(false)
  const toggle = (keys: boolean) => {
    byKeys.current = keys
    if (!open && ref.current) {
      const at = ref.current.getBoundingClientRect(), box = clipBox(ref.current)
      const height = items.length * LIST.row + LIST.frame, away = INSET + LIST.gap
      // Above the bar; below when only that fits; and inside the list either way in a short window.
      const fitsAbove = at.top - away - height >= box.top, fitsBelow = at.bottom + away + height <= box.bottom
      const top = fitsAbove || !fitsBelow ? at.top - away - height : at.bottom + away
      const kept = Math.max(box.top, Math.min(top, box.bottom - height))
      // Its right edge on the bar's; moved right only as far as the column's left edge asks.
      const shift = Math.max(0, box.left + 8 - (at.right + INSET - LIST.width))
      setPlace({ top: kept - at.top, right: -INSET - shift })
    }
    setOpen(!open)
  }
  const close = (toButton = byKeys.current) => {
    setOpen(false)
    if (toButton) button.current?.focus({ preventScroll: true })
    else if (list.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  }
  // The keyboard goes into the list as it opens.
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true }) }, [open])

  // Left and right move along the bar, as in any toolbar.
  const onBarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const tools = [...e.currentTarget.querySelectorAll<HTMLElement>(':scope > button, :scope > div > button')]
    const at = tools.indexOf(e.target as HTMLElement)
    if (at < 0) return
    const to = e.key === 'ArrowRight' ? Math.min(at + 1, tools.length - 1) : e.key === 'ArrowLeft' ? Math.max(at - 1, 0) : e.key === 'Home' ? 0 : e.key === 'End' ? tools.length - 1 : -1
    if (to >= 0) { e.preventDefault(); tools[to]?.focus() }
  }
  // Up and down open the list and move through it; Escape closes it alone (a thread panel listens for Escape too).
  const onMoreKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); toggle(true) }
      return
    }
    if (e.key === 'Escape') { e.stopPropagation(); close(); return }
    // Tab closes the list and stays on the ^ (left to itself, Firefox drops the keyboard to the page here); the next Tab goes on.
    if (e.key === 'Tab') { e.preventDefault(); close(true); return }
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const to = e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : e.key === 'ArrowUp' ? Math.max(at - 1, 0) : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1
    if (to >= 0) { e.preventDefault(); rows[to]?.focus() }
  }

  return (
    <div ref={bar} role="toolbar" aria-label={label} onKeyDown={onBarKey}
      className={`pointer-events-auto z-10 flex h-8 items-center gap-0.5 rounded-10 border border-line bg-surface p-0.5 shadow-md has-[:focus-visible]:z-20 has-[[aria-expanded=true]]:z-30 ${keyed ? 'visible' : 'invisible group-hover:visible has-[[aria-expanded=true]]:visible'} ${className}`}>
      {canReact && (
        <>
          {QUICK.map(([e, name]) => (
            <button key={e} type="button" className={tool} aria-label={t('React with {{emoji}}', { emoji: t(name) })} title={t(name)}
              onClick={() => void react(message, e, true).catch(() => {})}>{e}</button>
          ))}
          <AddReaction message={message} className={tool} />
        </>
      )}
      {onReply && (
        <button type="button" className={tool} aria-label={t('Reply in thread')} title={t('Reply in a thread')} onClick={onReply}>
          {glyph('M10 5l-7 7 7 7M3 12h12a6 6 0 0 1 6 6v1')}
        </button>
      )}
      <div ref={ref} className="relative" onKeyDown={onMoreKey}>
        <button ref={button} type="button" aria-label={t('More')} title={t('More')} aria-haspopup="menu" aria-expanded={open} onClick={(e) => toggle(e.detail === 0)} className={open ? toolOn : tool}>
          {glyph('M6 15l6-6 6 6')}
        </button>
        {open && (
          <div ref={list} role="menu" aria-label={t('More for this message')} style={place}
            className={`absolute z-40 w-[212px] rounded-14 border border-line bg-surface p-1.5 shadow-lift-1 ${place.top < 0 ? 'animate-from-bottom' : 'animate-from-top'}`}>
            {items.map((item, n) => (
              <button key={n} type="button" role="menuitem" aria-label={item.name} onClick={() => { if (!item.stay) close(); item.run() }}
                className={`flex h-9 w-full items-center gap-2.5 rounded-9 px-2.5 text-left text-sm row-bar hover:bg-hover ${item.danger ? 'text-danger-ink' : 'text-ink'}`}>
                <span className={`flex shrink-0 ${item.danger ? '' : 'text-muted'}`}>{item.icon}</span>
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
