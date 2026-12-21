import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { BoneLines, BoneRows, Bones, PageBones } from '../ui/Bones'
import { Link, useSearchParams } from 'react-router-dom'
import { PAGE_LOCK_RENEW_SECONDS, PAGE_MAX_LENGTH, PAGE_NOTE_MAX, PAGE_TITLE_MAX, uploadMarkdown, type AttachmentInfo, type Page, type PageLock, type PageSummary, type PageVersion, type PageVersionSummary } from '@slandr/shared'
import { PhoneBar, barTool } from '../layout/PhoneBar'
import { FitText, type FitStep } from '../ui/FitText'
import { BookIcon } from '../layout/GettingStarted'
import { Document } from '../ui/Document'
import { Avatar } from '../ui/Avatar'
import { BackChevron } from '../ui/BackChevron'
import { CallBanner } from '../voice/CallBanner'
import { Modal, dangerButton, inputClass, primaryButton, secondaryButton } from '../ui/Modal'
import { EmptyState } from '../ui/EmptyState'
import { Sheet } from '../ui/Sheet'
import { SheetAction } from '../layout/PhoneSettings'
import { ThreadPanel } from '../chat/ThreadPanel'
import { AdminViewBanner } from '../chat/AdminViewBanner'
import { useMenu } from '../layout/useMenu'
import { useColumnWidth } from '../layout/Resizable'
import { api, ApiError, inBackground } from '../../lib/api'
import { joinChannel, leaveChannel, onReturn } from '../../lib/socket'
import { motionNow, useDesktop, useWide } from '../../lib/media'
import { useTitle } from '../../lib/title'
import { rememberChannel } from '../../lib/lastChannel'
import { diffLines, withContext } from '../../lib/diff'
import { liveLock, markPageRead, syncChannelDot, usePagesStore } from '../../stores/pagesStore'
import { useServerStore } from '../../stores/serverStore'
import { useAuthStore } from '../../stores/authStore'
import type { Channel } from '../../lib/types'
import { clockTime, shortDate, shortDateYear } from '../../lib/clock'

