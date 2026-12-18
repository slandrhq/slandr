import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Permissions, REPORT_REASON_LABELS, type FrankCheck, type ReportView, type ReportedProfile } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo, useMinute } from '../../lib/time'
import { useSafetyStore } from '../../stores/safetyStore'
import { useCan } from '../../stores/serverStore'
import { BackChevron } from '../ui/BackChevron'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { EmptyState } from '../ui/EmptyState'
import { Avatar } from '../ui/Avatar'
import { TimeoutDialog } from '../dialogs/ReportDialog'
import { BanDialog } from '../dialogs/ModerationDialogs'
import { useWide } from '../../lib/media'
import { andList, labelList, shortDateTime } from '../../lib/clock'

// A reason's label in English, as the catalog knows it (drawn with t()) and as a ban's stored reason says it
const reasonLabel = (r: string) => REPORT_REASON_LABELS[r as keyof typeof REPORT_REASON_LABELS] ?? r
const banReason = (r: string) => `Reported: ${reasonLabel(r)}` // i18n-english: the ban's reason, stored as written (lib/storedWords.ts draws it in the reader's language)
// A report about you (0.9.18) comes without who reported it: its reporters have no id, and are counted instead
const unnamed = (list: { id?: string }[]) => list.length > 0 && list.every((x) => !x.id)
const names = (list: { name: string; id?: string }[], t: TFunction) =>
  unnamed(list) ? (list.length === 1 ? t('Someone') : t('{{count}} people', { count: list.length, defaultValue_one: '{{count}} person' }))
  : list.length === 0 ? t('Automatic') : list.length === 1 ? list[0].name : list.length === 2 ? andList([list[0].name, list[1].name]) : t('{{name}} and {{count}} others', { name: list[0].name, count: list.length - 1 })
const pill = 'inline-flex h-12 w-full items-center justify-center rounded-pill border border-edge px-4 md:h-10 md:w-auto text-sm font-semibold hover:bg-hover disabled:opacity-50'
const dangerPill = 'inline-flex h-12 w-full items-center justify-center rounded-pill border border-danger-line px-4 md:h-10 md:w-auto text-sm font-semibold text-danger-ink hover:bg-danger-soft disabled:opacity-50'
const mainPill = 'inline-flex h-12 w-full items-center justify-center rounded-pill bg-accent px-5 md:h-10 md:w-auto text-sm font-semibold text-on-accent hover:bg-accent-dark'

/**
 * A report queue (4.7, 6.12): open and closed reports, one of them opened
 * where it is with what was reported, who reported it and what can be done.
 * Acting on it closes it as acted on; everyone who reported it hears it was
 * reviewed (never what was done).
 */
/**
 * What the instance found when it checked a reported encrypted message (0.9.18, message franking): the worst of the
 * message and the lines before it. Absent for a report that isn't from an encrypted conversation, or from before then.
 */
