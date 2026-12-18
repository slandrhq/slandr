import { api } from './api'
import { desktop } from './desktop'

/**
 * This device's mark (0.9.18, part four: ban evasion): a random id made once on each device and kept in the browser's
 * storage, and in the desktop app also in the system keychain (so clearing the page's storage doesn't change it). It
 * goes to the instance as the app starts signed in, after signing in, and as you join a server; the instance keeps
 * only an HMAC of it on that session, and reads it only if the account is banned or joins a server. It identifies the
 * device to this instance alone: nothing else ever sees it.
 */

const KEY = 'slandr:device-mark'
const valid = (m: unknown): m is string => typeof m === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(m)

function fresh() {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromPage() {
  try { const m = localStorage.getItem(KEY); return valid(m) ? m : null } catch { return null }
}
function toPage(mark: string) {
  try { localStorage.setItem(KEY, mark) } catch { /* a private window: the mark lasts as long as the page */ }
}

async function read(): Promise<string> {
  const page = fromPage()
  // The desktop app's keychain is the one that lasts; the page's copy goes into it the first time (an older app has no
  // place for it and says no, so the page's copy is the mark)
  if (desktop && desktop.keys.backend !== 'none') {
    try {
      const kept = await desktop.keys.get('device', 'mark')
      if (valid(kept)) { if (kept !== page) toPage(kept); return kept }
      const mark = page ?? fresh()
      await desktop.keys.put('device', 'mark', mark)
      toPage(mark)
      return mark
    } catch { /* the keychain didn't answer: the page's copy */ }
  }
  if (page) return page
  const mark = fresh()
  toPage(mark)
  return mark
}

let mine: Promise<string> | null = null
/** This device's mark, made the first time it's asked for. */
export const deviceMark = () => (mine ??= read())

/** This device's mark for a join's request body: { deviceMark }, or nothing when it can't be had. */
export async function withDeviceMark<T extends object>(body?: T): Promise<T & { deviceMark?: string }> {
  const mark = await deviceMark().catch(() => null)
  return { ...(body ?? ({} as T)), ...(mark && { deviceMark: mark }) }
}

/** Tell the instance this session's device: as the app starts signed in, and after each sign-in. */
export function sendDeviceMark() {
  void deviceMark().then((mark) => api.send('/api/users/me/device', { mark })).catch(() => { /* nothing waits on it */ })
}
