import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { REPORT_SECTIONS, renderReport, type HostReportView, type ReportSection, type ReportSectionId } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { PageHeader } from '../../components/layout/SettingsPage'
import { BackChevron } from '../../components/ui/BackChevron'
import { BoneLines, Bones } from '../../components/ui/Bones'
import { primaryButton } from '../../components/ui/Modal'
import { api, ApiError } from '../../lib/api'
import { andList } from '../../lib/clock'
import { desktop } from '../../lib/desktop'
import { useAuthStore } from '../../stores/authStore'
import { remember } from './Health'

// Health → Save a support report (0.10.0, K9; board K9.1 and K9.2): the whole file as it will be saved, section by
// section, then Save. The server answers the sections, cleaned (lib/supportReport.ts: the machine's part when the host
// helper made one, and its own); this page adds the app's section and renders the file with the shared renderReport,
// which cleans each line once more; the preview is read back from that same text, so what's shown is what's saved.
// Nothing is sent anywhere. The file is in English wherever it's made (K9-D9): whoever helps reads it.

const MARKS = ['‹secret›', '‹token›', '‹email›'] as const
// Open at first, as the board has them
const OPEN: ReportSectionId[] = ['slandr', 'machine', 'settings', 'errors', 'missing']
// A settings line: a name, two spaces or more, what it shows
const SETTING = /^([A-Z][A-Z0-9_]{0,63}) {2,}(.+)$/
// The settings shown before "and N more" below 1280 px wide (board K9.2)
const SETTINGS_FIRST = 12

