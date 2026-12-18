import type { Picked } from './mentions'

/*
 * What you typed and did not send is still there when you come back (0.9.13).
 *
 * A draft belongs to a place: a channel, a conversation or a group (the
 * channel's id), a thread, a forum post's replies or a page's discussion
 * ("thread:" and its first message's id). It is the box's text and the
 * people and roles picked in it as mentions (without them a restored
 * "@Name" would go out as plain words). Not the files waiting in the box,
 * which are taken back when you leave, and not an edit of a sent message.
 *
 * It lives on this device and nowhere else: in this page's memory, and in
 * the browser's storage under one key that names the account it belongs to.
 * The server never sees it and it does not follow you to another device.
 * Signing out forgets it, and so does deactivating or deleting the account
 * (stores/authStore.ts), a session found ended when the app starts, and another account signing in on this browser:
 * storage that names someone else is thrown away before anything is read from it.
 *
 * An encrypted conversation's draft is never written to storage, where it
 * would lie in the clear: it stays in this page's memory, so it is there as
 * you move about and gone when the page is loaded again. Until a
 * conversation is known to be one or the other, what is typed waits in
 * memory and storage is left as it is. What was typed while a conversation
 * was encrypted stays in memory too if it stops being (0.10.0): `underLock`.
 *
 * Nothing here draws anything: the box reads its draft once, as it is made,
 * and tells this module what it holds as that changes. Storage is written
 * a moment after the last change, never at every key. A write that fails
 * (storage full, a private window) is left alone: the draft is still in
 * memory. Two windows on the same place do not fight: each writes only the
 * places it changed, over what storage holds at that moment, so the last
 * one to type in a place is the one kept; a box that is already open keeps
 * its own words, and the other window's are there when the place is next
 * opened.
 */

export interface Draft { text: string; picked: Picked[]; underLock?: boolean }
interface Kept { t: string; m?: Picked[]; at: number; lock?: true }

const KEY = 'slandr.drafts'
// The message's own limit (packages/shared/src/schemas/message.ts; the box's maxLength)
const LONGEST = 4000
// The newest hundred, each for thirty days after it was last changed: storage is small and shared with the rest of
// the app, and words left for a month in a place not opened since are no longer something being written
const MOST = 100
const OLDEST = 30 * 86_400_000
// Storage is written this long after a change, at most once in that time
const WAIT = 500
// When this browser last signed out (0.9.18, 5d): a window that opened its drafts before then writes nothing more. A
// second window with something typed, closed before it heard of a sign-out in another, wrote the account's drafts
// back into storage as it went. Only a time, nothing of the account's.
const OUT = 'slandr.drafts.out'
let openedAt = 0
const outAt = () => { try { return Number(localStorage.getItem(OUT) ?? 0) || 0 } catch { return 0 } }
/** This window's drafts, gone from its memory (storage is someone else's to clear). */
function letGo() {
  clearTimeout(timer)
  timer = undefined
  owner = null
  device.clear()
  memory.clear()
  dirty.clear()
}

let owner: string | null = null
const device = new Map<string, Kept>()
const memory = new Map<string, Kept>()
// The places this window changed since it last wrote
const dirty = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

const isPicked = (p: unknown): p is Picked => !!p && typeof p === 'object' && typeof (p as Picked).id === 'string' && typeof (p as Picked).name === 'string'
  && ((p as Picked).kind === undefined || ['everyone', 'here', 'role'].includes((p as Picked).kind as string))

/** What storage holds for this account: nothing if it is unreadable, someone else's, or empty. */
function stored(): Map<string, Kept> {
  const out = new Map<string, Kept>()
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owner?: unknown; drafts?: unknown } | null
    if (!kept || kept.owner !== owner || !kept.drafts || typeof kept.drafts !== 'object') return out
    const since = Date.now() - OLDEST
    for (const [place, d] of Object.entries(kept.drafts as Record<string, Partial<Kept> | null>)) {
      if (!d || typeof d.t !== 'string' || !d.t.trim() || typeof d.at !== 'number' || d.at < since) continue
      out.set(place, { t: d.t.slice(0, LONGEST), at: d.at, ...(Array.isArray(d.m) && d.m.length && { m: d.m.filter(isPicked).slice(0, 50) }) })
    }
  } catch { /* unreadable: as if there were none */ }
  return out
}

