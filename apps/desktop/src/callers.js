// Who is asking the shell (0.10.0 DA, S42, S87): the bridge (bridge.js) answers a page only for what that kind of page
// may ask. A caller is the main frame of an instance's view, on a client path of the origin that view is bound to (not
// a prefix or a host match), or the app's own welcome page; a frame inside a page, a view that went to another
// address, a frame that's gone: nobody, and refused. Plain JavaScript, no Electron, so its tests run in plain Node;
// bridge.js hands it what Electron says.
import { isCopyPage } from './permissions.js'
import { hasOwnPages } from './marker.js'

/**
 * The kinds of page: `copy`, the app's own copy of the client (every instance by default, and the development client
 * under SLANDR_DEV_CLIENT); `network`, an instance's own pages (0.10.0 P1: its client has plugins, and the person chose
 * its own pages); `welcome`, the app's first-run page, which also adds an instance for an instance's own pages.
 */
export const KINDS = ['copy', 'network', 'welcome']

/**
 * An instance's pages, as its view is made (0.10.0 P1): its own (from the network) when the person chose them
 * (`pages: 'instance'` in instances.json; no switch in the app yet) and its client build says it has plugins (marker.js:
 * the boolean true, from a client of 0.10.0 or later); else the app's copy. A view keeps the kind it was made with for
 * as long as it lives (views.js): what's read later takes effect when the view is made again.
 */
export const pagesOf = (inst) => (inst?.pages === 'instance' && hasOwnPages(inst.client) ? 'network' : 'copy')

/**
 * Who sent a message.
 * @param {object} from
 * @param {string | null | undefined} from.frameUrl the address of the frame that sent it (none once it's gone)
 * @param {boolean} from.isMainFrame whether that frame is its view's main frame
 * @param {{ instanceId: string, origin: string, kind: string | null } | null} from.view the instance the sending view is
 *   bound to, and the kind of page that view was made to show (views.js's kindOf: 'copy' or 'network'; anything else is nobody)
 * @param {boolean} [from.welcome] whether the sending view is the app's welcome page
 * @returns {{ kind: 'copy' | 'network' | 'welcome', instanceId: string | null, origin: string | null } | null}
 */
export function callerOf({ frameUrl, isMainFrame, view, welcome = false }) {
  if (!frameUrl || isMainFrame !== true) return null
  if (welcome) {
    let u
    try { u = new URL(String(frameUrl)) } catch { return null }
    return u.protocol === 'slandr-app:' && u.host === 'welcome' ? { kind: 'welcome', instanceId: null, origin: null } : null
  }
  if (!view?.instanceId || !view.origin || !isCopyPage(frameUrl, view.origin)) return null
  if (view.kind !== 'copy' && view.kind !== 'network') return null
  return { kind: view.kind, instanceId: view.instanceId, origin: view.origin }
}

