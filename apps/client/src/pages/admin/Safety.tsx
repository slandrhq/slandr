import { useCallback, useEffect, useRef, useState } from 'react'
import { BoneForm, Bones } from '../../components/ui/Bones'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { FILTERS_MAX, type FilterAction, type FilterView, type InstanceSafety } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo } from '../../lib/time'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Switch } from '../../components/ui/Switch'
import { Modal, inputClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { Select } from '../../components/ui/Select'
import { EmptyState } from '../../components/ui/EmptyState'
import { DoesTag, WordsBox, card, smallButton, smallPrimary } from '../serverSettings/safety/parts'
import { FilterEditor } from '../serverSettings/safety/FilterEditor'
import { normalizeSite } from '@slandr/shared'

// What a scanner module's code is written with, and the command that fetches the lists: never translated
const SCAN_CODE = { plugins: 'SLANDR_PLUGINS', register: 'register', scan: 'images.scan(…)', pass: 'pass', hold: 'hold', refuse: 'refuse', cover: 'videoCover' } // i18n-english: code
const FETCH_LISTS = 'node apps/server/scripts/fetch-lists.mjs' // i18n-english: a command

interface Preview { kind: 'export' | 'list'; skipped: number; filters: { name: string; count: number; action: FilterAction; existing: { id: string; already: number; fresh: number } | null }[] }

/**
 * /admin/safety (0.9.12): the filters every server is read by, the
 * ready-made lists they can start from, filters in and out as a file, the
 * list of known scam sites, and whether an image scanner is plugged in.
 */
export default function AdminSafety() {
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? window.location.hostname
  const [safety, setSafety] = useState<InstanceSafety | null>(null)
  const [error, setError] = useState('')
  const [params] = useSearchParams()
  const filterId = params.get('filter'), from = params.get('from')
  const [changes, setChanges] = useState<{ filter: FilterView; list: string; version: string; was: string | null; added: string[] } | null>(null)
  const [importing, setImporting] = useState<{ name: string; content: string; preview: Preview } | null>(null)
  const [scanner, setScanner] = useState(false)
  const file = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    api.get<InstanceSafety>('/api/instance/safety').then(setSafety).catch((err) => setError(err instanceof ApiError && err.status === 403 ? t('This page takes Manage safety.') : t('Couldn’t load the safety settings.')))
  }, [t])
  useEffect(load, [load, filterId])
  // A server's Links page sends whoever holds Manage safety to the scam list (#inst-scam): there once it has loaded
  const { hash } = useLocation()
  const loaded = !!safety
  useEffect(() => { if (loaded && hash === '#inst-scam') document.getElementById('inst-scam')?.closest('section')?.scrollIntoView({ block: 'start' }) }, [loaded, hash])

  const fail = (err: unknown, fallback: string) => setError(err instanceof ApiError ? err.message : fallback)

  if (safety && filterId) {
    const found = safety.filters.find((f) => f.id === filterId)
    if (found || filterId === 'new') {
      return (
        <AdminLayout title={t('Safety')} subtitle={t('A filter for every server on {{instance}}.', { instance: name })} wide bare>
          <FilterEditor key={filterId + (from ?? '')} mode="instance" where={name} filter={found ?? null} list={safety.lists.find((l) => l.id === from) ?? null} back="/admin/safety" />
        </AdminLayout>
      )
    }
  }

  const seeChanges = async (f: FilterView) => {
    setError('')
    try { setChanges({ filter: f, ...(await api.get<{ list: string; version: string; was: string | null; added: string[] }>(`/api/instance/safety/filters/${f.id}/list`)) }) } catch (err) { fail(err, t('Couldn’t compare with the list.')) }
  }
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setError('')
    if (f.size > 2_000_000) return setError(t('Choose a file up to 2 MB.'))
    try {
      const content = await f.text()
      setImporting({ name: f.name, content, preview: await api.post<Preview>('/api/instance/safety/import/preview', { name: f.name, content }) })
    } catch (err) { fail(err, t('Couldn’t read that file.')) }
  }
  const download = async () => {
    setError('')
    try {
      const data = await api.get<unknown>('/api/instance/safety/export')
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `${name}-filters.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) { fail(err, t('Couldn’t export the filters.')) }
  }
  const full = (safety?.filters.length ?? 0) >= FILTERS_MAX

  return (
    <AdminLayout flow title={t('Safety')} subtitle={t('Filters for every server on {{instance}}, the lists they can start from, and the scam sites that links are checked against.', { instance: name })}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!safety ? !error && <Bones label={t('Loading safety')}><BoneForm /></Bones> : (
        <div>
          <section className={`${card} mb-4 px-5 pb-2 pt-5 md:px-6`} aria-labelledby="inst-filters">
            <div className="mb-2 flex flex-wrap items-center gap-2.5">
              <div className="min-w-full flex-1 md:min-w-[220px]">
                <h2 id="inst-filters" className="text-[19px] font-semibold">{t('Filters for every server')}</h2>
                <p className="text-[13px] leading-normal text-muted">{t('They read every server and every name, and a server can’t switch them off. They don’t read direct messages.')}</p>
              </div>
              <input ref={file} type="file" accept=".json,.txt,application/json,text/plain" hidden onChange={(e) => void pick(e)} />
              <button type="button" onClick={() => file.current?.click()} className={smallButton}>{t('Import…')}</button>
              <button type="button" disabled={!safety.filters.length} onClick={() => void download()} className={smallButton}>{t('Export')}</button>
              <Link to="/admin/safety?filter=new" className={`${smallPrimary} ${full ? 'pointer-events-none opacity-50' : ''}`} aria-disabled={full}>{t('New filter')}</Link>
            </div>
            <ul>
              {safety.filters.map((f) => (
                <li key={f.id} className="border-t border-line">
                  <Link to={`/admin/safety?filter=${f.id}`} aria-label={t('Edit {{filter}}', { filter: f.name })} className="-mx-2 flex min-h-[56px] flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl px-2 py-2.5 text-ink no-underline hover:bg-hover">
                    <span className="min-w-[200px] flex-1">
                      <span className="block truncate text-[15px] font-semibold">{f.name}</span>
                      <span className="block truncate text-[13px] text-muted">
                        {[
                          t('{{count, number}} words', { count: f.wordCount, defaultValue_one: '{{count, number}} word' }),
                          f.preset ? t('started from “{{list}}”', { list: safety.lists.find((l) => l.id === f.preset)?.name ?? f.preset }) : t('written here'),
                          f.allowed.length && t('{{count}} allowed', { count: f.allowed.length }),
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="w-[220px] shrink-0"><DoesTag f={f} /></span>
                    <svg className="shrink-0 text-muted" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                  </Link>
                </li>
              ))}
              {!safety.filters.length && <li className="pb-3 pt-1"><EmptyState compact title={t('None yet')}>{t('Each server still has its own filters.')}</EmptyState></li>}
            </ul>
          </section>

          <section className={`${card} mb-4 px-5 pb-2 pt-5 md:px-6`} aria-labelledby="inst-lists">
            <h2 id="inst-lists" className="text-[19px] font-semibold">{t('Ready-made lists')}</h2>
            <p className="mb-2 text-[13px] leading-normal text-muted">{t('They come with this release of Slandr, as files beside the app. Nothing is fetched. A server’s moderators can start a filter from any of them too.')}</p>
            <ul>
              {safety.lists.map((l) => {
                const used = safety.filters.find((f) => f.preset === l.id)
                return (
                  <li key={l.id} className="flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-2.5">
                    <div className="min-w-[220px] flex-1">
                      <div className="flex items-center gap-2 text-[15px] font-semibold">{l.name}{used && <span className="inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('In use')}</span>}</div>
                      <div className="text-[13px] leading-normal text-muted">{t('{{count, number}} words · {{licence}} · version {{version}}', { count: l.count, licence: l.licence, version: l.version, defaultValue_one: '{{count, number}} word · {{licence}} · version {{version}}' })}</div>
                      <div className="break-words text-[13px] leading-normal text-muted">{l.source}</div>
                    </div>
                    {used
                      ? <button type="button" onClick={() => void seeChanges(used)} className={smallButton}>{t('See what changed')}</button>
                      : <Link to={`/admin/safety?filter=new&from=${l.id}`} className={`${smallButton} ${full ? 'pointer-events-none opacity-50' : ''}`}>{t('Use it…')}</Link>}
                  </li>
                )
              })}
              {!safety.lists.length && <li className="pb-3 pt-1"><EmptyState compact title={t('No list files are beside the app')}><Trans t={t}>A server started from source gets them with <code className="font-mono">{{ command: FETCH_LISTS }}</code>.</Trans></EmptyState></li>}
            </ul>
          </section>

          <ScamSites name={name} scam={safety.scam} onChange={(scam) => setSafety({ ...safety, scam })} onError={setError} />

          <section className={`${card} flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4 md:px-6`} aria-labelledby="inst-scan">
            <div className="min-w-[220px] flex-1">
              <h2 id="inst-scan" className="text-[19px] font-semibold">{t('Image scanning')}</h2>
              {/* What it sees of a video (0.9.18, board 18.39-7): its cover, and nothing after it */}
              <p className="text-[13px] leading-normal text-muted">
                {safety.scanner.installed
                  ? <Trans t={t}>A scanner is installed. It is shown each picture uploaded to a server channel, and each video’s cover frame, before the picture or video can be posted, and answers pass, hold or refuse. <strong className="font-semibold text-ink">The rest of a video isn’t shown to it:</strong> beyond that one frame, what it plays is up to the server’s moderators and reports.</Trans>
                  : <Trans t={t}>No scanner is installed. A scanner is a plugin that looks at each uploaded picture, and each video’s cover frame, before it’s posted and answers pass, hold or refuse. Slandr ships none. <strong className="font-semibold text-ink">The rest of a video isn’t shown to it:</strong> beyond that one frame, what it plays is up to the server’s moderators and reports.</Trans>}
              </p>
            </div>
            <button type="button" onClick={() => setScanner(true)} className={smallButton}>{t('How to add one')}</button>
          </section>
        </div>
      )}

      {changes && (
        <Modal title={t('“{{list}}” and your filter', { list: changes.list })} onClose={() => setChanges(null)} width={540}>
          {changes.added.length ? (
            <>
              <p className="text-[15px] leading-normal text-muted">{changes.was && changes.was !== changes.version
                ? t('The list (version {{version}}) has {{count}} words that “{{filter}}” doesn’t: it was made from version {{was}}. Words you added or took out yourself stay as they are.', { version: changes.version, count: changes.added.length, filter: changes.filter.name, was: changes.was, defaultValue_one: 'The list (version {{version}}) has {{count}} word that “{{filter}}” doesn’t: it was made from version {{was}}. Words you added or took out yourself stay as they are.' })
                : t('The list (version {{version}}) has {{count}} words that “{{filter}}” doesn’t. Words you added or took out yourself stay as they are.', { version: changes.version, count: changes.added.length, filter: changes.filter.name, defaultValue_one: 'The list (version {{version}}) has {{count}} word that “{{filter}}” doesn’t. Words you added or took out yourself stay as they are.' })}</p>
              <div className="mt-3 flex max-h-48 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-line bg-panel p-2.5">
                {changes.added.map((w) => <span key={w} className="inline-flex min-h-7 items-center rounded-lg bg-selected px-2.5 text-[13px] font-semibold">{w}</span>)}
              </div>
            </>
          ) : <p className="text-[15px] leading-normal text-muted">{t('“{{filter}}” has every word of the list (version {{version}}). There is nothing to add.', { filter: changes.filter.name, version: changes.version })}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" className={secondaryButton} onClick={() => setChanges(null)}>{changes.added.length ? t('Not now') : t('Done')}</button>
            {changes.added.length > 0 && (
              <button type="button" className={primaryButton} onClick={() => void api.post(`/api/instance/safety/filters/${changes.filter.id}/list`).then(() => { setChanges(null); load() }).catch((err) => { setChanges(null); fail(err, t('Couldn’t add them.')) })}>
                {t('Add the {{count}}', { count: changes.added.length, defaultValue_one: 'Add it' })}
              </button>
            )}
          </div>
        </Modal>
      )}
      {importing && <ImportDialog importing={importing} onClose={(done) => { setImporting(null); if (done) load() }} />}
      {scanner && (
        <Modal title={t('Adding an image scanner')} onClose={() => setScanner(false)} width={560}>
          <p className="text-[15px] leading-relaxed text-ink-soft"><Trans t={t}>A scanner is a plugin: code named in <code className="font-mono">{{ plugins: SCAN_CODE.plugins }}</code> that the server loads when it starts. In its <code className="font-mono">{{ register: SCAN_CODE.register }}</code>, it calls <code className="font-mono">{{ scan: SCAN_CODE.scan }}</code> with a function that is shown each picture and answers <code className="font-mono">'{{ pass: SCAN_CODE.pass }}'</code>, <code className="font-mono">'{{ hold: SCAN_CODE.hold }}'</code> or <code className="font-mono">'{{ refuse: SCAN_CODE.refuse }}'</code>.</Trans></p>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-ink-soft">
            <li><Trans t={t}><strong>{{ pass: SCAN_CODE.pass }}</strong>: as if no scanner were there.</Trans></li>
            <li><Trans t={t}><strong>{{ hold: SCAN_CODE.hold }}</strong>: the message that carries the picture waits for a moderator, like one a filter holds.</Trans></li>
            <li><Trans t={t}><strong>{{ refuse: SCAN_CODE.refuse }}</strong>: the upload is turned away.</Trans></li>
          </ul>
          <p className="mt-3 text-[13px] leading-normal text-muted"><Trans t={t}>A video is shown to it by its cover frame alone, a picture marked <code className="font-mono">{{ cover: SCAN_CODE.cover }}</code>: the rest of the video isn’t scanned. Pictures in encrypted conversations are never shown to a scanner: the server has them only as the devices sealed them. The documentation’s page on plugins has the details.</Trans></p>
          <div className="mt-6 flex justify-end"><button type="button" className={secondaryButton} onClick={() => setScanner(false)}>{t('Done')}</button></div>
        </Modal>
      )}
    </AdminLayout>
  )
}

function ScamSites({ name, scam, onChange, onError }: { name: string; scam: InstanceSafety['scam']; onChange: (s: InstanceSafety['scam']) => void; onError: (e: string) => void }) {
  const { t } = useTranslation('admin')
  const [url, setUrl] = useState(scam.url)
  const [busy, setBusy] = useState(false)
  const [own, setOwn] = useState(false)
  const put = async (body: Record<string, unknown>) => {
    setBusy(true)
    onError('')
    try { onChange((await api.put<{ scam: InstanceSafety['scam'] }>('/api/instance/safety/scam', body)).scam) } catch (err) { onError(err instanceof ApiError ? err.message : t('Couldn’t save.')) } finally { setBusy(false) }
  }
  const fetchNow = async () => {
    setBusy(true)
    onError('')
    try {
      if (url.trim() !== scam.url) await api.put('/api/instance/safety/scam', { url: url.trim() })
      onChange((await api.post<{ scam: InstanceSafety['scam'] }>('/api/instance/safety/scam/fetch')).scam)
    } catch (err) {
      if (err instanceof ApiError && err.body.scam) onChange(err.body.scam as InstanceSafety['scam'])
      onError(err instanceof ApiError ? err.message : t('The list couldn’t be fetched.'))
    } finally { setBusy(false) }
  }
  const total = scam.count + scam.own.length
  return (
    <section className={`${card} mb-4 px-5 py-5 md:px-6`} aria-labelledby="inst-scam">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id="inst-scam" className="text-[19px] font-semibold">{t('Scam sites')}</h2>
          <p className="text-[13px] leading-normal text-muted">
            {scam.enabled
              ? scam.fetchedAt
                ? t('{{count, number}} sites · fetched {{ago}}, and again once a day. Servers choose whether their links are checked against it.', { count: total, ago: timeAgo(scam.fetchedAt), defaultValue_one: '{{count, number}} site · fetched {{ago}}, and again once a day. Servers choose whether their links are checked against it.' })
                : scam.url
                  ? t('{{count, number}} sites · not fetched yet. Servers choose whether their links are checked against it.', { count: total, defaultValue_one: '{{count, number}} site · not fetched yet. Servers choose whether their links are checked against it.' })
                  : t('{{count, number}} sites. Servers choose whether their links are checked against it.', { count: total, defaultValue_one: '{{count, number}} site. Servers choose whether their links are checked against it.' })
              : t('Off. Name a public list and {{instance}} fetches it once a day. Servers choose whether their links are checked against it.', { instance: name })}
          </p>
        </div>
        <Switch labelledBy="inst-scam" on={scam.enabled} disabled={busy} onChange={(enabled) => void put({ enabled, url: url.trim() })} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2.5">
        <input aria-label={t('Address of the list')} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('https:// address of a list, one site to a line')}
          className={`${inputClass} !h-10 min-w-[240px] flex-1 font-mono !text-[13px]`} />
        <button type="button" disabled={busy || !url.trim()} onClick={() => void fetchNow()} className={smallButton}>{busy ? t('Working…') : t('Fetch now')}</button>
        <button type="button" onClick={() => setOwn(true)} className={smallButton}>{t('Own additions')} {scam.own.length + scam.never.length || ''}</button>
      </div>
      {scam.error && <p role="alert" className="mt-2 text-[13px] text-danger">{scam.fetchedAt ? t('{{error}} The list from {{ago}} is still in use.', { error: scam.error, ago: timeAgo(scam.fetchedAt) }) : scam.error}</p>}
      <p className="mt-2 text-[13px] leading-normal text-muted">{t('Slandr ships no list of sites. A list is plain text with one site to a line; a hosts file works too. Read its licence before you name it.')}</p>
      {own && <OwnSites scam={scam} onClose={() => setOwn(false)} onSave={async (body) => { await put(body); setOwn(false) }} />}
    </section>
  )
}

function OwnSites({ scam, onClose, onSave }: { scam: InstanceSafety['scam']; onClose: () => void; onSave: (body: { own: string[]; never: string[] }) => Promise<void> }) {
  const { t } = useTranslation('admin')
  const [own, setOwn] = useState(scam.own)
  const [never, setNever] = useState(scam.never)
  const site = (w: string) => (normalizeSite(w) ? null : t('that isn’t a site. Write it like example.com.'))
  const tidy = (list: string[]) => [...new Set(list.map((s) => normalizeSite(s) ?? s))]
  return (
    <Modal title={t('This instance’s own sites')} onClose={onClose} width={560}>
      <label htmlFor="scam-own" className="mb-1.5 block text-[13px] font-semibold text-muted">{t('Also treated as scam sites')}</label>
      <WordsBox id="scam-own" mono words={own} onChange={(l) => setOwn(tidy(l))} max={1000} placeholder={t('Add a site: example.com')} check={site} />
      <label htmlFor="scam-never" className="mb-1.5 mt-4 block text-[13px] font-semibold text-muted">{t('Never blocked, whatever the list says')}</label>
      <WordsBox id="scam-never" mono words={never} onChange={(l) => setNever(tidy(l))} max={1000} placeholder={t('Add a site: example.com')} check={site} />
      <p className="mt-2 text-[13px] text-muted">{t('A site covers its pages and the names under it.')}</p>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className={primaryButton} onClick={() => void onSave({ own, never })}>{t('Save')}</button>
      </div>
    </Modal>
  )
}

function ImportDialog({ importing, onClose }: { importing: { name: string; content: string; preview: Preview }; onClose: (done: boolean) => void }) {
  const { t } = useTranslation('admin')
  const { preview } = importing
  const [choices, setChoices] = useState<Record<string, 'new' | 'merge' | 'skip'>>(() => Object.fromEntries(preview.filters.map((f) => [f.name, f.existing ? (f.existing.fresh ? 'merge' : 'skip') : 'new'])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const words = preview.filters.reduce((n, f) => n + f.count, 0)
  const run = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post('/api/instance/safety/import', { name: importing.name, content: importing.content, choices })
      onClose(true)
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Couldn’t import that file.'))
    }
  }
  const nothing = Object.values(choices).every((c) => c === 'skip')
  return (
    <Modal title={t('Import filters')} onClose={() => onClose(false)} width={560}>
      <p className="text-[15px] leading-normal text-muted">{t('A file exported from Slandr, here or on another instance, or a plain list with one word or phrase to a line.')}</p>
      <div className="mt-4 flex items-center gap-3 rounded-14 border border-line bg-panel px-3.5 py-3">
        <svg className="shrink-0 text-muted" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v4h4" /></svg>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{importing.name}</div>
          <div className="text-[13px] text-muted">{[
            preview.kind === 'export' ? t('A Slandr export') : t('A plain list'),
            t('{{count}} filters', { count: preview.filters.length, defaultValue_one: '{{count}} filter' }),
            t('{{count, number}} words', { count: words, defaultValue_one: '{{count, number}} word' }),
            preview.skipped && t('{{count}} lines left out', { count: preview.skipped, defaultValue_one: '{{count}} line left out' }),
          ].filter(Boolean).join(' · ')}</div>
        </div>
      </div>
      <ul className="mt-2">
        {preview.filters.map((f) => (
          <li key={f.name} className="flex min-h-[56px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-2.5">
            <div className="min-w-[180px] flex-1">
              <div className="text-[15px] font-semibold">{f.name}</div>
              <div className="text-[13px] text-muted">{[
                t('{{count, number}} words', { count: f.count, defaultValue_one: '{{count, number}} word' }),
                f.existing && t('{{count}} already in your filter of that name', { count: f.existing.already }),
              ].filter(Boolean).join(' · ')}</div>
            </div>
            <Select<'new' | 'merge' | 'skip'> label={t('What to do with {{filter}}', { filter: f.name })} value={choices[f.name]} onChange={(v) => setChoices((c) => ({ ...c, [f.name]: v }))}
              options={[
                ...(f.existing ? [{ value: 'merge' as const, label: f.existing.fresh ? t('Add the {{count}} new ones', { count: f.existing.fresh, defaultValue_one: 'Add the {{count}} new one' }) : t('Nothing new to add'), disabled: !f.existing.fresh }] : []),
                { value: 'new', label: f.existing ? t('Make a second filter') : t('Add as a new filter') },
                { value: 'skip', label: t('Leave it out') },
              ]} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[13px] leading-normal text-muted">{t('An export carries words, allowed phrases and what each filter does. It carries no channels, roles or people.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className={secondaryButton} onClick={() => onClose(false)}>{t('Cancel')}</button>
        <button type="button" disabled={busy || nothing} className={primaryButton} onClick={() => void run()}>{busy ? t('Importing…') : t('Import')}</button>
      </div>
    </Modal>
  )
}
