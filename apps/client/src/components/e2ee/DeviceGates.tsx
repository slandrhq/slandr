import { useEffect } from 'react'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'
import { useE2eeStore } from '../../stores/e2eeStore'

/**
 * Mounted once for the whole app. In earlier versions it made this browser an encryption device and asked to approve
 * devices or enter a recovery key. Encrypted messages aren't in this version (1.0.0): it draws nothing. It looks up what
 * the instance and this browser keep for the account (Security's note, Sign out's box), and when a conversation's
 * encryption changes (`e2ee:conversation`, Continue without encryption) it fetches the list of conversations again, so
 * every screen that reads it follows.
 */
export function DeviceGates() {
  const userId = useAuthStore((s) => s.user?.id)
  const deactivated = useAuthStore((s) => !!s.user?.deactivatedAt)
  useEffect(() => {
    const store = useE2eeStore.getState()
    if (!userId || deactivated) return store.reset()
    void store.init(userId)
    const socket = getSocket()
    const onConversation = ({ channelId }: { channelId: string }) => void useE2eeStore.getState().heard(channelId, 0)
    socket.on('e2ee:conversation', onConversation)
    return () => { socket.off('e2ee:conversation', onConversation) }
  }, [userId, deactivated])
  return null
}