// A time today, or another day's date: the sentences that say "at 3:04 PM" and "Oct 3" are each their own (0.9.20)
const dayOrDate = (iso: string): { time: string } | { date: string } => {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today ? { time: clockTime(d) }
    : { date: d.getFullYear() !== new Date().getFullYear() ? shortDateYear(d) : shortDate(d) }
}
const when = (iso: string) => {
  const day = dayOrDate(iso)
  return 'time' in day ? i18n.t('Today at {{time}}', { time: day.time }) : day.date
}
const icon = {
  edit: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 3" /></>,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  restore: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
}
const Icon = ({ d, size = 16 }: { d: React.ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
// The list of pages is 272 px (17rem: index.css moves it by as much), and a page keeps the room its own buttons need:
// Edit, History, Discuss and More (384 px) and its side padding. Where a discussion beside it would leave it less, the
// list goes under the channel list and the page has its room (PagesView below). PAGE_KEEPS = Infinity: at every width.
const LIST_WIDTH = 272, PAGE_KEEPS = 464
// A page's history header, "History of <title>" (0.9.16): 30 px then 26 on a computer, 20, 18, 16 on a phone, then the ellipsis
const historyHead: FitStep[] = [{ size: 30 }, { size: 26 }]
const historyBar: FitStep[] = [{ size: 20 }, { size: 18 }, { size: 16 }]
const pill = 'inline-flex h-11 shrink-0 items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-sm font-semibold text-ink no-underline hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:h-10'

/**
 * A pages channel (0.7.4): its pages beside the page that's open (3.57), on
 * phones the list, then the page (3.64, 3.65). ?page= opens one, &view=edit
 * its editor (3.58) or &view=history its History (3.59), and ?thread= its
 * discussion (3.60), which is a thread under the page.
 */
export function PagesView({ serverId, channel, onOpenChannels }: { serverId: string; channel: Channel; onOpenChannels: () => void }) {
  const { t } = useTranslation()
  const channelId = channel.id
  const [params, setParams] = useSearchParams()
  const pageId = params.get('page')
  const view = params.get('view')
  const threadId = params.get('thread')
  const desktop = useDesktop()
  const data = usePagesStore((s) => s.byChannel[channelId])
  const load = usePagesStore((s) => s.load)
  const [failed, setFailed] = useState(false)
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const serverName = server?.name
  const pages = data?.pages
  const current = pages?.find((p) => p.id === pageId)
  useTitle(current?.title ?? channel.name, serverName)

  useEffect(() => { load(channelId).catch(() => setFailed(true)) }, [channelId, load])
  // The channel's room carries its discussions' replies; after a reconnect,
  // join again and catch up on the pages.
  useEffect(() => {
    void joinChannel(channelId)
    const stop = onReturn(() => { void joinChannel(channelId); inBackground(load(channelId)) })
    return () => { stop(); leaveChannel(channelId) }
  }, [channelId, load])
  useEffect(() => rememberChannel(serverId, channelId), [serverId, channelId])
  // While it's open the channel's dot stays off; leaving, it shows what's left unread.
  const setActiveChannel = useServerStore((s) => s.setActiveChannel)
  useEffect(() => {
    setActiveChannel({ serverId, channelId })
    useServerStore.getState().setUnread(serverId, channelId, false)
    return () => { setActiveChannel(null); syncChannelDot(channelId) }
  }, [serverId, channelId, setActiveChannel])

  // A discussion's link (a notification, Threads) names the thread: find its page.
  useEffect(() => {
    if (!pages || pageId || !threadId) return
    const owner = pages.find((p) => p.threadRootId === threadId)
    if (owner) setParams({ page: owner.id, thread: threadId }, { replace: true })
  }, [pages, pageId, threadId, setParams])
  // Computers open on the first page; phones start on the list.
  useEffect(() => {
    if (desktop && pages?.length && !pageId && !threadId) setParams({ page: pages[0].id }, { replace: true })
  }, [desktop, pages, pageId, threadId, setParams])
  // A page that went away (deleted): back to the list.
  useEffect(() => {
    if (pages && pageId && !current) setParams({}, { replace: true })
  }, [pages, pageId, current, setParams])

  const openPage = useCallback((id: string, more: Record<string, string> = {}) => setParams({ page: id, ...more }), [setParams])
  const closeTo = useCallback((id: string | null) => setParams(id ? { page: id } : {}), [setParams])

  const listOnPhone = !desktop && !pageId
  /*
   * The page gives way to its discussion, as it always did. Where that would leave it less than it keeps, the column
   * pushes the page and the list of pages left by the list's width: the list goes under the channel list (cut at its
   * edge, inert and hidden from a screen reader while it is away) and comes back the same way when the discussion
   * closes. Whether there is room is known before the discussion opens (the frame's width less the column's, which
   * is the one ThreadPanel reads: as it was left, then as it is seen while it is dragged), and the list's place
   * follows the frame's --panel-w in the stylesheet, so the page's margin and the list's place change in one step:
   * no layout with the page squeezed between them is ever made, for a browser to lose the reader's place in.
   * Below 1024 px a discussion is a page of its own and nothing here applies.
   */
  const discussionOpen = !!current && threadId === current.threadRootId && view !== 'edit' && view !== 'history'
  const floats = useWide()
  const frame = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLElement>(null)
  const column = useColumnWidth('detail', 400, 320, 640)
  const [frameWidth, setFrameWidth] = useState(0)
  const [columnWidth, setColumnWidth] = useState(column.width)
  const quiet = useRef(false)
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    // Asked once as the page opens: what this first answer changes is the page opening, not a move
    quiet.current = true
    queueMicrotask(() => { quiet.current = false })
    setFrameWidth(el.clientWidth)
    const styled = new MutationObserver(() => { const w = parseFloat(el.style.getPropertyValue('--panel-w')); if (w) setColumnWidth(w) })
    styled.observe(el, { attributes: true, attributeFilter: ['style'] })
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => setFrameWidth(el.clientWidth))
    sized?.observe(el)
    return () => { styled.disconnect(); sized?.disconnect() }
  }, [])
  const tight = floats && frameWidth > 0 && frameWidth - columnWidth < LIST_WIDTH + PAGE_KEEPS
  const away = discussionOpen && tight
  const wasAway = useRef(false)
  useLayoutEffect(() => {
    const el = main.current, list = el?.querySelector<HTMLElement>('.pages-list')
    // The list's empty form is the same element without its class (its last page deleted while the discussion was open):
    // what was set on it comes off as soon as it is no longer away, whatever form it has by then
    if (el && !away) for (const nav of el.querySelectorAll<HTMLElement>('nav[aria-hidden="true"]')) { nav.inert = false; nav.removeAttribute('aria-hidden') }
    if (!el || !list) { if (!away) wasAway.current = false; return }
    // The keyboard is not left in a list that is going: it goes to the page's Discuss, which is what sent the list away
    if (away && list.contains(document.activeElement)) el.querySelector<HTMLElement>('article [aria-pressed="true"]')?.focus({ preventScroll: true })
    list.inert = away
    if (away) list.setAttribute('aria-hidden', 'true'); else list.removeAttribute('aria-hidden')
    if (wasAway.current === away) return
    wasAway.current = away
    // The move plays (index.css) unless the discussion was there when the page opened, or Motion is off
    if (!quiet.current && !frame.current?.hasAttribute('data-arriving') && motionNow() !== 'off') el.dataset.move = away ? 'out' : 'back'
  }, [away])
  // A discussion that is there when the page opens (its link) is simply there, as a channel's panel is: nothing slides.
  // The page has opened once its pages are here and the page a discussion's link names is found.
  useEffect(() => {
    if (data && !(threadId && !pageId)) frame.current?.removeAttribute('data-arriving')
  }, [data, threadId, pageId])
  return (
    <>
      {/* The page gives way to its discussion, as before (side-clear); the panel is the thread's, which floats (0.9.13) */}
      <div ref={frame} className="chat-frame relative flex min-w-0 flex-1 flex-col" data-arriving="">
      <main ref={main} data-tight={tight ? '' : undefined} className="pages-main side-clear flex min-h-0 min-w-0 flex-1 flex-col"
        onAnimationEnd={(e) => { if ((e.target as Element).matches('.pages-row, .pages-list')) delete e.currentTarget.dataset.move }}>
        {(listOnPhone || !current) && !desktop && (
          <PhoneBar serverName={serverName} label={serverName ? t('Channels in {{server}}, current channel {{channel}}', { server: serverName, channel: channel.name }) : t('Channels in this server, current channel {{channel}}', { channel: channel.name })} icon={<BookIcon size={13} />} sub={channel.name} onOpenChannels={onOpenChannels}>
            <Link to={`/servers/${serverId}/search`} aria-label={t('Search this server')} className={barTool}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            </Link>
          </PhoneBar>
        )}
        {(listOnPhone || !current) && <CallBanner />}
        {server?.adminView && <AdminViewBanner serverId={serverId} serverName={server.name} mode={server.adminView} />}
        {failed ? (
          <p className="m-auto p-8 text-muted">{t('The pages didn’t load. Reload to try again.')}</p>
        ) : !data ? (
          <PageBones label={t('Loading pages')} className="flex-1" />
        ) : (
          <div className="pages-row flex min-h-0 flex-1">
            {(desktop || listOnPhone) && (
              <PageList serverId={serverId} channel={channel} pages={data.pages} canEdit={data.canEdit} currentId={pageId} phone={!desktop}
                onOpen={(id) => openPage(id)} onCreated={(id) => openPage(id, { view: 'edit' })} />
            )}
            {current ? (
              view === 'edit' && data.canEdit ? (
                <PageEditor key={current.id} channelId={channelId} summary={current} phone={!desktop} onDone={() => closeTo(current.id)} />
              ) : view === 'history' ? (
                <PageHistory key={current.id} channelId={channelId} summary={current} canEdit={data.canEdit} onBack={() => closeTo(current.id)} />
              ) : (
                <PageReader key={current.id} serverId={serverId} channel={channel} summary={current} canEdit={data.canEdit} pages={data.pages} phone={!desktop}
                  discussing={!!threadId} onBack={() => closeTo(null)} onEdit={() => openPage(current.id, { view: 'edit' })}
                  onHistory={() => openPage(current.id, { view: 'history' })} onDiscuss={() => openPage(current.id, threadId ? {} : { thread: current.threadRootId })} />
              )
            ) : desktop && data.pages.length > 0 && (
              <EmptyPages />
            )}
          </div>
        )}
      </main>
      <div className="side-slot">
      {current && discussionOpen && (
        <ThreadPanel key={threadId} serverId={serverId} channelId={channelId} channelName={channel.name} parentId={threadId}
          onClose={() => closeTo(current.id)} page={{ title: current.title }} />
      )}
      </div>
      </div>
    </>
  )
}

function EmptyPages() {
  const { t } = useTranslation()
  return (
    <div className="m-auto max-w-sm p-8 text-center">
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-selected text-ink-soft"><BookIcon size={22} /></div>
      <h2 className="font-display text-2xl font-semibold">{t('Pick a page')}</h2>
      <p className="mt-1 text-muted">{t('Choose one from the list.')}</p>
    </div>
  )
}

// ------------------------------------------------------------------ the list

