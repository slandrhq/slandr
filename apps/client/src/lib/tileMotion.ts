import { useEffect, useLayoutEffect, useRef, useState, type AnimationEvent } from 'react'
import type { VoiceParticipant } from '@slandr/shared'
import { useMotion } from './media'

/**
 * How a call's tiles move (0.9.13). Tiles are cards: one slides in from the
 * left when someone joins and out that way when they leave, underneath the
 * tiles that stay, and the others then glide to their new places. Nothing
 * else moves a tile: not a resize, not Grid or Speaker, not a share starting,
 * not the speaker changing. The two slides are CSS (tile-in and tile-out in
 * index.css, on `translate`); the glide is played here, on `transform`, so
 * one never cuts the other short. With Motion on Calm a tile fades in and out
 * where it stands and the others cut to their places; with it off (or the
 * device asking for less motion, until a choice is made) there is none of it.
 */

/** A tile to draw: the person, and whether it is on its way in or out. */
export interface Tile { p: VoiceParticipant; phase?: 'in' | 'out'; delay?: number }

// The same numbers as the two slides in index.css (--slow and --exit): an arrival takes 340 ms and a departure 200.
// What moves between two places takes 240 (--normal) and eases both ways (--ease-in-out)
const IN_MS = 340, OUT_MS = 200, MOVE_MS = 240
// A slide says when it has ended. One that never says (the tab was hidden, the animation was switched off) is taken as ended this long after its time
const LATE_MS = 250
const MOVE_EASE = 'cubic-bezier(.65, 0, .35, 1)'
// Several arriving together come in 40 ms apart, as Home's cards do; the ninth and any after it come together
const STAGGER_MS = 40, STAGGER_MOST = 8

// The call whose tiles have come in on this visit to its page. Tiles drawn again for it (Grid to Speaker,
// a share watched or stopped) are simply there. The call's page forgets it as it goes.
let seated: string | null = null
export const leftCallPage = () => { seated = null }

// `before`: everyone drawn ahead of them when they left, nearest last. They stay after the nearest of those still drawn
interface Leaving { p: VoiceParticipant; before: string[]; until: number }
type Coming = Record<string, { delay: number; until: number }>
interface Kept { key: string; ids: string[]; room: string[]; out: Leaving[]; coming: Coming; moves: number }
interface Box { x: number; y: number; w: number; h: number }

const arrive = (ids: string[], now: number, coming: Coming = {}) => {
  ids.forEach((id, i) => { const delay = Math.min(i, STAGGER_MOST) * STAGGER_MS; coming[id] = { delay, until: now + delay + IN_MS + LATE_MS } })
  return coming
}

// The list as drawn: everyone in it, and whoever is on their way out still where they stood, which is after the nearest
// of those who stood before them that is still drawn (`out` is in the order drawn, so one leaver can stand after another).
// A place kept as a number goes wrong when an earlier leaver has gone: the tile is drawn one place on, and a tile
// moved among its siblings starts its slide again
const seat = (people: VoiceParticipant[], out: Leaving[], coming: Coming) => {
  const tiles = people.map<Tile>((p) => (coming[p.userId] ? { p, phase: 'in', delay: coming[p.userId].delay } : { p }))
  for (const gone of out) {
    let at = 0
    for (let i = gone.before.length - 1; i >= 0 && !at; i--) at = tiles.findIndex((tile) => tile.p.userId === gone.before[i]) + 1
    tiles.splice(at, 0, { p: gone.p, phase: 'out' })
  }
  return tiles
}

// Take away the slides that have ended: someone who came in is simply there now, and someone who went out is gone,
// which is when the others move into the gap
const settled = (k: Kept, ended: (id: string, slide: 'tile-in' | 'tile-out', until: number) => boolean): Kept => {
  const out = k.out.filter((gone) => !ended(gone.p.userId, 'tile-out', gone.until))
  const coming = Object.fromEntries(Object.entries(k.coming).filter(([id, c]) => !ended(id, 'tile-in', c.until)))
  if (out.length === k.out.length && Object.keys(coming).length === Object.keys(k.coming).length) return k
  return { ...k, out, coming, moves: k.moves + (out.length < k.out.length ? 1 : 0) }
}

// Where an element is laid out on the page, whatever is moving it just now: offsets don't see a transform
function place(el: HTMLElement): Box {
  let x = 0, y = 0
  for (let at: HTMLElement | null = el; at; at = at.offsetParent as HTMLElement | null) { x += at.offsetLeft; y += at.offsetTop }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight }
}

/**
 * The tiles of one list of a call. `people` is who the list shows and `room`
 * everyone in the call by id, so that someone who only left the list (the
 * speaker taking the stage) isn't taken for someone who left the call. Draw
 * `tiles` (someone leaving stays in it until they have slid out, so count
 * them), each inside an element that wears `wrap(tile)` and has the person's
 * id as its key, and put `list` on the element that holds those.
 */
