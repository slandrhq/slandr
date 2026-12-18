import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { useTouch } from '../../lib/media'
import { focusMessage } from '../../lib/messageKeys'

/*
 * Where the keyboard lands (0.9.13, the accessibility audit's K03 and K04).
 *
 * Opening a channel or a conversation puts the keyboard in the message box;
 * every other page puts it on its heading, so a screen reader starts at the
 * page's name and Tab starts from there, not from the top of the window.
 * Not when the person is typing somewhere (a search box), when a dialog is
 * up, nor when the page was opened by a link to a message: the message takes
 * it then (MessageList). One dialog is not a reason to stand aside: the
 * drawer a phone chooses its channels in, which closes as the page it was
 * asked for arrives. It is waited out, and the page then gets the keyboard
 * as on any arrival (it was left on the page's body). A link to a thread puts it in the thread's reply
 * field. On a phone the message box is not focused (a field raises the
 * keyboard unasked): the heading there too.
 *
 * Two skip links come first in the Tab order on a chat page and show only
 * while they have the keyboard: "Skip to messages" (the message with the
 * keyboard's place in the list, lib/messageKeys.ts) and "Skip to the message
 * box". Each is there only once what it goes to is on the page: a forum, a
 * pages channel and a call have neither.
 */

const CHAT = /^\/(channels\/[^/]+\/[^/]+|dms\/[^/]+)$/
// The page that is leaving (lib/pageMotion.ts keeps a copy of it for the fade) is not the page
const live = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((el) => !el.closest('[data-leaving]') && el.getClientRects().length > 0) ?? null
const active = () => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
const busy = (a: HTMLElement | null) => !!a && (a.matches('input, textarea, select, [contenteditable="true"]') || !!a.closest('[role="dialog"], [role="alertdialog"]') || !!document.querySelector('[aria-modal="true"]'))

/** On every change of page: the message box, or the page's heading, once it is there. */
export function FocusOnArrive() {
  const { pathname } = useLocation()
  const touch = useTouch()
  useEffect(() => {
    // Typing somewhere, or a dialog is up: left alone. So is a page opened by a link to a message, which takes the
    // keyboard itself (the address loses its ?message= once the message is found: only the page's path is watched).
    // Chosen in the drawer (ui/Sheet.tsx marks it): the drawer is on its way out, and is waited out below
    const from = active()
    const viaDrawer = !!from?.closest('[data-drawer]')
    // The page's own message box has the keyboard already (Back while typing: the box of the page arrived at takes it
    // as the page changes). That is not typing somewhere else: it is watched below, like a box the keyboard was put in
    const ownBox = (el: HTMLElement | null) => (el instanceof HTMLTextAreaElement && el.matches('#composer, #thread-composer') && !el.closest('[data-leaving]') ? el : null)
    const own = ownBox(from)
    if (busy(from) && !viaDrawer && !own) return
    const params = new URLSearchParams(window.location.search)
    if (params.has('message')) return
    // A link to a thread, or to a page's discussion: its reply field, where the thread puts the keyboard when it is
    // opened by a key (ThreadPanel). On a phone, and where there is no reply field (you can't reply there), the
    // thread's own heading (0.9.18, 5d): a field on a phone would raise the keyboard unasked, and the page's heading
    // behind the thread can't take it (a pages channel's list is inert while a discussion covers it), so it was left
    // on the page's body.
    const thread = params.has('thread')
    const chat = CHAT.test(pathname) && !touch
    // The page is drawn as its parts arrive (its module, the channel's first messages): looked for a frame at a time.
    // A message box that is there but not ready (connecting) is waited for, 5 s at most; a chat page with no box
    // (a forum, a call, a channel you only read) gets its heading.
    let frames = 0, seen = 0, id = 0
    // The box the keyboard is in, watched until this frame (below)
    let given: HTMLTextAreaElement | null = own, until = 60
    const look = () => {
      // The drawer the page was chosen in is still there (it slides out, and its still stays a moment): once it has gone
      if (viaDrawer && document.querySelector('[data-drawer]')) { if (frames++ < 360) id = requestAnimationFrame(look); return }
      const now = active()
      if (given) {
        // The box has the keyboard: watched a second longer. A conversation's box can be ready for a frame and then
        // wait for its messages, and a box that waits cannot hold the keyboard: it fell to the page's body for good
        if (now === given) { if (++frames < until) id = requestAnimationFrame(look); return }
        // Somewhere else, or put down by a press on the page: the person's doing. (Not told by the box being off now:
        // it can be off and on again within one frame)
        if (now || pressed) return
        given = null
      } else {
        // The page's own box took the keyboard since (it does as it is made, a moment before or after this began): watched as above
        const took = now !== from ? ownBox(now) : null
        if (took) { given = took; until = frames + 60; id = requestAnimationFrame(look); return }
        // The person has moved on meanwhile
        if (busy(now) || (now && now !== from && now.isConnected)) return
      }
      frames++
      const h1 = live('main h1') ?? live('h1')
      if (h1) seen++
      const box = chat ? document.querySelector<HTMLTextAreaElement>(thread ? '#thread-composer' : '#composer') : null
      const ready = box && !box.disabled && !box.closest('[data-leaving]') ? box : null
      // A box locked for good (timed out, rules to accept: Composer marks it) is waited for a second, not five (0.9.18, 5d)
      const wait = box?.hasAttribute('data-locked') ? 60 : 300
      const threadHead = thread ? live('[data-thread-panel] h2') : null
      // (a thread is fetched after its page is drawn: its field is waited for as a box that is not ready is; with
      // no field after two seconds there is none to wait for)
      const to = thread && touch ? threadHead
        : ready ?? (threadHead && !box && frames > 120 ? threadHead : null) ?? (h1 && (!chat || (box || thread ? frames > wait : seen > 20)) ? h1 : null)
      if (!to) { if (frames < 360) id = requestAnimationFrame(look); return }
      if (/^H[12]$/.test(to.tagName) && !to.hasAttribute('tabindex')) to.tabIndex = -1
      to.focus({ preventScroll: true })
      // Not taken (inert, or gone in the frame): looked for again
      if (document.activeElement !== to) { if (frames < 360) id = requestAnimationFrame(look); return }
      if (ready && to === ready) { given = ready; until = frames + 60; id = requestAnimationFrame(look) }
    }
    // A press anywhere since the page changed: what the keyboard does after it is the person's
    let pressed = false
    const onPress = () => { pressed = true }
    document.addEventListener('pointerdown', onPress, true)
    id = requestAnimationFrame(look)
    return () => { cancelAnimationFrame(id); document.removeEventListener('pointerdown', onPress, true) }
  }, [pathname, touch])
  return null
}

