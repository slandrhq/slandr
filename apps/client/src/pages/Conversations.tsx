import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useTitle } from '../lib/title'
import { useAuthStore } from '../stores/authStore'
import { useListedDms } from '../stores/dmStore'
import { DmRow } from '../components/chat/DmList'
import { NewMessageDialog } from '../components/dialogs/NewMessageDialog'
import { Bones, BoneRows } from '../components/ui/Bones'
import { DM_EMPTY } from '../components/home/DmCard'
import { action, actionWords, plus } from '../components/home/Card'
import { ListPage, listCard } from './ListPage'

/** /dms (0.9.13): every conversation, with New message. A conversation is still /dms/:channelId. */
export default function Conversations() {
  const { t } = useTranslation()
  useTitle(t('Direct messages'))
  const me = useAuthStore((s) => s.user!.id)
  const conversations = useListedDms()
  const [composing, setComposing] = useState(false)
  return (
    <ListPage title={t('Direct messages')} count={conversations?.length ? String(conversations.length) : undefined}
      act={<button onClick={() => setComposing(true)} aria-label={t('New message')} className={action}>{plus}<span className={actionWords}>{t('New message')}</span></button>}>
      {!conversations ? (
        <Bones label={t('Loading conversations')} className="overflow-hidden rounded-14 border border-line bg-surface"><BoneRows rows={4} picture={44} row="h-[72px] items-center gap-3.5 border-b border-line px-5 last:border-b-0" /></Bones>
      ) : conversations.length === 0 ? (
        <p className="rounded-14 border border-line bg-surface px-5 py-6 text-sm text-muted">{t(DM_EMPTY)}</p>
      ) : (
        <ul className={listCard}>{conversations.map((c) => <li key={c.channelId}><DmRow conversation={c} me={me} large /></li>)}</ul>
      )}
      {composing && <NewMessageDialog onClose={() => setComposing(false)} />}
    </ListPage>
  )
}
