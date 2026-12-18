import { useTranslation } from 'react-i18next'

const stepButton = 'flex h-11 w-11 items-center justify-center rounded-10 border border-edge text-ink hover:bg-hover disabled:opacity-40 md:h-9 md:w-9'
const Minus = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
const Plus = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>

/**
 * A voice channel's member limit, − and + (4.5, 4.6). `min` 0 means "No
 * limit" is the step below 1; otherwise it stops at `min`.
 */
export function LimitStepper({ value, onChange, min = 0, max = 99, label }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label?: string }) {
  const { t } = useTranslation()
  const text = value ? t('Up to {{limit}}', { limit: value }) : t('No limit')
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={label ?? t('Member limit')}>
      <button type="button" aria-label={t('Fewer', { context: 'increase' })} disabled={value <= min} onClick={() => onChange(value <= 1 ? 0 : value - 1)} className={stepButton}><Minus /></button>
      <span aria-live="polite" className="min-w-[84px] text-center text-[15px] font-semibold">{text}</span>
      <button type="button" aria-label={t('More', { context: 'increase' })} disabled={value >= max} onClick={() => onChange(Math.min(max, (value || (min > 1 ? min - 1 : 1)) + 1))} className={stepButton}><Plus /></button>
    </div>
  )
}
