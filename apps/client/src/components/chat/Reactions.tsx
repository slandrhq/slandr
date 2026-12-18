import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatMessage, ShownReaction } from '../../lib/types'
import { api } from '../../lib/api'
import { andList, labelList } from '../../lib/clock'
import { useAuthStore } from '../../stores/authStore'
import { useMessageStore } from '../../stores/messageStore'
import { useMenu } from '../layout/useMenu'
import { Sheet } from '../ui/Sheet'
import { Avatar } from '../ui/Avatar'
import { BoneRows, Bones, useSettle } from '../ui/Bones'
import { EmojiPicker } from './EmojiPicker'
import { useLooksOnly, useServerStore } from '../../stores/serverStore'
import { CustomEmoji } from './CustomEmoji'
import { CUSTOM_REACTION, customReaction } from '@slandr/shared'
import { useEmojiStore } from '../../stores/emojiStore'

interface Person { id: string; name: string; image: string | null }

/** Who reacted with this emoji, fetched once and kept. */
const whoCache = new Map<string, Promise<Person[]>>()
/**
 * Who reacted, for a reaction as a message shows it: the server's list, and (0.9.18) in an encrypted conversation the
 * people the devices counted, who the server doesn't know of. Only those asked of the server when it holds some.
 */
function whoOf(messageId: string, r: ShownReaction | undefined, emoji: string): Promise<Person[]> {
  if (!r?.sealedWho) return fetchWho(messageId, emoji)
  const sealed = r.sealedWho
  if (!r.serverCount) return Promise.resolve(sealed)
  return fetchWho(messageId, emoji).then((server) => [...server, ...sealed.filter((p) => !server.some((s) => s.id === p.id))])
}
function fetchWho(messageId: string, emoji: string) {
  const key = `${messageId}:${emoji}`
  let found = whoCache.get(key)
  if (!found) {
    found = api.get<{ people: Person[] }>(`/api/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`).then((r) => r.people)
    found.catch(() => whoCache.delete(key))
    whoCache.set(key, found)
    // A few seconds, then ask again: people come and go.
    setTimeout(() => whoCache.delete(key), 10_000)
  }
  return found
}

const smileyPlus = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <circle cx="11" cy="12" r="8" /><path d="M8 14s1.2 1.6 3 1.6 3-1.6 3-1.6M8.5 9.5h.01M13.5 9.5h.01M19 3v5M16.5 5.5h5" />
  </svg>
)

// On a phone each chip takes a tap 7 px above and below itself, 44 px in all, and the add chip 5 px each side too (0.9.13).
// The area is the chip's own, so a tap there is not one that missed (which opens the message's actions), and rows sit
// 14 px apart so two areas never meet. (The insets count from inside the chip's 1 px border.)
const reach = "relative before:absolute before:-inset-y-[8px] before:content-[''] md:before:hidden"

// The picker's size on screen (EmojiPicker: 372 px wide, about 412 tall, and the gap to the button).
const PICKER = { width: 372, height: 418 }

/** The box that cuts the picker off: the nearest ancestor that scrolls or clips (the message list), else the window. */
export function clipBox(el: HTMLElement) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(p)
    // A box that only cuts sideways (the chat's .chat-measure) is as tall as what is in it: the list around it is the box
    if (overflowX === 'clip' && overflowY === 'visible') continue
    if (overflowX !== 'visible' || overflowY !== 'visible') return p.getBoundingClientRect()
  }
  return new DOMRect(0, 0, window.innerWidth, window.innerHeight)
}

/**
 * "Add a reaction": the picker, by the button and inside the chat (0.9.5).
 * It used to open up and to the left always, which put most of it under the
 * channel list from the + beside a message's reactions, near the chat's left
 * edge.
 */
export function AddReaction({ message, className = '', label: given, children }: {
  message: ChatMessage; className?: string; label?: string; children?: React.ReactNode
}) {
  const { t } = useTranslation()
  const label = given ?? t('Add a reaction')
  const react = useMessageStore((s) => s.react)
  const serverId = useServerStore((s) => s.activeChannel?.serverId)
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  // Where the picker's corner goes, from the button's own corner
  const [place, setPlace] = useState({ left: 0, top: 0 })
  const toggle = () => {
    if (!open && ref.current) {
      const button = ref.current.getBoundingClientRect(), box = clipBox(ref.current)
      const width = Math.min(PICKER.width, window.innerWidth - 24)
      // Its right edge on the button's, as it always was, unless that crosses
      // the box's left edge: then as far left as fits (and never past the right).
      const left = Math.max(box.left + 8, Math.min(button.right - width, box.right - 8 - width))
      // Above the button, as it always was; below when only that fits; and
      // when neither does (a short window), wherever keeps it inside the box.
      const fitsAbove = button.top - PICKER.height >= box.top, fitsBelow = button.bottom + PICKER.height <= box.bottom
      const top = fitsAbove || !fitsBelow ? button.top - PICKER.height : button.bottom + 6
      const kept = Math.max(box.top, Math.min(top, box.bottom - PICKER.height))
      setPlace({ left: left - button.left, top: kept - button.top })
    }
    setOpen(!open)
  }
  // The picker closes behind a pick and the keyboard comes back to this button (K05), not to the page
  const picked = () => { setOpen(false); ref.current?.querySelector('button')?.focus({ preventScroll: true }) }
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={label} title={label} aria-expanded={open} onClick={toggle} className={className}>
        {children ?? smileyPlus}
      </button>
      {open && (
        <div className={`absolute z-40 ${place.top < 0 ? 'animate-from-bottom' : 'animate-from-top'}`} style={place}>
          <EmojiPicker label={t('Add a reaction')} serverId={serverId} onPick={(e) => { picked(); void react(message, e, true).catch(() => {}) }}
            onPickCustom={(e) => { picked(); void react(message, customReaction(e.id), true).catch(() => {}) }} />
        </div>
      )}
    </div>
  )
}

