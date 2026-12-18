import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useTip } from '../../lib/tips'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'

// Getting started on Home (2.12, 2.16): the Guide's card until it's opened
// or dismissed. The front page's pill that sat beside the Guide's at Home's
// foot is the Front page card since 0.9.19 (components/home/FrontCard.tsx).

const NEW_FOR_DAYS = 14

const BookIcon = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 6.5C10.5 5 8 4.5 4 4.5v14c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-14c-4 0-6.5.5-8 2z" /><path d="M12 6.5v14" /></svg>
)
export const ScrollIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h11v1a3 3 0 0 0 3 3" /><path d="M7 4a2 2 0 0 0-2 2v10M10 8h5M10 11.5h5" /></svg>
)
export { BookIcon }

/** "New to kestrel.lan?": the Guide, once, not a redirect. */
export function GuideCard() {
  const { t } = useTranslation()
  const tip = useTip('guide')
  // (a name not known yet stands as "this instance": its own phrase, given where the name goes)
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const createdAt = useAuthStore((s) => s.user?.createdAt)
  if (!tip.show) return null
  const isNew = !createdAt || Date.now() - new Date(createdAt).getTime() < NEW_FOR_DAYS * 86_400_000
  return (
    <section aria-labelledby="guide-card" className="card-lift relative mb-7 flex max-md:mb-4 items-start gap-3 rounded-2xl border border-accent/25 bg-accent-soft p-4 md:gap-[18px] md:px-[22px] md:py-5">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent md:h-12 md:w-12"><BookIcon size={22} /></span>
      <div className="min-w-0 flex-1 pr-8 md:pr-10">
        <h2 id="guide-card" className="font-display text-xl font-semibold tracking-tight md:text-[23px]">{isNew ? t('New to {{instance}}?', { instance: name }) : t('Have you seen the Guide?')}</h2>
        <p className="mt-1 text-sm leading-[1.55] text-ink-soft md:text-[15px]">{t('The Guide shows how it works in five short parts: this place, talking, calls, people, and roles.')}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link to="/guide" className="flex h-11 items-center rounded-10 bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark md:h-10">{t('Open the Guide')}</Link>
          <button onClick={tip.dismiss} className="h-11 rounded-10 border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Not now')}</button>
        </div>
      </div>
      <button onClick={tip.dismiss} aria-label={t('Dismiss the Guide card')} className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-pill text-muted hover:bg-hover md:right-2.5 md:top-2.5 md:h-10 md:w-10">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </section>
  )
}

/** Home's pills: the Guide's in the row at its foot (0.9.13), and Did you come from Discord?'s. */
export const homePill = 'flex h-11 items-center gap-2 rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover md:h-10'
