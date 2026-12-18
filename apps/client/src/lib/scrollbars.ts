// How long a scrollbar stays after the last scroll, before it fades (index.css does the fade).
const LINGER_MS = 900
const timers = new WeakMap<Element, number>()

function show(el: Element) {
  if (el.getAttribute('data-scrollbar') !== 'on') el.setAttribute('data-scrollbar', 'on')
  clearTimeout(timers.get(el))
  timers.set(el, window.setTimeout(() => el.setAttribute('data-scrollbar', 'off'), LINGER_MS))
}

/**
 * Scrollbars are a bar and nothing else (index.css): no track, no arrows,
 * and unseen until something scrolls. This marks what's scrolling, and what
 * the pointer is over the bar of (to find it and drag it), with
 * data-scrollbar="on"; a moment after the last of either it's "off", and the
 * bar fades.
 */
export function startScrollbars() {
  // Scroll events don't bubble, but they're seen on the way down.
  document.addEventListener('scroll', (e) => {
    const el = e.target === document ? document.documentElement : e.target
    if (el instanceof Element && !el.closest('[data-leaving]')) show(el)
  }, { capture: true, passive: true })
  // Over a bar, the event's target is the element that scrolls, past its content's edge.
  document.addEventListener('mousemove', (e) => {
    const el = e.target
    if (!(el instanceof HTMLElement)) return
    const overY = el.offsetWidth - el.clientWidth > el.clientLeft * 2 && e.offsetX >= el.clientWidth
    const overX = el.offsetHeight - el.clientHeight > el.clientTop * 2 && e.offsetY >= el.clientHeight
    if (overY || overX) show(el)
  }, { passive: true })
}
