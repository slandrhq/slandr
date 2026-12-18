import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, type Presence } from '@slandr/shared'
import { api, ApiError } from '../lib/api'
import { useTitle } from '../lib/title'
import { useDmStore } from '../stores/dmStore'
import { useFriendStore } from '../stores/friendStore'
import { Avatar } from '../components/ui/Avatar'
import { Scrim, primaryButton, secondaryButton } from '../components/ui/Modal'
import { HomePage } from './Home'
import { monthYear } from '../lib/clock'

interface LinkOwner { id: string; name: string; image: string | null; since: string; online: boolean; status: Presence }
type State = 'none' | 'sent' | 'received' | 'friends' | 'self'

/**
 * /friend/:code (2.6): someone's friend link, over Home. Their link is their
 * yes, so Add friend makes you friends at once. A link that stopped working
 * never says why (reset, a block, a closed account).
 */
export default function FriendLinkPage() {
  const { t } = useTranslation()
  const { code = '' } = useParams()
  const navigate = useNavigate()
  const openDm = useDmStore((s) => s.open)
  const [owner, setOwner] = useState<LinkOwner | null>(null)
  const [state, setState] = useState<State | 'dead' | null>(null)
  const [added, setAdded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useTitle(t('Friend link'))

  useEffect(() => {
    api.get<{ user: LinkOwner; state: State }>(`/api/friends/links/${encodeURIComponent(code)}`)
      .then((r) => { setOwner(r.user); setState(r.state) })
      .catch(() => setState('dead'))
  }, [code])

  const close = () => navigate('/home', { replace: true })
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/friends/links/${encodeURIComponent(code)}`)
      await useFriendStore.getState().load()
      setAdded(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not add them.'))
    } finally {
      setBusy(false)
    }
  }
  const message = async () => {
    if (!owner) return
    try {
      navigate(`/dms/${await openDm(owner.id)}`, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not open that conversation.'))
    }
  }

  const since = owner ? monthYear(owner.since) : ''
  const friends = added || state === 'friends'
  return (
    <>
      <HomePage />
      {state && (
        <Scrim onClose={close} takeFocus className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-scrim md:items-center md:p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="friend-link-title"
            className="w-full rounded-t-22 bg-panel px-6 pb-8 pt-7 shadow-lift-2 animate-dialog md:max-w-[460px] md:rounded-2xl">
            <div aria-hidden="true" className="mx-auto -mt-5 mb-4 h-1 w-10 rounded-full bg-track md:hidden" />
            <div className="flex flex-col items-center text-center">
              {state === 'dead' ? (
                <span className="flex h-[76px] w-[76px] items-center justify-center rounded-full bg-selected text-muted">
                  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" /><path d="M4 4l16 16" /></svg>
                </span>
              ) : owner && <Avatar id={owner.id} name={owner.name} image={owner.image} size={88} online={friends ? owner.online : undefined} />}
              <h2 id="friend-link-title" className="mt-4 font-display text-[26px] font-semibold tracking-tight">
                {state === 'dead' ? t('This friend link doesn’t work')
                  : state === 'self' ? t('This is your friend link')
                  : added ? t('You and {{name}} are friends', { name: owner!.name })
                  : friends ? t('You’re already friends')
                  : t('Add {{name}} as a friend?', { name: owner!.name })}
              </h2>
              <p className="mt-2 text-[15px] leading-normal text-ink-soft">
                {state === 'dead' ? t('It may have been reset. Ask the person who sent it for a new one.')
                  : state === 'self' ? t('Send it to someone, and they can add you.')
                  : added ? t('{{name}} is in your Friends, and you’re in theirs.', { name: owner!.name })
                  : friends ? t('{{name}} is in your Friends.', { name: owner!.name })
                  : t('This is {{name}}’s friend link, so you’ll be friends right away and can message each other.', { name: owner!.name })}
              </p>
              {owner && state !== 'dead' && state !== 'self' && !friends && <p className="mt-3 text-[13px] text-muted">{t('On this instance since {{date}}', { date: since })}</p>}
              {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
            </div>
            <div className="mt-6 flex flex-col-reverse justify-center gap-2.5 sm:flex-row">
              {state === 'dead' || state === 'self' ? (
                <button className={secondaryButton} onClick={close}>{t('Go to {{page}}', { page: t(DASHBOARD) })}</button>
              ) : friends ? (
                <>
                  <Link to="/friends" replace className={secondaryButton}>{t('Go to Friends')}</Link>
                  <button className={primaryButton} onClick={() => void message()}>{t('Message {{name}}', { name: owner!.name })}</button>
                </>
              ) : (
                <>
                  <button className={secondaryButton} onClick={close}>{t('Not now')}</button>
                  <button className={primaryButton} disabled={busy} onClick={() => void add()}>{busy ? t('Adding…') : t('Add friend')}</button>
                </>
              )}
            </div>
          </div>
        </Scrim>
      )}
    </>
  )
}
