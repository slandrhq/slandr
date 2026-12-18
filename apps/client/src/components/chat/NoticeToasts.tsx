import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { tk } from '@slandr/shared'
import { say } from '../../lib/spoken'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../../stores/authStore'
import { useSafetyStore } from '../../stores/safetyStore'
import { acceptNotifyOffer, declineNotifyOffer, useNotifyOffer } from '../../lib/notify'
import { useThemeGone } from '../../lib/appearance'
import { useInstanceStore } from '../../stores/instanceStore'
import { useCallNotices, useFullStage } from '../../lib/fullscreen'

// Marked with tk() (0.9.20): what draws a title translates it, t(noticeTitle(kind))
const noticeTitle = (kind: string) => kind === 'settings-locked' ? tk('From the instance') : kind === 'webhook-off' ? tk('A webhook was turned off') : kind === 'archive-ready' ? tk('Server archive') : kind === 'discord-import' ? tk('Discord import finished') : kind === 'public-server' ? tk('Public servers') : kind === 'event' ? tk('Starting now') : kind === 'held' ? tk('A message of yours wasn’t posted') : kind === 'raid' ? tk('A burst of joins') : kind === 'mail-server' ? tk('Mail server') : kind === 'sign-in' ? tk('Signing in') : kind === 'video' ? tk('A video of yours') : kind === 'report-reviewed' ? tk('Your report was reviewed')
  // A kind newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20): its words say the rest
  : tk('A notice')

/**
 * Things to tell you once (3.50): "Your report was reviewed". Live over the
 * socket, and whatever came while you were away when you sign in. Also the
 * one-line note that asks this browser to show notifications, the first time
 * something would have notified (lib/notify.ts).
 */
