// A key binding (0.9.7): modifiers and one key, as the page records it from
// a KeyboardEvent, and the three spellings the shell needs: Electron's
// accelerator, the desktop portal's trigger, and a keyboard hook's keycode.
//
// { ctrl: true, shift: true, alt: false, super: false, key: 'Space' }
// key is a KeyboardEvent.code-like name without the Key/Digit prefix:
// 'A'…'Z', '0'…'9', 'F1'…'F24', 'Space', 'Backquote', 'Minus', 'Equal',
// 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma',
// 'Period', 'Slash', 'Tab', 'CapsLock', 'Enter', 'Backspace', 'Insert',
// 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp'…, 'Numpad0'…,
// 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide',
// 'NumpadDecimal', 'NumpadEnter', 'ScrollLock', 'Pause', 'PrintScreen'.

const PUNCT = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' }
const ELECTRON_NAMES = { Space: 'Space', Tab: 'Tab', CapsLock: 'Capslock', Enter: 'Enter', Backspace: 'Backspace', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec', NumpadEnter: 'Enter', ScrollLock: 'Scrolllock', Pause: 'Pause', PrintScreen: 'PrintScreen' }
const PORTAL_NAMES = { Space: 'space', Tab: 'Tab', CapsLock: 'Caps_Lock', Enter: 'Return', Backspace: 'BackSpace', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'Page_Up', PageDown: 'Page_Down', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', NumpadAdd: 'KP_Add', NumpadSubtract: 'KP_Subtract', NumpadMultiply: 'KP_Multiply', NumpadDivide: 'KP_Divide', NumpadDecimal: 'KP_Decimal', NumpadEnter: 'KP_Enter', ScrollLock: 'Scroll_Lock', Pause: 'Pause', PrintScreen: 'Print', Backquote: 'grave', Minus: 'minus', Equal: 'equal', BracketLeft: 'bracketleft', BracketRight: 'bracketright', Backslash: 'backslash', Semicolon: 'semicolon', Quote: 'apostrophe', Comma: 'comma', Period: 'period', Slash: 'slash' }

export function isBinding(b) {
  return !!b && typeof b === 'object' && typeof b.key === 'string' && /^[A-Za-z0-9]{1,16}$/.test(b.key) && ['ctrl', 'shift', 'alt', 'super'].every((m) => typeof b[m] === 'boolean')
}

/** "Ctrl+Shift+Space", for people. */
export function describe(b) {
  const parts = []
  if (b.ctrl) parts.push('Ctrl')
  if (b.alt) parts.push('Alt')
  if (b.shift) parts.push('Shift')
  if (b.super) parts.push(process.platform === 'win32' ? 'Win' : 'Super')
  parts.push(PUNCT[b.key] ?? (b.key.startsWith('Numpad') ? 'Numpad ' + b.key.slice(6) : b.key.startsWith('Arrow') ? b.key.slice(5) : b.key))
  return parts.join('+')
}

/** Electron's accelerator, for globalShortcut (Windows, X11). */
export function toAccelerator(b) {
  const parts = []
  if (b.ctrl) parts.push('Ctrl')
  if (b.alt) parts.push('Alt')
  if (b.shift) parts.push('Shift')
  if (b.super) parts.push('Super')
  let key = ELECTRON_NAMES[b.key] ?? PUNCT[b.key] ?? b.key
  if (/^Numpad\d$/.test(b.key)) key = 'num' + b.key.slice(6)
  parts.push(key)
  return parts.join('+')
}

/** The GlobalShortcuts portal's trigger ("CTRL+SHIFT+space"): XKB key names. */
export function toPortalTrigger(b) {
  const parts = []
  if (b.ctrl) parts.push('CTRL')
  if (b.alt) parts.push('ALT')
  if (b.shift) parts.push('SHIFT')
  if (b.super) parts.push('LOGO')
  let key = PORTAL_NAMES[b.key]
  if (!key) {
    if (/^[A-Z]$/.test(b.key)) key = b.key.toLowerCase()
    else if (/^\d$/.test(b.key)) key = b.key
    else if (/^F\d{1,2}$/.test(b.key)) key = b.key
    else if (/^Numpad\d$/.test(b.key)) key = 'KP_' + b.key.slice(6)
    else key = b.key.toLowerCase()
  }
  parts.push(key)
  return parts.join('+')
}

/** The same binding? */
export const same = (a, b) => !!a && !!b && a.key === b.key && !!a.ctrl === !!b.ctrl && !!a.shift === !!b.shift && !!a.alt === !!b.alt && !!a.super === !!b.super
