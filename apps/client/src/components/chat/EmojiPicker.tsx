import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { BoneTiles, Bones } from '../ui/Bones'
import type { ServerEmoji } from '@slandr/shared'
import { useServerEmoji } from '../../stores/emojiStore'
import { useServerStore } from '../../stores/serverStore'
import { CustomEmoji } from './CustomEmoji'
import { whenIdle } from '../../lib/whenIdle'
import { TONE_SWATCHES, emojiNow, inTone, loadEmoji, recentEmoji, rememberEmoji, setSkinTone, skinTone, type EmojiData, type EmojiGroup, type EmojiItem } from '../../lib/emoji'

/**
 * Emoji to pick from (3.16): search, what you used lately, and every group,
 * with your skin tone. `onPick` gets the emoji; the caller decides whether
 * the picker then closes.
 *
 * It opens at once (0.9.16): the click's frame draws the search, the tabs,
 * Frequently used and the first group's rows in view; the rest is drawn in
 * idle time, a group at a time, or as it comes near the view, each group
 * holding its place until then so the scrollbar and the tabs' jumps are
 * right from the start. Pointing at an
 * emoji redraws only the name at the foot (`Pointed`), never the grid.
 */
const NO_EMOJI: ServerEmoji[] = []

/** The picker's size on screen, for placing it. */
export const EMOJI_PICKER = { width: 372, height: 412 }

// One row of the grid: nine buttons 38 px tall
const ROW = 38
const rowsOf = (n: number) => Math.ceil(n / 9) * ROW

type Pointed = EmojiItem | ServerEmoji | null
const isCustom = (p: Pointed): p is ServerEmoji => !!p && 'id' in p

/** What the pointer or the keyboard is on: a store of one, so only the foot listens. */
function pointedStore() {
  let now: Pointed = null
  const listeners = new Set<() => void>()
  return {
    get: () => now,
    set: (p: Pointed) => { if (p !== now) { now = p; listeners.forEach((l) => l()) } },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
  }
}
type PointedStore = ReturnType<typeof pointedStore>

/** What a button does, the same object for the picker's life so the grid never redraws for it. */
interface Actions { pick: (e: string) => void; pickCustom: (e: ServerEmoji) => void; point: (p: Pointed) => void }

const emojiButton = (item: EmojiItem, key: string, tone: number, act: Actions) => {
  const e = inTone(item, tone)
  return (
    <button key={key} type="button" aria-label={item.name} title={item.name} onClick={() => act.pick(e)}
      onMouseEnter={() => act.point(item)} onFocus={() => act.point(item)}
      className="flex h-[38px] items-center justify-center rounded-lg text-[22px] leading-none hover:bg-selected focus-visible:bg-selected">
      {e}
    </button>
  )
}
const customButton = (e: ServerEmoji, act: Actions) => (
  <button key={e.id} type="button" aria-label={`:${e.name}:`} title={`:${e.name}:`} onClick={() => act.pickCustom(e)}
    onMouseEnter={() => act.point(e)} onFocus={() => act.point(e)}
    className="flex h-[38px] items-center justify-center rounded-lg hover:bg-selected focus-visible:bg-selected">
    <CustomEmoji id={e.id} name={e.name} size={26} playing />
  </button>
)

const heading = 'px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-[.08em] text-muted'

/**
 * One group: its buttons once drawn, and before that its height, held (`head`: the rows drawn ahead of the rest, the
 * first group's that the picker opens on). Off screen a group isn't laid out or painted.
 */
const Group = memo(function Group({ group, tone, drawn, head = 0, act }: { group: EmojiGroup; tone: number; drawn: boolean; head?: number; act: Actions }) {
  const { t } = useTranslation()
  const items = drawn ? group.items : group.items.slice(0, head)
  return (
    <section data-group={group.id}>
      <h3 className={`${heading} pt-3`}>{t(group.name)}</h3>
      {items.length > 0 && (
        <div className="grid grid-cols-9 [content-visibility:auto]" style={{ containIntrinsicSize: `auto ${rowsOf(items.length)}px` }}>
          {items.map((i) => emojiButton(i, i.base, tone, act))}
        </div>
      )}
      {!drawn && <div data-later={group.id} style={{ height: rowsOf(group.items.length) - rowsOf(items.length) }} />}
    </section>
  )
})

// The first group's rows the picker opens showing (it shows about five), drawn with it; the rest of the group next
const OPENING_ROWS = 6

