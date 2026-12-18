import { useTranslation } from 'react-i18next'
import { bannerScrim, type BannerDesign } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { ProfileBand } from '../chat/ProfileBand'
import { MadeBanner } from '../ui/MadeBanner'
import { myAvatar } from '../../lib/avatar'

// The ratio as it reads: one decimal, in the app's language
const ratioWords = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** The check under the previews (board 21.1): nothing is refused, the close button is given a backing where it needs one. */
function ContrastLine({ design, scope }: { design: BannerDesign; scope: 'profile' | 'server' }) {
  const { t } = useTranslation()
  const { strong, ratio } = bannerScrim(design)
  const tick = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-ok" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  if (scope === 'server') {
    return <p className="mt-3 flex items-start gap-2 text-[13px] leading-normal text-muted">{tick}<span>{t('Checked: the icon sits in a ring of the card’s colour, and a Tour or Demo mark on its own dark pill, so both read on it, in both themes.')}</span></p>
  }
  return (
    <p className="mt-3 flex items-start gap-2 text-[13px] leading-normal text-muted">
      {strong
        ? <><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-0.5 shrink-0 text-warn" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
          <span>{t('A light banner: the close button gets a darker backing on it, so its cross reads ({{ratio}} : 1). Your avatar sits in a ring of the card’s colour, so it reads on any banner.', { ratio: ratioWords(ratio) })}</span></>
        : <>{tick}<span>{t('Checked: the close button reads on it ({{ratio}} : 1), in both themes. Your avatar sits in a ring of the card’s colour, so it reads on any banner.', { ratio: ratioWords(ratio) })}</span></>}
    </p>
  )
}

/** A made banner on your profile card, in Light and Dark side by side: the same banner in both, the card around it each theme's. */
export function ProfileBannerPreviews({ design, sub }: { design: BannerDesign; sub: string }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)!
  return (
    <div>
      <div className="flex flex-wrap gap-4">
        {(['light', 'dark'] as const).map((theme) => (
          <div key={theme} className="w-[300px] max-w-full">
            <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{theme === 'light' ? t('Light') : t('Dark')}</p>
            <div data-theme={theme} className="overflow-hidden rounded-2xl border border-edge bg-surface text-ink shadow-lift-1">
              <ProfileBand id={me.id} name={me.name} image={myAvatar(me)} accent={me.accent} bannerDesign={design} sub={sub} onClose={() => {}} />
              <div className="h-4" />
            </div>
          </div>
        ))}
      </div>
      <ContrastLine design={design} scope="profile" />
    </div>
  )
}

/** A made banner on a server's card (3 : 1), in Light and Dark, and at the top of its channel list. */
export function ServerBannerPreviews({ design, name }: { design: BannerDesign; name: string }) {
  const { t } = useTranslation()
  return (
    <div>
      <div className="flex flex-wrap gap-4">
        {(['light', 'dark'] as const).map((theme) => (
          <div key={theme} className="w-[236px] max-w-full">
            <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{theme === 'light' ? t('Card, light') : t('Card, dark')}</p>
            <div data-theme={theme} className="overflow-hidden rounded-14 border border-line bg-surface text-ink">
              <MadeBanner design={design} className="aspect-[3/1]" />
              <div className="px-4 pb-4 pt-2 text-[15px] font-semibold">{name}</div>
            </div>
          </div>
        ))}
        <div className="w-[200px] max-w-full">
          <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{t('The channel list')}</p>
          <div className="overflow-hidden rounded-12 border border-line bg-sidebar">
            <MadeBanner design={design} className="aspect-[3/1]" />
            <div className="px-4 pb-3 pt-3 font-display text-[22px] font-semibold">{t('Channels')}</div>
          </div>
        </div>
      </div>
      <ContrastLine design={design} scope="server" />
    </div>
  )
}
