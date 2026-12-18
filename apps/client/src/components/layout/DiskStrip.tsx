import { useEffect } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router-dom'
import { InstancePermissions, hasInstanceAccess } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { inBackground } from '../../lib/api'
import { useHealthStore } from '../../stores/homeStore'
import { storageSize } from '../../lib/bytes'

/**
 * The disk's room, for whoever holds Manage storage: Instance health's answer carries it, asked for where the strip is
 * (Home asks for its card's too, but not while the card is pushed away), and asked again when the server says the room
 * changed (instance:health, hooks/useSocket.ts).
 */
function useDiskWatch() {
  const access = useAuthStore((s) => s.instance)
  const watches = hasInstanceAccess(access, InstancePermissions.MANAGE_STORAGE)
  useEffect(() => { if (watches) inBackground(useHealthStore.getState().load()) }, [watches])
}

const WARN = 'M12 3l9.5 17h-19zM12 10v4M12 17.5h.01'
const STOP = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M5.6 5.6l12.8 12.8'

/**
 * The disk running low (0.9.18, board 18.1): a strip across the top of Home and of every Instance admin page, for
 * whoever holds Manage storage (Instance health's disk row says when: GET /api/instance/health). Under the warning
 * it says how much is left and where uploads stop; under the floor it turns red and says uploads have stopped. It
 * leads to Storage, except on Storage itself. `long`: Instance admin's, which says why uploads stop where
 * there's room (from 768 px).
 */
export function DiskStrip({ long = false }: { long?: boolean }) {
  const { t } = useTranslation()
  useDiskWatch()
  const disk = useHealthStore((s) => s.rows?.find((r) => r.kind === 'disk'))
  const here = useLocation().pathname === '/admin/storage'
  if (!disk || disk.kind !== 'disk') return null
  const out = disk.level === 'full'
  const percent = Math.round(disk.free / Math.max(1, disk.total) * 100)
  return (
    <div role={out ? 'alert' : 'status'} className={`flex min-h-[52px] shrink-0 items-center gap-3.5 px-4 py-2 text-[14px] leading-snug md:px-6 ${out ? 'bg-danger-soft text-danger-ink' : 'bg-warn/15 text-ink'}`}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d={out ? STOP : WARN} /></svg>
      <span className="min-w-0 flex-1">
        {out
          ? <Trans t={t}><strong>Uploads are stopped: {{ free: storageSize(disk.free) }} free.</strong> Messages still send. What’s left is kept for the database.</Trans>
          // Instance admin's, with why: its own whole sentence, the reason in a span that shows from 768 px
          : long ? <Trans t={t}>This instance’s disk has <strong>{{ free: storageSize(disk.free) }} free ({{ percent }}%)</strong>. Below {{ floor: storageSize(disk.floorBytes) }}, uploads stop<span className="hidden md:inline"> so the database keeps room to run</span>.</Trans>
          : <Trans t={t}>This instance’s disk has <strong>{{ free: storageSize(disk.free) }} free ({{ percent }}%)</strong>. Below {{ floor: storageSize(disk.floorBytes) }}, uploads stop.</Trans>}
      </span>
      {!here && <Link to="/admin/storage" className="shrink-0 font-bold text-inherit underline">{t('Storage')}</Link>}
    </div>
  )
}
