import type { InstanceInfo } from '@slandr/shared'

/**
 * The sign-up check with an outside provider (0.10.0 k4d): hCaptcha, while the instance's deploy/.env allows it and an
 * Admin chose it with their keys. Its widget runs in /sign-up-check.html (public/sign-up-check.js), in an iframe the
 * row sandboxes without allow-same-origin, so the provider's script can't read this app's storage or see the page; the
 * frame hands back only the token, by postMessage. Its origin is opaque ("null"), so a message is taken by its source
 * (the frame's own window), never by its origin.
 */
export type ShownCheck = 'altcha' | 'hcaptcha' | null
const SITE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const signUpCheckOf = (info: InstanceInfo | null | undefined) =>
  (info as { signUpCheck?: { kind?: unknown; siteKey?: unknown } | null } | null | undefined)?.signUpCheck

/**
 * Which check this app draws for the instance: Built in, hCaptcha (with a site key that reads as one), or none: Off, a
 * provider this app doesn't know, or an instance older than the check (its answer has no signUpCheck at all).
 */
export function shownCheck(info: InstanceInfo | null | undefined): ShownCheck {
  const c = signUpCheckOf(info)
  if (c?.kind === 'altcha') return 'altcha'
  if (c?.kind === 'hcaptcha' && typeof c.siteKey === 'string' && SITE_KEY.test(c.siteKey)) return 'hcaptcha'
  return null
}
export const providerSiteKey = (info: InstanceInfo | null | undefined) => {
  const k = signUpCheckOf(info)?.siteKey
  return typeof k === 'string' && SITE_KEY.test(k) ? k : null
}

/** The frame page's address: the provider, its site key, the app's own light or dark (not the system's) and language */
export function framePage(siteKey: string, theme: 'light' | 'dark', language: string) {
  const hash = new URLSearchParams({ provider: 'hcaptcha', sitekey: siteKey, theme, hl: language.slice(0, 12) })
  return `/sign-up-check.html#${hash.toString()}`
}

/** A token as the provider makes them (the server reads the same: lib/signUpCheck.ts) */
const TOKEN = /^[A-Za-z0-9._-]{1,8192}$/
export type FrameMessage =
  | { type: 'token'; token: string }
  | { type: 'ready' | 'expired' | 'open' | 'close' }
  | { type: 'error'; code: string }
  | { type: 'size'; width: number; height: number }
const TAG = 'sign-up-check'

/** A message from the frame page, read strictly: anything else is nothing */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== 'object') return null
  const m = data as Record<string, unknown>
  if (m.slandr !== TAG || typeof m.type !== 'string') return null
  switch (m.type) {
    case 'token': return typeof m.token === 'string' && TOKEN.test(m.token) ? { type: 'token', token: m.token } : null
    case 'ready': case 'expired': case 'open': case 'close': return { type: m.type }
    case 'error': return { type: 'error', code: typeof m.code === 'string' ? m.code.slice(0, 40) : 'widget' }
    case 'size': {
      const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 4000
      return ok(m.width) && ok(m.height) ? { type: 'size', width: Math.round(m.width as number), height: Math.round(m.height as number) } : null
    }
    default: return null
  }
}
/** What the row tells the frame: start over (its token was spent or refused) */
export const RESET = { slandr: TAG, type: 'reset' } as const
