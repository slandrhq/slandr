import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneCards, Bones, PageBones, useSettle } from '../ui/Bones'
import { FORUM_PINS_MAX, POST_TAGS_MAX, POST_TITLE_MAX, Permissions, SocketEvents, type ForumPostInfo, type ForumPostRow, type ForumSort, type ForumTag } from '@slandr/shared'
import { v4 as uuidv4 } from 'uuid'
import { api, ApiError } from '../../lib/api'
import { getSocket, onReturn } from '../../lib/socket'
import { refetchSoon } from '../../lib/refetchSoon'
import type { Channel } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useMessageStore, threadKey } from '../../stores/messageStore'
import { useChannelCan, useLooksOnly, useServerStore } from '../../stores/serverStore'
import { useHeldStore } from '../../stores/heldStore'
import { HeldMessages } from '../chat/HeldMessages'
import { setSensitive } from '../chat/MessageList'
import type { HeldMine } from '@slandr/shared'
import { EmptyState } from '../ui/EmptyState'
import { BackChevron } from '../ui/BackChevron'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Textarea } from '../ui/Textarea'
import { Composer } from '../chat/Composer'
import { MessageList } from '../chat/MessageList'
import { inStrip, useMayRearrange } from '../chat/PictureOrder'
import { useEditAsk } from '../../lib/editing'
import { FollowButton } from '../chat/ThreadPanel'
import { menuKeys, takeMenu } from '../layout/useMenu'
import { UploadTray, useUploads } from '../chat/UploadTray'

/**
 * A forum channel (0.9.11): a list of posts in place of a stream. Each post
 * is a title and a first message, and its replies are its thread, so a post
 * opens as a thread does. The list, a post and the form for a new one share
 * the channel's column; which shows is in the address (?thread=, ?new=1).
 */

export { TAG_COLOR, TagChip, ForumIcon, GalleryIcon, ForumMark } from './parts'
import { ICON, PostRow, TagChip } from './parts'
import { GalleryList } from './Gallery'
import { GalleryNewPost } from './GalleryNewPost'
import { usePostPages } from './usePostPages'

type List = { posts: ForumPostRow[]; open: number; closed: number; more: boolean; tags: ForumTag[]; requireTag: boolean; sort: ForumSort }

export function ForumBody({ serverId, channel, postId, writing, onOpenPost, onWrite, onBack, focusId, onFocused }: {
  serverId: string; channel: Channel; postId: string | null; writing: boolean
  onOpenPost: (id: string) => void; onWrite: () => void; onBack: () => void
  focusId?: string | null; onFocused?: (found: boolean) => void
}) {
  const gallery = channel.forumLayout === 'gallery'
  if (postId) return <ForumPost key={postId} serverId={serverId} channel={channel} postId={postId} onBack={onBack} focusId={focusId} onFocused={onFocused} />
  // A gallery (0.9.18): a new post is pictures first, and the list is the posts' pictures
  if (writing) return gallery ? <GalleryNewPost serverId={serverId} channel={channel} onPosted={onOpenPost} onCancel={onBack} /> : <NewPost serverId={serverId} channel={channel} onPosted={onOpenPost} onCancel={onBack} />
  return gallery ? <GalleryList serverId={serverId} channel={channel} onOpenPost={onOpenPost} onWrite={onWrite} /> : <PostList serverId={serverId} channel={channel} onOpenPost={onOpenPost} onWrite={onWrite} />
}

/**
 * Reads the forum again when a post in it is made or changed (`about`: only for the posts it names), coalesced
 * (0.10.0, the seams batch): the first change at once, then at most once every three seconds, the last never missed
 * (lib/refetchSoon.ts). A post closed and opened again as fast as one account may, or a busy post's replies (each
 * tells the channel its post changed), made every open list read the whole forum at each one.
 */
