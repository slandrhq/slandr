import type { CSSProperties } from 'react'
import { bannerBackground, bannerScrim, graphemes, type BannerDesign } from '@slandr/shared'

// One drawing per design (0.9.21): the same JSON draws the same picture, so each is made once
const drawn = new Map<string, string>()
function backgroundOf(design: BannerDesign) {
  const key = JSON.stringify({ ...design, text: undefined })
  let url = drawn.get(key)
  if (!url) {
    url = bannerBackground(design)
    if (drawn.size > 200) drawn.clear()
    drawn.set(key, url)
  }
  return url
}

/**
 * A made banner's line of text: in the ink that reads best against every colour under it, and on a translucent band
 * where even that would be under 3 to 1 (a gradient from black to white, a pattern's light lines on a dark ground)
 */
function BannerLine({ design, text }: { design: BannerDesign; text: string }) {
  const { ink, band } = bannerScrim(design)
  return (
    <span className="banner-line" style={{ color: ink, '--banner-chars': Math.max(10, graphemes(text).length) } as CSSProperties}>
      {band ? <span className="banner-band" style={{ background: band }}>{text}</span> : text}
    </span>
  )
}

/**
 * A banner made in the app (0.9.21): @slandr/shared's drawing (the same the server's share card composes) as the box's
 * background, the same in light and dark themes, and its line of text as real text over it: read by a screen reader,
 * in the theme's display face, in white or near black (bannerScrim, whichever reads on it), shrinking to fit and left
 * out where the box is too small to read it (index.css's .made-banner). `noText` for a box that has its own words on it.
 */
export function MadeBanner({ design, className = '', style, noText = false }: { design: BannerDesign; className?: string; style?: CSSProperties; noText?: boolean }) {
  const text = noText ? undefined : design.text
  return (
    <div className={`made-banner ${className}`} style={{ backgroundImage: backgroundOf(design), backgroundSize: '100% 100%', ...style }}>
      {text && <BannerLine design={design} text={text} />}
    </div>
  )
}
