import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CALL_REPORT_DAYS, type CallReportView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { CallDiagnosticList } from '../../components/voice/CallDiagnosticList'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { reachText } from '../../components/ui/Modal'
import { inBackground } from '../../lib/api'
import { shortDateTime } from '../../lib/clock'
import { callNounWords } from '../../lib/callLength'
import { useCallReportsStore } from '../../stores/callReportsStore'
import { useInstanceStore } from '../../stores/instanceStore'

/** One report: its line, who and where, their words; the rest under Details; Delete. */
function Report({ r, isNew, onDelete }: { r: CallReportView; isNew: boolean; onDelete: () => void }) {
  const { t } = useTranslation('admin')
  const [open, setOpen] = useState(false)
  const where = r.where ? t('{{channel}} in {{server}}', { channel: r.where.channelName, server: r.where.serverName }) : null
  const id = useId()
  return (
    <li className="rounded-14 border border-line bg-surface px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
            <span className="min-w-0 break-words">{r.line}</span>
            {isNew && <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent-ink">{t('New')}</span>}
          </p>
          <p className="mt-0.5 break-words text-[13px] text-muted">
            {r.from.name} · {where ?? t('No channel named')} · {callNounWords(r.diagnostic, r.createdAt)} · {r.diagnostic.client} · <time dateTime={r.createdAt}>{shortDateTime(r.createdAt)}</time>
          </p>
        </div>
      </div>
      {r.words && <blockquote className="mt-2.5 whitespace-pre-wrap break-words rounded-r-10 border-l-[3px] border-edge bg-sidebar px-3 py-2 text-sm leading-normal text-ink">{r.words}</blockquote>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={`${reachText} h-9 text-sm font-semibold text-accent`}>
          {open ? t('Hide details') : t('Details')}
        </button>
        <span className="flex-1" />
        <button type="button" onClick={onDelete} className={`${reachText} h-9 text-sm font-semibold text-danger`}>{t('Delete')}</button>
      </div>
      {open && <div id={id} className="mt-2 border-t border-line pt-3"><CallDiagnosticList d={r.diagnostic} where={where} sentAt={r.createdAt} /></div>}
    </li>
  )
}

/**
 * /admin/call-reports (0.9.16, Report a call problem): the diagnostics people
 * sent from their calls, newest first, each in a line of plain words, with
 * their words and the rest under Details. Opening the page reads what it
 * shows (the count beside it and on Home's Instance health goes; "New" stays
 * on them until you leave). Kept 30 days; deleting one is in the audit log.
 * Manage access.
 */
export default function AdminCallReports() {
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const reports = useCallReportsStore((s) => s.reports)
  const [failed, setFailed] = useState(false)
  const [deleting, setDeleting] = useState<CallReportView | null>(null)
  // What was new when the page showed it: marked New while you're here, though it's read now
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => { useCallReportsStore.getState().load().catch(() => setFailed(true)) }, [])
  useEffect(() => {
    if (!reports) return
    const unread = reports.filter((r) => !r.readAt)
    if (!unread.length) return
    setFresh((was) => new Set([...was, ...unread.map((r) => r.id)]))
    inBackground(useCallReportsStore.getState().markRead(unread[0].createdAt))
  }, [reports])

  return (
    <AdminLayout title={t('Call reports')} subtitle={t('Call problems people on {{instance}} reported from their calls, with what their device measured.', { instance: name })} wide
      count={reports?.length ?? null} noun={(count) => t('{{count, number}} reports', { count, defaultValue_one: '{{count, number}} report' })}>
      {failed && !reports && <p role="alert" className="text-sm text-danger">{t('Call reports didn’t load. Reload the page to try again.')}</p>}
      {reports && reports.length === 0 && (
        <EmptyState title={t('No call problems reported')}>
          {t('Someone having trouble in a call can choose Report a call problem in the call’s menu. What their device measured comes here with their words.')}
        </EmptyState>
      )}
      {reports && reports.length > 0 && (
        <ul aria-label={t('Call reports')} className="space-y-3">
          {reports.map((r) => <Report key={r.id} r={r} isNew={fresh.has(r.id)} onDelete={() => setDeleting(r)} />)}
        </ul>
      )}
      <p className="mt-6 max-w-[640px] text-[13px] leading-normal text-muted">
        {t('A report carries no sound or video and nobody else’s names. Each is kept for {{count}} days. Their sender finds theirs in their data download.', { count: CALL_REPORT_DAYS })}
      </p>
      {deleting && (
        <ConfirmDialog title={t('Delete this call report?')} danger action={t('Delete')}
          body={t('{{name}}’s report from {{when}} is deleted for every Admin. It’s noted in the audit log.', { name: deleting.from.name, when: shortDateTime(deleting.createdAt) })}
          run={() => useCallReportsStore.getState().remove(deleting.id)} onClose={() => setDeleting(null)} />
      )}
    </AdminLayout>
  )
}