export function useForumEvents(channelId: string, kind: string, onChange: (gone: ReadonlySet<string>) => void, about?: (postId: string) => boolean) {
  const latest = useRef(onChange)
  latest.current = onChange
  const which = useRef(about)
  which.current = about
  useEffect(() => {
    const socket = getSocket()
    // The posts heard deleted since the last read (0.10.2): a list showing more than one read gives leaves them out
    let gone = new Set<string>()
    const heard = (e: { channelId: string; postId: string; kind?: string }) => {
      if (e.channelId !== channelId || (which.current && !which.current(e.postId))) return
      if (e.kind === 'deleted') gone.add(e.postId)
      refetchSoon(`forum:${channelId}:${kind}`, () => { const was = gone; gone = new Set(); latest.current(was) })
    }
    socket.on(SocketEvents.FORUM_POST, heard)
    return () => { socket.off(SocketEvents.FORUM_POST, heard) }
  }, [channelId, kind])
}

function PostList({ serverId, channel, onOpenPost, onWrite }: { serverId: string; channel: Channel; onOpenPost: (id: string) => void; onWrite: () => void }) {
  const { t } = useTranslation()
  const serverName = useServerStore((st) => st.servers.find((x) => x.id === serverId)?.name) ?? ''
  const canPost = useChannelCan(serverId, channel.id, Permissions.SEND_MESSAGES)
  const [state, setState] = useState<'open' | 'closed'>('open')
  const [tag, setTag] = useState<string | null>(null)
  const [sort, setSort] = useState<ForumSort | null>(null)
  const [q, setQ] = useState('')
  const params = new URLSearchParams({ state })
  if (tag) params.set('tag', tag)
  if (sort) params.set('sort', sort)
  if (q.trim()) params.set('q', q.trim())
  const base = `/api/servers/${serverId}/channels/${channel.id}`
  // Page by page, Show more adding the next (0.10.2), and read again whole after a change
  const { list, failed, load, more, reread } = usePostPages<List>(`${base}/posts?${params}`)
  const settling = useSettle(!!list)
  // A filter change reads at once; typing in the search waits a moment.
  useEffect(() => { const wait = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(wait) }, [load, q])
  useForumEvents(channel.id, 'list', (gone) => void reread(gone))

  const tagOf = (id: string) => list?.tags.find((x) => x.id === id)
  const filtering = !!tag || !!q.trim() || state === 'closed'
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-4 md:px-9">
      <div className="mx-auto max-w-[960px]">
        {/* Your own posts that wait for a moderator (0.9.12) */}
        <div className="mb-3 empty:hidden"><HeldMessages serverId={serverId} serverName={serverName} channelId={channel.id} /></div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
          <div role="tablist" aria-label={t('Posts')} className="flex rounded-12 bg-selected p-[3px]">
            {(['open', 'closed'] as const).map((s) => (
              <button key={s} role="tab" aria-selected={state === s} onClick={() => setState(s)}
                className={`h-11 rounded-9 px-4 text-sm md:h-9 ${state === s ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`}>
                {list ? (s === 'open' ? t('Open {{count}}', { count: list.open }) : t('Closed {{count}}', { count: list.closed })) : s === 'open' ? t('Open', { context: 'state' }) : t('Closed')}
              </button>
            ))}
          </div>
          <label className="flex h-11 min-w-0 flex-1 basis-40 items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 md:max-w-[280px]">
            <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input aria-label={t('Search posts in {{channel}}', { channel: channel.name })} placeholder={t('Search posts')} value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 border-none bg-transparent text-sm text-ink outline-none" />
          </label>
          <span className="hidden flex-1 md:block" />
          <div className="flex min-h-10 items-center gap-2 text-[13px] text-muted">
            <span aria-hidden="true" className="hidden md:inline">{t('Order')}</span>
            <Select label={t('Order')} value={sort ?? list?.sort ?? 'activity'} onChange={(v) => setSort(v)}
              options={[{ value: 'activity', label: t('Latest activity') }, { value: 'newest', label: t('Newest') }, { value: 'reactions', label: t('Most reactions') }]} />
          </div>
          {canPost && <button onClick={onWrite} className={`${primaryButton} h-10 gap-2 text-sm`}><svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('New post')}</button>}
        </div>
        {!!list?.tags.length && (
          <div role="group" aria-label={t('Filter by tag')} className="mt-3 flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">
            <button type="button" aria-pressed={!tag} onClick={() => setTag(null)} className={`inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-pill border px-3 text-[13px] md:h-8 md:min-w-0 ${!tag ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-edge bg-surface font-medium text-ink-soft hover:bg-hover'}`}>{t('All')}</button>
            {list.tags.map((one) => <TagChip key={one.id} tag={one} on={tag === one.id} onClick={() => setTag(tag === one.id ? null : one.id)} />)}
          </div>
        )}
        {!canPost && list && (
          <p role="note" className="mt-4 rounded-12 bg-accent-soft px-4 py-3 text-sm text-ink">{t('You can read here and reply in any post. Starting a post in {{channel}} is for some roles only.', { channel: channel.name })}</p>
        )}
        {failed && <p role="alert" className="mt-6 text-sm text-danger">{t('The posts didn’t load.')} <button className="font-semibold underline" onClick={() => void load()}>{t('Try again')}</button></p>}
        {!list && !failed && <Bones label={t('Loading posts')} className="mt-4"><div className="space-y-2.5"><BoneCards card="h-[107px] rounded-14 border border-line bg-surface px-4 py-3.5 md:h-[111px] md:px-5 md:py-4" /></div></Bones>}
        {list && list.posts.length === 0 && (filtering ? (
          <p className="mt-10 text-center text-sm text-muted">{state === 'closed' && !tag && !q.trim() ? t('No closed posts.') : t('No posts match.')}</p>
        ) : (
          <EmptyState size="page" className="mt-6 md:mt-10" title={t('No posts in {{channel}} yet', { channel: channel.name })} action={canPost && <button onClick={onWrite} className={primaryButton}>{t('Write the first post')}</button>}>
            {t('A forum keeps each question in a post of its own, with its replies under it, so an answer is still findable next month.')}
          </EmptyState>
        ))}
        <ul className={`mt-4 space-y-2.5${settling ? ' settle-rows' : ''}`}>
          {list?.posts.map((p) => <li key={p.id}><PostRow post={p} tagOf={tagOf} onOpen={() => onOpenPost(p.id)} /></li>)}
        </ul>
        {list?.more && <div className="mt-4 text-center"><button onClick={() => void more()} className={`${secondaryButton} h-10 text-sm`}>{t('Show more')}</button></div>}
      </div>
    </div>
  )
}

