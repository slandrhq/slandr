import { tk } from '@slandr/shared'
/**
 * Global shortcuts (0.9.7): a key binding as the desktop app stores it,
 * recorded from a KeyboardEvent on the This computer page. The shell binds it
 * the way the desktop allows (apps/desktop/src/shortcuts).
 */
export interface Binding { ctrl: boolean; shift: boolean; alt: boolean; super: boolean; key: string }
export type ShortcutName = 'talk' | 'mute' | 'deafen'
export const SHORTCUT_NAMES: ShortcutName[] = ['talk', 'mute', 'deafen']
// (marked for the catalog, translated where they're drawn)
export const SHORTCUT_LABELS: Record<ShortcutName, string> = { talk: tk('Push to talk'), mute: tk('Mute'), deafen: tk('Deafen') }

const PUNCT: Record<string, string> = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' }
const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'])

/** The key the shell knows the event by: letters and digits without their prefix, other codes as they are. */
function keyOf(code: string): string | null {
  if (MODIFIER_CODES.has(code) || !code) return null
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (/^(F\d{1,2}|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Tab|CapsLock|Enter|Backspace|Insert|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|Numpad\d|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide|NumpadDecimal|NumpadEnter|ScrollLock|Pause|PrintScreen)$/.test(code)) return code
  return null
}

/** The binding a key press makes, or null for a modifier alone or a key the shell can't bind. */
export function bindingFromEvent(e: KeyboardEvent): Binding | null {
  const key = keyOf(e.code)
  if (!key) return null
  return { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, super: e.metaKey, key }
}

/** "Ctrl+Shift+Space", for people. (The keys' names as keyboards print them: they stay as they are in every language.) */
export function describeBinding(b: Binding, platform?: string): string {
  const parts: string[] = []
  if (b.ctrl) parts.push('Ctrl')
  if (b.alt) parts.push('Alt')
  if (b.shift) parts.push('Shift')
  if (b.super) parts.push(platform === 'win32' ? 'Win' : 'Super')
  parts.push(PUNCT[b.key] ?? (b.key.startsWith('Numpad') ? 'Numpad ' + b.key.slice(6) : b.key.startsWith('Arrow') ? b.key.slice(5) : b.key))
  return parts.join('+')
}

export const sameBinding = (a: Binding | null | undefined, b: Binding | null | undefined) =>
  !!a && !!b && a.key === b.key && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt && a.super === b.super

/** Keys with no modifier that would also type: a warning, not a refusal. */
export const typesToo = (b: Binding) => !b.ctrl && !b.alt && !b.super && !/^F\d{1,2}$/.test(b.key) && !['ScrollLock', 'Pause', 'PrintScreen', 'Insert', 'CapsLock'].includes(b.key)
