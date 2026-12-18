import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { ServerEmoji } from '@slandr/shared'
import { loadEmoji, type EmojiItem } from '../../lib/emoji'
import { CustomEmoji } from './CustomEmoji'

type Option = { kind: 'custom'; emoji: ServerEmoji } | { kind: 'unicode'; char: string; code: string }

/** ":sa" just before the caret, after a space or the start: what's being typed. */
function activeQuery(text: string, caret: number) {
  const m = /(?:^|\s):([a-z0-9_+-]{2,32})$/.exec(text.slice(0, caret))
  return m ? { start: caret - m[1].length - 1, query: m[1] } : null
}

/**
 * Emoji by name as you type (0.7.7): ":sa" offers the server's own emoji
 * first, then standard ones by their short names. Arrow keys choose, Enter
 * or Tab picks, Escape closes. The server's own goes in as :name: (a token
 * once sent); a standard one as itself.
 */
export function useEmojiAutocomplete({ input, text, setText, serverEmoji, serverName }: {
  input: RefObject<HTMLTextAreaElement>
  text: string
  setText: (text: string) => void
  serverEmoji: ServerEmoji[] | undefined
  serverName: string
}) {
  const { t } = useTranslation()
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [standard, setStandard] = useState<EmojiItem[] | null>(null)
  const listId = useId()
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
  // The standard emoji load the first time someone types ":xx".
  useEffect(() => { if (open && !standard) loadEmoji().then((d) => setStandard(d.groups.flatMap((g) => g.items)), () => {}) }, [open, standard])

  const matches: Option[] = []
  if (query) {
    const q = query.query
    for (const e of serverEmoji ?? []) if (e.name.startsWith(q) && matches.length < 5) matches.push({ kind: 'custom', emoji: e })
    // Each emoji once, and each short name once (some share one).
    const seen = new Set<string>(), codes = new Set<string>()
    for (const item of standard ?? []) {
      if (matches.length >= 8) break
      const code = item.words.split(' ').find((w) => /^[a-z0-9_+-]+$/.test(w) && w.startsWith(q) && !codes.has(w))
      if (code && !seen.has(item.base)) { seen.add(item.base); codes.add(code); matches.push({ kind: 'unicode', char: item.e, code }) }
    }
  }

  const choose = (o: Option) => {
    if (!query) return
    const before = text.slice(0, query.start)
    const after = text.slice(caret)
    const insert = o.kind === 'custom' ? `:${o.emoji.name}: ` : `${o.char} `
    setText(before + insert + after)
    const at = before.length + insert.length
    setCaret(at)
    pendingCaret.current = at
  }

  /** The keys that are the list's; true when it took the key. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || matches.length === 0) return false
    if (e.key === 'Escape') { e.preventDefault(); setDismissed(query!.start); return true }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return true }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return true }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[Math.min(active, matches.length - 1)]); return true }
    return false
  }
  const track = () => { const el = input.current; if (el) { setCaret(el.selectionStart ?? 0); setActive(0) } }
  const shown = open && matches.length > 0

  const popup = shown && (
    <div className="absolute bottom-full left-0 z-30 mb-2 w-[340px] max-w-[calc(100vw-24px)] rounded-14 border border-edge bg-surface p-2 shadow-lift-1">
      <div className="px-2.5 pb-1.5 pt-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Emoji matching :{{query}}', { query: query!.query })}</div>
      <ul role="listbox" id={listId} aria-label={t('Emoji matching {{query}}', { query: query!.query })}>
        {matches.map((o, i) => (
          <li key={o.kind === 'custom' ? o.emoji.id : o.char} id={`${listId}-${i}`} role="option" aria-selected={i === Math.min(active, matches.length - 1)}
            onMouseDown={(e) => { e.preventDefault(); choose(o) }} onMouseEnter={() => setActive(i)}
            className={`flex h-11 cursor-pointer items-center gap-3 rounded-lg px-2.5 ${i === Math.min(active, matches.length - 1) ? 'bg-selected' : ''}`}>
            {o.kind === 'custom'
              ? <><CustomEmoji id={o.emoji.id} name={o.emoji.name} size={26} playing /><span className="flex-1 truncate text-[15px] font-semibold">:{o.emoji.name}:</span><span className="text-xs text-muted">{serverName}</span></>
              : <><span className="w-[26px] text-center text-[22px] leading-none">{o.char}</span><span className="flex-1 truncate text-[15px]">:{o.code}:</span></>}
          </li>
        ))}
      </ul>
      <div className="px-2.5 pt-1 text-xs text-muted">{t('↑ ↓ to choose · Enter or Tab to pick · Esc to close')}</div>
    </div>
  )
  return { onKeyDown, track, popup, activeId: shown ? `${listId}-${Math.min(active, matches.length - 1)}` : undefined }
}