export function useTiles(call: string, people: VoiceParticipant[], room: string[]) {
  const motion = useMotion()
  const still = motion === 'off'
  const ids = people.map((p) => p.userId)
  const key = `${ids.join(' ')}|${room.join(' ')}`
  // On arriving at the call's page everyone comes in, one after another
  const [kept, setKept] = useState<Kept>(() => ({ key, ids, room, out: [], coming: seated === call || still ? {} : arrive(ids, Date.now()), moves: 0 }))
  useEffect(() => { seated = call }, [call])
  // The people as last drawn: someone who has left is drawn from this on their way out
  const last = useRef(people)

  let now = kept
  if (key !== kept.key) {
    const time = Date.now()
    const here = new Set(room), before = new Set(kept.room)
    // Someone on their way out who is back in the list is simply in it again
    const out = kept.out.filter((gone) => !ids.includes(gone.p.userId))
    const coming: Coming = {}
    for (const id of ids) if (kept.coming[id]) coming[id] = kept.coming[id]
    let moves = kept.moves
    if (!still) {
      // In neither the list nor the room now: they left
      const drawn = seat(last.current, kept.out, {}).map((tile) => tile.p.userId)
      for (const id of kept.ids) {
        const p = ids.includes(id) || here.has(id) ? undefined : last.current.find((x) => x.userId === id)
        if (p) out.push({ p, before: drawn.slice(0, Math.max(0, drawn.indexOf(id))), until: time + OUT_MS + LATE_MS })
      }
      // In the order drawn
      out.sort((a, b) => drawn.indexOf(a.p.userId) - drawn.indexOf(b.p.userId))
      // In the list now, and a moment ago in neither the list nor the room: they joined, and the others make room
      const joined = ids.filter((id) => !kept.ids.includes(id) && !before.has(id))
      arrive(joined, time, coming)
      if (joined.length) moves++
    }
    now = { key, ids, room, out, coming, moves }
    setKept(now)
  }

  // What the element around a tile wears. It is what moves, so the tile inside is never made again; someone leaving is a step
  // lower than the tiles that stay, and out of reach. Its own slide says when it has ended. `sizing`: how it sits in its list
  // (a CSS grid's cell wants min-w-0)
  const wrap = ({ p, phase, delay }: Tile, sizing = 'shrink-0') => ({
    'data-tile': p.userId,
    'aria-hidden': phase === 'out' || undefined,
    style: delay ? { animationDelay: `${delay}ms` } : undefined,
    onAnimationEnd: (e: AnimationEvent) => {
      const name = e.animationName
      if (e.target === e.currentTarget) setKept((k) => settled(k, (id, slide) => id === p.userId && slide === name))
    },
    className: `relative flex ${sizing} ${phase === 'out' ? 'pointer-events-none z-0 tile-out' : phase === 'in' ? 'z-[1] tile-in' : 'z-[1]'}`,
  })
  // And one clock for a slide that never says it ended
  const next = Math.min(Infinity, ...now.out.map((gone) => gone.until), ...Object.values(now.coming).map((c) => c.until))
  useEffect(() => {
    if (next === Infinity) return
    const timer = setTimeout(() => setKept((k) => settled(k, (_id, _slide, until) => until <= next)), Math.max(0, next - Date.now()))
    return () => clearTimeout(timer)
  }, [next])

  // The glide. Every tile's place is noted each time the list is drawn; when someone has joined or gone,
  // each tile that is somewhere else now starts from where it was and eases to where it is.
  const list = useRef<HTMLDivElement>(null)
  const seen = useRef({ boxes: new Map<string, Box>(), moves: now.moves, fits: false, coming: now.coming })
  const gliding = useRef(new WeakMap<HTMLElement, Animation>())
  useLayoutEffect(() => {
    last.current = people
    const el = list.current, was = seen.current.boxes, boxes = new Map<string, Box>()
    const tiles = el ? [...el.querySelectorAll<HTMLElement>(':scope > [data-tile]')] : []
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const tile of tiles) {
      // Someone on their way out is nobody: no focus, no click, nothing for a screen reader
      tile.inert = now.out.some((gone) => gone.p.userId === tile.dataset.tile)
      const box = place(tile)
      boxes.set(tile.dataset.tile!, box)
      left = Math.min(left, box.x); top = Math.min(top, box.y); right = Math.max(right, box.x + box.w); bottom = Math.max(bottom, box.y + box.h)
    }
    // A list with more tiles than it can show scrolls, and there they cut to their places
    const fits = !!el && right - left <= el.clientWidth && bottom - top <= el.clientHeight
    const glide = fits && seen.current.fits && now.moves !== seen.current.moves && motion === 'full'
    const came = seen.current.coming
    seen.current = { boxes, moves: now.moves, fits, coming: now.coming }
    if (!el || !glide) return
    for (const tile of tiles) {
      const id = tile.dataset.tile!
      const from = was.get(id), to = boxes.get(id)!
      if (!from || !to.w || !to.h || typeof tile.animate !== 'function') continue
      // Someone back before they had gone slides in at their new place: they don't also fly there from the old one
      if (now.coming[id] && !came[id]) continue
      // Where it is on screen: where it was laid out, moved by whatever glide is still playing on it
      const playing = gliding.current.get(tile)
      const at = playing?.playState === 'running' ? new DOMMatrixReadOnly(getComputedStyle(tile).transform) : null
      playing?.cancel()
      const w = from.w * (at?.a ?? 1), h = from.h * (at?.d ?? 1)
      const dx = from.x + from.w / 2 + (at?.e ?? 0) - (to.x + to.w / 2), dy = from.y + from.h / 2 + (at?.f ?? 0) - (to.y + to.h / 2)
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(w - to.w) < 1 && Math.abs(h - to.h) < 1) continue
      gliding.current.set(tile, tile.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${w / to.w}, ${h / to.h})` }, { transform: 'none' }], { duration: MOVE_MS, easing: MOVE_EASE }))
    }
  })

  return { list, tiles: seat(people, now.out, now.coming), wrap }
}