// The list's message that takes the keyboard
const FIRST_MESSAGE = '.chat-scroll [data-message][tabindex="0"]' // i18n-english: a selector
const skip = 'sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:flex focus:h-11 focus:items-center focus:rounded-pill focus:border focus:border-edge focus:bg-surface focus:px-4 focus:text-sm focus:font-semibold focus:text-ink focus:no-underline focus:shadow-lift-1'

/** The two skip links, first in the Tab order of a chat page. A channel you only read has the first alone; a page with no message list (a forum, a pages channel, a call) has neither. */
export function SkipLinks() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const chat = CHAT.test(pathname)
  // The list and the box are drawn after the links are: each is looked for, for as long as a page takes to arrive, and
  // its link is there once it is found, so a link never goes nowhere (a box that is there and cannot be typed in is not somewhere to go)
  const [has, setHas] = useState({ list: false, box: false })
  useEffect(() => {
    if (!chat) return
    setHas({ list: false, box: false })
    let frames = 0, id = 0
    const look = () => {
      const list = !!document.querySelector('#messages'), box = !!document.querySelector('#composer:not(:disabled)')
      setHas((h) => (h.list === list && h.box === box ? h : { list, box }))
      if (!(list && box) && ++frames < 300) id = requestAnimationFrame(look)
    }
    id = requestAnimationFrame(look)
    return () => cancelAnimationFrame(id)
  }, [pathname, chat])
  if (!chat) return null
  const to = (sel: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    // (a list with no message in it yet, or still on its way: the list itself, so the link is never dead)
    const el = document.querySelector<HTMLElement>(sel) ?? (sel === '#composer' ? null : document.querySelector<HTMLElement>('#messages'))
    if (!el) return
    if (el.dataset.message) focusMessage(el.dataset.message)
    else el.focus()
  }
  return (
    <>
      {has.list && <a href="#messages" className={skip} onClick={to(FIRST_MESSAGE)}>{t('Skip to messages')}</a>}
      {has.box && <a href="#composer" className={skip} onClick={to('#composer')}>{t('Skip to the message box')}</a>}
    </>
  )
}
