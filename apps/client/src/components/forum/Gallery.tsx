import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Permissions, tk, type ForumPostRow, type ForumSort, type ForumTag, type GalleryView } from '@slandr/shared'
import { api } from '../../lib/api'
import type { Channel } from '../../lib/types'
import { useDesktop } from '../../lib/media'
import { labelList } from '../../lib/clock'
import { useBlur, useRevealed } from '../../lib/sensitive'
import { useChannelCan, useServerStore } from '../../stores/serverStore'
import { HeldMessages } from '../chat/HeldMessages'
import { BlurredPicture, HidePill, SensitiveCover } from '../chat/Viewer'
import { LengthMark, PlayMark, PreparingVideo } from '../chat/VideoPlayer'
import { ReactionEmoji } from '../chat/Reactions'
import { Avatar } from '../ui/Avatar'
import { Bones } from '../ui/Bones'
import { EmptyState } from '../ui/EmptyState'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Sheet } from '../ui/Sheet'
import { radioKeys } from '../ui/Choice'
import { ForumIcon, ICON, PostRow, TagChip } from './parts'
import { useForumEvents } from './ForumBody'
import { Masonry } from '../ui/Masonry'
import { GalleryViewer } from './GalleryViewer'
import { usePostPages } from './usePostPages'

/*
 * A forum with the Gallery layout (0.9.18, boards 18.34, 18.41, 18.43): each post shown by its first picture. Masonry
 * by default (each picture whole, at its own shape, each card into the shortest column, left to right: 4 columns from
 * 1100 px, 3 from 720, else 2), or Grid (square crops, 5 across at 1440, 2 on a phone), Large (one post at a time, its
 * picture whole up to 720 px) or the forum's List. Which one is each person's, remembered per gallery; the forum says
 * where it starts. Every post is listed, open or closed (no tabs). A post without a picture (one from before the forum
 * became a gallery) is a card of its title on the accent's tint.
 */

export type GalleryList = { posts: ForumPostRow[]; open: number; closed: number; more: boolean; tags: ForumTag[]; requireTag: boolean; sort: ForumSort; layout: 'list' | 'gallery'; galleryView: GalleryView; view: GalleryView }

