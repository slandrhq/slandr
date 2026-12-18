import { tk } from '@slandr/shared'
import { normalizeEmoji } from '@slandr/shared'
import { whenIdle } from './whenIdle'

/*
 * Emoji for the picker (3.16): Unicode's list with names, search words and
 * skin tones (emojibase-data), loaded ahead once the app is idle. What
 * you used lately and your skin tone are remembered on this device.
 */

export interface EmojiItem {
  // As shown, in your skin tone where it has them
  e: string
  base: string
  name: string
  words: string
  // The five skin tones, lightest first, when it has them
  skins?: string[]
}
export interface EmojiGroup { id: number; name: string; icon: string; items: EmojiItem[] }

// (each group's name marked for the catalog, translated where the picker draws it)
const GROUPS: Record<number, [string, string]> = {
  0: [tk('Smileys and emotion'), '😀'], 1: [tk('People'), '👋'], 3: [tk('Animals and nature'), '🐻'], 4: [tk('Food and drink'), '🍔'],
  5: [tk('Travel and places'), '🚗'], 6: [tk('Activities'), '⚽'], 7: [tk('Objects'), '💡'], 8: [tk('Symbols'), '🔣'], 9: [tk('Flags'), '🏳️'],
}
const TONES = ['1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF']
export const TONE_SWATCHES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿']

interface Raw { unicode: string; label: string; group?: number; order?: number; tags?: string[]; hexcode: string; skins?: Raw[] }

export interface EmojiData { groups: EmojiGroup[]; byEmoji: Map<string, EmojiItem> }

let loading: Promise<EmojiData> | null = null
let loaded: EmojiData | null = null

/** The emoji, if they're here already (0.9.16): a picker that finds them draws its first frame with them. */
export const emojiNow = () => loaded

/**
 * The emoji, loaded ahead (0.9.16): once the app is signed in and idle after
 * starting, never in its first paint, so the first picker opened finds them.
 */
export function preloadEmoji(): () => void {
  let cancel = () => {}
  const timer = window.setTimeout(() => {
    cancel = whenIdle(() => { void loadEmoji().catch(() => { /* the picker tries again */ }) }, 5000)
  }, 1500)
  return () => { window.clearTimeout(timer); cancel() }
}

/** The emoji, grouped (once; later calls share the same data, and a failed load is tried again). */
export function loadEmoji() {
  loading ??= Promise.all([
    import('emojibase-data/en/compact.json'),
    import('emojibase-data/en/shortcodes/github.json'),
  ]).then(([compact, codes]) => {
    const list = (compact.default ?? compact) as unknown as Raw[]
    const shortcodes = (codes.default ?? codes) as unknown as Record<string, string | string[]>
    const groups = new Map<number, EmojiGroup>()
    const byEmoji = new Map<string, EmojiItem>()
    for (const raw of list.filter((r) => r.group !== undefined && GROUPS[r.group!]).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      const code = shortcodes[raw.hexcode]
      const short = Array.isArray(code) ? code : code ? [code] : []
      // Only the one-person skin tones (people pairs have many combinations).
      const skins = raw.skins && TONES.map((t) => raw.skins!.find((s) => s.hexcode.endsWith(t) && s.hexcode.split(t).length === 2)?.unicode)
      const base = normalizeEmoji(raw.unicode)
      const item: EmojiItem = {
        e: base, base, name: raw.label,
        words: [raw.label, ...(raw.tags ?? []), ...short].join(' ').toLowerCase(),
        skins: skins && skins.every(Boolean) ? (skins as string[]).map(normalizeEmoji) : undefined,
      }
      const g = groups.get(raw.group!) ?? { id: raw.group!, name: GROUPS[raw.group!][0], icon: GROUPS[raw.group!][1], items: [] }
      g.items.push(item)
      groups.set(raw.group!, g)
      byEmoji.set(item.base, item)
      item.skins?.forEach((s) => byEmoji.set(s, item))
    }
    loaded = { groups: [...groups.values()].sort((a, b) => a.id - b.id), byEmoji }
    return loaded
  }, (err: unknown) => { loading = null; throw err })
  return loading
}

const RECENT_KEY = 'slandr.emoji.recent'
const TONE_KEY = 'slandr.emoji.tone'
const STARTERS = ['👍', '❤️', '😂', '🎉', '🔥', '🙏', '👀', '✅', '💯']

/** What you picked lately (most recent first), starting with some common ones. */
export function recentEmoji(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    if (Array.isArray(saved) && saved.every((s) => typeof s === 'string')) return [...new Set([...saved.map(normalizeEmoji), ...STARTERS])].slice(0, 18)
  } catch { /* storage off: the starters */ }
  return STARTERS
}
export function rememberEmoji(e: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 18))) } catch { /* not remembered */ }
}

/** 0: no skin tone; 1–5: lightest to darkest. */
export function skinTone(): number {
  try { const n = Number(localStorage.getItem(TONE_KEY)); return n >= 0 && n <= 5 ? n : 0 } catch { return 0 }
}
export function setSkinTone(n: number) {
  try { localStorage.setItem(TONE_KEY, String(n)) } catch { /* not remembered */ }
}

/** An emoji in your skin tone, if it has them. */
export const inTone = (item: EmojiItem, tone: number) => (tone && item.skins ? item.skins[tone - 1] : item.base)
