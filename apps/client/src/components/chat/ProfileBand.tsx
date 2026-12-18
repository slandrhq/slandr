import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Accents, DEFAULT_APPEARANCE, bannerScrim, designOf, isDarkTheme, type Accent, type BannerDesign } from '@slandr/shared'
import { useResolvedTheme } from '../../lib/appearance'
import { ACCENT_COLORS } from '../../lib/brand'
import { Avatar } from '../ui/Avatar'
import { AnimImg } from '../ui/AnimImg'
import { MadeBanner } from '../ui/MadeBanner'
import { BotTag } from '../ui/BotTag'

// The band on Dark and Midnight (0.9.13): their accent laid over the card's color at a third, so it is their color
// without being the brightest thing on the page (Midnight's accents are lights: a whole band of one outshone the
// card). The theme's own text read on it at 5.1:1 or better on Dark, 7.1:1 on Midnight, while the name was on the band.
const WASH = 'color-mix(in srgb, rgb(var(--accent)) 32%, rgb(var(--surface)))'

const accentOf = (accent: string | null | undefined) => (Accents.includes(accent as Accent) ? (accent as Accent) : DEFAULT_APPEARANCE.accent)

/** Their accent's deep (light-theme) shade: the close button's white cross stays readable on it. */
export function bandColor(accent: string | null | undefined) {
  return ACCENT_COLORS[accentOf(accent)].light
}

// The avatar's ring takes the avatar's shape (0.9.14, board 16.11): its outer corner is the avatar's own plus the ring's
// 5 px, so the two curves are concentric and a square avatar sits in a square ring. --corner-avatar is a share of the
// box it rounds (a theme's 0 to 50%), and the ring's box is 82 px to the avatar's 72: that share of 72 px, plus 5.
// With no theme corner it is 9999px, so the ring stays round.
const RING = { borderRadius: 'calc(var(--corner-avatar, 9999px) * 72 / 82 + 5px)' }

/**
 * The top of a profile card (3.5): a band (their banner picture, their banner
 * color, or their accent), their avatar on its bottom edge in a ring of the
 * card's color, and their name and role below. One layout, banner or not
 * (0.9.14): the band is shorter without a banner.
 */
export function ProfileBand({ id, name, image, accent, sub, onClose, banner, bannerColor, bannerDesign, bot, badges }: {
  id: string
  name: string
  // A bot (0.8.0): tagged after the name
  bot?: boolean
  image: string | null | undefined
  accent: string | null | undefined
  sub: string
  onClose?: () => void
  // Their banner (0.7.7): a wide image, or a color.
  banner?: string | null
  bannerColor?: string | null
  // A banner made in the app (0.9.21): drawn the same in every theme; a picture wins over it, and it over the colour
  bannerDesign?: BannerDesign | null
  // Their badges (0.9.19, part nine): a row under the role line (components/badges/BadgeRow)
  badges?: ReactNode
}) {
  // Without a banner color, the band is their accent: on Dark and Midnight as that theme draws it, laid thin over
  // the card (WASH), since the light theme's deep shade was the one saturated block on a charcoal page. The band
  // wears their accent on the theme on screen, so the tokens inside it are theirs.
  const { t } = useTranslation()
  const theme = useResolvedTheme()
  const made = banner ? null : designOf(bannerDesign, bannerColor)
  const worn = !made && !banner && isDarkTheme(theme) ? { 'data-theme': theme, 'data-accent': accentOf(accent) } : null
  // 120 px under a banner (a picture needs the room), 100 without; the avatar's middle sits on the band's edge either way.
  const tall = !!(banner || made)
  // The close button over a pale made banner gets a darker backing and a faint ring (7.7 : 1 contrast, not 2.8)
  const pale = !!made && bannerScrim(made).strong
  return (
    <div className="relative">
      <div {...worn} className={`${tall ? 'h-[120px]' : 'h-[100px]'} overflow-hidden rounded-t-2xl`} style={{ background: worn ? WASH : bandColor(accent) }}>
        {banner ? <AnimImg src={banner} alt="" className="block h-full w-full object-cover" /> : made && <MadeBanner design={made} className="h-full w-full" />}
      </div>
      <span className={`absolute left-4 flex ${tall ? 'top-[78px]' : 'top-[58px]'} border-[5px] border-surface`} style={RING}><Avatar id={id} name={name} image={image} size={72} /></span>
      <div className="px-5 pb-1 pt-[50px]">
        <div className="flex items-center gap-2 font-display text-[24px] font-semibold leading-snug"><span className="truncate">{name}</span>{bot && <BotTag className="font-sans" />}</div>
        <div className="truncate text-[13px] font-medium text-muted">{sub}</div>
        {badges}
      </div>
      {onClose && (
        <button aria-label={t('Close profile')} onClick={onClose}
          className={`absolute right-2 top-2 flex h-10 w-10 items-center justify-center rounded-pill text-white ${pale ? 'bg-black/[.62] shadow-[0_0_0_1px_rgba(255,255,255,.35)] hover:bg-black/70' : 'bg-black/30 hover:bg-black/40'}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      )}
    </div>
  )
}
