import type { SealedPoll } from '../../stores/e2eeStore'
import { SealedPlaceholder } from './NotShown'

/** A poll in an encrypted conversation (0.9.18): in this version (1.0.0) nothing sealed is opened or counted, so a placeholder. */
export function SealedPollCard(_props: {
  channelId: string; messageId: string; createdAt: string; poll: SealedPoll; pending: boolean
  personOf: (id: string) => { id: string; name: string; image?: string | null } | undefined
}) {
  return <SealedPlaceholder kind="poll" />
}