// (Their labels are phrases, drawn with t())
const ORDERS: { value: ForumSort; label: string }[] = [{ value: 'activity', label: tk('Latest activity') }, { value: 'newest', label: tk('Newest') }, { value: 'reactions', label: tk('Most reactions') }]
export const VIEWS: { value: GalleryView; label: string; path: string }[] = [
  { value: 'masonry', label: tk('Masonry'), path: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z' },
  { value: 'grid', label: tk('Grid'), path: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z' },
  { value: 'large', label: tk('Large'), path: 'M5 4h14v12H5zM9 20h6' },
  { value: 'list', label: tk('List'), path: 'M4 6h16M4 12h16M4 18h16' },
]
const FOOT = 68 // a card's title and author line, and its 1 px border above and below, in px
const TITLE_CARD = 186 // a card without a picture

/** How wide an element is, as it changes. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const watch = new ResizeObserver(() => setWidth(el.clientWidth))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return [ref, width] as const
}

export const masonryColumns = (width: number) => (width >= 1100 ? 4 : width >= 720 ? 3 : 2)
export const gridColumns = (width: number) => (width >= 1000 ? 5 : width >= 760 ? 4 : width >= 500 ? 3 : 2)

/** The cards' picture: whole at its shape (masonry, large) or cropped square (grid); blurred while it's Sensitive. */
function CardPicture({ post, square, name }: { post: ForumPostRow; square?: boolean; name: string }) {
  const cover = post.cover!
  const { blurred, revealed } = useBlur(post.id, post.sensitive)
  const show = useRevealed((s) => s.show), hide = useRevealed((s) => s.hide)
  // A video still waiting its turn (0.9.19, part twelve): the box saying so, 16:9 until its size is known
  const ratio = cover.width && cover.height ? cover.width / cover.height : cover.state === 'preparing' ? 16 / 9 : 1
  if (cover.state === 'preparing') {
    return (
      <span className="relative block overflow-hidden" style={{ aspectRatio: square ? '1' : String(ratio) }}>
        <PreparingVideo video={cover} fill className="absolute inset-0 !rounded-none !border-0" />
      </span>
    )
  }
  return (
    <span className="relative block overflow-hidden bg-hover" style={{ aspectRatio: square ? '1' : String(ratio) }}>
      {/* Its small copy (a card is 720 px at most), never the file; a Sensitive one's only blurred, until Show */}
      {blurred ? <BlurredPicture image={cover} className="absolute inset-0 h-full w-full" />
        : <img src={cover.previewUrl ?? cover.url} alt={cover.altText || name} loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
      {/* A video's cover (0.9.18): the play mark and its length; it plays in the viewer, never in the grid */}
      {cover.video && !blurred && <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center"><PlayMark size={square ? 44 : 52} /></span>}
      {cover.video && !blurred && <LengthMark seconds={cover.video.duration} />}
      {blurred && <SensitiveCover onShow={() => show(post.id)} />}
      {revealed && <HidePill onHide={() => hide(post.id)} className={post.pictures > 1 ? 'right-2 top-10' : 'right-2 top-2'} />}
    </span>
  )
}

const Badge = ({ children, className }: { children: React.ReactNode; className: string }) => (
  <span className={`absolute z-[2] inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-pill px-2 text-xs font-semibold backdrop-blur ${className}`}>{children}</span>
)

/** A post as a card: its first picture (or, without one, its title on the accent's tint), its title, author, reactions and replies. */
function GalleryCard({ post, square, large, tagOf, onOpen }: { post: ForumPostRow; square?: boolean; large?: boolean; tagOf: (id: string) => ForumTag | undefined; onOpen: () => void }) {
  const { t } = useTranslation()
  const name = post.title || post.firstLine || t('A post')
  const author = post.author?.name ?? t('Deleted User')
  const label = labelList([
    name,
    ...(post.cover?.video ? [t('a video')] : post.cover?.state === 'preparing' ? [t('a video being prepared')] : []),
    ...(post.pictures > 1 ? [t('{{count}} pictures', { count: post.pictures, defaultValue_one: '{{count}} picture' })] : []),
    ...(post.sensitive ? [t('sensitive')] : []),
    t('by {{name}}', { name: author }),
    t('{{count}} reactions', { count: post.reactions, defaultValue_one: '{{count}} reaction' }),
    t('{{count}} replies', { count: post.replies, defaultValue_one: '{{count}} reply' }),
    ...(post.unread ? [t('new')] : []),
  ])
  return (
    <article className={`glow group relative overflow-hidden rounded-14 border border-line bg-surface text-ink hover:border-edge ${large ? 'mx-auto w-full max-w-[720px]' : ''}`}>
      {/* The whole card opens it; Show and Hide on a Sensitive picture stand above */}
      <button type="button" onClick={onOpen} aria-label={label} className="absolute inset-0 z-[1] rounded-14 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent" />
      <div className="pointer-events-none relative [&_button]:pointer-events-auto">
        {post.cover ? <CardPicture post={post} square={square} name={name} /> : (
          <span className={`flex flex-col gap-2 bg-accent-soft px-3.5 py-3.5 text-accent-ink ${square ? 'aspect-square' : 'min-h-[120px]'}`}>
            <ForumIcon size={18} />
            <span className={`break-words text-[13px] leading-snug text-ink-soft ${square ? 'line-clamp-5' : 'line-clamp-3'}`}>{post.excerpt}</span>
          </span>
        )}
        <span className="absolute left-2 top-2 z-[2] flex gap-1.5">
          {post.unread && <span className="inline-flex h-6 items-center rounded-pill bg-accent px-2 text-[11px] font-bold uppercase tracking-[.06em] text-on-accent">{t('New')}</span>}
          {post.pinnedAt && <span className="inline-flex h-6 items-center gap-1 rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8]"><svg width="12" height="12" viewBox="0 0 24 24" {...ICON}><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v6" /></svg>{/* A phone's narrow card keeps the pin alone when New is beside it */}<span className={post.unread ? 'sr-only md:not-sr-only' : ''}>{t('Pinned')}</span></span>}
        </span>
        {post.pictures > 1 && <Badge className="right-2 top-2 bg-[rgba(18,16,14,.74)] text-[#f6f1e8]"><svg width="13" height="13" viewBox="0 0 24 24" {...ICON}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></svg><span className="sr-only">{t('Pictures:')} </span>{post.pictures}</Badge>}
      </div>
      <div className={`pointer-events-none relative ${large ? 'px-5 pb-4 pt-3.5' : 'px-3 pb-[11px] pt-[9px]'}`}>
        {/* Neither a title nor words: only who posted it */}
        {(post.title || post.firstLine) && <div className={`truncate leading-[1.35] ${post.title ? 'font-semibold' : 'text-ink-soft'} ${large ? 'text-[19px]' : 'text-[15px]'}`}>{name}</div>}
        {large && post.title && post.excerpt && <p className="mt-1.5 line-clamp-3 break-words text-[15px] leading-relaxed text-ink-soft">{post.excerpt}</p>}
        {large && post.tagIds.length > 0 && <div className="mt-2.5 flex flex-wrap gap-1.5">{post.tagIds.map((id) => { const tag = tagOf(id); return tag ? <TagChip key={id} tag={tag} small /> : null })}</div>}
        <div className={`flex items-center gap-[7px] whitespace-nowrap text-[13px] text-muted ${large ? 'mt-3' : post.title || post.firstLine ? 'mt-[5px]' : ''}`}>
          <Avatar id={post.author?.id || post.id} name={author} image={post.author?.image ?? null} size={20} />
          <span className="min-w-0 flex-1 truncate">{author}</span>
          {post.topReaction && <span className="inline-flex shrink-0 items-center gap-[3px]"><ReactionEmoji emoji={post.topReaction} size={14} />{post.reactions}</span>}
          <span className="inline-flex shrink-0 items-center gap-[3px]"><svg width="14" height="14" viewBox="0 0 24 24" {...ICON}><path d="M4 5h16v11H9l-5 4z" /></svg>{post.replies}</span>
        </div>
      </div>
    </article>
  )
}

/** The view switch: Masonry, Grid, Large and List, beside Order (on a phone, in the Order and view sheet); Media's has the first two. */
export function ViewSwitch<V extends GalleryView>({ value, onPick, wide, views = VIEWS as { value: V; label: string; path: string }[] }: { value: V; onPick: (v: V) => void; wide?: boolean; views?: { value: V; label: string; path: string }[] }) {
  const { t } = useTranslation()
  return (
    <div role="radiogroup" aria-label={t('View')} onKeyDown={radioKeys} className={`inline-flex shrink-0 rounded-12 bg-selected p-[3px] ${wide ? 'w-full' : ''}`}>
      {views.map((v) => (
        <button key={v.value} type="button" role="radio" aria-checked={value === v.value} aria-label={wide ? undefined : t(v.label)} title={wide ? undefined : t(v.label)} tabIndex={value === v.value ? 0 : -1} onClick={() => onPick(v.value)}
          className={`flex items-center justify-center gap-2 rounded-9 ${wide ? 'h-11 flex-1 text-sm' : 'h-[34px] w-[38px]'} ${value === v.value ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'text-ink-soft hover:bg-hover'}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d={v.path} /></svg>{wide && t(v.label)}
        </button>
      ))}
    </div>
  )
}

/**
 * The cards, drawn again only when the posts, the view or the width change (0.10.2): opening the viewer over them drew
 * every card again, 7 ms of a phone's opening task.
 */
const Cards = memo(function Cards({ posts, view: shown, width, desktop, tags, onOpen: open, onOpenPost }: {
  posts: ForumPostRow[]; view: GalleryView; width: number; desktop: boolean; tags: ForumTag[]; onOpen: (p: ForumPostRow) => void; onOpenPost: (id: string) => void
}) {
  const tagOf = (id: string) => tags.find((x) => x.id === id)
  if (shown === 'list') return <ul className="mt-4 space-y-2.5">{posts.map((p) => <li key={p.id}><PostRow post={p} tagOf={tagOf} onOpen={() => onOpenPost(p.id)} /></li>)}</ul>
  if (shown === 'large') return <ul className="mt-4 space-y-5">{posts.map((p) => <li key={p.id}><GalleryCard post={p} large tagOf={tagOf} onOpen={() => open(p)} /></li>)}</ul>
  if (shown === 'grid') {
    return (
      <ul className="mt-4 grid gap-3 md:gap-4" style={{ gridTemplateColumns: `repeat(${gridColumns(width)}, minmax(0, 1fr))` }}>
        {posts.map((p) => <li key={p.id}><GalleryCard post={p} square tagOf={tagOf} onOpen={() => open(p)} /></li>)}
      </ul>
    )
  }
  return <Masonry items={posts} columns={masonryColumns(width)} width={width} gap={desktop ? 16 : 12} mark="post" className="mt-4"
    estimate={(p, w) => (p.cover?.width && p.cover.height ? (w * p.cover.height) / p.cover.width + FOOT : TITLE_CARD)}
    card={(p) => <GalleryCard post={p} tagOf={tagOf} onOpen={() => open(p)} />} />
})

export function GalleryList({ serverId, channel, onOpenPost, onWrite }: { serverId: string; channel: Channel; onOpenPost: (id: string) => void; onWrite: () => void }) {
  const { t } = useTranslation()
  const serverName = useServerStore((st) => st.servers.find((x) => x.id === serverId)?.name) ?? ''
  // A post here starts with a picture: it takes Attach files as well (which an instance's locked Files setting withholds)
  const canSend = useChannelCan(serverId, channel.id, Permissions.SEND_MESSAGES), canAttach = useChannelCan(serverId, channel.id, Permissions.ATTACH_FILES)
  const canPost = canSend && canAttach
  const desktop = useDesktop()
  const [tag, setTag] = useState<string | null>(null)
  const [sort, setSort] = useState<ForumSort | null>(null)
  const [view, setView] = useState<GalleryView | null>(null)
  const [q, setQ] = useState('')
  const [sheet, setSheet] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  const [box, width] = useWidth<HTMLDivElement>()
  const base = `/api/servers/${serverId}/channels/${channel.id}`

  const params = new URLSearchParams({ state: 'all' })
  if (tag) params.set('tag', tag)
  if (sort) params.set('sort', sort)
  if (q.trim()) params.set('q', q.trim())
  // Page by page, Show more adding the next (0.10.2), and read again whole after a change
  const { list, failed, load, more, reread } = usePostPages<GalleryList>(`${base}/posts?${params}`)
  useEffect(() => { const wait = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(wait) }, [load, q])
  useForumEvents(channel.id, 'gallery', (gone) => void reread(gone))

  const shown = view ?? list?.view ?? channel.forumGalleryView ?? 'masonry'
  const pick = (v: GalleryView) => {
    setView(v)
    void api.put(`${base}/gallery-view`, { view: v }).catch(() => {})
  }
  const filtering = !!tag || !!q.trim()
  // A card opens the viewer at its picture; one without a picture opens the post
  const open = useCallback((p: ForumPostRow) => (p.cover ? setViewing(p.id) : onOpenPost(p.id)), [onOpenPost])
  const posts = list?.posts ?? []

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-4 md:px-9 md:pb-10">
      <div ref={box} className="mx-auto w-full max-w-[1400px]">
        <div className="mb-3 empty:hidden"><HeldMessages serverId={serverId} serverName={serverName} channelId={channel.id} /></div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
          <label className="flex h-11 min-w-0 flex-1 basis-40 items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 md:max-w-[280px]">
            <svg width="16" height="16" viewBox="0 0 24 24" {...ICON}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input aria-label={t('Search posts in {{channel}}', { channel: channel.name })} placeholder={t('Search posts')} value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 border-none bg-transparent text-sm text-ink outline-none" />
          </label>
          {desktop ? (
            <>
              <span className="flex-1" />
              <div className="flex min-h-10 items-center gap-2 text-[13px] text-muted">
                <span aria-hidden="true">{t('Order')}</span>
                <Select label={t('Order')} value={sort ?? list?.sort ?? 'activity'} onChange={(v) => setSort(v)} options={ORDERS.map((o) => ({ ...o, label: t(o.label) }))} />
              </div>
              <ViewSwitch value={shown} onPick={pick} />
              {canPost && <button onClick={onWrite} className={`${primaryButton} h-10 gap-2 text-sm`}><svg width="16" height="16" viewBox="0 0 24 24" {...ICON}><path d="M12 5v14M5 12h14" /></svg>{t('New post')}</button>}
            </>
          ) : (
            <button type="button" onClick={() => setSheet(true)} aria-label={t('Order and view')} aria-haspopup="dialog" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border border-edge bg-surface text-ink hover:bg-hover">
              <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4" /></svg>
            </button>
          )}
        </div>
        {!!list?.tags.length && (
          <div role="group" aria-label={t('Filter by tag')} className="mt-3 flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">
            <button type="button" aria-pressed={!tag} onClick={() => setTag(null)} className={`inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-pill border px-3 text-[13px] md:h-8 md:min-w-0 ${!tag ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-edge bg-surface font-medium text-ink-soft hover:bg-hover'}`}>{t('All')}</button>
            {list.tags.map((one) => <TagChip key={one.id} tag={one} on={tag === one.id} onClick={() => setTag(tag === one.id ? null : one.id)} />)}
          </div>
        )}
        {!canPost && list && posts.length > 0 && (
          <p role="note" className="mt-4 rounded-12 bg-accent-soft px-4 py-3 text-sm text-ink">{canSend
            ? t('You can look here and reply in any post. Every post in {{channel}} starts with a picture, and your roles here don’t include Attach files.', { channel: channel.name })
            : t('You can look here and reply in any post. Posting in {{channel}} is for some roles only.', { channel: channel.name })}</p>
        )}
        {failed && <p role="alert" className="mt-6 text-sm text-danger">{t('The posts didn’t load.')} <button className="font-semibold underline" onClick={() => void load()}>{t('Try again')}</button></p>}
        {!list && !failed && <Bones label={t('Loading posts')} className="mt-4"><div className="grid grid-cols-2 gap-4 md:grid-cols-4">{[220, 300, 260, 180, 240, 200, 280, 230].map((h, i) => <div key={i} className="rounded-14 border border-line bg-surface" style={{ height: h }} />)}</div></Bones>}
        {list && posts.length === 0 && (filtering ? (
          <p className="mt-10 text-center text-sm text-muted">{t('No posts match.')}</p>
        ) : (
          <EmptyState size="page" className="mt-6 md:mt-10" title={t('No posts in {{channel}} yet', { channel: channel.name })} action={canPost && <button onClick={onWrite} className={primaryButton}>{t('Post the first picture')}</button>}>
            {t('A gallery shows each post by its first picture. Post yours: one or more pictures, a title if you like, and its tags.')}
          </EmptyState>
        ))}
        {list && posts.length > 0 && width > 0 && <Cards posts={posts} view={shown} width={width} desktop={desktop} tags={list.tags} onOpen={open} onOpenPost={onOpenPost} />}
        {list?.more && <div className="mt-4 text-center"><button onClick={() => void more()} className={`${secondaryButton} h-10 text-sm`}>{t('Show more')}</button></div>}
      </div>
      {!desktop && canPost && (
        <button onClick={onWrite} className={`${primaryButton} fixed bottom-[calc(16px+env(safe-area-inset-bottom))] right-4 z-20 h-12 gap-2 shadow-lift-1`}>
          <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d="M12 5v14M5 12h14" /></svg>{t('New post')}
        </button>
      )}
      {sheet && (
        <Sheet label={t('Order and view')} onClose={() => setSheet(false)}>
          <div className="px-5 pb-5">
            <div id="gallery-order" className="pb-1 pt-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Order')}</div>
            <div role="radiogroup" aria-labelledby="gallery-order" onKeyDown={radioKeys}>
              {ORDERS.map((o) => {
                const on = (sort ?? list?.sort ?? 'activity') === o.value
                return (
                  <button key={o.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => setSort(o.value)} className="flex min-h-[52px] w-full items-center gap-3.5 text-left text-[16px]">
                    <span aria-hidden="true" className={`h-[18px] w-[18px] shrink-0 rounded-full border-2 ${on ? 'border-[5px] border-accent' : 'border-faint'}`} />{t(o.label)}
                  </button>
                )
              })}
            </div>
            <div className="pb-2 pt-3 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('View')}</div>
            <ViewSwitch value={shown} onPick={pick} wide />
            <p className="mt-2.5 text-[13px] text-muted">{t('Yours alone, remembered for this gallery.')}</p>
          </div>
        </Sheet>
      )}
      {viewing && list && (
        <GalleryViewer serverId={serverId} channel={channel} posts={posts.filter((p) => p.cover)} tags={list.tags} startId={viewing} more={list.more ? more : undefined}
          onClose={() => setViewing(null)} onOpenPost={(id) => { setViewing(null); onOpenPost(id) }} />
      )}
    </div>
  )
}

