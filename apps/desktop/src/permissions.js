// What an instance's pages may use (0.10.0 DA, S15 item 5, S106 a): judged by the frame that asks, not the page on
// top. The microphone, camera and screen only for the copy's own page (the main frame of the view of that instance, on
// one of the copy's paths), and only once the person said so for that instance; notifications and the clipboard for
// that page too, with no question (the page asks for them itself); full screen also for a frame in it (a video player).
// Everything else, and everything from any other page or frame, is refused. Plain JavaScript, no Electron, so its
// tests run in plain Node; main.js and share.js hand it what Electron says.
import { isClientPath } from './paths.js'

/** Asked once per instance (the answer kept in instances.json as `media`). */
export const MEDIA = new Set(['media', 'display-capture'])
/** The copy's page may have these without a question. */
const PAGE_ONLY = new Set(['notifications', 'clipboard-sanitized-write'])
/** …and this one also for a frame inside it. */
const FRAMES_TOO = new Set(['fullscreen'])

const originOf = (url) => { try { return new URL(url).origin } catch { return '' } }

/**
 * Is this address the copy's page of the instance at `origin`: http or https, that origin, a client path?
 * @param {string | undefined | null} url
 * @param {string | undefined | null} origin
 */
export function isCopyPage(url, origin) {
  let u
  try { u = new URL(String(url)) } catch { return false }
  return !!origin && (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === origin && isClientPath(u.pathname)
}

/**
 * What one permission request (or check) gets.
 * @param {object} ask
 * @param {string} ask.permission Electron's name for it
 * @param {string | null} ask.origin the instance the asking view is bound to (null for the welcome page or any other)
 * @param {string} ask.topUrl the address of that view's main frame
 * @param {string | undefined} ask.requestingUrl the address of the frame that asks (a check may carry only its origin)
 * @param {boolean} ask.isMainFrame whether the frame that asks is the main frame
 * @param {string} [ask.embeddingOrigin] for a check from a frame of another origin, the origin of the page around it
 * @returns {'grant' | 'refuse' | 'media'} 'media': the instance's answer about the microphone, camera and screen decides
 */
export function judge({ permission, origin, topUrl, requestingUrl, isMainFrame, embeddingOrigin }) {
  if (!origin || !isCopyPage(topUrl, origin)) return 'refuse'
  if (isMainFrame === true) {
    if (!isCopyPage(requestingUrl, origin)) return 'refuse'
    if (MEDIA.has(permission)) return 'media'
    return PAGE_ONLY.has(permission) || FRAMES_TOO.has(permission) ? 'grant' : 'refuse'
  }
  // A frame inside the copy's page: only full screen, and only when the page around it is the instance's
  if (!FRAMES_TOO.has(permission)) return 'refuse'
  if (embeddingOrigin != null && originOf(embeddingOrigin) !== origin) return 'refuse'
  return 'grant'
}

/** The kept answer as This computer shows it. */
export const mediaState = (inst) => (inst?.media === 'allowed' || inst?.media === 'refused' ? inst.media : 'ask')

/**
 * One question at a time, and one per instance however many requests wait for it (a call asks for the microphone and
 * the camera together; a page may ask twenty times at once). `read(id)` gives the instance as it is now (null once
 * removed), `ask(inst)` puts the question and resolves true for Allow; the answer is the caller's to keep.
 * @param {{ read: (id: string) => any, ask: (inst: any) => Promise<boolean> }} deps
 * @returns {(id: string) => Promise<boolean>}
 */
export function asker({ read, ask }) {
  const waiting = new Map()
  let queue = Promise.resolve()
  return (id) => {
    const inst = read(id)
    if (!inst) return Promise.resolve(false)
    const state = mediaState(inst)
    if (state !== 'ask') return Promise.resolve(state === 'allowed')
    let answer = waiting.get(id)
    if (!answer) {
      answer = queue
        .then(() => {
          // Answered while it waited its turn (another view of it, a reset), or removed
          const now = read(id)
          if (!now) return false
          const s = mediaState(now)
          return s === 'ask' ? ask(now).then((yes) => yes === true) : s === 'allowed'
        })
        .catch(() => false)
        .finally(() => waiting.delete(id))
      queue = answer.then(() => {}, () => {})
      waiting.set(id, answer)
    }
    return answer
  }
}
