import i18n from 'i18next'
import { REPORT_REASON_LABELS, tk } from '@slandr/shared'

/**
 * Words the server keeps as they were written (0.9.20, "Words the server stores in English"): the reason a raid's
 * bans were given (LockdownBanner sends it, and the server stores it as the ban's reason), and a ban from the reports
 * queue ("Reported: Spam", ReportsQueue's). With the English as its catalog key, the stored English is its own code:
 * drawn in the app's language when it's one of these, as written otherwise (a moderator's own reason is their words).
 */
export const RAID_BAN_REASON = tk('Joined in a raid')
const STORED = new Set<string>([RAID_BAN_REASON])

const LABELS = new Set<string>(Object.values(REPORT_REASON_LABELS))

/** A ban's reason as the reader reads it: one of Slandr's own in their language, anyone's own as they wrote it */
export function reasonWords(reason: string) {
  if (STORED.has(reason)) return i18n.t(reason)
  // The reports queue's: "Reported: " and one of the report reasons' labels (those before 0.9.20 too: the same English)
  const reported = reason.match(/^Reported: (.+)$/)
  if (reported && LABELS.has(reported[1])) return i18n.t('Reported: {{reason}}', { reason: i18n.t(reported[1]) })
  return reason
}
