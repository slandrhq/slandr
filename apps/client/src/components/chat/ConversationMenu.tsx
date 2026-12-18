import { useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { MUTE_DURATIONS, type MuteDuration } from '@slandr/shared'
import { api, inBackground } from '../../lib/api'
import { groupTitle } from '../../lib/groups'
import { labelList } from '../../lib/clock'
import { MUTE_FOR, mutedLabel } from '../../lib/mute'
import { markRead } from '../../lib/readState'
import { release } from '../../lib/readHold'
import { useDmStore, type DmConversation } from '../../stores/dmStore'
import { mutedNow } from '../../stores/notifyStore'
import { Avatar } from '../ui/Avatar'
import { ContextMenu, MenuError, SheetHead, errorWords, type MenuAt } from '../ui/ContextMenu'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'
import { UserCard } from '../people/UserCard'
import { RenameGroupDialog } from './RenameGroupDialog'
import { useAuthStore } from '../../stores/authStore'
import { GroupAvatar } from './DmList'
import { useDmCallStore } from '../../stores/dmCallStore'
import { useInstanceStore } from '../../stores/instanceStore'

type Phase = 'menu' | 'busy' | 'profile' | 'leave' | 'rename'

/**
 * A conversation's menu (0.9.18, board 18.31's fifth and sixth states), on Home's list and the column beside a
 * conversation: Profile for a person, Mark as read (while it's unread), Mute conversation (for one of the five times,
 * or until you turn it back on), Close conversation (back with the next message), and for a group Leave. Call and
 * Call the group come with calls in DMs (part two).
 */
export function ConversationMenu({ conversation: c, at, sheet, onClose }: { conversation: DmConversation; at: MenuAt; sheet: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [phase, setPhase] = useState<Phase>('menu')
  const me = useAuthStore((s) => s.user?.id)
  const [error, setError] = useState<string | null>(null)
  const staying = useRef(false)
  const title = c.group ? groupTitle({ name: c.group.name, people: c.group.people }) : c.person?.name ?? ''
  const muted = mutedNow(c.mutedUntil)
  const here = pathname === `/dms/${c.channelId}`
  const run = (work: () => Promise<unknown>) => {
    staying.current = true
    setPhase('busy')
    work().then(onClose, (err) => setError(errorWords(err)))
  }

  if (error) return <MenuError title={t('That didn’t work')} message={error} onClose={onClose} />
  if (phase === 'rename' && c.group) return <RenameGroupDialog channelId={c.channelId} name={c.group.name} onClose={onClose} />
  if (phase === 'profile' && c.person) return <UserCard userId={c.person.id} name={c.person.name} image={c.person.image} at={at} onClose={onClose} />
  if (phase === 'leave') {
    return (
      <Modal title={t('Leave {{group}}?', { group: title })} onClose={onClose}>
        <p className="text-[15px] text-muted">{t('You can be added again later.')}</p>
        <div className="mt-6 flex justify-end gap-3">
          <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button className={dangerButton}
            onClick={() => run(async () => {
              await api.delete(`/api/dms/${c.channelId}/members/me`)
              if (here) navigate('/dms', { replace: true })
              inBackground(useDmStore.getState().load())
            })}>
            {t('Leave')}
          </button>
        </div>
      </Modal>
    )
  }
  if (phase !== 'menu') return null

  const mute = (duration: MuteDuration | null) => run(() => useDmStore.getState().mute(c.channelId, duration))
  const durations = MUTE_DURATIONS.map((d, i) => ({ label: t(MUTE_FOR[i].label), onSelect: () => mute(d) }))
  const done = () => { if (!staying.current) onClose() }
  const items = [
    { kind: 'head' as const, label: title },
    c.person && { label: t('Profile'), icon: 'person' as const, onSelect: () => { staying.current = true; setPhase('profile') } },
    // A call here (0.9.18, part two): it rings them, or joins the one running; the conversation says if it can't
    useInstanceStore.getState().info?.voiceEnabled && !c.person?.bot && c.encryption !== 'waiting' && { label: c.group ? t('Call the group') : t('Call'), icon: 'call' as const, onSelect: () => { navigate(`/dms/${c.channelId}`); void useDmCallStore.getState().call(c.channelId) } },
    c.unread && { label: t('Mark as read'), icon: 'read' as const, onSelect: () => { release(c.channelId); markRead('', c.channelId) } },
    muted
      ? { label: t('Unmute conversation'), icon: 'mute' as const, sub: mutedLabel(c.mutedUntil!), onSelect: () => mute(null) }
      : { kind: 'submenu' as const, label: t('Mute conversation'), icon: 'mute' as const, items: durations },
    // Rename… (0.9.18): for whoever manages the group, as the pencil in its header
    c.group && c.group.ownerId === me && { label: t('Rename…'), icon: 'edit' as const, onSelect: () => { staying.current = true; setPhase('rename') } },
    { kind: 'sep' as const },
    { label: t('Close conversation'), icon: 'close' as const, sub: t('Back with the next message'), onSelect: () => run(() => useDmStore.getState().close(c.channelId)) },
    c.group && { label: t('Leave the group…'), icon: 'leave' as const, danger: true, onSelect: () => { staying.current = true; setPhase('leave') } },
  ]
  const picture = c.group ? <GroupAvatar group={c.group} size={44} /> : c.person ? <Avatar id={c.person.id} name={c.person.name} image={c.person.image} size={44} online={c.person.online} /> : null
  const others = c.group ? t('{{people}} and you', { people: labelList(c.group.people.map((p) => p.name.split(' ')[0])) }) : undefined
  return <ContextMenu label={title} at={at} sheet={sheet} head={<SheetHead picture={picture} name={title} sub={others} />} items={items} onClose={done} />
}
