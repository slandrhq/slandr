// Global shortcuts on Windows and X11 (0.9.7): a keyboard hook (uiohook-napi)
// sees every key the user presses and releases, whichever window has focus,
// so push to talk gets its release. Keys are matched here against the
// bindings; nothing else is looked at or kept.
import { EventEmitter } from 'node:events'

const MODS = { ctrl: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', super: 'metaKey' }

export class HookShortcuts extends EventEmitter {
  constructor() {
    super()
    this.hook = null
    this.keys = null
    this.bindings = {}
    this.down = new Set()
  }

  static available() {
    return process.platform === 'win32' || (process.platform === 'linux' && !process.env.WAYLAND_DISPLAY)
  }

  async connect() {
    if (this.hook) return
    const loaded = await import('uiohook-napi')
    const mod = loaded.default ?? loaded
    this.hook = mod.uIOhook
    this.keys = mod.UiohookKey
    this.hook.on('keydown', (e) => this.onKey(e, 'down'))
    this.hook.on('keyup', (e) => this.onKey(e, 'up'))
    this.hook.start()
  }

  keycodeOf(key) {
    const k = this.keys
    if (/^Numpad\d$/.test(key)) return k['Numpad' + key.slice(6)]
    const table = { Space: k.Space, Backquote: k.Backquote, Minus: k.Minus, Equal: k.Equal, BracketLeft: k.BracketLeft, BracketRight: k.BracketRight, Backslash: k.Backslash, Semicolon: k.Semicolon, Quote: k.Quote, Comma: k.Comma, Period: k.Period, Slash: k.Slash, Tab: k.Tab, CapsLock: k.CapsLock, Enter: k.Enter, Backspace: k.Backspace, Insert: k.Insert, Delete: k.Delete, Home: k.Home, End: k.End, PageUp: k.PageUp, PageDown: k.PageDown, ArrowUp: k.ArrowUp, ArrowDown: k.ArrowDown, ArrowLeft: k.ArrowLeft, ArrowRight: k.ArrowRight, NumpadAdd: k.NumpadAdd, NumpadSubtract: k.NumpadSubtract, NumpadMultiply: k.NumpadMultiply, NumpadDivide: k.NumpadDivide, NumpadDecimal: k.NumpadDecimal, NumpadEnter: k.NumpadEnter, ScrollLock: k.ScrollLock, Pause: k.Pause, PrintScreen: k.PrintScreen }
    return table[key] ?? k[key]
  }

  onKey(e, state) {
    for (const [name, b] of Object.entries(this.bindings)) {
      if (!b || e.keycode !== b.keycode) continue
      if (state === 'down') {
        // Modifiers are checked on the press; the release counts whatever they are then.
        const mods = Object.entries(MODS).every(([m, prop]) => !!b[m] === !!e[prop])
        if (!mods || this.down.has(name)) continue
        this.down.add(name)
        this.emit('shortcut', name, 'down')
      } else if (this.down.has(name)) {
        this.down.delete(name)
        this.emit('shortcut', name, 'up')
      }
    }
  }

  async bind(bindings) {
    await this.connect()
    this.bindings = {}
    const bound = {}
    for (const [name, b] of Object.entries(bindings)) {
      if (!b) continue
      const keycode = this.keycodeOf(b.key)
      if (keycode === undefined) continue
      this.bindings[name] = { ...b, keycode }
      bound[name] = ''
    }
    return bound
  }

  close() {
    try { this.hook?.stop() } catch { /* already stopped */ }
    this.hook = null
  }
}
