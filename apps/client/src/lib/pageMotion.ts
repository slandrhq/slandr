import { Component, createElement, useCallback, type CSSProperties } from 'react'
import { create } from 'zustand'
import { useLocation } from 'react-router-dom'
import { motionNow, useDesktop } from './media'

/*
 * A page arrives; going back reverses it (0.9.13, boards 15.2 and 15.9).
 *
 * A page is a place: Home, a server's channel, the conversations, a search,
 * settings, Instance admin, a page of its own (the Guide, an invite), and on
 * a phone a settings section. Going from one place to another, the new page
 * comes in from the left over --slow while it fades in; going back it comes
 * from the right. Inside a place nothing arrives: conversation to
 * conversation and section to section on a computer are the same place, as
 * a thread, a panel or a message jumped to inside a channel are, and the
 * message list never animates. A channel is a place of its own (0.9.15):
 * channel to channel, the chat arrives beside the server's list, which
 * holds still at its left, so it comes from the right (chosen
 * 2026-10-15, after trying both: a page coming in from the right makes more
 * sense on the screen). Since 0.9.20 that covers every page inside a
 * server: between any two places that share a server's list (its channels,
 * Media, Events, Search, Welcome and rules) the main section arrives from
 * the right, going forward or back, while the list holds still (decided
 * 2026-10-27: the main section slides in from the right side
 * only), on a phone as on a computer (phones are the same: a
 * server's Media, Events, Search or Welcome and rules arrives from the right
 * there too). Everywhere else (Home, the conversations, settings, Instance
 * admin) the rule of any two places stands. Between two channels the
 * server's page stays: only the part that arrives is drawn anew (it was
 * already, each channel's view is its own), so the list, the rail and what
 * they hold are never made again. On a phone every channel is still the one
 * place: the drawer it is picked in leaving is the move.
 *
 * The new page moves only as a picture of itself (a transform and its
 * opacity): its box is its final box from the first frame and it takes
 * clicks and the keyboard at once. What holds still is whatever is outside
 * the page: the app's header, and the list a page sits beside when both
 * places share it (a server's channels with the docked call, the
 * conversations), where only the page beside the list arrives.
 *
 * The page you leave fades out under the new one over --quick. React takes
 * it off the screen at once, so it is put back as a still of itself (the way
 * lib/leave.ts puts an overlay back): last in the document, under the page,
 * scrolled where it was, dead (inert, hidden from screen readers, without
 * ids or names), and gone when the fade is over or another step starts.
 * Where the page stays (channel to channel) the still is the part that
 * left, the channel you were in, not the whole page.
 *
 * Nothing plays on the first page of a visit (a link from outside, a
 * reload), on a step the app takes by itself (a redirect replaces the
 * address: the page it lands on carries on with the arrival under way), or
 * on a step that was stopped (unsaved changes: the address never changed).
 */

interface Place {
  // Two addresses with the same name are the same place
  name: string
  // The page that draws it, where that is not the place's own: two places one page draws (two channels of a
  // server) keep the page, and only the part beside the list is drawn anew
  page?: string
  // The list this page sits beside, which holds still between two pages that share it
  beside: string | null
  // How far in it is: going to a place less far in is going back
  depth: number
}

