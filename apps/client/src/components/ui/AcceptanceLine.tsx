import { useTranslation } from 'react-i18next'
import { useInstanceStore } from '../../stores/instanceStore'
import { shape } from '../../lib/clock'

const longDate = shape({ month: 'long', day: 'numeric', year: 'numeric' })
// 0.9.19's release, from when the time an account accepted was kept (migration 0130)
const TIMES_KEPT_FROM = '2026-10-27T00:00:00Z'

/** The front page an account accepted, as the Users page and a member card's Instance section get it (1.0.0). */
export interface Accepted { version: number | null; at: string | null; revision: number | null }

/**
 * One line per account for the Admins (1.0.0): which version of the front page it accepted and when, or that it
 * hasn't accepted the current one; bots and demo accounts have nothing to accept. Nothing while the page is empty.
 */
export function AcceptanceLine({ accepted, bot, demo, createdAt, className = '' }: { accepted?: Accepted; bot?: boolean; demo?: boolean; createdAt?: string; className?: string }) {
  const { t } = useTranslation()
  const about = useInstanceStore((s) => s.info?.about)
  if (!about?.written || !accepted) return null
  const words = bot || demo ? t('Nothing to accept')
    : accepted.version === null || accepted.version < about.version ? t('Hasn’t accepted the current version of the front page')
      : accepted.at ? t('Accepted the front page’s version {{version, number}} on {{date}}', { version: accepted.version, date: longDate(accepted.at) })
        // Before 0.9.19 the version was kept without the time; an account made since with no time was made (or accepted)
        // while the page was empty, so it holds the version without having accepted any text
        : !createdAt || createdAt < TIMES_KEPT_FROM ? t('Accepted the front page’s version {{version, number}} (the date wasn’t kept before {{date}})', { version: accepted.version, date: longDate(TIMES_KEPT_FROM) })
          : t('Holds version {{version, number}} without having accepted it: made while the front page was empty', { version: accepted.version })
  return <p className={`text-[13px] leading-[19px] text-muted ${className}`} data-acceptance>{words}</p>
}
