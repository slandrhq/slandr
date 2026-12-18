import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { Modal, reachPill, reachPillEdged, secondaryButton } from '../ui/Modal'
import { shortDate } from '../../lib/clock'
import { useFriendStore } from '../../stores/friendStore'
import { Avatar } from '../ui/Avatar'

interface FriendLink { code: string; createdAt: string | null }

export const friendLinkUrl = (code: string) => `${window.location.origin}/friend/${code}`

/**
 * Your friend link (2.5, 5.12): hook for showing it, copying or sharing it,
 * and resetting it (the old one stops working).
 */
export function useFriendLink() {
  const { t } = useTranslation()
  const [link, setLink] = useState<FriendLink | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api.get<FriendLink>('/api/friends/link').then(setLink).catch(() => setError(t('Could not load your friend link.')))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const reset = async () => {
    try {
      setLink(await api.post<FriendLink>('/api/friends/link/reset'))
      return true
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not reset it.'))
      return false
    }
  }
  return { link, error, reset }
}

/** The link with Copy (and Share where the device has it), then Reset link…. */
export function FriendLinkField({ compact }: { compact?: boolean }) {
  const { t } = useTranslation()
  const { link, error, reset } = useFriendLink()
  const [note, setNote] = useState('')
  const [confirming, setConfirming] = useState(false)
  const url = link ? friendLinkUrl(link.code) : ''
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setNote(t('Copied. Paste it into a message or an email.'))
    } catch {
      setNote(t('Select the link and copy it.'))
    }
  }
  const share = async () => {
    try { await navigator.share({ title: t('Add me as a friend'), url }) } catch { /* closed */ }
  }
  const made = link?.createdAt ? t('Made {{date}}.', { date: shortDate(link.createdAt) }) : ''
  return (
    <div>
      <label htmlFor="friend-link" className="mb-1.5 block text-[13px] font-semibold text-muted">{t('Your friend link')}</label>
      <div className="flex gap-2">
        <input id="friend-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()}
          className="h-12 min-w-0 flex-1 rounded-xl border border-edge bg-paper px-3.5 text-[15px] outline-none focus:border-accent" />
        <button onClick={() => void copy()} disabled={!link}
          className="inline-flex h-12 shrink-0 items-center gap-2 rounded-xl bg-accent px-4 text-[15px] font-semibold text-on-accent hover:bg-accent-dark disabled:opacity-50">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
          {t('Copy')}
        </button>
      </div>
      <p role="status" className="mt-2 min-h-5 text-[13px] text-muted">{error || note || made}</p>
      {'share' in navigator && !compact && link && (
        <button onClick={() => void share()} className={`${secondaryButton} mt-1 w-full md:hidden`}>{t('Share friend link')}</button>
      )}
      {!confirming ? (
        <div className="mt-2.5 flex items-center gap-3 rounded-14 bg-paper px-4 py-3.5">
          <span className="flex-1 text-[13px] leading-normal text-ink-soft">
            {compact ? t('Works whatever you pick above. Resetting stops the old link; your friends stay friends.') : t('Anyone with the link can add you, so send it only to people you know. Shared it by mistake? Reset it and the old one stops working.')}
          </span>
          <button onClick={() => setConfirming(true)} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{t('Reset link…')}</button>
        </div>
      ) : (
        <div className="mt-2.5 rounded-14 bg-danger-soft px-4 py-3.5">
          <p className="text-[13px] leading-normal text-danger-ink">{t('Reset your friend link? The old link stops working right away. Friends you already have stay friends.')}</p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button onClick={() => setConfirming(false)} className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Cancel')}</button>
            <button onClick={() => void reset().then((ok) => { if (ok) { setConfirming(false); setNote(t('New link made. The old one no longer works.')) } })}
              className={`${reachPill} h-9 rounded-pill bg-danger px-3.5 text-[13px] font-semibold text-on-danger hover:opacity-90`}>{t('Reset link')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

interface KnownPerson {
  id: string
  name: string
  image: string | null
  // A server you share now ("in Book Club with you"); null: a conversation in common
  sharedServer: string | null
  state: 'none' | 'sent' | 'received'
  canRequest: boolean
}

const rowButton = 'h-9 shrink-0 rounded-pill px-3.5 text-sm font-semibold disabled:opacity-50'

/**
 * Add a friend (2.5): a searchable list of the people you already know
 * (a server or a conversation in common, not friends yet), each with its
 * button, then your friend link. Nobody else can be found.
 */
export function AddFriendDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [list, setList] = useState<{ people: KnownPerson[]; more: boolean } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Again when your friends change: someone accepted, or a request came in
  const friendsVersion = useFriendStore((s) => s.data)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      api.get<{ people: KnownPerson[]; more: boolean }>(`/api/friends/people${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`)
        .then((r) => { if (current) setList(r) })
        .catch(() => { if (current) setError(t('Could not load people.')) })
    }, query ? 200 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [query, friendsVersion, asked]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id)
    setError('')
    try {
      await work()
      setAsked((n) => n + 1)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    } finally {
      setBusy(null)
    }
  }
  const { request, accept, dropRequest } = useFriendStore.getState()

  const button = (p: KnownPerson) => {
    const off = busy === p.id
    if (p.state === 'received') {
      return <button disabled={off} onClick={() => void act(p.id, () => accept(p.id))} aria-label={t('Accept {{name}}', { name: p.name })} className={`${rowButton} bg-accent text-on-accent hover:bg-accent-dark`}>{t('Accept')}</button>
    }
    if (p.state === 'sent') {
      return <button disabled={off} onClick={() => void act(p.id, () => dropRequest(p.id))} title={t('Cancel request')} aria-label={t('Cancel your request to {{name}}', { name: p.name })} className={`${rowButton} border border-edge bg-selected text-ink-soft hover:bg-hover`}>{t('Request sent')}</button>
    }
    if (p.canRequest) {
      return <button disabled={off} onClick={() => void act(p.id, () => request(p.id))} aria-label={t('Add {{name}} as a friend', { name: p.name })} className={`${rowButton} bg-accent text-on-accent hover:bg-accent-dark`}>{t('Add friend')}</button>
    }
    return <span className="max-w-24 shrink-0 text-right text-[13px] leading-tight text-muted md:max-w-none">{t('Not taking requests')}</span>
  }

  return (
    <Modal title={t('Add a friend')} onClose={onClose} width={560}>
      <div className="flex h-12 items-center gap-2 rounded-xl border-2 border-accent bg-surface px-3">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-muted" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
        <input autoFocus aria-label={t('Find people')} placeholder={t('Search by name')} value={query} onChange={(e) => setQuery(e.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {/* Five and a half rows: the half says there are more below */}
      <div className="-mx-2 mt-2 max-h-[308px] overflow-y-auto">
        <ul>
          {list?.people.map((p) => (
            <li key={p.id} className="flex h-14 items-center gap-3 rounded-10 px-2">
              <Avatar id={p.id} name={p.name} image={p.image} size={36} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                <span className="block truncate text-[13px] text-muted">{p.state === 'received' ? t('Wants to be friends') : p.sharedServer ? t('In {{server}} with you', { server: p.sharedServer }) : t('In a conversation with you')}</span>
              </span>
              {button(p)}
            </li>
          ))}
        </ul>
        {list?.people.length === 0 && <p className="px-2 py-4 text-sm text-muted">{query.trim() ? t('Nobody matches “{{query}}”.', { query: query.trim() }) : t('Nobody to add yet: everyone you share a server with is already your friend.')}</p>}
        {list?.more && <p className="px-2 py-3 text-[13px] text-muted">{t('Showing the first 50. Type a name to find someone else.')}</p>}
      </div>
      <p className="mt-2 text-[13px] leading-normal text-muted">{t('Only people you share a server or a conversation with are listed. Nobody else can find you.')}</p>
      <div className="my-5 h-px bg-line" />
      <p className="mb-4 text-[15px] leading-relaxed text-ink-soft">
        {t('Not in your servers? Send them your friend link. When they open it, you’re friends and can message each other.')}
      </p>
      <FriendLinkField />
      <div className="mt-5 flex items-center justify-between">
        <Link to="/settings/privacy" onClick={onClose} className="text-sm font-semibold text-accent">{t('Who can send me requests')}</Link>
        <button className={secondaryButton} onClick={onClose}>{t('Done')}</button>
      </div>
    </Modal>
  )
}
