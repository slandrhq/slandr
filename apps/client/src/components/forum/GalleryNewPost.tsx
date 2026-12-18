import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { ALT_TEXT_MAX, MAX_ATTACHMENTS_PER_MESSAGE, POST_TAGS_MAX, POST_TITLE_MAX, Permissions, SocketEvents, type ForumTag, type HeldMine } from '@slandr/shared'
import { api } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import type { Channel } from '../../lib/types'
import { useHeldStore } from '../../stores/heldStore'
import { useChannelCan } from '../../stores/serverStore'
import { isPicture, isVideo, useUploads } from '../chat/UploadTray'
import { PlayMark, clock } from '../chat/VideoPlayer'
import { fileKind } from '../../lib/uploads'
import { useTouch } from '../../lib/media'
import { pickedRing, useReorder } from '../chat/PictureOrder'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { Textarea } from '../ui/Textarea'
import { ICON, TagChip } from './parts'

/**
 * A new post in a gallery (0.9.18, boards 18.36, 18.41, 18.45), written in the channel's column like a forum's: its
 * pictures first (at least one; the first is its card in the gallery, marked First, and dragging changes the order),
 * each with its alt text counted at the foot and never required, then a title if they like, words, tags and Sensitive.
 * A file that isn't a picture can't be part of the post itself: it goes in a reply.
 */
