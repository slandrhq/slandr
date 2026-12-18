import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneTiles, Bones } from '../ui/Bones'
import { Link } from 'react-router-dom'
import { Permissions, type ServerSound } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { useAuthStore } from '../../stores/authStore'
import { useCan, useChannelCan } from '../../stores/serverStore'
import { soundLength, useSoundStore } from '../../stores/soundStore'
import { useVoiceStore } from '../../stores/voiceStore'
import type { Channel } from '../../lib/types'
import { WarningIcon } from './icons'
import { EmptyState } from '../ui/EmptyState'

export const SoundboardIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="5" /><path d="M10 15.5V8.6l5-1.4v6.6" /><circle cx="8.6" cy="15.6" r="1.4" /><circle cx="13.6" cy="13.9" r="1.4" />
  </svg>
)

/** Whether the call's Soundboard button shows: the server has sounds, or you could add some. */
export function useSoundboard(serverId: string) {
  const sounds = useSoundStore((s) => s.byServer[serverId])
  const canManage = useCan(serverId, Permissions.MANAGE_EMOJI)
  // A call in a DM or a group (0.9.18) has no server, and no soundboard
  useEffect(() => { if (serverId) inBackground(useSoundStore.getState().load(serverId)) }, [serverId])
  return !!sounds?.length || canManage
}

/**
 * The soundboard in a call (0.9.11): the server's own sounds as buttons.
 * A press plays one for everyone in the call, one at a time; each person
 * hears it at their own soundboard volume, which is set here too.
 */
