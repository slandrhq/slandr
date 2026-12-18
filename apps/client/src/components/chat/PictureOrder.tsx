import { useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AttachmentInfo } from '@slandr/shared'
import { api } from '../../lib/api'
import { compareVersions, isDesktopCopy } from '../../lib/desktop'
import { useInstanceStore } from '../../stores/instanceStore'
import { useMessageStore } from '../../stores/messageStore'
import { willPlay } from './VideoPlayer'

/**
 * Changing the order of pictures (0.10.2, boards 18.48–18.53): one way for the new-post composer and for Edit. With a
 * pointer, drag a card (the others stay still; a bar shows where it will land); with the keyboard, ← and → (or Alt+↑
 * and Alt+↓) on its handle; on a touch screen, tap a card to pick it up and use the bar's Move earlier, Move later and
 * Make first. Every move is said in a polite live region, and the first card is marked First wherever it is.
 */
/** The first Slandr whose server takes a message's files in a new order (`PUT /api/attachments/order`) */
export const ORDER_SINCE = '0.10.2'

/**
 * Whether rearranging a posted message's pictures is offered (0.10.2 fix round 1, S5): always on the instance's own
 * pages, its own build; in the desktop app's copy of the client, which talks to instances back to 0.9.6, only when the
 * instance says it runs 0.10.2 or later (`/api/instance`). Elsewhere Edit keeps the alt text rows, as before.
 */
export const mayRearrange = (copy: boolean, instanceVersion: string | null | undefined) =>
  !copy || (!!instanceVersion && compareVersions(instanceVersion, ORDER_SINCE) >= 0)

export function useMayRearrange() {
  const version = useInstanceStore((s) => s.info?.version)
  return mayRearrange(isDesktopCopy(), version)
}

export interface OrderItem { key: string; video: boolean }

export function useReorder({ items, move, gallery, touch, onEnter, onEscape }: {
  items: OrderItem[]
  // Move the one at `from` so that it is at `to` (both indexes in `items`)
  move: (from: number, to: number) => void
  // A gallery post: the first is its picture in the gallery, and the words say so
  gallery: boolean
  touch: boolean
  // Enter and Escape on a handle (Edit: save and cancel, as anywhere in its box)
  onEnter?: () => void
  onEscape?: () => void
}) {
  const { t } = useTranslation()
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [pickedKey, setPicked] = useState<string | null>(null)
  const [said, setSaid] = useState('')
  const handles = useRef(new Map<string, HTMLElement>())
  // A handle moved by the keyboard keeps the keyboard where it went
  const refocus = useRef<string | null>(null)
  const n = items.length
  const indexOf = (key: string | null) => (key === null ? -1 : items.findIndex((x) => x.key === key))
  const picked = indexOf(pickedKey)
  const from = indexOf(dragging)
  useLayoutEffect(() => {
    const key = refocus.current
    if (!key) return
    refocus.current = null
    const el = handles.current.get(key)
    if (el && document.activeElement !== el) el.focus({ focusVisible: true } as FocusOptions)
  })

  // The same words said twice in a row are still said (a no-break space makes them new to the region)
  const say = (words: string) => setSaid((was) => (was === words ? `${words}\u00a0` : words))
  const go = (at: number, to: number, keepKeys = false) => {
    if (to < 0) return say(t('It’s already first.'))
    if (to >= n) return say(t('It’s already last.'))
    if (to === at || at < 0) return
    const item = items[at]
    move(at, to)
    const moved = item.video ? t('Video moved to {{number}} of {{total}}.', { number: to + 1, total: n }) : t('Picture moved to {{number}} of {{total}}.', { number: to + 1, total: n })
    const first = to === 0 ? (gallery ? t('It’s first now: the post’s picture in the gallery.') : t('It’s first now.')) : at === 0 ? t('The one after it is first now.') : ''
    say(first ? `${moved} ${first}` : moved)
    if (keepKeys) refocus.current = item.key
  }

  const label = (i: number) => {
    const { video } = items[i], number = i + 1, total = n
    if (i > 0) return video ? t('Video {{number}} of {{total}}. Left and right arrows move it', { number, total }) : t('Picture {{number}} of {{total}}. Left and right arrows move it', { number, total })
    if (gallery) return video ? t('Video {{number}} of {{total}}, first: the post’s picture in the gallery. Left and right arrows move it', { number, total }) : t('Picture {{number}} of {{total}}, first: the post’s picture in the gallery. Left and right arrows move it', { number, total })
    return video ? t('Video {{number}} of {{total}}, first. Left and right arrows move it', { number, total }) : t('Picture {{number}} of {{total}}, first. Left and right arrows move it', { number, total })
  }
  const pick = (key: string) => setPicked((p) => (p === key ? null : key))

  return {
    dragging, picked, said,
    /** What the handle on card `i` (First, or ⠿) needs */
    handle: (i: number) => {
      const key = items[i].key
      return {
        ref: (el: HTMLElement | null) => { if (el) handles.current.set(key, el); else handles.current.delete(key) },
        'aria-label': label(i),
        ...(touch ? { 'aria-pressed': picked === i, onClick: () => pick(key) } : { title: i === 0 && gallery ? `${t('The post’s picture in the gallery')} · ${t('Drag to move it, or use ← and →')}` : t('Drag to move it, or use ← and →') }),
        onKeyDown: (e: KeyboardEvent) => {
          const earlier = e.key === 'ArrowLeft' || (e.altKey && e.key === 'ArrowUp')
          const later = e.key === 'ArrowRight' || (e.altKey && e.key === 'ArrowDown')
          if (earlier || later) { e.preventDefault(); go(i, earlier ? i - 1 : i + 1, true) }
          else if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter() }
          else if (e.key === 'Escape' && onEscape) { e.preventDefault(); e.stopPropagation(); onEscape() }
        },
      }
    },
    /** A card's own events: dragged with a pointer, or tapped (its picture) to pick it up on a touch screen */
    card: (i: number) => {
      const key = items[i].key
      if (touch) return {}
      return {
        draggable: true,
        onDragStart: (e: DragEvent) => { setDragging(key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key) },
        onDragOver: (e: DragEvent) => {
          if (dragging === null) return
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          const gap = e.clientX < r.left + r.width / 2 ? i : i + 1
          if (gap !== dropAt) setDropAt(gap)
        },
        onDragEnd: () => { setDragging(null); setDropAt(null) },
      }
    },
    /** On the picture's area: a tap picks the card up on a touch screen */
    tap: (i: number) => (touch ? { onClick: () => pick(items[i].key) } : {}),
    /** The list's: a drop in a gap between cards lands where the bar is */
    list: {
      onDragOver: (e: DragEvent) => { if (dragging !== null) e.preventDefault() },
      onDrop: (e: DragEvent) => {
        if (dragging === null) return
        e.preventDefault()
        e.stopPropagation()
        if (dropAt !== null && from >= 0) go(from, dropAt > from ? dropAt - 1 : dropAt)
        setDragging(null)
        setDropAt(null)
      },
    },
    /** The bar in the gap where a dragged card will land: before card `i`, or after the last */
    bar: (i: number): ReactNode => {
      if (dragging === null || dropAt === null || dropAt === from || dropAt === from + 1) return null
      const before = dropAt === i, after = i === n - 1 && dropAt === n
      if (!before && !after) return null
      return <span aria-hidden="true" data-drop-place="" className={`pointer-events-none absolute -bottom-0.5 -top-0.5 z-[3] w-1 rounded-full bg-accent ${before ? '-left-2' : '-right-2'}`} />
    },
    /** A touch screen's bar for the picked-up card: what it is, and Move earlier, Move later and Make first (44 px) */
    moveBar: picked < 0 ? null : (
      <div role="group" aria-label={items[picked].video ? t('Video {{number}} of {{total}}', { number: picked + 1, total: n }) : t('Picture {{number}} of {{total}}', { number: picked + 1, total: n })}>
        <p className="mb-2 text-[13px] text-muted"><b className="font-semibold text-ink">{items[picked].video ? t('Video {{number}} of {{total}}', { number: picked + 1, total: n }) : t('Picture {{number}} of {{total}}', { number: picked + 1, total: n })}</b> · {t('tap it again to put it down')}</p>
        <div className="grid grid-cols-3 gap-2">
          {/* At an end a button stays where it is, faded, and says why when pressed, so the row never shifts */}
          <button type="button" aria-disabled={picked === 0} onClick={() => go(picked, picked - 1)} className={`h-11 rounded-pill border border-edge bg-surface px-2 text-sm font-semibold ${picked === 0 ? 'opacity-45' : 'hover:bg-hover'}`}>{t('Move earlier')}</button>
          <button type="button" aria-disabled={picked === n - 1} onClick={() => go(picked, picked + 1)} className={`h-11 rounded-pill border border-edge bg-surface px-2 text-sm font-semibold ${picked === n - 1 ? 'opacity-45' : 'hover:bg-hover'}`}>{t('Move later')}</button>
          {picked > 0 ? <button type="button" onClick={() => go(picked, 0)} className="h-11 rounded-pill border border-edge bg-surface px-2 text-sm font-semibold hover:bg-hover">{t('Make first')}</button> : <span />}
        </div>
      </div>
    ),
    /** Where each move is said */
    live: <p role="status" aria-live="polite" className="sr-only">{said}</p>,
  }
}

