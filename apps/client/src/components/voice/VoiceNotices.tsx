import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { say } from '../../lib/spoken'
import { useNavigate } from 'react-router-dom'
import type { VoiceInviteToast } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { Avatar } from '../ui/Avatar'
import { SpeakerIcon } from './icons'
import { useFullStage } from '../../lib/fullscreen'

const Close = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>

/**
 * Voice toasts, over any page: what a moderator did to you (3.12), that
 * what you did worked (3.11) or (0.10.0, a refused reaction) didn't, and invitations to others' calls with Join
 * and Not now (3.14). Phones get them across the top.
 */
export function VoiceNotices() {
  const { t } = useTranslation()
  const signedIn = useAuthStore((s) => !!s.user)
  const notices = useVoiceStore((s) => s.notices)
  const invites = useVoiceStore((s) => s.invites)
  // A call's picture in full screen is all the browser draws: the toasts are drawn inside it then
  const stage = useFullStage()
  // Said aloud as they come, through the app's one live region (lib/spoken.tsx); the toasts themselves are marked as not
  // live (aria-live="off"). An invitation is an alert of its own, as it was: it asks for an answer
  const said = useRef(new Set<number>())
  useEffect(() => {
    for (const n of notices) if (!said.current.has(n.id)) { said.current.add(n.id); say(n.body ? `${n.title}. ${n.body}` : n.title) }
  }, [notices])
  if (!signedIn || (!notices.length && !invites.length)) return null
  const done = notices.filter((n) => n.kind === 'done')
  const you = notices.filter((n) => n.kind === 'you')
  const toasts = (
    <>
      {done.length > 0 && (
        // Across the window, 16 px in from each side, so a sentence that takes several lines on a phone stays in its toast
        // (0.10.0 react-toast fix round 1: the list was half the window wide at most, the toast one line's height)
        <div data-leave className="pointer-events-none fixed inset-x-4 top-[104px] z-[60] flex flex-col items-center gap-2">
          {done.map((n) => (
            <div key={n.id} role="status" aria-live="off" className="flex min-h-11 max-w-[min(100%,560px)] items-center gap-2.5 rounded-[22px] bg-ink px-[18px] py-2.5 text-center text-sm font-medium leading-snug text-paper shadow-lift-1 animate-toast [--from:-1]">
              {/* (a refusal, 0.10.0 react-toast: a circled mark, not the tick of something done) */}
              {n.refused
                ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.01" /></svg>
                : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d="M5 12l5 5 9-10" /></svg>}
              {n.title}
            </div>
          ))}
        </div>
      )}
      <div data-leave className="fixed inset-x-2.5 top-2.5 z-[60] flex flex-col gap-2 md:inset-x-auto md:right-6 md:top-20 md:w-[360px]">
        {you.map((n) => (
          <div key={n.id} role="status" aria-live="off" className="flex gap-3 rounded-2xl border border-line bg-surface p-4 shadow-lift-1 animate-toast [--from:-1]">
            {n.by && <Avatar id={n.by.id} name={n.by.name} size={40} />}
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold">{n.title}</div>
              <div className="mt-0.5 text-[13px] leading-snug text-muted">{n.body}</div>
            </div>
            <button aria-label={t('Dismiss')} onClick={() => useVoiceStore.getState().dismissNotice(n.id)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover"><Close /></button>
          </div>
        ))}
        {invites.map((i) => <InviteToast key={i.messageId} invite={i} />)}
      </div>
    </>
  )
  return stage ? createPortal(toasts, stage) : toasts
}

function InviteToast({ invite }: { invite: VoiceInviteToast }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const here = useVoiceStore((s) => s.participants[invite.channelId]?.length)
  const { dismissInvite, join } = useVoiceStore.getState()
  const go = () => {
    dismissInvite(invite.messageId)
    navigate(`/channels/${invite.serverId}/${invite.channelId}`)
    void join(invite.serverId, invite.channelId)
  }
  return (
    <div role="alert" aria-label={t('Voice invitation')} className="rounded-18 border border-accent/30 bg-surface p-4 shadow-lift-1 animate-toast [--from:-1]">
      <div className="flex gap-3">
        <span className="relative shrink-0">
          <Avatar id={invite.from.id} name={invite.from.name} image={invite.from.image} size={44} />
          <span className="absolute -bottom-1 -right-1 flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-surface bg-accent text-on-accent"><SpeakerIcon size={12} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">{t('{{name}} invited you to voice', { name: invite.from.name })}</div>
          <div className="mt-0.5 truncate text-[13px] text-muted">
            {invite.channelName} · {invite.serverName}{here ? ` · ${t('{{count}} people here', { count: here, defaultValue_one: '{{count}} person here' })}` : ''}
          </div>
        </div>
        <button aria-label={t('Dismiss')} onClick={() => dismissInvite(invite.messageId)}
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover md:flex"><Close /></button>
      </div>
      <div className="mt-3.5 flex gap-2 md:pl-14">
        <button onClick={go} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-pill bg-accent px-[18px] text-sm font-semibold text-on-accent md:h-10 md:flex-none">
          <SpeakerIcon />{t('Join')}
        </button>
        <button onClick={() => dismissInvite(invite.messageId)} className="h-11 flex-1 rounded-pill border border-edge bg-surface px-4 text-sm font-semibold hover:bg-hover md:h-10 md:flex-none">{t('Not now')}</button>
      </div>
    </div>
  )
}
