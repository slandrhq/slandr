import { BADGE_RING_PATH, badgeIcon, type Accent, type BuiltinBadge } from '@slandr/shared'

/** What a coin needs: a badge, a held one, or the one being made */
export interface CoinLook {
  icon: string | null
  colour: Accent | null
  picture: string | null
  builtin?: BuiltinBadge | null
  /** Years here: the number stamped in its ring */
  years?: number
}

/**
 * A badge as a coin (0.9.19, part nine, boards 19.40): one of the icons in one of the nine accents on a disc of the
 * same hue (--badge-<accent>, the disc that colour at --badge-disc mixed over the card's: 4.5 : 1 or better on every base), an uploaded
 * picture already cut to a circle, or Years here's ring with its number. Sizes: 72 a badge's page, 40 descriptions
 * and lists, 28 a card, 24 pickers, 20 Users. Only a picture: the badge's name goes on whatever holds it.
 * `dim`: switched off, or not yours to change (an automatic one in Give a badge…).
 */
export function BadgeCoin({ badge, size, dim, className = '' }: { badge: CoinLook; size: number; dim?: boolean; className?: string }) {
  const faded = dim ? 'opacity-50 grayscale' : ''
  if (badge.picture) {
    return <img src={badge.picture} alt="" aria-hidden="true" width={size} height={size} draggable={false}
      className={`block shrink-0 rounded-full object-cover ${faded} ${className}`} style={{ width: size, height: size }} />
  }
  const colour = badge.colour ?? 'slate'
  const years = badge.builtin === 'years'
  const icon = years ? null : badgeIcon(badge.icon)
  // The picture in the middle of the disc: the icon a little over half its size, the ring nearly all of it
  const inner = Math.round(size * (years ? 0.78 : 0.58))
  return (
    <span aria-hidden="true" className={`relative flex shrink-0 items-center justify-center rounded-full ${faded} ${className}`}
      // The disc is mixed over the card's colour, not see-through: the same on the card and on the page, so the icon's
      // 4.5 : 1 (measured over the card) holds on the page too (Pine over Light's page was 4.35 see-through)
      style={{ width: size, height: size, color: `rgb(var(--badge-${colour}))`, background: `color-mix(in srgb, rgb(var(--badge-${colour})) calc(var(--badge-disc) * 100%), rgb(var(--surface)))` }}>
      <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={size >= 40 ? 1.8 : 2} strokeLinecap="round" strokeLinejoin="round">
        <path d={icon?.d ?? BADGE_RING_PATH} />
        {years && (
          <text x="12" y="12.2" textAnchor="middle" dominantBaseline="central" fill="currentColor" stroke="none"
            fontSize={(badge.years ?? 1) > 9 ? 10 : 12.5} fontWeight="700" fontFamily="inherit">{badge.years ?? 1}</text>
        )}
      </svg>
    </span>
  )
}