/**
 * A message's reactions (3.17): press one to add yours or take it away;
 * hover for who (right-click or hold for everyone); and a button to add
 * another: for those with Add reactions here (`canReact`). A reaction that's
 * already on the message is anyone's to add to (0.9.11).
 */
export function Reactions({ message, canReact, align = 'start' }: { message: ChatMessage; canReact: boolean; align?: 'start' | 'end' }) {
  const { t } = useTranslation()
  const react = useMessageStore((s) => s.react)
  const me = useAuthStore((s) => s.user?.id)
  // An instance Admin looking in read-only adds to no reaction: pressing one shows who reacted
  const looksOnly = useLooksOnly(useServerStore((s) => s.activeChannel?.serverId))
  const [titles, setTitles] = useState<Record<string, string>>({})
  const [whoFor, setWhoFor] = useState<string | null>(null)
  const [people, setPeople] = useState<Person[] | null>(null)
  const settling = useSettle(whoFor ? people !== null : true) // ready at rest: the sheet alone waits
  // Holding a reaction on a phone shows who (iPhones send no contextmenu for it).
  const held = useRef<{ timer: number; fired: boolean } | null>(null)
  const hold = (emoji: string) => ({
    onTouchStart: () => { held.current = { fired: false, timer: window.setTimeout(() => { if (held.current) held.current.fired = true; showWho(emoji) }, 500) } },
    onTouchEnd: (e: React.TouchEvent) => { if (held.current) { clearTimeout(held.current.timer); if (held.current.fired) e.preventDefault() } held.current = null },
    onTouchMove: () => { if (held.current) clearTimeout(held.current.timer) },
  })
  const list = message.reactions ?? []
  // A reaction you add pops once (0.9.13, board 15.6). `drawn` is what the message showed last: what it had when it
  // was first drawn appears without it, and so does what other people add, so a channel that opens with sixty
  // reactions plays nothing. Put on before the page is painted, so the chip is never seen at rest first.
  const drawn = useRef<Set<string> | null>(null)
  const [popped, setPopped] = useState<string[]>([])
  useLayoutEffect(() => {
    const now = (message.reactions ?? []).map((r) => r.emoji)
    const fresh = drawn.current ? (message.reactions ?? []).filter((r) => r.me && !drawn.current?.has(r.emoji)).map((r) => r.emoji) : []
    drawn.current = new Set(now)
    setPopped((was) => { const next = [...was.filter((e) => now.includes(e)), ...fresh]; return next.length === was.length && !fresh.length ? was : next })
  }, [message.reactions])
  if (!list.length || message.pending || message.failed || message.deleted) return null

  const describe = async (emoji: string) => {
    const found = await whoOf(message.id, list.find((r) => r.emoji === emoji), emoji).catch(() => null)
    if (!found?.length) return
    // Whoever reacted, you last (0.9.20: "you" in its own sentences; a deleted emoji is its own sentence too)
    const others = found.filter((p) => p.id !== me).map((p) => p.name)
    const withYou = others.length < found.length
    const name = reactionName(emoji)
    const text = !others.length
      ? (name ? t('you reacted with {{emoji}}', { emoji: name }) : t('you reacted with a deleted emoji'))
      : withYou
        ? (name ? t('{{people}} and you reacted with {{emoji}}', { people: labelList(others), emoji: name }) : t('{{people}} and you reacted with a deleted emoji', { people: labelList(others) }))
        : (name ? t('{{people}} reacted with {{emoji}}', { people: andList(others), emoji: name }) : t('{{people}} reacted with a deleted emoji', { people: andList(others) }))
    setTitles((was) => ({ ...was, [emoji]: text }))
  }
  const showWho = (emoji: string) => {
    setWhoFor(emoji)
    setPeople(null)
    void whoOf(message.id, list.find((r) => r.emoji === emoji), emoji).then(setPeople, () => setPeople([]))
  }

  return (
    <div className={`mt-[7px] flex flex-wrap items-center gap-x-1.5 gap-y-3.5 md:mt-1.5 md:gap-y-1.5 ${align === 'end' ? 'justify-end' : ''}`}>
      {list.map((r) => {
        const name = reactionName(r.emoji)
        return (
        <button
          key={r.emoji}
          type="button"
          aria-pressed={r.me}
          aria-label={name
            ? (r.me ? t('{{emoji}} {{count}}, including you', { emoji: name, count: r.count }) : t('{{emoji}} {{count}}', { emoji: name, count: r.count }))
            : (r.me ? t('a deleted emoji {{count}}, including you', { count: r.count }) : t('a deleted emoji {{count}}', { count: r.count }))}
          title={titles[r.emoji] ?? (name ? t('{{count}} reacted with {{emoji}}', { count: r.count, emoji: name }) : t('{{count}} reacted with a deleted emoji', { count: r.count }))}
          onMouseEnter={() => void describe(r.emoji)}
          onFocus={() => void describe(r.emoji)}
          onClick={(e) => { e.stopPropagation(); if (looksOnly) showWho(r.emoji); else void react(message, r.emoji, !r.me).catch(() => {}) }}
          onContextMenu={(e) => { e.preventDefault(); showWho(r.emoji) }}
          {...hold(r.emoji)}
          className={`${reach} flex h-[30px] items-center gap-1.5 rounded-pill border px-2.5 text-sm font-semibold transition-colors before:-inset-x-px disabled:cursor-default ${popped.includes(r.emoji) ? 'chip-pop' : ''} ${r.me
            ? 'border-accent/50 bg-accent-soft text-accent-ink'
            : 'border-line bg-surface text-ink-soft hover:border-edge enabled:hover:bg-hover'}`}
        >
          <ReactionEmoji emoji={r.emoji} size={18} />
          <span>{r.count}</span>
        </button>
        )
      })}
      {canReact && (
        <AddReaction message={message}
          className={`${reach} flex h-[30px] w-[34px] items-center justify-center rounded-pill border border-dashed border-edge text-muted before:-inset-x-[6px] hover:bg-hover hover:text-ink`} />
      )}
      {whoFor && (
        <Sheet label={t('Reacted with {{emoji}}', { emoji: whoFor })} onClose={() => setWhoFor(null)}>
          <div className="px-4 pb-2 font-display text-[22px] font-semibold">{t('Reactions')}</div>
          <div role="tablist" className="flex flex-wrap gap-1.5 border-b border-line px-3 pb-3">
            {list.map((r) => (
              <button key={r.emoji} role="tab" aria-selected={r.emoji === whoFor} onClick={() => showWho(r.emoji)}
                className={`flex h-11 items-center gap-1.5 rounded-pill border px-3.5 text-[15px] font-semibold md:h-9 ${r.emoji === whoFor ? 'border-accent/50 bg-accent-soft' : 'border-line'}`}>
                <ReactionEmoji emoji={r.emoji} size={20} />{r.count}
              </button>
            ))}
          </div>
          <ul className={`max-h-[50vh] overflow-y-auto px-2 py-1 ${settling ? 'settle-rows' : ''}`}>
            {people === null && (
              <li>
                <Bones label={t('Loading who reacted')}>
                  <BoneRows rows={Math.min(list.find((r) => r.emoji === whoFor)?.count ?? 2, 6)} lines={1} row="h-14 items-center gap-3 px-2" />
                </Bones>
              </li>
            )}
            {people?.map((p) => (
              <li key={p.id} className="flex h-14 items-center gap-3 px-2">
                <Avatar id={p.id} name={p.name} image={p.image} size={36} />
                <span className="flex-1 text-[15px] font-semibold">{p.id === me ? t('You') : p.name}</span>
                {p.id === me && !looksOnly && (
                  <button onClick={() => { void react(message, whoFor, false).catch(() => {}); setWhoFor(null) }}
                    className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{t('Remove yours')}</button>
                )}
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </div>
  )
}

/** A reaction's emoji: one emoji, or a server's own (0.7.7, "custom:<id>"). */
export function ReactionEmoji({ emoji, size }: { emoji: string; size: number }) {
  const { t } = useTranslation()
  const custom = CUSTOM_REACTION.exec(emoji)
  const known = useEmojiStore((s) => (custom ? s.byId[custom[1]] : undefined))
  if (!custom) return <span className="leading-none" style={{ fontSize: size - 2 }}>{emoji}</span>
  return known ? <CustomEmoji id={known.id} name={known.name} size={size} /> : <span className="text-xs text-muted">{t(':deleted:')}</span>
}

/** How a reaction reads aloud and in tooltips; null for a server's emoji since deleted ("a deleted emoji", said in whole sentences). */
function reactionName(emoji: string): string | null {
  const custom = CUSTOM_REACTION.exec(emoji)
  if (!custom) return emoji
  const known = useEmojiStore.getState().byId[custom[1]]
  return known ? `:${known.name}:` : null
}
