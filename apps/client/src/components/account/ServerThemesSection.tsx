import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { DASHBOARD_WORD } from '@slandr/shared'
import { authClient } from '../../lib/auth-client'
import { useAppearance } from '../../lib/appearance'
import { longDate } from '../../lib/clock'
import { loadServerThemes, ownThemeName, setOwnTheme, useServerThemes } from '../../lib/serverThemes'
import { useAuthStore } from '../../stores/authStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { newBadge } from '../admin/SearchSharing'
import { secondaryButton } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { ThemeDrawing, builtInLook, fileLook, useCardFonts } from './ThemeDrawing'
import { sectionHeading } from '../layout/SettingsPage'

/**
 * Appearance → Use servers' themes (0.9.18, part ten, board 18.75): on by default; off, every server is in your own
 * theme. Under it, the servers where you chose Use my theme here (a server's menu), each with Use theirs. Both are kept
 * on the account, in the desktop app too (asks 13), so every device shows the same.
 */
export function ServerThemesSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation()
  const appearance = useAppearance()
  const use = useAuthStore((s) => s.user?.useServerThemes ?? true)
  const updateUser = useAuthStore((s) => s.updateUser)
  const { loaded, servers: entries } = useServerThemes()
  const servers = useServerStore((s) => s.servers)
  useEffect(() => { void loadServerThemes() }, [])
  const kept = servers.filter((s) => entries[s.id]?.own).map((s) => ({ server: s, entry: entries[s.id]! }))
  useCardFonts(kept.map((k) => k.entry.wears?.file))
  const mine = ownThemeName(appearance)

  const toggle = async (on: boolean) => {
    updateUser({ useServerThemes: on })
    const res = await authClient.updateUser({ useServerThemes: on } as Parameters<typeof authClient.updateUser>[0])
    if (res.error) { updateUser({ useServerThemes: !on }); onError(t("That didn't save. Try again.")) }
  }
  return (
    <section className="mb-7 border-b border-line pb-7">
      <div className="flex items-start justify-between gap-5 col-2:max-w-[40rem]">
        <div className="min-w-0">
          <h2 id="server-themes-label" className={`${sectionHeading} flex items-center`}>{t('Use servers’ themes')}{newBadge}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            {use ? t('Some servers have a theme of their own. While you’re in one, you see it: its channels, chat and calls. Your {{page}}, messages and settings stay yours.', { page: t(DASHBOARD_WORD) })
              : t('Off: every server looks like your own {{theme}}, whatever theme it wears. Turn it back on and the list below is as it was.', { theme: mine })}
          </p>
        </div>
        <Switch labelledBy="server-themes-label" on={use} onChange={(on) => void toggle(on)} />
      </div>
      {loaded && kept.length > 0 && (
        <div className={`mt-4 col-2:max-w-[40rem] ${use ? '' : 'opacity-60'}`}>
          <div className="flex items-baseline justify-between border-b border-line pb-2">
            <h3 className="text-[15px] font-semibold">{t('In your own theme')}</h3>
            <span className="text-[13px] text-muted">{t('{{count}} servers', { count: kept.length, defaultValue_one: '{{count}} server' })}</span>
          </div>
          <ul className="divide-y divide-line">
            {kept.map(({ server, entry }) => {
              const wears = entry.wears
              return (
                <li key={server.id} aria-label={server.name} className="flex flex-wrap items-center gap-3 py-3">
                  <ServerTile server={server} current={false} size={36} />
                  <div className="min-w-0 flex-1 basis-[200px]">
                    <div className="truncate text-[15px] font-semibold">{server.name}</div>
                    <p className="text-[13px] leading-snug text-muted">
                      {wears ? t('Wears {{theme}}.', { theme: wears.name }) : t('Wears no theme of its own now.')} {t('You chose your own there on {{date}}.', { date: longDate(entry.own!) })}
                    </p>
                  </div>
                  {wears && <ThemeDrawing look={wears.file ? fileLook(wears.file, appearance.accent) : builtInLook(wears.base, appearance.accent)} h={36} className="w-16 shrink-0" />}
                  <button disabled={!use} onClick={() => void setOwnTheme(server.id, false).catch(() => onError(t("That didn't save. Try again.")))}
                    className={`${secondaryButton} !h-9 !px-3.5 !text-sm disabled:cursor-default disabled:opacity-60`}>{t('Use theirs')}</button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      <p className="mt-3 text-[13px] text-muted col-2:max-w-[40rem]">{kept.length ? t('A server’s menu has Use my theme here, which adds it to this list.') : t('A server’s menu has Use my theme here, which keeps that one server in yours.')}</p>
    </section>
  )
}