/** The server's own and Frequently used, drawn at once; then the groups. */
const Groups = memo(function Groups({ data, recent, custom, serverName, tone, drawn, act }: {
  data: EmojiData; recent: EmojiItem[]; custom: ServerEmoji[]; serverName: string; tone: number; drawn: ReadonlySet<number>; act: Actions
}) {
  const { t } = useTranslation()
  return (
    <>
      {custom.length > 0 && (
        <section data-group="server">
          <h3 className={`${heading} pt-2`}>{serverName}</h3>
          <div className="grid grid-cols-9">{custom.map((e) => customButton(e, act))}</div>
        </section>
      )}
      <section data-group="recent">
        <h3 className={`${heading} pt-2`}>{t('Frequently used')}</h3>
        <div className="grid grid-cols-9">{recent.map((i) => emojiButton(i, `r-${i.base}`, tone, act))}</div>
      </section>
      {data.groups.map((g, i) => <Group key={g.id} group={g} tone={tone} drawn={drawn.has(g.id)} head={i ? 0 : OPENING_ROWS * 9} act={act} />)}
    </>
  )
})

const Found = memo(function Found({ found, custom, query, tone, act }: { found: EmojiItem[]; custom: ServerEmoji[]; query: string; tone: number; act: Actions }) {
  const { t } = useTranslation()
  return found.length || custom.length
    ? <div className="grid grid-cols-9 pt-2">{custom.map((e) => customButton(e, act))}{found.map((i) => emojiButton(i, i.base, tone, act))}</div>
    : <p className="p-4 text-sm text-muted">{t('No emoji match “{{query}}”.', { query })}</p>
})

/** The foot: the emoji pointed at (or the first you used lately), with its name. */
function Foot({ store, fallback, tone, serverName }: { store: PointedStore; fallback: EmojiItem | null; tone: number; serverName: string }) {
  const { t } = useTranslation()
  const pointed = useSyncExternalStore(store.subscribe, store.get)
  const shown = pointed ?? fallback
  return (
    <div className="flex h-12 items-center gap-2.5 border-t border-line bg-hover/40 px-3.5" aria-hidden="true">
      {isCustom(shown) ? <>
        <CustomEmoji id={shown.id} name={shown.name} size={28} playing />
        <span className="min-w-0"><span className="block truncate text-sm font-semibold">:{shown.name}:</span><span className="block truncate text-xs text-muted">{serverName}{shown.animated ? ` · ${t('animated')}` : ''}</span></span>
      </> : shown && <><span className="text-2xl">{inTone(shown, tone)}</span><span className="truncate text-sm font-semibold">{shown.name}</span></>}
    </div>
  )
}

