// A call ringing you (0.9.18, part two): the window comes forward without taking the keyboard, flashes its taskbar
// button, and stops flashing when it stops ringing; a window you're looking at is left alone; a window brought out for
// a ring goes back where it was (the tray, or minimized) when it ends unanswered, unless you came to it. ring.js on a
// stand-in window, so it runs anywhere (`npm test`); ring.e2e.mjs does it in the real app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ringWindow } from '../src/ring.js'

/** A stand-in BrowserWindow that writes down what was asked of it. */
function fakeWindow({ visible = true, minimized = false, focused = false } = {}) {
  const calls = []
  const listeners = {}
  const win = {
    calls,
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => minimized,
    isFocused: () => focused,
    showInactive: () => { calls.push('showInactive'); visible = true; minimized = false },
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
    hide: () => { calls.push('hide'); visible = false },
    minimize: () => { calls.push('minimize'); minimized = true },
    moveTop: () => calls.push('moveTop'),
    flashFrame: (on) => calls.push(`flashFrame:${on}`),
    once: (name, fn) => { listeners[name] = fn },
    // The person comes to the window while it rings
    comeTo: () => { focused = true; listeners.focus?.() },
    leave: () => { focused = false },
  }
  return win
}

test('hidden in the tray: shown without the keyboard, over the others, flashing', () => {
  const win = fakeWindow({ visible: false })
  assert.deepEqual(ringWindow(win, true), ['shown', 'flashing'])
  assert.deepEqual(win.calls, ['showInactive', 'moveTop', 'flashFrame:true'])
  assert.ok(!win.calls.includes('focus') && !win.calls.includes('show'), 'never takes the keyboard')
})

test('minimized: brought back up the same way', () => {
  const win = fakeWindow({ minimized: true })
  assert.deepEqual(ringWindow(win, true), ['shown', 'flashing'])
  assert.equal(win.calls[0], 'showInactive')
})

test('behind other windows: over them, flashing, not focused', () => {
  const win = fakeWindow({ visible: true, focused: false })
  assert.deepEqual(ringWindow(win, true), ['flashing'])
  assert.deepEqual(win.calls, ['moveTop', 'flashFrame:true'])
})

test('already the window you’re in: left alone (its page rings)', () => {
  const win = fakeWindow({ visible: true, focused: true })
  assert.deepEqual(ringWindow(win, true), [])
  assert.deepEqual(win.calls, [])
})

test('when it stops ringing, the flashing stops', () => {
  const win = fakeWindow({ visible: true })
  ringWindow(win, true)
  assert.deepEqual(ringWindow(win, false), ['stopped'])
  assert.equal(win.calls.at(-1), 'flashFrame:false')
})

test('out of the tray for a ring, not answered: back to the tray', () => {
  const win = fakeWindow({ visible: false })
  ringWindow(win, true)
  assert.deepEqual(ringWindow(win, false), ['stopped', 'hidden'])
})

test('minimized before the ring, not answered: minimized again', () => {
  const win = fakeWindow({ minimized: true })
  ringWindow(win, true)
  assert.deepEqual(ringWindow(win, false), ['stopped', 'minimized'])
})

test('you came to the window while it rang: it stays', () => {
  const win = fakeWindow({ visible: false })
  ringWindow(win, true)
  win.comeTo(); win.leave()
  assert.deepEqual(ringWindow(win, false), ['stopped'])
})

test('answered in this window: it stays', () => {
  const win = fakeWindow({ visible: false })
  ringWindow(win, true)
  assert.deepEqual(ringWindow(win, false, { answeredHere: true }), ['stopped'])
})

test('no window (closed while it rang): nothing', () => {
  assert.deepEqual(ringWindow(null, true), [])
})
