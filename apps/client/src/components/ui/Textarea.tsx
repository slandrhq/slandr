import { useRef, type TextareaHTMLAttributes } from 'react'
import { useAutoGrow } from '../../lib/autoGrow'

// The look most forms give a text box (it was written out at each one).
export const textareaClass =
  'box-border max-h-[min(50vh,26rem)] w-full rounded-10 border border-edge bg-surface px-4 py-3 text-[15px] text-ink outline-none focus:border-accent'

/**
 * A text box as tall as what's written in it: rows is the least, its CSS
 * max-height the most, and past that it scrolls (lib/autoGrow, as the composer).
 * No resize grip. className replaces the usual look.
 */
export function Textarea({ value, className = textareaClass, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value'> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(ref, value)
  return <textarea ref={ref} value={value} {...rest} className={`resize-none ${className}`} />
}
