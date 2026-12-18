import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import type { BotCard, Role, ServerBot } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { usePeopleStore } from '../../stores/peopleStore'
import { Avatar } from '../../components/ui/Avatar'
import { BotTag } from '../../components/ui/BotTag'
import { Checkbox } from '../../components/ui/Checkbox'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { Bone, Bones, useSettle } from '../../components/ui/Bones'
import { PageHeader } from '../../components/layout/SettingsPage'
import { shortDateYear } from '../../lib/clock'

const date = shortDateYear

type Found = { id: string; name: string; image: string | null; bio: string | null; owner: string }

/** An add link (…/bots/<id>) or a bare id, if that's what was typed. */
function botIdIn(text: string) {
  const m = /\/bots\/([0-9a-f-]{36})\b/i.exec(text) ?? /^([0-9a-f-]{36})$/i.exec(text.trim())
  return m?.[1] ?? null
}

/**
 * Adding a bot (0.8.0): find it by name or paste its link, pick the roles
 * it starts with (only roles below your own), add.
 */
export function AddBotDialog({ serverId, serverName, roles, myRank, onAdded, onClose, preset }: {
  serverId: string
  serverName: string
  roles: Role[]
  myRank: number
  onAdded: () => void
  onClose: () => void
  // Opened from a bot's page: already chosen
  preset?: Found
}) {
  const { t } = useTranslation('admin')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Found[]>([])
  const [chosen, setChosen] = useState<Found | null>(preset ?? null)
  const [roleIds, setRoleIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const q = query.trim()
    if (!q) { setResults([]); return }
    const id = botIdIn(q)
    const timer = setTimeout(() => {
      if (id) {
        api.get<{ bot: BotCard }>(`/api/bots/${id}`)
          .then(({ bot }) => setResults([{ id: bot.id, name: bot.name, image: bot.image, bio: bot.bio, owner: bot.owner.name }]))
          .catch(() => setResults([]))
      } else {
        api.get<{ bots: Found[] }>(`/api/bots/search?q=${encodeURIComponent(q)}`).then((r) => setResults(r.bots)).catch(() => setResults([]))
      }
    }, 200)
    return () => clearTimeout(timer)
  }, [query])

  const giveable = roles.filter((r) => !r.isEveryone && r.position < myRank)
  const add = async () => {
    if (!chosen) return
    setBusy(true)
    setError('')
    try {
      await withConfirm(CONFIRM_WHY.addBot, () => api.post(`/api/servers/${serverId}/bots`, { botId: chosen.id, roleIds }))
      onAdded()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not add it.'))
      setBusy(false)
    }
  }

  return (
    <Modal title={t('Add a bot to {{server}}', { server: serverName })} onClose={onClose} width={520}>
      {!chosen ? (
        <>
          <label htmlFor="bot-search" className={labelClass}>{t('Its name, or its add link')}</label>
          <input id="bot-search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" placeholder={t('Helper, or https://…/bots/…')} className={inputClass} />
          <ul className="mt-3 max-h-[280px] overflow-y-auto" aria-label={t('Bots found')}>
            {results.map((b) => (
              <li key={b.id}>
                <button onClick={() => setChosen(b)} className="flex w-full items-center gap-3 rounded-10 px-2 py-2 text-left row-bar hover:bg-hover">
                  <Avatar id={b.id} name={b.name} image={b.image} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[15px] font-semibold">{b.name} <BotTag /></span>
                    <span className="block truncate text-[13px] text-muted">{b.bio ? t('{{about}} · made by {{name}}', { about: b.bio, name: b.owner }) : t('No About. · made by {{name}}', { name: b.owner })}</span>
                  </span>
                </button>
              </li>
            ))}
            {query.trim() && results.length === 0 && <li className="px-2 py-3 text-sm text-muted">{t('No bot by that name. Ask whoever runs it for its add link.')}</li>}
          </ul>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3 rounded-14 border border-line bg-surface p-3">
            <Avatar id={chosen.id} name={chosen.name} image={chosen.image} size={44} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[15px] font-semibold">{chosen.name} <BotTag /></div>
              <div className="truncate text-[13px] text-muted">{chosen.bio ? t('{{about}} · made by {{name}}', { about: chosen.bio, name: chosen.owner }) : t('No About. · made by {{name}}', { name: chosen.owner })}</div>
            </div>
            {!preset && <button onClick={() => setChosen(null)} className="text-[13px] font-semibold text-accent hover:underline">{t('Change')}</button>}
          </div>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            {t('It will see and do what its roles allow, like anyone else. Whoever made it answers for it; its About says what it does with what it reads.')}
          </p>
          <h3 className="mb-1.5 mt-4 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Roles to start with')}</h3>
          {giveable.length === 0 ? <p className="text-sm text-muted">{t('No roles below yours to give. It starts with @everyone; roles can be given later from Members.')}</p> : (
            <ul className="space-y-1">
              {giveable.map((r) => (
                <li key={r.id}>
                  <Checkbox id={`bot-role-${r.id}`} checked={roleIds.includes(r.id)} onChange={(on) => setRoleIds((ids) => (on ? [...ids, r.id] : ids.filter((id) => id !== r.id)))}>
                    <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: r.color ?? 'rgb(var(--track))' }} />{r.name}</span>
                  </Checkbox>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
            <button onClick={() => void add()} disabled={busy} className={primaryButton}>{t('Add {{name}}', { name: chosen.name })}</button>
          </div>
        </>
      )}
    </Modal>
  )
}

/** Server settings → Bots (0.8.0): the bots in the server, who made each, their roles; adding and removing them (Manage server). */
export function ServerBotsPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [bots, setBots] = useState<ServerBot[] | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<ServerBot | null>(null)
  const settling = useSettle(!!bots)
  const access = useServerStore((s) => s.access[serverId])
  const myRank = access?.isOwner ? Infinity : access?.rank ?? 0

  const load = useCallback(() => {
    api.get<{ bots: ServerBot[] }>(`/api/servers/${serverId}/bots`).then((r) => setBots(r.bots)).catch(() => setError(t('Could not load the bots.')))
    api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`).then((r) => setRoles(r.roles)).catch(() => undefined)
  }, [serverId, t])
  useEffect(load, [load])
  const byId = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles])

  const remove = async (bot: ServerBot) => {
    setError('')
    try {
      await api.delete(`/api/servers/${serverId}/bots/${bot.id}`)
      setRemoving(null)
      load()
      usePeopleStore.getState().invalidate(serverId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not remove it.'))
    }
  }

  return (
    <>
      <PageHeader title={t('Bots')} count={bots ? bots.length : error ? null : undefined} noun={(count) => t('{{count, number}} bots', { count, defaultValue_one: '{{count, number}} bot' })} sub={t('Programs that take part in {{server}}. A bot sees and does what its roles allow, so give it only what it needs; roles and channel permissions work for it like for anyone. Whoever made it answers for it.', { server: serverName })} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      <div className="mb-6">
        <button onClick={() => setAdding(true)} className={primaryButton}>{t('Add a bot')}</button>
      </div>
      {bots && bots.length === 0 && <EmptyState title={t('No bots here')}>{t('Add one by its name or its add link.')}</EmptyState>}
      {!bots && !error && (
        <Bones label={t('Loading bots')}>
          {[0, 1].map((i) => (
            <div key={i} className={`flex items-start gap-4 py-4 ${i ? 'border-t border-line' : ''}`}>
              <Bone className="h-11 w-11 shrink-0" style={{ borderRadius: '50%' }} />
              <div className="min-w-0 flex-1">
                <Bone className="my-1 h-3.5" style={{ width: i ? '22%' : '30%' }} />
                <Bone className="mt-2 h-3" style={{ width: i ? '64%' : '52%' }} />
                <Bone className="mt-2 h-3" style={{ width: '40%' }} />
                <Bone className="mt-3 h-7 w-24 rounded-pill" />
              </div>
              <Bone className="h-9 w-[86px] shrink-0 rounded-pill" />
            </div>
          ))}
        </Bones>
      )}
      <ul className={`divide-y divide-line${settling ? ' settle-rows' : ''}`}>
        {bots?.map((b) => (
          <li key={b.id} aria-label={b.name} className={`flex items-start gap-4 py-4 ${b.deactivated ? 'opacity-60' : ''}`}>
            <Avatar id={b.id} name={b.name} image={b.image} size={44} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold">{b.name}</span>
                <BotTag />
                {b.deactivated && <span className="rounded bg-track px-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-muted">{t('Deactivated')}</span>}
              </div>
              <p className="text-[13px] text-muted">{b.bio || t('No About.')}</p>
              <p className="mt-0.5 text-[13px] text-muted">{t('Made by {{name}} · added {{date}}', { name: b.owner.name, date: date(b.addedAt) })}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {b.roleIds.map((id) => byId.get(id)).filter((r): r is Role => !!r).map((r) => (
                  <span key={r.id} className="inline-flex h-7 items-center gap-1.5 rounded-pill border border-edge bg-surface px-2.5 text-[13px] font-medium">
                    <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: r.color ?? 'rgb(var(--track))' }} />{r.name}
                  </span>
                ))}
                <Link to={`/servers/${serverId}/settings/members`} className="text-[13px] font-semibold text-accent no-underline hover:underline">{b.roleIds.length ? t('Change roles') : t('Give it a role')}</Link>
              </div>
            </div>
            <button onClick={() => setRemoving(b)} aria-label={t('Remove {{name}}', { name: b.name })} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover">{t('Remove')}</button>
          </li>
        ))}
      </ul>
      {adding && <AddBotDialog serverId={serverId} serverName={serverName} roles={roles} myRank={myRank} onClose={() => setAdding(false)}
        onAdded={() => { setAdding(false); load(); usePeopleStore.getState().invalidate(serverId) }} />}
      {removing && (
        <Modal title={t('Remove {{name}}?', { name: removing.name })} onClose={() => setRemoving(null)}>
          <p className="text-sm leading-relaxed text-muted">{t('It leaves {{server}} and loses its roles here. It can be added again later.', { server: serverName })}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setRemoving(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button onClick={() => void remove(removing)} className={dangerButton}>{t('Remove it')}</button>
          </div>
        </Modal>
      )}
    </>
  )
}
