import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Permissions, type MediaItem, type MediaPage, type MediaView } from '@slandr/shared'
import { api, ApiError } from '../lib/api'
import { authClient } from '../lib/auth-client'
import { lastChannel } from '../lib/lastChannel'
import { useTitle } from '../lib/title'
import { useDesktop } from '../lib/media'
import { useBlur, useRevealed } from '../lib/sensitive'
import { clockTime, dayName, dayOf, formatLocale, labelList, shape, stamp, useToday } from '../lib/clock'
import type { ChatMessage } from '../lib/types'
import { useAuthStore } from '../stores/authStore'
import { threadKey, useMessageStore } from '../stores/messageStore'
import { useChannelCan, useLooksOnly, useServerStore } from '../stores/serverStore'
import { AppShell } from '../components/layout/AppShell'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { CallBanner } from '../components/voice/CallBanner'
import { BlurredPicture, Dots, HidePill, Key, SensitiveCover, ViewerFrame, ViewerLink } from '../components/chat/Viewer'
import { LengthMark, PlayMark, clock } from '../components/chat/VideoPlayer'
import { Reactions } from '../components/chat/Reactions'
import { RichText } from '../components/chat/RichText'
import { ReportDialog } from '../components/dialogs/ReportDialog'
import { gridColumns, masonryColumns, useWidth, ViewSwitch, VIEWS } from '../components/forum/Gallery'
import { ICON, MediaIcon } from '../components/forum/parts'
import { Avatar } from '../components/ui/Avatar'
import { BackChevron } from '../components/ui/BackChevron'
import { Bone, Bones } from '../components/ui/Bones'
import { EmptyState } from '../components/ui/EmptyState'
import { Masonry } from '../components/ui/Masonry'
import { Sheet } from '../components/ui/Sheet'
import { radioKeys } from '../components/ui/Choice'
import { secondaryButton } from '../components/ui/Modal'
import NotFoundPage from './NotFound'
import { useServerData } from './Channel'
import { ChipMenu, FromPerson } from './Search'
import { useMember } from '../lib/people'

/*
 * The Media view (0.9.18, boards 18.38, 18.41, 18.47): every picture in a server's channels you can read, newest first,
 * in day groups (Today, Yesterday, Earlier this week, then months, in your time zone), as masonry (each picture at its
 * shape, into the shortest column) or a square grid; which one is yours, the same in every server. A channel and a
 * person narrow it, in the address (?in=, ?from=). A picture opens in the gallery's viewer: ← and → step through
 * Media's order, and the side says who, where and when, with Jump to message (into its thread for a reply) or, for a
 * gallery post's picture, Open the post. Videos too (0.9.18, an MP4 or WebM the server copied: its cover, a play mark and
 * its length; it plays in the viewer), and a Kind filter (?kind=); a GIF from the picker is a link, not a file.
 */

const MEDIA_VIEWS_SHOWN = VIEWS.filter((v) => v.value === 'masonry' || v.value === 'grid') as { value: MediaView; label: string; path: string }[]
const GAP_DESKTOP = 16, GAP_PHONE = 10

// The day groups' month names: from a day's number (UTC days, lib/clock's dayOf), so read in UTC (in the app's language, 0.9.20)
const monthName = shape({ month: 'long', timeZone: 'UTC' })
const monthNameYear = shape({ month: 'long', year: 'numeric', timeZone: 'UTC' })
// The first day of a week where you are (1 Monday … 7 Sunday), by the app's language (0.9.20; the browser's before it says),
// where the browser can say; Sunday otherwise
const weekStarts = new Map<string, number>()
function weekStart(): number {
  const tag = formatLocale() ?? navigator.language
  let first = weekStarts.get(tag)
  if (first !== undefined) return first
  try {
    const locale = new Intl.Locale(tag) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
    first = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 7
  } catch { first = 7 }
  weekStarts.set(tag, first)
  return first
}

