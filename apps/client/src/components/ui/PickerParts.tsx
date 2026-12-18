import { radioKeys } from './Choice'

// The pieces the server icon maker and the profile's avatar maker share (0.9.13), so the two stay one design.

// A swatch, a symbol and the letters box are one size: 44 px tall on a phone, 40 past it.
export const chip = 'h-11 rounded-12 md:h-10'
export const halfLabel = 'mb-1.5 block text-[13px] font-semibold leading-5 text-muted'

/**
 * The switch under the preview: the chosen side is accent-soft with an accent
 * line. Full width on a phone. Tabs where each side shows its own controls,
 * `radios` where the page's tests and readers know it as a radio group.
 */
export function StyleSwitch<T extends string>({ label, value, options, onChange, disabled, radios }: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (next: T) => void
  disabled?: boolean
  radios?: boolean
}) {
  return (
    <div role={radios ? 'radiogroup' : 'tablist'} onKeyDown={radios ? radioKeys : undefined} aria-label={label} className="mt-[18px] flex rounded-12 bg-selected p-[3px] md:w-fit">
      {options.map(([id, text]) => {
        const on = value === id
        return (
          <button type="button" key={id} role={radios ? 'radio' : 'tab'} aria-selected={radios ? undefined : on} aria-checked={radios ? on : undefined} disabled={disabled}
            onClick={() => onChange(id)}
            className={`h-11 flex-1 rounded-9 px-2 text-sm md:h-9 md:flex-none md:px-4 ${on ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink enabled:hover:bg-hover'}`}>{text}</button>
        )
      })}
    </div>
  )
}

/** One color of a radio group of them: the chosen one has a check (in `ink`, a text color class) and the accent ring. */
export function ColorChip({ name, hex, on, onPick, ink, disabled }: {
  name: string
  hex: string
  on: boolean
  onPick: () => void
  ink: string
  disabled?: boolean
}) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={name} title={name} disabled={disabled} onClick={onPick}
      className={`${chip} flex items-center justify-center ${ink} ${on ? 'outline outline-2 outline-offset-2 outline-accent focus-visible:outline-offset-4' : ''}`}
      style={{ background: hex }}>
      {on && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
    </button>
  )
}