export function NoticeToasts() {
  const { t } = useTranslation()
  const userId = useAuthStore((s) => s.user?.id)
  const notices = useSafetyStore((s) => s.notices)
  const load = useSafetyStore((s) => s.loadNotices)
  const dismiss = useSafetyStore((s) => s.dismissNotice)
  const more = useSafetyStore((s) => s.noticesMore)
  const clearAll = useSafetyStore((s) => s.clearNotices)
  useEffect(() => { if (userId) void load() }, [userId, load])
  const offer = useNotifyOffer((s) => s.offer)
  // The desktop app: the theme kept for this instance isn't offered here any more (lib/appearance.ts).
  const themeGone = useThemeGone((s) => s.name)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // A call's picture in full screen is all the browser draws: the toasts are drawn inside it then
  const stage = useFullStage()
  // …and on a call's own page they are drawn in the call, in the place it keeps for them under its header (lib/fullscreen)
  const call = useCallNotices()
  // …where they sit at the top, so they come down from there, as the call's own notices do
  const from = stage || call ? ' [--from:-1]' : ''
  // Said aloud as they come, through the app's one live region (lib/spoken.tsx): a toast arrives with its words already in
  // it, which not every screen reader speaks, so the toasts themselves are marked as not live (aria-live="off")
  const said = useRef(new Set<string | number>())
  useEffect(() => {
    for (const n of notices) if (!said.current.has(n.id)) { said.current.add(n.id); say(i18n.t('{{title}}: {{text}}', { title: i18n.t(noticeTitle(n.kind)), text: n.text })) }
  }, [notices])
  useEffect(() => { if (themeGone) say(i18n.t('{{theme}} is no longer offered on {{instance}}. Your own look is back on here.', { theme: themeGone, instance: instanceName })) }, [themeGone, instanceName])
  if (!userId || (notices.length === 0 && !offer && !themeGone)) return null
  // Clear all (0.9.14), once two or more wait, those not shown counted: every notice but a held message's, whose words
  // are kept until its own × (so then it says "Clear the rest"). Never the notifications offer or the theme line.
  const waiting = notices.length + more
  const keepsHeld = notices.some((n) => n.kind === 'held')
  const clearable = more > 0 || notices.some((n) => n.kind !== 'held')
  const toasts = (
    // Above the bottom row on every size: the message box's buttons sit in that corner.
    // In a call they are in its own flow, where they cover none of its controls: at the top, in the middle, under whatever the call itself
    // has to tell you. On its page the room gives them their height, and they are flat, as the call's own alerts are there; in its full
    // screen they lie over the picture's top
    <div data-leave className={`pointer-events-none flex flex-col gap-2 ${stage ? 'order-last w-[min(380px,calc(100%-2rem))] shrink-0'
      : call ? 'w-[min(380px,100%)] shrink-0 pb-1 pt-3 [&>*]:shadow-none'
      : 'fixed bottom-24 right-4 z-[60] w-[min(380px,calc(100vw-2rem))] md:bottom-36'}`}>
      {themeGone && (
        <div role="status" aria-live="off" className={`pointer-events-auto flex gap-3 rounded-14 border border-edge bg-surface p-4 shadow-lift-1 animate-toast${from}`}>
          <p className="min-w-0 flex-1 text-sm leading-normal"><strong className="block">{t('{{theme}} is no longer offered on {{instance}}', { theme: themeGone, instance: instanceName })}</strong><span className="text-ink-soft">{t('Your own look is back on here.')}</span></p>
          <button type="button" aria-label={t('Dismiss')} onClick={() => useThemeGone.setState({ name: null })} className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      )}
      {offer && (
        <div role="alertdialog" aria-label={t('Show notifications?')} className={`pointer-events-auto rounded-14 border border-edge bg-surface p-4 shadow-lift-1 animate-toast${from}`}>
          <p className="text-sm leading-normal"><strong className="block">{offer}</strong><span className="text-ink-soft">{t('Show notifications like this on this computer?')}</span></p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => void acceptNotifyOffer()} className="h-11 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent md:h-10">{t('Show notifications')}</button>
            <button type="button" onClick={declineNotifyOffer} className="h-11 rounded-pill border border-edge bg-surface px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Not now')}</button>
          </div>
        </div>
      )}
      {waiting >= 2 && clearable && (
        <div className={`pointer-events-auto flex items-center gap-3 rounded-14 border border-edge bg-surface py-2 pl-4 pr-2 shadow-lift-1 animate-toast${from}`}>
          <p className="min-w-0 flex-1 text-sm leading-normal"><strong>{t('{{count}} notices', { count: waiting })}</strong>{waiting > 3 && <span className="text-ink-soft"> · {t('the newest 3 shown')}</span>}</p>
          <button type="button" onClick={() => { clearAll(); say(t('Notices cleared.')) }}
            className="h-11 shrink-0 rounded-pill border border-edge bg-surface px-4 text-sm font-semibold hover:bg-hover md:h-8 md:px-3 md:text-[13px]">{keepsHeld ? t('Clear the rest') : t('Clear all')}</button>
        </div>
      )}
      {notices.slice(-3).map((n) => (
        <div key={n.id} role="status" aria-live="off" className={`pointer-events-auto flex gap-3 rounded-14 border border-edge bg-surface p-4 shadow-lift-1 animate-toast${from}`}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-accent-soft text-accent" aria-hidden="true">
            {n.kind === 'settings-locked'
              ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
              : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>}
          </span>
          <div className="min-w-0 flex-1 text-sm leading-normal">
            <strong className="block">{t(noticeTitle(n.kind))}</strong>
            <span className="text-ink-soft">{n.text}</span>
            {n.held && (
              <>
                {n.held.note && <span className="mt-1 block text-ink-soft">{t('Their note: “{{note}}”', { note: n.held.note })}</span>}
                <span className="mt-2 block max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-panel px-3 py-2">{n.held.content}</span>
                <button type="button" onClick={() => void navigator.clipboard?.writeText(n.held!.content).catch(() => undefined)}
                  className="mt-2 inline-flex h-9 items-center rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover">{t('Copy the text')}</button>
              </>
            )}
          </div>
          <button type="button" aria-label={t('Dismiss')} onClick={() => dismiss(n.id)} className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      ))}
    </div>
  )
  const host = stage ?? call
  return host ? createPortal(toasts, host) : toasts
}
