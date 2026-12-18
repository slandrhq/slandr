import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useTitle } from '../lib/title'
import { FriendsList } from '../components/friends/FriendsList'
import { AddFriendDialog } from '../components/dialogs/AddFriendDialog'
import { action, actionWords, plus } from '../components/home/Card'
import { ListPage } from './ListPage'

/** /friends (0.9.13): Online, All, Pending and Blocked, as Home's Friends tab had them, with Add friend. */
export default function Friends() {
  const { t } = useTranslation()
  useTitle(t('Friends'))
  const [adding, setAdding] = useState(false)
  return (
    <ListPage title={t('Friends')} act={<button onClick={() => setAdding(true)} aria-label={t('Add a friend')} className={action}>{plus}<span className={actionWords}>{t('Add friend')}</span></button>}>
      <FriendsList />
      {adding && <AddFriendDialog onClose={() => setAdding(false)} />}
    </ListPage>
  )
}
