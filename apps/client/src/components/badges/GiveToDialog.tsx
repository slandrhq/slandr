import { useEffect, useMemo, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { canManageAccount, type Badge, type InstanceAccess } from '@slandr/shared'
import { api } from '../../lib/api'
import type { Member } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { Avatar } from '../ui/Avatar'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { isDemoAccount } from '../people/DemoAccount'
import { giveBadge } from './giving'

interface Candidate { id: string; name: string; image: string | null; email: string | null; you: boolean; has: boolean; above: boolean }
interface Account { id: string; name: string; email: string | null; image: string | null; isCreator: boolean; role: { id: string; name: string; position: number } | null; bot?: boolean; demo?: boolean; deactivatedAt: string | null }
/** Every member of a server, page by page (500 a page, the list's own order) */
async function allMembers(serverId: string) {
  const out: Member[] = []
  let after: string | null = null
  do {
    const page: { members: Member[]; next: string | null } = await api.get(`/api/servers/${serverId}/members${after ? `?after=${encodeURIComponent(after)}` : ''}`)
    out.push(...page.members)
    after = page.next
  } while (after && out.length < 50_000)
  return out
}
const accessOf = (a: Account): InstanceAccess => ({ isCreator: a.isCreator, permissions: 0, role: a.role, rank: a.isCreator ? null : a.role?.position ?? 0 })

/**
 * Give to… (0.9.19, part nine, boards 19.42-5, 19.48-3, 19.50-4): many people in one go. Search, tick, and the chosen
 * gather above the list; Give to N people gives it to each at once (one Audit log entry each) and the toast offers
 * Undo. The instance's: everyone on it you may give to (yourself, and people whose role is below yours); a server's:
 * its members. Bots and demo accounts hold no badges, so they aren't listed; who has it already is ticked and fixed.
 */
export function GiveToDialog({ serverId, place, badge, holders, onDone, onClose }: {
  serverId: string | null
  place: string
  badge: Badge
  /** Who holds it now */
  holders: string[]
  onDone: (given: string[]) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.instance)
  const myId = useAuthStore((s) => s.user?.id)
  const [people, setPeople] = useState<Candidate[] | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const holderKey = holders.join(',')
  useEffect(() => {
    const has = new Set(holderKey.split(','))
    const load = serverId
      ? allMembers(serverId).then((members) => members
        .filter((m) => !m.bot && !isDemoAccount(m))
        .map((m) => ({ id: m.id, name: m.name, image: m.image, email: null, you: m.id === myId, has: has.has(m.id), above: false })))
      : api.get<{ users: Account[] }>('/api/instance/users').then((r) => r.users
        .filter((a) => !a.bot && !a.demo && !a.deactivatedAt)
        .map((a) => ({ id: a.id, name: a.name, image: a.image, email: a.email, you: a.id === myId, has: has.has(a.id), above: a.id !== myId && !!me && !canManageAccount(me, accessOf(a)) })))
    load.then((list) => setPeople(list.sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setError(i18n.t('Could not load people.')))
  }, [serverId, holderKey, me, myId])

  const q = search.trim().toLowerCase()
  const shown = useMemo(() => (people ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q)), [people, q])
  const picked = chosen.map((id) => people?.find((p) => p.id === id)).filter((p): p is Candidate => !!p)
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))

  const give = async () => {
    if (!picked.length) return
    setBusy(true)
    setError('')
    try {
      onDone(await giveBadge(serverId, badge, picked))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('That didn’t work. Try again.'))
      setBusy(false)
    }
  }

  return (
    <Modal title={t('Give {{badge}} to…', { badge: badge.name })} onClose={onClose} width={620}>
      <p className="-mt-2 mb-4 text-[15px] leading-normal text-ink-soft">{t('Pick everyone at once. It shows on their card straight away, and each is written in the Audit log.')}</p>
      <label className="flex h-11 items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input aria-label={t('Search people')} placeholder={serverId ? t('Search {{place}}’s members', { place }) : t('Search everyone on {{place}}', { place })} value={search} onChange={(e) => setSearch(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none" />
      </label>
      {picked.length > 0 && (
        <div className="mt-3">
          <div className="mb-1.5 text-[13px] font-semibold text-muted">{t('{{count}} chosen', { count: picked.length })}</div>
          <ul aria-label={t('Chosen')} className="flex max-h-[96px] flex-wrap gap-1.5 overflow-y-auto">
            {picked.map((p) => (
              <li key={p.id} className="flex h-8 items-center gap-1.5 rounded-pill bg-selected pl-1 pr-0.5 text-[13px] font-semibold">
                <Avatar id={p.id} name={p.name} image={p.image} size={22} />
                <span className="max-w-[140px] truncate">{p.name}</span>
                <button type="button" aria-label={t('Take {{name}} off the list', { name: p.name })} onClick={() => toggle(p.id)}
                  className="relative flex h-7 w-7 items-center justify-center rounded-full text-muted before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] hover:bg-hover hover:text-ink">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-3 max-h-[min(360px,45vh)] overflow-y-auto rounded-14 border border-line">
        {!people && !error && <p role="status" className="px-4 py-6 text-sm text-muted">{t('Loading people…')}</p>}
        {people && shown.length === 0 && <p role="status" className="px-4 py-6 text-sm text-muted">{t('Nobody matches.')}</p>}
        <ul aria-label={t('People')}>
          {shown.map((p) => {
            const on = p.has || chosen.includes(p.id)
            const id = `give-${p.id}`
            return (
              <li key={p.id} className={`flex min-h-14 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0 ${on && !p.has ? 'bg-accent/[.06]' : ''}`}>
                <CheckboxInput id={id} checked={on} disabled={p.has || p.above} onChange={() => toggle(p.id)} />
                <Avatar id={p.id} name={p.name} image={p.image} size={36} />
                <label htmlFor={id} className={`min-w-0 flex-1 ${p.has || p.above ? 'cursor-default' : 'cursor-pointer'}`}>
                  <span className="block truncate text-[15px] font-semibold leading-tight">{p.name}{p.you && <span className="ml-1.5 text-[13px] font-medium text-muted">{t('you', { context: 'label' })}</span>}</span>
                  <span className="block truncate text-[13px] text-muted">{p.has ? t('Has it') : p.above ? t('Their role isn’t below yours') : p.email ?? ''}</span>
                </label>
              </li>
            )
          })}
        </ul>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={!picked.length || busy} onClick={() => void give()} className={primaryButton}>
          {picked.length === 1 ? t('Give to {{name}}', { name: picked[0].name }) : picked.length ? t('Give to {{count}} people', { count: picked.length }) : t('Give to people')}
        </button>
      </div>
    </Modal>
  )
}
