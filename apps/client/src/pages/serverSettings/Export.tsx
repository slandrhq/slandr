import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneLines, Bones } from '../../components/ui/Bones'
import { ARCHIVE_EXPORT_DAYS, tk, type ServerArchiveView } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { CheckboxInput } from '../../components/ui/Checkbox'
import { primaryButton, secondaryButton } from '../../components/ui/Modal'
import { PageHeader } from '../../components/layout/SettingsPage'
import { dateTimeMedium } from '../../lib/clock'
import { known } from '../../lib/known'
import { sizeIn } from './sizes'

const BASE = import.meta.env.VITE_API_URL ?? ''
const size = (bytes: number | null) => {
  if (!bytes) return ''
  if (bytes >= 1024 ** 3) return sizeIn(bytes / 1024 ** 3, 'gigabyte', 1)
  if (bytes >= 1024 ** 2) return sizeIn(bytes / 1024 ** 2, 'megabyte', 1)
  return sizeIn(Math.max(1, Math.round(bytes / 1024)), 'kilobyte', 0)
}
const EXPORT_STEP: Record<string, string> = { structure: tk('Channels, roles and emoji'), messages: tk('Messages'), files: tk('Files'), finishing: tk('Finishing') }

/**
 * Server settings → Export (0.9.2): the whole server as one archive, made
 * in the background and kept a week. The Principal only.
 */
