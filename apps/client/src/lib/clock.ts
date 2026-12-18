import i18n from 'i18next'
import { useSyncExternalStore } from 'react'
import { accent, dayAhead, dayNumber, dayWords } from '@slandr/shared'

// The app's date and time formatters, each built once (0.9.13). toLocaleTimeString and its siblings build an
// Intl.DateTimeFormat on every call, and a list of a few hundred rows paid for one per row on every redraw. Here a
// shape is built the first time it is asked for and kept: every date and time the app draws comes through one of
// the names below, or through `shape()` where only one place draws that shape.
//
// A formatter keeps the time zone it was built in, and the browser's can move while the page stays open (a laptop
// carried across a zone). So the zone is read again when the tab is looked at, and if it has moved every shape is
// built again on its next call and the lists that stay open redraw (useTimeZone).
//
// A message list also names days (0.9.15: "Today", "Yesterday"), and those change at midnight with nothing moving:
// useToday redraws it then, and when the tab is looked at again after a night asleep.
//
// And the language they're written in (0.9.20): the app's, not the browser's (lib/i18n.ts sets it with
// setFormatLocale). A change counts as a move too, so every shape and the count formatter are built again in it. In
// the pseudo-language each one's words come out accented, so a date or a count drawn plain on a page in it was
// formatted somewhere else, outside these.

type When = string | number | Date

let zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
// Counts the moves; a shape built under an older count builds itself again
let moved = 0
// The language dates and numbers are written in (undefined: the browser's, until lib/i18n.ts says), and whether the
// app is in the pseudo-language
let locale: string | undefined
let pseudoWords = false
const words = (text: string) => (pseudoWords ? accent(text) : text)

/** The language dates and numbers are written in: the app's (lib/i18n.ts's appLocale) */
export const formatLocale = () => locale
/** How many times the zone or the language has moved: a formatter of its own built under an older count builds itself again */
export const formatMoves = () => moved
/** Dates and numbers in another language (lib/i18n.ts, as the app's changes): everything is built again, and open lists redraw. */
export function setFormatLocale(next: string, pseudo: boolean) {
  if (next === locale && pseudo === pseudoWords) return
  locale = next
  pseudoWords = pseudo
  moved++
  today = { ...today }
  for (const tell of watching) tell()
}
const watching = new Set<() => void>()
// Today, in that zone: a new object whenever the day or the zone changes (what useToday hands React)
let today = { zone, day: dayNumber(Date.now(), zone) }

function lookAgain() {
  if (document.visibilityState === 'hidden') return
  const now = new Intl.DateTimeFormat().resolvedOptions().timeZone
  if (now !== zone) { zone = now; moved++ }
  const day = dayNumber(Date.now(), zone)
  if (zone === today.zone && day === today.day) return
  today = { zone, day }
  for (const tell of watching) tell()
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', lookAgain)
  window.addEventListener('focus', lookAgain)
}

/** For a list that draws times and stays open: the browser's time zone, and a redraw when it moves. */
export function useTimeZone(): string {
  return useSyncExternalStore((tell) => { watching.add(tell); return () => { watching.delete(tell) } }, () => zone)
}

