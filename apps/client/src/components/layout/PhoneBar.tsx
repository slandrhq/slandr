import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import { useServerStore } from '../../stores/serverStore'
import { DemoTag } from '../ui/DemoTag'
import { HomeMark, HomeTip } from './AppShell'
import { AccountButton } from './ChannelSidebar'
import { FitText, barName } from '../ui/FitText'

/**
 * A phone's top bar over a channel, a call, a stage, pages and Events (3.1):
 * the mark, this server over the channel (the channel list opens from it),
 * the page's own buttons, and your account. The server's name shrinks
 * before it's cut (0.9.16): 20 px, 18, then the bar compacts (its buttons
 * 40 px wide, the avatar 28, the gaps closed, the channel line 12 px: the
 * compact: variant, read from the name's data-fit-compact), then 16, and
 * only then the ellipsis (FitText). Below 768 px only. A demo server's tag
 * (0.9.19) sits beside the name, outside the fitted text. Under it, on a
 * new account's first visits, the note about the logo (HomeTip), on phones only
 * like the bar.
 */
export function PhoneBar({ serverName, label, icon, sub, onOpenChannels, className = 'flex', children }: {
  serverName: string | undefined; label: string; icon?: ReactNode; sub: ReactNode; onOpenChannels: () => void; className?: string; children?: ReactNode
}) {
  // Every page it heads is under /channels/:serverId or /servers/:serverId
  const { t } = useTranslation()
  const { serverId } = useParams()
  const demo = useServerStore((s) => !!serverId && !!s.servers.find((x) => x.id === serverId)?.demoAt)
  return (
    <>
    <div className={`chat-head fit-bar ${className} h-16 shrink-0 items-center gap-1 px-1 cast-down-phone compact:gap-0 md:hidden`}>
      <HomeMark />
      <button onClick={onOpenChannels} aria-label={demo ? t('{{label}}. A demo server', { label }) : label} className="flex h-[52px] min-w-0 flex-1 flex-col justify-center rounded-xl px-2 text-left hover:bg-hover">
        <span className="flex min-w-0 items-center gap-1">
          <FitText text={serverName ?? ''} own steps={barName} className="font-display font-semibold leading-7 tracking-tight" />
          {demo && <DemoTag className="ml-1" />}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </span>
        <span className="fit-sub flex min-w-0 items-center gap-1 text-[13px] text-muted compact:text-[12px]">
          {icon && <span className="flex shrink-0">{icon}</span>}
          <span className="truncate">{sub}</span>
        </span>
      </button>
      {children}
      <AccountButton />
    </div>
    {!className.split(' ').includes('hidden') && <HomeTip phone className="flex md:hidden" />}
    </>
  )
}

/** A bar's round button (Search, Threads, Members): 44 px, and 40 wide when the bar is compact. */
export const barTool = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover compact:w-10'
