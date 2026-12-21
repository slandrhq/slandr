import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AttachmentInfo } from '@slandr/shared'
import { fileKind, fileSize } from '../../lib/uploads'
import { shortDateYear } from '../../lib/clock'
import { useBlur, useRevealed } from '../../lib/sensitive'
import { BlurredPicture, HidePill, ImageViewer, SensitiveCover, type ViewerMenu } from './Viewer'
import { FailedVideo, PreparingFile, PreparingVideo, VideoPlayer, willPlay } from './VideoPlayer'

const downloadIcon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
)

// The full-screen viewer lives in Viewer.tsx (0.9.18), shared with a gallery's
export { ImageViewer } from './Viewer'

// A video that doesn't play here (0.9.18: anything but an MP4 or WebM the server could copy), by its type or its name
const VIDEO_KINDS = new Set(['MOV', 'AVI', 'MKV', 'MP4', 'M4V', 'WEBM', 'WMV', 'FLV', '3GP', 'MPG', 'MPEG', 'OGV', 'TS'])

/** One file as a card (3.19): its kind, name and size, and a download. */
export function FileCard({ file, onDownload }: { file: AttachmentInfo; onDownload?: () => void }) {
  const { t } = useTranslation()
  const kind = fileKind(file.filename)
  const unplayed = !file.video && (file.contentType.startsWith('video/') || VIDEO_KINDS.has(kind))
  return (
    <div className="flex w-full max-w-[400px] items-center gap-3.5 rounded-xl border border-line bg-surface py-2.5 pl-3.5 pr-1.5 text-ink">
      <span className={`flex h-[50px] w-[42px] shrink-0 items-end justify-center rounded-md pb-2 text-[10px] font-bold tracking-wide ${kind === 'PDF' ? 'bg-danger text-on-danger' : 'bg-muted text-on-accent'}`}>{kind}</span>
      <span className="min-w-0 flex-1">
        {onDownload
          ? <button type="button" onClick={onDownload} className="block max-w-full truncate text-left text-[15px] font-semibold text-accent hover:underline">{file.filename}</button>
          : <a href={file.url} download={file.filename} className="block truncate text-[15px] font-semibold text-accent hover:underline">{file.filename}</a>}
        <span className="block text-[13px] text-muted">{fileSize(file.bytes)}{unplayed && ` · ${t('plays after you download it')}`}</span>
      </span>
      {onDownload
        ? <button type="button" onClick={onDownload} aria-label={t('Download {{file}}', { file: file.filename })} title={t('Download')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover">{downloadIcon}</button>
        : <a href={file.url} download={file.filename} aria-label={t('Download {{file}}', { file: file.filename })} title={t('Download')}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover">{downloadIcon}</a>}
    </div>
  )
}

/**
 * A file removed to make room (0.9.18, Instance admin → Storage): the card's shape, dashed, with the name and size it
 * had and when it went, so the conversation still reads. `name` overrides the server's (an encrypted file's real name
 * is inside the message).
 */
export function RemovedFile({ file, name }: { file: AttachmentInfo; name?: string }) {
  const { t } = useTranslation()
  const picture = file.image || file.contentType.startsWith('image/')
  return (
    <div className="flex w-full max-w-[400px] items-center gap-3.5 rounded-xl border border-dashed border-edge py-2.5 pl-3.5 pr-3 text-ink">
      <span aria-hidden="true" className="flex h-[50px] w-[42px] shrink-0 items-center justify-center rounded-md border border-dashed border-faint text-muted">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={picture ? 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M9 13l6 6M15 13l-6 6' : 'M6 3h8l4 4v14H6zM14 3v4h4M9 13l6 6M15 13l-6 6'} />
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-ink-soft">{picture ? t('Picture removed to make room') : t('File removed to make room')}</span>
        <span className="block truncate text-[13px] text-muted">{name ?? file.filename} · {fileSize(file.bytes)}{file.removed ? ` · ${t('removed {{date}}', { date: shortDateYear(file.removed.at) })}` : ''}</span>
      </span>
    </div>
  )
}

/**
 * A message's files: its images shown (one large, or a grid), then cards for the rest, then what was removed to make
 * room. A picture with alt text (0.9.18) carries a small ALT mark that shows the words on hover or focus, and a screen
 * reader reads them in place of its name; a Sensitive message's pictures are blurred until Show.
 */
export function Attachments({ files, caption, messageId, sensitive, by, menu, mine }: {
  files: AttachmentInfo[] | undefined; caption?: string; messageId?: string; sensitive?: boolean; by?: string; menu?: ViewerMenu
  // Its sender's own (0.9.19, part twelve): a video that couldn't be prepared says to try again
  mine?: boolean
}) {
  const { t } = useTranslation()
  const [viewing, setViewing] = useState<number | null>(null)
  const { blurred, revealed } = useBlur(messageId, sensitive)
  const show = useRevealed((s) => s.show), hide = useRevealed((s) => s.hide)
  if (!files?.length) return null
  const images = files.filter((f) => f.image && !f.removed)
  // Videos that play here (0.9.18), each on its own under the pictures; one still waiting its turn (0.9.19, part
  // twelve) as a box at its size, one that couldn't be prepared as a card saying so
  // (only one that will play gets the box; another kind waiting its turn is a card saying so, 0.9.19 part twelve)
  const videos = files.filter((f) => (f.video || willPlay(f)) && !f.removed)
  const failed = files.filter((f) => f.state === 'failed')
  const waiting = files.filter((f) => f.state === 'preparing' && !willPlay(f))
  const others = files.filter((f) => !f.image && !f.video && !f.state && !f.removed)
  const gone = files.filter((f) => f.removed)
  const shown = images.slice(0, 4)
  const more = images.length - shown.length
  const open = (i: number) => (e: React.MouseEvent) => { e.stopPropagation(); if (!blurred) setViewing(i) }
  const name = (img: AttachmentInfo) => img.altText || img.filename
  // One picture's width, by its shape so it's no taller than 340 (said on the box around it too: a covered one with no
  // small copy has no width of its own to lend it)
  const width = images[0]?.width ?? 440, shape = images[0]?.height ? width / images[0].height : Infinity
  const alone = `min(${Math.min(440, width, 340 * shape)}px, 100%)`
  return (
    <div className="mt-1.5 flex min-w-0 max-w-full flex-col items-start gap-1.5">
      {images.length > 0 && (
        <div className="relative max-w-full" style={images.length === 1 ? { width: alone } : undefined}>
          {images.length === 1 && (
            <span className="relative block max-w-full overflow-hidden rounded-xl bg-hover" style={{ aspectRatio: images[0].width && images[0].height ? `${images[0].width} / ${images[0].height}` : undefined, width: alone, maxHeight: 340 }}>
              <button type="button" onClick={open(0)} aria-label={blurred ? t('A sensitive picture') : t('Open {{file}}', { file: name(images[0]) })} tabIndex={blurred ? -1 : undefined} className="block h-full w-full">
                {blurred ? <BlurredPicture image={images[0]} /> : <img src={images[0].previewUrl ?? images[0].url} alt={name(images[0])} loading="lazy" className="h-full w-full cursor-zoom-in object-cover" />}
              </button>
              {images[0].altText && !blurred && <AltMark text={images[0].altText} />}
            </span>
          )}
          {images.length > 1 && (
            <div className={`grid w-[480px] max-w-full grid-cols-2 gap-1.5 overflow-hidden rounded-xl ${images.length === 2 ? 'h-[220px]' : 'h-[300px] grid-rows-2'}`}>
              {shown.map((img, i) => (
                <span key={img.id} className={`relative overflow-hidden bg-hover ${images.length === 3 && i === 0 ? 'row-span-2' : ''} ${cornerOf(i, Math.min(images.length, 4))}`}>
                  <button type="button" onClick={open(i)} aria-label={blurred ? t('A sensitive picture') : t('Open {{file}}', { file: name(img) })} tabIndex={blurred ? -1 : undefined} className="block h-full w-full">
                    {blurred ? <BlurredPicture image={img} /> : <img src={img.previewUrl ?? img.url} alt={name(img)} loading="lazy" className="h-full w-full cursor-zoom-in object-cover" />}
                  </button>
                  {more > 0 && i === 3 && !blurred && <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 text-2xl font-semibold text-white">+{more}</span>}
                  {img.altText && !blurred && <AltMark text={img.altText} />}
                </span>
              ))}
            </div>
          )}
          {blurred && <span className="absolute inset-0 overflow-hidden rounded-xl"><SensitiveCover onShow={() => messageId && show(messageId)} size={images.length === 1 && (images[0].height ?? 0) < 160 ? 'small' : 'card'} /></span>}
          {revealed && <HidePill onHide={() => messageId && hide(messageId)} />}
        </div>
      )}
      {videos.map((v) => <ChatVideo key={v.id} video={v} blurred={blurred} revealed={revealed} onShow={() => messageId && show(messageId)} onHide={() => messageId && hide(messageId)} />)}
      {waiting.map((f) => <PreparingFile key={f.id} file={f} />)}
      {failed.map((f) => <FailedVideo key={f.id} video={f} mine={mine} />)}
      {others.map((f) => <FileCard key={f.id} file={f} />)}
      {gone.map((f) => <RemovedFile key={f.id} file={f} />)}
      {viewing !== null && <ImageViewer images={images} start={viewing} caption={caption} sensitive={sensitive} messageId={messageId} by={by} menu={menu?.rearrange ? { ...menu, rearrange: () => { setViewing(null); menu.rearrange?.() } } : menu} onClose={() => setViewing(null)} />}
    </div>
  )
}

/**
 * A video in chat (0.9.18, board 18.39): its cover at the picture's size, a play button and its length; played in place.
 * Sensitive, a wash and Show, its cover not loaded until then.
 */
function ChatVideo({ video, blurred, revealed, onShow, onHide }: { video: AttachmentInfo; blurred: boolean; revealed: boolean; onShow: () => void; onHide: () => void }) {
  const ratio = video.width && video.height ? video.width / video.height : 16 / 9
  const width = `min(${Math.round(Math.min(440, video.width ?? 440, 340 * ratio))}px, 100%)`
  // Waiting its turn (0.9.19, part twelve): nothing of it to blur yet
  if (video.state === 'preparing') return <PreparingVideo video={video} style={{ width }} />
  if (blurred) {
    return (
      <div className="relative max-w-full overflow-hidden rounded-xl" style={{ width, aspectRatio: String(ratio) }}>
        <BlurredPicture image={video} />
        <SensitiveCover onShow={onShow} size={340 / ratio < 160 ? 'small' : 'card'} />
      </div>
    )
  }
  return (
    <div className="relative max-w-full" style={{ width }}>
      <VideoPlayer video={video} label={video.filename} style={{ width: '100%' }} />
      {revealed && <HidePill onHide={onHide} className="right-2 top-2" />}
    </div>
  )
}

/**
 * The ALT mark on a described picture (0.9.18, board 18.37): the words show while it's pointed at or focused, under
 * the picture (above it near the window's foot), drawn on the page so the picture's rounded frame doesn't cut them.
 */
function AltMark({ text }: { text: string }) {
  const { t } = useTranslation()
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const id = useId()
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 308))
    setAt(r.bottom + 120 < window.innerHeight ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 })
  }
  return (
    <span className="absolute bottom-2 left-2 z-[2]">
      <button type="button" aria-label={t('Alt text')} aria-describedby={id}
        onClick={(e) => { e.stopPropagation(); if (at) setAt(null); else show(e.currentTarget) }}
        onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={() => setAt(null)} onFocus={(e) => show(e.currentTarget)} onBlur={() => setAt(null)}
        className="inline-flex h-6 items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-[11px] font-bold tracking-[.06em] text-[#f6f1e8] backdrop-blur focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{t('ALT')}</button>
      {/* The words, for a screen reader, whether or not they show */}
      <span id={id} hidden>{text}</span>
      {at && createPortal(
        <span role="tooltip" className="pointer-events-none fixed z-[70] w-max max-w-[300px] whitespace-normal break-words rounded-10 bg-ink px-3 py-2 text-left text-[13px] leading-[1.45] text-paper shadow-lift-1" style={at}>{text}</span>,
        document.body,
      )}
    </span>
  )
}

// Rounded outer corners only, for a grid of 2, 3 or 4.
function cornerOf(i: number, n: number) {
  if (n === 2) return i === 0 ? 'rounded-l-xl' : 'rounded-r-xl'
  if (n === 3) return i === 0 ? 'rounded-l-xl' : i === 1 ? 'rounded-tr-xl' : 'rounded-br-xl'
  return ['rounded-tl-xl', 'rounded-tr-xl', 'rounded-bl-xl', 'rounded-br-xl'][i]
}