/** The group a picture's day goes in, from today's number and its own: Today, Yesterday, Earlier this week, or its month. */
export function dayGroup(day: number, today: number): { key: string; label: string } {
  const behind = today - day
  if (behind <= 0) return { key: 'today', label: i18n.t('Today') }
  if (behind === 1) return { key: 'yesterday', label: i18n.t('Yesterday') }
  // Days since the week began (1970-01-01, day 0, was a Thursday: 4 counting Sunday as 0)
  const weekday = ((today + 4) % 7) || 7 // 1 Monday … 7 Sunday
  const intoWeek = (weekday - weekStart() + 7) % 7
  if (behind <= intoWeek) return { key: 'week', label: i18n.t('Earlier this week') }
  const d = new Date(day * 86_400_000), now = new Date(today * 86_400_000)
  return { key: `m${d.getUTCFullYear()}-${d.getUTCMonth()}`, label: d.getUTCFullYear() === now.getUTCFullYear() ? monthName(d) : monthNameYear(d) }
}

type Tile = { id: string; item: MediaItem; at: number }

const nameOf = (m: MediaItem['message']) => m.author?.name ?? m.importedAuthor ?? i18n.t('Deleted User')
const when = (iso: string) => i18n.t('{{day}} at {{time}}', { day: dayName(iso), time: clockTime(iso) })

