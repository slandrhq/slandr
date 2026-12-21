import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { AttachmentInfo } from '@slandr/shared'

/*
 * A video that plays in the page (0.9.18, boards 18.39, 18.44, 18.46): an MP4 or WebM the server copied without its
 * metadata. Until it's played only its cover shows, with a play button and its length: nothing of the file loads.
 * Played, Slandr's own small bar over its foot in the viewer's dark, the same in every browser: play and pause, the
 * time, a bar to skip ahead (pointing at it shows the time there; the server serves ranges, so a skip doesn't wait for
 * the whole file), sound on and off, and full screen, where the browser's own controls take over.
 */

const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }

/** 0:42, 12:05, 1:02:09 */
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}

/** The play mark on a video's cover: a dark round button, the size of the space it's in. */
export function PlayMark({ size = 56 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="flex items-center justify-center rounded-full bg-[rgba(18,16,14,.66)] text-[#f6f1e8] backdrop-blur-sm" style={{ width: size, height: size }}>
      <svg width={size * 0.36} height={size * 0.36} viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z" /></svg>
    </span>
  )
}

/** A video's length on its cover, at the bottom right. */
export function LengthMark({ seconds, className = 'bottom-2 right-2' }: { seconds: number; className?: string }) {
  const { t } = useTranslation()
  return <span className={`absolute z-[2] inline-flex h-6 items-center rounded-pill border border-white/30 bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold tabular-nums text-[#f6f1e8] ${className}`}><span className="sr-only">{t('Length')} </span>{clock(seconds)}</span>
}

/** A video's mark (a film frame with its play mark), for a video that isn't ready yet, or couldn't be. */
export function VideoMark({ size = 24, crossed }: { size?: number; crossed?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none" />
      {crossed && <path d="M4 4l16 16" />}
    </svg>
  )
}

/**
 * A video still waiting its turn (0.9.19, part twelve): a box at the video's size (16:9 until its size is known) saying
 * "Preparing video…", which the player replaces for everyone when it's ready. Its dots pulse unless motion is reduced.
 */
export function PreparingVideo({ video, style, className = '', fill }: { video: AttachmentInfo; style?: CSSProperties; className?: string; fill?: boolean }) {
  const { t } = useTranslation()
  const ratio = video.width && video.height ? video.width / video.height : 16 / 9
  return (
    <div data-video-preparing="" className={`relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-line bg-selected px-4 text-center text-ink-soft ${fill ? 'h-full w-full' : 'max-w-full'} ${className}`}
      style={{ ...(fill ? {} : { aspectRatio: String(ratio) }), ...style }}>
      <span className="text-muted"><VideoMark size={30} /></span>
      <span className="text-[15px] font-semibold">{t('Preparing video')}<span aria-hidden="true" className="inline-flex w-4 justify-start"><Dots /></span></span>
      <span className="max-w-full truncate text-[13px] text-muted">{video.filename}</span>
    </div>
  )
}
// The ellipsis, its dots in turn (still when motion is reduced)
const Dots = () => (
  <>{[0, 1, 2].map((i) => <span key={i} className="motion-safe:animate-pulse" style={{ animationDelay: `${i * 200}ms` }}>.</span>)}</>
)

/** A file still waiting its turn that will play in the page once it's ready: an MP4 or WebM of a picture browsers play. */
export const willPlay = (f: AttachmentInfo) => f.state === 'preparing' && /^video\/(mp4|webm)$/.test(f.contentType)

/**
 * A file waiting its turn that won't play in the page (0.9.19, part twelve's second read): another container's video (a
 * .mov, an .mkv), or an audio file, copied without its metadata into a download. A card saying so, as a file's.
 */
export function PreparingFile({ file }: { file: AttachmentInfo }) {
  const { t } = useTranslation()
  const audio = file.contentType.startsWith('audio/')
  return (
    <div data-file-preparing="" className="flex w-full max-w-[400px] items-center gap-3.5 rounded-xl border border-line bg-surface py-2.5 pl-3.5 pr-3 text-ink">
      <span className="flex h-[50px] w-[42px] shrink-0 items-center justify-center rounded-md bg-selected text-muted"><VideoMark size={20} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-ink-soft">{audio ? t('Preparing audio') : t('Preparing file')}<span aria-hidden="true" className="inline-flex w-4 justify-start"><Dots /></span></span>
        <span className="block truncate text-[13px] text-muted">{file.filename}</span>
      </span>
    </div>
  )
}