// What each kind may ask. `own`: about its own instance only (the bridge answers for that one); `all`: about any.
// An instance's own pages (0.10.0 P1, decision 3): its own state, window, theme and keys, the preferences it may set,
// the list of instances and switching between them, the app's own page for adding one, and removing its own instance
// once the app has asked; nothing that changes the computer (start at login, shortcuts, updates), adds or looks up
// an address, or acts on another instance.
const PAGES = { copy: 'own', network: 'own' }
const ALL = {
  // What the page reports or reads about itself
  'state:unread': PAGES, 'state:signed-in': PAGES, 'state:call': PAGES, 'state:ring': PAGES,
  'window:show': PAGES, 'window:holding': PAGES,
  // Read as any page starts (the preload asks for both at once, the welcome page too)
  'prefs:get': { ...PAGES, welcome: 'all' }, 'prefs:read': { ...PAGES, welcome: 'all' },
  'keys:backend': { ...PAGES, welcome: 'all' }, 'keys:backend-sync': { ...PAGES, welcome: 'all' },
  'share:caps-sync': { ...PAGES, welcome: 'all' },
  // A page's cameras and capture cards for its own next share (0.10.2): the pages that may share a screen at all
  'share:devices': PAGES,
  // The share's sound from the Windows 10 helper (0.10.2 win10-sound): a page saying it takes that sound, and stopping
  // its own share's (the bridge stops only the sender's own); no channel starts the helper, and its PID and mode are main's
  'share:sound-ready': PAGES, 'share:sound-stop': PAGES,
  'updates:get': PAGES, 'shortcuts:get': PAGES, 'startup:get': PAGES,
  // The view on screen only (the bridge checks which that is)
  'theme:set': { copy: 'own', network: 'own', welcome: 'all' },
  // The keychain: an instance's page, for its own instance (by the view's bound origin): the same records whichever
  // kind of page it is, so a change between the two keeps the device
  'keys:get': PAGES, 'keys:put': PAGES, 'keys:remove': PAGES, 'keys:removePrefix': PAGES,
  // The instances on this computer: names and addresses, and switching (an instance's own pages too, for its menu)
  'instances:list': { copy: 'all', network: 'all', welcome: 'all' },
  'instances:switch': { copy: 'all', network: 'all', welcome: 'all' },
  // Looking up and adding an address: the app's pages only; an instance's own pages open the app's own page for it
  'instances:probe': { copy: 'all', welcome: 'all' }, 'instances:add': { copy: 'all', welcome: 'all' },
  'instances:openAdd': { copy: 'all', network: 'all' },
  // The copy: its own without a question, another one only once the person says so in the app's own question (This
  // computer lists them all). An instance's own pages: their own only, and always after the app's own question
  'instances:remove': { copy: 'all', network: 'own' },
  // Whose pages an instance shows (0.10.0 P1 slice 3): the person's answer, given on the app's copy only (its strip, This
  // computer), for its own instance. An instance's own pages can't change it; they open the app's copy for it instead
  'instances:pages': { copy: 'own' }, 'instances:openAppPages': { network: 'own' },
  'media:list': { copy: 'all', network: 'own' }, 'media:reset': { copy: 'all' },
  // Preferences: which sections, below
  'prefs:set': { copy: 'all', network: 'own', welcome: 'all' },
  // The computer's: the copy only
  'startup:set': { copy: 'all' }, 'shortcuts:set': { copy: 'all' },
  'updates:check': { copy: 'all' }, 'updates:download': { copy: 'all' }, 'updates:restart': { copy: 'all' },
  // An answer, only from the page that was asked (the bridge checks which that is)
  'close:answer': { copy: 'own', network: 'own', welcome: 'own' }, 'link:answer': { copy: 'own', network: 'own', welcome: 'own' },
  // For the tests, in an unpackaged app only (the bridge registers them only then); never an instance's own pages
  'debug:tray': { copy: 'all', welcome: 'all' }, 'debug:link': { copy: 'all', welcome: 'all' }, 'debug:share': { copy: 'all', welcome: 'all' },
}
export const CHANNELS = Object.keys(ALL)

/**
 * May this caller ask on this channel at all? 'own' or 'all' (see above), or null: refused.
 * @param {string} channel
 * @param {ReturnType<typeof callerOf>} caller
 * @returns {'own' | 'all' | null}
 */
export function reach(channel, caller) {
  if (!caller || !Object.hasOwn(ALL, channel)) return null
  return ALL[channel][caller.kind] ?? null
}

/**
 * The preference sections each kind may set (shortcuts, startup and the repairs have their own ways, or none). An
 * instance's own pages (0.10.0 P1 fix round 1): the look (other instances' themes kept, ownThemesOnly) and the zoom,
 * not the computer's voice or notification settings, which every instance's copy uses (push to talk, the microphone,
 * notifications for all); those pages keep their own in their origin's storage (the client's devicePrefs.ts).
 */
export const PREF_SECTIONS = {
  copy: ['appearance', 'voice', 'notifications', 'closing', 'updates', 'zoom'],
  network: ['appearance', 'zoom'],
  welcome: ['appearance'],
}
/** The most a section may hold, as JSON: the look carries theme files (16 KB each, one per instance and one of the computer's). */
export const PREF_BYTES = { appearance: 1024 * 1024, default: 16 * 1024 }

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const size = (v) => { try { return JSON.stringify(v).length } catch { return Infinity } }

/**
 * May this caller set this section to this value? The zoom is a number (one of Appearance's steps, 0.25 to 5 at most);
 * every other section a plain object under its size.
 * @param {ReturnType<typeof callerOf>} caller
 * @param {unknown} section
 * @param {unknown} value
 */
