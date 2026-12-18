/**
 * The date in the chat (0.9.15): which day a message was sent on, as the
 * reader's calendar has it, and that day's words for the line between two
 * days ("Today", "Yesterday", "Wednesday, October 14", "October 14, 2025").
 * Kept here, apart from the page, so it can be tested in any time zone.
 *
 * A day is counted in a time zone (the reader's: the browser's own when none
 * is named), never by the instant's UTC date: a message sent at 11:30 PM in
 * Boise is on the 14th there and on the 15th in Tokyo.
 *
 * Today, Yesterday and Tomorrow are phrases (0.9.20): given a translate function `t` (the app's), they come in its
 * language; without one, in English. A date is Intl's, in `locale`.
 */
import { inEnglish, type Translate } from './i18n/words.js'

type When = string | number | Date

const made = new Map<string, Intl.DateTimeFormat>()
/** One formatter per shape, language and zone, built on its first use and kept. */
function formatter(locale: string | undefined, timeZone: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = `${locale ?? ''}|${timeZone ?? ''}|${JSON.stringify(options)}`
  let f = made.get(key)
  if (!f) { f = new Intl.DateTimeFormat(locale, { ...options, timeZone }); made.set(key, f) }
  return f
}

const toDate = (when: When) => (when instanceof Date ? when : new Date(when))

/**
 * The day an instant falls on in a time zone, as a count of days (from 1970-01-01): two instants are on the same
 * day there when their numbers are equal, and on the days before and after when they differ by one. NaN for a
 * date that isn't one.
 */
export function dayNumber(when: When, timeZone?: string): number {
  const d = toDate(when)
  if (Number.isNaN(d.getTime())) return NaN
  // The calendar's own numbers in that zone (a fixed language, so the parts are plain digits)
  let y = 0, m = 0, day = 0
  for (const p of formatter('en-US', timeZone, { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d)) {
    if (p.type === 'year') y = Number(p.value)
    else if (p.type === 'month') m = Number(p.value)
    else if (p.type === 'day') day = Number(p.value)
  }
  return Math.round(Date.UTC(y, m - 1, day) / 86_400_000)
}

/** The year an instant falls in, in a time zone. */
function yearOf(when: Date, timeZone?: string) {
  return Number(formatter('en-US', timeZone, { year: 'numeric' }).formatToParts(when).find((p) => p.type === 'year')?.value)
}

/**
 * A day's words, beside `now`: "Today", "Yesterday", the weekday and date within this year ("Wednesday,
 * October 14"), and the date with its year for an earlier or later year ("October 14, 2025"). A day ahead of
 * today (a clock that runs fast somewhere) is named by its date, never "Tomorrow".
 */
export function dayWords(when: When, now: When = Date.now(), timeZone?: string, locale?: string, t: Translate = inEnglish): string {
  const d = toDate(when), n = toDate(now)
  if (Number.isNaN(d.getTime())) return ''
  const behind = dayNumber(n, timeZone) - dayNumber(d, timeZone)
  if (behind === 0) return t('Today')
  if (behind === 1) return t('Yesterday')
  return yearOf(d, timeZone) === yearOf(n, timeZone)
    ? formatter(locale, timeZone, { weekday: 'long', month: 'long', day: 'numeric' }).format(d)
    : formatter(locale, timeZone, { year: 'numeric', month: 'long', day: 'numeric' }).format(d)
}

/**
 * A coming day's words, beside `now` (0.9.19, a stage's next event): "Today", "Tomorrow", the weekday and short
 * date within this year ("Friday, Dec 18"), and with its year for another year ("Friday, Dec 18, 2027"). A day
 * already gone (an event still on from yesterday) is named by its date, never "Yesterday".
 */
export function dayAhead(when: When, now: When = Date.now(), timeZone?: string, locale?: string, t: Translate = inEnglish): string {
  const d = toDate(when), n = toDate(now)
  if (Number.isNaN(d.getTime())) return ''
  const ahead = dayNumber(d, timeZone) - dayNumber(n, timeZone)
  if (ahead === 0) return t('Today')
  if (ahead === 1) return t('Tomorrow')
  return yearOf(d, timeZone) === yearOf(n, timeZone)
    ? formatter(locale, timeZone, { weekday: 'long', month: 'short', day: 'numeric' }).format(d)
    : formatter(locale, timeZone, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }).format(d)
}