/** The place an address is. On a phone a settings section is a place of its own. */
export function placeOf(pathname: string, phone: boolean): Place {
  const p = pathname.split('/').filter(Boolean)
  const inside = (name: string, more: string | undefined, depth: number): Place => (phone && more ? { name: `${name}/${more}`, beside: null, depth: depth + 1 } : { name, beside: null, depth })
  // A friend's link and a bot's page are Home with a dialog over it
  if (p.length === 0 || p[0] === 'home' || p[0] === 'friend' || p[0] === 'bots') return { name: 'home', beside: null, depth: 0 }
  if (p[0] === 'dms' && p[1]) return { name: p[2] ? `dms/${p[1]}/${p[2]}` : 'dms', beside: 'dms', depth: p[2] ? 2 : 1 }
  if (p[0] === 'channels' && p[1]) {
    if (p[3] === 'settings') return inside(`channel-settings/${p[2]}`, p[4], 3)
    // A channel is a place beside its server's list (0.9.15), on the server's page. On a phone every channel is the
    // one place: picked from the drawer, the drawer's leaving is the move and the chat is simply there. (The server's
    // own address is a redirect to a channel: it is the server, which the channel it lands on carries on.)
    return { name: p[2] && !phone ? `server/${p[1]}/channel/${p[2]}` : `server/${p[1]}`, page: `server/${p[1]}`, beside: `server/${p[1]}`, depth: 1 }
  }
  if (p[0] === 'servers' && p[1] && p[2] === 'settings') return inside(`server-settings/${p[1]}`, p[3], 3)
  if (p[0] === 'servers' && p[1] && p[2]) return { name: `server/${p[1]}/${p[2]}`, beside: `server/${p[1]}`, depth: 2 }
  if (p[0] === 'settings') return inside('account', p[1], 3)
  if (p[0] === 'admin') return inside('admin', p[1], 5)
  return { name: pathname, beside: null, depth: 4 }
}

/**
 * The place the address is, as a key for the pages: when the place changes the page is taken off whole and the
 * new one put on, also where both are drawn by the same page (a channel of another server, another server's
 * settings), so the page you leave is there to fade under the new one. Not between two channels of a server: the
 * server's page stays and only the channel is drawn anew (the list, the rail and a docked call are not made again).
 * The same at every width (a window made narrower must not start a settings section again), so on a phone two
 * sections still share their page.
 */
export function usePlace() {
  const place = placeOf(useLocation().pathname, false)
  return place.page ?? place.name
}

interface Arrival {
  // -1 from the left (somewhere new), 1 from the right (back); inside a server always from the right
  from: -1 | 1
  // Only the page beside the list, which holds still
  beside: boolean
  // Every other one: an arrival that starts while another is running has another name, so it starts over
  again: boolean
  // The page stays (channel to channel): only the part beside the list was taken off, and only it is put back
  part: boolean
}

// The last step put on the screen, the arrival it brought while that plays, and when its first page was drawn
let seen: { key: string; place: Place; idx: number | null } | null = null
let playing: Arrival | null = null
let since: number | null = null
let over: ReturnType<typeof setTimeout> | undefined
// Past this an arrival is over, whatever the stylesheet's length
const OVER = 600
// Counts the arrivals that ended: a frame that wore one draws itself again without it
const useOver = create<{ ended: number }>(() => ({ ended: 0 }))

// This entry's place in the tab's history, as the router numbers it (history.state.idx)
const idxNow = () => {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof idx === 'number' ? idx : null
}

interface Step { at: string; pathname: string; phone: boolean }

/**
 * The arrival a step to this address brings, if it brings one. Asked while
 * the new page is being drawn (so its frame wears the arrival from its first
 * frame) and again as it is put on the screen: the answer is the same until
 * the step is noted.
 */
function brings({ at, pathname, phone }: Step): Arrival | null {
  // The first page of a visit, a page drawn again where it is, or Motion off
  if (!seen || seen.key === at || motionNow() === 'off') return null
  const place = placeOf(pathname, phone), idx = idxNow()
  // The same place, or a redirect (it replaces the entry, so the number stays)
  if (seen.place.name === place.name || (idx !== null && idx === seen.idx)) return null
  // Back: the browser's Back (an earlier entry), or a link to a place less far in (a back chevron, the logo)
  const back = (idx !== null && seen.idx !== null && idx < seen.idx) || place.depth < seen.place.depth
  const beside = !!place.beside && place.beside === seen.place.beside
  const part = beside && !!place.page && place.page === seen.place.page
  // Inside a server (0.9.20; channel to channel since 0.9.15) its list holds still at the left, so the main section
  // comes from the right, going forward or back; elsewhere from the left, and Back reverses it
  const inServer = beside && !!place.beside?.startsWith('server/')
  const from: -1 | 1 = inServer || back ? 1 : -1
  return { from, beside, again: !playing?.again, part }
}

function note({ at, pathname, phone }: Step) {
  seen = { key: at, place: placeOf(pathname, phone), idx: idxNow() }
}

