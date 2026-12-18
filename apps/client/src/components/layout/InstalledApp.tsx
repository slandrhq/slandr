import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { applyUpdate, setAppBadge, setNotificationOpener, usePwaStore } from '../../lib/pwa'
import { useServerStore } from '../../stores/serverStore'
import { useDmsWaiting } from '../../stores/dmStore'
import { useAuthStore } from '../../stores/authStore'

/**
 * The installed app's part of every page (0.7.1): a clicked push
 * notification opens where it says, the app's icon counts what's waiting
 * for you, and a new release asks before it reloads.
 */
export function InstalledApp() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const updateReady = usePwaStore((s) => s.updateReady)
  const signedIn = useAuthStore((s) => !!s.user)
  // Unread direct messages and channels where you were mentioned: the dots
  // that ask for you, not every unread channel.
  const waiting = useServerStore((s) => Object.values(s.channels).reduce((n, list) => n + list.filter((c) => c.mentioned).length, 0))
    + useDmsWaiting()

  useEffect(() => setNotificationOpener((path) => navigate(path)), [navigate])
  useEffect(() => setAppBadge(signedIn ? waiting : 0), [signedIn, waiting])

  if (!updateReady) return null
  return (
    <div role="status" className="fixed bottom-4 left-1/2 z-[70] flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-14 border border-edge bg-surface py-3 pl-4 pr-3 shadow-lift-1 animate-toast max-md:bottom-24">
      <span className="min-w-0 flex-1 text-sm leading-normal">
        <strong className="block">{t('Slandr was updated')}</strong>
        <span className="text-ink-soft">{t("Reload when you're ready to use the new version.")}</span>
      </span>
      <button type="button" onClick={applyUpdate} className="h-9 shrink-0 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-dark">{t('Reload')}</button>
    </div>
  )
}
