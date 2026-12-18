import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { callPathWords, type CallDiagnostic } from '@slandr/shared'
import { clockTime, labelList } from '../../lib/clock'
import { callRowWords, callSpan as span } from '../../lib/callLength'

const pct = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10}%`
const ms = (n: number) => i18n.t('{{value}} ms', { value: Math.round(n) })

/** "4.2% on average, 11% at worst"; "None measured" when nothing was. */
function stat(s: CallDiagnostic['rttMs'], unit: (n: number) => string) {
  const t = i18n.t.bind(i18n)
  if (!s) return t('None measured')
  return s.avg === s.worst ? unit(s.avg) : t('{{average}} on average, {{worst}} at worst', { average: unit(s.avg), worst: unit(s.worst) })
}

// What happened along the way, in the reader's words (the reason each one carries, e.why, is kept as the call wrote
// it); "Back" is the call coming back, not a step back (a context of its own); one this app doesn't know, as it came
function eventWords(what: string) {
  const t = i18n.t.bind(i18n)
  switch (what) {
    case 'reconnecting': return t('Reconnecting…')
    case 'reconnected': return t('Back', { context: 'reconnected' })
    case 'starting over': return t('Started the call over')
    case 'rejoined': return t('Back, joined again')
    case 'ended': return t('Ended')
    default: return what
  }
}

/**
 * What a call report carries (0.9.16), in plain words: what the dialog shows
 * before it's sent ("This is what will be sent") and what Instance admin →
 * Call reports shows of each. `where`: the call's channel and server, when known. `sentAt` (0.10.2): when a sent report
 * was sent, so a call still on then is counted to that moment, not to now; the send dialog leaves it out.
 */
export function CallDiagnosticList({ d, where, sentAt }: { d: CallDiagnostic; where?: string | null; sentAt?: string | null }) {
  const { t } = useTranslation()
  // The labels and the words this list writes itself in the reader's language; the values as they're kept (the
  // devices' names, the codec, the app, the reasons), and the call's path in the shared package's words (M9's)
  const s = d.settings
  // Its parts as the language lists them (lib/clock's labelList: English joins them with commas, as before)
  const voice = labelList([
    s.mode === 'pushToTalk' ? t('Push to talk') : s.autoSensitivity ? t('Voice activity (noise gate on, automatic sensitivity)') : t('Voice activity (noise gate on, sensitivity set by hand)'),
    s.noiseSuppression ? t('noise suppression on') : t('noise suppression off'),
    s.echoCancellation ? t('echo cancellation on') : t('echo cancellation off'),
  ])
  const call = callRowWords(d, where, sentAt)
  const rows: [string, React.ReactNode][] = [
    [t('Call'), call],
    [t('Connection'), d.path.relayed ? t('{{path}} (through TURN)', { path: callPathWords(d.path) }) : callPathWords(d.path)],
    [t('Measured over'), d.minutes <= 0 ? t('Nothing measured') : d.minutes < 1 ? t('Less than a minute') : t('The last {{length}}', { length: span(Math.round(d.minutes)) })],
    [t('Round trip'), stat(d.rttMs, ms)],
    [t('Voice lost on its way to you'), stat(d.lossDownPct, pct)],
    [t('Voice lost on its way from you'), stat(d.lossUpPct, pct)],
    [t('Jitter'), stat(d.jitterMs, ms)],
    [t('Voice codec'), d.codec ?? t('Not known')],
    [t('Microphone'), d.microphone ?? t('None, or not named')],
    [t('Speakers'), d.speakers ?? t('Not named')],
    [t('App'), d.client],
    [t('Voice settings'), voice],
    // (a count: English says "at most" for any number, a language its own forms)
    [t('Others in the call'), d.others === 0 ? t('Nobody else') : t('{{count}} at most (not who)', { count: d.others })],
    [t('Along the way'), d.events.length
      ? <ul className="space-y-0.5">{d.events.map((e, i) => <li key={i}>{clockTime(e.at)} · {eventWords(e.what)}{e.why ? ` (${e.why})` : ''}</li>)}</ul>
      : t('Nothing happened to it')],
  ]
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted">{term}</dt>
          <dd className="-mt-1.5 min-w-0 break-words text-ink sm:mt-0">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
