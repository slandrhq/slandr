import { useEffect, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { DASHBOARD } from '@slandr/shared'
import { ServerSwitcher } from './ServerSwitcher'
import { PageBoundary } from '../ui/ErrorBoundary'
import { useWayBack } from './ServerRail'
import { TransferNotices } from './TransferNotices'
import { inBackground } from '../../lib/api'
import { useServerStore } from '../../stores/serverStore'
import { InstanceLockup, Mark } from '../brand/Logo'
import { InstanceMenu } from './InstanceMenu'
import { VersionStrip } from './VersionStrip'
import { PagesStrip } from './PagesStrip'
import { DiskStrip } from './DiskStrip'
import { desktop } from '../../lib/desktop'
import { useAnyDmUnread, useDmStore } from '../../stores/dmStore'
import { useNotifyStore } from '../../stores/notifyStore'
import { SetStatusDialog } from '../people/CustomStatus'
import { useTip } from '../../lib/tips'
import { useTouch } from '../../lib/media'
import { SkipLinks } from './Arrive'
import { usePage } from '../../lib/pageMotion'

/** The mark, leading to the dashboard (Home in the code), with a dot for unread direct messages (phone headers). */
export function HomeMark() {
  const { t } = useTranslation()
  const dmUnread = useAnyDmUnread()
  return (
    <span className="relative shrink-0">
      <Link to="/home" aria-label={dmUnread ? t('{{page}}, unread direct messages', { page: t(DASHBOARD) }) : t(DASHBOARD)} className="relative flex h-11 w-11 items-center justify-center rounded-xl no-underline hover:bg-hover">
        <Mark size={32} />
        {dmUnread && <span className="absolute right-0.5 top-1 h-2.5 w-2.5 rounded-full border-2 border-paper bg-accent" aria-hidden="true" />}
      </Link>
    </span>
  )
}

/**
 * Finding Home (2.11, 2.15): early testers didn't know Home was there. On
 * someone's first visits, wherever they land, a note about the logo until
 * they dismiss it or go Home; the account remembers it on every device.
 * Since 0103-first-hour-2 a strip in the page's flow, under the bar that
 * holds the logo, with a notch toward it: hung from the logo, it covered the
 * channel's title and the top of its list. The page moves down while it
 * shows. Each bar draws its own only where that bar shows (`className`: the
 * app's header, or a phone's bar), so one note is read at any width.
 */
export function HomeTip({ phone, className }: { phone?: boolean; className: string }) {
  const { t } = useTranslation()
  const { show, dismiss } = useTip('home')
  const { pathname } = useLocation()
  const touch = useTouch()
  if (!show || pathname === '/home') return null
  return (
    <div className={`${className} relative shrink-0 flex-col`}>
      {/* The notch, under the logo's middle (a phone's bar's mark, or the header's lockup from sm up), over the bar's shadow */}
      <span aria-hidden="true" className={`relative z-[31] h-2 w-0 border-x-8 border-b-8 border-x-transparent border-b-accent-soft ${phone ? 'ml-[18px]' : 'ml-[21px] sm:ml-[32px]'}`} />
      <div role="note" className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-accent-soft py-2.5 text-[15px] leading-normal text-ink ${phone ? 'px-3' : 'px-3 sm:px-6'}`}>
        {/* Tap or Click: two whole sentences, so each language words its own */}
        <span className="min-w-0 flex-[1_1_18rem]">
          {touch
            ? <Trans t={t}><strong>{{ page: t(DASHBOARD) }}:</strong> your messages, friends and servers. Tap the logo to get there from anywhere.</Trans>
            : <Trans t={t}><strong>{{ page: t(DASHBOARD) }}:</strong> your messages, friends and servers. Click the logo to get there from anywhere.</Trans>}
        </span>
        <button onClick={dismiss} className="ml-auto h-9 shrink-0 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:opacity-90">{t('Got it')}</button>
      </div>
    </div>
  )
}

/**
 * Page frame: header with the logo and server switcher, then columns.
 * `bare`: on phones the page draws its own header instead. `home`: Home's
 * rail is the server switcher there, and the logo, which leads Home from
 * everywhere else, leads back to the server you were last in.
 * `drawerSwipe`: a server's page with the channel drawer, which a drag opens on a phone.
 */
export function AppShell({ serverId, bare, home, drawerSwipe, children }: { serverId?: string; bare?: boolean; home?: boolean; drawerSwipe?: boolean; children: ReactNode }) {
  const { t } = useTranslation()
  const wayBack = useWayBack()
  const back = home ? wayBack : null
  // What arrives is under the header, which holds still; on Home the rail does too (0.9.13)
  const page = usePage(home ? 'beside' : undefined)
  // Whether you may create servers decides what the menus offer.
  const loadOwnership = useServerStore((s) => s.loadOwnership)
  const known = useServerStore((s) => s.ownership !== null)
  // Unread direct messages show on the way Home.
  const dmUnread = useAnyDmUnread()
  const dmsLoaded = useDmStore((s) => s.conversations !== null)
  useEffect(() => { if (!dmsLoaded) inBackground(useDmStore.getState().load()) }, [dmsLoaded])
  // Muting and levels (0.7.5) dim the lists.
  const notifyLoaded = useNotifyStore((s) => s.loaded)
  useEffect(() => { if (!notifyLoaded) inBackground(useNotifyStore.getState().load()) }, [notifyLoaded])
  useEffect(() => { if (!known) inBackground(loadOwnership()) }, [known, loadOwnership])
  return (
    <div className="flex h-screen flex-col overflow-clip">
      <SkipLinks />
      <header className={`cast-down relative z-30 h-16 shrink-0 items-center gap-3 bg-paper px-3 sm:gap-5 sm:px-6 ${bare ? 'hidden md:flex' : 'flex'}`}>
        {/* The logo leads Home: it looks like it on hover and focus, with a tooltip (2.11). From sm up the address
            hangs under the wordmark, below the lockup's box: 12 px more room at the foot (taken back by the margin, so
            the bar and the lockup stay where they were) lets the highlight cover it, the tails of its letters too. */}
        <span className="relative">
          <Link to={back?.to ?? '/home'} aria-label={back ? t('Back to {{server}}', { server: back.name }) : dmUnread ? t('{{page}}, unread direct messages', { page: t(DASHBOARD) }) : t(DASHBOARD)}
            className="group relative -mx-2 flex items-end gap-2.5 rounded-xl px-2 py-1.5 no-underline hover:bg-hover focus-visible:bg-hover sm:-mb-1.5 sm:pb-3">
            <span className="hidden sm:block">{desktop ? <InstanceLockup menu /> : <InstanceLockup />}</span>
            <span className="sm:hidden"><Mark size={34} /></span>
            {dmUnread && <span className="absolute left-9 top-1 h-2.5 w-2.5 rounded-full border-2 border-paper bg-accent sm:left-[34px] sm:top-1.5" aria-hidden="true" />}
            <span role="tooltip" className="pointer-events-none absolute left-6 top-full z-40 mt-2 hidden whitespace-nowrap rounded-lg bg-ink px-3 py-1.5 text-[13px] font-semibold text-paper group-hover:block group-focus-visible:block">{back ? t('Back to {{server}}', { server: back.name }) : t(DASHBOARD)}</span>
          </Link>
          {desktop && <InstanceMenu />}
        </span>
        <div className="flex-1" />
        {!home && <ServerSwitcher serverId={serverId} />}
      </header>
      {/* Where the Dashboard is (a new account's first visits), under the header wherever the header shows */}
      <HomeTip className={bare ? 'hidden md:flex' : 'flex'} />
      <VersionStrip />
      {/* An instance with pages of its own, asked once (0.10.0 P1) */}
      <PagesStrip />
      {/* The disk running low (0.9.18): on Home, for whoever holds Manage storage */}
      {home && <DiskStrip />}
      <TransferNotices />
      <SetStatusDialog />
      <div ref={page.ref} data-drawer-swipe={drawerSwipe ? '' : undefined} className={`flex min-h-0 flex-1 ${page.className}`} style={page.style}><PageBoundary>{children}</PageBoundary></div>
    </div>
  )
}