export function EmojiPicker({ onPick, onPickCustom, serverId, label, className = '' }: {
  onPick: (emoji: string) => void
  // A server's own emoji (0.7.7): shown first, for pickers in that server
  serverId?: string
  onPickCustom?: (emoji: ServerEmoji) => void
  label?: string
  className?: string
}) {
  const { t } = useTranslation()
  const custom = useServerEmoji(onPickCustom ? serverId : undefined) ?? NO_EMOJI
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? t('This server')
  const [data, setData] = useState<EmojiData | null>(emojiNow)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [tone, setTone] = useState(skinTone)
  const [toneOpen, setToneOpen] = useState(false)
  const [recent] = useState(recentEmoji)
  // The groups drawn whole so far (the first group's opening rows are drawn with the picker)
  const [drawn, setDrawn] = useState<ReadonlySet<number>>(() => new Set())
  const scroller = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [store] = useState(pointedStore)
  const latest = useRef({ onPick, onPickCustom })
  latest.current = { onPick, onPickCustom }
  const [act] = useState<Actions>(() => ({
    pick: (e) => { rememberEmoji(e); latest.current.onPick(e) },
    pickCustom: (e) => latest.current.onPickCustom?.(e),
    point: store.set,
  }))

  useEffect(() => {
    let live = true
    // Already here, usually (loaded ahead): then this changes nothing
    loadEmoji().then((d) => {
      if (!live) return
      setData(d)
    }, () => { if (live) setFailed(true) })
    search.current?.focus({ preventScroll: true })
    return () => { live = false }
  }, [])

  // The rest of the groups, one at a time when the page is idle
  useEffect(() => {
    const next = data?.groups.find((g) => !drawn.has(g.id))
    if (!next) return
    return whenIdle(() => setDrawn((d) => new Set(d).add(next.id)), 400)
  }, [data, drawn])

  // …or sooner, as one comes near the view (scrolling, a tab's jump, the keyboard)
  useEffect(() => {
    const root = scroller.current
    if (!root || !data || typeof IntersectionObserver === 'undefined') return
    const near = new IntersectionObserver((seen) => {
      const ids = seen.filter((s) => s.isIntersecting).map((s) => Number((s.target as HTMLElement).dataset.later))
      if (ids.length) setDrawn((d) => { const n = new Set(d); ids.forEach((id) => n.add(id)); return n })
    }, { root, rootMargin: '300px 0px' })
    root.querySelectorAll('[data-later]').forEach((el) => near.observe(el))
    return () => near.disconnect()
  }, [data, drawn])

  const q0 = query.trim().toLowerCase().replace(/^:|:$/g, '')
  const foundCustom = useMemo(() => (q0 ? custom.filter((e) => e.name.includes(q0.replace(/\s+/g, '_'))) : NO_EMOJI), [custom, q0])
  const found = useMemo(() => {
    if (!data || !q0) return null
    const words = q0.split(/\s+/)
    return data.groups.flatMap((g) => g.items).filter((i) => words.every((w) => i.words.includes(w))).slice(0, 90)
  }, [data, q0])

  const recentItems = useMemo(() => (data ? recent.map((e) => data.byEmoji.get(e)).filter((i): i is EmojiItem => !!i) : []), [data, recent])
  const jump = (id: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-group="${id}"]`)
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop - scroller.current.offsetTop
  }

  return (
    <div role="dialog" aria-label={label ?? t('Emoji')} className={`flex w-[372px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-edge bg-surface shadow-lift-1 ${className}`}
      onKeyDown={(e) => { if (e.key === 'Enter' && found?.[0] && e.target === search.current) { e.preventDefault(); act.pick(inTone(found[0], tone)) } }}>
      <div className="flex items-center gap-2 p-3 pb-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-pill border border-edge px-3 text-muted focus-within:border-accent">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <span className="sr-only">{t('Search emoji')}</span>
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search emoji')}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted" />
        </label>
        <div className="relative">
          <button type="button" aria-label={t('Skin tone')} aria-expanded={toneOpen} title={t('Skin tone')} onClick={() => setToneOpen(!toneOpen)}
            className="flex h-10 w-10 items-center justify-center rounded-pill text-xl hover:bg-hover">{TONE_SWATCHES[tone]}</button>
          {toneOpen && (
            <div role="group" aria-label={t('Skin tone')} className="absolute right-0 top-11 z-10 flex rounded-xl border border-edge bg-surface p-1 shadow-lift-1">
              {TONE_SWATCHES.map((s, i) => (
                <button key={s} type="button" aria-pressed={tone === i} aria-label={i ? t('Skin tone {{number}}', { number: i }) : t('No skin tone')}
                  onClick={() => { setTone(i); setSkinTone(i); setToneOpen(false) }}
                  className={`h-11 w-11 rounded-lg text-xl md:h-9 md:w-9 ${tone === i ? 'bg-selected' : 'hover:bg-hover'}`}>{s}</button>
              ))}
            </div>
          )}
        </div>
      </div>
      {!found && data && (
        <div role="tablist" aria-label={t('Emoji groups')} className="flex gap-0.5 border-b border-line px-2 pb-1.5">
          {custom.length > 0 && (
            <button type="button" role="tab" aria-selected="false" aria-label={serverName} title={serverName} onClick={() => jump('server')}
              className="flex h-11 flex-1 items-center justify-center rounded-lg hover:bg-hover md:h-[34px]"><CustomEmoji id={custom[0].id} name={custom[0].name} size={20} /></button>
          )}
          {[{ id: 'recent', name: t('Frequently used'), icon: '🕘' }, ...data.groups.map((g) => ({ id: String(g.id), name: t(g.name), icon: g.icon }))].map((g) => (
            <button key={g.id} type="button" role="tab" aria-selected="false" aria-label={g.name} title={g.name} onClick={() => jump(g.id)}
              className="h-11 flex-1 rounded-lg text-[17px] hover:bg-hover md:h-[34px]">{g.icon}</button>
          ))}
        </div>
      )}
      {/* On a phone the strip is 10 px taller (44), and the list gives them up: the picker's height is what places it. */}
      <div ref={scroller} className={`relative overflow-y-auto px-2 pb-2 ${!found && data ? 'h-[250px] md:h-[260px]' : 'h-[260px]'}`}>
        {failed && <p className="p-4 text-sm text-muted">{t('Couldn’t load the emoji. Check your connection and try again.')}</p>}
        {!data && !failed && <Bones label={t('Loading emoji')} className="pt-2"><BoneTiles tiles={36} grid="grid grid-cols-9 justify-items-center gap-y-2" tile="h-7 w-7" /></Bones>}
        {found && <Found found={found} custom={foundCustom} query={query} tone={tone} act={act} />}
        {/* Kept while searching, only hidden, so clearing the search draws nothing again */}
        {data && (
          <div hidden={!!found}>
            <Groups data={data} recent={recentItems} custom={custom} serverName={serverName} tone={tone} drawn={drawn} act={act} />
          </div>
        )}
      </div>
      <Foot store={store} fallback={recentItems[0] ?? null} tone={tone} serverName={serverName} />
    </div>
  )
}
