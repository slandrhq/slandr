import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tourLength, type ServerTour } from '@slandr/shared'

const PLAY = <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true"><path d="M1 1l14 8-14 8z" fill="currentColor" /></svg>

/** "Tour · 1:48": a tour's mark on a card's banner (0.9.19), which opens its page */
export function TourMark({ durationMs }: { durationMs: number }) {
  const { t } = useTranslation()
  return (
    <span className="inline-flex h-[26px] items-center gap-1.5 rounded-pill bg-[rgba(20,18,16,.8)] px-2.5 text-xs font-semibold leading-none text-white">
      <svg width="8" height="9" viewBox="0 0 9 10" aria-hidden="true"><path d="M0 0l9 5-9 5z" fill="currentColor" /></svg>
      {t('Tour · {{length}}', { length: tourLength(durationMs) })}
    </span>
  )
}

/**
 * A server's tour video (0.9.19): its poster with a play button and its length, and nothing loaded until it's pressed;
 * pressed, the video itself with its controls, playing. Its page's (under Join) and Server settings' (the field's tile).
 * `name` says whose tour it is to a screen reader. It keeps the video's shape, at most 70 % of the window's height (a
 * portrait video is narrower, centred), unless `fill` (a tile of its own size: Server settings).
 */
export function TourPlayer({ tour, name, className = '', rounded = 'rounded-12', fill = false }: { tour: ServerTour; name: string; className?: string; rounded?: string; fill?: boolean }) {
  const { t } = useTranslation()
  const [playing, setPlaying] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => { if (playing) video.current?.focus({ preventScroll: true }) }, [playing])
  const length = tourLength(tour.durationMs)
  const [w, h] = tour.width && tour.height ? [tour.width, tour.height] : [16, 9]
  // Its width follows the capped height, so the box keeps the video's shape and nothing is cropped
  const shape = fill ? undefined : { aspectRatio: `${w} / ${h}`, width: `min(100%, calc(70vh * ${w} / ${h}))`, marginInline: 'auto' }
  return (
    <div className={`relative overflow-hidden border border-line bg-black ${rounded} ${className}`} style={shape}>
      {playing ? (
        // Pressed: the player itself (the press is what starts it), with the keyboard where the button was
        <video ref={video} src={tour.url} poster={tour.posterUrl} controls autoPlay playsInline preload="auto" aria-label={t('A tour of {{server}}, {{length}}', { server: name, length })} className="block h-full w-full bg-black object-contain" />
      ) : (
        <button type="button" onClick={() => setPlaying(true)} aria-label={t('Play a tour of {{server}}, {{length}}', { server: name, length })} className="group absolute inset-0 block h-full w-full">
          <img src={tour.posterUrl} alt="" className="block h-full w-full object-cover" />
          <span aria-hidden="true" className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white/80 bg-[rgba(20,18,16,.72)] pl-1 text-white shadow-lift-1 group-hover:bg-[rgba(20,18,16,.85)] group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-white">{PLAY}</span>
          <span aria-hidden="true" className="absolute bottom-2.5 right-2.5 inline-flex h-6 items-center rounded-pill bg-[rgba(20,18,16,.8)] px-2 text-xs font-semibold leading-none text-white">{length}</span>
        </button>
      )}
    </div>
  )
}
