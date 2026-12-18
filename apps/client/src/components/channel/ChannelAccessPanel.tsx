import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { Permissions, hasPermission } from '@slandr/shared'
import { BoneForm, Bones } from '../ui/Bones'
import { api, ApiError } from '../../lib/api'
import { useMemberSearch } from '../../lib/people'
import { labelList } from '../../lib/clock'
import type { Channel } from '../../lib/types'
import { roleTextColor } from '../../lib/roleColor'
import { useServerStore } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import { Switch } from '../ui/Switch'
import { reachPillEdged } from '../ui/Modal'
import { sectionHeading } from '../layout/SettingsPage'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'

interface AccessInfo {
  isPrivate: boolean
  entries: ({ kind: 'role'; id: string; name: string; color: string | null } | { kind: 'user'; id: string; name: string; image: string | null })[]
  moderators: { id: string; name: string; image: string | null }[]
  always: { master: { id: string; name: string; image: string | null }; managerRoles: string[] }
}

interface ServerRole { id: string; name: string; color: string | null; isEveryone: boolean; position: number }
// Where you rank (rank null: the Principal, above every role)
interface Standing { isOwner: boolean; rank: number | null }


const rowClass = 'flex min-h-14 items-center gap-3 border-b border-line py-2'

/**
 * Channel settings (4.1): making a channel private, who can see it, and its
 * channel moderators. The Principal and anyone who can manage channels always
 * see it; moderators do too.
 */
