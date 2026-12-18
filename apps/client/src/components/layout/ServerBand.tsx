import { serverColor, type BannerDesign } from '@slandr/shared'
import { AnimImg } from '../ui/AnimImg'
import { MadeBanner } from '../ui/MadeBanner'

/**
 * A server's band (0.9.18): its banner, one 3 : 1 picture shown whole, moving in the app as your Animated images
 * setting says; without one, its own colour (its icon's, else the accent), softened on a card and as a gradient on its
 * page. The same shape either way, so a row of cards lines up and adding a banner later moves nothing.
 */
export function ServerBand({ server, kind, className = '' }: {
  server: { bannerUrl?: string | null; bannerDesign?: BannerDesign | null; iconColor?: string | null }
  kind: 'card' | 'page'
  className?: string
}) {
  const color = serverColor(server.iconColor)
  if (server.bannerUrl) {
    return (
      <div aria-hidden="true" className={`aspect-[3/1] overflow-hidden bg-hover ${className}`}>
        <AnimImg src={server.bannerUrl} alt="" draggable={false} className="block h-full w-full object-cover" />
      </div>
    )
  }
  // One made in the app (0.9.21): its drawing, the same in every theme; its line of text is read out
  if (server.bannerDesign) return <MadeBanner design={server.bannerDesign} className={`aspect-[3/1] ${className}`} />
  if (!color) return <div aria-hidden="true" className={`aspect-[3/1] ${kind === 'card' ? 'bg-accent-soft' : 'bg-gradient-to-br from-accent-soft to-accent'} ${className}`} />
  return (
    <div aria-hidden="true" className={`aspect-[3/1] ${className}`}
      style={{ background: kind === 'card' ? `${color}59` : `linear-gradient(135deg, ${color}40, ${color})` }} />
  )
}
