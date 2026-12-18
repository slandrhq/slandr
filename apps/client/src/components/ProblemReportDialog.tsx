import { useId, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { create } from 'zustand'
import { PROBLEM_REPORT_DAYS, PROBLEM_REPORT_WORDS_MAX, type ProblemDetails, type ProblemTrail } from '@slandr/shared'
import { api, ApiError } from '../lib/api'
import { actionTrail } from '../lib/actionTrail'
import { formatNumber } from '../lib/clock'
import { gatherDetails } from '../lib/problemDetails'
import { useInstanceStore } from '../stores/instanceStore'
import { Modal, labelClass, primaryButton, reachText, secondaryButton } from './ui/Modal'
import { Textarea } from './ui/Textarea'
import { ProblemDetailsList } from './ProblemDetailsList'

/** Report a problem's dialog (0.9.19, part eleven): asked for from the account menu, the phone's sheet, the desktop app's Help menu. */
export const useProblemReport = create<{ open: boolean; show: () => void; hide: () => void }>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}))

/**
 * Report a problem (0.9.19, part eleven), a sibling of Report a call problem: the person's own words to the instance's
 * Admins (Instance admin → Problem reports), with a few technical details and the last things they did, gathered
 * once as the dialog opens, so what "What will be sent" shows (one press to open it) is exactly what's sent and kept.
 */
function ProblemReportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const [report] = useState<{ details: ProblemDetails; trail: ProblemTrail }>(() => ({ details: gatherDetails(useInstanceStore.getState().info?.version), trail: actionTrail() }))
  const [words, setWords] = useState('')
  const [showing, setShowing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const sectionId = useId()

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!words.trim()) return
    setBusy(true)
    setError('')
    try {
      await api.post('/api/problem-reports', { words: words.trim(), details: report.details, trail: report.trail })
      setSent(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t send. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <Modal title={t('Sent to the Admins')} onClose={onClose}>
        <p role="status" className="rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
          {t('Thank you. {{instance}}’s Admins can read what you wrote, with the details that went with it. If it happens again, another report helps them find the pattern.', { instance: instanceName })}
        </p>
        <div className="mt-6 flex justify-end"><button type="button" onClick={onClose} className={primaryButton}>{t('Done')}</button></div>
      </Modal>
    )
  }

  return (
    <Modal title={t('Report a problem')} onClose={onClose} width={600}>
      <form onSubmit={send}>
        <p className="mb-4 text-sm leading-normal text-muted">
          {t('Tell {{instance}}’s Admins what went wrong. A few details from this device go with it, so they can see why.', { instance: instanceName })}
        </p>
        <label htmlFor="problem-report-words" className={labelClass}>{t('What happened?')}</label>
        <Textarea id="problem-report-words" rows={4} maxLength={PROBLEM_REPORT_WORDS_MAX} value={words} onChange={(e) => setWords(e.target.value)} aria-required
          placeholder={t('For example: I pressed Send and my message stayed grey, then the channel list went blank.')} />
        <p className="mt-1 text-right text-xs text-muted" aria-live="off">{words.length} / {formatNumber(PROBLEM_REPORT_WORDS_MAX)}</p>
        <button type="button" aria-expanded={showing} aria-controls={sectionId} onClick={() => setShowing(!showing)}
          className={`${reachText} mt-2 flex h-11 items-center gap-2 text-[15px] font-semibold text-ink`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
            className={`transition-transform ${showing ? 'rotate-90' : ''}`}><path d="M9 6l6 6-6 6" /></svg>
          {t('What will be sent')}
        </button>
        {showing && (
          <div id={sectionId} className="mt-1 rounded-12 border border-line bg-surface px-4 py-3.5">
            <ProblemDetailsList details={report.details} trail={report.trail} />
          </div>
        )}
        <p className="mt-3 text-[13px] leading-normal text-muted">
          {/* (a count: English says "days" for any number, a language its own forms) */}
          <Trans t={t} count={PROBLEM_REPORT_DAYS}>No screenshot, nothing you wrote in a message, and nobody’s names or ids: a page is named by its kind. Your name goes with it. It’s kept for {{ count: PROBLEM_REPORT_DAYS }} days, and it’s in <Link to="/settings/privacy" onClick={onClose} className="font-semibold text-accent">your data</Link> when you download it.</Trans>
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={!words.trim() || busy} className={primaryButton}>{busy ? t('Sending…') : t('Send to the Admins')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** The dialog, wherever it was asked for: drawn once, over the app. */
export function ProblemReportHost() {
  const open = useProblemReport((s) => s.open)
  const hide = useProblemReport((s) => s.hide)
  return open ? <ProblemReportDialog onClose={hide} /> : null
}
