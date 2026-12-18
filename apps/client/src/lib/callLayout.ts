/**
 * How a call lays out its tiles (0.9.13). The grid tries every column count
 * and keeps the one that gives the largest tile, so fewer people get bigger
 * tiles and a tall room is used as well as a wide one.
 */

/** A tile's size in px and the grid it makes. `scroll`: the room can't hold everyone at the smallest tile, so the grid scrolls. */
export interface TileFit { cols: number; rows: number; w: number; h: number; scroll: boolean }

// A tile never passes this: a bigger tile asks LiveKit for a bigger stream, and a larger card around one avatar is mostly empty
const MAX_W = 760, MAX_H = 540
// The smallest tile. With more people than fit at this size, the grid scrolls
const MIN_W = 160, MIN_H = 104
// The smallest in the call's short form (a window under 560 px high): two rows of these fit where the usual one fits once
const SHORT_W = 132, SHORT_H = 76
// A camera's own shape: a tile is never wider than this for its height
const WIDEST = 16 / 9

/**
 * The tiles for `n` people in a room of W x H px with `gap` between them.
 * A tile stays between 4:3 and 16:9 in a room wider than tall, and may stand
 * as tall as 4:5 in a room taller than wide (1080 x 1920, a phone). `short`
 * is the call's short form, which has a smaller smallest tile.
 */
export function fit(n: number, W: number, H: number, gap: number, short = false): TileFit {
  const min = short ? { w: SHORT_W, h: SHORT_H } : { w: MIN_W, h: MIN_H }
  const count = Math.max(1, n)
  const squarest = H > W ? 4 / 5 : 4 / 3
  // More columns than this and a tile is under the smallest width
  const most = Math.max(1, Math.floor((W + gap) / (min.w + gap)))
  let best: TileFit | null = null
  for (let cols = 1; cols <= Math.min(count, most); cols++) {
    const rows = Math.ceil(count / cols)
    let w = (W - gap * (cols - 1)) / cols
    let h = (H - gap * (rows - 1)) / rows
    // Too small before it's shaped: shaping only shrinks it
    if (w < min.w || h < min.h) continue
    if (w / h > WIDEST) w = h * WIDEST
    else if (w / h < squarest) h = w / squarest
    if (w > MAX_W) { h = (h * MAX_W) / w; w = MAX_W }
    if (h > MAX_H) { w = (w * MAX_H) / h; h = MAX_H }
    if (w < min.w || h < min.h) continue
    if (!best || w * h > best.w * best.h + 1) best = { cols, rows, w: Math.floor(w), h: Math.floor(h), scroll: false }
  }
  if (best) return best
  // Too many for the room: as many columns as the smallest tile allows, at 4:3 (16:9 in the short form, whose room is low), and the grid scrolls
  const w = Math.max(1, Math.floor((W - gap * (most - 1)) / most))
  return { cols: most, rows: Math.ceil(count / most), w, h: Math.max(min.h, Math.round(short ? (w * 9) / 16 : (w * 3) / 4)), scroll: true }
}

/** Between tiles: 16 px, 12 on a phone. */
export const tileGap = (desktop: boolean) => (desktop ? 16 : 12)

/** What a scrolling grid keeps back from the room's width: its scrollbar. */
export const SCROLL_ROOM = 10

/** Beside or under a picture (a share, or the speaker) the others are small: one row of these under it… */
export const STRIP_TILE = { w: 150, h: 100 }
/** …or one column beside it, as wide as the room left there, from 150 to 200 px, at 16:9. */
export const sideTile = (room: number) => {
  const w = Math.max(150, Math.min(200, Math.floor(room)))
  return { w, h: Math.round((w * 9) / 16) }
}

/** A picture on stage (a share, or the speaker) and where the others go. */
export interface StageFit {
  /** The picture, in px. */
  w: number; h: number
  /** The others: one column beside the picture, one row under it, a grid in what it leaves, or (the short form) at the picture's left with its controls at its right. */
  people: 'beside' | 'row' | 'grid' | 'sides'
  /** A tile of the column or the row (a grid sizes its own). */
  tile: { w: number; h: number }
  /** The bar under the picture: as wide as the picture and the column beside it, 640 px at least where the room has them. */
  bar: number
  /**
   * The short form only: what stands at each side of the picture. `w` is one side's width (both the same, so the picture is in the
   * middle) and `h` its height (the picture's, or the floor's under a picture lower than that). `names`: the people get a line each
   * with their name, else avatars three to a row. `scroll`: the room is lower than the picture's floor, and scrolls.
   */
  sides?: { w: number; h: number; names: boolean; scroll: boolean }
}

