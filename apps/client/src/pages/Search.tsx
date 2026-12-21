import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { plainText } from '../lib/mentions'
import { markdownToPlain, tk } from '@slandr/shared'
import { lastChannel } from '../lib/lastChannel'
import type { PageHit, SearchPage, SearchResult } from '../lib/types'
import { peopleIn } from '../components/chat/MessageList'
import { DmSidebar } from '../components/chat/DmList'
import { useMember, useMemberSearch, useMembers } from '../lib/people'
import { AppShell } from '../components/layout/AppShell'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { BookIcon } from '../components/layout/GettingStarted'
import { Avatar } from '../components/ui/Avatar'
import { Bone, BoneRows, Bones } from '../components/ui/Bones'
import { BackChevron } from '../components/ui/BackChevron'
import { CallBanner } from '../components/voice/CallBanner'
import { useAuthStore } from '../stores/authStore'
import { useServerStore } from '../stores/serverStore'
import type { DmPerson } from '../stores/dmStore'
import { groupTitle } from '../lib/groups'
import NotFoundPage from './NotFound'
import { useServerData } from './Channel'
import { useTitle } from '../lib/title'
import { useDesktop } from '../lib/media'
import { useKeptInside } from '../lib/keepInside'
import { menuKeys, takeMenu } from '../components/layout/useMenu'
import { clockTime, dateTimeWords, dayOf, labelList, shortDate, shortDateYear, useToday } from '../lib/clock'

// Where a search looks: a server (3.4) or one conversation (2.3).
type Scope =
  | { kind: 'server'; serverId: string; name: string; back: string; channels: { id: string; name: string; type: string }[] }
  | { kind: 'dm'; channelId: string; name: string; back: string; people: { id: string; name: string }[] }

// (Their labels are phrases, drawn with t())
const DATES = [
  { key: '', label: tk('Any time') },
  { key: 'day', label: tk('Today') },
  { key: 'week', label: tk('Past week') },
  { key: 'month', label: tk('Past month') },
  { key: 'year', label: tk('Past year') },
] as const

function afterOf(key: string): string | undefined {
  const d = new Date()
  if (key === 'day') d.setHours(0, 0, 0, 0)
  else if (key === 'week') d.setDate(d.getDate() - 7)
  else if (key === 'month') d.setMonth(d.getMonth() - 1)
  else if (key === 'year') d.setFullYear(d.getFullYear() - 1)
  else return undefined
  return d.toISOString()
}

