import { useTranslation } from 'react-i18next'
import type { BannerDesign } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { usePresence } from '../../stores/presenceStore'
import { ProfileBand } from '../chat/ProfileBand'
import { useMyBadges } from '../../lib/badges'
import { BadgeRow } from '../badges/BadgeRow'

/**
 * Your profile card as other people see it (0.9.17), drawn from the card's own
 * band with what's on the page now, saved or not: the name typed, the avatar
 * and banner picked, the About written. Everywhere and In a server. Only a
 * picture: nothing in it can be pressed.
 *
 * Where it goes: under the fields, and from a window of 1,440 px in the room
 * the 720 px column leaves to its right (400 px or more, from 50vw less the nav
 * and gutters), level with the top of what holds it and kept in view while
 * that scrolls by. What holds it is `relative`. From 2,240 px the page is two
 * columns of sections (.flow-2 at col-2) and it goes back under the fields.
 */
export function ProfileCardPreview({ name, image, banner, bannerColor, bannerDesign, sub, about, accountLine, serverId = null, serverName }: {
  name: string
  image: string | null | undefined
  banner: string | null | undefined
  bannerColor: string | null | undefined
  // A banner made in the app (0.9.21)
  bannerDesign?: BannerDesign | null
  // The line under the name: their role where the card is opened ("Member in Book Club")
  sub: string
  about: string | null
  // A nickname's card names the account under it, as the real one does
  accountLine?: string | null
  // In a server (0.9.19): its badges after the instance's. Hidden ones are left out, as on the real card
  serverId?: string | null
  serverName?: string
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)!
  const badges = useMyBadges(serverId)?.filter((b) => !b.hidden && (!b.serverId || b.serverId === serverId))
  const presence = usePresence(me.id, { online: true })
  const dot = presence.status === 'online' ? 'bg-[#3f9d6b]' : presence.status === 'away' ? 'bg-[#9a9384]' : 'shadow-[inset_0_0_0_2px_#9a9384]'
  const ghost = 'flex h-10 flex-1 items-center justify-center rounded-pill text-sm font-semibold'
  return (
    <aside aria-labelledby="card-preview-heading" className="mb-7 min-[1440px]:max-[2239px]:absolute min-[1440px]:max-[2239px]:left-[calc(100%+40px)] min-[1440px]:max-[2239px]:top-0 min-[1440px]:max-[2239px]:mb-0 min-[1440px]:max-[2239px]:h-full min-[1440px]:max-[2239px]:w-[328px]">
      <div className="min-[1440px]:max-[2239px]:sticky min-[1440px]:max-[2239px]:top-6">
      <h2 id="card-preview-heading" className="mb-1.5 text-sm font-semibold text-muted">{t('How your card looks')}</h2>
      <div role="img" aria-label={about ? t('Preview of your profile card: {{name}}, {{about}}', { name, about }) : t('Preview of your profile card: {{name}}', { name })}
        className="pointer-events-none w-full max-w-[328px] select-none overflow-hidden rounded-2xl border border-edge bg-surface px-4 pb-4 shadow-lift-1">
        <div aria-hidden="true">
          <div className="-mx-4">
            <ProfileBand id={me.id} name={name} image={image} accent={me.accent} banner={banner} bannerColor={bannerColor} bannerDesign={bannerDesign} sub={sub}
              badges={badges && <BadgeRow badges={badges} serverName={serverName} still />} />
          </div>
          {accountLine && <p className="mt-2 text-sm text-muted">{accountLine}</p>}
          <p className="mt-3 flex items-center gap-2 text-sm">
            <span className={`h-2.5 w-2.5 rounded-full ${dot}`} />
            <span className="font-semibold">{presence.status === 'online' ? t('Online') : presence.status === 'away' ? t('Away') : t('Offline')}</span>
          </p>
          {about && (
            <>
              <div className="mt-3.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{t('About')}</div>
              <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed">{about}</p>
            </>
          )}
          {/* What someone else sees at the bottom: Message and Add friend */}
          <div className="mt-4 flex gap-2">
            <span className={`${ghost} border border-edge`}>{t('Message')}</span>
            <span className={`${ghost} bg-accent text-on-accent`}>{t('Add friend')}</span>
          </div>
        </div>
      </div>
      <p className="mt-2 text-[13px] text-muted">{t('Changes show here as you make them, before you save.')}</p>
      </div>
    </aside>
  )
}