function NewPost({ serverId, channel, onPosted, onCancel }: { serverId: string; channel: Channel; onPosted: (id: string) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const manages = useChannelCan(serverId, channel.id, Permissions.MANAGE_THREADS)
  const canAttach = useChannelCan(serverId, channel.id, Permissions.ATTACH_FILES)
  const [tags, setTags] = useState<ForumTag[] | null>(null)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const uploads = useUploads(channel.id)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => { api.get<{ tags: ForumTag[] }>(`/api/servers/${serverId}/channels/${channel.id}/tags`).then((r) => setTags(r.tags)).catch(() => setTags([])) }, [serverId, channel.id])

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < POST_TAGS_MAX ? [...p, id] : p))
  const needsTag = !!channel.forumRequireTag && picked.length === 0
  const ready = title.trim().length > 0 && (text.trim().length > 0 || uploads.ready) && !needsTag && !uploads.busy && !uploads.blocked && !busy
  const post = () => {
    if (!ready) return
    setBusy(true)
    setError('')
    // The tray stays as it is until the post is taken, so a refused one keeps its files
    const files = uploads.lend()
    getSocket().timeout(15000).emit(SocketEvents.MESSAGE_SEND, { channelId: channel.id, nonce: uuidv4(), title: title.trim(), content: text.trim(), tagIds: picked, attachmentIds: files.map((f) => f.id) },
      (err: Error | null, res?: { success: boolean; messageId?: string; error?: string; held?: HeldMine }) => {
        // Held for a moderator (0.9.12): it isn't a post yet. Back to the list, where it shows as waiting, to its sender alone.
        if (!err && res?.success && res.held) { uploads.settle(true); useHeldStore.getState().add(res.held); onCancel(); return }
        if (err || !res?.success || !res.messageId) { uploads.settle(false); setBusy(false); setError(res?.error ?? t('The post didn’t go through. Try again.')); return }
        uploads.settle(true)
        onPosted(res.messageId)
      })
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-5 md:px-9">
      <form onSubmit={(e) => { e.preventDefault(); post() }} className="mx-auto max-w-[760px]">
        <h2 className="font-display text-[26px] font-semibold tracking-tight"><Trans t={t}>New post in <span className="inline-block max-w-full break-words">{{ channel: channel.name }}</span></Trans></h2>
        {channel.topic && (
          <section aria-label={t('Before you post in {{channel}}', { channel: channel.name })} className="mt-4 rounded-14 border border-line bg-panel px-5 py-4">
            <h3 className="text-[15px] font-semibold"><Trans t={t}>Before you post in <span className="inline-block max-w-full break-words">{{ channel: channel.name }}</span></Trans></h3>
            <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-ink-soft">{channel.topic}</p>
          </section>
        )}
        <label htmlFor="post-title" className="mb-1.5 mt-5 block text-sm font-semibold">{t('Title')}</label>
        <input id="post-title" autoFocus value={title} maxLength={POST_TITLE_MAX} onChange={(e) => setTitle(e.target.value)}
          className="box-border h-[52px] w-full rounded-12 border border-edge bg-surface px-4 text-[17px] font-semibold text-ink outline-none focus:border-accent" />
        <label htmlFor="post-text" className="mb-1.5 mt-5 block text-sm font-semibold">{t('Your post')}</label>
        <div className="overflow-hidden rounded-14 border border-edge bg-surface focus-within:border-accent">
          <UploadTray uploads={uploads.uploads} onRemove={uploads.remove} />
          <Textarea id="post-text" rows={6} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)}
            className="block max-h-[min(50vh,26rem)] w-full border-none bg-transparent px-4 py-3.5 text-[15px] leading-relaxed text-ink outline-none" />
          {canAttach && (
            <div className="flex items-center gap-2 border-t border-line px-2.5 py-1.5">
              <input ref={picker} type="file" multiple hidden onChange={(e) => { uploads.add([...(e.target.files ?? [])]); e.target.value = '' }} />
              <button type="button" aria-label={t('Attach files')} onClick={() => picker.current?.click()} className="flex h-10 w-10 items-center justify-center rounded-10 text-muted hover:bg-hover hover:text-ink">
                <svg width="18" height="18" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M20 11l-8 8a5 5 0 0 1-7-7l8-8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-3-3l7-7" /></svg>
              </button>
              <span className="text-[13px] text-muted">{t('Chat Markdown works here.')}</span>
            </div>
          )}
        </div>
        {!!tags?.length && (
          <>
            <div id="post-tags" className="mb-2 mt-5 text-sm font-semibold">{t('Tags')}<span className="font-normal text-muted"> · {channel.forumRequireTag ? t('at least one, up to {{max}}', { max: POST_TAGS_MAX }) : t('up to {{max}}', { max: POST_TAGS_MAX })}</span></div>
            <div role="group" aria-labelledby="post-tags" className="flex flex-wrap gap-2">
              {tags.map((one) => <TagChip key={one.id} tag={one} on={picked.includes(one.id)} locked={one.moderated && !manages} onClick={() => toggle(one.id)} />)}
            </div>
            {channel.forumRequireTag && picked.length === 0 && (title.trim() || text.trim()) && <p className="mt-2 text-sm text-muted">{t('{{channel}} asks every post for at least one tag. Pick the closest.', { channel: channel.name })}</p>}
          </>
        )}
        {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 basis-60 text-[13px] text-muted">{t('You’ll follow your post: replies notify you.')}</span>
          <button type="button" onClick={onCancel} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={!ready} className={primaryButton}>{busy ? t('Posting…') : t('Post')}</button>
        </div>
      </form>
    </div>
  )
}

