import { notificationPrefs, onDevice, setDevicePref, useDevicePref } from '../../lib/devicePrefs'
import { OnThisComputer } from '../../components/account/OnThisComputer'
import { useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { DEFAULT_NOTIFICATION_LEVEL, tk, type NotificationLevel } from '@slandr/shared'
import { api, inBackground } from '../../lib/api'
import { authClient } from '../../lib/auth-client'
import { browserWasAsked, chime, desktopPermission } from '../../lib/notify'
import { dismissTip } from '../../lib/tips'
import { hasSound, soundSetOf } from '../../lib/soundSets'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { useAuthStore } from '../../stores/authStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { Switch } from '../../components/ui/Switch'
import { EmptyState } from '../../components/ui/EmptyState'
import { disablePush, enablePush, pushState, testPush, type PushState } from '../../lib/pwa'
import { ApiError } from '../../lib/api'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'

const SERVER_LEVELS: { id: NotificationLevel; label: string }[] = [
  { id: 'all', label: tk('All') },
  { id: 'mentions', label: tk('Mentions') },
  { id: 'nothing', label: tk('Nothing') },
]


/**
 * Push notifications on this device (0.7.1): mentions and messages with
 * Slandr closed, per the same settings. Each device turns them on for itself.
 */
function PushRow() {
  const { t } = useTranslation()
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => { pushState().then(setState, () => setState('off')) }, [])

  const toggle = async (on: boolean) => {
    setBusy(true)
    setNote('')
    try {
      if (on) setState(await enablePush())
      else { await disablePush({ always: true }); setState('off') }
    } catch {
      setNote(t("That didn't work. Try again."))
      setState(await pushState().catch(() => 'off' as const))
    } finally {
      setBusy(false)
    }
  }
  const test = async () => {
    setNote('')
    try {
      await testPush()
      setNote(t('Sent. It should arrive in a moment.'))
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : t("That didn't send. Try again."))
      if (e instanceof ApiError && e.status === 410) setState('off')
    }
  }

  return (
    <div className="flex items-center justify-between gap-6 py-5">
      <div>
        <h2 className="text-[15px] font-semibold">{t('Push notifications on this device')}</h2>
        <p className="mt-0.5 text-[13px] text-muted">{t("Even with Slandr closed, while you're not using it anywhere else. They say who and where, never the message.")}</p>
        {state === 'needs-install' && <p className="mt-1 text-[13px] text-muted">{t('On an iPhone or iPad, add Slandr to your Home Screen first, then turn this on there.')} <Link to="/settings/install" className="font-semibold text-accent">{t('How')}</Link></p>}
        {state === 'denied' && <p className="mt-1 text-[13px] text-danger">{t("This browser is blocking notifications for this site. Allow them in the browser's site settings, then turn this on.")}</p>}
        {state === 'unsupported' && <p className="mt-1 text-[13px] text-muted">{t("This browser can't receive push notifications.")}</p>}
        {state === 'on' && <p className="mt-1 text-[13px] text-muted"><button onClick={() => void test()} className="font-semibold text-accent">{t('Send a test')}</button></p>}
        {note && <p role="status" className="mt-1 text-[13px] text-muted">{note}</p>}
      </div>
      <Switch label={t('Push notifications on this device')} on={state === 'on'} disabled={busy || state === null || state === 'unsupported' || state === 'needs-install' || state === 'denied'} onChange={(on) => void toggle(on)} />
    </div>
  )
}

