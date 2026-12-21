import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Permissions, THREAD_REPLIES_VIEWER, type AttachmentInfo, type ForumPostRow, type ForumTag } from '@slandr/shared'
import type { Channel } from '../../lib/types'
import { timeAgo } from '../../lib/time'
import { myAvatar } from '../../lib/avatar'
import { useRevealed } from '../../lib/sensitive'
import { useDesktop } from '../../lib/media'
import { firstUrl } from '../../lib/pictureSize'
import { held, release, type Held } from '../../lib/heldPictures'
import { useEditAsk } from '../../lib/editing'
import { useAuthStore } from '../../stores/authStore'
import { threadKey, useMessageStore } from '../../stores/messageStore'
import { useChannelCan, useLooksOnly } from '../../stores/serverStore'
import { Dots, Key, ViewerFrame, ViewerLink } from '../chat/Viewer'
import { Reactions } from '../chat/Reactions'
import { RichText } from '../chat/RichText'
import { ReportDialog } from '../dialogs/ReportDialog'
import { Avatar } from '../ui/Avatar'
import { isAnimated, stillOf } from '../ui/AnimImg'
import { TAG_COLOR } from './parts'
import { willPlay } from '../chat/VideoPlayer'
import { useMayRearrange } from '../chat/PictureOrder'

const NO_MEMBERS = new Map()

/** Where the viewer is, or a step is going: a post in the sequence and a picture in it (-1 its last), with its id once known. */
type Place = { postAt: number; picAt: number; picId?: string }
const PICTURES_HELD = 6
const FACES_HELD = 4
const isPicture = (a: AttachmentInfo) => (a.image || a.video || willPlay(a)) && !a.removed

/**
 * Read-ahead's jobs, run one at a time, pictures before threads: a new step's pictures replace the pictures and threads
 * not yet started, and threads are added after them. A job holds the lane until it's done or its time is up (a picture
 * 3 s, a thread 0.5 s: a slow thread never holds up the next step's picture for long), then the next goes.
 */
type Job = { run: () => Promise<unknown>; wait: number }
type Lane = { jobs: Job[]; busy: boolean; open: boolean }
const newLane = (): Lane => ({ jobs: [], busy: false, open: true })
function pump(lane: Lane) {
  const job = lane.open && !lane.busy ? lane.jobs.shift() : undefined
  if (!job) return
  lane.busy = true
  void Promise.race([job.run().catch(() => {}), new Promise((r) => setTimeout(r, job.wait))]).then(() => { lane.busy = false; pump(lane) })
}
const PICTURE_WAIT = 3000, THREAD_WAIT = 500
function queue(lane: Lane, jobs: (() => Promise<unknown>)[], kind: 'pictures' | 'threads') {
  const wait = kind === 'pictures' ? PICTURE_WAIT : THREAD_WAIT
  lane.jobs = kind === 'pictures' ? jobs.map((run) => ({ run, wait })) : [...lane.jobs, ...jobs.map((run) => ({ run, wait }))]
  pump(lane)
}
function close(lane: Lane) { lane.open = false; lane.jobs = [] }

/**
 * A gallery's viewer (0.9.18, boards 18.35, 18.41, 18.44): ← and → step through a post's pictures, then on to the next
 * post in the gallery's order (its filter and sort kept), with a note naming the new post. Beside the picture (under it
 * on a tall window) the post: who, its title or its words, its tags and reactions, its replies with a box to reply
 * in, and Open the post and its replies. A gallery's list carries each post's pictures (0.10.2), so a step knows where
 * it goes at once and waits only for that picture (1.5 s at most), changing the whole post at once; its thread comes
 * for the side panel beside it. The pictures either side of where a step goes are read ahead from when it begins.
 */