function play(arrival: Arrival) {
  clearTimeout(over)
  playing = arrival
  since = null
  // A frame that stays on the page starts over with it
  for (const el of document.querySelectorAll<HTMLElement>('[data-page]')) el.style.removeProperty('--page-late')
  over = setTimeout(() => {
    if (playing !== arrival) return
    playing = null
    useOver.setState((s) => ({ ended: s.ended + 1 }))
  }, OVER)
}

/*
 * The page you leave. What a node loses when it is taken off the page is
 * noted just before React takes it (where it was, how far each thing in it
 * was scrolled, how far along what was moving had got, what a video was
 * showing, how what was under the pointer or held the keyboard looked, the
 * styles its parts had been given, which they take back as they go) and
 * given back once the node is on the page again, so the still is the page as
 * it was at the press.
 */
const LOOKS = ['background-color', 'color', 'box-shadow', 'outline-color', 'outline-style', 'outline-width', 'outline-offset']
interface Kept {
  root: HTMLElement
  box: DOMRect
  cuts: Cut[]
  scrolls: [Element, number, number][]
  styles: [Element, string][]
  times: [Element | null, string, Animation['currentTime']][]
  looks: [HTMLElement, string[]][]
  pictures: [HTMLVideoElement, HTMLCanvasElement][]
  players: [HTMLIFrameElement, number, number][]
}
let kept: Kept | null = null
// Takes the copy on the page away. One at a time: a step that starts while one is fading takes it first
let drop: (() => void) | null = null

const targetOf = (a: Animation) => (a.effect instanceof KeyframeEffect ? a.effect.target : null)
const nameOf = (a: Animation) => (a instanceof CSSAnimation ? a.animationName : a instanceof CSSTransition ? a.transitionProperty : a.id) + (a.effect instanceof KeyframeEffect ? a.effect.pseudoElement ?? '' : '')

/** What a video shows now, as a picture the same size (a video taken off the page stops, and a call's goes blank). */
function pictureOf(video: HTMLVideoElement) {
  if (!video.videoWidth || video.readyState < 2 || !video.clientWidth) return null
  const picture = document.createElement('canvas')
  const scale = Math.min(1, Math.max(video.clientWidth, video.clientHeight) * devicePixelRatio / Math.max(video.videoWidth, video.videoHeight))
  picture.width = Math.round(video.videoWidth * scale)
  picture.height = Math.round(video.videoHeight * scale)
  try { picture.getContext('2d')?.drawImage(video, 0, 0, picture.width, picture.height) } catch { return null }
  picture.className = video.className
  picture.style.cssText = video.style.cssText
  Object.assign(picture.style, { width: `${video.clientWidth}px`, height: `${video.clientHeight}px`, objectFit: getComputedStyle(video).objectFit })
  return picture
}

/*
 * A long message list (a channel with thousands of messages loaded) is put back as the rows in view and a screen
 * either side: drawing every row again would hold the press for a long moment (a third of a second for 3,000
 * messages) for rows nobody sees. The rest are left out of the still, and the list is scrolled so the row that
 * was first in view is where it was.
 */
interface Cut { list: HTMLElement; rows: Element[]; anchor: Element; at: number }

function cutsOf(root: HTMLElement): Cut[] {
  const cuts: Cut[] = []
  for (const list of root.querySelectorAll<HTMLElement>('.chat-scroll')) {
    const high = list.clientHeight
    if (list.scrollHeight < high * 4) continue
    // The rows: the children of the one box inside the list (.chat-measure)
    let box: Element = list
    while (box.childElementCount === 1) box = box.firstElementChild!
    const view = list.getBoundingClientRect()
    const rows: Element[] = []
    let anchor: Element | null = null, at = 0
    for (const row of box.children) {
      const r = row.getBoundingClientRect()
      if (r.bottom < view.top - high || r.top > view.bottom + high) rows.push(row)
      else if (!anchor && r.bottom > view.top) { anchor = row; at = r.top }
    }
    if (anchor && rows.length) cuts.push({ list, rows, anchor, at })
  }
  return cuts
}

