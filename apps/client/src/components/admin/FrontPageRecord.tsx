import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { PRIVACY_MAX_LENGTH, type DocumentRevision, type PrivacyNotice } from '@slandr/shared'
import { Document } from '../ui/Document'
import { Modal, secondaryButton } from '../ui/Modal'
import { sectionHeading, sectionLead } from '../layout/SettingsPage'
import { api } from '../../lib/api'
import { usePrivacyNotice } from '../../lib/about'
import { shortDateYearTime } from '../../lib/clock'

// The privacy notice's editor and the record's History on Instance admin → Front page (1.0.0). The notice is an
// instance document like the front page, empty (off) until written; it's shown at sign-up and at /privacy, never
// accepted. History lists every save of either, each readable as it was, and how many accounts hold the front page's
// current version.

/** The privacy notice as typed (the saved one until changed), saved with the page's one Save. */
export function usePrivacyDraft() {
  const { notice } = usePrivacyNotice()
  const [typed, setTyped] = useState<string | null>(null)
  const [saved, setSaved] = useState<PrivacyNotice | null>(null)
  const shown = saved ?? notice
  const text = typed ?? shown?.body ?? ''
  return {
    notice: shown,
    text,
    setText: setTyped,
    changed: shown !== null && text !== shown.body,
    tooLong: text.length > PRIVACY_MAX_LENGTH,
    save: async () => {
      const { privacy } = await api.put<{ privacy: PrivacyNotice }>('/api/instance/privacy', { body: text })
      setSaved(privacy)
      setTyped(null)
    },
    undo: () => setTyped(null),
  }
}

export function PrivacySection({ draft, canEdit, host, onChange }: { draft: ReturnType<typeof usePrivacyDraft>; canEdit: boolean; host: string; onChange: () => void }) {
  const { t } = useTranslation('admin')
  const [preview, setPreview] = useState(false)
  const { text } = draft
  return (
    <section aria-labelledby="privacy-h" className="mt-8 border-t border-line pt-7">
      <h2 id="privacy-h" className={`mb-1 ${sectionHeading}`}>{t('Privacy notice')}</h2>
      <p className={`mb-4 ${sectionLead}`}>{t('At {{host}}/privacy, and named beside the rules when someone creates an account. Off while it’s empty. People are shown it, not asked to accept it, and saving it holds nobody back.', { host })}</p>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div role="tablist" aria-label={t('Write or preview the privacy notice')} className="flex rounded-12 bg-selected p-[3px]">
          {([false, true] as const).map((one) => (
            <button key={String(one)} role="tab" aria-selected={preview === one} onClick={() => setPreview(one)}
              className={`h-11 rounded-9 px-5 text-[15px] font-semibold md:h-9 ${preview === one ? 'bg-accent-soft text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'hover:bg-hover'}`}>
              {/* (words of their own: on a phone the welcome's own tabs are Write and Preview) */}
              {one ? t('As it reads') : t('Its words')}
            </button>
          ))}
        </div>
        {draft.notice?.body.trim() && <Link to="/privacy" target="_blank" className="inline-flex h-11 items-center text-sm font-semibold text-accent no-underline md:h-auto">{t('Open the privacy notice')}</Link>}
      </div>
      {preview ? (
        <div className="min-h-[240px] overflow-y-auto rounded-xl border border-line bg-surface px-5 py-4 md:max-h-[460px]">
          {text.trim() ? <Document source={text} className="!text-[15px]" /> : <p className="text-[15px] text-muted">{t('Nothing written yet.')}</p>}
        </div>
      ) : (
        <>
          {/* (a label of its own: the welcome's editor is the page's "Markdown") */}
          <label htmlFor="privacy-md" className="sr-only">{t('The privacy notice’s text')}</label>
          <textarea id="privacy-md" value={text} onChange={(e) => { draft.setText(e.target.value); onChange() }} spellCheck readOnly={!canEdit}
            aria-describedby="privacy-md-help"
            className="min-h-[240px] w-full resize-y rounded-xl border border-edge bg-surface p-4 font-mono text-[13.5px] leading-relaxed text-ink outline-none focus:border-accent md:min-h-[320px]" />
        </>
      )}
      <p id="privacy-md-help" className={`mt-1.5 text-[13px] ${draft.tooLong ? 'text-danger' : 'text-muted'}`}>
        {text.length > PRIVACY_MAX_LENGTH * 0.9
          ? t('Markdown, as the front page. {{length, number}} of {{max, number}} characters.', { length: text.length, max: PRIVACY_MAX_LENGTH })
          : t('Markdown, as the front page.')}
        {draft.notice?.updatedAt && <> {t('Last saved {{date}}', { date: shortDateYearTime(draft.notice.updatedAt) })}</>}
      </p>
    </section>
  )
}

interface RevisionList { revisions: DocumentRevision[]; more: boolean; current: number | null; version?: number; accepted?: { accepted: number; of: number } | null }

