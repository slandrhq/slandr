// "Updating Slandr" (0.9.18): says which version is going in, in the page's
// colors, and tells the shell where its spinner is (on Windows a stand-in
// takes over the window's place while the installer runs, and draws its own
// spinner there).
const $ = (sel) => document.querySelector(sel)

window.slandrUpdating.open().then((offer) => {
  if (!offer) return
  document.documentElement.dataset.theme = offer.dark ? 'dark' : 'light'
  for (const [name, value] of Object.entries(offer.theme ?? {})) document.documentElement.style.setProperty(`--${name}`, value)
  $('#title').textContent = offer.version ? `Updating Slandr to ${offer.version}…` : 'Updating Slandr…'
  document.title = $('#title').textContent
  // Two frames: the colors and the words are painted before the shell looks
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const r = $('#spinner').getBoundingClientRect()
    window.slandrUpdating.ready({ x: r.x, y: r.y, size: r.width })
  }))
})
// The shell's picture of the window, for the stand-in: without the spinner, which the stand-in draws turning.
window.slandrUpdating.onSpinner((shown) => { $('#spinner').classList.toggle('away', !shown) })
