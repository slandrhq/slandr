import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useCallReport } from '../../lib/callDiagnostic'
import { useDesktop } from '../../lib/media'
import { useMenu } from '../layout/useMenu'
import { Sheet } from '../ui/Sheet'

const item = 'flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-left text-ink no-underline row-bar hover:bg-hover'

/** The call's menu's items: Voice settings, and Report a call problem (0.9.16). */
function CallItems({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const show = useCallReport((s) => s.show)
  return (
    <>
      <Link role="menuitem" to="/settings/voice" onClick={onDone} className={item}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
        <span className="text-[15px] font-medium">{t('Voice settings')}</span>
      </Link>
      <button type="button" role="menuitem" onClick={() => { onDone(); show() }} className={item}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12h3l2-5 4 10 2-5h2" /><path d="M18 4v7M18 4h3l-1 1.5L21 7h-3" /></svg>
        <span className="text-[15px] font-medium">{t('Report a call problem')}</span>
      </button>
    </>
  )
}

/**
 * The call's menu (0.9.16): a More button where the call is shown (the voice
 * bar, the call's page, a phone's call screen), opening Voice settings and
 * Report a call problem. A list beside the button on a computer (`up`: above
 * it, as at the foot of the channel column), a sheet on a phone.
 */
export function CallMenu({ up = false, className = '' }: { up?: boolean; className?: string }) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  return (
    <div ref={ref} className={`relative shrink-0 ${className}`}>
      <button type="button" aria-label={t('Call menu')} title={t('Call menu')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex h-11 w-11 items-center justify-center rounded-pill text-ink compact:w-10 md:h-10 md:w-10 ${open ? 'bg-selected' : 'hover:bg-hover'}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></svg>
      </button>
      {open && (desktop
        ? (
          <div role="menu" aria-label={t('Call menu')}
            className={`absolute right-0 z-40 w-[248px] rounded-2xl border border-edge bg-surface p-2 shadow-lift-1 ${up ? 'bottom-full mb-1.5 animate-from-bottom' : 'top-full mt-1.5 animate-from-top'}`}>
            <CallItems onDone={() => setOpen(false)} />
          </div>
        )
        : <Sheet label={t('Call menu')} role="menu" onClose={() => setOpen(false)}><CallItems onDone={() => setOpen(false)} /></Sheet>)}
    </div>
  )
}

/**
 * For five minutes after a call in this channel ended (0.9.16): a line on the
 * channel's page, or in the notice that says why it ended, to report it.
 */
export function ReportAfterCall({ channelId, className = '' }: { channelId: string; className?: string }) {
  const { t } = useTranslation()
  const call = useCallReport((s) => s.call)
  const show = useCallReport((s) => s.show)
  if (!call || call.channelId !== channelId || !call.endedAt) return null
  return (
    <p className={`text-[13px] text-muted ${className}`}>
      <Trans t={t}>Something wrong with that call? <button type="button" onClick={show} className="inline-flex min-h-11 items-center font-semibold text-accent md:min-h-0">Report a call problem</button></Trans>
    </p>
  )
}
