import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { radioKeys } from '../ui/Choice'
import { FORUM_TAG_COLORS, FORUM_TAGS_MAX, type ForumLayout, type ForumSort, type ForumTag, type ForumTagColor, type GalleryView } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { Channel } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { EmptyState } from '../ui/EmptyState'
import { TAG_COLOR, TAG_COLOR_NAMES } from './parts'
import { VIEWS } from './Gallery'
import { PageHeader } from '../layout/SettingsPage'
import { useUnsaved } from '../../lib/leaveGuard'

/**
 * A forum's own settings (0.9.11): its tags (up to 20; one can be the
 * moderators' to set), whether every post needs one, and how its list
 * starts out. Its guidelines are the channel's topic, on Overview.
 * Since 0.9.18 its layout comes first (List or Gallery, board 18.33), with
 * where a gallery's view starts, and Order (Most reactions added) beside it.
 */
export function ForumSettings({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation()
  const upsertChannel = useServerStore((s) => s.upsertChannel)
  const [tags, setTags] = useState<ForumTag[] | null>(null)
  const [editing, setEditing] = useState<ForumTag | 'new' | null>(null)
  const [error, setError] = useState('')
  const base = `/api/servers/${serverId}/channels/${channel.id}`
  const load = () => api.get<{ tags: ForumTag[] }>(`${base}/tags`).then((r) => setTags(r.tags)).catch(() => setError(t('The tags didn’t load.')))
  useEffect(() => { void load() }, [base]) // eslint-disable-line react-hooks/exhaustive-deps

  const [posts, setPosts] = useState<{ without: number; more: boolean } | null>(null)
  // How many posts have no picture, for what switching to Gallery says of them
  useEffect(() => {
    api.get<{ posts: { cover: unknown }[]; more: boolean; open: number; closed: number }>(`${base}/posts?state=all&limit=50`)
      .then((r) => setPosts({ without: r.posts.filter((p) => !p.cover).length, more: r.more })).catch(() => {})
  }, [base, channel.forumLayout])
  const set = async (body: { forumRequireTag?: boolean; forumSort?: ForumSort; forumLayout?: ForumLayout; forumGalleryView?: GalleryView }) => {
    setError('')
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(base, body)
      upsertChannel({ ...channel, ...updated })
    } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not save.')) }
  }
  const full = (tags?.length ?? 0) >= FORUM_TAGS_MAX
  const layout = channel.forumLayout ?? 'list'

  return (
    <>
      <PageHeader title={t('Tags and posts')} sub={t('How {{channel}} sorts its posts, and what it asks of someone writing one. Its guidelines are the topic, on Overview.', { channel: channel.name })} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <section aria-labelledby="forum-layout" className="mb-5 rounded-14 border border-line bg-surface px-5 pb-4 pt-5">
        <h2 id="forum-layout" className="text-[17px] font-semibold">{t('Layout')}</h2>
        <p className="mt-0.5 text-[13px] text-muted">{t('How the posts show. Switching keeps every post, its replies and its tags.')}</p>
        <div role="radiogroup" aria-labelledby="forum-layout" onKeyDown={radioKeys} className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(['list', 'gallery'] as const).map((l) => {
            const on = layout === l
            return (
              <button key={l} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => void set({ forumLayout: l })}
                className={`rounded-14 text-left ${on ? 'border-2 border-accent bg-accent-soft/60 p-[11px]' : 'border border-edge bg-panel p-3 hover:bg-hover'}`}>
                <LayoutPicture gallery={l === 'gallery'} />
                <span className="mt-2.5 flex items-center gap-2 text-[15px] font-semibold">
                  <span aria-hidden="true" className={`h-[18px] w-[18px] shrink-0 rounded-full ${on ? 'border-[5px] border-accent' : 'border-2 border-faint'}`} />{l === 'list' ? t('List') : t('Gallery')}
                </span>
                <span className="mt-0.5 block text-[13px] leading-snug text-muted">{l === 'list' ? t('Each post as its title and first lines. For questions, guides and talk.') : t('Each post as its first picture, at its own shape. Every post carries a picture.')}</span>
              </button>
            )
          })}
        </div>
        {layout === 'gallery' && (
          <p role="note" className="mt-3 rounded-12 bg-accent-soft px-4 py-3 text-[13px] leading-snug text-ink">
            {t('From now on a new post needs a picture.')}{posts?.more ? ` ${t('The posts already here without one stay, shown as cards with their titles.')}`
              : posts?.without ? ` ${t('The {{count}} posts already here without one stay, shown as cards with their titles.', { count: posts.without, defaultValue_one: 'The post already here without one stays, shown as a card with its title.' })}` : ''}
          </p>
        )}
        {layout === 'gallery' && (
          <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-line pt-4">
            <div className="min-w-0 flex-1 basis-60">
              <h3 id="gallery-view" className="text-[15px] font-semibold">{t('Gallery view')}</h3>
              <p className="mt-0.5 text-[13px] text-muted">{t('How the gallery starts out. Anyone can switch it for themselves, and their choice is remembered.')}</p>
            </div>
            <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="gallery-view" className="inline-flex flex-wrap rounded-12 bg-selected p-[3px]">
              {VIEWS.map((v) => {
                const on = (channel.forumGalleryView ?? 'masonry') === v.value
                return (
                  <button key={v.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => void set({ forumGalleryView: v.value })}
                    className={`h-11 rounded-9 px-4 text-sm md:h-10 ${on ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>{t(v.label)}</button>
                )
              })}
            </div>
          </div>
        )}
      </section>

      <section aria-labelledby="forum-order" className="mb-5 flex flex-wrap items-center gap-4 rounded-14 border border-line bg-surface px-5 py-4">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id="forum-order" className="text-[17px] font-semibold">{t('Order')}</h2>
          <p className="mt-0.5 text-[13px] text-muted">{t('How the posts start out; anyone can switch it for themselves.')}</p>
        </div>
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="forum-order" className="inline-flex flex-wrap rounded-12 bg-selected p-[3px]">
          {(['activity', 'newest', 'reactions'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={(channel.forumSort ?? 'activity') === s} tabIndex={(channel.forumSort ?? 'activity') === s ? 0 : -1} onClick={() => void set({ forumSort: s })}
              className={`h-11 rounded-9 px-4 text-sm md:h-10 ${(channel.forumSort ?? 'activity') === s ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>
              {s === 'activity' ? t('Latest activity') : s === 'newest' ? t('Newest') : t('Most reactions')}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="forum-tags" className="rounded-14 border border-line bg-surface px-5 pb-2 pt-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="forum-tags" className="flex-1 text-[17px] font-semibold">{t('Tags')}</h2>
          <span className="text-[13px] text-muted">{t('{{number}} of {{total}}', { number: tags?.length ?? 0, total: FORUM_TAGS_MAX })}</span>
          <button onClick={() => setEditing('new')} disabled={full} className={`${secondaryButton} h-10 text-sm`}>{t('Add a tag')}</button>
        </div>
        {tags?.length === 0 && <EmptyState compact className="mb-3 mt-3" title={t('No tags yet')}>{t('A tag sorts posts by what they’re about; people filter the list by them.')}</EmptyState>}
        <ul className="mt-2">
          {tags?.map((one) => (
            <li key={one.id} className="flex min-h-[52px] items-center gap-3 border-t border-line py-1.5">
              <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ background: TAG_COLOR[one.color ?? 'slate'] }} />
              <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold">{one.name}</span>{one.moderated && <span className="block text-[13px] text-muted">{t('Only moderators set it')}</span>}</span>
              <span className="text-[13px] text-muted">{t('{{count}} posts', { count: one.posts ?? 0, defaultValue_one: '{{count}} post' })}</span>
              <button onClick={() => setEditing(one)} className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{t('Edit')}</button>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-6 border-t border-line py-4">
          <div className="min-w-0 flex-1">
            <div id="require-tag" className="text-[15px] font-semibold">{t('Every post needs a tag')}</div>
            <div className="mt-0.5 text-[13px] leading-snug text-muted">{t('Someone writing a post picks at least one before they can post.')}</div>
          </div>
          <Switch labelledBy="require-tag" on={!!channel.forumRequireTag} disabled={!tags?.length && !channel.forumRequireTag} onChange={(on) => void set({ forumRequireTag: on })} />
        </div>
      </section>

      {editing && <TagDialog base={base} tag={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void load() }} />}
    </>
  )
}

function TagDialog({ base, tag, onClose, onDone }: { base: string; tag: ForumTag | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState(tag?.name ?? '')
  const [color, setColor] = useState<ForumTagColor>(tag?.color ?? 'slate')
  const [moderated, setModerated] = useState(tag?.moderated ?? false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Changed and not saved: leaving asks first (0.9.18, 5d)
  useUnsaved(name !== (tag?.name ?? '') || color !== (tag?.color ?? 'slate') || moderated !== (tag?.moderated ?? false))
  const [confirming, setConfirming] = useState(false)
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await what(); onDone() } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')); setBusy(false) }
  }
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    void run(() => (tag ? api.patch(`${base}/tags/${tag.id}`, { name: name.trim(), color, moderated }) : api.post(`${base}/tags`, { name: name.trim(), color, moderated })))
  }
  return (
    <Modal title={tag ? t('Edit the tag') : t('Add a tag')} onClose={onClose}>
      <form onSubmit={save}>
        <label htmlFor="tag-name" className={labelClass}>{t('Name')}</label>
        <input id="tag-name" autoFocus className={inputClass} maxLength={24} value={name} onChange={(e) => setName(e.target.value)} required />
        <div id="tag-color" className={`${labelClass} mt-4`}>{t('Color')}</div>
        <div role="radiogroup" aria-labelledby="tag-color" className="grid w-fit grid-cols-4 gap-2.5 md:grid-cols-8">
          {FORUM_TAG_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={t(TAG_COLOR_NAMES[c])} onClick={() => setColor(c)}
              className={`h-11 w-11 rounded-full md:h-9 md:w-9 ${color === c ? 'outline outline-2 outline-offset-2 outline-ink' : ''}`} style={{ background: TAG_COLOR[c] }} />
          ))}
        </div>
        <div className="mt-5 flex items-center gap-6 border-t border-line pt-4">
          <div className="min-w-0 flex-1">
            <div id="tag-mods" className="text-[15px] font-semibold">{t('Only moderators set it')}</div>
            <div className="mt-0.5 text-[13px] leading-snug text-muted">{t('For a tag like Solved: people with Manage threads put it on a post, and its author can’t take it off.')}</div>
          </div>
          <Switch labelledBy="tag-mods" on={moderated} onChange={setModerated} />
        </div>
        {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          {tag && (confirming
            ? <><span className="text-[13px] text-muted">{t('It comes off {{count}} posts.', { count: tag.posts ?? 0, defaultValue_one: 'It comes off {{count}} post.' })}</span><button type="button" disabled={busy} onClick={() => void run(() => api.delete(`${base}/tags/${tag.id}`))} className={dangerButton}>{t('Delete it')}</button></>
            : <button type="button" onClick={() => setConfirming(true)} className="mr-auto inline-flex h-11 items-center rounded-pill px-3 text-[15px] font-semibold text-danger hover:bg-danger-soft">{t('Delete…')}</button>)}
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryButton}>{tag ? t('Save') : t('Add the tag')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** The little picture on each layout's card: rows of lines, or pictures at their shapes. */
function LayoutPicture({ gallery }: { gallery: boolean }) {
  return (
    <span aria-hidden="true" className="block h-[72px] overflow-hidden rounded-10 border border-line bg-surface p-2">
      {gallery ? (
        <span className="grid h-full grid-cols-4 gap-1">
          {[['bg-accent/40', 'bg-selected'], ['bg-selected', 'bg-accent/40'], ['bg-accent/40', 'bg-selected'], ['bg-selected', 'bg-accent/40']].map((col, i) => (
            <span key={i} className="flex flex-col gap-1">{col.map((c, j) => <span key={j} className={`rounded-[3px] ${c}`} style={{ flex: (i + j) % 2 ? 1 : 1.6 }} />)}</span>
          ))}
        </span>
      ) : (
        <span className="flex h-full flex-col justify-center gap-1.5">
          <span className="h-2.5 w-3/5 rounded-[3px] bg-selected" /><span className="h-2.5 w-11/12 rounded-[3px] bg-selected" /><span className="h-2.5 w-2/5 rounded-[3px] bg-selected" />
        </span>
      )}
    </span>
  )
}
