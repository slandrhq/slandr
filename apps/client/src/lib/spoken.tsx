import i18n from 'i18next'
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { useAuthStore } from '../stores/authStore'
import { plainText } from './mentions'
import type { MentionRef } from './types'

/*
 * What Slandr says aloud (0.9.13, the accessibility audit's L01 to L03).
 *
 * One polite live region for the whole app, always on the page and empty
 * until there is something to say, so a screen reader speaks what is put in
 * it (a region that arrives with its words already in it is not always read).
 * It is given: a new message in the channel being read (who and what; a
 * stage's chat beside its stage is read too), a
 * mention or a direct message somewhere else (who and where, never the
 * words), someone joining or leaving your call, and every toast (the save
 * bar's two lines among them). Nothing else: the message lists are no longer
 * live regions of their own, and a toast is marked as not live itself.
 *
 * Lines that come within a moment of each other are spoken as one, so a
 * burst of messages is not read one on top of the other. "Spoken updates"
 * on the account (Accessibility) turns off the first kind, the one that can be
 * noisy; the others are what the screen shows a sighted person unasked.
 */

// Lines wait this long for company, and never longer than this from the first
const WAIT = 500, LONGEST = 1500
let pending: string[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let since = 0

const useSpoken = create<{ text: string; n: number }>(() => ({ text: '', n: 0 }))

function flush() {
  timer = undefined
  const lines = pending
  pending = []
  if (!lines.length) return
  // Each line a sentence of its own; a long burst is its first two and a count
  const ended = (l: string) => (/[.!?…]$/.test(l) ? l : `${l}.`)
  const text = lines.length <= 3 ? lines.map(ended).join(' ') : i18n.t('{{lines}} And {{count}} more.', { lines: lines.slice(0, 2).map(ended).join(' '), count: lines.length - 2 })
  useSpoken.setState((s) => ({ text, n: s.n + 1 }))
}

/** Say a line through the app's live region. */
export function say(text: string) {
  const line = text.trim()
  if (!line) return
  const now = Date.now()
  if (!pending.length) since = now
  pending.push(line)
  clearTimeout(timer)
  timer = setTimeout(flush, Math.max(0, Math.min(WAIT, since + LONGEST - now)))
}

// A list that is read where it stands without being the channel on screen: a stage's chat, beside its stage. (A stage
// is not the app's "active channel": that would also change what counts as unread and what notifies there.) Each
// such list says so while it is on the page, and a message arriving in its channel is then one "in the channel
// being read", as long as the list shows: below 1024 px the stage's chat is drawn hidden until it is opened.
const readToo = new Map<HTMLElement, string>()
/** For such a list's scroller: its channel is being read while this element shows. Gives back what takes it out again. */
export function readHere(el: HTMLElement, channelId: string) {
  readToo.set(el, channelId)
  return () => { readToo.delete(el) }
}
/** Whether a list that says it is read where it stands is showing this channel now. */
export const readingToo = (channelId: string) => [...readToo].some(([el, id]) => id === channelId && el.getClientRects().length > 0)

/** Whether new messages in the channel being read are spoken: the account's "Spoken updates", on unless turned off. */
export const speaksMessages = () => useAuthStore.getState().user?.speakMessages !== false

// Each host's region (a closed root cannot be asked for again)
const regions = new WeakMap<HTMLElement, HTMLElement>()
// A line stays this long, then the region is empty again: someone reading the page from its top does not meet an old one
const KEPT = 7000

/**
 * The region itself: mounted once, over every page. Its words are a copy of
 * what the page already shows, so they are kept out of the page's own text,
 * in a closed shadow root: a screen reader reads through it (the region is in
 * the accessibility tree like any other), while a search of the page's text,
 * a selection, or a test looking a message up by its words finds the message
 * and not its echo. What was last said is on the host as data-said.
 */
export function Spoken() {
  const host = useRef<HTMLDivElement>(null)
  const { text, n } = useSpoken()
  useEffect(() => {
    const el = host.current
    if (!el) return
    let region = regions.get(el)
    if (!region) {
      region = document.createElement('div')
      region.setAttribute('aria-live', 'polite')
      region.setAttribute('aria-atomic', 'true')
      el.attachShadow({ mode: 'closed' }).appendChild(region)
      regions.set(el, region)
    }
    const live = region
    // Emptied for a frame between two lines, so the same words twice are spoken twice
    live.textContent = ''
    el.dataset.said = ''
    if (!text) return
    // (kept from when it is put there: a hidden tab draws no frame, and its line waits for the tab, then has its time)
    let over: ReturnType<typeof setTimeout> | undefined
    const id = requestAnimationFrame(() => { live.textContent = text; el.dataset.said = text; over = setTimeout(() => { live.textContent = ''; el.dataset.said = '' }, KEPT) })
    return () => { cancelAnimationFrame(id); clearTimeout(over) }
  }, [text, n])
  return <div ref={host} data-spoken="" className="sr-only" />
}

/** A message as one spoken line: its words, or what it carries when it has none. */
export function spokenText(m: { content: string; mentions?: MentionRef[]; attachments?: unknown[]; poll?: unknown; forward?: unknown }) {
  const words = m.content ? plainText(m.content, m.mentions, new Map()) : ''
  if (words.trim()) return words.length > 240 ? `${words.slice(0, 240)}…` : words
  // (what a message is when it has no words: a phrase that stands after its author's name, "Mara: a poll")
  if (m.poll) return i18n.t('a poll')
  if (m.forward) return i18n.t('a forwarded message')
  // (its own context: "a file" is this line's singular, where a count elsewhere says "1 file")
  if (m.attachments?.length) return i18n.t('{{count}} files', { count: m.attachments.length, context: 'spoken', defaultValue_one: 'a file' })
  return i18n.t('a message')
}