// Beside the picture: 16 px between it and the column, and the picture never wider than the room less 186 px
const SIDE_GAP = 16, SIDE_ROOM = 186
// Under it: one row of tiles and the 12 px above them
const ROW_ROOM = STRIP_TILE.h + 12
// The bar under a narrow picture keeps this width
const BAR_MIN = 640
// A pin gives way where it would leave the picture less than this much of the area the other place gives it
const PIN_KEEPS = 0.5

/**
 * A share or the speaker on stage in a room of W x H px. The picture keeps
 * its own shape (`ratio`, width over height) and is laid out twice, as large
 * as the room allows with the others beside it and with them under it: the
 * larger picture wins, unless `place` pins the others (Settings, Appearance)
 * and the pinned place keeps the picture at half of that area or more.
 * `bar` is what the bar under the picture takes with its gap (0 for the
 * speaker, who has none) and `gap` what lies between the rows.
 */
export function stageFit(W: number, H: number, ratio: number, { place, bar, gap }: { place: 'auto' | 'beside' | 'under'; bar: number; gap: number }): StageFit {
  const shape = (maxW: number, maxH: number) => {
    let h = Math.max(0, maxH), w = Math.round(h * ratio)
    if (w > maxW) { w = Math.max(0, maxW); h = Math.round(w / ratio) }
    return { w, h }
  }
  const beside = shape(W - SIDE_ROOM, H - bar)
  const under = shape(W, H - bar - ROW_ROOM)
  const bigger = beside.w * beside.h >= under.w * under.h ? 'beside' : 'under'
  const held = place === 'beside' ? beside : under, best = bigger === 'beside' ? beside : under
  const pinned = place !== 'auto' && held.w * held.h >= PIN_KEEPS * best.w * best.h
  if ((pinned ? place : bigger) === 'beside') {
    const tile = sideTile(W - SIDE_GAP - beside.w)
    return { ...beside, people: 'beside', tile, bar: beside.w + SIDE_GAP + tile.w }
  }
  // Under: a grid in what is left where the room is taller than wide and the picture leaves two rows of the smallest tile, else one row
  const rest = H - bar - under.h - gap
  return { ...under, people: H > W && rest >= 2 * MIN_H + gap ? 'grid' : 'row', tile: STRIP_TILE, bar: Math.min(W, Math.max(under.w, BAR_MIN)) }
}

/**
 * The call's short form (0.9.13, board 15.32): the call's pane, which is the
 * window less the app's 64 px top bar, is under this height in the computer's
 * layout. A window under 560 px high: a phone on its side, a browser with
 * something docked under it, half of a tall screen.
 */
export const SHORT_PANE = 496

// The picture is never lower than this where the height is what binds: the volume beside it keeps 60 px for its thumb to travel. Under it the room scrolls
const SHORT_FLOOR = 140
// A side is 108 px (three 32 px avatars 6 px apart; the volume, 20 px and the two symbols), up to 160 where the room has it, and 15 px from the picture
const SHORT_SIDE = 108, SHORT_SIDE_WIDE = 160, SHORT_SIDE_GAP = 15

/**
 * A share or the speaker on stage in the short form, in a room of W x H px.
 * The picture takes the room's height and stands in the middle; the others
 * are at its left and its own controls at its right, in two sides of one
 * width. Where the room is too narrow for two sides of 108 px the picture
 * gives way. `people` is how many stand at the left and `head` the height
 * over them (the share's name: 42 px, or 0 for the speaker): where a side is
 * 160 px and everyone has a line of 36 px, they get their names.
 */
export function shortFit(W: number, H: number, ratio: number, { people, head }: { people: number; head: number }): StageFit {
  let h = Math.max(H, SHORT_FLOOR), w = Math.round(h * ratio)
  let side = Math.min(SHORT_SIDE_WIDE, Math.floor((W - w) / 2) - SHORT_SIDE_GAP)
  if (side < SHORT_SIDE) {
    side = SHORT_SIDE
    w = Math.max(0, W - 2 * (SHORT_SIDE + SHORT_SIDE_GAP))
    h = Math.round(w / ratio)
  }
  // A picture lower than the floor (a very wide share in a narrow room) still has sides as high as the floor
  const high = Math.max(h, SHORT_FLOOR)
  const names = side >= SHORT_SIDE_WIDE && head + people * 38 - 2 <= high
  return { w, h, people: 'sides', tile: STRIP_TILE, bar: 0, sides: { w: side, h: high, names, scroll: high > H } }
}
