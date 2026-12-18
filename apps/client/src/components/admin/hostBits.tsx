import { useTranslation } from 'react-i18next'
import { formatLocale } from '../../lib/clock'

/**
 * What Slandr here's cards share (0.9.18, board C): its pills, the spinner, a line icon, and the list of steps a host
 * job goes through (an update, a move to a domain of your own).
 */

export const pill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
export const primaryPill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
export const spinner = (size = 14) => <span aria-hidden="true" className="inline-block shrink-0 animate-spin rounded-full border-2 border-accent/30 border-t-accent" style={{ width: size, height: size }} />
export const svg = (d: string, cls: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}><path d={d} /></svg>
)
export const DOWN = 'M12 3v12M7 10l5 5 5-5M5 20h14'
export const CHECK = 'M5 12.5l4.5 4.5L19 7.5'
export const BACK = 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3'
export const ALERT = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v5M12 16.5h.01'

/**
 * A number to a fixed count of decimals (0.9.20): English as toFixed wrote it ("1.0 s", "0.20 GB"), another language's
 * decimal mark by Intl ("1,0 s")
 */
export function decimals(n: number, digits: number) {
  const locale = formatLocale()
  if (!locale || /^en\b/i.test(locale)) return n.toFixed(digits)
  return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)
}

export type StepState = 'ok' | 'now' | 'bad' | 'todo'
export function Steps({ items }: { items: { label: string; state: StepState; fig?: string }[] }) {
  const { t } = useTranslation('admin')
  return (
    <ol className="mt-3">
      {items.map((s) => (
        <li key={s.label} className={`flex items-center gap-3 py-[7px] text-sm ${s.state === 'todo' ? 'text-muted' : s.state === 'bad' ? 'font-semibold text-danger-ink' : ''}`}>
          {s.state === 'now' ? spinner(10) : <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${s.state === 'ok' ? 'bg-ok' : s.state === 'bad' ? 'bg-danger' : 'border-2 border-faint'}`} />}
          <span className="min-w-0 flex-1">{s.label}<span className="sr-only">{s.state === 'ok' ? <> {t('(done)')}</> : s.state === 'now' ? <> {t('(now)')}</> : s.state === 'bad' ? <> {t('(failed)')}</> : ''}</span></span>
          {s.fig && <span className="text-right text-[13px] font-normal text-muted">{s.fig}</span>}
        </li>
      ))}
    </ol>
  )
}


export function Terminal({ lines }: { lines: string[] }) {
  return (
    <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-12 border border-line bg-surface px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed [overflow-wrap:anywhere]">{lines.join('\n')}</pre>
  )
}