export function GalleryNewPost({ serverId, channel, onPosted, onCancel }: { serverId: string; channel: Channel; onPosted: (id: string) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const manages = useChannelCan(serverId, channel.id, Permissions.MANAGE_THREADS)
  const [tags, setTags] = useState<ForumTag[] | null>(null)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState('')
  const [needPicture, setNeedPicture] = useState(false)
  const [busy, setBusy] = useState(false)
  const [focusAlt, setFocusAlt] = useState<string | null>(null)
  const uploads = useUploads(channel.id)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => { api.get<{ tags: ForumTag[] }>(`/api/servers/${serverId}/channels/${channel.id}/tags`).then((r) => setTags(r.tags)).catch(() => setTags([])) }, [serverId, channel.id])

  const list = uploads.uploads
  const add = (files: File[]) => { if (files.length) { setNeedPicture(false); uploads.add(files) } }
  // A video plays in the gallery as a picture shows (0.9.18): a post may start with either
  const shows = (u: (typeof list)[number]) => isPicture(u) || isVideo(u)
  const pictures = list.filter((u) => shows(u) && !u.error)
  const notPictures = list.filter((u) => !shows(u) && !u.error)
  const described = pictures.filter((u) => u.alt?.trim()).length
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < POST_TAGS_MAX ? [...p, id] : p))
  const needsTag = !!channel.forumRequireTag && picked.length === 0
  const room = MAX_ATTACHMENTS_PER_MESSAGE - list.length

  const post = () => {
    if (busy) return
    if (!pictures.length) { setNeedPicture(true); setError(t('Add a picture or a video: every post in {{channel}} starts with one.', { channel: channel.name })); return }
    if (notPictures.length || uploads.busy || uploads.blocked || needsTag) return
    setBusy(true)
    setError('')
    const sensitive = uploads.sensitive
    // The tray stays as it is until the post is taken: refused, its pictures, their alt text and Sensitive are still there
    const files = uploads.lend()
    getSocket().timeout(15000).emit(SocketEvents.MESSAGE_SEND, {
      channelId: channel.id, nonce: uuidv4(), ...(title.trim() && { title: title.trim() }), content: text.trim(), tagIds: picked, attachmentIds: files.map((f) => f.id),
      ...(files.some((f) => f.altText) && { alts: Object.fromEntries(files.filter((f) => f.altText).map((f) => [f.id, f.altText])) }), ...(sensitive && { sensitive: true }),
    }, (err: Error | null, res?: { success: boolean; messageId?: string; error?: string; code?: string; held?: HeldMine }) => {
      // Held for a moderator (0.9.12): back to the gallery, where it shows as waiting, to its sender alone
      if (!err && res?.success && res.held) { uploads.settle(true); useHeldStore.getState().add(res.held); onCancel(); return }
      if (err || !res?.success || !res.messageId) { uploads.settle(false); setBusy(false); setError(res?.error ?? t('The post didn’t go through. Try again.')); if (res?.code === 'PICTURE_NEEDED') setNeedPicture(true); return }
      uploads.settle(true)
      onPosted(res.messageId)
    })
  }

  // The order (0.10.2, the strip Edit uses too): dragged, ← and → on a handle, or on a touch screen picked up and moved
  // with the bar's buttons; each move said aloud
  const touch = useTouch()
  const order = useReorder({ items: list.map((u) => ({ key: u.key, video: isVideo(u) })), move: (from, to) => uploads.move(list[from].key, to), gallery: true, touch })

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-5 md:px-9"
      onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); add(files) } }}>
      <form onSubmit={(e) => { e.preventDefault(); post() }} className="mx-auto max-w-[760px]">
        <h2 className="font-display text-[26px] font-semibold tracking-tight"><Trans t={t}>New post in <span className="inline-block max-w-full break-words">{{ channel: channel.name }}</span></Trans></h2>
        {channel.topic && (
          <section aria-label={t('Before you post in {{channel}}', { channel: channel.name })} className="mt-4 rounded-14 border border-line bg-panel px-5 py-4">
            <h3 className="text-[15px] font-semibold"><Trans t={t}>Before you post in <span className="inline-block max-w-full break-words">{{ channel: channel.name }}</span></Trans></h3>
            <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-ink-soft">{channel.topic}</p>
          </section>
        )}
        <input ref={picker} type="file" multiple hidden accept="image/*,video/mp4,video/webm" onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = '' }} />
        <div id="post-pictures" className="mb-2 mt-5 text-sm font-semibold">{t('Pictures')}<span className="font-normal text-muted"> · {t('at least one; the first is the post’s picture in the gallery')}</span></div>
        {list.length === 0 ? (
          <div role="group" aria-labelledby="post-pictures" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); add([...e.dataTransfer.files]) }}
            className={`flex flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed px-5 py-7 text-center ${needPicture ? 'border-danger bg-danger-soft' : 'border-faint bg-panel'}`}>
            <svg width="28" height="28" viewBox="0 0 24 24" {...ICON} className={needPicture ? 'text-danger' : 'text-muted'}><path d="M12 16V5M7 10l5-5 5 5M5 20h14" /></svg>
            <b className={`text-[16px] ${needPicture ? 'text-danger' : ''}`}>{t('A post here needs a picture')}</b>
            <span className={`text-[13px] ${needPicture ? 'text-danger' : 'text-muted'}`}>{t('Drop a picture or a video here, paste one, or choose from your files.')}</span>
            <button type="button" onClick={() => picker.current?.click()} className={`${secondaryButton} mt-2 h-10 text-sm`}>{t('Choose pictures')}</button>
          </div>
        ) : (
          <ul aria-labelledby="post-pictures" {...order.list} className="flex flex-wrap gap-3">
            {list.map((u, i) => {
              const picture = shows(u)
              const video = isVideo(u)
              const alt = u.alt ?? ''
              return (
                <li key={u.key} {...(u.error ? {} : order.card(i))} data-picture={u.key} className="relative w-[calc(50%-6px)] sm:w-[190px]">
                  {order.bar(i)}
                  <div className={`relative h-full overflow-hidden rounded-14 border ${!picture || u.error ? 'border-danger-line bg-danger-soft' : `bg-surface ${pickedRing(order.picked === i)}`} ${order.dragging === u.key ? 'opacity-50' : ''}`}>
                  {picture ? (
                    <div {...order.tap(i)} className="relative h-[124px] overflow-hidden bg-hover">
                      {(u.preview ?? u.info?.previewUrl) && <img src={(u.preview ?? u.info?.previewUrl)!} alt="" className="absolute inset-0 h-full w-full object-cover" style={uploads.sensitive ? { filter: 'blur(14px)', transform: 'scale(1.1)' } : undefined} />}
                      {video && u.info && <span className="absolute inset-0 flex items-center justify-center"><PlayMark size={40} /></span>}
                      {uploads.sensitive && <span className="absolute bottom-2 right-2 inline-flex h-6 items-center gap-1.5 rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8]"><svg width="13" height="13" viewBox="0 0 24 24" {...ICON}><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>{t('Sensitive')}</span>}
                      <button type="button" {...order.handle(i)}
                        className="absolute left-1.5 top-1.5 z-[2] inline-flex h-6 cursor-grab items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                        {i === 0 ? t('First') : <span aria-hidden="true">⠿</span>}
                      </button>
                      {!u.info && !u.error && (u.progress >= 1
                        // Every byte sent, the server not done with it yet (a PNG waiting its turn to be kept lossless, a video copied)
                        ? <span className="absolute bottom-2 left-2 inline-flex h-6 items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8]">{video ? t('Getting it ready…') : t('Preparing…')}</span>
                        : <span className="absolute inset-x-2 bottom-2 block h-1 rounded-full bg-black/30" aria-hidden="true"><span className="block h-1 rounded-full bg-accent" style={{ width: `${Math.round(u.progress * 100)}%` }} /></span>)}
                      {u.lossy && <span className="absolute bottom-2 left-2 inline-flex h-6 items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8]" title={t('The server was busy, so this one was kept lossy')}>{t('Kept lossy')}</span>}
                    </div>
                  ) : (
                    <div className="px-2.5 pt-3">
                      <span className="flex h-[42px] w-[42px] items-end justify-center rounded-md bg-danger pb-1.5 text-[10px] font-bold text-on-danger">{fileKind(u.name)}</span>
                      <b className="mt-2 block truncate text-sm">{u.name}</b>
                    </div>
                  )}
                  <button type="button" onClick={() => uploads.remove(u.key)} aria-label={t('Remove {{name}}', { name: u.name })}
                    className="absolute right-1.5 top-1.5 z-[2] flex h-[26px] w-[26px] items-center justify-center rounded-pill bg-[rgba(18,16,14,.7)] text-white hover:bg-[rgba(18,16,14,.9)]">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                  {u.error ? <p role="alert" className="px-2.5 py-2 text-[13px] text-danger">{u.error}</p> : video ? (
                    // A video has no alt text box: what it shows is in the post's words
                    <p className="border-t border-line px-2.5 py-2 text-xs text-muted">{u.info?.video ? t('A video · {{length}}', { length: clock(u.info.video.duration) }) : t('A video')}</p>
                  ) : picture ? (
                    <>
                      <label className="sr-only" htmlFor={`alt-${u.key}`}>{t('Alt text for picture {{number}}', { number: i + 1 })}</label>
                      <textarea id={`alt-${u.key}`} rows={2} value={alt} maxLength={ALT_TEXT_MAX} placeholder={t('Describe this picture')}
                        onFocus={() => setFocusAlt(u.key)} onBlur={() => setFocusAlt(null)} onChange={(e) => uploads.setAlt(u.key, e.target.value)}
                        className="block min-h-[58px] w-full resize-none border-0 border-t border-line bg-transparent px-2.5 py-2 text-[13px] leading-[1.4] text-ink outline-none placeholder:text-muted focus:shadow-[inset_0_0_0_2px_rgb(var(--accent))]" />
                      <div className={`flex items-center gap-1.5 px-2.5 pb-2 text-xs ${focusAlt === u.key ? 'text-muted' : alt.trim() ? 'text-ok' : 'text-muted'}`} aria-live="polite">
                        {focusAlt === u.key ? t('{{used, number}} of {{max, number}}', { used: alt.length, max: ALT_TEXT_MAX }) : alt.trim() ? <><svg width="12" height="12" viewBox="0 0 24 24" {...ICON} strokeWidth={2.6}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{t('Described')}</> : t('Not described yet')}
                      </div>
                    </>
                  ) : <p className="px-2.5 pb-3 pt-1 text-[13px] leading-snug text-danger">{t('Not a picture or a video. A gallery post carries those. Remove it, and attach it in a reply.')}</p>}
                  </div>
                </li>
              )
            })}
            {room > 0 && (
              <li className="w-[calc(50%-6px)] sm:w-[110px]">
                <button type="button" onClick={() => picker.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (!order.dragging) { e.preventDefault(); e.stopPropagation(); add([...e.dataTransfer.files]) } }}
                  className="flex h-full min-h-[200px] w-full flex-col items-center justify-center gap-1 rounded-14 border-2 border-dashed border-faint text-[13px] text-muted hover:bg-hover">
                  <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d="M12 5v14M5 12h14" /></svg>
                  <span className="font-semibold text-ink-soft">{t('Add more')}</span>{t('{{count}} more allowed', { count: room })}
                </button>
              </li>
            )}
          </ul>
        )}
        {order.live}
        {order.moveBar && <div className="sticky bottom-0 z-10 -mx-4 mt-3 border-t border-line bg-panel px-4 py-3 md:-mx-9 md:px-9">{order.moveBar}</div>}
        {list.length > 0 && <p className="mt-2 text-[13px] leading-snug text-muted">{t('Alt text says what’s in a picture for people who can’t see it: screen readers read it, and the viewer shows it under the picture. Drag a picture to put it first.')}</p>}
        <label htmlFor="post-title" className="mb-1.5 mt-5 block text-sm font-semibold">{t('Title')} <span className="font-normal text-muted">{t('(optional)')}</span></label>
        <input id="post-title" value={title} maxLength={POST_TITLE_MAX} onChange={(e) => setTitle(e.target.value)}
          className="box-border h-[52px] w-full rounded-12 border border-edge bg-surface px-4 text-[17px] font-semibold text-ink outline-none focus:border-accent" />
        <label htmlFor="post-text" className="mb-1.5 mt-5 block text-sm font-semibold">{t('Say something')} <span className="font-normal text-muted">{t('(optional)')}</span></label>
        <Textarea id="post-text" rows={3} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)}
          className="block max-h-[min(50vh,26rem)] w-full rounded-14 border border-edge bg-surface px-4 py-3.5 text-[15px] leading-relaxed text-ink outline-none focus:border-accent" />
        {!!tags?.length && (
          <>
            <div id="post-tags" className="mb-2 mt-5 text-sm font-semibold">{t('Tags')}<span className="font-normal text-muted"> · {channel.forumRequireTag ? t('at least one, up to {{max}}', { max: POST_TAGS_MAX }) : t('up to {{max}}', { max: POST_TAGS_MAX })}</span></div>
            <div role="group" aria-labelledby="post-tags" className="flex flex-wrap gap-2">
              {tags.map((one) => <TagChip key={one.id} tag={one} on={picked.includes(one.id)} locked={one.moderated && !manages} onClick={() => toggle(one.id)} />)}
            </div>
          </>
        )}
        <div className="mt-5 flex items-start gap-5 border-y border-line py-3.5">
          <div className="min-w-0 flex-1">
            <div id="post-sensitive" className="text-[15px] font-semibold">{t('Sensitive')}</div>
            <p className="mt-0.5 text-[13px] leading-snug text-muted">{t('Its pictures are blurred in the gallery and the viewer until someone chooses Show. For injuries, gore, spoilers or flashing. It doesn’t replace an age-restricted channel: what belongs here is still the server’s rules.')}</p>
          </div>
          <Switch labelledBy="post-sensitive" on={uploads.sensitive} onChange={uploads.setSensitive} />
        </div>
        {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        {needsTag && pictures.length > 0 && <p className="mt-3 text-sm text-muted">{t('{{channel}} asks every post for at least one tag. Pick the closest.', { channel: channel.name })}</p>}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 basis-60 text-[13px] text-muted">{pictures.length > 0 && `${t('{{described}} of {{count}} pictures described', { described, count: pictures.length, defaultValue_one: '{{described}} of {{count}} picture described' })} · `}{t('You’ll follow your post: replies notify you.')}</span>
          <button type="button" onClick={onCancel} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || notPictures.length > 0 || uploads.busy || uploads.blocked || needsTag} className={primaryButton}>{busy ? t('Posting…') : t('Post')}</button>
        </div>
      </form>
    </div>
  )
}
