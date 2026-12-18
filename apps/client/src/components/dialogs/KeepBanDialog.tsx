import { useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { BAN_REVIEW_GRACE_DAYS, BAN_REVIEW_MONTHS, type BanReview } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { shortDateYear } from '../../lib/clock'
import { reasonWords } from '../../lib/storedWords'
import { Modal, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Textarea } from '../ui/Textarea'

/**
 * The yearly review of a ban for good (0.9.21, board 21.2): where a ban stands, in the words its row says, for a
 * server's Bans page and Instance admin → Reports → Flagged.
 */

const DAY = 86_400_000
/** Whether it's up for review now. */
export const dueNow = (r: BanReview) => !!r.reviewDueAt && Date.parse(r.reviewDueAt) <= Date.now()
/** The day what it keeps goes, unreviewed (30 days after it was due). */
export const lapsesAt = (r: BanReview) => new Date(Date.parse(r.reviewDueAt!) + BAN_REVIEW_GRACE_DAYS * DAY)
/** A week or less left: the row turns red and says what that day does. */
export const late = (r: BanReview) => dueNow(r) && lapsesAt(r).getTime() - Date.now() <= 7 * DAY

/** The chip of a ban up for review: "Up for review", or, late, "6 days left to review" (red). */
export function reviewChip(r: BanReview): { words: string; late: boolean } {
  const t = i18n.getFixedT(null, 'admin')
  if (!late(r)) return { words: t('Up for review'), late: false }
  const days = Math.max(0, Math.ceil((lapsesAt(r).getTime() - Date.now()) / DAY))
  return { words: days <= 0 ? t('Review today') : t('{{count}} days left to review', { count: days, defaultValue_one: '{{count}} day left to review' }), late: true }
}

/** The line under a ban's chip: when it's due and by when, when it's next reviewed, or that it stays until lifted. */
export function reviewLine(r: BanReview): string {
  const t = i18n.getFixedT(null, 'admin')
  if (dueNow(r)) {
    return late(r)
      ? t('Due {{due}}. On {{date}} what it keeps is deleted.', { due: shortDateYear(r.reviewDueAt!), date: shortDateYear(lapsesAt(r)) })
      : r.keptAt
        ? t('Due {{due}}, a year after it was last kept. Review by {{date}}.', { due: shortDateYear(r.reviewDueAt!), date: shortDateYear(lapsesAt(r)) })
        : t('Due {{due}}, a year after it was made. Review by {{date}}.', { due: shortDateYear(r.reviewDueAt!), date: shortDateYear(lapsesAt(r)) })
  }
  return r.reviewDueAt ? t('Next review {{date}}', { date: shortDateYear(r.reviewDueAt) }) : t('Until someone lifts it')
}

/** What a late row says that day does: a living account's ban keeps standing without its signals; a deleted one's goes. */
export function lateNote(r: BanReview, name: string, deleted: boolean) {
  const t = i18n.getFixedT(null, 'admin')
  return deleted
    ? t('Not reviewed by {{date}}: {{name}}’s account is deleted, so the ban goes entirely, the name with it.', { date: shortDateYear(lapsesAt(r)), name })
    : t('Not reviewed by {{date}}: {{name}} stays banned, but the email, sign-in accounts and devices the ban keeps are deleted, so a new account of theirs is no longer noticed when it joins.', { date: shortDateYear(lapsesAt(r)), name })
}

/** The line a kept ban, or one whose signals went unreviewed, carries under its reason. */
export function keptLine(r: BanReview): string | null {
  const t = i18n.getFixedT(null, 'admin')
  if (r.signalsDroppedAt) return t('Not reviewed: what it kept to spot a new account of theirs was deleted on {{date}}. The ban itself stays.', { date: shortDateYear(r.signalsDroppedAt) })
  if (r.keptAt && r.keptReason) {
    return r.keptBy
      ? t('Kept {{date}} by {{name}}: “{{reason}}”', { date: shortDateYear(r.keptAt), name: r.keptBy.name, reason: reasonWords(r.keptReason) })
      : t('Kept {{date}}: “{{reason}}”', { date: shortDateYear(r.keptAt), reason: reasonWords(r.keptReason) })
  }
  return null
}

const MAX = 300

/**
 * Keep…: why the ban stays (required, up to 300 characters), written with your name beside the ban; it comes up for
 * review again in twelve months. The person banned isn't told. `url` is the keep route (a server's, a deleted
 * account's, the instance's).
 */
export function KeepBanDialog({ name, lead, url, onClose }: { name: string; lead: string; url: string; onClose: (kept: { reviewDueAt: string; undo?: string } | null) => void }) {
  const { t } = useTranslation()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const next = new Date()
  next.setMonth(next.getMonth() + BAN_REVIEW_MONTHS)
  const keep = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onClose(await api.post<{ reviewDueAt: string; undo?: string }>(url, { reason: reason.trim() }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not keep the ban.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={t('Keep {{name}}’s ban?', { name })} onClose={() => onClose(null)} width={540}>
      <form onSubmit={keep}>
        <p className="text-[15px] text-muted">{lead} {t('Kept, it comes up for review again on {{date}}.', { date: shortDateYear(next) })}</p>
        <label htmlFor="keep-reason" className={`${labelClass} mt-4 flex justify-between`}>
          <span>{t('Why it stays')}</span>
          <span className="font-normal tabular-nums">{t('{{used}} of {{max}}', { used: reason.length, max: MAX })}</span>
        </label>
        <Textarea id="keep-reason" rows={3} maxLength={MAX} value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
        <p className="mt-1.5 text-[13px] text-muted">{t('Written down with your name, beside the ban. {{name}} isn’t told.', { name })}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={() => onClose(null)}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || !reason.trim()}>{t('Keep the ban')}</button>
        </div>
      </form>
    </Modal>
  )
}
