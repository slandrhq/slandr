import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { api } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Avatar } from '../../components/ui/Avatar'
import { EmptyState } from '../../components/ui/EmptyState'
import { Bone, BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { useStrip } from '../../lib/media'
import { clockTime, shortDate, shortDateYear, weekdayShort, useToday } from '../../lib/clock'
import { known } from '../../lib/known'
import { byItself, describe, whereOf, whoOf, type AuditEntry } from './auditWords'

type Entry = AuditEntry

const AUDIT_FILTERS = [
  { id: '', label: tk('All') },
  { id: 'roles', label: tk('Roles') },
  { id: 'moderation', label: tk('Moderation') },
  { id: 'servers', label: tk('Servers') },
  { id: 'access', label: tk('Access') },
  // Badges (0.9.19, part nine): made, changed, switched, given and taken, one entry for each person
  { id: 'badges', label: tk('Badges') },
  // Hosting (0.9.20): every Host made and how, requests answered, Host taken away, host invites Hosts make, the ways
  { id: 'hosting', label: tk('Hosting') },
] as const

// The theme's own colours, thinned over the page, so a tag holds in Dark and Midnight (0.9.13)
const AUDIT_TAGS: Record<Entry['category'], { label: string; className: string }> = {
  roles: { label: tk('Role'), className: 'bg-accent/[.14] text-accent-ink' },
  moderation: { label: tk('Moderation'), className: 'bg-danger/[.16] text-danger-ink' },
  servers: { label: tk('Server'), className: 'bg-ok/[.16] text-ok' },
  access: { label: tk('Access'), className: 'bg-warn/[.18] text-warn' },
  // A neutral tag: a badge is neither a warning nor a role (19.45)
  badges: { label: tk('Badge'), className: 'bg-track text-ink-soft' },
  // Neutral too (20.7): who hosts is neither a warning nor a role
  hosting: { label: tk('Hosting'), className: 'bg-track text-ink-soft' },
}
// A category newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20): a neutral
// tag with the category's own word (drawn as it is: t() of a word the catalog hasn't got is the word)
const tagOf = (category: string) => known(AUDIT_TAGS, category, { label: category, className: 'bg-track text-ink-soft' })
const tagClass = 'inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-pill px-2 text-[11px] font-semibold uppercase tracking-[.04em]'

function when(t: ReturnType<typeof useTranslation>['t'], iso: string) {
  const date = new Date(iso)
  const time = clockTime(date)
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return t('Today, {{time}}', { time })
  if (days === 1) return t('Yesterday, {{time}}', { time })
  if (days < 7) return t('{{day}}, {{time}}', { day: weekdayShort(date), time })
  return days > 300 ? shortDateYear(date) : shortDate(date)
}

/** /admin/audit (6.6): every moderation and permission change, newest first. */
export default function AdminAuditLog() {
  // Its times say "Mon, 9:14 AM" or a date by how long ago: drawn again at midnight and when the time zone moves (0.9.18)
  useToday()
  const { t } = useTranslation('admin')
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // Hosting's entries say Earned's conditions as the Hosting page does: the email one only while the instance sends email
  const emailEnabled = useInstanceStore((s) => s.info?.emailEnabled !== false)
  const words = (e: Entry, start = false) => describe(e, { start, emailEnabled })
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const settling = useSettle(!!entries)
  const latest = useRef(0)
  // From 1024 px up to 1280 four columns leave the sentence 240 px: there an entry is two lines instead (0.9.13)
  const strip = useStrip()

  const load = useCallback(async (append: Entry[] = []) => {
    const run = ++latest.current
    const params = new URLSearchParams()
    if (category) params.set('category', category)
    if (search.trim()) params.set('q', search.trim())
    if (append.length) params.set('before', append[append.length - 1].createdAt)
    try {
      const res = await api.get<{ entries: Entry[]; more: boolean }>(`/api/instance/audit?${params}`)
      if (run !== latest.current) return
      setEntries([...append, ...res.entries])
      setMore(res.more)
      setError('')
    } catch {
      if (run === latest.current) setError(t('Could not load the audit log.'))
    }
  }, [category, search, t])

  // Search as you type, a moment after you stop.
  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 250 : 0)
    return () => clearTimeout(timer)
  }, [load, search])

  return (
    <AdminLayout title={t('Audit log')} subtitle={t('Every moderation and permission change on {{instance}}.', { instance: instanceName })} wide>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {AUDIT_FILTERS.map((f) => (
          <button key={f.id} onClick={() => setCategory(f.id)} aria-pressed={category === f.id}
            className={`h-11 rounded-pill border px-4 text-sm md:h-10 ${category === f.id ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
            {t(f.label)}
          </button>
        ))}
        <label className="ml-auto flex h-10 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent sm:w-[280px]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input aria-label={t('Search audit log')} placeholder={t('Search by person or server')} value={search} onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
        </label>
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      <div role={strip ? 'list' : 'table'} aria-label={t('Audit log')} className={`${strip && (entries?.length || (!entries && !error)) ? 'border-t border-line' : ''}${settling && strip ? ' settle-rows' : ''}`}>
        {/* No headings over an empty list */}
        {!strip && (!entries || entries.length > 0) && (
          <div role="row" className="hidden h-11 grid-cols-[170px_minmax(0,1.2fr)_minmax(0,2.4fr)_160px] items-center gap-4 border-b border-line text-xs font-semibold uppercase tracking-[.08em] text-muted xl:grid">
            <div role="columnheader">{t('When')}</div><div role="columnheader">{t('Who')}</div><div role="columnheader">{t('What')}</div><div role="columnheader">{t('Where')}</div>
          </div>
        )}
        {!entries && !error && (
          <Bones label={t('Loading the audit log')}>
            {strip ? <BoneRows rows={6} picture={32} row="min-h-[70px] items-start gap-3 border-b border-line py-3" end="h-5 w-[104px] self-start rounded-pill" /> : [0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="grid grid-cols-1 items-center gap-x-4 gap-y-1 border-b border-line py-3 xl:grid-cols-[170px_minmax(0,1.2fr)_minmax(0,2.4fr)_160px]">
                <div className="flex h-[19px] items-center"><Bone className="h-3" style={{ width: i % 2 ? '58%' : '70%' }} /></div>
                <div className="flex items-center gap-2.5"><Bone className="h-[30px] w-[30px] shrink-0" style={{ borderRadius: '50%' }} /><Bone className="h-3" style={{ width: i % 3 ? '44%' : '56%' }} /></div>
                <div className="flex h-5 items-center"><Bone className="h-3" style={{ width: ['82%', '64%', '74%'][i % 3] }} /></div>
                <div className="flex h-[19px] items-center"><Bone className="h-3" style={{ width: '52%' }} /></div>
              </div>
            ))}
          </Bones>
        )}
        {strip ? entries?.map((e) => (
          // Who did what, with the kind's tag; then where and when. Nothing is cut.
          <div role="listitem" key={e.id} className="flex items-start gap-3 border-b border-line py-3">
            {e.actor ? <span className="mt-px flex shrink-0"><Avatar id={e.actor.id} name={e.actor.name} image={e.actor.image} size={32} /></span> : <span className="mt-px h-8 w-8 shrink-0 rounded-avatar bg-sidebar" />}
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p className="text-[15px] leading-[1.45]">
                {/* Nobody did it: the words open the line as a sentence. Otherwise who, then what they did, in the order the language puts them */}
                {byItself(e) ? words(e, true) : <Trans t={t}><span className={`font-semibold ${e.actor ? '' : 'text-muted'}`}>{{ who: whoOf(e) }}</span> {{ what: words(e) }}</Trans>}
              </p>
              <p className="mt-px text-[13px] leading-[1.45] text-muted">{whereOf(e)}</p>
            </div>
            <div className="flex min-w-[104px] shrink-0 flex-col items-end justify-between gap-[3px] self-stretch whitespace-nowrap pt-px text-[13px] leading-[1.45] text-muted">
              <span className={`${tagClass} ${tagOf(e.category).className}`}>{t(tagOf(e.category).label)}</span>
              <span>{when(t, e.createdAt)}</span>
            </div>
          </div>
        )) : <div role="rowgroup" className={settling ? 'settle-rows' : undefined}>{entries?.map((e) => (
          <div role="row" key={e.id} className={`grid grid-cols-1 items-center gap-x-4 gap-y-1 border-b border-line py-3 xl:grid-cols-[170px_minmax(0,1.2fr)_minmax(0,2.4fr)_160px]`}>
            <div role="cell" className="text-[13px] text-muted">{when(t, e.createdAt)}</div>
            <div role="cell" className="flex min-w-0 items-center gap-2.5">
              {e.actor ? <Avatar id={e.actor.id} name={e.actor.name} image={e.actor.image} size={30} /> : <span className="h-[30px] w-[30px] shrink-0 rounded-avatar bg-sidebar" />}
              <span className={`min-w-0 text-sm font-semibold leading-snug [overflow-wrap:anywhere] ${e.actor ? '' : 'text-muted'}`}>{whoOf(e)}</span>
            </div>
            <div role="cell" className="text-sm [overflow-wrap:anywhere]">
              <span className={`mr-1.5 ${tagClass} ${tagOf(e.category).className}`}>{t(tagOf(e.category).label)}</span>
              {words(e)}
            </div>
            <div role="cell" className="text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{whereOf(e)}</div>
          </div>
        ))}</div>}
        {entries?.length === 0 && (category || search
          ? <p className="py-6 text-sm text-muted">{t('Nothing recorded that matches.')}</p>
          : <EmptyState className="mt-4" title={t('Nothing recorded yet')}>{t('The first moderation or permission change shows up here.')}</EmptyState>)}
      </div>
      {more && entries && (
        <button onClick={() => void load(entries)} className="mt-4 h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Load older entries')}</button>
      )}
    </AdminLayout>
  )
}