export function GalleryViewer({ serverId, channel, posts: listed, tags, startId, more, onClose, onOpenPost }: {
  serverId: string; channel: Channel; posts: ForumPostRow[]; tags: ForumTag[]; startId: string
  /** The gallery's next page, added to its list (0.10.2): the posts it added, or null; absent when there are no more */
  more?: () => Promise<ForumPostRow[] | null>
  onClose: () => void; onOpenPost: (id: string) => void
}) {
  const { t } = useTranslation()
  // The gallery's order as it was when the viewer opened: a reply written here moves its post up the list behind it,
  // and the sequence stays the one being stepped through. Past its last post the gallery's next page is read and added to
  // it (0.10.2): its rows carry their pictures, so a step goes on into them at once. `sequence` is the same list for the
  // steps on their way, longer as soon as a page is added
  const [posts, setPosts] = useState(listed)
  const sequence = useRef(listed)
  const moreNow = useRef(more)
  moreNow.current = more
  const growing = useRef<Promise<void> | null>(null)
  const grow = () => {
    const ask = moreNow.current
    if (growing.current || !ask) return growing.current ?? Promise.resolve()
    const going = ask().then((added) => {
      const ids = new Set(sequence.current.map((p) => p.id))
      const fresh = (added ?? []).filter((p) => p.cover && !ids.has(p.id))
      if (!fresh.length) return
      sequence.current = [...sequence.current, ...fresh]
      setPosts(sequence.current)
    }).catch(() => {}).finally(() => { growing.current = null })
    growing.current = going
    return going
  }
  // What's on screen, the post and its picture, changed in one go (0.9.19): a step waits for its picture, so the next
  // post's title never shows over the post before's picture, or over none. picAt -1: the post's last picture; picId the
  // picture itself, which stays on screen when the post's thread comes with its pictures in another order (0.10.2)
  const [onView, setOnView] = useState<Place>(() => {
    const at = Math.max(0, posts.findIndex((p) => p.id === startId))
    // The picture its card showed, kept by its id when the post's thread puts it elsewhere
    return { postAt: at, picAt: 0, picId: (posts[at]?.shown?.[0] ?? posts[at]?.cover)?.id }
  })
  const { postAt } = onView
  const [note, setNote] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [reporting, setReporting] = useState(false)
  const post = posts[postAt]
  const loadThread = useMessageStore((s) => s.loadThread)
  const parent = useMessageStore((s) => (post ? s.threadParents[post.id] : undefined))
  const replies = useMessageStore((s) => (post ? s.messages[threadKey(post.id)] : undefined)) ?? []
  // The replies before the ones loaded (0.10.2: the viewer reads a post's newest 30)
  const earlier = useMessageStore((s) => (post ? s.threadEarlier[post.id] ?? 0 : 0))
  const loadEarlierReplies = useMessageStore((s) => s.loadEarlierReplies)
  // How many replies are drawn, for the post on screen: the newest 30, and 30 more with each Show earlier replies
  const [upTo, setUpTo] = useState<{ id: string; n: number } | null>(null)
  const [fetching, setFetching] = useState(false)
  const repliesList = useRef<HTMLUListElement>(null)
  const toList = useRef(false)
  const me = useAuthStore((s) => s.user)
  // The keys' hints are drawn on a wide window only (0.10.2: on a phone they were drawn hidden, 9 ms of its opening)
  const desktop = useDesktop()
  const looksOnly = useLooksOnly(serverId)
  // Rearranging (0.10.2) is offered where the instance takes it (fix round 1, S5)
  const rearranges = useMayRearrange()
  const canReact = useChannelCan(serverId, channel.id, Permissions.ADD_REACTIONS)
  const canReply = useChannelCan(serverId, channel.id, Permissions.SEND_IN_THREADS) && !looksOnly
  // Each post's thread (its words, reactions, its newest replies and its pictures as they are now), asked for once
  const threads = useRef(new Map<string, Promise<void>>())
  const threadOf = (id: string) => {
    let asked = threads.current.get(id)
    if (!asked) { asked = loadThread(serverId, channel.id, id, THREAD_REPLIES_VIEWER).catch(() => {}); threads.current.set(id, asked) }
    return asked
  }
  // Pictures fetched and decoded ahead, by address, six at most (0.10.2): the oldest is let go when a seventh comes. On
  // screen they draw in the frame they're put there. The authors' faces are kept apart, four at most
  const pictureCache = useRef(new Map<string, Held>())
  const faceCache = useRef(new Map<string, Held>())
  // What's read ahead goes one at a time, behind the step's own picture and thread (0.10.2): ten people paging at once
  // asked the server for three or four files at a time each when it all went at once, and each file took twice as long
  // there
  const lane = useRef(newLane())
  useEffect(() => {
    const pictures = pictureCache.current, faces = faceCache.current, l = lane.current
    return () => { close(l); release(pictures); release(faces) }
  }, [])
  // A post's pictures as far as they're known: its thread's, or its row's (a gallery's list carries them, 0.10.2), or
  // its cover
  const picsOf = (p: ForumPostRow) => {
    const pictures = (useMessageStore.getState().threadParents[p.id]?.attachments ?? p.shown ?? []).filter(isPicture)
    return pictures.length ? pictures : p.cover ? [p.cover] : []
  }
  // Whether a post's pictures are all known without its thread: an older server's list has only the cover
  const counted = (p: ForumPostRow) => !!useMessageStore.getState().threadParents[p.id] || !!p.shown
  // Where a picture is in its post: by id when it's still there, else by place (-1 its last)
  const indexIn = (p: ForumPostRow, i: number, id?: string) => {
    const pics = picsOf(p), byId = id ? pics.findIndex((a) => a.id === id) : -1
    if (byId >= 0) return byId
    return i < 0 ? pics.length - 1 : Math.min(i, Math.max(0, pics.length - 1))
  }
  const placeOf = (postAt: number, picAt: number, picId?: string): Place => {
    const p = sequence.current[postAt]
    // A post's last picture stays "its last" while it isn't known how many it has, so it's the last when that's known
    if (picAt < 0 && !picId && !counted(p)) return { postAt, picAt: -1 }
    const i = indexIn(p, picAt, picId)
    return { postAt, picAt: i, picId: picsOf(p)[i]?.id }
  }
  // What the viewer will draw for a picture: a video's cover, a Sensitive one's blurred preview, or the picture as it
  // opens (its 1280 px copy when it has one, 0.10.2: the stored file follows only when the screen needs it); and the author's avatar
  const readied = (to: Place) => {
    const p = sequence.current[to.postAt]
    const a = picsOf(p)[indexIn(p, to.picAt, to.picId)]
    const sensitive = useMessageStore.getState().threadParents[p.id]?.sensitive ?? p.sensitive
    const blurred = !!sensitive && !useAuthStore.getState().user?.showSensitive && !useRevealed.getState().shown.has(p.id)
    const face = p.author?.image
    return Promise.all([
      held(pictureCache.current, PICTURES_HELD, !a || a.state === 'preparing' ? null : a.video ? (blurred ? null : a.previewUrl) : blurred ? a.previewUrl : firstUrl(a)),
      held(faceCache.current, FACES_HELD, face), isAnimated(face) ? held(faceCache.current, FACES_HELD, stillOf(face!)) : null,
    ])
  }
  // One step from a place: the next picture, or the next post's first (its last, going back); where it stands at an end.
  // A post's pictures come from its row; only a post whose row doesn't carry them waits for its thread, as long as the
  // step's time allows (after that they're counted from its cover)
  const after = async (from: Place, d: 1 | -1, cap: Promise<void>) => {
    const p = sequence.current[from.postAt]
    if (!counted(p)) await Promise.race([threadOf(p.id), cap])
    const i = indexIn(p, from.picAt, from.picId), n = picsOf(p).length
    if (d === 1 ? i < n - 1 : i > 0) return placeOf(from.postAt, i + d)
    const next = from.postAt + d
    // Past the last post there is: the gallery's next page first, as long as the step's time allows
    if (d === 1 && next >= sequence.current.length && moreNow.current) await Promise.race([grow(), cap])
    return next < 0 || next >= sequence.current.length ? placeOf(from.postAt, i) : placeOf(next, d === 1 ? 0 : -1)
  }
  // Read ahead from a place a step is going to, as soon as the step begins (0.10.2): the pictures either side of it in
  // the sequence, whichever post they're in, and the next post's first. A post whose pictures aren't known yet is
  // read ahead once its thread is
  const readAhead = (to: Place) => {
    const p = sequence.current[to.postAt]
    // Near the end of what's loaded, the gallery's next page (0.10.2)
    if (to.postAt >= sequence.current.length - 2) void grow()
    if (!counted(p)) { queue(lane.current, [() => threadOf(p.id).then(() => { if (counted(p)) readAhead(placeOf(to.postAt, to.picAt, to.picId)) })], 'pictures'); return }
    const i = indexIn(p, to.picAt, to.picId), n = picsOf(p).length
    const near: [number, number][] = [
      i < n - 1 ? [to.postAt, i + 1] : [to.postAt + 1, 0],
      i > 0 ? [to.postAt, i - 1] : [to.postAt - 1, -1],
      [to.postAt + 1, 0],
    ]
    queue(lane.current, near.filter(([at]) => sequence.current[at]).map(([at, pic]) => () => (pic < 0 && !counted(sequence.current[at]) ? threadOf(sequence.current[at].id).then(() => readied(placeOf(at, -1))) : readied(placeOf(at, pic)))), 'pictures')
  }
  // The posts either side of one just stepped into: their threads, so their words and replies are there for a step,
  // after the pictures read ahead
  const warmThreads = (at: number) => queue(lane.current, [sequence.current[at + 1], sequence.current[at - 1]].filter((q) => !!q).map((q) => () => threadOf(q.id)), 'threads')
  // A step's number: an answer that comes after a newer step began is dropped
  const seq = useRef(0)
  // Where the step on its way is going, once that's known: a press while it waits steps on from there
  const pending = useRef<Promise<Place> | null>(null)
  // The post and picture on screen, as the last step left it: what a step's answer compares with, whenever it comes, and
  // where a press steps on from when it comes after a step landed but before that's drawn (0.10.2)
  const current = useRef<Place>(onView)
  const go = (from: Place | Promise<Place>, d: 1 | -1) => {
    const n = ++seq.current
    // What a step waits for (where it goes, its picture and the avatar), 1.5 s from the press at most
    const cap = new Promise<void>((r) => setTimeout(r, 1500))
    const target = Promise.resolve(from).then((f) => after(f, d, cap))
    pending.current = target
    target.then(async (to) => {
      const p = sequence.current[to.postAt]
      // Its picture's fetch first, then the ones around it, one at a time
      const ready = readied(to)
      if (n === seq.current) readAhead(to)
      await Promise.race([ready, cap])
      if (n !== seq.current) return
      pending.current = null
      const moved = to.postAt !== current.current.postAt
      current.current = placeOf(to.postAt, to.picAt, to.picId)
      setOnView(current.current)
      if (moved) setNote(t('Post {{number}} of {{total}} · {{title}}', { number: to.postAt + 1, total: sequence.current.length, title: titleOf(p) }))
      // Its thread, for the side panel beside the picture, and its neighbours'
      void threadOf(p.id)
      warmThreads(to.postAt)
    }).catch(() => {
      // A step that failed leaves stepping as it was, from what's on screen
      if (n === seq.current) pending.current = null
    })
  }
  useEffect(() => {
    const p = sequence.current[onView.postAt]
    if (p) { void threadOf(p.id); readAhead(placeOf(onView.postAt, onView.picAt, onView.picId)); warmThreads(onView.postAt) }
    // (once, for the post it opened on: each step reads ahead around its own)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Show earlier replies gone (none left), the keyboard goes to the replies rather than to nowhere
  useEffect(() => {
    if (!toList.current || fetching) return
    toList.current = false
    if (document.activeElement === document.body || !document.activeElement) repliesList.current?.focus({ preventScroll: true })
  })
  // The note naming a post just stepped into goes after a moment
  useEffect(() => { if (!note) return; const wait = setTimeout(() => setNote(null), 2200); return () => clearTimeout(wait) }, [note])

  const pictures = (parent?.attachments ?? post?.shown ?? []).filter(isPicture)
  const pics = pictures.length ? pictures : post?.cover ? [post.cover] : []
  // The picture on screen by its id while it's still in the post (its thread may have put it elsewhere), else by place
  const byId = onView.picId ? pics.findIndex((a) => a.id === onView.picId) : -1
  const at = byId >= 0 ? byId : onView.picAt < 0 ? pics.length - 1 : Math.min(onView.picAt, Math.max(0, pics.length - 1))
  const titleOf = (p: ForumPostRow) => p.title || p.firstLine || t('A post')
  // From the step still on its way, if there is one, or from what's on screen
  const step = (d: 1 | -1) => go(pending.current ?? current.current, d)
  if (!post || !pics.length) return null
  const image = pics[at]
  const author = post.author?.name ?? t('Deleted User')
  const sensitive = parent?.sensitive ?? post.sensitive
  const count = pics.length > 1 ? t('Picture {{number}} of {{total}} · Post {{post}} of {{posts}}', { number: at + 1, total: pics.length, post: postAt + 1, posts: posts.length }) : t('Post {{number}} of {{total}}', { number: postAt + 1, total: posts.length })
  const copyLink = () => void navigator.clipboard?.writeText(`${location.origin}/channels/${serverId}/${channel.id}?thread=${post.id}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  const tagOf = (id: string) => tags.find((x) => x.id === id)
  const shown = replies.filter((r) => !r.deleted && !r.event)
  const last = shown[shown.length - 1]
  const most = upTo?.id === post.id ? upTo.n : THREAD_REPLIES_VIEWER
  const drawn = shown.slice(-most)
  const unshown = shown.length - drawn.length + earlier
  const showEarlier = () => {
    const n = most + THREAD_REPLIES_VIEWER, id = post.id
    setUpTo({ id, n })
    // The keyboard goes to the replies when the button goes
    toList.current = true
    if (earlier > 0 && shown.length < n) {
      setFetching(true)
      void loadEarlierReplies(serverId, channel.id, id, THREAD_REPLIES_VIEWER).catch(() => {}).finally(() => setFetching(false))
    }
  }

  const side = (
    // The post in the app's dark look whatever the theme, so its reactions and the reply box read on the viewer's dark
    <div data-theme="dark" data-accent={document.documentElement.dataset.accent} className="flex flex-col gap-3.5 text-[#f0ebe1]">
      <div className="flex items-center gap-2.5">
        {/* A new picture for each post (as the stage's is), never the post before's face until this one's loads */}
        <Avatar key={post.id} id={post.author?.id || post.id} name={author} image={post.author?.image ?? null} size={36} />
        <span className="min-w-0"><span className="block truncate text-[15px] font-semibold">{author}</span><span className="block text-[13px] text-[#b9b1a2]">{timeAgo(post.createdAt)}{' · '}{channel.name}</span></span>
      </div>
      {post.title && <h2 className="font-display text-[24px] font-semibold leading-tight tracking-[-.01em]">{post.title}</h2>}
      {parent?.content && <RichText content={parent.content} refs={parent.mentions} members={NO_MEMBERS} me={me?.id} className="break-words text-[15px] leading-[1.55] text-[#e6dfd2]" />}
      {post.tagIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {post.tagIds.map((id) => { const tag = tagOf(id); return tag ? <span key={id} className="inline-flex h-6 items-center gap-1.5 rounded-pill border border-white/[.18] bg-white/5 px-2.5 text-xs font-medium text-[#e6dfd2]"><i aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: TAG_COLOR[tag.color ?? 'slate'] }} />{tag.name}</span> : null })}
        </div>
      )}
      {parent && <div className="-mt-1.5"><Reactions message={parent} canReact={canReact && !looksOnly} /></div>}
      <div className="h-px bg-white/[.08]" />
      {/* Open the post: a small underlined link at the end of the replies' line (board 18.35-8) */}
      <div className="flex items-baseline gap-3 text-[13px] text-[#b9b1a2]">
        <span className="min-w-0 flex-1">{shown.length ? `${t('{{count}} replies', { count: shown.length + earlier, defaultValue_one: '{{count}} reply' })}${last ? ` · ${t('last from {{name}}, {{time}}', { name: last.author?.name ?? last.importedAuthor ?? t('Deleted User'), time: timeAgo(last.createdAt) })}` : ''}` : t('No replies yet')}</span>
        <ViewerLink to={`/channels/${serverId}/${channel.id}?thread=${post.id}`} onGo={() => onOpenPost(post.id)}>{t('Open the post')}</ViewerLink>
      </div>
      {unshown > 0 && (
        <button type="button" disabled={fetching} onClick={showEarlier} className="-my-1 min-h-11 self-start text-[13px] font-semibold text-[#e6dfd2] underline underline-offset-2 hover:text-white disabled:opacity-60 md:min-h-8">{t('Show earlier replies')}</button>
      )}
      {shown.length > 0 && (
        <ul ref={repliesList} tabIndex={-1} aria-label={t('Replies')} className="flex flex-col gap-3 outline-none">
          {drawn.map((r) => (
            <li key={r.id} className="flex gap-2.5 text-sm leading-[1.45] text-[#e6dfd2]">
              <Avatar id={r.authorId || r.id} name={r.author?.name ?? r.importedAuthor ?? t('Deleted User')} image={r.author?.image ?? null} size={28} />
              <span className="min-w-0 flex-1">
                <b className="text-sm text-[#f0ebe1]">{r.author?.name ?? r.importedAuthor ?? t('Deleted User')}</b><span className="ml-1.5 text-xs text-[#b9b1a2]">{timeAgo(r.createdAt)}</span>
                {r.content && <RichText content={r.content} refs={r.mentions} members={NO_MEMBERS} me={me?.id} className="break-words" />}
                {!!r.attachments?.length && <span className="block text-[13px] text-[#b9b1a2]">{r.attachments.length === 1 ? `📎 ${r.attachments[0].filename}` : `📎 ${t('{{count}} files', { count: r.attachments.length, defaultValue_one: 'a file' })}`}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canReply && parent && !parent.threadLocked && <ReplyBox channelId={channel.id} postId={post.id} />}
      {parent?.threadLocked && <p className="text-[13px] text-[#b9b1a2]">{t('This post is locked.')}</p>}
    </div>
  )
  return (
    <>
      <ViewerFrame label={titleOf(post)} title={titleOf(post)} subtitle={t('{{name}} · in {{channel}}', { name: author, channel: channel.name })} image={image} alt={image.altText ?? ''} imgAlt={image.altText || (image.video ? post.title ?? '' : t('Picture'))}
        sensitive={sensitive} messageId={post.id} by={author} hasPrev={at > 0 || postAt > 0} hasNext={at < pics.length - 1 || postAt < posts.length - 1 || !!more} onStep={step} onClose={onClose}
        labelPrev={t('Previous picture or post')} labelNext={t('Next picture or post')} note={note} pager={pics.length > 1 ? t('{{number}} of {{total}}', { number: at + 1, total: pics.length }) : t('Post {{number}} of {{total}}', { number: postAt + 1, total: posts.length })}
        menu={{ copyLink, copied, report: me && post.author?.id && post.author.id !== me.id && !looksOnly ? () => setReporting(true) : undefined,
          // Its author's, with two or more pictures or videos (0.10.2, board 18.52): the viewer closes and the post opens at Edit
          rearrange: rearranges && me && post.author?.id === me.id && !looksOnly && pics.length >= 2 ? () => { useEditAsk.getState().open(post.id); onClose(); onOpenPost(post.id) } : undefined }}
        footer={<>
          <Dots n={pics.length} at={at} />
          <span>{count}</span>
          {desktop && <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}>· <Key>←</Key><Key>→</Key> pictures, then posts</Trans></span>}
          {desktop && <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}><Key>Esc</Key> closes</Trans></span>}
        </>}
        side={side} />
      {reporting && (
        <ReportDialog onClose={() => setReporting(false)} target={{ kind: 'message', messageId: post.id, authorName: author, excerpt: post.title || post.excerpt, where: t('in {{channel}}', { channel: `#${channel.name}` }), inServer: true }} />
      )}
    </>
  )
}

/** A reply to the post, from inside the viewer. */
function ReplyBox({ channelId, postId }: { channelId: string; postId: string }) {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const send = useMessageStore((s) => s.send)
  const [text, setText] = useState('')
  const go = () => {
    const content = text.trim()
    if (!content || !user) return
    send(channelId, content, { id: user.id, name: user.name, image: myAvatar(user) }, postId)
    setText('')
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); go() }} className="flex items-end gap-2 rounded-12 border border-white/[.18] bg-white/[.04] p-1.5 focus-within:border-white/40">
      <label htmlFor={`viewer-reply-${postId}`} className="sr-only">{t('Reply to this post')}</label>
      <textarea id={`viewer-reply-${postId}`} rows={1} value={text} maxLength={4000} placeholder={t('Reply to this post')} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go() } }}
        className="max-h-32 min-h-9 min-w-0 flex-1 resize-none border-none bg-transparent px-2 py-1.5 text-sm text-[#f0ebe1] outline-none placeholder:text-[#8f877a]" />
      <button type="submit" disabled={!text.trim()} className="h-9 shrink-0 rounded-pill bg-[#f0ebe1] px-4 text-sm font-semibold text-[#1d1a17] disabled:opacity-40">{t('Send')}</button>
    </form>
  )
}
