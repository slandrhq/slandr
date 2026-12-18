/**
 * Where the keyboard goes when you leave a call (0.9.13; from the voice bar and the call banner too since 0.9.18, 5d):
 * to Join on the call's page when it is on screen, else, when the button pressed has gone with the call (the voice
 * bar, the banner), to the page's heading rather than the page's body.
 */
export const backToJoin = () => requestAnimationFrame(() => {
  const join = document.querySelector<HTMLElement>('main [data-join]')
  if (join) { join.focus({ preventScroll: true }); return }
  if (document.activeElement && document.activeElement !== document.body) return
  const h1 = [...document.querySelectorAll<HTMLElement>('main h1, h1')].find((el) => !el.closest('[data-leaving]') && el.getClientRects().length > 0)
  if (!h1) return
  if (!h1.hasAttribute('tabindex')) h1.tabIndex = -1
  h1.focus({ preventScroll: true })
})
