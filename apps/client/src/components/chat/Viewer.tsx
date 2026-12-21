import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { AttachmentInfo } from '@slandr/shared'
import { fileSize } from '../../lib/uploads'
import { useDesktop } from '../../lib/media'
import { useBlur, useRevealed } from '../../lib/sensitive'
import { copySide, firstUrl, frameSize, needsFile } from '../../lib/pictureSize'
import { Sheet } from '../ui/Sheet'
import { menuKeys, takeMenu } from '../layout/useMenu'
import { keptInside, overlayLayer, useOverlay } from '../../lib/overlays'
import { PreparingVideo, VideoPlayer, type VideoControl } from './VideoPlayer'

/*
 * The full-screen viewer (3.20; 0.9.18, boards 18.35, 18.37, 18.41, 18.44): one picture at a time, always dark,
 * ← and → for the others and Escape to close; a finger swipes to the next and down to close. Under the picture its
 * alt text, two lines with More and Less; a Sensitive picture stays blurred until Show. A gallery's post sits beside
 * the picture (under it when the window is taller than it is wide): ViewerFrame takes it as `side`. Chat and a
 * gallery share the frame; ImageViewer is chat's.
 */

const INK = '#f0ebe1', SOFT = '#b9b1a2'
const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
const round = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-[#f0ebe1] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f0ebe1]'
export const EyeOffIcon = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON}><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
)

/** Whether the window is taller than it is wide: the post goes under the picture then. */
export function useTall() {
  const [tall, setTall] = useState(() => window.innerHeight > window.innerWidth)
  useEffect(() => {
    const on = () => setTall(window.innerHeight > window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return tall
}

/** A picture's alt text under it: two lines, with More and Less when it runs longer. */
export function AltBox({ text, className = '' }: { text: string; className?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const words = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = words.current
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1)
  }, [text, open])
  return (
    <div className={`flex max-w-[760px] items-start gap-2.5 rounded-12 bg-white/[.07] px-3.5 py-2.5 text-left text-sm leading-normal text-[#e6dfd2] ${className}`}>
      <span aria-hidden="true" className="inline-flex h-5 shrink-0 items-center rounded-[5px] bg-[#f0ebe1] px-1.5 text-[11px] font-extrabold tracking-[.06em] text-[#1d1a17]">{t('ALT')}</span>
      <span ref={words} className={`min-w-0 flex-1 break-words ${open ? '' : 'line-clamp-2'}`}><span className="sr-only">{t('Alt text:')} </span>{text}</span>
      {(long || open) && <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shrink-0 font-medium text-[#f0ebe1] underline">{open ? t('Less') : t('More', { context: 'text' })}</button>}
    </div>
  )
}

/**
 * A Sensitive picture, blurred: its small copy, never the file itself, until someone chooses Show; a picture too
 * small to have one, or a video, is a plain wash, so nothing of it loads.
 */
export function BlurredPicture({ image, className = 'h-full w-full' }: { image: AttachmentInfo; className?: string }) {
  // A video's cover (0.9.18) isn't loaded until Show: a wash in its place
  return image.previewUrl && !image.video
    ? <img src={image.previewUrl} alt="" draggable={false} className={`object-cover ${className}`} style={{ filter: 'blur(28px)', transform: 'scale(1.1)' }} />
    : <span aria-hidden="true" className={`block bg-[linear-gradient(140deg,#9a9086,#5f5750)] ${className}`} />
}

/**
 * A Sensitive picture's cover: the blur's words and Show. On a picture too short for that (a banner, a strip), its words
 * and Show are in one row and a press anywhere on it shows the picture; on one too narrow as well, Show alone.
 */
export function SensitiveCover({ by, onShow, size = 'card' }: { by?: string; onShow: () => void; size?: 'card' | 'big' | 'small' }) {
  const { t } = useTranslation()
  return (
    <span className="sensitive-cover absolute inset-0 z-[1] bg-[rgba(18,16,14,.30)] text-center text-[13px] text-white [text-shadow:0_1px_3px_rgba(0,0,0,.6)]">
      <span className="flex h-full w-full flex-col items-center justify-center gap-1.5">
        <EyeOffIcon size={size === 'big' ? 30 : size === 'small' ? 20 : 24} />
        <b className={size === 'big' ? 'text-[20px]' : 'text-[15px]'}>{t('Sensitive')}</b>
        {by && size === 'big' && <span className="text-sm">{t('{{name}} marked this post sensitive.', { name: by })}</span>}
        <button type="button" aria-label={t('Show sensitive picture')} onClick={(e) => { e.stopPropagation(); onShow() }}
          className={`mt-1 rounded-pill border border-white/55 bg-[rgba(18,16,14,.35)] font-semibold text-white [text-shadow:none] hover:bg-[rgba(18,16,14,.55)] ${size === 'big' ? 'h-10 px-5 text-[15px]' : 'h-8 px-4 text-[13px]'}`}>{t('Show', { context: 'picture' })}</button>
      </span>
    </span>
  )
}

/** Hide: the blur back on a Sensitive picture someone chose to see. */
export function HidePill({ onHide, className = 'right-2 top-2' }: { onHide: () => void; className?: string }) {
  const { t } = useTranslation()
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onHide() }} aria-label={t('Hide the sensitive picture')}
      className={`absolute z-[2] inline-flex h-6 items-center gap-1.5 rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8] backdrop-blur ${className}`}>
      <EyeOffIcon size={13} />{t('Hide')}
    </button>
  )
}

