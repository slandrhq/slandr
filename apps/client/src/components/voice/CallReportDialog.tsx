import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { CALL_REPORT_DAYS, CALL_REPORT_WORDS_MAX, type CallDiagnostic } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { gatherDiagnostic, useCallReport } from '../../lib/callDiagnostic'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { Modal, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Textarea } from '../ui/Textarea'
import { CallDiagnosticList } from './CallDiagnosticList'
import { formatNumber } from '../../lib/clock'

/**
 * Report a call problem (0.9.16): what this device kept of the call, shown
 * as it will be sent ("This is what will be sent"), and the person's own
 * words, to the instance's Admins (Instance admin → Call reports). Gathered
 * once, as the dialog opens: what's shown is exactly what's sent. Opened from
 * the call's menu, or for five minutes after leaving one.
 */
function CallReportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const [report, setReport] = useState<{ channelId: string; serverId: string | null; diagnostic: CallDiagnostic } | null | undefined>(undefined)
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  useEffect(() => { void gatherDiagnostic().then(setReport, () => setReport(null)) }, [])
  const where = useServerStore((s) => {
    // A call in a DM or a group (0.9.18) isn't named to the Admins: who talks with whom is nobody's business
    if (!report?.serverId) return null
    const channel = s.channels[report.serverId]?.find((c) => c.id === report.channelId)
    const server = s.servers.find((x) => x.id === report.serverId)
    return channel ? (server ? t('{{channel}} in {{server}}', { channel: channel.name, server: server.name }) : channel.name) : null
  })

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!report) return
    setBusy(true)
    setError('')
    try {
      await api.post('/api/voice/reports', { channelId: report.channelId, diagnostic: report.diagnostic, words: words.trim() || undefined })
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
          {t('{{instance}}’s Admins can see what happened to your call. If it keeps happening, sending another report next time helps them find the pattern.', { instance: instanceName })}
        </p>
        <div className="mt-6 flex justify-end"><button type="button" onClick={onClose} className={primaryButton}>{t('Done')}</button></div>
      </Modal>
    )
  }

  if (report === null) {
    return (
      <Modal title={t('Report a call problem')} onClose={onClose}>
        <p className="text-sm leading-normal text-muted">{t('There’s no call to report from this device. A call can be reported while it’s on, and for five minutes after you leave it.')}</p>
        <div className="mt-6 flex justify-end"><button type="button" onClick={onClose} className={primaryButton}>{t('Close')}</button></div>
      </Modal>
    )
  }

  return (
    <Modal title={t('Report a call problem')} onClose={onClose} width={600}>
      <form onSubmit={send}>
        <p className="mb-4 text-sm leading-normal text-muted">
          {t('Tell {{instance}}’s Admins what went wrong. Your device sends what it measured of the call with it, so they can see why.', { instance: instanceName })}
        </p>
        <label htmlFor="call-report-words" className={labelClass}>{t('What happened? (optional)')}</label>
        <Textarea id="call-report-words" rows={3} maxLength={CALL_REPORT_WORDS_MAX} value={words} onChange={(e) => setWords(e.target.value)}
          placeholder={t('For example: everyone sounded robotic for a minute, then I was dropped.')} />
        <p className="mt-1 text-right text-xs text-muted" aria-live="off">{words.length} / {formatNumber(CALL_REPORT_WORDS_MAX)}</p>
        <h3 className="mb-2.5 mt-3 text-[15px] font-semibold">{t('This is what will be sent')}</h3>
        <div className="rounded-12 border border-line bg-surface px-4 py-3.5">
          {report ? <CallDiagnosticList d={report.diagnostic} where={where} /> : <p className="text-sm text-muted">{t('Gathering…')}</p>}
        </div>
        <p className="mt-3 text-[13px] leading-normal text-muted">
          {/* (a count: English says "days" for any number, a language its own forms) */}
          <Trans t={t} count={CALL_REPORT_DAYS}>No sound or video is sent, and nobody else’s name: the others in the call are a number. Your name goes with it. It’s kept for {{ count: CALL_REPORT_DAYS }} days, and it’s in <Link to="/settings/privacy" onClick={onClose} className="font-semibold text-accent">your data</Link> when you download it.</Trans>
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={!report || busy} className={primaryButton}>{busy ? t('Sending…') : t('Send to the Admins')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** The dialog, wherever it was asked for (the call's menu, the channel's page after a call): drawn once, over the app. */
export function CallReportHost() {
  const open = useCallReport((s) => s.open)
  const hide = useCallReport((s) => s.hide)
  return open ? <CallReportDialog onClose={hide} /> : null
}