function checkedOf(r: ReportView): FrankCheck | undefined {
  const m = r.message
  if (!m?.revealed || !m.checked) return undefined
  if (m.checked === 'mismatch' || m.context?.some((c) => c.checked === 'mismatch')) return 'mismatch'
  return m.checked
}
const TICK = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
const WARN = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4M12 17.5h.01" /></svg>
/** The list's word for it: "Checked", "Can't be checked", "Doesn't match" */
function CheckedMark({ r }: { r: ReportView }) {
  const { t } = useTranslation()
  const c = checkedOf(r)
  if (!c) return null
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[13px] ${c === 'match' ? 'text-ok' : c === 'mismatch' ? 'font-semibold text-danger-ink' : 'text-muted'}`}>
      {c === 'match' ? <>{TICK}{t('Checked')}</> : c === 'mismatch' ? <>{WARN}{t('Doesn’t match')}</> : t('Can’t be checked')}
    </span>
  )
}

/**
 * What checking found (0.9.18, board 18.26): green where the words are what was sent, amber where the message was sent
 * in the format before 0.9.18 (no commitment to check), red where they aren't what was sealed: kept, flagged, and the
 * reporter not told.
 */
function FrankNote({ report }: { report: ReportView }) {
  const { t } = useTranslation()
  const m = report.message
  const c = checkedOf(report)
  if (!m || !c) return null
  // Whose device sealed it: the sender by name, or "the sender" when the report doesn't know them
  const name = report.target?.name
  const lines = m.context ?? []
  if (c === 'match') {
    const all = lines.every((l) => l.checked === 'match')
    return (
      <p role="note" className="mb-3 flex gap-2.5 rounded-12 bg-ok/10 px-4 py-3 text-sm leading-normal text-ink">
        <span className="mt-0.5 shrink-0 text-ok">{TICK}</span>
        <span><strong>{t('Checked: this is what was sent.')}</strong>{' '}
          {[!lines.length
            ? name ? t('The message matches what {{name}}’s device sealed when they sent it.', { name }) : t('The message matches what the sender’s device sealed when they sent it.')
            : all
              ? name ? t('The message and the lines before it match what {{name}}’s and the others’ devices sealed when they sent them.', { name }) : t('The message and the lines before it match what the sender’s and the others’ devices sealed when they sent them.')
              : name ? t('The message matches what {{name}}’s device sealed when they sent it; the lines before it without a tick were sent in the format before Slandr 0.9.18, which has no check.', { name })
                : t('The message matches what the sender’s device sealed when they sent it; the lines before it without a tick were sent in the format before Slandr 0.9.18, which has no check.'),
          t('This instance has read only what the reporter’s device opened for this report.')].join(' ')}</span>
      </p>
    )
  }
  if (c === 'none') {
    return (
      <p role="note" className="mb-3 flex gap-2.5 rounded-12 bg-warn/10 px-4 py-3 text-sm leading-normal text-ink">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-0.5 shrink-0"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5h.01" /></svg>
        <span><strong>{t('Can’t be checked.')}</strong> {t('It was sent on {{date}} in the older encrypted format, from before Slandr 0.9.18, which has no check. The words are as the reporter’s device showed them.', { date: shortDateTime(m.at) })}</span>
      </p>
    )
  }
  const itself = m.checked === 'mismatch'
  return (
    <p role="note" className="mb-3 flex gap-2.5 rounded-12 bg-danger-soft px-4 py-3 text-sm leading-normal text-danger-ink">
      <span className="mt-0.5 shrink-0">{WARN}</span>
      <span><strong>{t('Doesn’t match what was sent.')}</strong>{' '}
        {itself
          ? name ? t('These words aren’t what {{name}}’s device sealed for this message, so the report was changed on its way here. Don’t act on the words alone; the reporter isn’t told.', { name })
            : t('These words aren’t what the sender’s device sealed for this message, so the report was changed on its way here. Don’t act on the words alone; the reporter isn’t told.')
          : t('A line before it, marked, isn’t what its sender’s device sealed, so the report was changed on its way here. Don’t act on the words alone; the reporter isn’t told.')}</span>
    </p>
  )
}

export function ReportsQueue({ scope, serverId, serverName, held, startHeld = false }: {
  scope: 'server' | 'instance'; serverId?: string; serverName?: string
  // A server's held messages (0.9.12) and members (0.9.18, part four), or the instance's flagged accounts (`label`
  // Flagged): a tab between Open and Closed, with how many wait. `startHeld`: open on it
  held?: { count: number; content: ReactNode; label?: string }
  startHeld?: boolean
}) {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [status, setStatus] = useState<'open' | 'held' | 'closed'>(startHeld && held ? 'held' : 'open')
  const [list, setList] = useState<ReportView[] | null>(null)
  const [openCount, setOpenCount] = useState(0)
  const [closedCount, setClosedCount] = useState<number | null>(null)
  // The open report's id. '': closed by hand, so none is open until one is pressed or the list changes under it.
  const [picked, setPicked] = useState<string | null>(null)
  // The report just handled. It keeps its place, shut, with what was done and two ways on: Next opens the one after
  // it, Finished leaves the list as it is. Nothing opens by itself (0.9.13).
  const [done, setDone] = useState<{ report: ReportView; at: number; outcome: 'acted' | 'dismissed' | 'elsewhere' } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<'timeout' | 'kick' | 'ban' | null>(null)
  // Narrower screens show the list or one report (4.6, 4.7).
  const wide = useWide()
  const [opened, setOpened] = useState(false)
  const loadOpen = useSafetyStore((s) => s.loadOpenReports)
  const url = scope === 'server' ? `/api/servers/${serverId}/reports` : '/api/instance/reports'
  const where = scope === 'server' ? serverId! : 'instance'
  const changes = useSafetyStore((s) => s.openReports[where])

  const load = useCallback(async () => {
    if (status === 'held') return
    try {
      const res = await api.get<{ reports: ReportView[]; open: number; closed?: number }>(`${url}?status=${status}`)
      setList(res.reports)
      setOpenCount(res.open)
      setClosedCount(res.closed ?? null)
      setPicked((p) => (p === '' || (p && res.reports.some((r) => r.id === p)) ? p : res.reports[0]?.id ?? null))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t load the reports.'))
    }
  }, [url, status]) // eslint-disable-line react-hooks/exhaustive-deps
  // Again whenever the count changes (a new report, or someone else closed one).
  useEffect(() => { void load() }, [load, changes])

  const report = list?.find((r) => r.id === picked) ?? null

  // The keyboard follows the work: onto the handled report's main button, then onto what Next or Finished leaves there
  const uid = useId()
  const doneButton = useRef<HTMLButtonElement>(null)
  const focusNext = useRef<{ id: string; still?: boolean } | null>(null)
  useEffect(() => { if (done) doneButton.current?.focus() }, [done])
  useEffect(() => {
    if (!focusNext.current) return
    document.getElementById(`${uid}-${focusNext.current.id}`)?.focus({ preventScroll: focusNext.current.still })
    focusNext.current = null
  })

  const resolve = async (outcome: 'acted' | 'dismissed') => {
    if (!report) return
    const at = Math.max(0, list?.findIndex((r) => r.id === report.id) ?? 0)
    setBusy(true)
    setError('')
    let closed: 'acted' | 'dismissed' | 'elsewhere' | null = null
    try {
      await api.post(`/api/reports/${report.id}/resolve`, { outcome })
      closed = outcome
    } catch (err) {
      // Someone else closed it first (a 409): it is handled all the same, and says so in its place
      if (err instanceof ApiError && err.status === 409) closed = 'elsewhere'
      else setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(false)
      // Handled: it stays where it was, with Next and Finished (on a phone, on its own page)
      if (closed) { setDone({ report, at, outcome: closed }); setPicked('') }
      await load()
      void loadOpen(where)
      // It didn't close: phones go back to the list, where the reason shows.
      if (!closed && !wide) setOpened(false)
    }
  }

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await run()
      await resolve('acted')
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    }
  }

  const passUp = async () => {
    if (!report) return
    setBusy(true)
    try {
      await api.post(`/api/reports/${report.id}/pass-up`)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(false)
    }
  }

  const sid = report?.serverId ?? serverId
  const inServer = !!report && report.scope === 'server'
  // Only what the server would let them do: a Proctor (no Ban members) sees no Ban…, where it would only be refused
  const canTimeOut = useCan(sid ?? '', Permissions.TIMEOUT_MEMBERS)
  const canKick = useCan(sid ?? '', Permissions.KICK_MEMBERS)
  const canBan = useCan(sid ?? '', Permissions.BAN_MEMBERS)
  const target = report?.target
  // What a report is about, in the words the list and the report both use
  // (a message's `where` is the server's words, "a message in #general", drawn without its "a message ")
  const whereOf = (r: ReportView) => [r.message ? r.message.whereShort ?? r.message.where.replace(/^a message /, '') : r.kind === 'server' ? t('a public server') : t('their profile'), scope === 'instance' && r.serverName].filter(Boolean).join(' · ')
  const reportedBy = report && [
    !report.reporters.length ? t('Caught automatically')
      : !report.aboutYou ? t('Reported by {{people}}', { people: labelList(report.reporters.map((r) => r.name)) })
        : unnamed(report.reporters) && report.reporters.length === 1 ? t('Reported by someone') : t('Reported by {{people}}', { people: names(report.reporters, t) }),
    timeAgo(report.createdAt),
  ].join(' · ')
  // A reporter's look at the profile that isn't the first one's (0.9.18): they reported it after it changed
  const differs = (a: ReportedProfile, b: ReportedProfile) => a.name !== b.name || (a.bio ?? '') !== (b.bio ?? '') || a.image !== b.image
  // The chosen report: what was reported, what its reporters added, and what can be done. Drawn where its row is
  // from 1024 px, and as a page of its own below that.
  const detail = report && (
    <>
      {report.aboutYou && (
        <p role="note" className="mb-3 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
          {scope === 'server'
            ? t('This report is about you. Nobody else here can handle it, so it shows to you, without who reported it or what they said.')
            : t('This report is about you. Nobody else on this instance can handle it, so it shows to you, without who reported it or what they said.')}
        </p>
      )}
      {report.aboutHandler && (
        <p role="note" className="mb-3 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
          {scope === 'server' ? t('This report is about one of this server’s moderators, who can’t see it.') : t('This report is about an Admin, who can’t see it.')}
        </p>
      )}
      {report.message ? (
        <>
        <blockquote className="mb-3 rounded-12 bg-sidebar px-4 py-3 text-[15px] leading-relaxed">
          <span className="block text-[13px] text-muted">
            <strong className="text-ink">{target?.name}</strong> {[report.message.whereShort ?? report.message.where.replace(/^a message /, ''), shortDateTime(report.message.at), target?.joinedAt && t('joined {{when}}', { when: timeAgo(target.joinedAt) })].filter(Boolean).join(' · ')}
          </span>
          {!!report.message.context?.length && (
            <span className="my-1.5 block border-l-2 border-line pl-3 text-sm text-ink-soft">
              <span className="block text-[13px] text-muted">{t('Just before it')}</span>
              {report.message.context.map((c, i) => (
                <span key={i} className="block whitespace-pre-wrap break-words">
                  {/* Each line checked on its own (0.9.18): a tick where it's what was sent, a mark where it isn't */}
                  {c.checked === 'match' && <span className="mr-1 inline-flex text-ok" role="img" aria-label={t('Checked')}>{TICK}</span>}
                  {c.checked === 'mismatch' && <span className="mr-1 inline-flex text-danger-ink" role="img" aria-label={t('Doesn’t match')}>{WARN}</span>}
                  <strong className="font-semibold">{c.authorName}:</strong> {c.content}
                </span>
              ))}
            </span>
          )}
          <span className="whitespace-pre-wrap break-words">{report.message.content}</span>
          {report.message.revealed && !report.message.checked && <span className="mt-1.5 block text-[13px] text-muted">{t('From an encrypted conversation: the words are as the reporter’s device showed them, and weren’t checked against what was sent.')}</span>}
          {report.message.id && !report.message.stillThere && report.kind === 'message' && <span className="mt-1 block text-[13px] italic text-muted">{t('It’s been deleted since.')}</span>}
        </blockquote>
        <FrankNote report={report} />
        </>
      ) : report.profile ? (
        // A person (0.9.18): their profile as it was when first reported, which they may have changed since
        <div className="mb-3 rounded-12 bg-sidebar px-4 py-3 text-[15px] leading-relaxed">
          <ProfileShot id={target?.id ?? null} profile={report.profile} label={t('Their profile when it was reported')} />
          {/* A later reporter who saw it changed: what they saw */}
          {report.reporters.filter((r) => r.profile && differs(r.profile, report.profile!)).map((r, i) => (
            <div key={r.id || `someone-${i}`} className="mt-3 border-t border-edge pt-3">
              <ProfileShot id={target?.id ?? null} profile={r.profile!} label={t('Changed since: as {{name}} saw it', { name: r.name })} />
            </div>
          ))}
          {target?.name && target.name !== report.profile.name && <span className="mt-1.5 block text-[13px] text-muted">{t('Now named {{name}}.', { name: target.name })}</span>}
        </div>
      ) : (
        <p className="mb-3 rounded-12 bg-sidebar px-4 py-3 text-[15px]"><Trans t={t}><strong>{{ name: target?.name ?? '' }}</strong>, the person</Trans></p>
      )}
      {report.reporters.map((r, k) => r.notes
        // A person's report (0.9.18): each note a reporter added, with when (they may have reported it again)
        ? r.notes.map((n, i) => (
            <p key={`${r.id || `someone-${k}`}-${i}`} className="mb-2 text-sm leading-normal">{r.notes!.length > 1
              ? <Trans t={t}><span className="font-semibold">{{ name: r.name }} added</span><span className="text-muted"> · {{ date: shortDateTime(n.at) }}</span><span className="font-semibold">:</span></Trans>
              : <Trans t={t}><span className="font-semibold">{{ name: r.name }} added:</span></Trans>} “{n.text}”</p>
          ))
        : r.details && <p key={r.id || `someone-${k}`} className="mb-2 text-sm leading-normal"><Trans t={t}><span className="font-semibold">{{ name: r.name }} added:</span></Trans> “{r.details}”</p>)}
      {inServer && report.message?.stillThere && report.message.channelId && sid && (
        <p className="mb-3 text-sm"><Link to={`/channels/${sid}/${report.message.channelId}`} className="font-semibold text-accent">{t('Open in {{channel}}', { channel: `#${report.message.channelName}` })}</Link></p>
      )}
      {report.status === 'open' ? (
        <>
          <div className="mb-2 mt-4 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Act on it')}</div>
          <div className="mb-4 flex flex-col gap-2 md:flex-row md:flex-wrap">
            {inServer && report.message?.stillThere && report.message.channelId && sid && (
              <button disabled={busy} className={pill} onClick={() => void act(() => api.delete(`/api/servers/${sid}/channels/${report.message!.channelId}/messages/${report.message!.id}`))}>{t('Delete message')}</button>
            )}
            {inServer && target?.id && canTimeOut && <button disabled={busy} className={pill} onClick={() => setDialog('timeout')}>{t('Time out…')}</button>}
            {inServer && target?.id && canKick && <button disabled={busy} className={dangerPill} onClick={() => setDialog('kick')}>{t('Remove…')}</button>}
            {inServer && target?.id && canBan && <button disabled={busy} className={dangerPill} onClick={() => setDialog('ban')}>{t('Ban…')}</button>}
            {scope === 'instance' && target?.id && (
              <Link to={`/admin/users?q=${encodeURIComponent(target.name)}`} className={pill}>{t('Open in Users')}</Link>
            )}
            {scope === 'instance' && <button disabled={busy} className={pill} onClick={() => void resolve('acted')}>{t('Mark as handled')}</button>}
          </div>
          {/* A line inside a card is the edge colour: in Dark the line colour is the card's own */}
          <div className="flex flex-col gap-2 border-t border-edge pt-4 md:flex-row md:flex-wrap">
            <button disabled={busy} className={pill} onClick={() => void resolve('dismissed')}>{t('Dismiss: no action needed')}</button>
            {scope === 'server' && !report.passedUp && <button disabled={busy} className={pill} onClick={() => void passUp()}>{t('Pass to the instance’s Admins')}</button>}
          </div>
          <p className="mt-3 text-[13px] leading-normal text-muted">
            {[
              !report.reporters.length ? t('Acting closes the report. It was caught automatically, so nobody is told.')
                : unnamed(report.reporters) && report.reporters.length === 1 ? t('Acting closes the report. The person who reported it is told it was reviewed, not what was done.')
                  : t('Acting closes the report. {{people}} are told it was reviewed, not what was done.', { people: names(report.reporters, t), count: report.reporters.length, defaultValue_one: 'Acting closes the report. {{people}} is told it was reviewed, not what was done.' }),
              target?.name ? t('{{name}} never sees who reported them.', { name: target.name }) : t('They never see who reported them.'),
              t('It’s all in the audit log.'),
            ].join(' ')}
          </p>
        </>
      ) : (
        <p className="mt-4 text-sm text-muted">{report.handledAt
          ? report.outcome === 'acted' ? t('Closed {{when}}: action was taken.', { when: timeAgo(report.handledAt) }) : t('Closed {{when}}: no action needed.', { when: timeAgo(report.handledAt) })
          : report.outcome === 'acted' ? t('Closed: action was taken.') : t('Closed: no action needed.')}</p>
      )}
    </>
  )

  // The list without the report just handled, and where that one is drawn in it
  const rest = done ? (list ?? []).filter((r) => r.id !== done.report.id) : list ?? []
  const doneAt = done ? Math.min(done.at, rest.length) : -1
  // What Next opens: the report that followed it; from the foot of the list, the first of those left
  const next = done ? rest[doneAt] ?? rest[0] ?? null : null
  const goNext = () => {
    if (!next) return
    setDone(null)
    setPicked(next.id)
    // A phone's page for one report takes the focus without the page moving under it
    focusNext.current = wide ? { id: next.id } : { id: 'report', still: true }
  }
  // Finished, and a phone's "All reports": back in the list, on the row that is there now
  const finish = () => {
    const stays = done ? rest[doneAt] ?? rest[rest.length - 1] : report
    setDone(null)
    setOpened(false)
    focusNext.current = { id: stays ? stays.id : 'tab' }
  }
  // What was done, in words, then the two buttons. Next is the main one while a report is left; after the last one
  // Finished stands alone. The words are the main button's description, so a screen reader says them as the focus lands.
  const doneBody = done && (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
      <p id={`${uid}-done`} className="min-w-0 flex-1 text-sm leading-normal text-muted">
        <strong className="font-semibold text-ink">{done.outcome === 'elsewhere' ? t('Someone else closed this one first.') : done.outcome === 'acted' ? t('Closed: action was taken.') : t('Closed: no action needed.')}</strong>
        {` ${[
          done.outcome !== 'elsewhere' && !!done.report.reporters.length && (unnamed(done.report.reporters) && done.report.reporters.length === 1
            ? t('Someone was told it was reviewed.')
            : t('{{people}} were told it was reviewed.', { people: names(done.report.reporters, t), count: done.report.reporters.length, defaultValue_one: '{{people}} was told it was reviewed.' })),
          rest.length ? t('{{count}} still open.', { count: rest.length }) : t('That was the last open report.'),
        ].filter(Boolean).join(' ')}`}
      </p>
      <div className="flex shrink-0 flex-col-reverse gap-2 md:flex-row">
        {next && <button className={pill} onClick={finish}>{t('Finished')}</button>}
        <button ref={doneButton} aria-describedby={`${uid}-done`} className={mainPill} onClick={next ? goNext : finish}>{next ? t('Next') : t('Finished')}</button>
      </div>
    </div>
  )
  // From 1024 px it is a row in the list, where the report was
  const doneRow = done && (
    <li key="done" className="-mx-4 my-2.5 rounded-14 border border-edge bg-surface px-4 py-[13px]">
      <div className="mb-2.5 flex items-center gap-2.5 text-[15px]">
        <span className="inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-pill bg-danger/[.13] px-[9px] text-xs font-bold text-danger-ink">{t(reasonLabel(done.report.reason))}</span>
        <span className="min-w-0 flex-1"><strong className="font-semibold">{done.report.target?.name ?? t('Someone')}</strong> <span className="text-muted">{whereOf(done.report)}</span></span>
      </div>
      {doneBody}
    </li>
  )

  return (
    <>
      <div role="tablist" className={`mb-4 flex gap-2 ${!wide && opened && (report || done) ? 'hidden' : ''}`}>
        {(held ? ['open', 'held', 'closed'] as const : ['open', 'closed'] as const).map((s) => (
          <button key={s} id={status === s ? `${uid}-tab` : undefined} role="tab" aria-selected={status === s} onClick={() => { if (s !== status) { setStatus(s); setOpened(false); setPicked(null); setDone(null) } }}
            className={`flex h-11 items-center gap-2 rounded-pill border px-4 text-sm md:h-10 ${status === s ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
            {s === 'open' ? t('Open', { context: 'state' }) : s === 'held' ? held?.label ?? t('Held') : t('Closed')}{(s !== 'closed' || closedCount !== null) && <span className="font-medium text-muted">{s === 'open' ? openCount : s === 'held' ? held?.count ?? 0 : closedCount}</span>}
          </button>
        ))}
      </div>
      {/* Kept mounted while another tab shows, so its count stays true */}
      {held && <div hidden={status !== 'held'}>{held.content}</div>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!wide && opened && (report || done) && (
        <button onClick={finish} className="-ml-1 mb-4 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 text-sm font-semibold text-ink hover:bg-hover md:h-10">
          <BackChevron />
          {t('All reports')}
        </button>
      )}
      {status !== 'held' && list?.length === 0 && !done && (status === 'open'
        ? <EmptyState title={t('Nothing to look at')}>{t('Reports and what the filters catch show up here.')}</EmptyState>
        : <EmptyState title={t('No closed reports yet')}>{t('A report moves here once someone has acted on it or dismissed it.')}</EmptyState>)}
      {/* From 1024 px: a row for each report, the width of the page; the chosen one opens where it is (0.9.13) */}
      {status !== 'held' && (!!rest.length || !!done) && wide && (
        <ul aria-label={status === 'open' ? t('Open reports') : t('Closed reports')}>
          {rest.map((r, i) => {
            const open = r.id === picked
            const first = r.message?.content ?? r.reporters[0]?.details ?? ''
            return (
              <Fragment key={r.id}>
              {i === doneAt && doneRow}
              {/* A hairline under each row, in from its ends; none beside the open one or the one just handled, which have their own edge */}
              <li className={`relative -mx-4 rounded-14 border ${open ? 'my-2.5 border-accent bg-surface' : 'border-transparent'} ${open || rest[i + 1]?.id === picked || i + 1 === doneAt ? '' : "after:absolute after:inset-x-4 after:-bottom-px after:h-px after:bg-line after:content-['']"}`}>
                <button id={`${uid}-${r.id}`} onClick={() => { setDone(null); setPicked(open ? '' : r.id) }} aria-expanded={open} className={`block w-full rounded-13 px-4 py-[13px] text-left ${open ? '' : 'row-bar hover:bg-hover'}`}>
                  <span className="flex items-center gap-2.5 text-[15px]">
                    <span className="inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-pill bg-danger/[.13] px-[9px] text-xs font-bold text-danger-ink">{t(reasonLabel(r.reason))}</span>
                    <span className="min-w-0 flex-1"><strong className="font-semibold">{r.target?.name ?? t('Someone')}</strong> <span className="text-muted">{whereOf(r)}</span>{checkedOf(r) && <> <CheckedMark r={r} /></>}</span>
                    {open
                      ? <span className="min-w-0 max-w-[55%] text-right text-[13px] text-muted">{reportedBy}</span>
                      : <span className="shrink-0 whitespace-nowrap text-[13px] text-muted">{[names(r.reporters, t), timeAgo(r.createdAt), r.passedUp && t('with the Admins')].filter(Boolean).join(' · ')}</span>}
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 text-muted ${open ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
                  </span>
                  {!open && first && <span className="mt-1.5 block truncate text-sm leading-[1.45] text-ink-soft">{first}</span>}
                </button>
                {open && <section aria-label={t('The report')} className="px-4 pb-4">{detail}</section>}
              </li>
              </Fragment>
            )
          })}
          {doneAt === rest.length && doneRow}
        </ul>
      )}
      {/* Narrower: the list, or one report on a page of its own (4.6, 4.7) */}
      {status !== 'held' && (!!rest.length || !!done) && !wide && (
        <>
          <ul className={`space-y-2 ${opened ? 'hidden' : ''}`}>
            {rest.map((r) => (
              <li key={r.id}>
                <button id={`${uid}-${r.id}`} onClick={() => { setDone(null); setPicked(r.id); setOpened(true) }} className="glow block w-full rounded-14 border border-line bg-surface px-4 py-3 text-left hover:bg-hover">
                  <span className="mb-1.5 flex flex-wrap items-center gap-2">
                    <span className="rounded-pill bg-danger-soft px-2 py-0.5 text-xs font-bold text-danger-ink">{t(reasonLabel(r.reason))}</span>
                    <span className="text-[13px] text-muted">{names(r.reporters, t)} · {timeAgo(r.createdAt)}</span>
                    {r.passedUp && <span className="text-xs font-semibold text-muted">· {t('with the Admins')}</span>}
                    <CheckedMark r={r} />
                  </span>
                  <span className="line-clamp-2 block text-sm leading-normal">
                    <strong>{r.target?.name ?? t('Someone')}</strong>{' '}
                    <span className="text-muted">{whereOf(r)}</span>
                    <br />{r.message?.content ?? r.reporters[0]?.details ?? ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {report && opened && (
            <section id={`${uid}-report`} tabIndex={-1} aria-label={t('The report')} className="rounded-14 border border-line bg-surface p-5 outline-none">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="rounded-pill bg-danger-soft px-2.5 py-0.5 text-xs font-bold text-danger-ink">{t(reasonLabel(report.reason))}</span>
                <span className="text-[13px] text-muted">{reportedBy}</span>
              </div>
              {detail}
            </section>
          )}
          {done && opened && (
            <section aria-label={t('The report, handled')} className="rounded-14 border border-line bg-surface p-5">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="rounded-pill bg-danger-soft px-2.5 py-0.5 text-xs font-bold text-danger-ink">{t(reasonLabel(done.report.reason))}</span>
                <span className="text-[13px] text-muted"><strong className="font-semibold text-ink">{done.report.target?.name ?? t('Someone')}</strong> {whereOf(done.report)}</span>
              </div>
              {doneBody}
            </section>
          )}
        </>
      )}
      {dialog === 'timeout' && report && target?.id && sid && (
        <TimeoutDialog serverId={sid} serverName={serverName ?? report.serverName ?? t('this server')} userId={target.id} name={target.name}
          onClose={() => setDialog(null)} onDone={() => { setDialog(null); void resolve('acted') }} />
      )}
      {/* The member card's ban (length, deleting what they wrote lately), with the report's reason when none is written.
          The report closes as acted only once the ban is made; a refused one stays in the dialog, the report open. */}
      {dialog === 'ban' && report && target?.id && sid && (
        <BanDialog serverId={sid} serverName={serverName ?? report.serverName ?? t('this server')} member={{ id: target.id, name: target.name }}
          storedReason={banReason(report.reason)} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void resolve('acted') }} />
      )}
      {dialog === 'kick' && report && target?.id && sid && (
        <Modal title={t('Remove {{name}}?', { name: target.name })} onClose={() => setDialog(null)}>
          <p className="text-[15px] text-muted">{t('They leave now, and can come back with a new invite.')}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button className={secondaryButton} onClick={() => setDialog(null)}>{t('Cancel')}</button>
            <button className={primaryButton} disabled={busy} onClick={() => {
              setDialog(null)
              void act(() => api.delete(`/api/servers/${sid}/members/${target.id}`))
            }}>{t('Remove')}</button>
          </div>
        </Modal>
      )}
    </>
  )
}

/** A person's profile as a report kept it (0.9.18): the label and when, their picture, name and About. A report from
 * before 0.9.18 has no picture (their letter shows), and its time is the report's. */
function ProfileShot({ id, profile, label }: { id: string | null; profile: ReportedProfile; label: string }) {
  const { t } = useTranslation()
  return (
    <>
      <span className="block text-[13px] text-muted">{label} · {shortDateTime(profile.at)}</span>
      <span className="mt-1.5 flex items-start gap-3">
        <Avatar id={id} name={profile.name} image={profile.image} size={40} />
        <span className="min-w-0 flex-1">
          <strong className="block">{profile.name}</strong>
          {profile.bio?.trim() ? <span className="block whitespace-pre-wrap break-words">{profile.bio.trim()}</span> : <span className="block text-sm text-muted">{t('No About')}</span>}
        </span>
      </span>
    </>
  )
}
