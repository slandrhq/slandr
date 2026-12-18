import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useListedDms, waitsForYou } from '../../stores/dmStore'
import { DmRow } from '../chat/DmList'
import { Card, action, actionWords, plus } from './Card'
import { useHomeDialog } from './dialogs'

export const DM_ROWS = 5
export const DM_EMPTY = tk('No conversations yet. Start one with a friend or someone you share a server with.')

/** Direct messages: the newest five conversations (DmRow, 64 px), "3 new", New message, "All 12 conversations". */
export function DmCard() {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user!.id)
  const conversations = useListedDms()
  const open = useHomeDialog((s) => s.open)
  const unread = conversations?.filter(waitsForYou).length ?? 0
  return (
    <Card id="dms" title={t('Direct messages')} count={unread ? t('{{count}} new', { count: unread }) : undefined}
      act={<button onClick={() => open('message')} aria-label={t('New message')} className={action}>{plus}<span className={actionWords}>{t('New')}</span></button>}
      loading={!conversations} loadingLabel={t('Loading conversations')} rows={3} rowClass="h-16"
      empty={conversations?.length === 0 ? t(DM_EMPTY) : null}
      more={conversations && conversations.length > DM_ROWS ? { to: '/dms', label: t('All {{count}} conversations', { count: conversations.length }) } : null}>
      <ul>{conversations?.slice(0, DM_ROWS).map((c) => <li key={c.channelId} className="border-t border-line [&>a]:h-16 [&>a]:border-b-0 [&>a]:px-4 md:[&>a]:px-5"><DmRow conversation={c} me={me} large /></li>)}</ul>
    </Card>
  )
}
