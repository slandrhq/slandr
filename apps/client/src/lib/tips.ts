import type { Tip } from '@slandr/shared'
import { api } from './api'
import { useAuthStore } from '../stores/authStore'

/**
 * A one-time hint (0.7.0: where Home is): shown until dismissed, then never
 * again on any device (the account remembers it).
 */
export function useTip(tip: Tip) {
  const seen = useAuthStore((s) => (s.user?.tipsSeen ?? '').split(',').includes(tip))
  const signedIn = useAuthStore((s) => !!s.user)
  return { show: signedIn && !seen, dismiss: () => dismissTip(tip) }
}

export function dismissTip(tip: Tip) {
  const { user, updateUser } = useAuthStore.getState()
  if (!user || (user.tipsSeen ?? '').split(',').includes(tip)) return
  updateUser({ tipsSeen: [...(user.tipsSeen ?? '').split(',').filter(Boolean), tip].join(',') })
  // Kept alive: a tap on Got it then straight on elsewhere still counts.
  api.send('/api/users/me/tips', { tip }).catch(() => undefined)
}
