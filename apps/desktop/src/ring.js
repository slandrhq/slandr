// A call ringing you (0.9.18, part two, board 18.20's sixth state): the window comes forward over what you were doing
// without taking the keyboard from it, its taskbar or dock button flashes, and the tray icon changes (tray.js), for
// as long as it rings. A window you're already looking at stays as it is: its page's own card rings. When the ring
// stops without being answered here, a window it brought out goes back where it was (the tray, or minimized), unless
// you came to it meanwhile.

// Per window, how it was when the ring began, and whether you came to it while it rang
const before = new WeakMap()

/**
 * What a ring does to the window, and what its end undoes. `win` is the BrowserWindow (or anything with its methods:
 * the unit test's stand-in). Returns what was done, for the debug bridge and the test. `answeredHere`: the ring
 * stopped because it was answered in this window.
 */
export function ringWindow(win, ringing, { answeredHere = false } = {}) {
  if (!win || win.isDestroyed?.()) return []
  const done = []
  if (ringing) {
    const was = { hidden: !win.isVisible(), minimized: win.isMinimized(), focused: false }
    before.set(win, was)
    if (was.hidden || was.minimized) {
      // Shown without being focused: whatever had the keyboard keeps it
      win.showInactive()
      done.push('shown')
    }
    if (!win.isFocused()) {
      // Over the other windows, still without the keyboard
      win.moveTop?.()
      win.flashFrame(true)
      done.push('flashing')
      win.once?.('focus', () => { was.focused = true })
    }
    return done
  }
  win.flashFrame(false)
  done.push('stopped')
  const was = before.get(win)
  before.delete(win)
  if (!was || answeredHere || was.focused || win.isFocused()) return done
  if (was.minimized) { win.minimize(); done.push('minimized') } else if (was.hidden) { win.hide(); done.push('hidden') }
  return done
}