/** The browser and system this was saved from, in the app's section: no address, nothing of the person's. */
function appLines(): string[] {
  const ua = navigator.userAgent
  const browser = /Edg\/(\d+)/.exec(ua)?.[1] ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`
      : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
        : /Version\/(\d+)[\d.]* .*Safari\//.exec(ua) ? `Safari ${/Version\/(\d+)/.exec(ua)![1]}` : 'a browser'
  const system = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'a system not known'
  return [
    `Saved from: ${desktop ? 'the desktop app' : browser} on ${system}, a window of ${window.innerWidth} × ${window.innerHeight}`, // i18n-english: the report file is English (K9-D9)
    `Language: ${navigator.language || 'not known'}`, // i18n-english
  ]
}

/** The rendered file read back into its sections (each `## Title`, then its lines inside the fence). */
function sectionsOf(text: string) {
  const out: { id: ReportSectionId; title: string; lines: string[] }[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('## ')) continue
    const title = lines[i].slice(3)
    const id = REPORT_SECTIONS.find((s) => s.title === title)?.id
    const fence = lines[i + 2] ?? ''
    if (!id || !/^`{3,}$/.test(fence)) continue
    const body: string[] = []
    let j = i + 3
    for (; j < lines.length && lines[j] !== fence; j++) body.push(lines[j])
    out.push({ id, title, lines: body })
    i = j
  }
  return out
}

const countIn = (lines: string[], mark: string) => lines.reduce((n, l) => n + l.split(mark).length - 1, 0)

export default function AdminHealthReport() {
  const { t } = useTranslation('admin')
  const access = useAuthStore((s) => s.instance)
  const isCreator = !!access?.isCreator && !access.passwordFirst
  const location = useLocation()
  const [params] = useSearchParams()
  const job = params.get('job')
  const given = (location.state as { report?: HostReportView } | null)?.report ?? null
  const [report, setReport] = useState<HostReportView | null>(given)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<Set<ReportSectionId>>(new Set(OPEN))
  const [allSettings, setAllSettings] = useState(false)

  // (opened: no longer offered on Health)
  useEffect(() => { if (job) remember(null) }, [job])
  useEffect(() => {
    if (report || !job || !isCreator) return
    api.get<{ report: HostReportView }>(`/api/instance/host/report/${encodeURIComponent(job)}`)
      .then((r) => setReport(r.report))
      .catch((err) => setError(err instanceof ApiError ? err.message : t('The report couldn’t be read. Try again from Health.')))
  }, [report, job, isCreator, t])

  // The file, made once: what the preview shows is what Save writes
  const file = useMemo(() => {
    if (!report) return null
    const sections: ReportSection[] = [...report.sections.filter((s) => s.id !== 'app'), { id: 'app', lines: appLines() }]
    const madeAt = new Date()
    return { text: renderReport(sections, { madeAt, form: 'app' }), name: `slandr-support-report-${report.host.replace(/[^a-z0-9.-]/gi, '') || 'slandr'}-${madeAt.toISOString().slice(0, 10)}.txt` }
  }, [report])
  const shown = useMemo(() => (file ? sectionsOf(file.text) : []), [file])
  const all = shown.flatMap((s) => s.lines)
  const marks = MARKS.map((m) => [m, countIn(all, m)] as const).filter(([, n]) => n > 0)
  const total = marks.reduce((n, [, c]) => n + c, 0)

  if (!access) return <AdminLayout title={t('Support report')} subtitle=""><Bones label={t('Loading')}><BoneLines lines={6} /></Bones></AdminLayout>
  if (!isCreator) return <Navigate to="/admin/health" replace />
  if (!given && !job) return <Navigate to="/admin/health" replace />

  const save = () => {
    if (!file) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([file.text], { type: 'text/plain' }))
    a.download = file.name
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const toggle = (id: ReportSectionId) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const marksWords = (n: { mark: string; count: number }[]) => andList(n.map(({ mark, count }) => `${count} ${mark}`))

  return (
    <AdminLayout title={t('Support report')} subtitle="" bare back={{ to: '/admin/health', label: t('Health') }}>
      <Link to="/admin/health" className="-mt-3 mb-1 hidden h-8 items-center gap-1 text-sm font-semibold text-muted no-underline md:inline-flex"><BackChevron />{t('Health')}</Link>
      <PageHeader title={t('Support report')} sub={t('This is the whole file as it will be saved. Read it before you share it: someone helping you will see everything below.')} />
      {error && <p role="alert" className="mt-4 rounded-12 bg-danger-soft px-4 py-3 text-sm text-danger-ink">{error}</p>}
      {!file ? !error && <Bones label={t('Making the report')}><BoneLines lines={10} className="mt-6" /></Bones> : (
        <>
          <section aria-label={t('What was taken out')} className="mt-5 flex gap-3.5 rounded-12 border border-accent/30 bg-accent-soft px-4 py-4 md:px-[18px]">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-px hidden shrink-0 text-accent md:block"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            <div className="flex flex-col gap-1.5 text-sm">
              <strong className="font-semibold">{t('What was taken out')}</strong>
              <span className="text-ink-soft">{t('Settings show their value only for five that say where and how this runs; every other one says only whether it’s set. Secrets, tokens, emails and message text are taken out of the log lines, and addresses are cut to their network.')}</span>
              <span className="text-ink-soft">
                {total
                  ? t('The log lines carry {{marks}} where something was taken out. One in a shape nobody listed could still be here: look before you share.', {
                    marks: t('{{count}} marks: {{which}}', { count: total, which: marksWords(marks.map(([mark, count]) => ({ mark, count }))), defaultValue_one: '1 mark: {{which}}' }),
                  })
                  : t('Nothing in the log lines needed taking out. One in a shape nobody listed could still be here: look before you share.')}
              </span>
            </div>
          </section>

          <div className="mt-5 flex flex-col overflow-hidden rounded-12 border border-line bg-surface">
            {shown.map((s, i) => {
              const isOpen = open.has(s.id)
              const settings = s.id === 'settings' ? s.lines.map((l) => SETTING.exec(l)).filter((m): m is RegExpExecArray => !!m) : []
              const rest = s.id === 'settings' ? s.lines.filter((l) => !SETTING.test(l)).join('\n').trim() : ''
              const sectionMarks = MARKS.map((m) => [m, countIn(s.lines, m)] as const).filter(([, n]) => n > 0)
              const looks = s.id === 'doctor' ? s.lines.filter((l) => /^[!✗] /.test(l)).length : 0
              const count = s.id === 'settings'
                ? t('{{count}} names · {{shown}} with their value', { count: settings.length, shown: settings.filter((m) => !/^(set|unset)\b/.test(m[2])).length })
                : [t('{{count}} lines', { count: s.lines.length, defaultValue_one: '1 line' }),
                  ...(looks ? [t('{{count}} to look at', { count: looks })] : []),
                  ...sectionMarks.map(([m, n]) => `${n} ${m}`)].join(' · ')
              return (
                <div key={s.id} className={i ? 'border-t border-line' : ''}>
                  <button type="button" aria-expanded={isOpen} onClick={() => toggle(s.id)} className="flex w-full items-center gap-3 bg-transparent px-4 py-3.5 text-left md:px-[18px]">
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`}><path d="M9 18l6-6-6-6" /></svg>
                    <span className="flex-1 font-semibold">{s.title}</span>
                    <span className="text-right text-[13px] text-muted">{count}</span>
                  </button>
                  {isOpen && s.id !== 'settings' && (
                    <pre className="mx-4 mb-4 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-sidebar px-4 py-3.5 font-mono text-[12.5px] leading-relaxed text-ink-soft md:ml-[46px] md:mr-[18px]">{s.lines.join('\n')}</pre>
                  )}
                  {isOpen && s.id === 'settings' && (
                    <div className="mx-4 mb-4 md:ml-[46px] md:mr-[18px]">
                      <div className="grid grid-cols-1 gap-x-6 font-mono text-[12.5px] xl:grid-cols-2">
                        {settings.map((m, k) => {
                          const value = m[2]
                          const tone = value === 'unset' ? 'text-muted' : value.startsWith('set') ? 'text-ink-soft' : 'font-semibold text-ink'
                          return (
                            <div key={m[1]} className={`justify-between gap-4 border-b border-line py-[5px] ${k >= SETTINGS_FIRST && !allSettings ? 'hidden xl:flex' : 'flex'}`}>
                              <span className="truncate text-ink-soft">{m[1]}</span>
                              <span className={`shrink-0 ${tone}`}>{value}</span>
                            </div>
                          )
                        })}
                      </div>
                      {settings.length > SETTINGS_FIRST && !allSettings && (
                        <button type="button" className="pt-2 text-sm text-muted underline-offset-2 hover:underline xl:hidden" onClick={() => setAllSettings(true)}>
                          {t('and {{count}} more names, each set or unset', { count: settings.length - SETTINGS_FIRST })}
                        </button>
                      )}
                      {rest && <pre className="mt-3 whitespace-pre-wrap break-words rounded-lg border border-line bg-sidebar px-4 py-3 font-mono text-[12.5px] leading-relaxed text-ink-soft">{rest}</pre>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <footer className="mt-5 flex flex-col items-start gap-2.5 pb-6 xl:flex-row xl:items-center xl:gap-[18px]">
            <button type="button" className={primaryButton} onClick={save}>{t('Save')}</button>
            <span className="text-sm text-muted">{t('Nothing has been sent anywhere. Save puts {{file}} in your downloads.', { file: file.name })}</span>
          </footer>
        </>
      )}
    </AdminLayout>
  )
}