/** The picture itself, whole, as large as fits; blurred when it's Sensitive and not shown. */
function Shot({ image, alt, blurred, by, onShow, onHide, revealed, onClick, control }: { image: AttachmentInfo; alt: string; blurred: boolean; by?: string; onShow: () => void; onHide: () => void; revealed: boolean; onClick?: () => void; control?: React.MutableRefObject<VideoControl | null> }) {
  const ratio = image.width && image.height ? image.width / image.height : undefined
  const frame = useRef<HTMLSpanElement>(null)
  // A video still waiting its turn (0.9.19, part twelve): the box saying so, at its size, until it's ready
  if (image.state === 'preparing') {
    return (
      <span className="relative flex max-h-full min-h-0 min-w-0 max-w-full items-center justify-center" style={{ aspectRatio: String(ratio ?? 16 / 9), width: `min(100%, ${Math.round((ratio ?? 16 / 9) * 70)}vh)` }}>
        <PreparingVideo video={image} fill />
      </span>
    )
  }
  // A video plays here (0.9.18), as large as fits; Sensitive, a wash until Show, its cover not loaded
  if (image.video && !blurred) {
    return (
      <span className="relative flex min-h-0 min-w-0 flex-1 self-stretch">
        <VideoPlayer key={image.id} video={image} label={alt} fit controlRef={control} />
        {revealed && <HidePill onHide={onHide} />}
      </span>
    )
  }
  // Sized from the picture's width and height before anything loads (0.10.2): the frame never grows when it comes
  const sized = frameSize(image.width, image.height)
  return (
    <span ref={frame} className={`relative flex max-h-full min-h-0 min-w-0 max-w-full items-center justify-center overflow-hidden rounded-md shadow-[0_20px_60px_rgba(0,0,0,.5)] [--viewer-nav:0px] md:[--viewer-nav:160px] ${sized ? 'shrink-0' : ''}`}
      style={sized ?? { aspectRatio: ratio ? String(ratio) : undefined }}>
      {blurred
        ? <span className={`relative block min-w-0 max-w-full overflow-hidden ${sized ? 'h-full w-full' : 'h-full max-h-full'}`} style={sized ? undefined : { aspectRatio: ratio ? String(ratio) : '4 / 3', width: ratio ? `min(100%, ${Math.round(ratio * 70)}vh)` : '60vw' }}><BlurredPicture image={image} /></span>
        : <Picture key={image.id} image={image} alt={alt} onClick={onClick} frame={frame} sized={!!sized} />}
      {blurred && <SensitiveCover size="big" by={by} onShow={onShow} />}
      {revealed && <HidePill onHide={onHide} />}
    </span>
  )
}

/**
 * The picture in its frame (0.10.2, D4): its 1280 px copy first, which the grid or chat has already loaded, and the
 * stored file in its place only when the frame is more than the copy can fill (lib/pictureSize), fetched and decoded
 * off screen so it replaces the copy within a frame, never a blank. One img all along: the copy's address and the
 * file's differ only in `?preview=1`. A picture with no copy shows its file, as before.
 */
