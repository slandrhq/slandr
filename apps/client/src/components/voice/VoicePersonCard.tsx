import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { VoiceParticipant } from '@slandr/shared'
import { useDesktop } from '../../lib/media'
import type { Channel, Member } from '../../lib/types'
import { PersonMenu } from '../people/PersonMenu'
import type { MenuAt } from '../ui/ContextMenu'

/**
 * Someone in a call (3.11; 0.9.18, board 18.30's fourth state): what their card offered, on the app's one menu. Their
 * volume and "Mute for me", only for you and kept on this device (their share's too while they share), then Profile and
 * Message; for moderators, mute or deafen for everyone, stop their video or screen share (3.45), move and disconnect;
 * Report and Block. `anchor`: the point it was opened at (a size of 0), or what it was opened on from the keyboard.
 */
export function VoicePersonCard({ serverId, channel, member, person, userId, anchor, onClose }: {
  serverId: string
  serverName: string
  channel: Channel
  member: Member | undefined
  person: VoiceParticipant | undefined
  userId: string
  anchor: DOMRect
  onClose: () => void
}) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const [at] = useState<MenuAt>(() => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    return anchor.width || anchor.height
      ? { x: anchor.left + 12, y: anchor.top + Math.min(anchor.height, 36), opener, keyboard: true }
      : { x: anchor.left, y: anchor.top, opener, keyboard: false }
  })
  return (
    <PersonMenu person={{ id: userId, name: member?.name ?? t('Someone'), image: member?.image ?? null }} serverId={serverId || null} member={member}
      at={at} sheet={!desktop} call={{ channel, participant: person }} onClose={onClose} />
  )
}

/** Where a menu opened from a pointer goes: at the pointer (a rectangle of no size); from the keyboard, the element itself. */
export const pointRect = (e: React.MouseEvent<HTMLElement>) =>
  e.detail === 0 && e.clientX === 0 && e.clientY === 0 ? e.currentTarget.getBoundingClientRect() : new DOMRect(e.clientX, e.clientY, 0, 0)