/**
 * A video that couldn't be prepared (0.9.19, part twelve): nothing of it was kept. Its sender's own line says to try
 * again; everyone else sees only that it couldn't be.
 */
export function FailedVideo({ video, mine }: { video: AttachmentInfo; mine?: boolean }) {
  const { t } = useTranslation()
  return (
    <div data-video-failed="" className="flex w-full max-w-[400px] items-center gap-3.5 rounded-xl border border-dashed border-edge py-2.5 pl-3.5 pr-3 text-ink">
      <span className="flex h-[50px] w-[42px] shrink-0 items-center justify-center rounded-md border border-dashed border-faint text-muted"><VideoMark size={20} crossed /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-ink-soft">{t('This video couldn’t be prepared')}</span>
        <span className="block truncate text-[13px] text-muted">{video.filename}{mine ? ` · ${t('Try sending it again')}` : ''}</span>
      </span>
    </div>
  )
}

export interface VideoControl { toggle: () => void }

/**
 * The player. `fit`: as large as fits the box it's in (the viewer), else at `style`'s size (chat). `controlRef` is handed
 * a way to play and pause it (the viewer's Space). `autoStart`: playing as soon as it's shown (opened from a cover).
 */
export function VideoPlayer({ video, label, fit, style, className = '', controlRef, autoStart, onStart }: {
  video: AttachmentInfo; label: string; fit?: boolean; style?: CSSProperties; className?: string
  controlRef?: MutableRefObject<VideoControl | null>; autoStart?: boolean; onStart?: () => void
}) {
  const { t } = useTranslation()
  const duration = video.video?.duration ?? 0
  const ratio = video.width && video.height ? video.width / video.height : 16 / 9
  const [started, setStarted] = useState(!!autoStart)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(duration)
  const [buffered, setBuffered] = useState(0)
  const [muted, setMuted] = useState(false)
  const [hover, setHover] = useState<{ x: number; at: number } | null>(null)
  const el = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const size = useFit(fit ? box : null, ratio)

  const start = () => { setStarted(true); onStart?.() }
  const toggle = () => {
    const v = el.current
    if (!started) return start()
    if (!v) return
    if (v.paused) void v.play().catch(() => {}); else v.pause()
  }
  // The viewer's Space: through a ref, so the newest toggle is the one it calls
  const toggleRef = useRef(toggle)
  useEffect(() => { toggleRef.current = toggle })
  useEffect(() => {
    if (!controlRef) return
    const handle = { toggle: () => toggleRef.current() }
    controlRef.current = handle
    return () => { if (controlRef.current === handle) controlRef.current = null }
  }, [controlRef])
  // Played as soon as it's there, once started (the press that started it is the gesture a browser asks for)
  useEffect(() => { if (started) void el.current?.play().catch(() => {}) }, [started])
  // Full screen is the browser's own: its controls there, Slandr's bar back after
  useEffect(() => {
    const onChange = () => { const v = el.current; if (v) v.controls = document.fullscreenElement === v }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  const fullScreen = () => {
    const v = el.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (!v) return
    if (v.requestFullscreen) void v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.())
    else v.webkitEnterFullscreen?.()
  }
  const seek = (to: number) => { const v = el.current; if (v) { v.currentTime = Math.max(0, Math.min(to, length || duration)); setTime(v.currentTime) } }
  const total = length || duration
  const played = total ? (time / total) * 100 : 0

  const frame: CSSProperties = fit ? (size ? { width: size.w, height: size.h } : { width: '100%', aspectRatio: String(ratio) }) : { aspectRatio: String(ratio), ...style }
  const player = (
    <div className={`group relative overflow-hidden bg-black ${fit ? 'rounded-md shadow-[0_20px_60px_rgba(0,0,0,.5)]' : 'rounded-xl'} ${className}`} style={frame} data-video={video.id}>
      {!started ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); start() }} aria-label={label ? t('Play {{name}}, {{length}}', { name: label, length: clock(duration) }) : t('Play video, {{length}}', { length: clock(duration) })} className="absolute inset-0 flex items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          {video.previewUrl && <img src={video.previewUrl} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
          <span className="relative"><PlayMark size={fit ? 72 : 56} /></span>
          <LengthMark seconds={duration} />
        </button>
      ) : (
        <>
          <video ref={el} src={video.url} poster={video.previewUrl ?? undefined} playsInline preload="metadata" aria-label={label || t('Video')}
            onClick={(e) => { e.stopPropagation(); toggle() }}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration) }}
            onProgress={(e) => { const b = e.currentTarget.buffered; if (b.length && total) setBuffered((b.end(b.length - 1) / total) * 100) }}
            onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
            className="absolute inset-0 h-full w-full object-contain" />
          {/* The bar: always there while paused, and while it's pointed at or has the keyboard */}
          <div onClick={(e) => e.stopPropagation()}
            className={`absolute inset-x-0 bottom-0 z-[2] flex items-center gap-2.5 bg-[linear-gradient(to_top,rgba(18,16,14,.85),rgba(18,16,14,0))] px-3 pb-2 pt-6 text-[#f6f1e8] transition-opacity duration-150 ${playing ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100' : 'opacity-100'}`}>
            <button type="button" onClick={toggle} aria-label={playing ? t('Pause') : t('Play')} title={playing ? t('Pause') : t('Play')} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6f1e8]">
              {playing ? <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
                : <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>}
            </button>
            <span className="shrink-0 text-[13px] font-semibold tabular-nums">{clock(time)} / {clock(total)}</span>
            {/* Skip ahead: a range input the keyboard and a screen reader use, drawn as a thin bar with what's loaded and a knob */}
            <div className="relative flex h-9 min-w-[60px] flex-1 items-center rounded-pill focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#f6f1e8]"
              onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); setHover({ x: f * r.width, at: f * total }) }}
              onMouseLeave={() => setHover(null)}>
              <span aria-hidden="true" className="absolute inset-x-0 h-1 rounded-full bg-white/25" />
              <span aria-hidden="true" className="absolute left-0 h-1 rounded-full bg-white/40" style={{ width: `${buffered}%` }} />
              <span aria-hidden="true" className="absolute left-0 h-1 rounded-full bg-[#f6f1e8]" style={{ width: `${played}%` }} />
              <span aria-hidden="true" className="absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-[#f6f1e8] shadow" style={{ left: `${played}%` }} />
              {hover && <span aria-hidden="true" className="pointer-events-none absolute bottom-7 -translate-x-1/2 rounded-md bg-[rgba(18,16,14,.9)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums" style={{ left: hover.x }}>{clock(hover.at)}</span>}
              <input type="range" min={0} max={total || 1} step={0.1} value={time} aria-label={t('Skip to')} aria-valuetext={t('{{time}} of {{length}}', { time: clock(time), length: clock(total) })}
                onChange={(e) => seek(Number(e.currentTarget.value))} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
            </div>
            <button type="button" onClick={() => { const v = el.current; if (v) v.muted = !v.muted }} aria-label={muted ? t('Sound on') : t('Sound off')} title={muted ? t('Sound on') : t('Sound off')} aria-pressed={muted}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6f1e8]">
              <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}><path d="M4 9h4l5-4v14l-5-4H4z" />{muted ? <path d="M17 9l5 5M22 9l-5 5" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />}</svg>
            </button>
            <button type="button" onClick={fullScreen} aria-label={t('Full screen')} title={t('Full screen')} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6f1e8]">
              <svg width="17" height="17" viewBox="0 0 24 24" {...ICON}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            </button>
          </div>
        </>
      )}
    </div>
  )
  if (!fit) return player
  return <div ref={box} className="flex h-full min-h-0 w-full min-w-0 items-center justify-center">{player}</div>
}

/** The largest size of this shape that fits the box, as the box changes. */
function useFit(box: React.RefObject<HTMLDivElement | null> | null, ratio: number) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = box?.current
    if (!el) return
    const measure = () => {
      const W = el.clientWidth, H = el.clientHeight
      if (!W || !H) return
      const w = Math.min(W, H * ratio)
      setSize({ w: Math.round(w), h: Math.round(w / ratio) })
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [box, ratio])
  return size
}