function Picture({ image, alt, onClick, frame, sized }: { image: AttachmentInfo; alt: string; onClick?: () => void; frame: React.RefObject<HTMLSpanElement>; sized: boolean }) {
  const [src, setSrc] = useState(() => firstUrl(image))
  const shot = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState(0)
  useEffect(() => {
    const box = frame.current
    if (src === image.url || !box) return
    let fetching: HTMLImageElement | null = null, gone = false
    const look = () => {
      if (fetching || gone) return
      const r = box.getBoundingClientRect()
      const own = shot.current && shot.current.naturalWidth ? Math.max(shot.current.naturalWidth, shot.current.naturalHeight) : null
      const stored = Math.max(image.width ?? 0, image.height ?? 0) || null
      if (!needsFile({ stored, copy: copySide(image.width, image.height) ?? own, shown: Math.max(r.width, r.height) * (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1) })) return
      const img = new Image()
      fetching = img
      img.src = image.url
      img.decode().then(() => { if (!gone) setSrc(image.url) }, () => {})
    }
    // First when the frame is laid out (an observer's first word comes then), and again whenever a window made larger
    // (or moved to a sharper screen) may come to need the file. Never read at once: that laid the page out in the middle
    // of opening, 9 ms of a phone's 70 ms opening task (0.10.2). A pinch on a phone zooms the page, not the frame: its
    // scale counts too, heard as the visual viewport resizes (fix round 1, S2)
    const watch = new ResizeObserver(look)
    watch.observe(box)
    window.addEventListener('resize', look)
    window.visualViewport?.addEventListener('resize', look)
    return () => {
      gone = true
      watch.disconnect()
      window.removeEventListener('resize', look)
      window.visualViewport?.removeEventListener('resize', look)
      // Stepped on before the file came: its download stops
      if (fetching && !fetching.complete) fetching.src = ''
    }
  }, [frame, image.url, image.width, image.height, src, loaded])
  return (
    <img ref={shot} src={src} alt={alt} onClick={onClick} draggable={false}
      // The copy failed to load: the file, as before
      onError={() => { if (src !== image.url) setSrc(image.url) }}
      // A picture whose size isn't stored: the loaded copy's own size says whether it's a copy
      onLoad={() => { if (!sized) setLoaded((n) => n + 1) }}
      className={sized ? 'h-full w-full object-contain' : 'max-h-full min-w-0 max-w-full object-contain'} />
  )
}

/**
 * Where a picture came from, beside it: Open the post, Jump to message. A small underlined link at the end of a line
 * (board 18.35-8), a real link (it can open in a new tab); a plain press goes through `onGo`, which closes the viewer first.
 */
export function ViewerLink({ to, onGo, children }: { to: string; onGo: () => void; children: ReactNode }) {
  return (
    <a href={to} onClick={(e) => { if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); onGo() }}
      className="shrink-0 text-[13px] font-semibold text-[#f0ebe1] underline underline-offset-2 hover:text-white focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f0ebe1]">{children}</a>
  )
}

// `message`: chat's, where what's linked to and reported is a message rather than a gallery's post
export interface ViewerMenu {
  copyLink?: () => void; copied?: boolean; report?: () => void; message?: boolean
  // Rearrange pictures (0.10.2, board 18.52): its author's, last after a line; the viewer closes and Edit opens
  rearrange?: () => void
}

/**
 * The viewer's frame: the top bar (what it is, Download, Open the original, ⋯ and Close), the picture with ← and →,
 * its alt text and the line under it; and a gallery's post beside it, or under it on a tall window.
 */