export function Soundboard({ serverId, serverName, channel, onStage, onClose }: {
  serverId: string; serverName: string; channel: Channel; onClose: () => void
  // On a stage, being on stage is what lets you speak (and so play): there's no Speak to check
  onStage?: boolean
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.id) ?? ''
  const sounds = useSoundStore((s) => s.byServer[serverId])
  const limit = useSoundStore((s) => s.limit[serverId] ?? 48)
  const canUse = useChannelCan(serverId, channel.id, Permissions.USE_SOUNDBOARD)
  const canSpeak = useChannelCan(serverId, channel.id, Permissions.SPEAK) || !!onStage
  const canManage = useCan(serverId, Permissions.MANAGE_EMOJI)
  const mutedByMod = useVoiceStore((s) => !!s.participants[channel.id]?.find((p) => p.userId === me)?.serverMuted)
  const now = useVoiceStore((s) => s.sound)
  const hear = useVoiceSettings((s) => s.soundboard)
  const volume = useVoiceSettings((s) => s.soundboardVolume)
  const setSettings = useVoiceSettings((s) => s.set)
  // Pressed while another plays: it goes when that one ends
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => { inBackground(useSoundStore.getState().load(serverId)) }, [serverId])
  useEffect(() => {
    box.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (box.current?.contains(target) || target?.closest('[data-soundboard-button]')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown) }
  }, [onClose])

  const send = async (soundId: string) => {
    setError('')
    try { await api.post(`/api/servers/${serverId}/channels/${channel.id}/voice/sound`, { soundId }) }
    catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t play.')) }
  }
  // The one waiting goes as the one playing ends.
  useEffect(() => {
    if (!next) return
    const wait = Math.max(0, (now?.until ?? 0) - Date.now()) + 60
    const timer = window.setTimeout(() => { setNext(null); void send(next) }, wait)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next, now?.until])
  const press = (s: ServerSound) => {
    if (now && now.until > Date.now()) { setError(''); setNext(next === s.id ? null : s.id); return }
    void send(s.id)
  }

  const why = !canUse
    ? <Trans t={t}>You can’t play sounds in {{ channel: channel.name }}: it takes <strong className="font-semibold">Use soundboard</strong>, which your roles don’t have here. You still hear what others play.</Trans>
    : !canSpeak
      ? <Trans t={t}>Sounds are for people who can speak in {{ channel: channel.name }}, and your roles don’t have <strong className="font-semibold">Speak</strong> here. You still hear what others play.</Trans>
      : mutedByMod ? t('A moderator muted you for everyone, and that covers your sounds too. You still hear what others play.') : null

  return (
    <div ref={box} role="dialog" aria-label={t('Soundboard')} tabIndex={-1}
      className="absolute bottom-[calc(100%+8px)] left-2 right-2 z-30 max-h-[min(70vh,560px)] overflow-y-auto rounded-3xl border border-line bg-surface p-4 text-left shadow-lift-1 outline-none md:left-1/2 md:right-auto md:w-[460px] md:-translate-x-1/2 md:rounded-2xl">
      <div className="flex items-baseline gap-3">
        <h2 className="min-w-0 flex-1 font-display text-[20px] font-semibold tracking-tight">{t('Soundboard')}</h2>
        {sounds && <span className="shrink-0 text-[13px] text-muted">{t('{{server}}’s sounds · {{sounds}} of {{limit}}', { server: serverName, sounds: sounds.length, limit })}</span>}
      </div>
      {!sounds ? <Bones label={t('Loading sounds')} className="mt-3"><BoneTiles grid="grid grid-cols-2 gap-2 md:grid-cols-3" tile="h-16 md:h-[58px]" /></Bones> : sounds.length === 0 ? (
        <EmptyState compact className="mt-3" title={t('{{server}} has no sounds yet', { server: serverName })}>{canManage && t('Add some in server settings, and they show here for everyone.')}</EmptyState>
      ) : why ? (
        <p role="status" className="mt-3 flex items-start gap-2.5 rounded-xl bg-selected px-3.5 py-3 text-sm leading-snug">
          <span className="mt-px flex shrink-0 text-muted"><WarningIcon /></span><span>{why}</span>
        </p>
      ) : (
        <>
          <ul aria-label={t('{{server}}’s sounds', { server: serverName })} className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3">
            {sounds.map((s) => {
              const on = now?.id === s.id
              const waiting = next === s.id
              return (
                <li key={s.id}>
                  <button type="button" onClick={() => press(s)} aria-label={on ? t('Play {{sound}}, {{length}}, playing', { sound: s.name, length: soundLength(s.durationMs) }) : waiting ? t('Play {{sound}}, {{length}}, next', { sound: s.name, length: soundLength(s.durationMs) }) : t('Play {{sound}}, {{length}}', { sound: s.name, length: soundLength(s.durationMs) })}
                    className={`flex h-16 w-full flex-col items-start justify-center rounded-xl border px-3 text-left md:h-[58px] ${
                      on ? 'border-accent bg-accent-soft text-accent-ink' : waiting ? 'border-accent/50 bg-surface' : 'border-line bg-panel hover:border-edge hover:bg-hover'}`}>
                    <span className="w-full truncate text-sm font-semibold">{s.name}</span>
                    <span className={`text-xs ${on ? '' : 'text-muted'}`}>{on ? t('Playing') : waiting ? t('Next', { context: 'state' }) : soundLength(s.durationMs)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <p className="mt-2.5 text-[13px] leading-snug text-muted">{t('Everyone in {{channel}} hears it, at their own soundboard volume. One at a time: a second press waits for the first to end.', { channel: channel.name })}</p>
        </>
      )}
      {error && <p role="alert" className="mt-2.5 text-sm text-danger">{error}</p>}
      <div className="mt-3 flex min-h-[52px] flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-line pt-3">
        {hear ? (
          <>
            <span className="min-w-0 flex-1 basis-52">
              <label htmlFor="soundboard-volume" className="block text-sm font-semibold">{t('Soundboard volume, for you')}</label>
              <input id="soundboard-volume" type="range" min={0} max={100} step={5} value={volume} aria-valuetext={`${volume}%`}
                onChange={(e) => setSettings({ soundboardVolume: Number(e.target.value) })} className="mt-1.5 block w-full accent-[rgb(var(--accent))]" />
            </span>
            <span className="w-10 shrink-0 text-right text-[13px] text-muted">{volume}%</span>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 basis-52 text-sm"><span className="block font-semibold">{t('The soundboard is off for you')}</span><span className="block text-[13px] text-muted">{t('You hear none of these, in any call.')}</span></span>
            <button type="button" onClick={() => setSettings({ soundboard: true })} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Turn on')}</button>
          </>
        )}
        {canManage && <Link to={`/servers/${serverId}/settings/emoji?tab=sounds`} className="flex h-9 shrink-0 items-center rounded-pill px-3 text-sm font-semibold text-accent hover:bg-hover">{t('Manage sounds')}</Link>}
      </div>
    </div>
  )
}
