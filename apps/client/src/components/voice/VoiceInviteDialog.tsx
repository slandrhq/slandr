import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BoneRows, Bones } from '../ui/Bones'
import { api, ApiError } from '../../lib/api'
import type { Channel } from '../../lib/types'
import { useMemberList, useMemberSearch, useOnlineNow, usePrivateChannelId } from '../../lib/people'
import { useIsSmallServer } from '../../lib/people'
import { Modal, primaryButton } from '../ui/Modal'
import { Avatar } from '../ui/Avatar'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'

/**
 * Invite people to your call (3.13): members who can join it, each with an
 * Invite button. They get a notification and a message from you with a
 * Join button. From the people cache (0.9.0): a small server lists everyone
 * who can join; a large one lists those online, and anyone by name.
 */
export function VoiceInviteDialog({ serverId, channel, onClose }: { serverId: string; channel: Channel; onClose: () => void }) {
  const { t } = useTranslation()
  const [candidates, setCandidates] = useState<string[] | null>(null)
  const [invited, setInvited] = useState<Record<string, 'sending' | 'sent'>>({})
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const privateId = usePrivateChannelId(serverId, channel.id)
  const small = useIsSmallServer(serverId)
  // The owner under the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const isOnline = useOnlineNow()

  useEffect(() => {
    api.get<{ userIds: string[] }>(`/api/servers/${serverId}/channels/${channel.id}/voice/invitable`)
      .then((r) => setCandidates(r.userIds))
      .catch(() => setError(t("Couldn't load who you can invite.")))
  }, [serverId, channel.id, t])

  const q = query.trim().toLowerCase()
  // A large server with nothing typed: those online now
  const online = useMemberList(serverId, { ...(privateId && { channelId: privateId }), online: true }, small === false && !q)
  const search = useMemberSearch(serverId, q, { channelId: privateId, limit: 25, enabled: small !== false || !!q })
  const canJoin = useMemo(() => new Set(candidates ?? []), [candidates])
  const people = (small === false && !q ? online.members : search.results)
    .filter((m) => canJoin.has(m.id))
    .sort((a, b) => Number(isOnline(b)) - Number(isOnline(a)) || a.name.localeCompare(b.name))
  const loading = candidates === null || (small === false && !q ? online.loading && !online.loaded : search.loading)

  const invite = async (userId: string) => {
    setInvited((s) => ({ ...s, [userId]: 'sending' }))
    setError('')
    try {
      await api.post(`/api/servers/${serverId}/channels/${channel.id}/voice/invite`, { userId })
      setInvited((s) => ({ ...s, [userId]: 'sent' }))
    } catch (err) {
      setInvited(({ [userId]: _, ...rest }) => rest)
      setError(err instanceof ApiError ? err.message : t("That didn't send. Try again."))
    }
  }

  return (
    <Modal title={t('Invite to {{channel}}', { channel: channel.name })} onClose={onClose} width={480}>
      <p className="-mt-3 mb-4 text-sm text-muted">{t('They get a notification, and a message from you with a Join button.')}</p>
      <label className="flex h-11 items-center gap-2 rounded-10 border border-edge bg-surface px-3 focus-within:border-accent">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <span className="sr-only">{t('Search members')}</span>
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search members')} className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
      </label>
      <div role="list" aria-label={t('Members who can join {{channel}}', { channel: channel.name })} className="mt-3 max-h-[320px] min-h-[174px] overflow-y-auto">
        {loading && people.length === 0 && !error && <Bones label={t('Loading members')}><BoneRows picture={36} row="min-h-[58px] items-center gap-3 py-2" /></Bones>}
        {people.map((m) => {
          const on = isOnline(m)
          const state = invited[m.id]
          return (
            <div key={m.id} role="listitem" className="flex items-center gap-3 py-2">
              <Avatar id={m.id} name={m.name} image={m.image} size={36} online={on} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{m.name}</span>
                <span className="block truncate text-[13px] text-muted">{on ? t('Online') : t('Offline')} · {m.isOwner ? masterTitle : m.role?.name ?? t('Member')}</span>
              </span>
              {state === 'sent'
                ? <span role="status" className="flex items-center gap-1.5 text-sm font-semibold text-ok">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>{t('Invited')}
                  </span>
                : <button onClick={() => void invite(m.id)} disabled={state === 'sending'} aria-label={t('Invite {{name}} to {{channel}}', { name: m.name, channel: channel.name })}
                    className="h-9 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-60">{t('Invite')}</button>}
            </div>
          )
        })}
        {!loading && people.length === 0 && (
          <p role="status" className="py-6 text-center text-sm text-muted">
            {q ? t('Nobody who can join {{channel}} matches “{{query}}”.', { channel: channel.name, query: query.trim() })
              : small === false ? t('Nobody who can join {{channel}} is online. Search for someone by name.', { channel: channel.name })
              : t('Everyone who can join {{channel}} is already here.', { channel: channel.name })}
          </p>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <p className="mt-3 text-[13px] text-muted">{t('Only people who can join {{channel}} are listed. Offline people get the message for later.', { channel: channel.name })}</p>
      <div className="mt-5 flex justify-end"><button className={primaryButton} onClick={onClose}>{t('Done')}</button></div>
    </Modal>
  )
}
