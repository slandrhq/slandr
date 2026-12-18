// The on/off switch, everywhere one appears. `small` is the compact one in
// menus and cards.

const track = (on: boolean, small?: boolean, danger?: boolean) =>
  `relative shrink-0 rounded-full transition-colors ${small ? 'h-6 w-10' : 'h-[30px] w-[52px]'} ${on ? (danger ? 'bg-danger' : 'bg-accent') : 'bg-track'}`
// The knob, when on, is the color of text on its track (0.9.13): white in Light, dark on Dark's and Midnight's
// light accents, where a white one was lost (1.96:1 on Dark).
const knob = (on: boolean, small?: boolean, danger?: boolean) =>
  `absolute top-[3px] rounded-full shadow transition-all ${on ? (danger ? 'bg-on-danger' : 'bg-on-accent') : 'bg-white'} ${small ? `h-[18px] w-[18px] ${on ? 'left-[19px]' : 'left-[3px]'}` : `h-6 w-6 ${on ? 'left-[25px]' : 'left-[3px]'}`}`
// On a phone a finger gets 44 px of height around the switch, whichever size it is drawn at (0.9.13): nothing shows and no row moves.
const reach = (small?: boolean) => `before:absolute before:inset-x-0 before:content-[''] md:before:hidden ${small ? 'before:-inset-y-[10px]' : 'before:-inset-y-[7px]'}`

/** Just the look, for a control that is itself the switch (a menu item that toggles). */
export function SwitchTrack({ on, small }: { on: boolean; small?: boolean }) {
  return (
    <span className={track(on, small)} aria-hidden="true">
      <span className={knob(on, small)} />
    </span>
  )
}

/** A switch: named by `label`, or by the element `labelledBy` points at. */
export function Switch({ label, labelledBy, on, disabled, danger, small, onChange }: {
  label?: string
  labelledBy?: string
  on: boolean
  disabled?: boolean
  // Red when on (Administrator)
  danger?: boolean
  small?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} aria-labelledby={labelledBy} disabled={disabled} onClick={() => onChange(!on)}
      className={`${track(on, small, danger)} ${reach(small)} disabled:cursor-not-allowed disabled:opacity-50`}>
      <span className={knob(on, small, danger)} />
    </button>
  )
}
