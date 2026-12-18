import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { useServerStore } from '../stores/serverStore'

/**
 * Whether you must confirm your email first (6.4): to post in this server
 * or, without a server, to create one. The server enforces it too.
 */
export function useMustVerify(serverId?: string) {
  const mode = useInstanceStore((s) => s.info?.emailVerification ?? 'off')
  const verified = useAuthStore((s) => !!s.user?.emailVerified)
  const serverRequires = useServerStore((s) => !!serverId && !!s.servers.find((x) => x.id === serverId)?.requireVerifiedEmail)
  if (verified || mode === 'off') return false
  if (mode === 'everywhere') return true
  return serverRequires
}