function PageList({ serverId, channel, pages, canEdit, currentId, phone, onOpen, onCreated }: {
  serverId: string; channel: Channel; pages: PageSummary[]; canEdit: boolean; currentId: string | null; phone: boolean
  onOpen: (id: string) => void; onCreated: (id: string) => void
}) {
  const { t } = useTranslation()
  const reorder = usePagesStore((s) => s.reorder)
  const me = useAuthStore((s) => s.user?.id)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [announce, setAnnounce] = useState('')
  const [adding, setAdding] = useState(false)
  const empty = pages.length === 0

  const moveTo = (id: string, to: number) => {
    const ids = pages.map((p) => p.id)
    const from = ids.indexOf(id)
    const target = Math.max(0, Math.min(ids.length - 1, to > from ? to - 1 : to))
    if (from < 0 || target === from) return
    ids.splice(from, 1)
    ids.splice(target, 0, id)
    const title = pages[from].title
    setAnnounce(t('Moved {{name}} to position {{position}} of {{total}}.', { name: title, position: target + 1, total: ids.length }))
    reorder(channel.id, ids).catch(() => setAnnounce(t('Couldn’t move {{name}}. The list is back as it was.', { name: title })))
  }

  return (
    <nav aria-label={t('Pages in {{channel}}', { channel: channel.name })}
      className={phone ? 'flex min-w-0 flex-1 flex-col overflow-y-auto' : empty ? 'flex min-w-0 flex-1 flex-col overflow-y-auto px-3.5 pb-5' : 'pages-list flex w-[272px] shrink-0 flex-col overflow-y-auto border-r border-line px-3.5 pb-5'}>
      {!phone && (
        <div className="flex h-[88px] shrink-0 flex-col justify-center px-2.5">
          <h1 className="flex items-center gap-2 font-display text-[26px] font-semibold tracking-tight"><BookIcon size={20} /><span className="truncate">{channel.name}</span></h1>
          <p className="text-[13px] text-muted">{t('{{count}} pages', { count: pages.length, defaultValue_one: '{{count}} page' })}{channel.topic ? ` · ${channel.topic}` : ''}</p>
        </div>
      )}
      {/* A phone's bar names the channel, but not as the page's heading: one for where the keyboard lands on arrival
          and for a screen reader (0.9.18, 5d), or opening the channel left the keyboard on the page's body */}
      {phone && <h1 className="sr-only">{channel.name}</h1>}
      {phone && <p className="px-4 pb-2 pt-3.5 text-sm text-muted">{t('{{count}} pages', { count: pages.length, defaultValue_one: '{{count}} page' })}{channel.topic ? ` · ${channel.topic}` : ''}</p>}
      <div className={phone ? 'border-t border-line bg-surface' : ''}>
        {pages.map((p, i) => (
          <div key={p.id} className={`relative ${dragging === p.id ? 'opacity-40' : ''}`}
            draggable={canEdit && !phone}
            onDragStart={(e) => { setDragging(p.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.id) }}
            onDragOver={(e) => {
              if (!dragging) return
              e.preventDefault()
              const box = e.currentTarget.getBoundingClientRect()
              setDropAt(e.clientY < box.top + box.height / 2 ? i : i + 1)
            }}
            onDrop={(e) => { e.preventDefault(); if (dragging && dropAt !== null) moveTo(dragging, dropAt); setDragging(null); setDropAt(null) }}
            onDragEnd={() => { setDragging(null); setDropAt(null) }}>
            {dragging && dropAt === i && <div className="absolute -top-[2px] left-1 right-1 h-[3px] rounded-full bg-accent" aria-hidden="true" />}
            {dragging && dropAt === i + 1 && i === pages.length - 1 && <div className="absolute -bottom-[2px] left-1 right-1 h-[3px] rounded-full bg-accent" aria-hidden="true" />}
            <Link to={`/channels/${serverId}/${channel.id}?page=${p.id}`} draggable={false}
              onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onOpen(p.id) } }}
              onKeyDown={(e) => {
                if (!canEdit || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                e.preventDefault()
                moveTo(p.id, e.key === 'ArrowUp' ? i - 1 : i + 2)
              }}
              title={canEdit && !phone ? t('Drag, or Alt+↑/↓, to move') : undefined}
              aria-current={p.id === currentId ? 'page' : undefined}
              aria-label={p.updated ? t('{{page}}, updated', { page: p.title }) : p.title}
              className={phone
                ? 'flex min-h-14 items-center gap-3 border-b border-line px-4 text-ink no-underline active:bg-hover'
                : `mb-0.5 flex h-[42px] items-center gap-2 rounded-lg px-2.5 text-[15px] text-ink no-underline ${p.id === currentId ? 'bg-selected font-semibold' : p.updated ? 'font-semibold row-bar hover:bg-hover' : 'font-medium row-bar hover:bg-hover'}`}>
              {canEdit && !phone && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="shrink-0 text-faint"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
              )}
              <span className={`min-w-0 flex-1 truncate ${phone ? `text-[17px] ${p.updated ? 'font-semibold' : 'font-medium'}` : ''}`}>{p.title}</span>
              {liveLock(p.lock) && p.lock!.userId !== me && <span title={t('{{name}} is editing', { name: p.lock!.name })} className="flex shrink-0 text-muted"><Icon d={icon.edit} size={13} /></span>}
              {p.updated && <span title={t('Updated since you last read it')} aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-accent" />}
              {phone && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted"><path d="M9 6l6 6-6 6" /></svg>}
            </Link>
          </div>
        ))}
      </div>
      {empty && (
        <EmptyState className={phone ? `mx-4 mt-4 flex-1 ${canEdit ? '' : 'mb-4'}` : 'mx-2.5 flex-1'} title={t('No pages yet')}
          action={!phone && canEdit ? (adding
            ? <div className="w-[320px] max-w-full text-left"><NewPageForm channelId={channel.id} phone={false} onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); onCreated(id) }} /></div>
            : <button onClick={() => setAdding(true)} className={`${primaryButton} gap-2`}><Icon d={icon.plus} size={18} />{t('New page')}</button>) : undefined}>
          {canEdit ? t('Write the first one with New page.') : t('When someone writes one, it’ll be here.')}
        </EmptyState>
      )}
      {canEdit && (phone || !empty) && (adding
        ? <NewPageForm channelId={channel.id} phone={phone} onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); onCreated(id) }} />
        : (
          <button onClick={() => setAdding(true)}
            className={phone
              ? `${primaryButton} m-4 mt-auto h-12 gap-2 rounded-xl`
              : 'mt-2.5 flex h-10 w-full items-center justify-center gap-2 rounded-10 border border-dashed border-faint text-sm font-semibold text-ink hover:bg-hover'}>
            <Icon d={icon.plus} size={phone ? 18 : 16} />{t('New page')}
          </button>
        ))}
      <p aria-live="polite" className="sr-only">{announce}</p>
    </nav>
  )
}

