import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { inBackground } from '../lib/api'
import { useTitle } from '../lib/title'
import { useMentionsStore } from '../stores/mentionsStore'
import { Bones, BoneRows } from '../components/ui/Bones'
import { MENTIONS_EMPTY, MentionRow } from '../components/home/MentionsCard'
import { ListPage, listCard } from './ListPage'

const MOST = 50

/** /mentions (0.9.13): the unread messages that mention you across your servers, newest first. */
export default function Mentions() {
  const { t } = useTranslation()
  useTitle(t('Mentions'))
  const list = useMentionsStore((s) => s.list)
  const total = useMentionsStore((s) => s.total)
  const load = useMentionsStore((s) => s.load)
  useEffect(() => { inBackground(load(MOST)) }, [load])
  return (
    <ListPage title={t('Mentions')} count={total ? String(total) : undefined}>
      {!list ? (
        <Bones label={t('Loading mentions')} className="overflow-hidden rounded-14 border border-line bg-surface"><BoneRows rows={4} picture={40} row="min-h-[60px] items-center gap-3 border-b border-line px-4 last:border-b-0 md:px-5" /></Bones>
      ) : list.length === 0 ? (
        <p className="rounded-14 border border-line bg-surface px-5 py-6 text-sm text-muted">{t(MENTIONS_EMPTY)}</p>
      ) : (
        <>
          <ul className={listCard}>{list.map((m) => <li key={m.messageId}><MentionRow m={m} /></li>)}</ul>
          {total > list.length && <p className="mt-3 text-[13px] text-muted">{t('The newest {{number}} of {{total}}. Reading a channel clears its mentions.', { number: list.length, total })}</p>}
        </>
      )}
    </ListPage>
  )
}