export function ChannelAccessPanel({ serverId, channel }: { serverId: string; channel: Channel }) {
  // A category (0.7.5): private like a channel, but it has no moderators.
  const isCategory = channel.type === 'category'
  const { t } = useTranslation()
  const upsertChannel = useServerStore((s) => s.upsertChannel)
  const [info, setInfo] = useState<AccessInfo | null>(null)
  const [roles, setRoles] = useState<ServerRole[]>([])
  const [me, setMe] = useState<Standing | null>(null)
  const [picker, setPicker] = useState<'access' | 'moderator' | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const base = `/api/servers/${serverId}/channels/${channel.id}`

  const load = useCallback(() => {
    api.get<AccessInfo>(`${base}/access`).then(setInfo).catch(() => setError(i18n.t('Could not load who can see it.')))
  }, [base])
  useEffect(load, [load])
  useEffect(() => {
    api.get<{ roles: ServerRole[]; me: Standing }>(`/api/servers/${serverId}/roles`).then((r) => { setRoles(r.roles); setMe(r.me) }).catch(() => {})
  }, [serverId])
  // People by name (0.9.0): from the cache, or the server for a large server
  const { results: found } = useMemberSearch(serverId, query, { enabled: picker !== null })
  // The owner under the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))

  const run = async (work: () => Promise<unknown>) => {
    setError('')
    try {
      await work()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    }
    load()
  }

  const setPrivate = (isPrivate: boolean) => run(async () => {
    const { channel: updated } = await api.patch<{ channel: Channel }>(base, { isPrivate })
    upsertChannel({ ...channel, ...updated })
  })

  if (!info) return error ? <p className="mt-10 text-sm text-muted">{error}</p> : <Bones label={isCategory ? t('Loading who can see this category') : t('Loading who can see this channel')} className="mt-10"><BoneForm fields={isCategory ? 0 : 2} /></Bones>

  const listedIds = new Set(info.entries.map((e) => `${e.kind}:${e.id}`))
  const modIds = new Set(info.moderators.map((m) => m.id))
  const q = query.trim().toLowerCase()
  // Only roles and people below you are offered (0.9.21): the server refuses the rest
  const myRank = !me || me.isOwner || me.rank === null ? Infinity : me.rank
  const below = (m: { isOwner: boolean; role: { position: number } | null }) => !m.isOwner && (m.role?.position ?? 0) < myRank
  const accessOptions = [
    ...roles.filter((r) => !r.isEveryone && r.position < myRank && !listedIds.has(`role:${r.id}`)).map((r) => ({ kind: 'role' as const, id: r.id, name: r.name, color: r.color, image: null })),
    ...found.filter((m) => below(m) && !listedIds.has(`user:${m.id}`) && !modIds.has(m.id)).map((m) => ({ kind: 'user' as const, id: m.id, name: m.name, color: null, image: m.image })),
  ].filter((o) => o.kind === 'user' || o.name.toLowerCase().includes(q))
  const modOptions = found.filter((m) => below(m) && !modIds.has(m.id))
  // Making moderators needs Manage messages and Pin messages here (0.9.21)
  const makesModerators = !channel.permissions || (hasPermission(channel.permissions, Permissions.MANAGE_MESSAGES) && hasPermission(channel.permissions, Permissions.PIN_MESSAGES))
  const seesAlready = (id: string) => listedIds.has(`user:${id}`) || !!found.find((m) => m.id === id)?.roleIds?.some((r) => info.entries.some((e) => e.kind === 'role' && e.id === r))

  const pickerBox = (kind: 'access' | 'moderator') => picker === kind && (
    <div data-leave className="relative">
      <div className="fixed inset-0 z-30" onMouseDown={() => setPicker(null)} aria-hidden="true" />
      <div role="dialog" aria-label={kind === 'access' ? t('Add a role or person') : t('Add a moderator')}
        className="absolute left-0 top-2 z-40 w-[320px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
        <input autoFocus aria-label={kind === 'access' ? t('Filter roles and members') : t('Filter members')}
          placeholder={kind === 'access' ? t('Filter roles and members') : t('Filter members')} value={query} onChange={(e) => setQuery(e.target.value)}
          className="mb-1 h-10 w-full rounded-10 border border-edge bg-surface px-3 text-sm outline-none focus:border-accent" />
        <ul className="max-h-64 overflow-y-auto">
          {kind === 'access' && accessOptions.map((o) => (
            <li key={`${o.kind}:${o.id}`}>
              <button onClick={() => { setPicker(null); void run(() => api.put(`${base}/access`, { kind: o.kind, subjectId: o.id })) }}
                className="flex h-11 w-full items-center gap-3 rounded-10 px-2 text-left text-sm row-bar hover:bg-hover">
                {o.kind === 'role'
                  ? <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: o.color ?? 'rgb(var(--faint))' }} />
                  : <Avatar id={o.id} name={o.name} image={o.image} size={28} />}
                <span className="min-w-0 flex-1 truncate font-medium">{o.name}</span>
                <span className="text-[12px] text-muted">{o.kind === 'role' ? t('Role') : t('Person')}</span>
              </button>
            </li>
          ))}
          {kind === 'moderator' && modOptions.map((m) => (
            <li key={m.id}>
              <button onClick={() => { setPicker(null); void run(() => api.put(`${base}/moderators/${m.id}`)) }}
                className="flex h-11 w-full items-center gap-3 rounded-10 px-2 text-left text-sm row-bar hover:bg-hover">
                <Avatar id={m.id} name={m.name} image={m.image} size={28} />
                <span className="min-w-0 flex-1 truncate font-medium">{m.name}</span>
                {info.isPrivate && !m.isOwner && !seesAlready(m.id) && <span className="text-[12px] text-muted">{t('Will be added')}</span>}
              </button>
            </li>
          ))}
          {(kind === 'access' ? accessOptions : modOptions).length === 0 && (
            <li className="px-2 py-3 text-sm text-muted">{q ? t('Nothing matches “{{query}}”.', { query }) : kind === 'access' ? t("Everyone's already on the list.") : t('Everyone already moderates it.')}</li>
          )}
        </ul>
      </div>
    </div>
  )

  return (
    <>
      {error && <p role="alert" className="mt-8 text-sm text-danger">{error}</p>}
      <section className="mt-10 flex items-center justify-between gap-6 border-y border-line py-5">
        <div>
          <h2 className="text-[15px] font-semibold">{isCategory ? t('Private category') : t('Private channel')}</h2>
          <p className="mt-0.5 text-[13px] text-muted">{isCategory ? t('Only the people and roles below see it, and its synced channels.') : t('Only the people and roles below can see it.')}</p>
        </div>
        <Switch label={isCategory ? t('Private category') : t('Private channel')} on={info.isPrivate} onChange={() => void setPrivate(!info.isPrivate)} />
      </section>

      {info.isPrivate && (
        <section aria-labelledby="who-can-see" className="mt-8">
          <h2 id="who-can-see" className={`mb-2.5 ${sectionHeading}`}>{t('Who can see it')}</h2>
          <div className={rowClass}>
            <Avatar id={info.always.master.id} name={info.always.master.name} image={info.always.master.image} size={32} />
            <div className="min-w-0 flex-1"><div className="text-[15px] font-semibold">{info.always.master.name}</div><div className="text-[13px] text-muted">{masterTitle}</div></div>
            <span className="text-[13px] text-muted">{t('Always')}</span>
          </div>
          <div className={rowClass}>
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sidebar text-muted">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /></svg>
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold">{t('Anyone who can manage channels')}</div>
              <div className="text-[13px] text-muted">{info.always.managerRoles.length ? t('{{roles}} roles', { count: info.always.managerRoles.length, roles: labelList(info.always.managerRoles), defaultValue_one: '{{roles}} role' }) : t('No role has it right now')}</div>
            </div>
            <span className="text-[13px] text-muted">{t('Always')}</span>
          </div>
          {info.entries.map((e) => (
            <div key={`${e.kind}:${e.id}`} className={rowClass}>
              {e.kind === 'role'
                ? <span className="flex h-8 w-8 items-center justify-center"><span className="h-3.5 w-3.5 rounded-full" style={{ background: e.color ?? 'rgb(var(--faint))' }} /></span>
                : <Avatar id={e.id} name={e.name} image={e.image} size={32} />}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold" style={e.kind === 'role' ? { color: roleTextColor(e.color) } : undefined}>{e.name}</div>
                <div className="text-[13px] text-muted">{e.kind === 'role' ? t('Role') : t('Added directly')}</div>
              </div>
              <button aria-label={t('Remove {{name}} from {{channel}}', { name: e.name, channel: `#${channel.name}` })} onClick={() => void run(() => api.delete(`${base}/access/${e.kind}/${e.id}`))}
                className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>{t('Remove')}</button>
            </div>
          ))}
          {info.moderators.filter((m) => !listedIds.has(`user:${m.id}`)).map((m) => (
            <div key={`mod:${m.id}`} className={rowClass}>
              <Avatar id={m.id} name={m.name} image={m.image} size={32} />
              <div className="min-w-0 flex-1"><div className="truncate text-[15px] font-semibold">{m.name}</div><div className="text-[13px] text-muted">{t('Channel moderator')}</div></div>
            </div>
          ))}
          <button onClick={() => { setQuery(''); setPicker(picker === 'access' ? null : 'access') }}
            className="mt-3 flex h-11 items-center gap-2 rounded-pill border border-dashed border-faint px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-10">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('Add a role or person')}
          </button>
          {pickerBox('access')}
        </section>
      )}

      {!isCategory && <section aria-labelledby="channel-moderators" className="mt-10">
        <h2 id="channel-moderators" className="text-[15px] font-semibold">{t('Channel moderators')}</h2>
        <p className="mb-2 mt-0.5 text-[13px] text-muted">{t("They can delete anyone's messages in {{channel}}, and nowhere else. Anyone who can manage channels can already do this.", { channel: `#${channel.name}` })}</p>
        {info.moderators.length === 0 && <p className="py-3 text-sm text-muted">{t('No channel moderators yet.')}</p>}
        {info.moderators.map((m) => (
          <div key={m.id} className={rowClass}>
            <Avatar id={m.id} name={m.name} image={m.image} size={32} />
            <div className="min-w-0 flex-1 truncate text-[15px] font-semibold">{m.name}</div>
            <button aria-label={t('Remove {{name}} as a moderator of {{channel}}', { name: m.name, channel: `#${channel.name}` })} onClick={() => void run(() => api.delete(`${base}/moderators/${m.id}`))}
              className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>{t('Remove')}</button>
          </div>
        ))}
        {makesModerators ? <>
          <button onClick={() => { setQuery(''); setPicker(picker === 'moderator' ? null : 'moderator') }}
            className="mt-3 flex h-11 items-center gap-2 rounded-pill border border-dashed border-faint px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-10">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('Add a moderator')}
          </button>
          {pickerBox('moderator')}
        </> : <p className="mt-3 text-[13px] text-muted">{t('Only someone who can manage and pin messages here makes moderators.')}</p>}
        {info.isPrivate && <p className="mt-2 text-[13px] text-muted">{t('Adding a moderator also adds them to who can see this private channel.')}</p>}
      </section>}
    </>
  )
}