/** `part`: the page stays, and what leaves is the part beside its list (the channel you were in). */
function keep(part: boolean) {
  drop?.()
  kept = null
  // Nobody is looking: the old page just goes
  if (document.hidden) return
  const page = document.querySelector<HTMLElement>('[data-page]')
  const root = part ? page?.querySelector<HTMLElement>(':scope > :is(main, .chat-frame)') : page?.closest<HTMLElement>('#root > *')
  if (!root) return
  const cuts = cutsOf(root)
  // (the rows left out are not asked how far they are scrolled: on a long list that alone is most of the cost)
  const out = new Set(cuts.flatMap((c) => c.rows))
  const scrolls: Kept['scrolls'] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (out.has(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
  for (let el: Node | null = root; el; el = walk.nextNode()) if (el instanceof Element && (el.scrollTop || el.scrollLeft)) scrolls.push([el, el.scrollTop, el.scrollLeft])
  const pictures: Kept['pictures'] = []
  for (const video of root.querySelectorAll('video')) { const picture = pictureOf(video); if (picture) pictures.push([video, picture]) }
  kept = {
    root, box: root.getBoundingClientRect(), cuts, scrolls, pictures,
    styles: [root, ...root.querySelectorAll('[style]')].map((el) => [el, el.getAttribute('style') ?? '']),
    times: root.getAnimations({ subtree: true }).map((a) => [targetOf(a), nameOf(a), a.currentTime]),
    looks: [...root.querySelectorAll<HTMLElement>(':hover, :focus-visible')].map((el) => { const s = getComputedStyle(el); return [el, LOOKS.map((p) => s.getPropertyValue(p))] }),
    players: [...root.querySelectorAll('iframe')].map((frame) => [frame, frame.clientWidth, frame.clientHeight]),
  }
}

function putBack() {
  const k = kept
  kept = null
  // Nothing was taken off: the same frame drew the new place
  if (!k || k.root.isConnected) return
  // A page that paints its own background (a sign-in card's, a page with a header of its own) would hide it whole.
  // (No page yet is a redirect on its way: the old page waits under where its page will land.)
  const page = document.querySelector<HTMLElement>('.animate-page, .animate-page-beside > :is(main, .chat-frame)')
  const frame = page?.closest<HTMLElement>('#root > *')
  if (page && frame && frame !== page && !/transparent|, 0\)$/.test(getComputedStyle(frame).backgroundColor)) return
  const { root, box } = k
  // A long list's rows out of view are left out (cutsOf), before anything is asked of the rest
  for (const cut of k.cuts) for (const row of cut.rows) row.remove()
  // Dead: nothing in it answers to an id or a name any more. (What a drawing points at inside itself, a mask or a
  // gradient, keeps its id, or the drawing changes: no label can mean those.)
  for (const el of [root, ...root.querySelectorAll('[id]:not(svg *)')]) el.removeAttribute('id')
  // Nor is it a ground any more: the page's texture and chat-only layers are the new page's alone (index.css, body:has())
  for (const el of [root, ...root.querySelectorAll('[name], [data-page], [data-sheet], [data-leave], [data-ground]')]) for (const mark of ['name', 'data-page', 'data-sheet', 'data-leave', 'data-ground']) el.removeAttribute(mark)
  for (const [video, picture] of k.pictures) video.replaceWith(picture)
  // An embedded player would load again: its place is kept, empty
  for (const [player, width, height] of k.players) {
    const place = document.createElement('div')
    place.className = player.className
    Object.assign(place.style, { width: `${width}px`, height: `${height}px` })
    player.replaceWith(place)
  }
  for (const [el, style] of k.styles) el.setAttribute('style', style)
  // The arrival the page you leave came in with is over (its class stays on until OVER, past the animation's end): its
  // still doesn't wear it, or putting the still in the document would start that arrival again, finished at once
  // (0.9.18: browser-motion caught the still's arrival as a step with no direction). One still under way is kept.
  if (!k.times.some(([, name]) => name.startsWith('page-in'))) {
    for (const el of [root, ...root.querySelectorAll('.animate-page, .animate-page-beside')]) el.classList.remove('animate-page', 'animate-page-beside', 'page-again')
  }
  const copy = document.createElement('div')
  copy.className = 'page-copy'
  copy.setAttribute('data-leaving', '')
  copy.setAttribute('aria-hidden', 'true')
  copy.inert = true
  Object.assign(root.style, { position: 'absolute', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: '0' })
  copy.appendChild(root)
  // After everything in the document, behind everything on the screen (.page-copy is drawn under the page: z-index -1)
  document.body.appendChild(copy)
  for (const [el, top, left] of k.scrolls) { el.scrollTop = top; el.scrollLeft = left }
  for (const { list, anchor, at } of k.cuts) list.scrollTop += anchor.getBoundingClientRect().top - at
  for (const [el, look] of k.looks) LOOKS.forEach((p, i) => el.style.setProperty(p, look[i]))
  // A still: what was moving is held where it had got to, and what had long finished does not play again
  for (const a of root.getAnimations({ subtree: true })) {
    const was = k.times.find((t) => t[0] === targetOf(a) && t[1] === nameOf(a))
    a.pause()
    if (was) a.currentTime = was[2]
    else try { a.finish() } catch { /* one that never ends: held at its start */ }
  }
  const length = parseFloat(getComputedStyle(copy).animationDuration) * 1000
  const timer = setTimeout(() => drop?.(), (length > 0 ? length : 150) + 30)
  drop = () => {
    clearTimeout(timer)
    copy.remove()
    drop = null
  }
}

/*
 * Before React changes the page for a step, what the page you leave would
 * lose is kept; once the new page is on it (its frame wearing the arrival
 * already), the step is noted and the old page is put back under it.
 */
class Turns extends Component<Step> {
  componentDidMount() { note(this.props) }
  getSnapshotBeforeUpdate(was: Step) {
    if (was.at === this.props.at) return null
    const arrival = brings(this.props)
    if (arrival) keep(arrival.part)
    return arrival
  }
  componentDidUpdate(was: Step, _state: unknown, arrival: Arrival | null) {
    // The window crossed a phone's width where it stands: the place it is in is named again
    if (was.at === this.props.at) { if (was.phone !== this.props.phone) note(this.props); return }
    note(this.props)
    if (!arrival) return
    play(arrival)
    putBack()
  }
  render() { return null }
}

/** Once, before the pages: notes each step, and fades the page it leaves under the one that arrives. */
export function PageTurns() {
  const { key, pathname } = useLocation()
  return createElement(Turns, { at: key, pathname, phone: !useDesktop() })
}

/**
 * The side the page this step brings comes from (-1 the left, 1 the right),
 * or null where no page moves (the first page of a visit, Motion off). Asked
 * while the page is drawn, so what arrives inside it can come the same way
 * (Home's cards, components/home/arrival.ts).
 */
export function usePageFrom(): -1 | 1 | null {
  const { key, pathname } = useLocation()
  return (brings({ at: key, pathname, phone: !useDesktop() }) ?? playing)?.from ?? null
}

/**
 * For the element that is the page (the row under the app's header, a
 * settings frame, the card on a page of its own): the class and the style
 * that play its arrival, or nothing. `page`: 'beside' when this frame's page
 * is always the part beside its list (Home: the rail holds still).
 */
export function usePage(page?: 'beside'): { ref: (el: HTMLElement | null) => void; className: string; style?: CSSProperties } {
  useOver((s) => s.ended)
  const { key, pathname } = useLocation()
  // What this step brings, or the arrival under way (a page a redirect lands on, a page drawn again while it arrives)
  const arrival = brings({ at: key, pathname, phone: !useDesktop() }) ?? playing
  const arriving = !!arrival
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return
    // How the page it is the frame of is found when it is left
    el.setAttribute('data-page', '')
    // A page drawn while its arrival is under way (the one a redirect lands on) starts as far in as the first had got
    el.style.removeProperty('--page-late')
    if (!arriving || !playing) return
    if (since === null) since = performance.now()
    else el.style.setProperty('--page-late', `${Math.round(since - performance.now())}ms`)
  }, [arriving])
  if (!arrival) return { ref, className: '' }
  return {
    ref,
    className: `${page === 'beside' || arrival.beside ? 'animate-page-beside' : 'animate-page'}${arrival.again ? ' page-again' : ''}`,
    style: { '--page-from': arrival.from } as CSSProperties,
  }
}
