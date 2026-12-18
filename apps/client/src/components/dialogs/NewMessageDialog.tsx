import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { GROUP_MAX } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useDmStore, type DmPerson } from '../../stores/dmStore'
import { Avatar } from '../ui/Avatar'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { labelList } from '../../lib/clock'

type Person = DmPerson & { servers: string[]; friend?: boolean }

/**
 * New message (2.7): pick one person for a direct message, or several (up
 * to 9) for a group, with an optional name. With `group`, the same picker
 * adds people to that group instead.
 */
export function NewMessageDialog({ onClose, group }: {
  onClose: () => void
  // Adding to a group: its id, who's in it already, how many are in it
  group?: { channelId: string; memberIds: string[]; count: number }
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const open = useDmStore((s) => s.open)
  const [query, setQuery] = useState('')
  const [people, setPeople] = useState<Person[] | null>(null)
  const [picked, setPicked] = useState<Person[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const room = group ? GROUP_MAX - group.count : GROUP_MAX - 1

  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      api.get<{ people: Person[] }>(`/api/dms/people${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`)
        .then((r) => { if (current) setPeople(r.people.filter((p) => !group?.memberIds.includes(p.id))) })
        .catch(() => { if (current) setError(t('Could not load people.')) })
    }, query ? 200 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [query, group]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (p: Person) => setPicked((prev) =>
    prev.some((x) => x.id === p.id) ? prev.filter((x) => x.id !== p.id) : prev.length >= room ? prev : [...prev, p])

  const go = async () => {
    setBusy(true)
    setError('')
    try {
      if (group) {
        await api.post(`/api/dms/${group.channelId}/members`, { userIds: picked.map((p) => p.id) })
        onClose()
      } else if (picked.length === 1) {
        const channelId = await open(picked[0].id)
        onClose()
        navigate(`/dms/${channelId}`)
      } else {
        const { channelId } = await api.post<{ channelId: string }>('/api/dms/groups', { userIds: picked.map((p) => p.id), ...(name.trim() ? { name: name.trim() } : {}) })
        onClose()
        navigate(`/dms/${channelId}`)
      }
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }

  const n = picked.length
  const note = group
    ? t('{{people}} people in the group · room for {{room}} more', { people: group.count, room: room - n })
    : n >= 2 ? t('{{people}} people with you · room for {{room}} more', { people: n + 1, room: room - n }) : t('One person, or up to 9 for a group')
  const friends = people?.filter((p) => p.friend) ?? []
  const others = people?.filter((p) => !p.friend) ?? []
  const row = (p: Person) => {
    const on = picked.some((x) => x.id === p.id)
    return (
      <li key={p.id}>
        <button role="checkbox" aria-checked={on} onClick={() => toggle(p)} disabled={!on && n >= room}
          className={`flex h-14 w-full items-center gap-3 rounded-10 px-2 text-left disabled:opacity-50 ${on ? 'bg-accent-soft' : 'row-bar hover:bg-hover'}`}>
          <Avatar id={p.id} name={p.name} image={p.image} size={36} online={p.online} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold">{p.name}</span>
            <span className="block truncate text-[13px] text-muted">{[p.friend && t('Friend'), ...p.servers].filter(Boolean).join(' · ')}</span>
          </span>
          <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-md border-2 ${on ? 'border-accent bg-accent text-on-accent' : 'border-faint'}`} aria-hidden="true">
            {on && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
          </span>
        </button>
      </li>
    )
  }

  return (
    <Modal title={group ? t('Add people') : t('New message')} onClose={onClose} width={560}>
      <p className="-mt-2 mb-3 text-sm text-muted">{note}</p>
      <div className="flex min-h-12 flex-wrap items-center gap-1.5 rounded-xl border-2 border-accent bg-surface px-2 py-1.5">
        {picked.map((p) => (
          <span key={p.id} className="flex h-8 items-center gap-1.5 rounded-pill bg-selected pl-1 text-sm font-semibold">
            <Avatar id={p.id} name={p.name} image={p.image} size={24} />
            {p.name}
            <button aria-label={t('Remove {{name}}', { name: p.name })} onClick={() => toggle(p)} className="flex h-7 w-7 items-center justify-center rounded-pill text-muted hover:bg-hover">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </span>
        ))}
        <input autoFocus aria-label={t('Find people')} placeholder={n ? t('Add someone else') : t('Find a friend or someone in your servers')} value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Backspace' && !query && n) setPicked(picked.slice(0, -1)) }}
          className="h-8 min-w-[140px] flex-1 bg-transparent px-1.5 text-[15px] outline-none" />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className="-mx-2 mt-2 max-h-72 overflow-y-auto">
        {friends.length > 0 && <div className="px-2 pb-1 pt-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Friends')}</div>}
        <ul>{friends.map(row)}</ul>
        {others.length > 0 && <div className="px-2 pb-1 pt-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('People in your servers')}</div>}
        <ul>{others.map(row)}</ul>
        {people?.length === 0 && <p className="px-2 py-4 text-sm text-muted">{query ? t('Nobody matches “{{query}}”.', { query }) : t('No friends yet, and nobody else in your servers.')}</p>}
      </div>
      {!group && n >= 2 && (
        <>
          <label htmlFor="group-name" className="mb-1.5 mt-4 block text-[13px] font-semibold text-muted"><Trans t={t}>Group name <span className="font-medium">(optional)</span></Trans></label>
          <input id="group-name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('{{people}} and you', { people: labelList(picked.map((p) => p.name)) })}
            className="h-11 w-full rounded-10 border border-edge bg-surface px-3.5 text-[15px] outline-none focus:border-accent" />
        </>
      )}
      <div className="mt-5 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={n === 0 || busy} onClick={() => void go()}>
          {group ? (busy ? t('Adding…') : t('Add')) : n >= 2 ? (busy ? t('Starting…') : t('Start group')) : t('Message')}
        </button>
      </div>
    </Modal>
  )
}
