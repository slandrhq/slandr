import { useTranslation } from 'react-i18next'
import { dayName } from '../../lib/clock'

/**
 * Where a new day starts in a list of messages (0.9.15): a thin rule with the day's name in the middle, in the
 * "New" line's type but quiet (the line's color, the muted words). Days are the reader's, in their time zone
 * (lib/clock); the list draws itself again at midnight, so "Today" becomes "Yesterday" while it stays open.
 * It's never animated: it comes and goes with the rows it stands between.
 */
export function DayDivider({ when, className = 'px-3 pb-1 pt-3' }: { when: string; className?: string }) {
  // Today and Yesterday are words (lib/clock's dayWordsOf): drawn again when the language changes
  useTranslation()
  const day = dayName(when)
  return (
    <div role="separator" aria-label={day} data-day className={`chat-shows flex items-center gap-2.5 ${className}`}>
      <span className="h-px flex-1 bg-line" />
      <span className="whitespace-nowrap text-[11px] font-bold uppercase tracking-[.06em] text-muted">{day}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}
