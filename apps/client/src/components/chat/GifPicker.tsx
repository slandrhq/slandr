import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { api, ApiError, inBackground } from '../../lib/api'
import { useGifStore, type Gif, type KlipyGif } from '../../stores/gifStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { AnimImg } from '../ui/AnimImg'
import { EmptyState } from '../ui/EmptyState'
import { Bone, Bones, useSettle } from '../ui/Bones'
import { primaryButton } from '../ui/Modal'

// i18n-english: Klipy's attribution, as its terms ask for it
const KLIPY_ATTRIBUTION = 'POWERED BY KLIPY'

type Tab = 'mine' | 'server' | 'search'

/** Two columns of GIFs, shortest column first. */
function Columns<T extends { id: string; width: number; height: number }>({ items, render, first, settling }: { items: T[]; render: (g: T) => React.ReactNode; first?: React.ReactNode; settling?: boolean }) {
  const cols: T[][] = [[], []]
  const heights = [first ? 120 : 0, 0]
  for (const g of items) { const i = heights[0] <= heights[1] ? 0 : 1; cols[i].push(g); heights[i] += g.height / g.width }
  return (
    <div className={`grid grid-cols-2 items-start gap-2 ${settling ? 'settle-rows' : ''}`}>
      {cols.map((col, i) => <div key={i} className="flex flex-col gap-2">{i === 0 && first}{col.map(render)}</div>)}
    </div>
  )
}

/** A GIF from Klipy: its place, shimmering, until the picture is here, then the picture (0.9.16). */
function KlipyTile({ gif, onPick }: { gif: KlipyGif; onPick: (url: string) => void }) {
  const { t } = useTranslation()
  const [shown, setShown] = useState(false)
  return (
    <button type="button" onClick={() => onPick(gif.url)} aria-label={gif.title ? t('Send {{name}}', { name: gif.title }) : t('Send this GIF')}
      className={`block w-full overflow-hidden rounded-10 ${shown ? 'bg-selected' : 'bone'}`} style={{ aspectRatio: `${gif.width} / ${gif.height}` }}>
      <img referrerPolicy="no-referrer" src={gif.preview} alt={gif.title} loading="lazy" onLoad={() => setShown(true)}
        className={`h-full w-full object-cover ${shown ? '' : 'opacity-0'}`} />
    </button>
  )
}

/**
 * The GIF picker (0.7.7): your GIFs (saved from messages, or uploaded), the
 * server's own, and Klipy search when this instance has it. Picking one
 * sends it. Search says which channel it's for: the server answers by the
 * Admin's GIF ratings, or R in a channel marked 18 and over (0.9.14).
 */