/** History: every save of the front page or the privacy notice, newest first; reloaded when `reload` changes (a save). */
export function HistorySection({ reload }: { reload: string }) {
  const { t } = useTranslation('admin')
  const [document, setDocument] = useState<'front' | 'privacy'>('front')
  const [list, setList] = useState<RevisionList | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  useEffect(() => {
    let live = true
    setList(null)
    api.get<RevisionList>(`/api/instance/about/revisions?document=${document}`)
      .then((l) => { if (live) { setList(l); setFailed(false) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [document, reload])
  const more = async () => {
    if (!list) return
    setLoadingMore(true)
    try {
      const next = await api.get<RevisionList>(`/api/instance/about/revisions?document=${document}&before=${list.revisions[list.revisions.length - 1].id}`)
      setList({ ...list, revisions: [...list.revisions, ...next.revisions], more: next.more })
    } catch { setFailed(true) } finally { setLoadingMore(false) }
  }
  const tabs = [['front', t('Welcome, rules and terms')], ['privacy', t('Privacy notice')]] as const
  return (
    <section aria-labelledby="history-h" className="mt-8 border-t border-line pt-7">
      <h2 id="history-h" className={`mb-1 ${sectionHeading}`}>{t('History')}</h2>
      <p className={`mb-4 ${sectionLead}`}>{t('Every save, kept as it was. Each account keeps which of these it accepted, and the privacy notice in force when it was made.')}</p>
      <div role="tablist" aria-label={t('Which page’s history')} className="mb-4 flex flex-wrap rounded-12 bg-selected p-[3px] md:inline-flex">
        {tabs.map(([one, label]) => (
          <button key={one} role="tab" aria-selected={document === one} onClick={() => setDocument(one)}
            className={`h-11 flex-1 rounded-9 px-4 text-[15px] font-semibold md:h-9 md:flex-none ${document === one ? 'bg-accent-soft text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'hover:bg-hover'}`}>
            {label}
          </button>
        ))}
      </div>
      {document === 'front' && list?.accepted && list.version !== undefined && (
        <p id="history-count" className="mb-3 text-[15px]">
          {t('{{accepted, number}} of {{count, number}} accounts have accepted the current version ({{version, number}}).', { accepted: list.accepted.accepted, count: list.accepted.of, version: list.version, defaultValue_one: '{{accepted, number}} of {{count, number}} account has accepted the current version ({{version, number}}).' })}
        </p>
      )}
      {failed && !list && <p role="alert" className="text-sm text-danger">{t('The history didn’t load. Reload to try again.')}</p>}
      {list && list.revisions.length === 0 && <p className="text-[15px] text-muted">{t('Nothing saved yet.')}</p>}
      {list && list.revisions.length > 0 && (
        <ul aria-label={t('Saves, newest first')} className="divide-y divide-line rounded-xl border border-line bg-surface">
          {list.revisions.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">
                  {r.document === 'front' ? t('Version {{version, number}} · {{date}}', { version: r.version, date: shortDateYearTime(r.savedAt) }) : shortDateYearTime(r.savedAt)}
                  {r.id === list.current && <span className="ml-2 rounded-pill bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent-ink">{t('In force')}</span>}
                </div>
                <div className="text-[13px] leading-normal text-muted">{revisionLine(r, t)}</div>
              </div>
              <button type="button" onClick={() => setOpen(r.id)} aria-label={t('Read the text from {{date}}', { date: shortDateYearTime(r.savedAt) })}
                className={`${secondaryButton} h-11 px-4 text-sm md:h-9`}>{t('Read')}</button>
            </li>
          ))}
        </ul>
      )}
      {list?.more && <button type="button" disabled={loadingMore} onClick={() => void more()} className={`${secondaryButton} mt-3 h-11 px-4 text-sm`}>{t('Show older')}</button>}
      {open !== null && <RevisionDialog id={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

function revisionLine(r: DocumentRevision, t: (key: string, options?: Record<string, unknown>) => string) {
  const parts: string[] = []
  if (r.beforeRecord) parts.push(t('As it stood when the record began (earlier texts weren’t kept)'))
  else parts.push(r.savedBy ? t('Saved by {{name}}', { name: r.savedBy.name }) : t('Saved by an account since deleted'))
  if (r.empty) parts.push(t('Emptied'))
  else if (r.document === 'front' && !r.beforeRecord) parts.push(r.acceptAgain ? t('Asked everyone to accept it again') : t('Not asked again'))
  if (r.changeNote) parts.push(r.changeNote)
  return parts.join(' · ')
}

function RevisionDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [revision, setRevision] = useState<DocumentRevision | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.get<{ revision: DocumentRevision }>(`/api/instance/about/revisions/${id}`)
      .then(({ revision: r }) => { if (live) setRevision(r) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])
  const title = !revision ? t('A saved text')
    : revision.document === 'front' ? t('Version {{version, number}}, saved {{date}}', { version: revision.version, date: shortDateYearTime(revision.savedAt) })
      : t('Privacy notice, saved {{date}}', { date: shortDateYearTime(revision.savedAt) })
  return (
    <Modal title={title} onClose={onClose} width={720}>
      <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1">
        {failed && !revision && <p className="text-muted">{t('This didn’t load. Close it and try again.')}</p>}
        {revision && <p className="mb-3 text-[13px] text-muted">{revisionLine(revision, t)}</p>}
        {revision && (revision.body?.trim() ? <Document source={revision.body} className="!text-[16px]" /> : <p className="text-muted">{t('Saved empty.')}</p>)}
      </div>
      <div className="mt-5 flex justify-end border-t border-line pt-4">
        <button type="button" onClick={onClose} className="h-11 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Close')}</button>
      </div>
    </Modal>
  )
}