export function ServerExportPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const base = `/api/servers/${serverId}/export`
  const [last, setLast] = useState<ServerArchiveView | null | undefined>(undefined)
  const [includeFiles, setIncludeFiles] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => api.get<{ export: ServerArchiveView | null }>(base).then((r) => setLast(r.export)).catch(() => setLast(null)), [base])
  useEffect(() => { void load() }, [load])
  // While one is being made, look again every couple of seconds.
  const working = last?.status === 'working'
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void load(), 2000)
    return () => clearInterval(timer)
  }, [working, load])

  const act = async (fn: () => Promise<unknown>, failure: string) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
    } finally {
      setBusy(false)
    }
  }
  const start = () => act(() => api.post(base, { includeFiles }), t('Could not start the export.'))
  const remove = () => act(() => api.delete(base), t('Could not do that.'))
  const p = last?.progress
  const percent = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0
  // Where it's got to: the step, the channel it's in, how far (a message per case)
  const at = (() => {
    if (!p) return t('Starting…')
    const step = t(known(EXPORT_STEP, p.step, tk('Working')))
    if (p.total > 0) return p.label ? t('{{step}} in {{place}}: {{done, number}} of {{total, number}}', { step, place: p.label, done: p.done, total: p.total }) : t('{{step}}: {{done, number}} of {{total, number}}', { step, done: p.done, total: p.total })
    return p.label ? t('{{step}} in {{place}}', { step, place: p.label }) : step
  })()
  const lastOne = last?.status === 'failed' ? (last.error ? t('The last one didn’t finish: {{error}}.', { error: last.error }) : t('The last one didn’t finish.')) : last?.status === 'cancelled' ? t('The last one was stopped.') : ''

  return (
    <div className="flow-2">
      <PageHeader title={t('Export')} sub={t('{{server}} as one archive you can keep, or import on another Slandr instance. Only you, the Principal, can export.', { server: serverName })} />

      <section className="mb-5 rounded-2xl border border-line bg-surface p-6">
        <h2 className="text-[19px] font-semibold">{t('What’s in the archive')}</h2>
        <div className="mt-3 grid gap-6 text-[15px] leading-relaxed text-ink-soft md:grid-cols-2">
          <ul className="list-disc pl-5">
            <li>{t('Channels, categories and their permissions')}</li>
            <li>{t('Roles, and who holds them, by name')}</li>
            <li>{t('Every message, with threads, reactions, polls and pins')}</li>
            <li>{t('Emoji, GIFs and pages')}</li>
          </ul>
          <div>
            <div className="text-sm font-semibold text-ink">{t('Left out')}</div>
            <ul className="mt-1 list-disc pl-5">
              <li>{t('DMs: they aren’t the server’s')}</li>
              <li>{t('Accounts, passwords and email addresses')}</li>
              <li>{t('Invites, bot and webhook secrets, bans, the audit log')}</li>
            </ul>
          </div>
        </div>
        <label className="mt-5 flex min-h-[40px] items-center gap-2.5 text-[15px]">
          <CheckboxInput checked={includeFiles} onChange={(e) => setIncludeFiles(e.target.checked)} disabled={working} />
          {t('Include uploaded files')}
        </label>
      </section>

      <section aria-live="polite" className="mb-5 rounded-2xl border border-line bg-surface p-6">
        {last === undefined && <Bones label={t('Loading the last export')}><BoneLines lines={2} className="py-2 max-md:h-[131.5px]" /></Bones>}
        {last !== undefined && !working && last?.status !== 'ready' && (
          <div className="flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1 basis-[280px]">
              <h2 className="text-[19px] font-semibold">{t('Make an archive')}</h2>
              <p className="mt-1 text-[13px] text-muted">
                {lastOne ? `${lastOne} ` : ''}{t('It’s made in the background; {{server}} keeps working meanwhile.', { server: serverName })}
              </p>
            </div>
            <button onClick={() => void start()} disabled={busy} className={primaryButton}>{t('Start export')}</button>
          </div>
        )}
        {working && (
          <>
            <div className="flex items-center gap-4">
              <h2 className="flex-1 text-[19px] font-semibold">{t('Exporting…')}</h2>
              <button onClick={() => void remove()} disabled={busy} className={secondaryButton}>{t('Cancel')}</button>
            </div>
            <div role="progressbar" aria-label={t('Export progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-4 h-2 overflow-hidden rounded-full bg-track">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
            </div>
            <div className="mt-2 flex gap-4 text-[13px] text-muted">
              <span className="flex-1">{at}</span>
              {p && p.total > 0 && <span>{percent}%</span>}
            </div>
            <p className="mt-3 text-[13px] text-muted">{t('You can leave this page. You’ll get a notice when it’s ready.')}</p>
          </>
        )}
        {last?.status === 'ready' && (
          <>
            <div className="flex flex-wrap items-center gap-4">
              <div className="min-w-0 flex-1 basis-[280px]">
                <h2 className="text-[19px] font-semibold">{t('The archive is ready')}</h2>
                <p className="mt-1 text-[13px] text-muted">
                  {last.includeFiles
                    ? t('{{size}} · made {{date}} · with files · kept {{count}} days, for you only', { size: size(last.size), date: dateTimeMedium(last.createdAt), count: ARCHIVE_EXPORT_DAYS })
                    : t('{{size}} · made {{date}} · without files · kept {{count}} days, for you only', { size: size(last.size), date: dateTimeMedium(last.createdAt), count: ARCHIVE_EXPORT_DAYS })}
                </p>
              </div>
              <button onClick={() => void remove()} disabled={busy} className={secondaryButton}>{t('Delete')}</button>
              <a href={`${BASE}${base}/download`} className={`${primaryButton} no-underline`}>{t('Download')}</a>
            </div>
            <p role="note" className="mt-4 rounded-xl bg-accent-soft px-3.5 py-3 text-sm leading-relaxed">{t('The archive holds everything your members wrote in {{server}}. You’re responsible for where it goes from here.', { server: serverName })}</p>
            <button onClick={() => void start()} disabled={busy} className="mt-4 text-sm font-semibold text-accent underline">{t('Make a new one')}</button>
          </>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </section>
      <p className="text-[13px] text-muted"><Trans t={t}>Bringing a server in? Choose <strong>Import from an archive</strong> when you create a server.</Trans></p>
    </div>
  )
}
