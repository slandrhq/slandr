import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { useAuthStore } from '../../stores/authStore'

const SHIELD = 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6zM12 9v4M12 16h.01'

/**
 * E5 (0.9.18): Instance admin asks the Creator and anyone else it opens for to turn on two-factor authentication,
 * across the top of every page while it is off (GET /api/instance/me says so). A password reset link sets a new
 * password and signs nobody in: with 2FA on, the next sign-in still asks for the code, wherever the link travelled;
 * without it, the link is enough. A request, not a rule: everything works as before. `inset`: the phone's menu, where
 * it sits among the groups.
 */
export function TwoFactorStrip({ inset = false }: { inset?: boolean }) {
  const { t } = useTranslation()
  const advised = useAuthStore((s) => s.twoFactorAdvised)
  if (!advised) return null
  return (
    <div role="status" className={`flex shrink-0 items-center gap-3.5 bg-accent-soft text-[14px] leading-snug text-ink ${inset ? 'mb-5 rounded-14 px-4 py-3' : 'min-h-[52px] px-4 py-2 md:px-6'}`}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-accent-ink"><path d={SHIELD} /></svg>
      <span className="min-w-0 flex-1">
        <Trans t={t}><strong>Turn on two-factor authentication.</strong> You run this instance, and without it a password reset link is all it takes to get into your account.</Trans>
      </span>
      <Link to="/settings/security" className="shrink-0 font-bold text-accent-ink underline">{t('Turn on 2FA')}</Link>
    </div>
  )
}