/** A picture in the list: whole at its shape or cropped square, blurred while Sensitive; who, where and when on a point or a focus. */
function MediaTile({ tile, square, where, onOpen }: { tile: Tile; square: boolean; where: string; onOpen: () => void }) {
  const { t } = useTranslation()
  const { attachment: a, message: m } = tile.item
  const name = nameOf(m)
  const { blurred, revealed } = useBlur(m.id, m.sensitive)
  const show = useRevealed((s) => s.show), hide = useRevealed((s) => s.hide)
  const ratio = a.width && a.height ? a.width / a.height : 1
  const time = dayOf(m.createdAt) === dayOf(Date.now()) ? clockTime(m.createdAt) : stamp(m.createdAt)
  // A blurred picture's description waits for Show, as in chat and the viewer
  const what = m.post?.title
    ? a.video ? t('{{title}}: a video from {{name}} in {{where}}', { title: m.post.title, name, where }) : t('{{title}}: a picture from {{name}} in {{where}}', { title: m.post.title, name, where })
    : a.video ? t('A video from {{name}} in {{where}}', { name, where }) : t('A picture from {{name}} in {{where}}', { name, where })
  const said = labelList([what, when(m.createdAt), ...(a.video ? [clock(a.video.duration)] : []), ...(m.forwardedFrom ? [t('forwarded from {{name}}', { name: m.forwardedFrom })] : []), ...(m.sensitive ? [t('sensitive')] : [])])
  const label = a.altText && !blurred ? t('{{label}}. {{alt}}', { label: said, alt: a.altText }) : said
  return (
    <div className="glow group relative overflow-hidden rounded-14 bg-hover" style={{ aspectRatio: square ? '1' : String(ratio) }}>
      {/* Its small copy, never the file; a Sensitive one's only blurred, until Show */}
      {blurred ? <BlurredPicture image={a} className="absolute inset-0 h-full w-full" />
        : <img src={a.previewUrl ?? a.url} alt="" loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
      {a.video && !blurred && <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center"><PlayMark size={square ? 40 : 48} /></span>}
      {a.video && !blurred && <LengthMark seconds={a.video.duration} className="right-2 top-2" />}
      <button type="button" onClick={onOpen} aria-label={label} className="absolute inset-0 z-[1] rounded-14 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent" />
      {!blurred && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] truncate bg-[linear-gradient(to_top,rgba(18,16,14,.78),rgba(18,16,14,0))] px-3 pb-2 pt-7 text-[13px] text-[#f6f1e8] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100">
          <b className="font-semibold">{name}</b> · {where.replace(/^#/, '')} · {time}{m.forwardedFrom && ` · ${t('forwarded from {{name}}', { name: m.forwardedFrom })}`}
        </span>
      )}
      {/* Over the picture, letting a press through to open it but for Show and Hide themselves */}
      {(blurred || revealed) && (
        <div className="pointer-events-none absolute inset-0 z-[2] [&_button]:pointer-events-auto">
          {blurred ? <SensitiveCover onShow={() => show(m.id)} /> : <HidePill onHide={() => hide(m.id)} />}
        </div>
      )}
    </div>
  )
}

/** The channel filter on a phone: a sheet of the channels (board 18.47). */
function ChannelSheetChip({ label, active, options, value, onPick }: { label: string; active: boolean; options: { key: string; label: string }[]; value: string; onPick: (key: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
        className={`flex h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-pill border px-3 text-[13px] ${active ? 'border-selected bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <Sheet label={t('Channel')} onClose={() => setOpen(false)}>
          <div id="media-channel-sheet" className="px-5 pb-1 pt-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Channel')}</div>
          <div role="radiogroup" aria-labelledby="media-channel-sheet" onKeyDown={radioKeys} className="max-h-[60vh] overflow-y-auto px-2 pb-3">
            {options.map((o) => (
              <button key={o.key} type="button" role="radio" aria-checked={o.key === value} tabIndex={o.key === value ? 0 : -1} onClick={() => { onPick(o.key); setOpen(false) }}
                className="flex min-h-[52px] w-full items-center gap-3 rounded-10 px-3 text-left text-[16px] hover:bg-hover">
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.key === value && <svg width="18" height="18" viewBox="0 0 24 24" {...ICON} className="shrink-0 text-accent"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  )
}

function MediaView({ serverId, serverName, back, channels }: { serverId: string; serverName: string; back: string; channels: { id: string; name: string; type: string }[] }) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const me = useAuthStore((s) => s.user)
  const updateUser = useAuthStore((s) => s.updateUser)
  const view: MediaView = me?.mediaView === 'grid' ? 'grid' : 'masonry'
  const [params, setParams] = useSearchParams()
  const inChannel = params.get('in') ?? ''
  const from = params.get('from') ?? ''
  const kind = (['pictures', 'videos'] as const).find((k) => k === params.get('kind')) ?? ''
  const fromMember = useMember(serverId, from || undefined)
  const [page, setPage] = useState<MediaPage | null>(null)
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const [opened, setOpened] = useState<number | null>(null)
  const [box, width] = useWidth<HTMLDivElement>()
  const today = useToday()
  useTitle(t('Media'), serverName)

  const query = useCallback((before?: string) => {
    const q = new URLSearchParams()
    if (inChannel) q.set('channelId', inChannel)
    if (from) q.set('authorId', from)
    if (kind) q.set('kind', kind)
    if (before) q.set('before', before)
    return api.get<MediaPage>(`/api/servers/${serverId}/media?${q}`)
  }, [serverId, inChannel, from, kind])
  useEffect(() => {
    let live = true
    setPage(null); setError(''); setOpened(null)
    query().then((p) => { if (live) setPage(p) }, (err) => { if (live) setError(err instanceof ApiError ? err.message : i18n.t("Media didn't load. Try again.")) })
    return () => { live = false }
  }, [query])
  // The next page, after the last picture shown; the same filters (a newer answer for other filters is not mixed in)
  const loading = useRef(false)
  const current = useRef(query)
  current.current = query
  const loadMore = useCallback(async () => {
    if (!page?.hasMore || loading.current) return
    loading.current = true; setMore(true)
    const asked = query
    try {
      const next = await query(page.items[page.items.length - 1].attachment.id)
      if (asked === current.current) setPage((p) => (p ? { items: [...p.items, ...next.items], hasMore: next.hasMore, total: p.total } : p))
    } catch { /* the list stays as it is: scrolling to its end asks again */ } finally { loading.current = false; setMore(false) }
  }, [page, query])
  // More as the end comes near
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || !page?.hasMore) return
    const watch = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) void loadMore() }, { rootMargin: '600px 0px' })
    watch.observe(el)
    return () => watch.disconnect()
  }, [page, loadMore])

  const set = (key: string, value: string) => setParams((p) => { const next = new URLSearchParams(p); if (value) next.set(key, value); else next.delete(key); return next }, { replace: true })
  const clear = () => setParams({}, { replace: true })
  const pickView = async (next: MediaView) => {
    if (next === view) return
    updateUser({ mediaView: next })
    const res = await authClient.updateUser({ mediaView: next } as Parameters<typeof authClient.updateUser>[0]).catch(() => ({ error: true }))
    if (res.error) updateUser({ mediaView: view })
  }

  const typeOf = useMemo(() => new Map(channels.map((c) => [c.id, c.type])), [channels])
  const whereOf = (m: MediaItem['message']) => (typeOf.get(m.channelId) === 'forum' ? m.channelName : `#${m.channelName}`)
  const channelOptions = [{ key: '', label: t('All channels') }, ...channels.filter((c) => c.type === 'text' || c.type === 'forum').map((c) => ({ key: c.id, label: c.type === 'forum' ? c.name : `#${c.name}` }))]
  const picked = channels.find((c) => c.id === inChannel)
  const pickedName = picked ? (picked.type === 'forum' ? picked.name : `#${picked.name}`) : ''
  const fromName = fromMember?.name
  const filtered = !!inChannel || !!from || !!kind
  // What the count and the empty places call them: pictures and videos, or one of the two (0.9.18)
  const counted = (n: number) => (kind === 'pictures' ? t('{{count}} pictures', { count: n, defaultValue_one: '{{count}} picture' })
    : kind === 'videos' ? t('{{count}} videos', { count: n, defaultValue_one: '{{count}} video' })
      : t('{{count}} pictures and videos', { count: n, defaultValue_one: '{{count}} picture or video' }))
  const kinds = [{ key: '', label: t('Pictures and videos') }, { key: 'pictures', label: t('Pictures') }, { key: 'videos', label: t('Videos') }]

  // The day groups, in order
  const groups = useMemo(() => {
    const out: { key: string; label: string; tiles: Tile[] }[] = []
    page?.items.forEach((item, at) => {
      const g = dayGroup(dayOf(item.message.createdAt), today)
      const last = out[out.length - 1]
      const tile = { id: item.attachment.id, item, at }
      if (last?.key === g.key) last.tiles.push(tile)
      else out.push({ ...g, tiles: [tile] })
    })
    return out
  // (t: the day groups' names again in a new language)
  }, [page, today, t]) // eslint-disable-line react-hooks/exhaustive-deps

  const backLink = (
    <Link to={back} aria-label={t('Back to {{server}}', { server: serverName })}
      className="flex h-11 w-fit shrink-0 items-center gap-1.5 rounded-pill px-3 text-sm font-medium text-ink no-underline hover:bg-hover md:-ml-3.5 md:px-3.5">
      <BackChevron size={desktop ? 18 : 22} />
      <span className="hidden md:inline">{t('Back to {{server}}', { server: serverName })}</span>
    </Link>
  )
  const count = page?.total ?? null
  const chips = (
    <div className="flex flex-wrap items-center gap-2">
      {!desktop && <ViewSwitch value={view} onPick={(v) => void pickView(v)} views={MEDIA_VIEWS_SHOWN} />}
      {desktop
        ? <ChipMenu label={pickedName ? t('In: {{channel}}', { channel: pickedName }) : t('All channels')} active={!!inChannel} value={inChannel} options={channelOptions} onPick={(k) => set('in', k)} />
        : <ChannelSheetChip label={pickedName ? t('In: {{channel}}', { channel: pickedName }) : t('All channels')} active={!!inChannel} value={inChannel} options={channelOptions} onPick={(k) => set('in', k)} />}
      <FromPerson serverId={serverId} label={fromName ? t('From: {{name}}', { name: fromName }) : t('From')} value={from} me={me?.id} onPick={(k) => set('from', k)} />
      <ChipMenu label={kinds.find((k) => k.key === kind)!.label} active={!!kind} value={kind} options={kinds} onPick={(k) => set('kind', k)} />
      {filtered && <button type="button" onClick={clear} className="h-11 shrink-0 rounded-pill px-2 text-[13px] font-semibold text-accent-ink underline underline-offset-2 hover:bg-hover md:h-9">{t('Clear')}</button>}
      {desktop && (
        <>
          <span className="flex-1" />
          {count !== null && count > 0 && <span role="status" className="text-[13px] text-muted">{counted(count)}</span>}
          <ViewSwitch value={view} onPick={(v) => void pickView(v)} views={MEDIA_VIEWS_SHOWN} />
        </>
      )}
    </div>
  )

  const gap = desktop ? GAP_DESKTOP : GAP_PHONE
  const tiles = (list: Tile[]) => view === 'grid'
    ? (
      <ul className="grid" style={{ gap, gridTemplateColumns: `repeat(${gridColumns(width)}, minmax(0, 1fr))` }}>
        {list.map((t) => <li key={t.id} data-picture={t.id}><MediaTile tile={t} square where={whereOf(t.item.message)} onOpen={() => setOpened(t.at)} /></li>)}
      </ul>
    )
    : <Masonry items={list} columns={masonryColumns(width)} width={width} gap={gap} mark="picture"
        estimate={(t, w) => (t.item.attachment.width && t.item.attachment.height ? (w * t.item.attachment.height) / t.item.attachment.width : w)}
        card={(t) => <MediaTile tile={t} square={false} where={whereOf(t.item.message)} onOpen={() => setOpened(t.at)} />} />

  // What a filtered Media with nothing in it says: each kind, and who and where, a sentence of its own (0.9.20)
  const nothing = () => {
    const name = fromName, channel = pickedName
    if (kind === 'pictures') return name && channel ? t('No pictures from {{name}} in {{channel}}', { name, channel }) : name ? t('No pictures from {{name}}', { name }) : channel ? t('No pictures in {{channel}}', { channel }) : t('No pictures yet')
    if (kind === 'videos') return name && channel ? t('No videos from {{name}} in {{channel}}', { name, channel }) : name ? t('No videos from {{name}}', { name }) : channel ? t('No videos in {{channel}}', { channel }) : t('No videos yet')
    return name && channel ? t('Nothing from {{name}} in {{channel}}', { name, channel }) : name ? t('Nothing from {{name}}', { name }) : channel ? t('Nothing in {{channel}}', { channel }) : t('Nothing', { context: 'media' })
  }
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      {!desktop && (
        <header className="chat-head cast-down-phone flex h-16 shrink-0 items-center gap-1.5 pl-2 pr-4">
          {backLink}
          <span className="text-ink-soft"><MediaIcon size={20} /></span>
          <h1 className="font-display text-[22px] font-semibold tracking-tight">{t('Media')}</h1>
        </header>
      )}
      <CallBanner />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-4 pb-16 pt-3 md:px-9 md:pt-[22px]"><div ref={box} className="mx-auto w-full max-w-[1400px]">
          {desktop && (
            <>
              {backLink}
              <h1 className="mt-2 font-display text-[32px] font-semibold leading-tight tracking-tight">{t('Media')}</h1>
              <p className="mb-4 mt-0.5 text-sm text-muted">{t('Pictures and videos from the channels of {{server}} you can read, newest first.', { server: serverName })}</p>
            </>
          )}
          {chips}
          {!desktop && count !== null && count > 0 && <p role="status" className="sr-only">{counted(count)}</p>}

          {error ? (
            <p role="alert" className="mt-6 text-sm text-danger">{error}</p>
          ) : !page ? (
            <Bones label={t('Loading pictures')} className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
              {[180, 240, 150, 210, 200, 160, 230, 190].map((h, i) => <Bone key={i} className="rounded-14" style={{ height: h }} />)}
            </Bones>
          ) : page.items.length === 0 && filtered ? (
            <div className="px-3 py-12 text-center">
              <p role="status" className="mb-1.5 text-[19px] font-bold">{nothing()}</p>
              <p className="text-[15px] text-muted">{inChannel ? t('Try another channel, or clear the filters.') : from ? t('Try someone else, or clear the filters.') : t('Try another kind, or clear the filters.')}</p>
              <button type="button" onClick={clear} className={`${secondaryButton} mt-5`}>{t('Clear the filters')}</button>
            </div>
          ) : page.items.length === 0 ? (
            <EmptyState size="page" className="mt-6 md:mt-10" title={t('No pictures in {{server}} yet', { server: serverName })}>
              {t('Pictures and videos posted in its channels show here, newest first, for everyone who can read them.')}
            </EmptyState>
          ) : (
            <>
              {groups.map((g) => (
                <section key={g.key} aria-labelledby={`media-${g.key}`}>
                  <h2 id={`media-${g.key}`} className="mb-2.5 mt-5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{g.label}</h2>
                  {tiles(g.tiles)}
                </section>
              ))}
              <div ref={end} className="flex min-h-12 items-center justify-center pt-4">
                {page.hasMore && (more ? <span className="text-sm text-muted">{t('Loading…')}</span>
                  : <button type="button" onClick={() => void loadMore()} className={secondaryButton}>{t('Show more')}</button>)}
              </div>
            </>
          )}
        </div></div>
      </div>
      {opened !== null && page?.items[opened] && (
        <MediaViewer serverId={serverId} items={page.items} start={opened} total={page.total} hasMore={page.hasMore} loadMore={loadMore}
          whereOf={whereOf} onClose={() => setOpened(null)} />
      )}
    </main>
  )
}

/** A Media picture's message as the store keeps one, so its reactions are pressed and change here as they do in chat. */
function asMessage(m: MediaItem['message']): ChatMessage {
  return {
    id: m.id, channelId: m.channelId, parentId: m.parentId, authorId: m.authorId, author: m.author as ChatMessage['author'], importedAuthor: m.importedAuthor,
    content: m.content, createdAt: m.createdAt, editedAt: m.editedAt, sensitive: m.sensitive, reactions: m.reactions, mentions: m.mentions,
  } as ChatMessage
}

const NO_MEMBERS = new Map()

/** Media's viewer: the gallery's (8a), stepping through Media's order, more read as its end comes near. */
function MediaViewer({ serverId, items, start, total, hasMore, loadMore, whereOf, onClose }: {
  serverId: string; items: MediaItem[]; start: number; total: number | null; hasMore: boolean; loadMore: () => Promise<void>
  whereOf: (m: MediaItem['message']) => string; onClose: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [at, setAt] = useState(start)
  const [copied, setCopied] = useState(false)
  const [reporting, setReporting] = useState(false)
  const want = useRef<number | null>(null)
  const item = items[Math.min(at, items.length - 1)]
  const m = item.message
  const me = useAuthStore((s) => s.user)
  const looksOnly = useLooksOnly(serverId)
  const canReact = useChannelCan(serverId, m.channelId, Permissions.ADD_REACTIONS) && !looksOnly
  // The message in the store while it's shown here (unless the store has it already): reacting here, or someone else's
  // reaction or edit, changes it as in chat. Taken out again on close, unless its thread was opened meanwhile.
  const lent = useRef(new Set<string>())
  useEffect(() => {
    const has = useMessageStore.getState().threadParents[m.id]
    if (has) return
    lent.current.add(m.id)
    useMessageStore.setState((s) => ({ threadParents: { ...s.threadParents, [m.id]: asMessage(m) } }))
  }, [m])
  useEffect(() => () => {
    const ids = [...lent.current]
    useMessageStore.setState((s) => {
      const threadParents = { ...s.threadParents }
      for (const id of ids) if (!s.messages[threadKey(id)]) delete threadParents[id]
      return { threadParents }
    })
  }, [])
  const kept = useMessageStore((s) => s.threadParents[m.id])
  const message = kept ?? asMessage(m)
  // Stepping past what's loaded reads the next page, then steps onto it
  useEffect(() => {
    if (want.current !== null && want.current < items.length) { setAt(want.current); want.current = null }
  }, [items.length])
  const step = (d: 1 | -1) => {
    const next = at + d
    if (next < 0) return
    if (next < items.length) { setAt(next); if (items.length - next < 6 && hasMore) void loadMore(); return }
    if (hasMore) { want.current = next; void loadMore() }
  }
  const name = nameOf(m)
  const where = whereOf(m)
  const a = item.attachment
  const title = m.post?.title || (a.video ? t('A video from {{name}}', { name }) : t('A picture from {{name}}', { name }))
  const link = m.post ? `/channels/${serverId}/${m.channelId}?thread=${m.id}`
    : m.parentId ? `/channels/${serverId}/${m.channelId}?thread=${m.parentId}&message=${m.id}` : `/channels/${serverId}/${m.channelId}?message=${m.id}`
  const copyLink = () => void navigator.clipboard?.writeText(`${location.origin}${link}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  const go = () => { onClose(); navigate(link) }
  const placeIn = total !== null ? t('{{number}} of {{total}} in Media', { number: at + 1, total }) : t('{{number}} in Media', { number: at + 1 })
  const count = item.pictures > 1
    ? a.video ? t('Video {{number}} of {{total}} · {{place}}', { number: item.index + 1, total: item.pictures, place: placeIn }) : t('Picture {{number}} of {{total}} · {{place}}', { number: item.index + 1, total: item.pictures, place: placeIn })
    : placeIn
  const deleted = !!kept?.deleted

  const side = (
    // In the app's dark look whatever the theme, so the reactions read on the viewer's dark
    <div data-theme="dark" data-accent={document.documentElement.dataset.accent} className="flex flex-col gap-3.5 text-[#f0ebe1]">
      <div className="flex items-center gap-2.5">
        <Avatar id={m.authorId || m.id} name={name} image={m.author?.image ?? null} size={36} />
        <span className="min-w-0"><span className="block truncate text-[15px] font-semibold">{name}</span><span className="block text-[13px] text-[#b9b1a2]">{when(m.createdAt)} · {m.post ? (m.parentId ? labelList([where, t('in a thread')]) : where) : m.parentId ? t('in {{channel}}, in a thread', { channel: where }) : t('in {{channel}}', { channel: where })}</span></span>
      </div>
      {m.forwardedFrom && <p className="-mt-1 text-[13px] text-[#b9b1a2]">{t('Forwarded from {{name}}', { name: m.forwardedFrom })}</p>}
      {m.post?.title && <h2 className="font-display text-[24px] font-semibold leading-tight tracking-[-.01em]">{m.post.title}</h2>}
      {!deleted && message.content && <RichText content={message.content} refs={message.mentions} members={NO_MEMBERS} me={me?.id} className="break-words text-[15px] leading-[1.55] text-[#e6dfd2]" />}
      {!deleted && <div className="-mt-1.5"><Reactions message={message} canReact={canReact} /></div>}
      <div className="h-px bg-white/[.08]" />
      {/* Where it came from: a small underlined link at the end of the line (board 18.35-8), the post's or the message's */}
      <div className="flex items-baseline gap-3 text-[13px] text-[#b9b1a2]">
        <span className="min-w-0 flex-1 truncate">{m.post && `${m.post.title || m.post.firstLine || t('A post')} · ${t('{{count}} replies', { count: m.post.replies, defaultValue_one: '{{count}} reply' })}`}</span>
        <ViewerLink to={link} onGo={go}>{m.post ? t('Open the post') : t('Jump to message')}</ViewerLink>
      </div>
    </div>
  )
  return (
    <>
      <ViewerFrame label={title} title={title} subtitle={t('{{name}} · in {{channel}}', { name, channel: where })} image={a} alt={a.altText ?? ''} imgAlt={a.altText || (a.video ? title : t('Picture'))}
        sensitive={m.sensitive} messageId={m.id} by={name} hasPrev={at > 0} hasNext={at < items.length - 1 || hasMore} onStep={step} onClose={onClose}
        labelPrev={t('Previous in Media')} labelNext={t('Next in Media')} pager={placeIn}
        menu={{ copyLink, copied, message: !m.post, report: me && m.authorId && m.authorId !== me.id && !looksOnly ? () => setReporting(true) : undefined }}
        footer={<>
          <Dots n={item.pictures} at={item.index} />
          <span>{count}</span>
          <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}>· <Key>←</Key><Key>→</Key> step through Media</Trans></span>
          <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}><Key>Esc</Key> closes</Trans></span>
        </>}
        side={side} />
      {reporting && (
        <ReportDialog onClose={() => setReporting(false)} target={{ kind: 'message', messageId: m.id, authorName: name, excerpt: m.post?.title || m.content, where: t('in {{channel}}', { channel: where }), inServer: true }} />
      )}
    </>
  )
}

/** /servers/:serverId/media (0.9.18) */
export function ServerMedia() {
  const { t } = useTranslation()
  const { serverId = '' } = useParams()
  const { channels, missing } = useServerData(serverId)
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const back = useMemo(() => {
    const last = lastChannel()
    return last?.serverId === serverId ? `/channels/${serverId}/${last.channelId}` : `/channels/${serverId}`
  }, [serverId])
  const list = useMemo(() => (channels ?? []).map((c) => ({ id: c.id, name: c.name, type: c.type })), [channels])
  if (missing) return <NotFoundPage />
  return (
    <AppShell serverId={serverId} bare>
      <ChannelSidebar serverId={serverId} />
      {server && channels ? <MediaView serverId={serverId} serverName={server.name} back={back} channels={list} /> : (
        <Bones label={t('Loading media')} className="min-w-0 flex-1 px-4 py-6 md:px-9">
          <Bone className="h-6 w-56 max-w-full" />
          <Bone className="mt-5 h-10 w-80 max-w-full rounded-pill" />
        </Bones>
      )}
    </AppShell>
  )
}
