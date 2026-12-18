import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD } from '@slandr/shared'
import { inBackground } from '../lib/api'
import { useServerStore } from '../stores/serverStore'
import { AppShell } from '../components/layout/AppShell'
import { PhoneHeader } from '../components/layout/PhoneSettings'
import { BackChevron } from '../components/ui/BackChevron'

/**
 * A list of Home's at the reading width (0.9.13: Friends, Direct messages,
 * Mentions, Threads you follow), with a way back to Home: a phone's header,
 * the chevron on a computer, as Find a server and About have them.
 */
export function ListPage({ title, count, act, children }: { title: string; count?: string; act?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation()
  // A page opened by its address (not from Home) still needs your servers: a row's tile is drawn from them
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  useEffect(() => { if (!serversLoaded) inBackground(useServerStore.getState().loadServers()) }, [serversLoaded])
  return (
    <AppShell bare>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <PhoneHeader back={{ to: '/home', label: t('Back to {{page}}', { page: t(DASHBOARD) }) }} title={title} right={act} />
        <div className="mx-auto max-w-[760px] px-4 pb-16 pt-4 md:px-8 md:pt-9">
          <Link to="/home" className="hidden h-10 items-center gap-1.5 text-sm font-medium text-ink no-underline md:inline-flex"><BackChevron />{t(DASHBOARD)}</Link>
          <div className="mb-5 hidden items-center gap-4 md:mt-2 md:flex">
            <div className="flex min-w-0 flex-1 items-baseline gap-3">
              <h1 className="min-w-0 truncate font-display text-[34px] font-semibold tracking-tight">{title}</h1>
              {count && <span className="shrink-0 text-lg font-medium text-muted">{count}</span>}
            </div>
            {act}
          </div>
          {children}
        </div>
      </main>
    </AppShell>
  )
}

/** One page's list: a card of rows, as Home's cards draw them. */
export const listCard = 'focus-inside overflow-hidden rounded-14 border border-line bg-surface [&>li>*]:border-t-0 [&>li+li>*]:border-t'