export function ViewerFrame({ label, title, subtitle, image, alt, imgAlt, sensitive, messageId, by, hasPrev, hasNext, onStep, onClose, footer, side, note, menu, labelPrev, labelNext, pager }: {
  label: string; title: string; subtitle?: string; image: AttachmentInfo; alt: string; imgAlt?: string; sensitive?: boolean; messageId?: string; by?: string
  hasPrev: boolean; hasNext: boolean; onStep: (d: 1 | -1) => void; onClose: () => void
  footer: ReactNode; side?: ReactNode; note?: string | null; menu?: ViewerMenu; labelPrev?: string; labelNext?: string; pager?: string
}) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const tall = useTall()
  const { blurred, revealed } = useBlur(messageId, sensitive)
  const show = useRevealed((s) => s.show), hide = useRevealed((s) => s.hide)
  const [altShown, setAltShown] = useState(true)
  const [more, setMore] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  // One of the app's overlays: Escape closes the newest one alone (a sheet or a dialog opened from here first), Tab
  // stays inside, and the keyboard goes back to what opened it when it closes. Menus and dialogs opened from here are
  // drawn after it in the same layer, so above it.
  useOverlay(root, onClose)
  // The keyboard goes to it a frame on (0.10.2): taken at once, it laid out the page in the middle of opening, a third of
  // a phone's opening task
  useEffect(() => { const id = requestAnimationFrame(() => dialog.current?.focus({ preventScroll: true })); return () => cancelAnimationFrame(id) }, [])
  // ← and →, while the viewer is the newest overlay (not under a sheet or a dialog opened from it), from anywhere in it
  // but a box being written in or a menu; and with the keyboard nowhere (a dialog that closed gave it back to nothing)
  const step = useRef({ hasPrev, hasNext, onStep })
  step.current = { hasPrev, hasNext, onStep }
  // The video shown, if it is one: its play and pause, for Space
  const playable = useRef<VideoControl | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = root.current
      if (e.defaultPrevented || !el || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== ' ')) return
      if ([...(el.parentElement?.querySelectorAll(':scope > [data-sheet]') ?? [])].pop() !== el) return
      const target = e.target as HTMLElement
      if (target !== document.body && !el.contains(target)) return
      if (target.closest('input, textarea, [contenteditable], [role=menu]')) return
      // Space plays and pauses a video (0.9.18), but for a button or a link, which Space presses
      if (e.key === ' ') {
        if (playable.current && !target.closest('button, a')) { e.preventDefault(); playable.current.toggle() } // i18n-english: a selector
        return
      }
      const { hasPrev: back, hasNext: on, onStep: go } = step.current
      if (e.key === 'ArrowRight' && on) { e.preventDefault(); go(1) }
      if (e.key === 'ArrowLeft' && back) { e.preventDefault(); go(-1) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  // A swipe: sideways for the next or the one before, down to close
  const touch = useRef<{ x: number; y: number } | null>(null)
  const swipe = {
    onTouchStart: (e: React.TouchEvent) => { if (e.touches.length === 1) touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY } },
    onTouchEnd: (e: React.TouchEvent) => {
      const at = touch.current
      touch.current = null
      if (!at) return
      const dx = e.changedTouches[0].clientX - at.x, dy = e.changedTouches[0].clientY - at.y
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) { if (dx < 0 ? hasNext : hasPrev) onStep(dx < 0 ? 1 : -1) }
      else if (dy > 90 && dy > Math.abs(dx) * 1.2) onClose()
    },
  }
  const nav = (d: 1 | -1) => {
    const on = d === 1 ? hasNext : hasPrev
    return (
      <button type="button" onClick={() => on && onStep(d)} aria-label={d === 1 ? labelNext ?? t('Next picture') : labelPrev ?? t('Previous picture')} aria-disabled={!on}
        className={`hidden h-[52px] w-[52px] shrink-0 items-center justify-center rounded-pill bg-white/10 md:flex ${on ? 'hover:bg-white/20' : 'cursor-default opacity-30'}`}>
        <svg width="22" height="22" viewBox="0 0 24 24" {...ICON} strokeWidth={2.2}><path d={d === 1 ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} /></svg>
      </button>
    )
  }
  const items = [
    { label: t('Download'), path: 'M12 4v11M7 10l5 5 5-5M5 20h14', href: image.url, download: image.filename },
    { label: t('Open the original'), path: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5', href: image.url, blank: true },
    ...(menu?.copyLink ? [{ label: menu.copied ? t('Copied') : menu.message ? t('Copy link to message') : t('Copy link to the post'), path: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', run: menu.copyLink, copy: true }] : []),
    ...(alt && !blurred ? [{ label: altShown ? t('Hide alt text') : t('Show alt text'), path: 'M4 6h16M4 12h16M4 18h10', run: () => setAltShown((s) => !s) }] : []),
    ...(menu?.report ? [{ label: menu.message ? t('Report message…') : t('Report post…'), path: 'M5 21V4h11l-1.5 4L16 12H5', run: menu.report, sep: true }] : []),
    ...(menu?.rearrange ? [{ label: t('Rearrange pictures'), path: 'M7 20V4M3.5 7.5 7 4l3.5 3.5M17 4v16M13.5 16.5 17 20l3.5-3.5', run: menu.rearrange, sep: true }] : []),
  ]
  const row = (i: (typeof items)[number], sheet: boolean) => {
    const cls = `flex w-full items-center gap-3 rounded-10 px-3 text-left ${sheet ? 'min-h-[52px] text-[16px] text-ink hover:bg-hover' : 'min-h-10 text-sm text-[#f0ebe1] hover:bg-white/10'}`
    const glyph = <svg width={sheet ? 20 : 16} height={sheet ? 20 : 16} viewBox="0 0 24 24" {...ICON} className={sheet ? 'text-muted' : 'text-[#b9b1a2]'}><path d={i.path} /></svg>
    return 'href' in i && i.href
      ? <a key={i.label} role="menuitem" href={i.href} download={'download' in i ? i.download : undefined} target={'blank' in i ? '_blank' : undefined} rel="noopener noreferrer" onClick={() => setMore(false)} className={cls}>{glyph}{i.label}</a>
      : <button key={i.label} type="button" role="menuitem" onClick={() => { if ('run' in i) i.run?.(); if (!('copy' in i && i.copy)) setMore(false) }} className={cls}>{glyph}{i.label}</button>
  }
  const stage = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* A size container: the picture's frame is sized from it before the picture loads (Shot, lib/pictureSize) */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center gap-4 px-2 pb-2 [container-type:size] md:gap-7 md:px-6" {...swipe}
        onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
        {nav(-1)}
        <Shot image={image} alt={imgAlt ?? (alt || image.filename)} blurred={blurred} revealed={revealed} by={by} onShow={() => messageId && show(messageId)} onHide={() => messageId && hide(messageId)} onClick={() => hasNext && desktop && onStep(1)} control={playable} />
        {nav(1)}
        {note && <div role="status" className="absolute left-1/2 top-1 z-[3] max-w-[80%] -translate-x-1/2 truncate rounded-pill bg-[rgba(18,16,14,.8)] px-3.5 py-1 text-[13px] font-semibold text-[#f0ebe1] animate-fade">{note}</div>}
      </div>
      {alt && altShown && !blurred && <div className="flex shrink-0 justify-center px-4 pb-2"><AltBox key={image.id} text={alt} /></div>}
      <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-center gap-x-3.5 gap-y-1 px-6 pb-2 text-sm" style={{ color: SOFT }}>{footer}</div>
    </div>
  )
  const top = (
    <div className="flex h-16 shrink-0 items-center gap-2 pl-5 pr-3">
      <div className="min-w-0 flex-1">
        {pager && !desktop ? <div className="text-center text-sm" style={{ color: SOFT }}>{pager}</div> : (
          <>
            <div className="truncate text-[15px] font-semibold">{title}</div>
            {subtitle && <div className="truncate text-[13px]" style={{ color: SOFT }}>{subtitle}</div>}
          </>
        )}
      </div>
      {desktop && (
        <>
          <a href={image.url} download={image.filename} aria-label={t('Download')} title={t('Download')} className={round}><svg width="20" height="20" viewBox="0 0 24 24" {...ICON}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg></a>
          <a href={image.url} target="_blank" rel="noopener noreferrer" aria-label={t('Open the original in a new tab')} title={t('Open original')} className={round}>
            <svg width="19" height="19" viewBox="0 0 24 24" {...ICON}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
          </a>
        </>
      )}
      <div className="relative">
        <button type="button" onClick={() => setMore((m) => !m)} aria-label={t('More')} title={t('More')} aria-haspopup="menu" aria-expanded={more} className={`${round} ${more ? 'bg-white/10' : ''}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </button>
        {more && desktop && (
          <>
            <button type="button" aria-label={t('Close the menu')} tabIndex={-1} className="fixed inset-0 z-[1] cursor-default" onClick={() => setMore(false)} />
            <div ref={takeMenu} role="menu" aria-label={t('More')} onKeyDown={(e) => menuKeys(e, () => setMore(false))}
              className="absolute right-0 top-12 z-[2] w-[248px] rounded-14 border border-white/10 bg-[#2a2622] p-1.5 shadow-[0_12px_40px_rgba(0,0,0,.5)]">
              {items.map((i) => <div key={i.label}>{'sep' in i && i.sep && <div className="mx-1 my-1 h-px bg-white/10" />}{row(i, false)}</div>)}
            </div>
          </>
        )}
      </div>
      <button type="button" onClick={onClose} aria-label={t('Close')} title={t('Close (Esc)')} className={`${round} bg-white/10`}>
        <svg width="18" height="18" viewBox="0 0 24 24" {...ICON} strokeWidth={2.2}><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  )
  return createPortal(
    <div ref={root} data-sheet data-leave className="fixed inset-0 z-50 animate-fade" {...keptInside}>
      {/* Its dark on a layer of its own: what the overlays do to the backgrounds of those underneath leaves it alone */}
      <div aria-hidden="true" className={`absolute inset-0 ${side ? 'bg-[#16130f]' : 'bg-[rgba(18,16,14,.97)]'}`} />
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className="absolute inset-0 flex outline-none" style={{ color: INK }}>
        {side && !tall ? (
          <>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{top}{stage}</div>
            <aside aria-label={t('The post')} className="flex w-[360px] shrink-0 flex-col overflow-y-auto border-l border-white/[.08] bg-[#1d1a17] px-6 py-5">{side}</aside>
          </>
        ) : side ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {top}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <div className="flex shrink-0 flex-col" style={{ height: desktop ? '66vh' : '58vh' }}>{stage}</div>
              <section aria-label={t('The post')} className="shrink-0 border-t border-white/[.08] bg-[#1d1a17] px-5 py-5 md:px-10">{side}</section>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{top}{stage}</div>
        )}
        {more && !desktop && (
          <Sheet label={t('More')} role="menu" onClose={() => setMore(false)}>
            <div className="px-2 pb-3">{items.map((i) => <div key={i.label}>{'sep' in i && i.sep && <div className="mx-3 my-1 h-px bg-line" />}{row(i, true)}</div>)}</div>
          </Sheet>
        )}
      </div>
    </div>,
    overlayLayer(),
  )
}

/** The dots under a picture: which of a few it is. */
export function Dots({ n, at }: { n: number; at: number }) {
  if (n < 2 || n > 12) return null
  return <span aria-hidden="true" className="flex gap-1.5">{Array.from({ length: n }, (_, i) => <i key={i} className={`h-[7px] w-[7px] rounded-full ${i === at ? 'bg-[#f0ebe1]' : 'bg-white/30'}`} />)}</span>
}
export const Key = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex h-5 items-center rounded-[5px] border border-white/25 px-1.5 font-mono text-[11px] text-[#e6dfd2]">{children}</span>
)

/**
 * Chat's viewer (3.20): a message's pictures, ← and → for the others, with each one's alt text (0.9.18) and its
 * message's Sensitive blur.
 */
export function ImageViewer({ images, start, caption, onClose, sensitive, messageId, by, menu }: {
  images: AttachmentInfo[]; start: number; caption?: string; onClose: () => void; sensitive?: boolean; messageId?: string; by?: string; menu?: ViewerMenu
}) {
  const { t } = useTranslation()
  const [at, setAt] = useState(start)
  const image = images[at]
  const step = (d: number) => setAt((i) => Math.min(images.length - 1, Math.max(0, i + d)))
  if (!image) return null
  return (
    <ViewerFrame label={image.altText || image.filename} title={image.filename} subtitle={caption} image={image} alt={image.altText ?? ''} sensitive={sensitive} messageId={messageId} by={by}
      hasPrev={at > 0} hasNext={at < images.length - 1} onStep={step} onClose={onClose} menu={menu} pager={images.length > 1 ? t('{{number}} of {{total}}', { number: at + 1, total: images.length }) : undefined}
      footer={<>
        <Dots n={images.length} at={at} />
        {/* (a page's picture carries no size: components/ui/Document.tsx) */}
        <span>{[images.length > 1 && t('{{number}} of {{total}}', { number: at + 1, total: images.length }), image.bytes > 0 && fileSize(image.bytes)].filter(Boolean).join(' · ')}</span>
        {images.length > 1 && <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}>· <Key>←</Key><Key>→</Key> the others</Trans></span>}
        <span className="hidden items-center gap-1.5 md:inline-flex"><Trans t={t}><Key>Esc</Key> closes</Trans></span>
      </>} />
  )
}