/** The classes a picked-up card's frame takes (a 2 px accent ring with a soft halo), or its edge otherwise */
export const pickedRing = (on: boolean) => (on ? 'border-accent shadow-[0_0_0_2px_rgb(var(--accent)),0_0_0_6px_rgb(var(--accent)/0.18)]' : 'border-line')

/** A list with `from` moved to `to` */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  const [one] = next.splice(from, 1)
  next.splice(to, 0, one)
  return next
}

/**
 * The files of a message that take part in its order in Edit: its pictures and videos (one still being prepared, and
 * one removed to make room, keep their place and can be moved), never a sealed file. Every other file keeps the place
 * it has.
 */
export const inStrip = (f: AttachmentInfo) => !f.encrypted && (f.image || !!f.video || willPlay(f) || (!!f.removed && /^(image|video)\//.test(f.contentType)))

/** The message's whole list of files with its strip in the order given: every other file stays in its slot */
export function fullOrder(files: AttachmentInfo[], strip: string[]): string[] {
  const here = new Set(files.filter(inStrip).map((f) => f.id))
  const ours = strip.filter((id) => here.has(id))
  // (one in the message that the order doesn't name yet goes after the rest)
  for (const f of files) if (here.has(f.id) && !ours.includes(f.id)) ours.push(f.id)
  let next = 0
  return files.map((f) => (here.has(f.id) ? ours[next++] : f.id))
}

/**
 * Saves a message's order (PUT /api/attachments/order, 0.10.2 S4): the whole list of its files. The answer is the
 * files as stored, drawn at once (everyone else hears message:files).
 */
export async function saveOrder(m: { id: string; channelId: string; parentId?: string | null; sensitive?: boolean }, ids: string[]) {
  const res = await api.put<{ attachments: AttachmentInfo[] }>('/api/attachments/order', { messageId: m.id, attachmentIds: ids })
  useMessageStore.getState().applyFiles({ id: m.id, channelId: m.channelId, parentId: m.parentId ?? null, attachments: res.attachments, sensitive: !!m.sensitive })
}
