import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { inBackground } from '../lib/api'
import { useTitle } from '../lib/title'
import { useFollowedThreadsStore } from '../stores/followedThreadsStore'
import { Bones, BoneRows } from '../components/ui/Bones'
import { THREADS_EMPTY, ThreadRow } from '../components/home/ThreadsCard'
import { ListPage, listCard } from './ListPage'

const MOST = 50

/** /threads (0.9.13): the threads you follow in every server you're in, those with news first. */
export default function FollowedThreads() {
  const { t } = useTranslation()
  useTitle(t('Threads you follow'))
  const home = useFollowedThreadsStore((s) => s.home)
  const loadHome = useFollowedThreadsStore((s) => s.loadHome)
  useEffect(() => { inBackground(loadHome(MOST)) }, [loadHome])
  return (
    <ListPage title={t('Threads you follow')} count={home?.unread ? t('{{count}} with news', { count: home.unread }) : undefined}>
      {!home ? (
        <Bones label={t('Loading the threads you follow')} className="overflow-hidden rounded-14 border border-line bg-surface"><BoneRows rows={4} picture={40} row="min-h-[60px] items-center gap-3 border-b border-line px-4 last:border-b-0 md:px-5" /></Bones>
      ) : home.threads.length === 0 ? (
        <p className="rounded-14 border border-line bg-surface px-5 py-6 text-sm text-muted">{t(THREADS_EMPTY)}</p>
      ) : (
        <>
          <ul className={listCard}>{home.threads.map((one) => <li key={one.parentId}><ThreadRow thread={one} /></li>)}</ul>
          {home.total > home.threads.length && <p className="mt-3 text-[13px] text-muted">{t('The {{number}} with the newest replies, of {{total}}.', { number: home.threads.length, total: home.total })}</p>}
        </>
      )}
    </ListPage>
  )
}
