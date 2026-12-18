import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../../lib/api'
import { useServerStore } from '../../stores/serverStore'

/**
 * Looking into a server as an instance Admin (6.3): says so, and how to
 * leave. In the Moderator view, anything you post is marked in red.
 */
export function AdminViewBanner({ serverId, serverName, mode }: { serverId: string; serverName: string; mode: 'view' | 'moderate' }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const exit = async () => {
    setBusy(true)
    await api.delete(`/api/instance/servers/${serverId}/view`).catch(() => {})
    navigate('/admin/servers', { replace: true })
    useServerStore.getState().removeServer(serverId)
  }
  return (
    <div role="status" className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-6 py-2.5 text-sm md:px-12 ${mode === 'moderate' ? 'border-danger-line bg-danger-soft text-danger-ink' : 'border-line bg-sidebar'}`}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /></svg>
      <p className="min-w-0 flex-1">
        <span className="font-semibold">{mode === 'moderate' ? t('Moderator view.') : t('Admin view.')}</span>{' '}
        {mode === 'moderate'
          ? t("You're moderating {{server}} from the Control panel. You are not a member of this server. What you post is marked in red as by an instance Admin.", { server: serverName })
          : t('You are viewing {{server}} from the Control panel. You are not a member of this server.', { server: serverName })}
      </p>
      <button onClick={() => void exit()} disabled={busy}
        className="h-9 shrink-0 rounded-pill border border-current px-3.5 text-[13px] font-semibold hover:bg-hover disabled:opacity-50">
        {t('Exit admin view')}
      </button>
    </div>
  )
}