function NewPageForm({ channelId, phone, onClose, onCreated }: { channelId: string; phone: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation()
  const create = usePagesStore((s) => s.create)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    setBusy(true)
    try {
      const page = await create(channelId, title.trim())
      onCreated(page.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className={phone ? 'm-4 mt-auto' : 'mt-2.5'}>
      <label htmlFor="new-page-title" className="sr-only">{t('New page’s title')}</label>
      <input id="new-page-title" autoFocus value={title} maxLength={PAGE_TITLE_MAX} placeholder={t('Title of the new page')}
        onChange={(e) => { setTitle(e.target.value); setError('') }} onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className={`${inputClass} h-11`} />
      {error && <p role="alert" className="mt-1.5 text-[13px] text-danger">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button type="submit" disabled={busy || !title.trim()} className={`${primaryButton} h-10 flex-1 px-4 text-sm`}>{busy ? t('Creating…') : t('Create and write')}</button>
        <button type="button" onClick={onClose} className={`${secondaryButton} h-10 px-4 text-sm`}>{t('Cancel')}</button>
      </div>
    </form>
  )
}

// ------------------------------------------------------------------ reading

function useOpenPage(channelId: string, summary: PageSummary) {
  const page = usePagesStore((s) => s.open[summary.id])
  const openPage = usePagesStore((s) => s.openPage)
  const [error, setError] = useState(false)
  // Opened, and again when someone saves a newer version while it's open.
  useEffect(() => {
    if (page && page.version === summary.version) return
    openPage(channelId, summary.id).then(() => markPageRead(channelId, summary.id)).catch(() => setError(true))
  }, [channelId, summary.id, summary.version, page, openPage])
  useEffect(() => { if (summary.updated && page?.version === summary.version) markPageRead(channelId, summary.id) }, [summary.updated, page?.version, summary.version, channelId, summary.id])
  return { page: page?.version === summary.version ? page : page ?? null, error }
}

function PageReader({ serverId, channel, summary, canEdit, pages, phone, discussing, onBack, onEdit, onHistory, onDiscuss }: {
  serverId: string; channel: Channel; summary: PageSummary; canEdit: boolean; pages: PageSummary[]; phone: boolean; discussing: boolean
  onBack: () => void; onEdit: () => void; onHistory: () => void; onDiscuss: () => void
}) {
  const { t } = useTranslation()
  const { page, error } = useOpenPage(channel.id, summary)
  const lock = liveLock(summary.lock)
  const me = useAuthStore((s) => s.user?.id)
  const someoneElse = lock && lock.userId !== me ? lock : null
  // A lock runs out by itself: look again when it would.
  const [, tick] = useState(0)
  useEffect(() => {
    if (!lock) return
    const wait = setTimeout(() => tick((n) => n + 1), new Date(lock.until).getTime() - Date.now() + 500)
    return () => clearTimeout(wait)
  }, [lock])
  const [sheet, setSheet] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [copied, setCopied] = useState(false)
  const reorder = usePagesStore((s) => s.reorder)
  const index = pages.findIndex((p) => p.id === summary.id)
  const move = (by: number) => {
    const ids = pages.map((p) => p.id)
    const to = index + by
    if (to < 0 || to >= ids.length) return
    ids.splice(index, 1)
    ids.splice(to, 0, summary.id)
    inBackground(reorder(channel.id, ids))
  }
  const copyLink = () => {
    void navigator.clipboard?.writeText(`${location.origin}/channels/${serverId}/${channel.id}?page=${summary.id}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  const replies = page?.replyCount ?? 0
  const repliesWords = t('{{count}} replies', { count: replies, defaultValue_one: '{{count}} reply' })
  const versionsWords = t('{{count}} versions', { count: summary.version, defaultValue_one: '{{count}} version' })
  const editedBy = summary.updatedBy
  const meta = (
    <div className="mt-1.5 flex items-start gap-2 text-sm text-muted">
      {editedBy && <span className="mt-px shrink-0"><Avatar id={editedBy.id} name={editedBy.name} image={editedBy.image} size={20} /></span>}
      <span className="min-w-0">
        <Trans t={t}>Edited by <strong className="font-semibold text-ink">{{ name: editedBy?.name ?? t('Deleted User') }}</strong> · {{ when: when(summary.updatedAt) }}</Trans>
        {canEdit && ` · ${versionsWords}`}
      </span>
    </div>
  )
  const editingNote = someoneElse && (
    <div role="status" className="mt-4 flex items-center gap-2.5 rounded-xl border border-edge bg-surface px-3.5 py-2.5 text-sm">
      <span className="min-w-0 flex-1"><Trans t={t}><strong>{{ name: someoneElse.name }} is editing this page.</strong> You can edit it once {{ name: someoneElse.name }}’s done; their changes show here when saved.</Trans></span>
      <span className="flex text-muted"><Icon d={icon.lock} /></span>
    </div>
  )

  return (
    <article className="flex min-w-0 flex-1 flex-col">
      {phone && (
        <div className="flex h-[60px] shrink-0 items-center gap-1.5 border-b border-line px-2">
          <button onClick={onBack} aria-label={t('Back to {{channel}}', { channel: channel.name })} className="flex h-11 w-11 items-center justify-center rounded-pill hover:bg-hover"><BackChevron size={22} /></button>
          <span className="min-w-0 flex-1 truncate font-display text-[22px] font-semibold">{channel.name}</span>
          <button onClick={() => setSheet(true)} aria-label={t('Page actions')} className="flex h-11 w-11 items-center justify-center rounded-pill hover:bg-hover">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
          </button>
        </div>
      )}
      {/* Not under the discussion's panel when that covers the page: it has the banner itself */}
      {!discussing && <CallBanner />}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={phone ? 'px-[18px] pb-8 pt-[18px]' : 'page-pad mx-auto max-w-[760px] pb-16 pt-[30px]'}>
          <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
            <div className="min-w-[min(100%,16rem)] flex-1">
              <h1 className={`font-display font-semibold tracking-tight [overflow-wrap:anywhere] ${phone ? 'text-[30px] leading-tight' : 'text-[38px] leading-tight'}`}>{summary.title}</h1>
              {meta}
            </div>
            {!phone && (
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 [&>:last-child]:ml-auto">
                {canEdit && (
                  <button onClick={onEdit} disabled={!!someoneElse} className={pill} title={someoneElse ? t('{{name}} is editing', { name: someoneElse.name }) : undefined}>
                    <Icon d={icon.edit} />{t('Edit')}
                  </button>
                )}
                <button onClick={onHistory} className={pill}><Icon d={icon.history} />{t('History')}</button>
                <button onClick={onDiscuss} aria-pressed={discussing} className={`${pill} ${discussing ? 'border-2 !border-accent !bg-accent-soft/60' : ''}`}>
                  <Icon d={icon.chat} />{t('Discuss')}
                  {replies > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-selected px-1.5 text-xs">{replies}</span>}
                </button>
                <MoreMenu canEdit={canEdit} copied={copied} onCopy={copyLink} first={index === 0} last={index === pages.length - 1}
                  onMove={move} onDelete={() => setDeleting(true)} />
              </div>
            )}
          </div>
          {editingNote}
          <div className="mt-[22px]">
            {page ? (page.content.trim() ? <Document source={page.content} uploads /> : <p className="text-muted">{canEdit ? t('This page is empty. Choose Edit to write it.') : t('This page is empty.')}</p>)
              : error ? <p className="text-muted">{t('The page didn’t load.')}</p> : <Bones label={t('Loading the page')}><BoneLines lines={5} /></Bones>}
          </div>
        </div>
      </div>
      {phone && (
        <div className="shrink-0 border-t border-line px-4 pb-7 pt-2.5">
          <button onClick={onDiscuss} className={`${secondaryButton} h-12 w-full gap-2 rounded-xl`}>
            <Icon d={icon.chat} size={18} />{t('Discuss')}{replies > 0 ? ` · ${repliesWords}` : ''}
          </button>
        </div>
      )}
      {sheet && (
        <Sheet label={summary.title} onClose={() => setSheet(false)}>
          {someoneElse && (
            <p role="status" className="mx-2 mb-2 rounded-xl border border-edge px-3 py-2.5 text-sm"><Trans t={t}><strong>{{ name: someoneElse.name }} is editing this page.</strong> You can edit it once {{ name: someoneElse.name }}’s done.</Trans></p>
          )}
          {canEdit && <SheetAction icon={<Icon d={icon.edit} size={20} />} label={t('Edit')} sub={someoneElse ? t('{{name}} is editing', { name: someoneElse.name }) : undefined} disabled={!!someoneElse} onClick={() => { setSheet(false); onEdit() }} />}
          <SheetAction icon={<Icon d={icon.history} size={20} />} label={t('History')} sub={versionsWords} onClick={() => { setSheet(false); onHistory() }} />
          <SheetAction icon={<Icon d={icon.chat} size={20} />} label={t('Discuss')} sub={repliesWords} onClick={() => { setSheet(false); onDiscuss() }} />
          <SheetAction icon={<Icon d={icon.link} size={20} />} label={copied ? t('Link copied') : t('Copy link')} onClick={copyLink} />
          {canEdit && index > 0 && <SheetAction icon={<Icon d={icon.up} size={20} />} label={t('Move up')} onClick={() => move(-1)} />}
          {canEdit && index < pages.length - 1 && <SheetAction icon={<Icon d={icon.down} size={20} />} label={t('Move down')} onClick={() => move(1)} />}
          {canEdit && <SheetAction icon={<Icon d={icon.trash} size={20} />} label={t('Delete page')} danger onClick={() => { setSheet(false); setDeleting(true) }} />}
        </Sheet>
      )}
      {deleting && <DeletePage channelId={channel.id} summary={summary} replies={replies} onClose={() => setDeleting(false)} onDeleted={onBack} />}
    </article>
  )
}

function MoreMenu({ canEdit, copied, onCopy, first, last, onMove, onDelete }: {
  canEdit: boolean; copied: boolean; onCopy: () => void; first: boolean; last: boolean; onMove: (by: number) => void; onDelete: () => void
}) {
  const { t } = useTranslation()
  const menu = useMenu<HTMLDivElement>()
  const item = 'flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium row-bar hover:bg-hover'
  const close = () => menu.setOpen(false)
  return (
    <div className="relative" ref={menu.ref}>
      <button onClick={() => menu.setOpen(!menu.open)} aria-haspopup="menu" aria-expanded={menu.open} aria-label={t('More for this page')} className="flex h-10 w-10 items-center justify-center rounded-pill border border-edge bg-surface hover:bg-hover">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
      </button>
      {menu.open && (
        <div role="menu" aria-label={t('More for this page')} className="absolute right-0 top-12 z-20 w-56 rounded-2xl border border-line bg-surface p-1.5 shadow-lift-1">
          <button role="menuitem" className={item} onClick={() => { onCopy() }}><Icon d={icon.link} />{copied ? t('Link copied') : t('Copy link')}</button>
          {canEdit && !first && <button role="menuitem" className={item} onClick={() => { close(); onMove(-1) }}><Icon d={icon.up} />{t('Move up')}</button>}
          {canEdit && !last && <button role="menuitem" className={item} onClick={() => { close(); onMove(1) }}><Icon d={icon.down} />{t('Move down')}</button>}
          {canEdit && <button role="menuitem" className={`${item} text-danger`} onClick={() => { close(); onDelete() }}><Icon d={icon.trash} />{t('Delete page')}</button>}
        </div>
      )}
    </div>
  )
}

function DeletePage({ channelId, summary, replies, onClose, onDeleted }: { channelId: string; summary: PageSummary; replies: number; onClose: () => void; onDeleted: () => void }) {
  const { t } = useTranslation()
  const remove = usePagesStore((s) => s.remove)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Modal title={t('Delete {{page}}?', { page: summary.title })} onClose={onClose}>
      <p className="text-[15px] leading-relaxed text-ink-soft">
        {replies
          ? t('The page goes for everyone, with its {{count}} versions and its discussion ({{replies}}). This can’t be undone.', { count: summary.version, replies: t('{{count}} replies', { count: replies, defaultValue_one: '{{count}} reply' }), defaultValue_one: 'The page goes for everyone, with its version and its discussion ({{replies}}). This can’t be undone.' })
          : t('The page goes for everyone, with its {{count}} versions. This can’t be undone.', { count: summary.version, defaultValue_one: 'The page goes for everyone, with its version. This can’t be undone.' })}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button disabled={busy} className={dangerButton} onClick={() => {
          setBusy(true)
          remove(channelId, summary.id).then(() => { onClose(); onDeleted() }).catch((err) => { setError(err instanceof ApiError ? err.message : t('That didn’t work.')); setBusy(false) })
        }}>{busy ? t('Deleting…') : t('Delete page')}</button>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ editing

/** Hold the page while the editor is open: take it, renew it, let go when done. */
function usePageLock(channelId: string, pageId: string) {
  const [state, setState] = useState<{ held: boolean; by: PageLock | null; version: number | null }>({ held: false, by: null, version: null })
  useEffect(() => {
    const path = `/api/channels/${channelId}/pages/${pageId}/lock`
    let alive = true
    const take = () => api.post<{ lock: PageLock; version: number }>(path)
      .then((r) => alive && setState((s) => ({ held: true, by: null, version: s.version ?? r.version })))
      .catch((err) => alive && err instanceof ApiError && err.status === 423 && setState((s) => ({ ...s, held: false, by: (err.body.lock as PageLock) ?? null })))
    void take()
    const renew = setInterval(take, PAGE_LOCK_RENEW_SECONDS * 1000)
    const release = () => { void fetch(path, { method: 'DELETE', credentials: 'include', keepalive: true }).catch(() => {}) }
    window.addEventListener('pagehide', release)
    return () => { alive = false; clearInterval(renew); window.removeEventListener('pagehide', release); release() }
  }, [channelId, pageId])
  return state
}

function PageEditor({ channelId, summary, phone, onDone }: { channelId: string; summary: PageSummary; phone: boolean; onDone: () => void }) {
  const { t } = useTranslation()
  const { page } = useOpenPage(channelId, summary)
  const lock = usePageLock(channelId, summary.id)
  const save = usePagesStore((s) => s.save)
  const [title, setTitle] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [base, setBase] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<Page | null>(null)
  // Their version, kept in view while you carry on with yours
  const [theirs, setTheirs] = useState<Page | null>(null)
  const [leaving, setLeaving] = useState(false)
  // Pictures and files (0.9.6): uploaded to the page, then written into the text where the cursor is.
  const area = useRef<HTMLTextAreaElement>(null)
  const pickPicture = useRef<HTMLInputElement>(null)
  const pickFile = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(0)
  const addFiles = async (files: File[]) => {
    if (!files.length) return
    setError('')
    setUploading((n) => n + files.length)
    for (const f of files) {
      try {
        const { file } = await api.uploadForm<{ file: AttachmentInfo }>(`/api/channels/${channelId}/pages/${summary.id}/files`, {}, f)
        const el = area.current
        setText((was) => {
          const now = was ?? ''
          const at = el && document.activeElement === el ? el.selectionStart : now.length
          const before = now.slice(0, at), after = now.slice(at)
          // A picture gets lines of its own; a file sits in the sentence.
          const md = uploadMarkdown(file)
          const lead = file.image ? (before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '') : (before && !/\s$/.test(before) ? ' ' : '')
          const tail = file.image ? (after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n') : (after && !/^\s/.test(after) ? ' ' : '')
          return before + lead + md + tail + after
        })
      } catch (err) {
        setError(err instanceof ApiError ? t('{{name}}: {{error}}', { name: f.name, error: err.message }) : t('{{name}} didn’t upload. Try again.', { name: f.name }))
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }
  // Start from the page as it was when the editor opened.
  useEffect(() => {
    if (!page || text !== null) return
    setTitle(page.title)
    setText(page.content)
    setBase(page.version)
  }, [page, text])
  const dirty = !!page && (title !== page.title || text !== page.content)

  const doSave = async (baseVersion: number) => {
    if (title === null || text === null) return
    setBusy(true)
    setError('')
    try {
      await save(channelId, summary.id, { title: title.trim(), content: text, baseVersion, ...(note.trim() && { note: note.trim() }) })
      onDone()
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.status === 409 && err.body.current) return setConflict(err.body.current as Page)
      if (err instanceof ApiError && err.status === 423) {
        const holder = (err.body.lock as PageLock | undefined)?.name
        return setError(holder ? t('{{name}} is editing this page now. Keep your text and save again once they’re done.', { name: holder }) : t('Someone is editing this page now. Keep your text and save again once they’re done.'))
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    }
  }
  const cancel = () => (dirty && !leaving ? setLeaving(true) : onDone())

  if (lock.by && !lock.held) {
    return (
      <div className="m-auto max-w-md p-8 text-center">
        <h2 className="font-display text-2xl font-semibold">{t('{{name}} is editing this page', { name: lock.by.name })}</h2>
        <p className="mt-2 text-muted">{t('Only one person edits a page at a time. You can edit it once {{name}}’s done.', { name: lock.by.name })}</p>
        <button onClick={onDone} className={`${secondaryButton} mt-5`}>{t('Back to the page')}</button>
      </div>
    )
  }
  if (!page || title === null || text === null || base === null) return <PageBones label={t('Loading the editor')} className="flex-1" />

  const tooLong = text.length > PAGE_MAX_LENGTH
  const editorBox = (
    <>
      <label htmlFor="page-md" className="sr-only">{t('Page text, in Markdown')}</label>
      <textarea id="page-md" ref={area} value={text} onChange={(e) => setText(e.target.value)} spellCheck
        onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); void addFiles(files) } }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDrop={(e) => { const files = [...e.dataTransfer.files]; if (files.length) { e.preventDefault(); void addFiles(files) } }}
        className={phone
          ? 'mx-4 min-h-0 flex-1 resize-none rounded-xl border border-edge bg-surface p-3.5 font-mono text-[13px] leading-relaxed text-ink outline-none focus:border-accent'
          : 'min-h-0 flex-1 resize-none bg-surface px-5 py-[18px] font-mono text-[13.5px] leading-[1.7] text-ink outline-none'} />
    </>
  )
  const toolButton = 'flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold normal-case tracking-normal text-ink hover:bg-hover disabled:text-muted'
  const tools = (
    <div role="group" aria-label={t('Add to the page')} className="flex items-center gap-1">
      {uploading > 0 && <span role="status" className="mr-1 text-[13px] font-medium normal-case tracking-normal text-muted">{t('Uploading…')}</span>}
      <button type="button" onClick={() => pickPicture.current?.click()} className={toolButton} title={t('Add a picture (or paste or drop one into the text)')}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="8.5" cy="10" r="1.5" /><path d="M21 16l-5-5-8 8" /></svg>{t('Picture')}
      </button>
      <button type="button" onClick={() => pickFile.current?.click()} className={toolButton} title={t('Add a file to download')}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3l7.5-7.5" /></svg>{t('File')}
      </button>
      <input ref={pickPicture} type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden aria-label={t('Choose pictures')}
        onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(files) }} />
      <input ref={pickFile} type="file" multiple hidden aria-label={t('Choose files')}
        onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(files) }} />
    </div>
  )
  const preview = (
    <div aria-label={t('Preview')} className={phone ? 'min-h-0 flex-1 overflow-y-auto px-[18px] py-1' : 'min-h-0 flex-1 overflow-y-auto px-7 py-5'}>
      <h1 className="mb-3 font-display text-[30px] font-semibold leading-tight [overflow-wrap:anywhere]">{title || t('Untitled')}</h1>
      {text.trim() ? <Document source={text} uploads /> : <p className="text-muted">{t('Nothing to preview yet.')}</p>}
    </div>
  )

  return (
    <section aria-label={t('Editing {{page}}', { page: page.title })} className="flex min-w-0 flex-1 flex-col">
      <div className={`chat-head flex shrink-0 items-center gap-3 border-b border-line ${phone ? 'h-[60px] px-2' : 'h-[88px] px-8'}`}>
        {phone && <button onClick={cancel} className="h-11 px-2 text-[15px] font-semibold">{t('Cancel')}</button>}
        <div className="min-w-0 flex-1">
          {!phone && <label htmlFor="page-title" className="block text-xs font-semibold text-muted">{t('Editing a page')}</label>}
          {phone && <label htmlFor="page-title" className="sr-only">{t('Title')}</label>}
          <input id="page-title" value={title} maxLength={PAGE_TITLE_MAX} onChange={(e) => setTitle(e.target.value)}
            className={`w-full bg-transparent font-display font-semibold text-ink outline-none ${phone ? 'text-center text-xl' : 'mt-0.5 text-[30px]'}`} />
        </div>
        {!phone && <button onClick={cancel} className={secondaryButton}>{t('Cancel')}</button>}
        <button onClick={() => void doSave(base)} disabled={busy || uploading > 0 || !title.trim() || tooLong || !!conflict}
          className={`${primaryButton} ${phone ? 'h-10 px-4' : ''}`}>{busy ? t('Saving…') : t('Save')}</button>
      </div>
      {leaving && (
        <div role="alert" className="mx-4 mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-edge bg-surface px-4 py-3 text-[15px] md:mx-8">
          <span className="min-w-0 flex-1">{t('Leave without saving? Your changes will be lost.')}</span>
          <button onClick={() => setLeaving(false)} className={`${secondaryButton} h-10 px-4 text-sm`}>{t('Keep editing')}</button>
          <button onClick={onDone} className={`${dangerButton} h-10 px-4 text-sm`}>{t('Leave')}</button>
        </div>
      )}
      {conflict ? (
        <Conflict theirs={conflict} mine={text}
          onKeep={() => { setTheirs(conflict); setBase(conflict.version); setConflict(null) }}
          onOverwrite={() => { setBase(conflict.version); setConflict(null); void doSave(conflict.version) }}
          onDrop={onDone} />
      ) : phone ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="m-4 mb-3 flex rounded-12 bg-selected p-[3px]">
            {(['write', 'preview'] as const).map((one) => (
              <button key={one} role="tab" aria-selected={tab === one} onClick={() => setTab(one)}
                className={`h-11 flex-1 rounded-9 text-[15px] ${tab === one ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`}>{one === 'write' ? t('Write') : t('Preview')}</button>
            ))}
          </div>
          {tab === 'write' && <div className="mx-4 mb-2 flex justify-end">{tools}</div>}
          {tab === 'write' ? editorBox : preview}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-1/2 flex-col border-r border-line">
            <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-line pl-5 pr-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Markdown')}{tools}</div>
            {editorBox}
          </div>
          <div className="flex w-1/2 flex-col">
            <div className="flex h-10 shrink-0 items-center border-b border-line px-5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{theirs ? (theirs.updatedBy ? t('{{name}}’s version, for reference', { name: theirs.updatedBy.name }) : t('Their version, for reference')) : t('Preview')}</div>
            {theirs ? <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap bg-paper px-5 py-4 font-mono text-[13px] leading-relaxed">{theirs.content}</pre> : preview}
          </div>
        </div>
      )}
      {!conflict && (
        <div className={`flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line ${phone ? 'px-4 pb-7 pt-3' : 'px-8 py-3.5'}`}>
          <label htmlFor="change-note" className="text-sm font-semibold">{t('What changed')}</label>
          <input id="change-note" value={note} maxLength={PAGE_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder={t('Optional, shown in History')}
            className="h-10 min-w-0 flex-1 rounded-10 border border-edge bg-surface px-3 text-sm outline-none focus:border-accent" />
          <span className="flex w-full items-center gap-1.5 text-[13px] text-muted md:w-auto"><Icon d={icon.lock} size={14} />{t('Only you can edit this page while it’s open here.')}</span>
          {tooLong && <p role="alert" className="w-full text-sm text-danger">{t('A page holds up to {{max, number}} characters. This is {{length, number}}.', { max: PAGE_MAX_LENGTH, length: text.length })}</p>}
          {error && <p role="alert" className="w-full text-sm text-danger">{error}</p>}
        </div>
      )}
    </section>
  )
}

/** It changed while you were editing (3.58): both texts, and what to do. */
function Conflict({ theirs, mine, onKeep, onOverwrite, onDrop }: { theirs: Page; mine: string; onKeep: () => void; onOverwrite: () => void; onDrop: () => void }) {
  const { t } = useTranslation()
  // Who saved theirs: a name, or someone no longer known (a sentence of its own, 0.9.20)
  const who = theirs.updatedBy?.name
  const saved = dayOrDate(theirs.updatedAt)
  const lines = useMemo(() => diffLines(theirs.content, mine), [theirs.content, mine])
  const col = (label: string, kind: 'del' | 'add', text: string) => (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center border-b border-line px-5 text-sm font-semibold">{label}</div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-5 py-4 font-mono text-[13px] leading-relaxed">
        {lines ? lines.filter((l) => l.kind === 'same' || l.kind === kind).map((l, i) => (
          <span key={i} className={`block ${l.kind === kind ? 'bg-ok/15' : ''}`}>{l.text || ' '}</span>
        )) : text}
      </pre>
    </div>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="alert" className="mx-4 mt-4 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3.5 text-[15px] leading-normal md:mx-8">
        {who
          ? 'time' in saved
            ? <Trans t={t}><strong>This page changed while you were editing.</strong> {{ name: who }} saved it at {{ time: saved.time }}. Nothing’s lost: both versions are below, with what each added marked.</Trans>
            : <Trans t={t}><strong>This page changed while you were editing.</strong> {{ name: who }} saved it {{ date: saved.date }}. Nothing’s lost: both versions are below, with what each added marked.</Trans>
          : 'time' in saved
            ? <Trans t={t}><strong>This page changed while you were editing.</strong> Someone saved it at {{ time: saved.time }}. Nothing’s lost: both versions are below, with what each added marked.</Trans>
            : <Trans t={t}><strong>This page changed while you were editing.</strong> Someone saved it {{ date: saved.date }}. Nothing’s lost: both versions are below, with what each added marked.</Trans>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={onKeep} className={`${primaryButton} h-10 px-4 text-sm`}>{t('Keep editing mine, with theirs in view')}</button>
          <button onClick={onOverwrite} className={`${secondaryButton} h-10 px-4 text-sm`}>{t('Save mine over theirs')}</button>
          <button onClick={onDrop} className={`${secondaryButton} h-10 px-4 text-sm`}>{t('Drop mine')}</button>
        </div>
      </div>
      <div className="mx-4 mb-5 mt-4 flex min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-surface max-md:flex-col md:mx-8">
        {col(who ? t('{{name}}’s, saved', { name: who }) : t('Someone’s, saved'), 'del', theirs.content)}
        <div className="w-px shrink-0 bg-line max-md:h-px max-md:w-auto" />
        {col(t('Yours (not saved yet)'), 'add', mine)}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ History

function PageHistory({ channelId, summary, canEdit, onBack }: { channelId: string; summary: PageSummary; canEdit: boolean; onBack: () => void }) {
  const { t } = useTranslation()
  const versions = usePagesStore((s) => s.versions)
  const versionOf = usePagesStore((s) => s.version)
  const restore = usePagesStore((s) => s.restore)
  const { page } = useOpenPage(channelId, summary)
  const [list, setList] = useState<PageVersionSummary[] | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [chosen, setChosen] = useState<PageVersion | null>(null)
  const [rendered, setRendered] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    versions(channelId, summary.id).then((r) => {
      setList(r.versions)
      setPicked((p) => p ?? r.versions[1]?.version ?? r.versions[0]?.version ?? null)
    }).catch(() => setError(i18n.t('History didn’t load.')))
  }, [channelId, summary.id, summary.version, versions])
  useEffect(() => {
    if (picked === null) return
    setChosen(null)
    versionOf(channelId, summary.id, picked).then(setChosen).catch(() => setError(i18n.t('That version didn’t load.')))
  }, [channelId, summary.id, picked, versionOf])
  const isCurrent = picked === summary.version
  const chosenDay = chosen ? dayOrDate(chosen.createdAt) : null
  const diff = useMemo(() => (chosen && page && !isCurrent ? diffLines(page.content, chosen.content) : null), [chosen, page, isCurrent])
  const who = chosen?.author?.name ?? t('Deleted User')
  const desktop = useDesktop()

  const doRestore = async () => {
    if (!chosen) return
    setBusy(true)
    setError('')
    try {
      await restore(channelId, summary.id, chosen.version)
      onBack()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      setBusy(false)
    }
  }

  const listView = (
    <div className={desktop ? 'w-[360px] shrink-0 overflow-y-auto border-r border-line p-4' : 'p-3'}>
      {!list ? <Bones label={t('Loading the history')}><BoneRows rows={4} picture={32} row="mb-1 gap-3 border border-transparent p-3" /></Bones> : list.map((v) => {
        const on = v.version === picked
        return (
          <button key={v.version} aria-pressed={on} onClick={() => setPicked(v.version)}
            className={`mb-1 flex w-full gap-3 rounded-xl p-3 text-left ${on ? 'border-2 border-accent bg-accent-soft/60' : 'border border-transparent hover:bg-hover'}`}>
            {v.author ? <Avatar id={v.author.id} name={v.author.name} image={v.author.image} size={32} /> : <span className="h-8 w-8 shrink-0 rounded-avatar bg-track" />}
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-semibold">{v.author?.name ?? t('Deleted User')}</span><span className="text-[13px] text-muted">{when(v.createdAt)}</span></span>
              <span className={`mt-0.5 block text-sm ${v.note || v.restoredFrom ? '' : 'italic text-muted'}`}>
                {v.restoredFrom ? t('Restored version {{version}}', { version: v.restoredFrom }) : v.note || (v.version === 1 ? t('Created the page') : t('No note'))}
              </span>
            </span>
            {v.version === summary.version && <span className="self-start rounded-pill bg-selected px-2 py-0.5 text-xs font-semibold">{t('Current')}</span>}
          </button>
        )
      })}
    </div>
  )

  return (
    <section aria-label={t('History of {{page}}', { page: summary.title })} className="flex min-w-0 flex-1 flex-col">
      <div className={`chat-head flex shrink-0 items-center gap-3 border-b border-line ${desktop ? 'h-[88px] px-8' : 'h-[60px] px-2'}`}>
        <button onClick={onBack} aria-label={t('Back to {{page}}', { page: summary.title })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover"><BackChevron size={22} /></button>
        <div className="min-w-0 flex-1">
          <FitText as="h1" text={t('History of {{page}}', { page: summary.title })} steps={desktop ? historyHead : historyBar} className={`font-display font-semibold ${desktop ? '' : 'leading-7'}`} />
          {desktop && <p className="text-sm text-muted">{canEdit
            ? t('{{count}} versions. Everyone who can read the page can see them; you can restore one.', { count: summary.version, defaultValue_one: '{{count}} version. Everyone who can read the page can see them; you can restore one.' })
            : t('{{count}} versions. Everyone who can read the page can see them; editors can restore one.', { count: summary.version, defaultValue_one: '{{count}} version. Everyone who can read the page can see them; editors can restore one.' })}</p>}
        </div>
      </div>
      <div className={`flex min-h-0 flex-1 ${desktop ? '' : 'flex-col overflow-y-auto'}`}>
        {listView}
        <div className={`flex min-w-0 flex-1 flex-col ${desktop ? 'p-5 px-8' : 'p-4'}`}>
          {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
          {!chosen ? <Bones label={t('Loading this version')}><BoneLines lines={4} /></Bones> : (
            <>
              <div className="mb-3.5 flex flex-wrap items-center gap-3">
                <div className="min-w-0 basis-full">
                  <h2 className="text-[17px] font-semibold">{isCurrent ? t('The current version') : chosenDay && 'time' in chosenDay
                    ? t('{{name}}’s version, today at {{time}}, compared with the current one', { name: who, time: chosenDay.time })
                    : t('{{name}}’s version, {{date}}, compared with the current one', { name: who, date: chosenDay && 'date' in chosenDay ? chosenDay.date : '' })}</h2>
                  {chosen.title !== summary.title && <p className="mt-0.5 text-sm text-muted">{t('Its title was “{{title}}”.', { title: chosen.title })}</p>}
                </div>
                {!isCurrent && <button onClick={() => setRendered((r) => !r)} aria-pressed={rendered} className={pill}>{rendered ? t('Compare with current') : t('View this version')}</button>}
                {canEdit && !isCurrent && <button onClick={() => void doRestore()} disabled={busy} className={`${primaryButton} h-10 gap-2 px-4 text-sm`}><Icon d={icon.restore} />{busy ? t('Restoring…') : t('Restore this version')}</button>}
              </div>
              {isCurrent || rendered ? (
                <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-line bg-surface p-6"><Document source={chosen.content} uploads /></div>
              ) : diff ? (
                <>
                  <div className="mb-2.5 flex flex-wrap gap-4 text-[13px] text-muted">
                    <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border border-danger/40 bg-danger-soft" />{t('Only in the current page')}</span>
                    <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border border-ok/40 bg-ok/25" />{t('Only in {{name}}’s version', { name: who })}</span>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-line bg-surface py-3 font-mono text-[13px] leading-[1.75]">
                    {withContext(diff).map((l, i) => l.kind === 'fold' ? (
                      <div key={i} className="px-4 py-0.5 text-muted">⋯ {t('{{count}} lines the same', { count: l.count, defaultValue_one: '{{count}} line the same' })}</div>
                    ) : (
                      <div key={i} className={`flex gap-3 px-4 ${l.kind === 'add' ? 'bg-ok/15' : l.kind === 'del' ? 'bg-danger-soft' : ''}`}>
                        <span className={`w-3.5 shrink-0 font-bold ${l.kind === 'add' ? 'text-ok' : l.kind === 'del' ? 'text-danger' : ''}`} aria-label={l.kind === 'add' ? t('Only in {{name}}’s version', { name: who }) : l.kind === 'del' ? t('Only in the current page') : undefined}>
                          {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}
                        </span>
                        <span className={`min-w-0 whitespace-pre-wrap break-words ${l.kind === 'del' ? 'line-through decoration-danger/50' : ''}`}>{l.text || ' '}</span>
                      </div>
                    ))}
                    {diff.every((l) => l.kind === 'same') && <p className="px-4 text-muted">{chosen.title !== summary.title ? t('The text is the same; only the title differs.') : t('The text is the same.')}</p>}
                  </div>
                </>
              ) : page ? (
                <p className="text-muted">{t('These are too long to compare line by line. Choose View this version to read it.')}</p>
              ) : <Bones label={t('Loading the comparison')}><BoneLines lines={4} /></Bones>}
              {canEdit && !isCurrent && <p className="mt-3 text-[13px] text-muted">{t('Restoring saves {{name}}’s text as a new version, so the current one stays in History. It’s in the audit log.', { name: who })}</p>}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
