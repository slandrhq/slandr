import i18n from 'i18next'
import { MUTED_FOREVER, tk } from '@slandr/shared'
import { clockTime, weekdayShort } from './clock'

// Muting a channel or a server (0.7.5): for a while, or until you turn it back on. (Each label marked for the catalog,
// and translated where the menus draw it: t(m.label).)
export const MUTE_FOR = [
  { label: tk('For 15 minutes'), ms: 15 * 60_000 },
  { label: tk('For 1 hour'), ms: 3_600_000 },
  { label: tk('For 8 hours'), ms: 8 * 3_600_000 },
  { label: tk('For 24 hours'), ms: 24 * 3_600_000 },
  { label: tk('Until I turn it back on'), ms: null },
] as const

export const muteUntil = (ms: number | null) => (ms === null ? MUTED_FOREVER : new Date(Date.now() + ms).toISOString())

/** "Muted until 6:00 PM", "…until Fri 9:00 AM", or "…until you turn it back on". */
export function mutedLabel(until: string) {
  const d = new Date(until)
  if (d.getUTCFullYear() >= 9999) return i18n.t('Muted until you turn it back on')
  // (the time, or the day and the time: lib/clock's words, a value in the sentence)
  return i18n.t('Muted until {{time}}', { time: mutedUntilShort(until) })
}

/** The time alone, for a menu's hint beside Unmute: "6:00 PM", "Fri 9:00 AM", or "you turn it back on". */
export function mutedUntilShort(until: string) {
  const d = new Date(until)
  if (d.getUTCFullYear() >= 9999) return i18n.t('you turn it back on')
  const time = clockTime(d)
  return d.toDateString() === new Date().toDateString() ? time : `${weekdayShort(d)} ${time}`
}