function write() {
  clearTimeout(timer)
  timer = undefined
  if (!owner || !dirty.size) return
  // Signed out in another window since this one opened them: nothing goes back
  if (outAt() >= openedAt) return letGo()
  // Over what is there now, which another window may have written since this one last read it
  const all = stored()
  for (const place of dirty) {
    const mine = device.get(place)
    if (mine) all.set(place, mine)
    else all.delete(place)
  }
  const newest = [...all].sort((a, b) => b[1].at - a[1].at).slice(0, MOST)
  device.clear()
  for (const [place, d] of newest) device.set(place, d)
  try {
    if (newest.length) localStorage.setItem(KEY, JSON.stringify({ v: 1, owner, drafts: Object.fromEntries(newest) }))
    else localStorage.removeItem(KEY)
    dirty.clear()
  } catch { /* full, or a private window: the drafts stay in memory for this visit, and stay this window's to write, so the next write starts from them and not from a storage that never took them */ }
}

/** The account whose drafts these are. Storage that names another account is thrown away unread. */
function open(account: string) {
  if (owner === account) return
  clearTimeout(timer)
  timer = undefined
  owner = account
  openedAt = Math.max(Date.now(), outAt() + 1)
  device.clear()
  memory.clear()
  dirty.clear()
  try {
    const raw = localStorage.getItem(KEY)
    if (raw !== null && (JSON.parse(raw) as { owner?: unknown } | null)?.owner !== account) localStorage.removeItem(KEY)
  } catch { try { localStorage.removeItem(KEY) } catch { /* nothing to remove from */ } }
  for (const [place, d] of stored()) device.set(place, d)
}

/** What was left unsent in a place, for the box being made there. */
export function draftOf(account: string | undefined, place: string): Draft | null {
  if (!account) return null
  open(account)
  const d = memory.get(place) ?? device.get(place)
  return d?.t ? { text: d.t, picked: d.m ?? [], ...(d.lock && { underLock: true }) } : null
}

/**
 * What a place's box holds now: kept, or forgotten once it is empty (sent, or emptied by hand). `where`: 'device'
 * for a place whose words may be written to storage; 'memory' for an encrypted conversation, whose draft never is
 * (one written there before it was encrypted is removed); 'unknown' while a conversation has not said which it is:
 * memory only, and storage untouched until it is known. `underLock`: typed while the conversation was encrypted, so
 * it is 'memory' whatever the conversation says now.
 */
export function keepDraft(account: string | undefined, place: string, text: string, picked: Picked[], asked: 'device' | 'memory' | 'unknown', underLock = false) {
  // Signed out meanwhile (the box is on its way off the page), or never opened
  if (!account || account !== owner) return
  const where = underLock ? 'memory' : asked
  const mentioned = picked.filter((p) => text.includes(`@${p.name}`))
  const d: Kept | null = text.trim() ? { t: text.slice(0, LONGEST), at: Date.now(), ...(mentioned.length && { m: mentioned }), ...(underLock && { lock: true as const }) } : null
  if (where !== 'device') {
    if (d) memory.set(place, d)
    // Emptied while storage may not be touched: remembered as empty, or the stored one would be back at the next visit
    else if (where === 'unknown' && device.has(place)) memory.set(place, { t: '', at: Date.now() })
    else memory.delete(place)
    if (where === 'unknown' || !device.has(place)) return
    device.delete(place)
  } else {
    const was = device.get(place)
    memory.delete(place)
    if ((was?.t ?? '') === (d?.t ?? '') && JSON.stringify(was?.m ?? []) === JSON.stringify(d?.m ?? [])) return
    if (d) device.set(place, d)
    else device.delete(place)
  }
  dirty.add(place)
  timer ??= setTimeout(write, WAIT)
}

/** Signing out: nothing of this account's drafts stays, in memory or on the device. */
export function forgetDrafts() {
  letGo()
  try { localStorage.removeItem(KEY) } catch { /* nothing was kept there */ }
  try { localStorage.setItem(OUT, String(Date.now())) } catch { /* a window that can't read it can't write drafts either */ }
}

if (typeof window !== 'undefined') {
  // Another window of this account wrote: the places this one has not changed since follow it
  window.addEventListener('storage', (e) => {
    // Signed out in another window: this one's drafts go too, and nothing is written back
    if (e.key === OUT && owner) return letGo()
    if (e.key !== KEY || !owner) return
    const theirs = stored()
    for (const place of [...device.keys()]) if (!dirty.has(place) && !theirs.has(place)) device.delete(place)
    for (const [place, d] of theirs) if (!dirty.has(place)) device.set(place, d)
  })
  // The page is going (a reload, the tab closed, a phone putting the browser away): what waited is written now
  window.addEventListener('pagehide', write)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') write() })
}
