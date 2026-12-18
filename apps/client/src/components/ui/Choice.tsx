import type { KeyboardEvent } from 'react'

// One choice among a few (0.9.13). From 768 px the options sit side by side in
// one box (the call's filled track), as every switch is. On a phone, where a row of them
// wrapped ("25" over "MB", "15 min 1 hour" alone on a second row), each is a
// radio card 44 px tall in a stack, as on Privacy. The same buttons either
// way: role="radio" inside a role="radiogroup", so nothing changes for a
// keyboard or a screen reader.

/**
 * The arrow keys in a radiogroup (0.9.13): Right and Down choose the next option, Left and Up the one before, round
 * the ends, as a group of radios does. Put it on the group's onKeyDown. An option that can't be chosen is passed over.
 */
export function radioKeys(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)')]
  const at = radios.findIndex((r) => r === document.activeElement)
  if (at < 0 || radios.length < 2) return
  e.preventDefault()
  const next = radios[(at + step + radios.length) % radios.length]!
  next.focus()
  next.click()
}

/** The group. Add md:inline-flex for a box only as wide as its options, md:flex-wrap where they may wrap. */
export const choiceGroup = 'flex w-full flex-col gap-1.5 md:w-auto md:flex-row md:gap-0 md:rounded-12 md:bg-selected md:p-[3px]'

/** One option. Add its padding from 768 px (md:px-…), and md:flex-1 where the options share the box's width. */
export const choiceOption = (on: boolean) =>
  `flex min-h-11 items-center gap-3 rounded-xl border px-3.5 py-2 text-left text-[15px] font-semibold md:h-10 md:min-h-0 md:justify-center md:rounded-9 md:border-0 md:py-0 md:text-center md:text-sm ${on ? 'border-accent bg-accent-soft text-accent-ink md:shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'border-edge bg-panel hover:bg-hover md:bg-transparent md:font-medium'}`

/** A card's radio, drawn (the browser's own is a white disc on a dark card). From 768 px there is none. */
export function ChoiceDot({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 md:hidden ${on ? 'border-accent' : 'border-muted'}`}>
      {on && <span className="h-2.5 w-2.5 rounded-full bg-accent" />}
    </span>
  )
}

/** The same radio for a real <input type="radio"> inside a card: drawn at every width, so a page never shows the browser's radio beside this one. */
export const choiceInput = "grid h-5 w-5 shrink-0 cursor-pointer appearance-none place-content-center rounded-full border-2 border-muted before:hidden before:h-2.5 before:w-2.5 before:rounded-full before:bg-accent before:content-[''] checked:border-accent checked:before:block"
