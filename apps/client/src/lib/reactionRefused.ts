import i18n from 'i18next'
import { tk } from '@slandr/shared'

/**
 * Why a reaction didn't go, in one of five sentences (0.10.0, react-toast): stores/messageStore's `react` puts the
 * reaction back and shows this as a toast (voiceStore's `say`, drawn by components/voice/VoiceNotices), once per refusal,
 * plain or sealed, adding or taking off. Marked with tk(): what shows it translates it. Two refusals say their own words
 * instead (OWN_CODES).
 */
export const REACTION_REFUSED = {
  /** Refused 403, whatever the code (a role without Add reactions, a timeout, the About not accepted, read-only) */
  notAllowed: tk('You can’t react here.'),
  /** Refused 429 */
  tooMany: tk('Too many reactions at once. Try again in a moment.'),
  /** Encrypted, and this device can't seal it yet: the 409 ENCRYPTED_ONLY retry didn't go sealed (the gate held it, or asked) */
  notReady: tk('Couldn’t add your reaction: encryption isn’t ready on this device yet.'),
  /** Anything else (offline, no answer, a 5xx, the message gone), adding */
  add: tk('Couldn’t add your reaction. Try again.'),
  /** Anything else, taking it off */
  remove: tk('Couldn’t remove your reaction. Try again.'),
} as const

/**
 * Refusals whose own words say it better than the five (decided 2026-11-20): the day's sealed limit (429 SEALED_LIMIT,
 * "…Try again tomorrow.") and the most different reactions a message takes (409 TOO_MANY_KINDS, "A message can have 20
 * different reactions at most."), in the instance's words, as it translated them
 */
// (1.0.0: and a reaction in an encrypted conversation, 409 ENCRYPTED_ONLY, whose words say to continue without encryption)
const OWN_CODES: Record<string, number> = { SEALED_LIMIT: 429, TOO_MANY_KINDS: 409, ENCRYPTED_ONLY: 409 }
/** The longest of those words shown as they are (English's are 72 and 51 characters) */
export const OWN_MAX = 160
/** An error thrown by this app whose message is the words to show (the sealed path's own count of different reactions) */
export const OWN_WORDS = Symbol('ownWords')

/** An error whose words are already on screen (the send gate's hold, which the box shows): no toast for it */
export const SAID = Symbol('said')
/** An error that means this device can't seal yet (no keys in this browser): the encryption sentence */
export const NOT_READY = Symbol('notReady')

/**
 * The words for a refused reaction, translated, or null when nothing more is to be said. Reads an ApiError by its shape
 * (`status`, `body.code`, its message: the instance's words), so it can be tested without the app's fetch.
 */
export function reactionRefusal(err: unknown, add: boolean): string | null {
  const e = (err && typeof err === 'object' ? err : {}) as { status?: unknown; message?: unknown; body?: { code?: unknown }; [SAID]?: boolean; [NOT_READY]?: boolean; [OWN_WORDS]?: boolean }
  if (e[SAID]) return null
  const code = typeof e.body?.code === 'string' ? e.body.code : undefined
  const own = e[OWN_WORDS] || (code !== undefined && OWN_CODES[code] === e.status)
  // (at most OWN_MAX characters: longer, the table's sentence for it, so a toast stays a toast, fix round 1)
  if (own && typeof e.message === 'string' && e.message.trim() && e.message.length <= OWN_MAX) return e.message
  const key = e[NOT_READY] ? REACTION_REFUSED.notReady
    : e.status === 403 ? REACTION_REFUSED.notAllowed
    : e.status === 429 ? REACTION_REFUSED.tooMany
    : e.status === 409 && code === 'ENCRYPTED_ONLY' ? REACTION_REFUSED.notReady
    : add ? REACTION_REFUSED.add : REACTION_REFUSED.remove
  return i18n.t(key)
}
