import { useTranslation } from 'react-i18next'
import { tk, type ForumPostRow, type ForumTag } from '@slandr/shared'
import { labelList } from '../../lib/clock'
import { timeAgo, useMinute } from '../../lib/time'
import { Avatar } from '../ui/Avatar'

/*
 * What a forum's list and a gallery (0.9.18) share: tags as chips, the forum's and the gallery's marks, a post's row
 * in the list (a gallery's List view is the same list).
 */

// A tag's color is one of eight names; these read on a light and a dark page.
export const TAG_COLOR: Record<string, string> = { slate: '#7a8394', iris: '#6b7fd6', amber: '#c9703f', ochre: '#b8891a', red: '#cf4d3f', pine: '#3f9a82', plum: '#b3457f', ocean: '#3a8fb3' }
// Their names, as a screen reader says them (0.9.20: each a phrase, drawn with t())
export const TAG_COLOR_NAMES: Record<string, string> = { slate: tk('slate'), iris: tk('iris'), amber: tk('amber'), ochre: tk('ochre'), red: tk('red'), pine: tk('pine'), plum: tk('plum'), ocean: tk('ocean') }

export function TagChip({ tag, small, on, onClick, locked }: { tag: Pick<ForumTag, 'name' | 'color' | 'moderated'>; small?: boolean; on?: boolean; onClick?: () => void; locked?: boolean }) {
  const { t } = useTranslation()
  // One you can press is 44 px tall on a phone; one that only shows keeps its size.
  const height = onClick ? (small ? 'h-11 md:h-[22px]' : 'h-11 md:h-8') : small ? 'h-[22px]' : 'h-8'
  const cls = `inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border ${height} ${small ? 'px-2 text-xs' : 'px-3 text-[13px]'} ${
    on ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-edge bg-surface font-medium text-ink-soft'} ${onClick && !locked ? 'hover:bg-hover' : ''} ${locked ? 'opacity-60' : ''}`
  const inner = <><span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: TAG_COLOR[tag.color ?? 'slate'] ?? TAG_COLOR.slate }} />{tag.name}</>
  return onClick
    ? <button type="button" aria-pressed={!!on} disabled={locked} title={locked ? t('Only moderators set this tag') : undefined} onClick={onClick} className={cls}>{inner}</button>
    : <span className={cls}>{inner}</span>
}

export const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
export const ForumIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-4 3v-3a2 2 0 0 1-2-2z" /><path d="M19 9a2 2 0 0 1 2 2v9l-3.5-2.5H12" /></svg>
)
/** The Media view's mark (0.9.18): a picture over another, in a channel's header, the server's menu and Media's own. */
export const MediaIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M8 8h12v12H8zM4 16V4h12M8 17l3.5-3.5 2.5 2.5 2-2 4 4M16.5 11.5h.01" /></svg>
)
export function PinIcon() {
  const { t } = useTranslation()
  return <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} role="img" aria-label={t('Pinned')} aria-hidden={undefined} className="shrink-0 text-warn"><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v6" /></svg>
}
export function LockIcon() {
  const { t } = useTranslation()
  return <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} role="img" aria-label={t('Locked')} aria-hidden={undefined} className="shrink-0 text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
}

/** A gallery's mark (0.9.18): a picture in its frame, where a forum has its two bubbles. */
export const GalleryIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 16l5-5 4 4 3-3 6 6" /><circle cx="15.5" cy="8.5" r="1.5" /></svg>
)

/** The mark for a forum: a gallery's frame or the forum's bubbles. */
export const ForumMark = ({ gallery, size = 16 }: { gallery?: boolean; size?: number }) => (gallery ? <GalleryIcon size={size} /> : <ForumIcon size={size} />)

/** A post's row in the list: its title (or, a gallery's without one, its first line), first lines, tags, author and replies. */
export function PostRow({ post: p, tagOf, onOpen }: { post: ForumPostRow; tagOf: (id: string) => ForumTag | undefined; onOpen: () => void }) {
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const { t } = useTranslation()
  const title = p.title || p.firstLine
  const replies = t('{{count}} replies', { count: p.replies, defaultValue_one: '{{count}} reply' })
  const author = p.author?.name ?? t('Deleted User')
  return (
    <button onClick={onOpen} aria-label={labelList([title || t('A post'), replies, ...(p.unread ? [t('new replies')] : [])])}
      className="glow flex w-full items-start gap-3.5 rounded-14 border border-line bg-surface px-4 py-3.5 text-left hover:border-edge md:px-5 md:py-4">
      <span className="hidden sm:block"><Avatar id={p.author?.id || p.id} name={author} image={p.author?.image ?? null} size={40} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start gap-2">
          {p.pinnedAt && <span className="mt-1"><PinIcon /></span>}
          {p.locked && <span className="mt-1"><LockIcon /></span>}
          <span className={`text-[17px] leading-snug ${p.title ? 'font-semibold' : 'text-ink-soft'}`}>{title}</span>
          {p.unread && <span className="mt-0.5 inline-flex h-5 shrink-0 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('New')}</span>}
        </span>
        {p.excerpt && p.title && <span className="mt-1 line-clamp-2 break-words text-sm text-ink-soft">{p.excerpt}</span>}
        <span className="mt-2.5 flex flex-wrap items-center gap-2 text-[13px] text-muted">
          {p.tagIds.map((id) => { const tag = tagOf(id); return tag ? <TagChip key={id} tag={tag} small /> : null })}
          <span>{author} · {replies} · {p.lastReplyAt ? (p.lastReplier ? t('last reply from {{name}}, {{time}}', { name: p.lastReplier, time: timeAgo(p.lastReplyAt) }) : t('last reply, {{time}}', { time: timeAgo(p.lastReplyAt) })) : timeAgo(p.createdAt)}</span>
        </span>
      </span>
    </button>
  )
}
