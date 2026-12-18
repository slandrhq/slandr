import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMemberSearch } from '../../lib/people'
import type { Member } from '../../lib/types'
import { Avatar } from '../ui/Avatar'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'

/**
 * Add a person (0.7.7): a search over the server's members, by the start of
 * any word in their name, with their top role. Arrow keys choose, Enter adds,
 * Escape closes. People in `exclude` (with their own row already) aren't
 * offered. From the people cache (0.9.0): a small server is searched here,
 * a large one on the server.
 */
export function PersonSearch({ serverId, serverName, exclude, someListed, onPick, onClose, limit = 8 }: {
  serverId: string
  // The server's name; left out while it isn't known (0.9.20: "this server" is then its own sentence, not a value)
  serverName?: string | null
  exclude?: Iterable<string>
  someListed: boolean
  onPick: (m: Member) => void
  onClose: () => void
  limit?: number
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const q = query.trim().toLowerCase()
  const { results: found, loading } = useMemberSearch(serverId, q, { exclude, limit })
  // The owner under the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const results = found.slice(0, limit)
  const listId = 'person-search-results'
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setActive((a) => (a + 1) % results.length) }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setActive((a) => (a - 1 + results.length) % results.length) }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); onPick(results[active]) }
  }
  return (
    <div role="dialog" aria-label={t('Add a person')} className="mt-2 rounded-xl border border-line bg-surface p-2">
      <div className="flex h-11 items-center gap-2 rounded-10 border-2 border-accent bg-panel px-2.5">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-muted" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <label htmlFor="person-search" className="sr-only">{serverName ? t('Search people in {{server}}', { server: serverName }) : t('Search people in this server')}</label>
        <input id="person-search" autoFocus role="combobox" aria-expanded={results.length > 0} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={results[active] ? `${listId}-${active}` : undefined} value={query} placeholder={t('Search by name')}
          onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={onKey}
          className="min-w-0 flex-1 border-none bg-transparent text-[15px] outline-none placeholder:text-muted" />
      </div>
      {results.length > 0 ? (
        <ul role="listbox" id={listId} aria-label={t('People')} className="mt-1.5 max-h-72 overflow-y-auto">
          {results.map((m, i) => (
            <li key={m.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); onPick(m) }} onMouseEnter={() => setActive(i)}
              className={`flex min-h-12 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 ${i === active ? 'bg-selected' : ''}`}>
              <Avatar id={m.id} name={m.name} image={m.image} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{m.name}</span>
                {(m.isOwner || m.role) && <span className="block truncate text-xs text-muted">{m.isOwner ? masterTitle : m.role?.name}</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 py-3 text-sm text-muted">{loading ? t('Looking…') : q ? (serverName ? t('Nobody in {{server}} by that name.', { server: serverName }) : t('Nobody in this server by that name.')) : t('Everyone here has their own row already.')}</p>
      )}
      {someListed && results.length > 0 && <p className="px-2 pt-1 text-xs text-muted">{t('People with their own row already aren’t listed.')}</p>}
      <button onClick={onClose} className="mt-1 h-8 w-full rounded-lg text-sm text-muted hover:bg-hover">{t('Cancel')}</button>
    </div>
  )
}