export function GifPicker({ serverId, channelId, onPick }: { serverId?: string; channelId?: string; onPick: (url: string) => void }) {
  const { t } = useTranslation()
  const { mine, loadMine, upload, remove } = useGifStore()
  const serverGifs = useGifStore((s) => (serverId ? s.byServer[serverId] : undefined))
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const searchOn = useInstanceStore((s) => !!s.info?.gifSearch)
  const [tab, setTab] = useState<Tab>('mine')
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<KlipyGif[] | null>(null)
  // Skeletons (0.9.13): the two columns while your GIFs or the server's are on their way
  const settlingMine = useSettle(tab === 'mine' ? mine !== null : true)
  const settlingServer = useSettle(tab === 'server' ? !!serverGifs : true)
  const gifBones = (
    <Bones label={t('Loading GIFs')}>
      <div className="grid grid-cols-2 items-start gap-2">
        <div className="flex flex-col gap-2"><Bone className="h-[120px] rounded-10" /><Bone className="h-[90px] rounded-10" /></div>
        <div className="flex flex-col gap-2"><Bone className="h-[90px] rounded-10" /><Bone className="h-[120px] rounded-10" /></div>
      </div>
    </Bones>
  )
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  // Klipy's answers while the picker is open, by what was searched: Search's first page is asked for as it opens
  const answers = useRef(new Map<string, Promise<KlipyGif[]>>())
  const ask = (q: string) => {
    const key = `${channelId ?? ''} ${q}`
    let answer = answers.current.get(key)
    if (!answer) {
      answer = api.get<{ gifs: KlipyGif[] }>(`/api/gifs/search?q=${encodeURIComponent(q)}${channelId ? `&channelId=${channelId}` : ''}`).then((r) => r.gifs)
      answer.catch(() => answers.current.delete(key))
      answers.current.set(key, answer)
    }
    return answer
  }
  const asked = useRef(ask)
  asked.current = ask
  useEffect(() => { if (!mine) inBackground(loadMine()) }, [mine, loadMine])
  useEffect(() => { if (serverId && !serverGifs) inBackground(useGifStore.getState().loadServer(serverId)) }, [serverId, serverGifs])
  useEffect(() => { if (searchOn) asked.current('').catch(() => { /* said when Search is opened */ }) }, [searchOn])
  // Search as you type, a moment after you stop; what's been asked already, at once.
  useEffect(() => {
    if (tab !== 'search') return
    let live = true
    const q = query.trim()
    const wait = setTimeout(() => {
      asked.current(q).then((gifs) => { if (live) { setFound(gifs); setError('') } })
        .catch((err) => { if (live) setError(err instanceof ApiError ? err.message : i18n.t('Search didn’t work.')) })
    }, q && !answers.current.has(`${channelId ?? ''} ${q}`) ? 300 : 0)
    return () => { live = false; clearTimeout(wait) }
  }, [tab, query, channelId])

  const tabs: { id: Tab; label: string }[] = [
    { id: 'mine', label: t('Your GIFs') },
    ...(serverId ? [{ id: 'server' as const, label: serverName ?? t('This server') }] : []),
    ...(searchOn ? [{ id: 'search' as const, label: t('Search') }] : []),
  ]
  const tile = (g: Gif, removable: boolean) => (
    <div key={g.id} className="group relative">
      <button type="button" onClick={() => onPick(`${window.location.origin}${g.url}`)} aria-label={g.alt ? t('Send {{name}}', { name: g.alt }) : t('Send this GIF')}
        className="block w-full overflow-hidden rounded-10 bg-selected" style={{ aspectRatio: `${g.width} / ${g.height}` }}>
        <AnimImg src={g.url} alt={g.alt ?? ''} className="h-full w-full object-cover" />
      </button>
      {removable && (
        <button type="button" onClick={() => void remove(g.id)} aria-label={t('Remove from your GIFs')} title={t('Remove from your GIFs')}
          className="absolute right-1.5 top-1.5 hidden h-8 w-8 items-center justify-center rounded-pill bg-black/60 text-white group-hover:flex focus-visible:flex">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      )}
    </div>
  )
  const uploadTile = (
    <button type="button" onClick={() => picker.current?.click()}
      className="flex h-[110px] flex-col items-center justify-center gap-1.5 rounded-10 border-2 border-dashed border-faint text-sm font-semibold text-ink-soft hover:bg-hover">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
      {t('Upload a GIF')}
    </button>
  )

  return (
    <div role="dialog" aria-label={t('GIFs')} className="flex w-[440px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-edge bg-surface shadow-lift-1">
      <div role="tablist" aria-label={t('GIFs')} className="flex gap-1 border-b border-line px-2.5 pt-2">
        {tabs.map((one) => (
          <button key={one.id} role="tab" aria-selected={tab === one.id} onClick={() => setTab(one.id)}
            className={`h-11 max-w-[45%] truncate border-b-2 px-3 text-[15px] font-semibold ${tab === one.id ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}>{one.label}</button>
        ))}
      </div>
      {tab === 'search' && (
        <div className="px-3 pt-3">
          <label className="flex h-11 items-center gap-2 rounded-xl border-2 border-accent bg-panel px-3">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <span className="sr-only">{t('Search Klipy')}</span>
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search KLIPY')} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted" />
          </label>
        </div>
      )}
      {/* Shorter in a short window, so the picker still fits between the message box and the header. */}
      <div className="h-[clamp(140px,calc(100vh-330px),380px)] overflow-y-auto p-3">
        {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
        {tab === 'mine' && (mine === null ? gifBones : mine.length === 0 ? (
          <EmptyState compact title={t('No saved GIFs yet')}
            action={<button type="button" onClick={() => picker.current?.click()} className={primaryButton}>{t('Upload a GIF')}</button>}>
            {t('Point at any GIF in a message and press its star to keep it here, on all your devices. Or upload your own.')}
          </EmptyState>
        ) : <Columns items={mine} first={uploadTile} render={(g) => tile(g, true)} settling={settlingMine} />)}
        {tab === 'server' && (!serverGifs ? gifBones : serverGifs.length === 0
          ? <EmptyState compact title={serverName ? t('{{server}} has no GIFs of its own yet', { server: serverName }) : t('This server has no GIFs of its own yet')}>{t('People with Manage emoji and GIFs add them in Server settings.')}</EmptyState>
          : <Columns items={serverGifs} render={(g) => tile(g, false)} settling={settlingServer} />)}
        {tab === 'search' && (found === null ? (error ? null : gifBones) : found.length === 0 ? <p className="text-sm text-muted">{t('Nothing found for “{{query}}”.', { query })}</p> : (
          <Columns items={found} render={(g) => <KlipyTile key={g.id} gif={g} onPick={onPick} />} />
        ))}
      </div>
      {tab === 'search' && (
        <div className="flex h-11 items-center gap-2 border-t border-line px-4 text-xs text-muted">
          <span className="font-bold tracking-[.08em] text-ink-soft">{KLIPY_ATTRIBUTION}</span>
          <span className="flex-1" />
          <span>{t('Searched through {{host}}; picked GIFs load from Klipy', { host: window.location.hostname })}</span>
        </div>
      )}
      <input ref={picker} type="file" accept="image/gif,image/webp,image/png" className="sr-only"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f).catch((err) => setError(err instanceof ApiError ? err.message : t('That didn’t upload.'))) }} />
    </div>
  )
}