export function maySetPref(caller, section, value) {
  if (!caller || !PREF_SECTIONS[caller.kind]?.includes(section)) return false
  if (section === 'zoom') return typeof value === 'number' && Number.isFinite(value) && value >= 0.25 && value <= 5
  return plain(value) && size(value) <= (PREF_BYTES[section] ?? PREF_BYTES.default)
}

/**
 * An instance's own page sets the look for every instance but can't change another instance's theme (the themes kept per
 * instance, by origin): those stay as they were.
 * @param {Record<string, unknown>} value what the page sent
 * @param {Record<string, unknown> | undefined} stored the look as kept now
 * @param {string} origin the page's instance
 */
export function ownThemesOnly(value, stored, origin) {
  const was = plain(stored?.instanceThemes) ? stored.instanceThemes : {}
  const sent = plain(value.instanceThemes) ? value.instanceThemes : {}
  const themes = { ...was }
  if (Object.hasOwn(sent, origin)) themes[origin] = sent[origin]
  else delete themes[origin]
  return { ...value, instanceThemes: themes }
}

/**
 * A question put to one page (the closing question, an unknown link): only that page's answer counts, and only once.
 * A second question replaces the first, which is answered `dropped`.
 * @template T
 * @param {T} dropped
 */
export function question(dropped) {
  let open = null
  return {
    /** @param {number} asked the id of the webContents asked @param {(answer: T) => void} resolve */
    ask(asked, resolve) { const was = open; open = { asked, resolve }; was?.resolve(dropped) },
    /** True when this was the page asked (and the answer is taken); false: nobody asked it, and nothing changes. */
    answer(from, value) {
      if (!open || open.asked !== from) return false
      const { resolve } = open
      open = null
      resolve(value)
      return true
    },
    pending: () => open?.asked ?? null,
  }
}

/** Where a global shortcut goes: the page in a call, or the one on screen when there's none; never every page. */
export const shortcutTarget = (inCall, onScreen) => inCall ?? onScreen ?? null

/**
 * The call that counts when more than one page reports one (0.10.0 P1 fix round 1): a call on the app's copy before one
 * an instance's own pages report (their code can report a call that isn't, to take push to talk and mute from a real
 * one elsewhere), else the first reported. The tray shows it, its menu acts on it, and the shortcuts go to it.
 * @param {Iterable<[string, { call?: object | null }]>} entries per instance id, what its page reported
 * @param {(instanceId: string) => number} rank lower first (bridge.js: 0 the copy, 1 an instance's own pages)
 */
export function firstCall(entries, rank) {
  let best = null, bestRank = Infinity
  for (const [id, s] of entries) {
    if (!s?.call) continue
    const r = rank(id)
    if (r < bestRank) { best = { instanceId: id, ...s.call }; bestRank = r }
  }
  return best
}

/**
 * How soon after the person's own click or tap in a page (never a key: read round 2) that page may switch the window to another instance, when
 * it's an instance's own (0.10.0 P1 fix round 1): the menu's switch comes a moment after its click; a switch the page
 * makes on its own, just before a click that then lands in the other instance, doesn't.
 */
export const GESTURE_MS = 1500
/** Whether the person used that page just now (the main process saw the input: views.js). */
export const usedJustNow = (lastInputAt, now = Date.now()) => typeof lastInputAt === 'number' && now - lastInputAt >= 0 && now - lastInputAt <= GESTURE_MS

/**
 * One log line per channel a minute, however many a page sends.
 * @param {() => number} [now]
 */
export function refusals(now = Date.now) {
  const last = new Map()
  return (channel) => {
    const t = now()
    if (last.has(channel) && t - last.get(channel) < 60_000) return false
    last.set(channel, t)
    return true
  }
}

/** Where a refused message came from, for the log: the frame's origin and path (never its query). */
export function whereFrom(url) {
  if (!url) return '(a frame that has gone)'
  try { const u = new URL(String(url)); return `${u.protocol === 'slandr-app:' ? `slandr-app://${u.host}` : u.origin}${u.pathname}`.slice(0, 160) } catch { return '(an address that isn’t one)' }
}
