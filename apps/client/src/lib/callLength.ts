import i18n from 'i18next'
import type { CallDiagnostic } from '@slandr/shared'
import { clockTime, unitWords } from './clock'

/**
 * How long a reported call was, in whole minutes (0.10.2). A call still on has no end yet: in the send dialog, where it's
 * live, it counts to now; a report already sent counts to when it was sent (`sentAt`, its createdAt), so Instance admin →
 * Call reports doesn't show a one-minute call as "75.6 hours, still on" days later, growing at each opening.
 * Null when the start isn't known: a diagnostic whose start couldn't be read is kept with 1970 standing in for it (the
 * server's diagnosticOf), which counted as "498836 hours" (fix round 1, N5).
 */
export function callMinutes(d: Pick<CallDiagnostic, 'startedAt' | 'endedAt'>, sentAt?: string | null, now = Date.now()): number | null {
  const start = Date.parse(d.startedAt)
  if (!(start > 0)) return null
  const end = d.endedAt ? Date.parse(d.endedAt) : sentAt ? Date.parse(sentAt) : now
  if (!Number.isFinite(end)) return null
  return Math.max(0, Math.round((end - start) / 60_000))
}

// A length in the reader's language (lib/clock's unitWords: English as it was, "1 minute", "12 minutes", "1.5 hours")
export const callSpan = (m: number | null) => (m === null ? i18n.t('length unknown') : m < 1 ? i18n.t('under a minute') : m < 90 ? unitWords(m, 'minute') : unitWords(Math.round(m / 6) / 10, 'hour'))

/** A call report's Call row: "12 minutes, ended at 8:52 PM"; "3 minutes, still on" while live; "…, still on when it was sent" once sent. */
export function callRowWords(d: Pick<CallDiagnostic, 'startedAt' | 'endedAt'>, where?: string | null, sentAt?: string | null, now = Date.now()) {
  const t = i18n.t.bind(i18n)
  const length = callSpan(callMinutes(d, sentAt, now))
  if (d.endedAt && Number.isFinite(Date.parse(d.endedAt))) return where ? t('{{where}}, {{length}}, ended at {{time}}', { where, length, time: clockTime(d.endedAt) }) : t('{{length}}, ended at {{time}}', { length, time: clockTime(d.endedAt) })
  if (sentAt) return where ? t('{{where}}, {{length}}, still on when it was sent', { where, length }) : t('{{length}}, still on when it was sent', { length })
  return where ? t('{{where}}, {{length}}, still on', { where, length }) : t('{{length}}, still on', { length })
}

/** A sent report's own line, the length before the noun: "a 12-minute call" (English one form for any number; hours to a
 * tenth, in the reader's numbers); "length unknown" when the start isn't. Instance admin → Call reports. */
export function callNounWords(d: Pick<CallDiagnostic, 'startedAt' | 'endedAt'>, sentAt: string) {
  const m = callMinutes(d, sentAt)
  return m === null ? i18n.t('length unknown') : m < 1 ? i18n.t('a call under a minute') : m < 90 ? i18n.t('a {{count}}-minute call', { count: m }) : i18n.t('a {{count, number}}-hour call', { count: Math.round(m / 6) / 10 })
}
