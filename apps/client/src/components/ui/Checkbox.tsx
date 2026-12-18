import type { InputHTMLAttributes, ReactNode } from 'react'

/** Just the box, in the accent color, for a row that lays out its own label. */
export function CheckboxInput({ className = '', ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input type="checkbox" {...rest} className={`h-5 w-5 shrink-0 cursor-pointer accent-accent disabled:cursor-not-allowed ${className}`} />
}

/** A checkbox with its label (and a line under it), in the accent color. */
export function Checkbox({ id, checked, onChange, disabled, children, hint }: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  children: ReactNode
  hint?: ReactNode
}) {
  return (
    <div className="flex items-start gap-3">
      <CheckboxInput id={id} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}
        aria-describedby={hint ? `${id}-hint` : undefined} className="mt-0.5" />
      <div className="min-w-0 text-[15px] leading-normal">
        <label htmlFor={id} className="cursor-pointer">{children}</label>
        {hint && <p id={`${id}-hint`} className="text-[13px] text-muted">{hint}</p>}
      </div>
    </div>
  )
}
