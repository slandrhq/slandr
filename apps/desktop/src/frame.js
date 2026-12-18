// Where the window's views go (0.10.2 fullscreen): the title strip on top and the page under it, or, in full screen
// (the window's own, F11, or a page's, a share's Full screen) the page alone over the whole window and the strip hidden
// with no height, so its drag region can't take the top of a full-screen page. Plain, so the tests run it without
// Electron (views.js lays out with it).

/** The strip's height: the title bar the app draws on Windows. */
export const STRIP = 30

/**
 * `strip`: whether the window has a strip at all (Windows); `full`: whether it's in full screen. Bounds are whole,
 * never negative pixels.
 * @param {{ width: number, height: number, strip: boolean, full: boolean }} size
 * @returns {{ strip: { visible: boolean, bounds: { x: number, y: number, width: number, height: number } }, page: { x: number, y: number, width: number, height: number } }}
 */
export function frameOf({ width, height, strip, full }) {
  const w = whole(width)
  const h = whole(height)
  if (!strip || full) return { strip: { visible: false, bounds: { x: 0, y: 0, width: w, height: 0 } }, page: { x: 0, y: 0, width: w, height: h } }
  const top = Math.min(STRIP, h)
  return { strip: { visible: true, bounds: { x: 0, y: 0, width: w, height: top } }, page: { x: 0, y: top, width: w, height: h - top } }
}

const whole = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0)
