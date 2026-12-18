import { useEffect, useMemo, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { PageBones } from '../ui/Bones'
import { PERMISSION_INFO, Permissions, tk, type ChannelOverride } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { Channel } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import { PersonSearch } from '../people/PersonSearch'
import { reachPillEdged, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Strip, stripChip, underStrip } from '../layout/Strip'
import { useStrip } from '../../lib/media'
import { PageHeader } from '../layout/SettingsPage'

interface Described {
  channel: { id: string; name: string; type: Channel['type']; isPrivate: boolean }
  parent: { id: string; name: string } | null
  synced: boolean
  available: string
  mine: string
  subjects: ChannelOverride[]
  roles: { id: string; name: string; color: string | null; position: number; editable: boolean }[]
}

type State = 'deny' | 'inherit' | 'allow'
const stateOf = (o: ChannelOverride, bit: bigint): State => (BigInt(o.allow) & bit ? 'allow' : BigInt(o.deny) & bit ? 'deny' : 'inherit')

// Plain words for each permission in a channel (the server-wide wording is broader).
const HERE: Partial<Record<keyof typeof Permissions, string>> = {
  VIEW_CHANNEL: tk('See it and what’s in it.'),
  READ_HISTORY: tk('Scroll back past when they arrived.'),
  SEND_MESSAGES: tk('Post here, and reply in threads.'),
  EDIT_PAGES: tk('Write, edit and restore pages here.'),
  CONNECT_VOICE: tk('Join calls here.'),
}

/**
 * A channel's or category's permissions (4.15, 0.7.5): each role or person
 * beside deny / inherit / allow for every permission that means something
 * here. You change only roles and people below you, and only permissions
 * you hold.
 */
export function ChannelPermissions({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation()
  const [data, setData] = useState<Described | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Adding a role (a menu) or a person (a search, 0.7.7)
  const [adding, setAdding] = useState<null | 'role' | 'person'>(null)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  // Between 1024 and 1280 px the roles and people are a strip of chips above the permissions, which take the whole width (0.9.13).
  const strip = useStrip()
  // There the picker drops from its button over the page, so it closes as a menu does: a press outside it, or Escape.
  const addRow = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!strip || !adding) return
    const onDown = (e: MouseEvent) => { if (addRow.current && !addRow.current.contains(e.target as Node)) setAdding(null) }
    // Escape hands the focus back to the button that opened it (the field it was in goes with the card).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { addRow.current?.querySelector<HTMLElement>('button[aria-expanded="true"]')?.focus(); setAdding(null) } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [strip, adding])
  const base = `/api/servers/${serverId}/channels/${channel.id}/permissions`

  useEffect(() => {
    api.get<Described>(base).then((d) => { setData(d); setPicked((p) => p ?? d.subjects[0]?.id ?? null) }).catch(() => setError(i18n.t('The permissions didn’t load.')))
  }, [base])

  const rows = useMemo(() => {
    if (!data) return []
    const available = BigInt(data.available)
    return PERMISSION_INFO.filter((p) => (available & Permissions[p.key]) !== 0n)
  }, [data])

  if (error && !data) return <p role="alert" className="text-danger">{error}</p>
  if (!data) return <PageBones label={t('Loading permissions')} />

  const subject = data.subjects.find((s) => s.id === picked) ?? data.subjects[0]
  const mine = BigInt(data.mine)
  const label = channel.type === 'text' ? `#${channel.name}` : channel.name

  // A role or person added with the picker has nothing stored until one of its switches is set, so the server's
  // answer doesn't list it: keep it on the page all the same. One left with nothing set is gone when the page is next opened.
  const keepAdded = (d: Described, was: Described | null, saved?: string): Described =>
    ({ ...d, subjects: [...d.subjects, ...(was?.subjects ?? []).filter((s) => s.id !== saved && s.allow === '0' && s.deny === '0' && !d.subjects.some((x) => x.id === s.id))] })
  const save = async (o: ChannelOverride, allow: bigint, deny: bigint) => {
    setBusy(true)
    setError('')
    try {
      const d = await api.put<Described>(`${base}/${o.kind}/${o.id}`, { allow: allow.toString(), deny: deny.toString() })
      setData((was) => keepAdded(d, was, o.id))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save.'))
    } finally {
      setBusy(false)
    }
  }
  const setBit = (o: ChannelOverride, bit: bigint, to: State) => {
    let allow = BigInt(o.allow) & ~bit, deny = BigInt(o.deny) & ~bit
    if (to === 'allow') allow |= bit
    if (to === 'deny') deny |= bit
    void save(o, allow, deny)
  }
  const add = (kind: 'role' | 'user', id: string, name: string, extra: Partial<ChannelOverride>) => {
    setAdding(null)
    if (data.subjects.some((s) => s.id === id)) return setPicked(id)
    setData({ ...data, subjects: [...data.subjects, { kind, id, name, allow: '0', deny: '0', editable: true, ...extra }] })
    setPicked(id)
  }
  const sync = async () => {
    setBusy(true)
    try { const d = await api.post<Described>(`${base}/sync`); setData((was) => keepAdded(d, was)) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(false) }
  }

  const whoNote = subject?.kind === 'user'
    ? t('Just for {{name}}. A person’s setting beats their roles’.', { name: subject.name })
    : subject?.name === '@everyone' ? t('Everyone in the server, unless a role or person says otherwise.')
    : t('Everyone with {{role}}. Among roles, a deny beats an allow.', { role: subject?.name })

  // Adding a role or a person: under the list, or dropping from the strip's two buttons
  const picker = adding === 'role' ? (
    <div className="mt-2 rounded-xl border border-line bg-surface p-2">
      <Select id="add-role" variant="field" autoFocus label={t('Add a role')} placeholder={t('Choose a role…')} value=""
        onChange={(id) => { const r = data.roles.find((x) => x.id === id); if (r) add('role', r.id, r.name, { color: r.color, position: r.position, editable: r.editable }) }}
        options={data.roles.filter((r) => !data.subjects.some((s) => s.id === r.id)).map((r) => ({ value: r.id, label: r.editable ? r.name : t('{{name}} (above you)', { name: r.name }), disabled: !r.editable }))} />
      <button onClick={() => setAdding(null)} className="mt-1.5 h-8 w-full rounded-lg text-sm text-muted hover:bg-hover">{t('Cancel')}</button>
    </div>
  ) : adding === 'person' ? (
    <PersonSearch serverId={serverId} exclude={data.subjects.map((s) => s.id)} serverName={serverName}
      someListed={data.subjects.some((s) => s.kind === 'user')}
      onPick={(m) => add('user', m.id, m.name, { image: m.image })} onClose={() => setAdding(null)} />
  ) : null
  const addButton = `flex h-11 items-center justify-center gap-1.5 rounded-10 border border-dashed border-faint text-sm font-semibold hover:bg-hover md:h-10 ${strip ? 'shrink-0 px-4' : 'flex-1'}`
  const addButtons = (
    <div className={strip ? 'flex gap-2' : 'mt-2 flex gap-2'}>
      <button onClick={() => setAdding(adding === 'role' ? null : 'role')} aria-haspopup="listbox" aria-expanded={adding === 'role'} className={addButton}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('Add a role')}
      </button>
      <button onClick={() => setAdding(adding === 'person' ? null : 'person')} aria-haspopup="dialog" aria-expanded={adding === 'person'} className={addButton}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('Add a person')}
      </button>
    </div>
  )

  return (
    <div>
      <PageHeader title={t('Permissions')} sub={t('{{channel}}: on top of what each role can do across the server.', { channel: label })} />
      {data.parent && (
        <div role="status" className="mb-5 flex flex-wrap items-center gap-3 rounded-14 border border-line bg-surface px-4 py-3.5">
          {/* Phones: the sentence takes the card's width and Sync sits under it */}
          <span className="min-w-0 flex-1 basis-full text-[15px] leading-normal md:basis-0">
            {data.synced
              ? <Trans t={t}><strong>Synced with {{ category: data.parent.name }}.</strong> These are the category’s permissions; changing one here gives {{ channel: label }} its own.</Trans>
              : <Trans t={t}><strong>Not synced with {{ category: data.parent.name }}.</strong> {{ channel: label }} has its own permissions; changes to {{ category: data.parent.name }} don’t reach it.</Trans>}
          </span>
          {!data.synced && <button onClick={() => void sync()} disabled={busy} className={`${secondaryButton} h-10 text-sm`}>{t('Sync with {{category}}', { category: data.parent.name })}</button>}
        </div>
      )}
      <div className={strip ? '' : 'flex flex-col gap-5 xl:flex-row'}>
        {/* Roles and people: a column beside the permissions from 1280 px, a strip above them from 1024, a list above them below that */}
        <div className={strip ? 'contents' : 'xl:w-[240px] xl:shrink-0'}>
          <div ref={addRow} className={strip ? 'relative -mb-1 flex min-h-10 items-center gap-2' : undefined}>
            <div className={`text-xs font-semibold uppercase tracking-[.08em] text-muted ${strip ? 'flex-1' : 'px-2 pb-2'}`}>{t('Roles and people')}</div>
            {strip && addButtons}
            {/* The card inside brings its own 8 px above it, and takes the shadow */}
            {strip && adding && <div className="absolute right-0 top-10 z-20 w-[320px] animate-from-top [&>*]:shadow-lift-1">{picker}</div>}
          </div>
          <Strip on={strip}>
            <div role="group" aria-label={t('Roles and people')} className={strip ? 'flex flex-wrap items-center gap-1.5' : undefined}>
              {data.subjects.map((s) => {
                const changed = [...rows].filter((p) => stateOf(s, Permissions[p.key]) !== 'inherit').length
                return (
                  <button key={s.id} aria-pressed={s.id === subject?.id} onClick={() => setPicked(s.id)}
                    className={strip ? stripChip(s.id === subject?.id) : `mb-0.5 flex min-h-11 w-full items-center gap-2.5 rounded-10 px-2.5 py-1 text-left ${s.id === subject?.id ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`}>
                    <span className={strip ? 'flex shrink-0' : 'flex w-6 justify-center'}>
                      {s.kind === 'user' ? <Avatar id={s.id} name={s.name} image={s.image} size={24} />
                        : s.name === '@everyone' ? <span className="font-bold text-muted">@</span>
                        : <span className="h-3 w-3 rounded-full" style={{ background: s.color ?? 'rgb(var(--faint))' }} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[15px] ${strip ? 'leading-[1.3]' : ''}`}>{s.name}</span>
                      <span className="block text-xs font-medium text-muted">{s.kind === 'user'
                        ? (changed ? t('a person · {{count}} changed', { count: changed }) : t('a person · nothing changed'))
                        : (changed ? t('{{count}} changed', { count: changed }) : t('nothing changed'))}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </Strip>
          {!strip && picker}
          {!strip && !adding && addButtons}
          {strip && <div className="mb-5 mt-1 border-b border-line" />}
        </div>
        {subject && (
          <section aria-label={t('Permissions for {{name}}', { name: subject.name })} className={`settings-col min-w-0 flex-1 ${strip ? underStrip : ''}`}>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-2xl font-semibold">{subject.name}</h2>
                <p className="mt-0.5 text-sm text-muted">{whoNote}</p>
              </div>
              {subject.editable && (BigInt(subject.allow) || BigInt(subject.deny)) ? (
                <button onClick={() => void save(subject, 0n, 0n)} disabled={busy} className={`${reachPillEdged} inline-flex h-9 items-center justify-center rounded-pill border border-edge px-4 text-[13px] font-semibold text-ink hover:bg-hover`}>{t('Set all to inherit')}</button>
              ) : null}
            </div>
            {!subject.editable && (
              <p role="status" className="mt-3 flex items-center gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                {subject.kind === 'role' ? t('{{role}} is at your rank or above, so it’s not yours to change.', { role: subject.name }) : t('{{name}} is at your rank or above, so their settings aren’t yours to change.', { name: subject.name })}
              </p>
            )}
            {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
            {/* Two columns when this pane has the room (0.9.16) */}
            <div className="list-2 mt-3">
              {rows.map((p) => {
                const bit = Permissions[p.key]
                const state = stateOf(subject, bit)
                const lacks = (mine & bit) === 0n
                const locked = !subject.editable || lacks || busy
                return (
                  <div key={p.key} className="flex items-center gap-5 border-t border-line py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[15px] font-semibold">{t(p.label)}</div>
                      <div className="measure text-[13px] text-muted">{t(HERE[p.key] ?? p.description)}</div>
                      {subject.editable && lacks && <div className="mt-0.5 text-[13px] text-danger-muted">{t('You don’t have this permission, so you can’t change it.')}</div>}
                    </div>
                    <div role="radiogroup" aria-label={t(p.label)} className={`flex shrink-0 rounded-11 border border-edge bg-surface p-[3px] ${locked ? 'opacity-50' : ''}`}>
                      {(['deny', 'inherit', 'allow'] as const).map((k) => (
                        <button key={k} role="radio" aria-checked={state === k} aria-label={k === 'deny' ? t('Deny') : k === 'allow' ? t('Allow') : t('Inherit')} title={k === 'deny' ? t('Deny') : k === 'allow' ? t('Allow') : t('Inherit')}
                          disabled={locked} onClick={() => state !== k && setBit(subject, bit, k)}
                          className={`flex h-11 w-11 items-center justify-center rounded-lg md:h-8 md:w-10 ${state === k ? (k === 'deny' ? 'bg-danger-soft text-danger' : k === 'allow' ? 'bg-ok/15 text-ok' : 'bg-selected text-ink') : 'text-muted hover:bg-hover'}`}>
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            {k === 'deny' ? <path d="M6 6l12 12M18 6L6 18" /> : k === 'allow' ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M15 5L9 19" />}
                          </svg>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}
      </div>
      {data.channel.type === 'category' && <p className="mt-6 text-[13px] text-muted">{t('Channels synced with {{category}} follow these.', { category: channel.name })}</p>}
    </div>
  )
}

