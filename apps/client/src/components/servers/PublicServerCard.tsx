import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import { tourLength } from '@slandr/shared'
import type { PublicServerCard as Server } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { withDeviceMark } from '../../lib/deviceMark'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { ServerBand } from '../layout/ServerBand'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { DemoTag } from '../ui/DemoTag'
import { TourMark } from './TourPlayer'

/**
 * Joining a public server (0.9.10, taken out of Find a server in 0.9.19 for /about's list too): as an invite would,
 * then into it, at its landing channel. `busy` is the server being joined; `error` what refused it.
 */
export function useJoinPublicServer() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const loadServers = useServerStore((s) => s.loadServers)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const join = async (s: Server) => {
    setBusy(s.id)
    setError('')
    try {
      const joined = await api.post<{ serverId: string; channelId: string | null; alreadyMember: boolean }>(`/api/public-servers/${s.id}/join`, await withDeviceMark())
      inBackground(loadServers())
      navigate(joined.channelId ? `/channels/${joined.serverId}/${joined.channelId}` : `/channels/${joined.serverId}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not join.'))
      setBusy(null)
    }
  }
  return { join, busy, error, setError }
}

/**
 * A public server's card (Find a server's since 0.9.10; /about's list of them since 0.9.19): its band, its icon over
 * it, the name, the description, the members, and Join or (a member) Open. `inIt` says "You're in it" beside Open
 * (/about). A demo server's tag goes beside the name and a tour video's "Tour · m:ss" in the band's corner, opening its
 * page (0.9.19); `tag` and `mark` put other words there; `onReport` adds Report.
 */
export function PublicServerCard({ server: s, heading: Heading = 'h2', joining, onJoin, onReport, inIt = false, tag, mark }: {
  server: Server
  heading?: 'h2' | 'h3'
  joining: boolean
  onJoin: () => void
  onReport?: () => void
  inIt?: boolean
  tag?: ReactNode
  mark?: ReactNode
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // Home's cards' corner, rounded-14 (rounded-16 until 0.9.19 isn't one of the corners: it drew square). Open, Join and
  // Report are 44 px to the touch below 768 px, 36 above, as a card's action is
  return (
    <li className="flex flex-col overflow-hidden rounded-14 border border-line bg-surface">
      {/* Its banner, whole at 3 : 1, or its own colour (0.9.18) */}
      <div className="relative">
        <ServerBand server={s} kind="card" />
        {mark ? <span className="absolute bottom-2 right-2">{mark}</span> : s.tour && (
          <Link to={`/s/${s.slug ?? s.id}`} aria-label={t('A tour of {{server}}, {{length}}', { server: s.name, length: tourLength(s.tour.durationMs) })} className="absolute bottom-2 right-2 rounded-pill no-underline before:absolute before:-inset-y-[9px] before:inset-x-0 before:content-['']">
            <TourMark durationMs={s.tour.durationMs} />
          </Link>
        )}
      </div>
      <div className="flex flex-1 flex-col px-4 pb-4">
        {/* relative: drawn over the band, which is positioned for its corner mark */}
        <div className="relative -mt-6 w-fit rounded-[var(--corner-avatar,36%)] border-[3px] border-surface bg-surface"><ServerTile server={s} current={false} size={48} /></div>
        <div className="mt-2 flex min-w-0 items-center gap-1.5">
          <Heading className="min-w-0 truncate text-[17px] font-semibold">{s.name}</Heading>
          {tag ?? (s.demo && <DemoTag />)}
        </div>
        <p className="mt-1 flex-1 text-sm leading-relaxed text-ink-soft">{s.description || t('No description yet.')}</p>
        <div className="mt-3.5 flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[13px] text-muted">{s.memberCount !== null ? t('{{count, number}} members', { count: s.memberCount, defaultValue_one: '{{count, number}} member' }) : ''}</span>
          <span className="flex shrink-0 items-center gap-1">
            {onReport && <button type="button" onClick={onReport} className="h-11 rounded-pill px-2.5 md:h-9 text-[13px] font-semibold text-muted hover:bg-hover hover:text-ink">{t('Report')}</button>}
            {s.member && inIt && <span className="mr-1 inline-flex h-[22px] items-center rounded-pill bg-sidebar px-2 text-xs font-semibold text-muted">{t('You’re in it')}</span>}
            {s.member
              ? <button type="button" onClick={() => navigate(`/channels/${s.id}`)} className={`${secondaryButton} h-11 text-sm md:h-9`}>{t('Open')}</button>
              : <button type="button" onClick={onJoin} disabled={joining} className={`${primaryButton} h-11 text-sm md:h-9`}>{joining ? t('Joining…') : t('Join')}</button>}
          </span>
        </div>
      </div>
    </li>
  )
}
