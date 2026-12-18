import { Trans, useTranslation } from 'react-i18next'
import { onDevice } from '../../lib/devicePrefs'

/**
 * The desktop app (0.9.7, board 10.10): a line on the Voice, Appearance and
 * Notifications pages saying these settings are kept on this computer and
 * used for every instance. Nothing in a browser.
 */
export function OnThisComputer() {
  const { t } = useTranslation()
  if (!onDevice) return null
  return (
    <p className="mb-8 flex gap-2.5 rounded-xl bg-accent-soft px-3.5 py-3 text-[14px] leading-relaxed text-ink">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
      <span><Trans t={t}><strong>Kept on this computer.</strong> In the app, Voice, Appearance and Notifications are saved here and used for every instance, so you set them once. Your phone and your browser keep their own.</Trans></span>
    </p>
  )
}
