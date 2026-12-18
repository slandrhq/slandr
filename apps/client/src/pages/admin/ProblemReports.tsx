import { useEffect, useId, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { PROBLEM_REPORT_DAYS, SLANDR_ISSUES_REPOSITORY, problemIssueUrl, problemPageName, type ProblemReportView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { ProblemDetailsList } from '../../components/ProblemDetailsList'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { reachText } from '../../components/ui/Modal'
import { inBackground } from '../../lib/api'
import { shortDateTime } from '../../lib/clock'
import { useProblemReportsStore } from '../../stores/problemReportsStore'
import { useInstanceStore } from '../../stores/instanceStore'

/**
 * Where Send to Slandr's developers opens its issue: SLANDR_ISSUES_REPOSITORY (the button hidden when it's empty).
 * In development a test can name one ("owner/name") in this browser's storage, under
 * slandr:test:issues-repo, to see the link built; a built app never reads it.
 */
function issuesRepository() {
  if (import.meta.env.DEV) {
    try { const named = window.localStorage.getItem('slandr:test:issues-repo'); if (named) return named } catch { /* no storage: the constant */ }
  }
  return SLANDR_ISSUES_REPOSITORY
}

/** One report: their words, who and where, the rest under Details; Delete; and, when a repository is named, Send to Slandr's developers. */
function Report({ r, isNew, repository, onDelete }: { r: ProblemReportView; isNew: boolean; repository: string; onDelete: () => void }) {
  const { t } = useTranslation('admin')
  const [open, setOpen] = useState(false)
  const id = useId()
  const issue = problemIssueUrl(r, repository)
  return (
    <li className="rounded-14 border border-line bg-surface px-4 py-3.5 md:px-5">
      <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
        <span className="min-w-0 break-words font-semibold text-ink">{r.from.name}</span>
        {isNew && <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent-ink">{t('New')}</span>}
        <span className="min-w-0 break-words"><Trans t={t}>· {{ page: problemPageName(r.details.page) }} page · {{ client: r.details.client || t('an unknown app') }} · <time dateTime={r.createdAt}>{{ when: shortDateTime(r.createdAt) }}</time></Trans></span>
      </p>
      <blockquote className="mt-2 whitespace-pre-wrap break-words rounded-r-10 border-l-[3px] border-edge bg-sidebar px-3 py-2 text-sm leading-normal text-ink">{r.words}</blockquote>
      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={`${reachText} h-9 text-sm font-semibold text-accent`}>
          {open ? t('Hide details') : t('Details')}
        </button>
        {issue && (
          <a href={issue} target="_blank" rel="noopener noreferrer" className={`${reachText} h-9 text-sm font-semibold text-accent no-underline`}
            title={t('Opens a new issue on GitHub with the technical details and the actions only, never their words or name')}>
            {t('Send to Slandr’s developers')}
          </a>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onDelete} className={`${reachText} h-9 text-sm font-semibold text-danger`}>{t('Delete')}</button>
      </div>
      {open && <div id={id} className="mt-2 border-t border-line pt-3"><ProblemDetailsList details={r.details} trail={r.trail} reader="admin" /></div>}
    </li>
  )
}

/**
 * /admin/problem-reports (0.9.19, part eleven, Report a problem): what people reported from anywhere in the app,
 * newest first, their words with the details and actions their device sent under Details. A sibling of Call reports
 * (its own page: a call report is a call's measurements, this is anything, and each has its own count). Opening the
 * page reads what it shows; kept 30 days; deleting one is in the audit log. Send to Slandr's developers opens a
 * prefilled issue in this browser, nothing sent from the server. Manage access.
 */
export default function AdminProblemReports() {
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const reports = useProblemReportsStore((s) => s.reports)
  const [failed, setFailed] = useState(false)
  const [deleting, setDeleting] = useState<ProblemReportView | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const [repository] = useState(issuesRepository)
  useEffect(() => { useProblemReportsStore.getState().load().catch(() => setFailed(true)) }, [])
  useEffect(() => {
    if (!reports) return
    const unread = reports.filter((r) => !r.readAt)
    if (!unread.length) return
    setFresh((was) => new Set([...was, ...unread.map((r) => r.id)]))
    inBackground(useProblemReportsStore.getState().markRead(unread[0].createdAt))
  }, [reports])

  return (
    <AdminLayout title={t('Problem reports')} subtitle={t('Problems people on {{instance}} reported from the app, with what their device sent.', { instance: name })} wide
      count={reports?.length ?? null} noun={(count) => t('{{count, number}} reports', { count, defaultValue_one: '{{count, number}} report' })}>
      {failed && !reports && <p role="alert" className="text-sm text-danger">{t('Problem reports didn’t load. Reload the page to try again.')}</p>}
      {reports && reports.length === 0 && (
        <EmptyState title={t('No problems reported')}>
          {t('Anyone can choose Report a problem in their account menu. What they write comes here, with a few details from their device and what they did just before.')}
        </EmptyState>
      )}
      {reports && reports.length > 0 && (
        <ul aria-label={t('Problem reports')} className="space-y-3">
          {reports.map((r) => <Report key={r.id} r={r} isNew={fresh.has(r.id)} repository={repository} onDelete={() => setDeleting(r)} />)}
        </ul>
      )}
      <p className="mt-6 max-w-[640px] text-[13px] leading-normal text-muted">
        {repository
          ? t('A report carries no screenshot, nothing anyone wrote in a message and no names or ids: pages are named by their kind. Each is kept for {{count}} days. Their sender finds theirs in their data download. Send to Slandr’s developers opens an issue on GitHub in your browser with the technical details and the actions only; add what went wrong in your own words there.', { count: PROBLEM_REPORT_DAYS })
          : t('A report carries no screenshot, nothing anyone wrote in a message and no names or ids: pages are named by their kind. Each is kept for {{count}} days. Their sender finds theirs in their data download.', { count: PROBLEM_REPORT_DAYS })}
      </p>
      {deleting && (
        <ConfirmDialog title={t('Delete this problem report?')} danger action={t('Delete')}
          body={t('{{name}}’s report from {{when}} is deleted for every Admin. It’s noted in the audit log.', { name: deleting.from.name, when: shortDateTime(deleting.createdAt) })}
          run={() => useProblemReportsStore.getState().remove(deleting.id)} onClose={() => setDeleting(null)} />
      )}
    </AdminLayout>
  )
}