/** Notifications (5.6): desktop and sound for this account, and how much each server tells you. */
export function NotificationSettings() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const servers = useServerStore((s) => s.servers)
  const soundSet = soundSetOf(useVoiceSettings((s) => s.soundSet))
  const loadServers = useServerStore((s) => s.loadServers)
  const [levels, setLevels] = useState<Record<string, NotificationLevel> | null>(null)
  const [permission, setPermission] = useState(desktopPermission())
  const [error, setError] = useState('')

  useEffect(() => {
    inBackground(loadServers())
    api.get<{ levels: Record<string, NotificationLevel> }>('/api/users/me/notifications').then((r) => setLevels(r.levels)).catch(() => setError(i18n.t('Could not load your server settings.')))
  }, [loadServers])

  // The desktop app keeps these two on the computer (0.9.7); a browser, on the account.
  const stored = useDevicePref('notifications')
  const np = onDevice ? (stored ?? notificationPrefs(user)) : { desktop: !!user.notifyDesktop, sound: !!user.notifySound }
  const save = async (change: { notifyDesktop?: boolean; notifySound?: boolean }) => {
    if (onDevice) {
      await setDevicePref('notifications', { desktop: change.notifyDesktop ?? np.desktop, sound: change.notifySound ?? np.sound })
      return
    }
    const before = { notifyDesktop: user.notifyDesktop, notifySound: user.notifySound }
    // A choice made here: the note offering to turn them on has nothing left to ask.
    dismissTip('notifications')
    updateUser(change)
    setError('')
    const res = await authClient.updateUser(change as Parameters<typeof authClient.updateUser>[0])
    if (res.error) { updateUser(before); setError(t("That didn't save. Try again.")) }
  }

  // Turning desktop notifications on asks this browser first.
  const setDesktop = async (on: boolean) => {
    if (on && desktopPermission() === 'default') { browserWasAsked(); setPermission(await Notification.requestPermission()) }
    if (on && desktopPermission() !== 'granted') { setPermission(desktopPermission()); return }
    await save({ notifyDesktop: on })
  }

  const setLevel = async (serverId: string, level: NotificationLevel) => {
    const before = levels?.[serverId]
    setLevels((l) => ({ ...l, [serverId]: level }))
    try {
      await api.put(`/api/users/me/notifications/${serverId}`, { level })
    } catch {
      setLevels((l) => ({ ...l, [serverId]: before ?? DEFAULT_NOTIFICATION_LEVEL }))
      setError(t("That didn't save. Try again."))
    }
  }

  const desktopOn = np.desktop && permission === 'granted'
  return (
    <div className="flow-2">
      <PageHeader title={t('Notifications')} sub={t('When Slandr gets your attention, and for what. Desktop notifications and the sound start on, and each server starts at Mentions.')} />
      <OnThisComputer />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <section className="divide-y divide-line border-y border-line">
        {!onDevice && <PushRow />}
        <div className="flex items-center justify-between gap-6 py-5">
          <div>
            <h2 className="text-[15px] font-semibold">{t('Desktop notifications')}</h2>
            <p className="mt-0.5 text-[13px] text-muted">{t("Pop up outside the tab while Slandr is open, per each server's setting below.")}</p>
            {permission === 'denied' && <p className="mt-1 text-[13px] text-danger">{t("This browser is blocking notifications for this site. Allow them in the browser's site settings, then turn this on.")}</p>}
            {permission === 'unsupported' && <p className="mt-1 text-[13px] text-muted">{t("This browser can't show notifications.")}</p>}
            {np.desktop && permission === 'default' && <p className="mt-1 text-[13px] text-muted">{t('On for your account; this browser hasn’t allowed them yet. Turn this on and it asks.')}</p>}
          </div>
          <Switch label={t('Desktop notifications')} on={desktopOn} disabled={permission === 'unsupported'} onChange={(on) => void setDesktop(on)} />
        </div>
        <div className="flex items-center justify-between gap-6 py-5">
          <div>
            <h2 className="text-[15px] font-semibold">{t('Notification sound')}</h2>
            <p className="mt-0.5 text-[13px] text-muted">
              {hasSound('message', soundSet.id) ? t('A sound when someone mentions you, and a softer one for anything else you’re told about.') : t('A short chime when someone mentions you.')}{' '}
              <button onClick={chime} className="font-semibold text-accent">{t('Play it')}</button>
            </p>
            <p className="mt-0.5 text-[13px] text-muted"><Trans t={t}>Sound set: <Link to="/settings/voice" data-own="" className="font-semibold text-accent">{{ soundSet: soundSet.name }}</Link>, in Voice settings.</Trans></p>
          </div>
          <Switch label={t('Notification sound')} on={np.sound} onChange={(on) => void save({ notifySound: on })} />
        </div>
      </section>

      <section className="mt-10">
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Servers')}</h2>
        <p className="mb-4 text-sm text-muted">{t('All: every message. Mentions: only when someone mentions you. Nothing: no notifications (unread still shows).')}</p>
        {servers.length === 0 && <EmptyState compact title={t("You're not in any servers yet")} />}
        {/* Phones: a server's name has a line to itself, never cut, and its control sits under it at the row's width (0.9.13) */}
        <ul className="divide-y divide-line">
          {levels && servers.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2.5 pb-3.5 pt-3 md:py-3.5">
              <ServerTile server={s} current={false} size={36} />
              <span className="min-w-0 flex-1 break-words text-[15px] font-semibold md:truncate">{s.name}</span>
              <div role="group" aria-label={t('Notifications for {{server}}', { server: s.name })} className="flex w-full rounded-12 bg-selected p-[3px] md:w-auto">
                {SERVER_LEVELS.map((l) => (
                  <button key={l.id} aria-pressed={(levels[s.id] ?? DEFAULT_NOTIFICATION_LEVEL) === l.id} onClick={() => void setLevel(s.id, l.id)}
                    className={`h-11 flex-1 rounded-9 px-3.5 text-sm md:h-9 md:flex-none ${(levels[s.id] ?? DEFAULT_NOTIFICATION_LEVEL) === l.id ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>
                    {t(l.label)}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
