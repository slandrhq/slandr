import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { VoiceInviteInfo } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { useServerStore } from '../../stores/serverStore'
import { useMembers } from '../../lib/people'
import { useVoiceStore } from '../../stores/voiceStore'
import { Avatar } from '../ui/Avatar'
import { SpeakerIcon } from './icons'
import { useVoiceState } from './VoiceSidebar'

const NOBODY: never[] = []

/**
 * A voice invitation in a direct message (3.13, 3.14): the call, who is
 * there, and Join; or that it's full, or has ended (for good, once the
 * call emptied).
 */
export function VoiceInviteCard({ invite, title }: { invite: VoiceInviteInfo; title: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const serverId = invite.serverId ?? ''
  const channelsLoaded = useServerStore((s) => !!s.channels[serverId])
  const mine = useServerStore((s) => s.servers.some((x) => x.id === serverId))
  useEffect(() => { if (serverId && mine && !channelsLoaded) inBackground(useServerStore.getState().loadChannels(serverId)) }, [serverId, mine, channelsLoaded])
  useVoiceState(serverId)
  const channel = useServerStore((s) => s.channels[serverId]?.find((c) => c.id === invite.channelId))
  const people = useVoiceStore((s) => (invite.channelId ? s.participants[invite.channelId] : undefined)) ?? NOBODY
  const members = useMembers(serverId, people.map((p) => p.userId))
  const inIt = useVoiceStore((s) => s.connection?.channelId === invite.channelId && s.connection?.status === 'connected')

  const gone = !invite.channelId || (channelsLoaded && !channel)
  const ended = !!invite.endedAt || gone
  const full = !ended && !!channel?.memberLimit && people.length >= channel.memberLimit
  const live = !ended && !full
  const name = invite.channelName ?? t('voice')
  const here = ended ? t('Nobody is in {{channel}} now', { channel: name }) : channel?.memberLimit ? t('{{present}} of {{total}} here', { present: people.length, total: channel.memberLimit })
    : t('{{count}} people here', { count: people.length, defaultValue_one: '{{count}} person here' })
  const join = () => {
    if (!invite.serverId || !invite.channelId) return
    navigate(`/channels/${invite.serverId}/${invite.channelId}`)
    if (!inIt) void useVoiceStore.getState().join(invite.serverId, invite.channelId)
  }

  return (
    <div className={`w-[380px] max-w-full rounded-[18px_18px_18px_4px] border px-[18px] py-4 ${live ? 'border-accent/30 bg-accent-soft/60' : 'border-line bg-panel'}`}>
      <div className="flex items-center gap-2.5">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${live ? 'bg-accent text-on-accent' : 'bg-selected text-muted'}`}><SpeakerIcon size={18} /></span>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold">{title}</div>
          <div className="truncate text-[13px] text-muted">{name}{invite.serverName && ` · ${invite.serverName}`}</div>
        </div>
      </div>
      {!gone && (
        <div className="mt-3.5 flex items-center gap-2.5">
          <span aria-hidden="true" className="flex pl-2">
            {people.slice(0, 5).map((p) => {
              const m = members.get(p.userId)
              return <span key={p.userId} className="-ml-2 rounded-avatar border-2 border-surface"><Avatar id={p.userId} name={m?.name} image={m?.image} size={24} /></span>
            })}
          </span>
          <span className="text-[13px] text-ink-soft">{here}</span>
        </div>
      )}
      {live && (inIt
        ? <p className="mt-3.5 text-[13px] font-semibold text-ok">{t("You're in this call.")}</p>
        : <button onClick={join} className="mt-3.5 inline-flex h-11 items-center gap-2 rounded-pill bg-accent px-[18px] text-sm font-semibold text-on-accent hover:bg-accent-dark md:h-10">
            <SpeakerIcon />{t('Join voice')}
          </button>)}
      {!live && (
        <p className="mt-3.5 text-[13px] text-muted">
          {gone ? t('That voice channel is gone.')
            : full ? (invite.channelName ? t('{{channel}} is full right now. You can join when someone leaves.', { channel: invite.channelName }) : t('Voice is full right now. You can join when someone leaves.'))
            : t('This invitation ended when everyone left {{channel}}.', { channel: name })}
        </p>
      )}
    </div>
  )
}
