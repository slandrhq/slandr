import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, Permissions, hasPermission } from '@slandr/shared'
import { api, inBackground } from '../lib/api'
import { useTitle } from '../lib/title'
import type { BotCard, Role } from '../lib/types'
import { useServerStore } from '../stores/serverStore'
import { Avatar } from '../components/ui/Avatar'
import { BotTag } from '../components/ui/BotTag'
import { Scrim, primaryButton, secondaryButton } from '../components/ui/Modal'
import { AddBotDialog } from './serverSettings/Bots'
import { HomePage } from './Home'

/**
 * /bots/:botId (0.8.0): a bot's add link, over Home. Its card, and the
 * servers you run (Manage server) to add it to; adding opens the same
 * dialog as Server settings → Bots, with the roles to start it with.
 */
export default function AddBotPage() {
  const { t } = useTranslation()
  const { botId = '' } = useParams()
  const navigate = useNavigate()
  const [bot, setBot] = useState<BotCard | null | 'gone'>(null)
  const servers = useServerStore((s) => s.servers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const access = useServerStore((s) => s.access)
  const loadAccess = useServerStore((s) => s.loadAccess)
  const [adding, setAdding] = useState<{ id: string; name: string; roles: Role[] } | null>(null)
  const [added, setAdded] = useState<string[]>([])
  useTitle(bot && bot !== 'gone' ? t('Add {{name}}', { name: bot.name }) : t('Add a bot'))

  useEffect(() => {
    api.get<{ bot: BotCard }>(`/api/bots/${encodeURIComponent(botId)}`).then((r) => setBot(r.bot)).catch(() => setBot('gone'))
  }, [botId])
  useEffect(() => { if (!serversLoaded) inBackground(loadServers()) }, [serversLoaded, loadServers])
  useEffect(() => { for (const s of servers) if (!access[s.id]) inBackground(loadAccess(s.id)) }, [servers, access, loadAccess])

  const close = () => navigate('/home', { replace: true })
  // The dialog itself takes the keyboard as it opens, its name read first (0.9.18, 5d): its first button was Add or Not
  // now depending on whether your servers had arrived by then
  const panel = useRef<HTMLDivElement>(null)
  const shown = !!bot
  useEffect(() => { if (shown && panel.current && !panel.current.contains(document.activeElement)) panel.current.focus({ preventScroll: true }) }, [shown])
  const manageable = servers.filter((s) => { const a = access[s.id]; return !!a && (a.isOwner || hasPermission(a.permissions, Permissions.MANAGE_SERVER)) })
  const inServers = new Set([...(bot && bot !== 'gone' ? bot.inServers.map((s) => s.id) : []), ...added])
  const open = async (serverId: string, name: string) => {
    const { roles } = await api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`)
    setAdding({ id: serverId, name, roles })
  }
  const rankIn = (serverId: string) => { const a = access[serverId]; return a?.isOwner ? Infinity : a?.rank ?? 0 }

  return (
    <>
      <HomePage />
      {bot && (
        <Scrim onClose={close} className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-scrim md:items-center md:p-4">
          <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="add-bot-title"
            className="w-full rounded-t-22 bg-panel px-6 pb-8 pt-7 shadow-lift-2 outline-none animate-dialog md:max-w-[480px] md:rounded-2xl">
            <div aria-hidden="true" className="mx-auto -mt-5 mb-4 h-1 w-10 rounded-full bg-track md:hidden" />
            {bot === 'gone' ? (
              <div className="flex flex-col items-center text-center">
                <h2 id="add-bot-title" className="font-display text-[26px] font-semibold tracking-tight">{t("This bot link doesn't work")}</h2>
                <p className="mt-2 text-[15px] text-ink-soft">{t('The bot may have been deleted. Ask whoever runs it for a new link.')}</p>
                <button className={`${secondaryButton} mt-6`} onClick={close}>{t('Go to {{page}}', { page: t(DASHBOARD) })}</button>
              </div>
            ) : (
              <>
                <div className="flex flex-col items-center text-center">
                  <Avatar id={bot.id} name={bot.name} image={bot.image} size={88} />
                  <h2 id="add-bot-title" className="mt-4 flex items-center gap-2.5 font-display text-[26px] font-semibold tracking-tight">{bot.name} <BotTag /></h2>
                  <p className="mt-2 text-[15px] leading-normal text-ink-soft">{bot.bio || t('No About yet.')}</p>
                  <p className="mt-3 text-[13px] text-muted">{bot.mine
                    ? t('Made by {{name}} · in {{count}} servers · yours', { name: bot.owner.name, count: bot.servers, defaultValue_one: 'Made by {{name}} · in {{count}} server · yours' })
                    : t('Made by {{name}} · in {{count}} servers', { name: bot.owner.name, count: bot.servers, defaultValue_one: 'Made by {{name}} · in {{count}} server' })}</p>
                </div>
                <h3 className="mb-1.5 mt-6 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Add it to')}</h3>
                {!bot.addable ? (
                  <p className="text-sm text-muted">{t('Only whoever made {{name}} can add it to a server: it isn’t public.', { name: bot.name })}</p>
                ) : manageable.length === 0 ? (
                  <p className="text-sm text-muted">{t("Only someone with Manage server can add a bot, and you don't have it in any server.")}</p>
                ) : (
                  <ul className="divide-y divide-line" aria-label={t('Your servers')}>
                    {manageable.map((s) => (
                      <li key={s.id} className="flex items-center gap-3 py-2.5">
                        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{s.name}</span>
                        {inServers.has(s.id)
                          ? <Link to={`/servers/${s.id}/settings/bots`} className="text-[13px] font-semibold text-accent no-underline hover:underline">{added.includes(s.id) ? t('Added') : t('Already there')}</Link>
                          : <button onClick={() => void open(s.id, s.name)} className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{t('Add')}</button>}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-6 flex justify-center">
                  <button className={manageable.length && bot.addable ? secondaryButton : primaryButton} onClick={close}>{added.length ? t('Done') : t('Not now')}</button>
                </div>
              </>
            )}
          </div>
        </Scrim>
      )}
      {adding && bot && bot !== 'gone' && (
        <AddBotDialog serverId={adding.id} serverName={adding.name} roles={adding.roles} myRank={rankIn(adding.id)} onClose={() => setAdding(null)}
          preset={{ id: bot.id, name: bot.name, image: bot.image, bio: bot.bio, owner: bot.owner.name }}
          onAdded={() => { setAdded((ids) => [...ids, adding.id]); setAdding(null) }} />
      )}
    </>
  )
}
