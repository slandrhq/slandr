import i18n from 'i18next'
import { useSyncExternalStore } from 'react'
import { formatLocale, formatMoves, formattedWords } from './clock'

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['week', 7 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
]
// In the app's language (0.9.20, lib/clock's), built again when it changes
let format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
let under = 0

/** "3 months ago", "yesterday", "just now". */
export function timeAgo(iso: string | Date) {
  const diff = new Date(iso).getTime() - Date.now()
  if (under !== formatMoves()) { format = new Intl.RelativeTimeFormat(formatLocale(), { numeric: 'auto' }); under = formatMoves() }
  for (const [unit, ms] of UNITS) {
    if (Math.abs(diff) >= ms) return formattedWords(format.format(Math.round(diff / ms), unit))
  }
  return i18n.t('just now')
}

// One clock for every "3 minutes ago" on screen (0.9.18): a list that stays open (sessions, bans, reports, a forum's posts…)
// draws its times again as each minute turns, all of them on one timer, which runs only while something shows one
let minute = Math.floor(Date.now() / 60_000)
const ticking = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
const next = () => setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
function tick() {
  minute = Math.floor(Date.now() / 60_000)
  for (const tell of ticking) tell()
  timer = next()
}
/** For a component that draws timeAgo(): drawn again each minute. */
export function useMinute(): number {
  return useSyncExternalStore((tell) => {
    ticking.add(tell)
    if (!timer) timer = next()
    return () => {
      ticking.delete(tell)
      if (!ticking.size) { clearTimeout(timer); timer = undefined }
    }
  }, () => minute)
}