function ForumPost({ serverId, channel, postId, onBack, focusId, onFocused }: { serverId: string; channel: Channel; postId: string; onBack: () => void; focusId?: string | null; onFocused?: (found: boolean) => void }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id)
  const manages = useChannelCan(serverId, channel.id, Permissions.MANAGE_THREADS)
  const managesMessages = useChannelCan(serverId, channel.id, Permissions.MANAGE_MESSAGES)
  const canReply = useChannelCan(serverId, channel.id, Permissions.SEND_IN_THREADS)
  const gallery = channel.forumLayout === 'gallery'
  const loadThread = useMessageStore((s) => s.loadThread)
  const setOpenThread = useMessageStore((s) => s.setOpenThread)
  const markThreadSeen = useMessageStore((s) => s.markThreadSeen)
  // Not drawn while only a gallery viewer's newest replies are loaded (0.10.2): the whole thread is on its way
  const parent = useMessageStore((s) => ((s.threadEarlier[postId] ?? 0) > 0 ? undefined : s.threadParents[postId]))
  const replyCount = useMessageStore((s) => (s.messages[threadKey(postId)] ?? []).length)
  const [post, setPost] = useState<ForumPostInfo | null>(null)
  const [tags, setTags] = useState<ForumTag[]>([])
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState<'title' | 'tags' | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const base = `/api/servers/${serverId}/channels/${channel.id}`

  const read = useCallback(async () => {
    const [thread, tagList] = await Promise.all([
      api.get<{ parent: { post?: ForumPostInfo } }>(`${base}/messages/${postId}/thread`),
      api.get<{ tags: ForumTag[] }>(`${base}/tags`),
    ])
    setPost(thread.parent.post ?? null)
    setTags(tagList.tags)
  }, [base, postId])
  useEffect(() => {
    setOpenThread({ serverId, channelId: channel.id, parentId: postId })
    loadThread(serverId, channel.id, postId).then(read).catch(() => onBack())
    const stop = onReturn(() => void loadThread(serverId, channel.id, postId).then(read).catch(() => {}))
    return () => { stop(); setOpenThread(null) }
  }, [serverId, channel.id, postId, loadThread, setOpenThread, read, onBack])
  useEffect(() => { markThreadSeen(serverId, channel.id, postId) }, [serverId, channel.id, postId, replyCount, markThreadSeen])
  useForumEvents(channel.id, `post:${postId}`, () => void read().catch(() => {}), (id) => !id || id === postId)

  // Its author's to change, unless they are an instance Admin now looking in read-only (6.3)
  const looksOnly = useLooksOnly(serverId)
  // Rearranging (0.10.2) is offered where the instance takes it (fix round 1, S5)
  const rearranges = useMayRearrange()
  const mine = !!me && parent?.authorId === me && !looksOnly
  const change = async (body: Record<string, unknown>) => {
    setError('')
    setMenu(false)
    try {
      const res = await api.patch<{ post: ForumPostInfo }>(`${base}/posts/${postId}`, body)
      setPost(res.post)
      setEditing(null)
    } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')) }
  }
  const tagOf = (id: string) => tags.find((x) => x.id === id)
  const item = 'flex min-h-11 w-full items-center gap-3 rounded-10 px-2.5 py-1.5 text-left text-sm row-bar hover:bg-hover'
  const canChange = (manages || mine) && !(post?.locked && !manages)
  // Sensitive (0.9.18): set or cleared on a post with pictures by Manage threads or Manage messages
  const pictured = !!parent?.attachments?.some((a) => (a.image || a.video) && !a.removed)
  const marksSensitive = (manages || managesMessages) && pictured && !looksOnly
  const markSensitive = async () => {
    setMenu(false)
    setError('')
    try { await setSensitive(serverId, channel.id, postId, !parent?.sensitive) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')) }
  }
  // A gallery's post may have no title: its first line shows, in plain type
  const firstLine = (parent?.content ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const back = (
    <button onClick={onBack} aria-label={t('Back to {{channel}}', { channel: channel.name })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover">
      <BackChevron size={22} />
    </button>
  )

  if (!parent || !post) return (
    <>
      {/* A phone has no channel bar over a post (0.9.13): the way back shows while it loads */}
      <div className="cast-down-phone flex shrink-0 items-center px-3 py-3 md:hidden">{back}</div>
      <PageBones label={t('Loading the post')} className="flex-1" />
    </>
  )
  return (
    <>
      <div className="relative flex shrink-0 items-start gap-2 border-b border-line px-3 py-3 md:px-9">
        {back}
        <div className="min-w-0 flex-1">
          {editing === 'title' ? (
            <form onSubmit={(e) => { e.preventDefault(); if (draft.trim() || gallery) void change({ title: draft.trim() }) }} className="flex flex-wrap items-center gap-2">
              <input aria-label={t('Title')} autoFocus value={draft} maxLength={POST_TITLE_MAX} onChange={(e) => setDraft(e.target.value)} className="box-border h-11 min-w-0 flex-1 basis-60 rounded-10 border border-edge bg-surface px-3 text-[17px] font-semibold outline-none focus:border-accent" />
              <button type="button" onClick={() => setEditing(null)} className={`${secondaryButton} h-10 text-sm`}>{t('Cancel')}</button>
              <button type="submit" className={`${primaryButton} h-10 text-sm`}>{t('Save')}</button>
            </form>
          ) : post.title ? <h2 className="font-display text-[22px] font-semibold leading-tight tracking-tight md:text-2xl">{post.title}</h2>
            : <h2 className="line-clamp-2 break-words text-[19px] leading-snug text-ink-soft">{firstLine || t('A post')}</h2>}
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted">
            {editing === 'tags' ? (
              <>
                {tags.map((one) => <TagChip key={one.id} tag={one} small on={draft.split(',').includes(one.id)} locked={one.moderated && !manages}
                  onClick={() => setDraft((d) => { const ids = d.split(',').filter(Boolean); return (ids.includes(one.id) ? ids.filter((x) => x !== one.id) : ids.length < POST_TAGS_MAX ? [...ids, one.id] : ids).join(',') })} />)}
                <button onClick={() => void change({ tagIds: draft.split(',').filter(Boolean) })} className="font-semibold text-accent-ink underline">{t('Save tags')}</button>
                <button onClick={() => setEditing(null)} className="underline">{t('Cancel')}</button>
              </>
            ) : post.tagIds.map((id) => { const tag = tagOf(id); return tag ? <TagChip key={id} tag={tag} small /> : null })}
            {post.pinnedAt && <span className="inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Pinned')}</span>}
            {post.locked && <span className="inline-flex h-5 items-center rounded-pill bg-danger-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-danger-ink">{t('Locked')}</span>}
            {post.closedAt && <span className="inline-flex h-5 items-center rounded-pill bg-danger-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-danger-ink">{t('Closed')}</span>}
            <span>{parent.author?.name ?? parent.importedAuthor ?? t('Deleted User')} · {t('{{count}} replies', { count: replyCount, defaultValue_one: '{{count}} reply' })}</span>
          </div>
          {error && <p role="alert" className="mt-1.5 text-sm text-danger">{error}</p>}
        </div>
        <FollowButton serverId={serverId} channelId={channel.id} parentId={postId} />
        {(canChange || marksSensitive) && (
          <button aria-label={t('Post actions')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill ${menu ? 'bg-selected' : 'hover:bg-hover'}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
          </button>
        )}
        {menu && (
          <>
            <button aria-label={t('Close the menu')} className="fixed inset-0 z-30 cursor-default" onClick={() => setMenu(false)} />
            <div ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMenu(false))} role="menu" aria-label={t('Post actions')} className="absolute right-3 top-[60px] z-40 w-[300px] rounded-14 border border-line bg-surface p-2 shadow-lift-1 md:right-9">
              {manages && <button role="menuitem" className={item} onClick={() => void change({ pinned: !post.pinnedAt })}><span className="flex-1">{post.pinnedAt ? t('Unpin') : t('Pin to the top of {{channel}}', { channel: channel.name })}<span className="block text-[13px] text-muted">{post.pinnedAt ? t('It goes back among the others.') : t('Up to {{count}} posts at a time.', { count: FORUM_PINS_MAX })}</span></span></button>}
              {manages && <button role="menuitem" className={item} onClick={() => void change({ locked: !post.locked })}><span className="flex-1">{post.locked ? t('Unlock') : t('Lock')}<span className="block text-[13px] text-muted">{post.locked ? t('People can reply again.') : t('No more replies.')}</span></span></button>}
              {marksSensitive && <button role="menuitem" className={item} onClick={() => void markSensitive()}><span className="flex-1">{parent?.sensitive ? t('Not sensitive') : t('Mark sensitive')}<span className="block text-[13px] text-muted">{parent?.sensitive ? t('Its pictures show without the blur.') : t('Its pictures are blurred until someone chooses Show.')}</span></span></button>}
              {canChange && <>
                {/* A gallery shows every post, open or closed: Close stays for moderators, and nothing else changes there */}
                <button role="menuitem" className={item} onClick={() => void change({ closed: !post.closedAt })}><span className="flex-1">{post.closedAt ? t('Reopen') : t('Close')}<span className="block text-[13px] text-muted">{post.closedAt ? t('Back in the open list.') : gallery ? t('Marked closed. A reply reopens it.') : t('Out of the open list. A reply reopens it.')}</span></span></button>
                <div className="mx-1 my-1.5 h-px bg-line" />
                <button role="menuitem" className={item} onClick={() => { setMenu(false); setDraft(post.title); setEditing('title') }}>{gallery && !post.title ? t('Add a title') : t('Rename')}</button>
                {tags.length > 0 && <button role="menuitem" className={item} onClick={() => { setMenu(false); setDraft(post.tagIds.join(',')); setEditing('tags') }}>{t('Change tags')}</button>}
                {/* Its author's, on a gallery post with two or more pictures or videos (0.10.2, board 18.52): Edit, at the pictures */}
                {gallery && mine && rearranges && (parent?.attachments ?? []).filter(inStrip).length >= 2 && <button role="menuitem" className={item} onClick={() => { setMenu(false); useEditAsk.getState().open(postId) }}><span className="flex-1">{t('Rearrange pictures')}<span className="block text-[13px] text-muted">{t('Choose which comes first in the gallery.')}</span></span></button>}
                {!manages && <p className="px-2.5 pb-1 pt-2 text-[13px] text-muted">{t('It’s your post. Locking and pinning are for moderators.')}</p>}
              </>}
            </div>
          </>
        )}
      </div>
      {post.locked && <p role="status" className="shrink-0 bg-danger-soft px-6 py-2.5 text-sm text-danger-ink md:px-9"><Trans t={t}><strong>Locked.</strong> It stays readable; nobody can reply until someone with Manage threads unlocks it.</Trans></p>}
      {post.closedAt && !post.locked && <p role="status" className="shrink-0 bg-accent-soft px-6 py-2.5 text-sm md:px-9"><Trans t={t}><strong>Closed.</strong> It’s out of the list of open posts. A reply opens it again.</Trans></p>}
      <MessageList serverId={serverId} channelId={channel.id} channelName={channel.name} threadId={postId} focusId={focusId} onFocused={onFocused} />
      {post.locked ? (
        <p className="mx-4 mb-5 mt-2 rounded-14 border border-line bg-panel px-4 py-3.5 text-sm text-muted md:mx-9">{t('This post is locked.')}</p>
      ) : !canReply ? (
        <p className="mx-4 mb-5 mt-2 rounded-14 border border-line bg-panel px-4 py-3.5 text-sm text-muted md:mx-9">{t('Your roles in {{channel}} don’t include Send messages in threads.', { channel: channel.name })}</p>
      ) : !parent.deleted && <Composer serverId={serverId} channelId={channel.id} channelName={channel.name} disabled={false} parentId={postId} placeholder={post.closedAt ? t('Reply to open this post again') : t('Reply to this post')} />}
    </>
  )
}