// The hour, minute and second in the zone (h23), for the time left to midnight
const hms = shape({ hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
let midnight: ReturnType<typeof setTimeout> | undefined
/** Wakes at the next midnight, or within the hour (a day an hour longer or shorter, a timer the machine's sleep held back). */
function wakeAtMidnight() {
  const [h, m, s] = hms(Date.now()).split(':').map(Number)
  const left = ((23 - h) * 3600 + (59 - m) * 60 + (60 - s)) * 1000 - new Date().getMilliseconds() + 50
  // (digits the language writes its own way don't read as numbers: then once a minute)
  midnight = setTimeout(() => { lookAgain(); wakeAtMidnight() }, Number.isFinite(left) ? Math.max(1000, Math.min(left, 3_600_000)) : 60_000)
}

/** For a list that names days: today's number (lib dayNumber), and a redraw at midnight or when the time zone moves. */
export function useToday(): number {
  return useSyncExternalStore((tell) => {
    watching.add(tell)
    if (!midnight) wakeAtMidnight()
    return () => {
      watching.delete(tell)
      if (!watching.size) { clearTimeout(midnight); midnight = undefined }
    }
  }, () => today).day
}

// A list asks for the day of each of its messages on every draw: kept by the time the server gave, for the zone they were counted in
const days = new Map<string, number>()
let daysIn = zone
/** The day something was sent on, in the reader's time zone: two on the same day have the same number. */
export function dayOf(when: When): number {
  if (typeof when !== 'string') return dayNumber(when, zone)
  if (daysIn !== zone || days.size > 5000) { days.clear(); daysIn = zone }
  let day = days.get(when)
  if (day === undefined) { day = dayNumber(when, zone); days.set(when, day) }
  return day
}
// Today, Yesterday and Tomorrow are phrases, not a formatter's words: the shared package's, translated through the
// catalog (already in the language, and the pseudo-language's own), so only a date the formatter wrote is accented here
let fromCatalog = false
const dayPhrase = (key: string) => { fromCatalog = true; return i18n.t(key) }
const dayWordsOf = (day: () => string) => { fromCatalog = false; const text = day(); return fromCatalog ? text : words(text) }
/** Its day's words: Today, Yesterday, Wednesday, October 14 (this year), October 14, 2025 (another). */
export const dayName = (when: When) => dayWordsOf(() => dayWords(when, Date.now(), zone, locale, dayPhrase))
/** A coming day's words (0.9.19): Today, Tomorrow, Friday, Dec 18 (this year), Friday, Dec 18, 2027 (another). */
export const dayAheadName = (when: When) => dayWordsOf(() => dayAhead(when, Date.now(), zone, locale, dayPhrase))

/** A formatter for one shape, built on its first call and kept (built again if the time zone moved). */
export function shape(options: Intl.DateTimeFormatOptions): (when: When) => string {
  let made: Intl.DateTimeFormat | undefined
  let under = -1
  return (when) => {
    const d = when instanceof Date ? when : new Date(when)
    // (toLocaleString's word for a date that isn't one; the formatter itself would throw.)
    if (Number.isNaN(d.getTime())) return i18n.t('Invalid Date')
    if (!made || under !== moved) { made = new Intl.DateTimeFormat(locale, options); under = moved }
    return words(made.format(d))
  }
}
/** 7:22 PM, or 19:22 where the language says so */
export const clockTime = shape({ hour: 'numeric', minute: '2-digit' })
/** Oct 12 */
export const shortDate = shape({ month: 'short', day: 'numeric' })
/** October 12 */
export const longDate = shape({ month: 'long', day: 'numeric' })
/** Oct 12, 2026 */
export const shortDateYear = shape({ month: 'short', day: 'numeric', year: 'numeric' })
/** Oct 2026 */
export const monthYear = shape({ month: 'short', year: 'numeric' })
/** Oct 12, 7:22 PM */
export const shortDateTime = shape({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
/** October 12, 7:22 PM */
export const longDateTime = shape({ month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
/** Mon */
export const weekdayShort = shape({ weekday: 'short' })
/** Monday */
export const weekdayLong = shape({ weekday: 'long' })
/** Mon 7:22 PM */
export const weekdayTime = shape({ weekday: 'short', hour: 'numeric', minute: '2-digit' })
/** Oct 12, 2026 */
export const dateMedium = shape({ dateStyle: 'medium' })
/** Oct 12, 2026, 7:22 PM */
export const dateTimeMedium = shape({ dateStyle: 'medium', timeStyle: 'short' })
/** October 12, 2026 at 7:22 PM */
export const dateTimeLong = shape({ dateStyle: 'long', timeStyle: 'short' })
/** Wednesday, October 14, 2026 at 12:32 AM: a message's time in full, in its tooltip and as its name (0.9.15) */
export const dateTimeWords = shape({ dateStyle: 'full', timeStyle: 'short' })
/** 7:22 PM today, Oct 12, 7:22 PM this year, Oct 12, 2025, 7:22 PM before: a time beside a message's (edited, held, last reply) */
export function stamp(when: When): string {
  const d = when instanceof Date ? when : new Date(when)
  if (dayOf(d) === dayOf(Date.now())) return clockTime(d)
  return d.getFullYear() === new Date().getFullYear() ? shortDateTime(d) : shortDateYearTime(d)
}
/** Oct 12, 2025, 7:22 PM */
export const shortDateYearTime = shape({ month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
/** 10/12/2026, 7:22:05 PM: what toLocaleString() with nothing asked gives, for a tooltip's full time */
export const fullDateTime = shape({ year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })

// Counts (0.9.18): number.toLocaleString() builds an Intl.NumberFormat on every call too, as the date ones did; a list of
// rows each with a count ("1,204 members") paid for one per row. Built once, and again when the app's language changes (0.9.20).
let counts = new Intl.NumberFormat()
let countsUnder = 0
/** 12,480 in the reader's language: what a number's toLocaleString() gives, with one formatter for the app */
export const formatNumber = (n: number) => {
  if (countsUnder !== moved) { counts = new Intl.NumberFormat(locale); countsUnder = moved }
  return counts.format(n)
}
/** Words a formatter of its own wrote (a size's unit, a relative time): accented in the pseudo-language, as the shapes' are */
export const formattedWords = words

// Lists (0.9.20): what a sentence joins ("Ana, Ben and Cy") and a name with its states for a screen reader ("Workshop,
// a demo server, unread"), in the app's language by Intl.ListFormat. English stays as it was written (no comma before
// "and", which Intl's English puts there), its "and" accented in the pseudo-language like every formatter's words.
// Each part is a whole phrase of its own (t()); only the joining is the list's.
const lists = new Map<string, Intl.ListFormat>()
let listsUnder = 0
function listFormat(type: 'conjunction' | 'unit') {
  if (listsUnder !== moved) { lists.clear(); listsUnder = moved }
  let made = lists.get(type)
  if (!made) { made = new Intl.ListFormat(locale, { type, style: type === 'unit' ? 'short' : 'long' }); lists.set(type, made) }
  return made
}
const englishLists = () => !locale || /^en\b/i.test(locale)
/** "Ana, Ben and Cy": names or things a sentence lists, joined with the language's "and" */
export function andList(parts: readonly string[]): string {
  if (!englishLists()) return listFormat('conjunction').format(parts)
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} ${words('and')} ${parts[parts.length - 1]}`
}
/**
 * "Ana or Ben": names or things a sentence offers as one or another, joined with the language's "or" (Intl's
 * disjunction). English stays as it was written ("Ana or Ben or Cy"), its "or" accented in the pseudo-language as
 * andList's "and" is. (Was VoiceChannelView's own, lifted here by M6.)
 */
export function orList(parts: readonly string[]): string {
  if (englishLists()) return parts.join(` ${words('or')} `)
  if (listsUnder !== moved) { lists.clear(); listsUnder = moved }
  let made = lists.get('disjunction')
  if (!made) { made = new Intl.ListFormat(locale, { type: 'disjunction' }); lists.set('disjunction', made) }
  return made.format(parts)
}
/** "Workshop, a demo server, 3 mentions, unread": a name and its states, for an aria-label, with no "and" */
export function labelList(parts: readonly string[]): string {
  return englishLists() ? parts.join(', ') : listFormat('unit').format(parts)
}

// Lengths of time (0.9.20): "9 days", "1 month", "2 hours", in the app's language by Intl's unit style ("9 días",
// "2 heures"). English stays as it was written ("9 days"; Intl's English is the same, but the words are its own, and
// accented in the pseudo-language like every formatter's).
type TimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year'
const units = new Map<TimeUnit, Intl.NumberFormat>()
let unitsUnder = 0
/** "9 days", "1 month": a number of a unit of time, said whole */
export function unitWords(n: number, unit: TimeUnit): string {
  if (englishLists()) return `${n} ${words(n === 1 ? unit : `${unit}s`)}`
  if (unitsUnder !== moved) { units.clear(); unitsUnder = moved }
  let made = units.get(unit)
  if (!made) { made = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }); units.set(unit, made) }
  return made.format(n)
}
