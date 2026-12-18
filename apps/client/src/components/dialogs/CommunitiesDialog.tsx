import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { DiscordCommunity } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { askDiscordForServers } from '../../lib/auth-client'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { ConfirmItsYouDialog } from '../account/Passkeys'
import { ServerTile } from '../layout/ServerSwitcher'
import { withDeviceMark } from '../../lib/deviceMark'
import { AgeQuestion } from '../channel/AgeGate'

/**
 * Your communities on this instance (0.9.10): the servers here that came
 * from Discord servers you're in, each with Join. Discord's list is asked
 * for now and compared, never kept. Without the scope yet, the first
 * press goes to Discord and comes back here.
 */
export function CommunitiesDialog({ hasGuilds, backTo, onClose }: { hasGuilds: boolean; backTo: string; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const named = useInstanceStore((s) => s.info?.name)
  const instanceName = named ?? t('this instance')
  const loadServers = useServerStore((s) => s.loadServers)
  const [found, setFound] = useState<{ communities: DiscordCommunity[]; elsewhere: number } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  // An 18+ server, to an account that hasn't said it's 18 or older (fix round 4): its question, then the join again
  const [ageFor, setAgeFor] = useState<DiscordCommunity | null>(null)
  const [asking, setAsking] = useState(false)
  // Asking Discord again connects it again (0.9.13): unless you just signed in, Confirm it's you first, then again
  const [confirming, setConfirming] = useState<{ twoFactor: boolean } | null>(null)

  useEffect(() => {
    if (!hasGuilds) return
    api.post<{ communities: DiscordCommunity[]; elsewhere: number }>('/api/users/me/discord-communities').then(setFound)
      .catch((err) => setError(err instanceof ApiError ? err.message : t('Discord couldn’t be asked just now. Try again in a moment.')))
  }, [hasGuilds]) // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async () => {
    setAsking(true)
    setError('')
    const failed = await askDiscordForServers(backTo)
    if (!failed) return
    setAsking(false)
    if (failed.code === 'INVALID_PASSWORD' || failed.code === 'CONFIRM_FIRST') {
      const me = await api.get<{ twoFactorEnabled: boolean }>('/api/users/me/sign-in').catch(() => null)
      setConfirming({ twoFactor: !!me?.twoFactorEnabled })
      return
    }
    setError(failed.message)
  }
  const join = async (c: DiscordCommunity) => {
    setBusy(c.id)
    setError('')
    try {
      const joined = await api.post<{ serverId: string; channelId: string | null }>(`/api/users/me/discord-communities/${c.id}/join`, await withDeviceMark())
      inBackground(loadServers())
      navigate(joined.channelId ? `/channels/${joined.serverId}/${joined.channelId}` : `/channels/${joined.serverId}`)
      onClose()
    } catch (err) {
      setBusy(null)
      if (err instanceof ApiError && err.body?.code === 'SAY_ADULT') { setAgeFor(c); return }
      setError(err instanceof ApiError ? err.message : t('Could not join.'))
    }
  }
  const joinable = found?.communities.filter((c) => !c.member) ?? []
  const joinAll = async () => { for (const c of joinable) await join(c) }

  if (!hasGuilds) {
    return (
      <Modal title={t('Find my communities from Discord')} onClose={onClose}>
        <p className="text-[15px] leading-relaxed text-ink-soft">{t('{{instance}} asks Discord for the list of servers you’re in, once, to see which of them moved here. The list is only compared; it isn’t kept.', { instance: named ?? t('This instance') })}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Not now')}</button>
          <button type="button" onClick={() => void ask()} disabled={asking} className={primaryButton}>{asking ? t('Going to Discord…') : t('Ask Discord')}</button>
        </div>
        {confirming && (
          <ConfirmItsYouDialog why={t('Asking Discord connects it to your account again, so it asks for your password.')} twoFactor={confirming.twoFactor}
            onClose={() => setConfirming(null)} onConfirmed={() => { setConfirming(null); void ask() }} />
        )}
      </Modal>
    )
  }
  if (ageFor) {
    return (
      <Modal title={t('Your communities on {{instance}}', { instance: instanceName })} onClose={onClose} width={560}>
        <div className="flex justify-center">
          <AgeQuestion server what={ageFor.name} prompt={t('{{server}} is marked 18 and over. Are you 18 or older?', { server: ageFor.name })}
            back={<button type="button" onClick={() => setAgeFor(null)} className={secondaryButton}>{t('Back')}</button>}
            onAnswered={(adult) => { const c = ageFor; if (adult) { setAgeFor(null); void join(c) } }} />
        </div>
      </Modal>
    )
  }
  return (
    <Modal title={t('Your communities on {{instance}}', { instance: instanceName })} onClose={onClose} width={560}>
      <p className="text-sm text-muted">{t('Servers here that moved from a Discord server you’re in.')}</p>
      {!found && !error && <p className="mt-4 text-sm text-muted">{t('Asking Discord…')}</p>}
      {found && found.communities.length === 0 && <p className="mt-4 rounded-12 bg-sidebar px-4 py-3 text-sm text-ink-soft">{found.elsewhere
        ? t('None of your Discord servers has moved to {{instance}} yet (you’re in {{count}} on Discord).', { instance: instanceName, count: found.elsewhere })
        : t('None of your Discord servers has moved to {{instance}}.', { instance: instanceName })}</p>}
      {found && found.communities.length > 0 && (
        <ul className="mt-3 divide-y divide-line">
          {found.communities.map((c) => (
            <li key={c.id} className="flex items-center gap-3.5 py-3">
              <ServerTile server={c} current={false} size={44} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold">{c.name}</div>
                <div className="truncate text-[13px] text-muted">{c.member ? t('You’re in it') : c.description || (c.public ? t('A public server') : t('You’re in it on Discord'))}</div>
              </div>
              {c.member
                ? <button type="button" onClick={() => { navigate(`/channels/${c.id}`); onClose() }} className={`${secondaryButton} h-9 text-sm`}>{t('Open')}</button>
                : <button type="button" onClick={() => void join(c)} disabled={busy !== null} className={`${primaryButton} h-9 text-sm`}>{busy === c.id ? t('Joining…') : t('Join')}</button>}
            </li>
          ))}
        </ul>
      )}
      {found && found.elsewhere > 0 && found.communities.length > 0 && <p className="mt-3 text-[13px] text-muted">{t('{{count}} of your Discord servers aren’t on {{instance}}.', { count: found.elsewhere, instance: instanceName, defaultValue_one: '{{count}} of your Discord servers isn’t on {{instance}}.' })}</p>}
      <p className="mt-2 text-[13px] text-muted">{t('Discord’s list was used only to compare and is gone now.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Done')}</button>
        {joinable.length > 1 && <button type="button" onClick={() => void joinAll()} disabled={busy !== null} className={primaryButton}>{t('Join all')}</button>}
      </div>
    </Modal>
  )
}
