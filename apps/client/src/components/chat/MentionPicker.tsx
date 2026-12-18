import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { activeQuery, candidates, type Picked } from '../../lib/mentions'
import { useMemberSearch } from '../../lib/people'
import type { Member } from '../../lib/types'
import { Avatar } from '../ui/Avatar'
import { monthYear } from '../../lib/clock'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'

/**
 * Mentioning people (3.3) in a textarea: typing "@" (or pressing the @
 * button) opens "People in <server>", matched by name prefix; arrow keys
 * choose, Enter or Tab picks, Escape closes. A pick becomes "@Name" in the
 * text and is remembered, so sending turns it into the person's id.
 */
// One thing to mention (0.7.5): everyone, those online, a role, or a person.
type Option =
  | { kind: 'everyone' | 'here'; id: string; name: string; sub: string }
  | { kind: 'role'; id: string; name: string; sub: string; color: string | null }
  | { kind: 'person'; id: string; name: string; member: Member }

export interface MentionableRole { id: string; name: string; color: string | null; memberCount: number; mentionable: boolean }

export function useMentionPicker({ input, text, setText, serverId, channelId, me, serverName, everyone, roles = [], channelName, online = 0, count = 0, picked: pickedBefore }: {
  input: RefObject<HTMLTextAreaElement>
  text: string
  setText: (text: string) => void
  // Who was already picked in the text the box starts with (a draft brought back): read once
  picked?: Picked[]
  // The server whose people are offered (none in a direct message), and the
  // channel when it's private (only who can see it)
  serverId?: string
  channelId?: string
  me: string | undefined
  // (none known: "this server", in each sentence whole, 0.9.20)
  serverName?: string
  // Mention everyone (0.7.5): @everyone, @here and every role; otherwise only mentionable roles
  everyone?: boolean
  roles?: MentionableRole[]
  channelName?: string
  online?: number
  // How many people @everyone reaches
  count?: number
}) {
  const { t } = useTranslation()
  const joined = (iso: string) => t('Joined {{date}}', { date: monthYear(iso) })
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [picked, setPicked] = useState<Picked[]>(pickedBefore ?? [])
  const listId = useId()
  const pickedRef = useRef(picked)
  pickedRef.current = picked
  // Where the caret goes after we change the text. Placed in the same render
  // as the new text (not a frame later), or keys typed in between land in
  // the wrong spot.
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    const at = pendingCaret.current
    if (at === null || !input.current) return
    pendingCaret.current = null
    input.current.focus()
    input.current.setSelectionRange(at, at)
  }, [text, input])

  const query = activeQuery(text, caret)
  const open = !!query && dismissed !== query.start
  // People by name (0.9.0): the cache for a small server, the server for a large one
  const { results: found } = useMemberSearch(serverId ?? '', query?.query ?? '', { channelId, enabled: !!serverId && !!query })
  // The owner's role beside their name: the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const matches = useMemo((): Option[] => {
    if (!query) return []
    const q = query.query.toLowerCase()
    const groups: Option[] = everyone ? [
      { kind: 'everyone' as const, id: 'everyone', name: 'everyone', sub: channelName ? t('Notifies everyone who can see {{channel}} ({{count}} people)', { channel: `#${channelName}`, count, defaultValue_one: 'Notifies everyone who can see {{channel}} ({{count}} person)' }) : t('Notifies everyone who can see it ({{count}} people)', { count, defaultValue_one: 'Notifies everyone who can see it ({{count}} person)' }) },
      { kind: 'here' as const, id: 'here', name: 'here', sub: t('Only the {{count}} online now', { count: online }) },
    ].filter((g) => g.name.startsWith(q)) : []
    const roleOptions: Option[] = roles.filter((r) => (everyone || r.mentionable) && r.name.toLowerCase().startsWith(q)).slice(0, 4)
      .map((r) => ({ kind: 'role' as const, id: r.id, name: r.name, color: r.color, sub: `${t('{{count}} people', { count: r.memberCount, defaultValue_one: '{{count}} person' })}${r.mentionable ? ` · ${t('anyone can mention it')}` : ''}` }))
    const people: Option[] = candidates(found, query.query).map((m) => ({ kind: 'person' as const, id: m.id, name: m.name, member: m }))
    return [...groups, ...roleOptions, ...people]
  }, [found, query?.query, everyone, roles, channelName, online, count, t]) // eslint-disable-line react-hooks/exhaustive-deps
  // Same name twice: tell them apart.
  const duplicate = (m: Member) => matches.some((o) => o.kind === 'person' && o.id !== m.id && o.name.toLowerCase() === m.name.toLowerCase())

  const choose = (o: Option) => {
    if (!query) return
    const before = text.slice(0, query.start)
    const after = text.slice(caret)
    const insert = `@${o.name} `
    setText(before + insert + after)
    setPicked([...pickedRef.current, { id: o.id, name: o.name, ...(o.kind !== 'person' && { kind: o.kind }) }])
    const at = before.length + insert.length
    setCaret(at)
    pendingCaret.current = at
  }

  /** Handle picker keys; true if the key was the picker's. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return false
    if (e.key === 'Escape') { e.preventDefault(); setDismissed(query!.start); return true }
    if (matches.length === 0) return false
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return true }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return true }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[Math.min(active, matches.length - 1)]); return true }
    return false
  }

  // Keep the caret we match against in step with the textarea.
  const track = () => { const el = input.current; if (el) { setCaret(el.selectionStart ?? 0); setActive(0) } }

  /** The @ button: start a mention at the caret. */
  const startMention = () => {
    const el = input.current
    const at = el?.selectionStart ?? text.length
    const needsSpace = at > 0 && !/\s/.test(text[at - 1])
    const insert = `${needsSpace ? ' ' : ''}@`
    setText(text.slice(0, at) + insert + text.slice(at))
    const next = at + insert.length
    setCaret(next)
    setDismissed(null)
    pendingCaret.current = next
  }

  const optionId = (i: number) => `${listId}-${i}`
  // The box stays a text box (0.9.18, 5d): a combobox role on a <textarea> is a fault (axe called it on every channel),
  // and a text box carries the rest of the pattern itself: what it completes from, the list it controls, and the
  // suggestion that's chosen. Whether the list is open is said by the status below, as the combobox's expanded state did.
  const comboboxProps = {
    'aria-autocomplete': 'list' as const,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open && matches.length ? optionId(Math.min(active, matches.length - 1)) : undefined,
    onSelect: track,
    onClick: track,
  }

  const heading = (kind: Option['kind']) => kind === 'person' ? t('People') : kind === 'role' ? t('Roles') : t('Everyone')
  // The suggestion that's chosen, by name, as Up and Down move (VoiceOver doesn't follow aria-activedescendant in a text
  // box); how to choose, with the first. The composer's own line, apart from the app's spoken updates, which wait and
  // put lines together.
  const chosen = matches[Math.min(active, matches.length - 1)]
  const who = !chosen ? '' : chosen.kind === 'person' ? (chosen.id === me ? t('{{name}}, you', { name: chosen.name }) : chosen.name) : `@${chosen.name}`
  const place = { who, number: Math.min(active, matches.length - 1) + 1, total: matches.length }
  const said = !open ? '' : !chosen ? t('No suggestions.')
    : active === 0 ? t('{{who}}, {{number}} of {{total}}. Up and Down to choose, Enter to mention.', place) : t('{{who}}, {{number}} of {{total}}', place)
  const popup = <>
    <span role="status" className="sr-only">{said}</span>
    {open && (
    <div className="absolute bottom-full left-0 z-30 mb-2 w-[340px] rounded-14 border border-edge bg-surface p-2 shadow-lift-1">
      {matches.length === 0 ? (
        <>
          <div className="px-2.5 pb-1.5 pt-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{serverName ? t('People in {{server}}', { server: serverName }) : t('People in this server')}</div>
          <p className="px-2.5 py-2 text-sm text-muted">{serverName ? t('Nobody in {{server}} by that name.', { server: serverName }) : t('Nobody in this server by that name.')}</p>
        </>
      ) : (
        <ul role="listbox" id={listId} aria-label={serverName ? t('Mention in {{server}}', { server: serverName }) : t('Mention in this server')}>
          {matches.map((o, i) => {
            const head = i === 0 || matches[i - 1].kind !== o.kind && !(['everyone', 'here'].includes(matches[i - 1].kind) && ['everyone', 'here'].includes(o.kind))
            const m = o.kind === 'person' ? o.member : null
            const detail = m ? (m.id === me ? t('You') : duplicate(m) ? joined(m.joinedAt) : '') : o.kind !== 'person' ? o.sub : ''
            const role = m ? (m.isOwner ? masterTitle : m.role?.name) : null
            return (
              <li key={`${o.kind}:${o.id}`} role="none">
                {head && <div aria-hidden="true" className="px-2.5 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{heading(o.kind)}</div>}
                <div id={optionId(i)} role="option" aria-selected={i === active}
                  onMouseDown={(e) => { e.preventDefault(); choose(o) }} onMouseEnter={() => setActive(i)}
                  className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1 ${i === active ? 'bg-selected' : ''}`}>
                  {m ? <Avatar id={m.id} name={m.name} image={m.image} size={28} />
                    : o.kind === 'role' ? <span className="flex h-7 w-7 items-center justify-center"><span className="h-3 w-3 rounded-full" style={{ background: o.color ?? 'rgb(var(--faint))' }} /></span>
                    : <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-selected font-bold">@</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{m ? m.name : `@${o.name}`}</span>
                    {detail && <span className="block text-xs text-muted">{detail}</span>}
                  </span>
                  {role && <span className="text-xs text-muted">{role}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
    )}
  </>

  return { picked, setPicked, onKeyDown, comboboxProps, popup, startMention, track }
}
