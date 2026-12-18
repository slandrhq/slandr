import { useTranslation } from 'react-i18next'
import { PROBLEM_TRAIL_WORDS, problemPageName, type ProblemDetails, type ProblemTrail } from '@slandr/shared'
import { clockTime } from '../lib/clock'
import { known } from '../lib/known'

/**
 * What a problem report carries besides the person's words (0.9.19, part eleven), as it's stored: the dialog's "What
 * will be sent" and each report on Instance admin → Problem reports. Every value is shown as it is kept (the route
 * with its ids taken out, the errors as scrubbed); only the times are put in the reader's own clock. `reader` words the
 * trail's label for whoever reads it: the sender in the dialog ("What you did before"), an Admin on the reports page.
 */
export function ProblemDetailsList({ details: d, trail, reader = 'sender' }: { details: ProblemDetails; trail: ProblemTrail; reader?: 'sender' | 'admin' }) {
  const { t } = useTranslation()
  // The labels in the reader's language; the values as they're kept (a page's kind, the route, the errors), and the
  // trail's steps in the shared package's words (translated once it moves them, M9)
  const rows: [string, React.ReactNode][] = [
    ['Slandr', d.version || t('Not known')],
    [t('App'), d.client || t('Not known')],
    [t('Window'), t('{{width}} × {{height}}, at {{scale}}×', { width: d.screen.width, height: d.screen.height, scale: d.screen.scale })],
    [t('Theme'), d.theme || t('Not known')],
    [t('Page'), <>{problemPageName(d.page)} <span className="font-mono text-[13px] text-ink-soft">{d.route}</span></>],
    // (0.10.0 E3-1: only once encryption was loaded on the page)
    ...(d.curves ? [[t('Encryption curves'), d.curves === 'noble' ? t('Built in (Web Crypto refused a key)') : t('Web Crypto')] as [string, React.ReactNode]] : []),
    // (0.10.0 E3-3: the instance's reason for refusing this device's change to a conversation's keys)
    ...(d.keysRefused ? [[t('Encryption change refused by the instance'), <span className="font-mono text-[13px]">{d.keysRefused}</span>] as [string, React.ReactNode]] : []),
    [t('Errors the app hit'), d.errors.length
      ? <ul className="space-y-1">{d.errors.map((e, i) => <li key={i} className="break-words"><span className="text-muted">{clockTime(e.at)}</span> · <span className="font-mono text-[13px]">{e.text}</span></li>)}</ul>
      : t('None')],
    [reader === 'admin' ? t('What they did before') : t('What you did before'), trail.length
      ? <ol className="space-y-0.5">{trail.map((step, i) => <li key={i}><span className="text-muted">{clockTime(step.at)}</span> · {t(known(PROBLEM_TRAIL_WORDS, step.kind, step.kind))} <span className="text-muted">({problemPageName(step.page)})</span></li>)}</ol>
      : t('Nothing recorded')],
  ]
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted">{term}</dt>
          <dd className="-mt-1.5 min-w-0 break-words text-ink sm:mt-0">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
