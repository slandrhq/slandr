import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { useFriendStore } from '../../stores/friendStore'

export interface Relation {
  state: 'none' | 'sent' | 'received' | 'friends' | 'self'
  blocked: boolean
  canRequest: boolean
  reload: () => void
}

const pill = 'flex h-11 flex-1 items-center justify-center gap-1.5 rounded-pill text-sm font-semibold md:h-10'

/**
 * A profile card's people actions (2.9): their About, where you stand
 * (friends, a request either way, blocked), the friend button for that, and
 * Remove friend and Unblock for the ⋯ menu.
 */
export function usePeopleActions(userId: string, isMe: boolean, demo = false) {
  const { t } = useTranslation()
  const [about, setAbout] = useState<string | null>(null)
  const [relation, setRelation] = useState<Omit<Relation, 'reload'> | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const friendsVersion = useFriendStore((s) => s.data)

  const reload = useCallback(() => {
    api.get<Omit<Relation, 'reload'>>(`/api/friends/with/${userId}`).then(setRelation).catch(() => setRelation(null))
  }, [userId])
  useEffect(() => {
    api.get<{ user: { bio: string | null } }>(`/api/users/${userId}`).then((r) => setAbout(r.user.bio?.trim() || null)).catch(() => setAbout(null))
  }, [userId])
  // Again whenever your friends change (a request accepted elsewhere).
  useEffect(() => { if (!isMe) reload() }, [isMe, reload, friendsVersion])

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      reload()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(false)
    }
  }
  const store = useFriendStore.getState()
  const check = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

  let friendButton: React.ReactNode = null
  if (relation && relation.state !== 'self') {
    if (relation.state === 'friends') {
      friendButton = <span className={`${pill} border border-edge bg-accent-soft text-accent-ink`}>{check}{t('Friends')}</span>
    } else if (relation.state === 'sent') {
      friendButton = <button disabled={busy} title={t('Cancel request')} onClick={() => void act(() => store.dropRequest(userId))} className={`${pill} border border-edge bg-selected text-ink-soft hover:bg-hover`}>{t('Request sent')}</button>
    } else if (relation.state === 'received') {
      friendButton = <button disabled={busy} onClick={() => void act(() => store.accept(userId))} className={`${pill} bg-accent text-on-accent hover:bg-accent-dark`}>{check}{t('Accept')}</button>
    } else if (relation.blocked) {
      friendButton = <span className={`${pill} border border-dashed border-faint font-medium text-muted`}>{t('Blocked')}</span>
    } else if (relation.canRequest) {
      friendButton = (
        <button disabled={busy} onClick={() => void act(() => store.request(userId))} className={`${pill} bg-accent text-on-accent hover:bg-accent-dark`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M19 8v6M16 11h6" /></svg>
          {t('Add friend')}
        </button>
      )
    } else {
      friendButton = <span className={`${pill} border border-dashed border-faint font-medium text-muted`}>{t('Not taking requests')}</span>
    }
    if (error) friendButton = <>{friendButton}<span role="alert" className="sr-only">{error}</span></>
    // A demo account (0.9.19) takes no friend requests: no button at all
    if (demo) friendButton = null
  }

  return {
    about,
    relation: relation ? { ...relation, reload } : null,
    more,
    setMore,
    friendButton,
    unfriend: () => act(async () => { await store.remove(userId); setMore(false) }),
    unblock: () => act(async () => { await store.unblock(userId); setMore(false) }),
  }
}