// A result's date, in the reader's time zone (lib/clock): every one has its day, this week's too (0.9.15)
function when(iso: string) {
  const d = new Date(iso)
  const days = dayOf(Date.now()) - dayOf(iso)
  const time = clockTime(d)
  if (days === 0) return i18n.t('Today, {{time}}', { time })
  if (days === 1) return i18n.t('Yesterday, {{time}}', { time })
  return d.getFullYear() === new Date().getFullYear() ? i18n.t('{{date}}, {{time}}', { date: shortDate(d), time }) : shortDateYear(d)
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The text around the first match, with each word's matching start marked. */
function Snippet({ text, terms }: { text: string; terms: string[] }) {
  const pattern = terms.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${terms.map(escapeRe).join('|')})`, 'giu') : null
  let shown = text
  if (pattern && text.length > 240) {
    const first = text.search(pattern)
    const from = Math.max(0, first - 80)
    shown = `${from > 0 ? '…' : ''}${text.slice(from, from + 240)}${from + 240 < text.length ? '…' : ''}`
  } else if (text.length > 240) {
    shown = `${text.slice(0, 240)}…`
  }
  if (!pattern) return <>{shown}</>
  const parts: ReactNode[] = []
  let last = 0
  for (const m of shown.matchAll(pattern)) {
    const at = m.index ?? 0
    if (at > last) parts.push(shown.slice(last, at))
    parts.push(<mark key={at} className="rounded-3 bg-[rgb(var(--mark))] px-px text-ink">{m[0]}</mark>)
    last = at + m[0].length
  }
  parts.push(shown.slice(last))
  return <>{parts}</>
}

// Recent searches, per server or conversation, on this device.
const recentKey = (scopeId: string) => `slandr:recent-searches:${scopeId}`
function readRecent(scopeId: string): string[] {
  try { return JSON.parse(localStorage.getItem(recentKey(scopeId)) ?? '[]') } catch { return [] }
}
function remember(scopeId: string, q: string) {
  const list = [q, ...readRecent(scopeId).filter((x) => x !== q)].slice(0, 5)
  try { localStorage.setItem(recentKey(scopeId), JSON.stringify(list)) } catch { /* private mode */ }
}

/** A filter chip with a menu of choices (From, In channel, Date). */
export function ChipMenu({ label, active, options, value, onPick }: {
  label: string
  active: boolean
  options: { key: string; label: string }[]
  value: string
  onPick: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const popup = useKeptInside<HTMLDivElement>(open)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  return (
    <div ref={ref} className="relative shrink-0">
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex h-11 items-center gap-1 sm:gap-1.5 whitespace-nowrap rounded-pill border px-3 sm:px-3.5 text-[13px] md:h-9 ${active ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div ref={popup} data-leave className="absolute left-0 top-[52px] z-30 md:top-11">
          <div ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setOpen(false))} role="menu" aria-label={label} className="max-h-72 w-60 overflow-y-auto rounded-2xl border border-edge bg-surface p-1.5 shadow-lift-1 animate-from-top">
            {options.map((o) => (
              <button key={o.key} role="menuitemradio" aria-checked={o.key === value} onClick={() => { onPick(o.key); setOpen(false) }}
                className={`flex h-10 w-full items-center rounded-10 px-3 text-left text-sm ${o.key === value ? 'bg-selected font-semibold' : 'row-bar hover:bg-hover'}`}>
                <span className="truncate">{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The From filter in a server (0.9.0): a search over its people rather than
 * a menu of everyone, since a large server has too many to list.
 */
export function FromPerson({ serverId, label, value, me, onPick }: { serverId: string; label: string; value: string; me: string | undefined; onPick: (id: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const popup = useKeptInside<HTMLDivElement>(open)
  const { results, loading } = useMemberSearch(serverId, query, { limit: 8, enabled: open })
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  const pick = (id: string) => { onPick(id); setOpen(false); setQuery('') }
  return (
    <div ref={ref} className="relative shrink-0">
      <button aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex h-11 items-center gap-1 sm:gap-1.5 whitespace-nowrap rounded-pill border px-3 sm:px-3.5 text-[13px] md:h-9 ${value ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div ref={popup} data-leave className="absolute left-0 top-[52px] z-30 md:top-11">
          <div role="dialog" aria-label={t('From whom')} className="w-64 rounded-2xl border border-edge bg-surface p-1.5 shadow-lift-1 animate-from-top">
            <input autoFocus aria-label={t('Search people')} placeholder={t('Search by name')} value={query} onChange={(e) => setQuery(e.target.value)}
              className="mb-1 h-9 w-full rounded-10 border border-edge bg-surface px-3 text-sm outline-none focus:border-accent" />
            {/* Toggle buttons in a group (0.9.18, 5d): they were menu items with no menu around them, in a dialog */}
            <div role="group" aria-label={t('People')} className="max-h-64 overflow-y-auto">
              <button type="button" aria-pressed={!value} onClick={() => pick('')}
                className={`flex h-10 w-full items-center rounded-10 px-3 text-left text-sm ${!value ? 'bg-selected font-semibold' : 'row-bar hover:bg-hover'}`}>{t('Anyone')}</button>
              {results.map((m) => (
                <button type="button" key={m.id} aria-pressed={m.id === value} onClick={() => pick(m.id)}
                  className={`flex h-10 w-full items-center gap-2.5 rounded-10 px-2.5 text-left text-sm ${m.id === value ? 'bg-selected font-semibold' : 'row-bar hover:bg-hover'}`}>
                  <Avatar id={m.id} name={m.name} image={m.image} size={24} />
                  <span className="truncate">{m.id === me ? t('{{name}} (you)', { name: m.name }) : m.name}</span>
                </button>
              ))}
              {results.length === 0 && <p className="px-3 py-2 text-sm text-muted">{loading ? t('Looking…') : t('Nobody by that name.')}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SearchView({ scope }: { scope: Scope }) {
  // Results that stay open name their days again at midnight, and their times when the time zone moves (0.9.18)
  useToday()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user?.id)
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const from = params.get('from') ?? ''
  const inChannel = params.get('in') ?? ''
  const has = (['link', 'file', 'image'] as const).find((h) => h === params.get('has')) ?? ''
  const date = params.get('date') ?? ''
  // Everything, or only pages or messages (0.7.4)
  const kind = (['pages', 'messages'] as const).find((k) => k === params.get('kind')) ?? ''
  const [text, setText] = useState(q)
  const [page, setPage] = useState<SearchPage | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const scopeId = scope.kind === 'server' ? scope.serverId : scope.channelId
  const base = scope.kind === 'server' ? `/api/servers/${scope.serverId}/search` : `/api/dms/${scope.channelId}/search`
  const searching = q.trim() !== '' || !!from || !!inChannel || !!has || !!date
  // The people the results mention, from the people cache (0.9.0)
  const peopleIds = useMemo(() => peopleIn(page?.results ?? []), [page])
  const memberById = useMembers(scope.kind === 'server' ? scope.serverId : '', peopleIds)
  const fromMember = useMember(scope.kind === 'server' ? scope.serverId : '', scope.kind === 'server' ? from : undefined)

  const set = (key: string, value: string) => setParams((p) => {
    const next = new URLSearchParams(p)
    if (value) next.set(key, value); else next.delete(key)
    return next
  }, { replace: true })

  // Typing searches as you go (after a pause).
  // (called off by Enter, which searches now, and by opening a result: the address it sets late would bring the search back.
  // Anything else that was opened meanwhile, a channel in the list, has moved the address already while this still shows)
  const typing = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => {
    if (text === q) return
    const here = window.location.pathname
    typing.current = setTimeout(() => { if (window.location.pathname === here) set('q', text) }, 300)
    return () => clearTimeout(typing.current)
  }, [text]) // eslint-disable-line react-hooks/exhaustive-deps

  const query = (before?: string) => {
    const p = new URLSearchParams({ q, limit: '25' })
    if (from) p.set('authorId', from)
    if (inChannel) p.set('channelId', inChannel)
    if (has) p.set('has', has)
    const after = afterOf(date)
    if (after) p.set('after', after)
    if (before) p.set('before', before)
    return `${base}?${p}`
  }

  useEffect(() => {
    if (!searching) { setPage(null); return }
    let current = true
    setError('')
    api.get<SearchPage>(query())
      .then((r) => current && setPage(r))
      .catch(() => current && setError(t('Search failed. Try again.')))
    return () => { current = false }
  }, [base, q, from, inChannel, has, date]) // eslint-disable-line react-hooks/exhaustive-deps

  // (0.9.2 to 0.10.2 searched an encrypted conversation on this device too. Encrypted messages aren't in this version
  // (1.0.0): a search finds what the instance holds in the clear, and leaves out encrypted messages, as it always did)
  const results = page?.results ?? []
  const total = page?.total ?? 0

  const loadMore = async () => {
    if (!page) return
    setMore(true)
    try {
      const next = await api.get<SearchPage>(query(page.results[page.results.length - 1]?.id))
      setPage({ ...next, pages: page.pages, results: [...page.results, ...next.results] })
    } finally {
      setMore(false)
    }
  }

  const open = (r: SearchResult) => {
    clearTimeout(typing.current)
    if (q.trim()) remember(scopeId, q.trim())
    if (scope.kind === 'dm') return navigate(`/dms/${r.channelId}?message=${r.id}`)
    const thread = r.parentId ? `thread=${r.parentId}&` : ''
    navigate(`/channels/${scope.serverId}/${r.channelId}?${thread}message=${r.id}`)
  }

  const openPage = (p: PageHit) => {
    clearTimeout(typing.current)
    if (q.trim()) remember(scopeId, q.trim())
    if (scope.kind === 'server') navigate(`/channels/${scope.serverId}/${p.channelId}?page=${p.id}`)
  }
  const plain = (r: SearchResult) => plainText(r.content, r.mentions, memberById)
  const fromName = scope.kind === 'server' ? fromMember?.name : scope.people.find((p) => p.id === from)?.name
  const channelName = scope.kind === 'server' ? scope.channels.find((c) => c.id === inChannel)?.name : undefined
  const recent = readRecent(scopeId)
  const label = scope.kind === 'server' ? t('Search {{server}}', { server: scope.name }) : t('Search this conversation')
  useTitle(q.trim() ? t('“{{query}}”', { query: q.trim() }) : t('Search'), scope.name)
  // How many were found, for what and where: a server's, or a conversation's
  const found = total + (page?.pages?.length ?? 0)
  const typed = q.trim()
  const resultsLine = scope.kind === 'server'
    ? typed
      ? <Trans t={t} count={found} tOptions={{ defaultValue_one: '{{count}} result for <2>“{{query}}”</2> in {{server}}' }}>{{ count: found }} results for <strong className="text-ink">“{{ query: typed }}”</strong> in {{ server: scope.name }}</Trans>
      : t('{{count}} results in {{server}}', { count: found, server: scope.name, defaultValue_one: '{{count}} result in {{server}}' })
    : typed
      ? <Trans t={t} count={found} tOptions={{ defaultValue_one: '{{count}} result for <2>“{{query}}”</2> with {{name}}' }}>{{ count: found }} results for <strong className="text-ink">“{{ query: typed }}”</strong> with {{ name: scope.name }}</Trans>
      : t('{{count}} results with {{name}}', { count: found, name: scope.name, defaultValue_one: '{{count}} result with {{name}}' })

  const desktop = useDesktop()
  const back = (
    <Link to={scope.back} aria-label={t('Back to {{name}}', { name: scope.name })}
      className="flex h-11 w-fit shrink-0 items-center gap-1.5 rounded-pill px-3 text-sm font-medium text-ink no-underline hover:bg-hover md:-ml-3.5 md:mb-2 md:px-3.5">
      <BackChevron size={desktop ? 18 : 22} />
      <span className="hidden md:inline">{t('Back to {{name}}', { name: scope.name })}</span>
    </Link>
  )
  const field = (
    <label className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:mb-4">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <span className="sr-only">{label}</span>
      <input type="search" autoFocus value={text} placeholder={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { clearTimeout(typing.current); set('q', text); if (text.trim()) remember(scopeId, text.trim()) } }}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted" />
    </label>
  )

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <h1 className="sr-only">{t('Search')}</h1>
      {!desktop && <header className="chat-head cast-down-phone flex h-16 shrink-0 items-center gap-3 pl-2 pr-4">{back}{field}</header>}
      <CallBanner />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[760px] px-4 pb-16 pt-6 md:px-6 md:pt-[22px]">
          {desktop && <>{back}{field}</>}
          <div className="mb-5 flex flex-wrap items-center gap-1.5 sm:gap-2">
            {scope.kind === 'server' && (
              <ChipMenu label={channelName ? t('In: {{channel}}', { channel: `#${channelName}` }) : t('All channels')} active={!!inChannel} value={inChannel}
                options={[{ key: '', label: t('All channels') }, ...scope.channels.map((c) => ({ key: c.id, label: c.type === 'pages' ? c.name : `#${c.name}` }))]}
                onPick={(k) => set('in', k)} />
            )}
            {scope.kind === 'server'
              ? <FromPerson serverId={scope.serverId} label={fromName ? t('From: {{name}}', { name: fromName }) : t('From')} value={from} me={me} onPick={(k) => set('from', k)} />
              : <ChipMenu label={fromName ? t('From: {{name}}', { name: fromName }) : t('From')} active={!!from} value={from}
                  options={[{ key: '', label: t('Anyone') }, ...scope.people.map((p) => ({ key: p.id, label: p.id === me ? t('{{name}} (you)', { name: p.name }) : p.name }))]}
                  onPick={(k) => set('from', k)} />}
            <ChipMenu label={has ? t('Has: {{kind}}', { kind: has }) : t('Has')} active={!!has} value={has}
              options={[{ key: '', label: t('Anything') }, { key: 'link', label: t('A link') }, { key: 'file', label: t('A file') }, { key: 'image', label: t('An image') }]}
              onPick={(k) => set('has', k)} />
            <ChipMenu label={date ? t('Date: {{date}}', { date: t(DATES.find((d) => d.key === date)?.label ?? '') }) : t('Date')} active={!!date} value={date}
              options={DATES.map((d) => ({ key: d.key, label: t(d.label) }))} onPick={(k) => set('date', k)} />
          </div>

          {!searching ? (
            <>
              {recent.length > 0 && (
                <section aria-labelledby="recent-heading" className="mb-8">
                  <h2 id="recent-heading" className="px-1 pb-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Recent searches')}</h2>
                  {recent.map((r) => (
                    <button key={r} onClick={() => { setText(r); set('q', r) }} className="flex h-12 w-full items-center gap-3 rounded-10 px-2 text-left text-[15px] row-bar hover:bg-hover">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></svg>
                      {r}
                    </button>
                  ))}
                </section>
              )}
              <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Narrow it down')}</h2>
              <div className="rounded-14 bg-sidebar px-4 py-3.5 text-sm leading-7 text-ink-soft">
                <div><Trans t={t}><strong className="font-semibold text-ink">from:</strong>name finds messages someone sent</Trans></div>
                {scope.kind === 'server' && <div><Trans t={t}><strong className="font-semibold text-ink">in:</strong>channel searches one channel</Trans></div>}
                <div><Trans t={t}><strong className="font-semibold text-ink">has:</strong>link, <strong className="font-semibold text-ink">has:</strong>file or <strong className="font-semibold text-ink">has:</strong>image finds messages with one</Trans></div>
              </div>
            </>
          ) : error ? (
            <p role="alert" className="text-sm text-danger">{error}</p>
          ) : !page ? (
            <div className="loading">{t('Searching…')}</div>
          ) : total === 0 && !page.pages?.length ? (
            <div className="px-3 py-10 text-center">
              <p role="status" className="mb-1.5 font-display text-[22px] font-semibold">{t('Nothing found')}</p>
              <p className="text-[15px] text-muted">{t('Try fewer words, or remove a filter.')}</p>
            </div>
          ) : (
            <>
              <p role="status" className="mb-3 text-sm text-muted">
                {resultsLine}
              </p>
              {!!page.pages?.length && (
                <div role="group" aria-label={t('Show')} className="mb-1 flex flex-wrap gap-1.5 sm:gap-2">
                  {([['', t('Everything')], ['pages', t('Pages')], ['messages', t('Messages')]] as const).map(([k, label]) => (
                    <button key={k} aria-pressed={kind === k} onClick={() => set('kind', k)}
                      className={`h-11 rounded-pill border px-3 sm:px-3.5 text-[13px] md:h-9 ${kind === k ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>{label}</button>
                  ))}
                </div>
              )}
              {!!page.pages?.length && kind !== 'messages' && (
                <section aria-labelledby="page-hits">
                  <h2 id="page-hits" className="mb-2.5 mt-5 flex items-baseline gap-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Pages')} <span className="font-normal normal-case tracking-normal">{page.pages.length}</span></h2>
                  <ul className="space-y-2.5">
                    {page.pages.map((p) => (
                      <li key={p.id}>
                        <button onClick={() => openPage(p)} className="glow flex w-full items-start gap-3.5 rounded-14 border border-line bg-surface px-[18px] py-4 text-left hover:bg-hover/60">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-selected text-ink-soft"><BookIcon size={18} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="mb-0.5 flex flex-wrap items-baseline gap-x-2.5">
                              <span className="font-display text-[19px] font-semibold"><Snippet text={p.title} terms={page.terms} /></span>
                              <span className="text-[13px] text-muted">{t('in {{channel}}', { channel: p.channelName })}{p.updatedBy && ` · ${t('edited by {{name}} {{when}}', { name: p.updatedBy, when: when(p.updatedAt) })}`}</span>
                            </span>
                            {p.snippet && <span className="block break-words text-[15px] leading-normal"><Snippet text={p.snippet} terms={page.terms} /></span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {!!page.pages?.length && kind !== 'pages' && total > 0 && (
                <h2 className="mb-2.5 mt-6 flex items-baseline gap-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Messages')} <span className="font-normal normal-case tracking-normal">{page.total}{page.totalCapped && '+'}</span></h2>
              )}
              {kind !== 'pages' && <ul className="space-y-2.5">
                {results.map((r) => {
                  const name = r.author?.name ?? r.importedAuthor ?? t('Deleted User')
                  return (
                    <li key={r.id}>
                      <button onClick={() => open(r)} className="glow flex w-full items-start gap-3.5 rounded-14 border border-line bg-surface px-[18px] py-4 text-left hover:bg-hover/60">
                        <Avatar id={r.authorId} name={r.author ? name : '?'} image={r.author?.image} size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="mb-0.5 flex flex-wrap items-baseline gap-x-2.5">
                            <span className="text-[15px] font-semibold">{name}</span>
                            <time className="text-[13px] text-muted" dateTime={r.createdAt} title={dateTimeWords(r.createdAt)}>{when(r.createdAt)}</time>
                            {scope.kind === 'server' && <span className="text-[13px] text-muted">{r.parentId ? t('in {{channel}}, in a thread', { channel: `#${r.channelName}` }) : t('in {{channel}}', { channel: `#${r.channelName}` })}</span>}
                          </span>
                          {r.content && <span className="block whitespace-pre-wrap break-words text-[15px] leading-normal"><Snippet text={plain(r)} terms={page.terms} /></span>}
                          {r.forward && <span className="mt-0.5 block whitespace-pre-wrap break-words border-l-2 border-line pl-2.5 text-sm leading-normal text-ink-soft line-clamp-3">{t('Forwarded from {{name}}: {{text}}', { name: r.forward.author?.name ?? r.forward.authorName, text: markdownToPlain(r.forward.content) })}</span>}
                          {!!r.attachments?.length && (
                            <span className="mt-1 block truncate text-[13px] text-muted">{`📎 ${labelList(r.attachments.map((a) => a.filename))}`}</span>
                          )}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>}
              {page.hasMore && kind !== 'pages' && (
                <div className="mt-4 flex justify-center">
                  <button onClick={() => void loadMore()} disabled={more} className="h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-60 md:h-10">
                    {more ? t('Loading…') : t('More results')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}

/** /servers/:serverId/search (3.4) */
export function ServerSearch() {
  const { serverId = '' } = useParams()
  const { channels, missing } = useServerData(serverId)
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const scope = useMemo<Scope | null>(() => {
    if (!server) return null
    const last = lastChannel()
    return {
      kind: 'server', serverId, name: server.name,
      back: last?.serverId === serverId ? `/channels/${serverId}/${last.channelId}` : `/channels/${serverId}`,
      channels: (channels ?? []).filter((c) => c.type === 'text' || c.type === 'pages').map((c) => ({ id: c.id, name: c.name, type: c.type })),
    }
  }, [server, serverId, channels])
  if (missing) return <NotFoundPage />
  return (
    <AppShell serverId={serverId} bare>
      <ChannelSidebar serverId={serverId} />
      {scope ? <SearchView scope={scope} /> : <SearchBones />}
    </AppShell>
  )
}

// The search page before it knows where it searches: its title, its box and a few results
function SearchBones() {
  const { t } = useTranslation()
  return (
    <Bones label={t('Loading search')} className="min-w-0 flex-1 px-4 py-6 md:px-9">
      <Bone className="h-6 w-56 max-w-full" />
      <Bone className="mt-5 h-12 max-w-[640px] rounded-pill" />
      <div className="mt-6 max-w-[640px]"><BoneRows rows={3} row="min-h-[72px] items-center gap-3.5 py-2.5" /></div>
    </Bones>
  )
}

/** /dms/:channelId/search (2.3) */
export function DmSearch() {
  const { channelId = '' } = useParams()
  const me = useAuthStore((s) => s.user)!
  const [person, setPerson] = useState<DmPerson | null>(null)
  const [group, setGroup] = useState<{ name: string; people: DmPerson[] } | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    api.get<{ person: DmPerson | null; group: { name: string; people: DmPerson[] } | null }>(`/api/dms/${channelId}`)
      .then((r) => { setPerson(r.person); setGroup(r.group) })
      .catch(() => setMissing(true))
  }, [channelId])
  const scope = useMemo<Scope | null>(() => group ? {
    kind: 'dm', channelId, name: groupTitle({ name: group.name, people: group.people.filter((p) => p.id !== me.id) }), back: `/dms/${channelId}`,
    people: group.people.map((p) => ({ id: p.id, name: p.name })),
  } : person && {
    kind: 'dm', channelId, name: person.name, back: `/dms/${channelId}`,
    people: [{ id: person.id, name: person.name }, { id: me.id, name: me.name }],
  }, [person, group, channelId, me.id, me.name])
  if (missing) return <NotFoundPage />
  return (
    <AppShell bare>
      <DmSidebar me={me.id} />
      {scope ? <SearchView scope={scope} /> : <SearchBones />}
    </AppShell>
  )
}
