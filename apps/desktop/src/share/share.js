// The picker page: the sources from the shell as they arrive (windows,
// then screens), one chosen, Share or Cancel. The windows are looked for
// again while it's open, and the name the others will see can be changed.
// Enter shares the choice, Escape cancels, a double click shares at once.
// Where the window has no bar of the system's (Windows), the heading is what
// it's dragged by and the close button is this page's. Devices (0.10.2): the
// cameras and capture cards the page offered, by name only; choosing one
// leads to the page's own dialog for it (its sound, a preview), so there's no
// sound or name to set here and the button reads Next.
const $ = (sel) => document.querySelector(sel)
const shareButton = $('#share')
let chosen = null
// What each source is called, and whether Windows 10 puts the call in the computer's sound
const names = new Map()
let soundCarriesCall = false
let soundOffered = false

const blank = '<svg class="blank" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>'
// A capture device: a card with a picture and a cable going in (the client's CaptureIcon)
const card = '<svg class="ic dev" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="15" height="12" rx="2"/><path d="M10.5 9.5v5l4-2.5z"/><path d="M2 12h4M3 10v4"/></svg>'

/** A device's tile: its icon and its name (as text: a page sent it), and a line when it's the camera in the call. */
function deviceTile(source) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'tile row'
  b.setAttribute('role', 'radio')
  b.setAttribute('aria-checked', 'false')
  b.dataset.id = source.id
  b.dataset.kind = 'device'
  b.title = source.name
  b.innerHTML = card
  const text = document.createElement('span')
  text.className = 'text'
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = source.name
  text.append(name)
  if (source.camera) {
    const note = document.createElement('span')
    note.className = 'note'
    note.textContent = 'Your camera in this call'
    text.append(note)
  }
  b.append(text)
  b.addEventListener('click', () => choose(source.id))
  b.addEventListener('dblclick', () => { choose(source.id); share() })
  return b
}

function tile(source) {
  if (source.kind === 'device') return deviceTile(source)
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'tile'
  b.setAttribute('role', 'radio')
  b.setAttribute('aria-checked', 'false')
  b.dataset.id = source.id
  b.dataset.kind = source.kind
  b.title = source.name
  names.set(source.id, source.kind === 'window' ? source.name : '')
  const shot = document.createElement('div')
  shot.className = 'shot'
  if (source.thumbnail) { const img = document.createElement('img'); img.src = source.thumbnail; img.alt = ''; shot.append(img) } else shot.innerHTML = blank
  const label = document.createElement('div')
  label.className = 'label'
  if (source.appIcon) { const icon = document.createElement('img'); icon.src = source.appIcon; icon.alt = ''; label.append(icon) }
  const name = document.createElement('span')
  name.textContent = source.name
  label.append(name)
  b.append(shot, label)
  b.addEventListener('click', () => choose(source.id))
  b.addEventListener('dblclick', () => { choose(source.id); share() })
  return b
}

function choose(id) {
  const was = chosen
  chosen = id
  let kind = 'screen'
  for (const t of document.querySelectorAll('.tile')) {
    t.setAttribute('aria-checked', String(t.dataset.id === id))
    if (t.dataset.id === id) kind = t.dataset.kind
  }
  shareButton.disabled = !chosen
  // A device goes on to the page's own dialog: no sound or name here, and the button says so
  const device = kind === 'device'
  shareButton.textContent = device ? 'Next' : 'Share'
  $('#audio-row').hidden = device || !soundOffered
  // The sound goes along by default (the call itself is never in it: the page asks for restrictOwnAudio); a window says that it's the computer's sound, not just its own.
  // On Windows 10 the call can't be kept out, so there the sound starts off and the line says why.
  if (was !== id) {
    $('#audio-hint').hidden = kind !== 'window' || soundCarriesCall
    // What the others see before they choose to watch: a window's own title to start with, theirs to change.
    $('#name-row').hidden = !chosen || device
    $('#name').value = names.get(id) ?? ''
    $('#name').placeholder = kind === 'window' ? 'a window' : 'their screen'
  }
}

function share() {
  if (!chosen) return
  shareButton.disabled = true
  window.slandrShare.choose(chosen, !$('#audio-row').hidden && $('#audio').checked, $('#name').value)
}

$('#share').addEventListener('click', share)
$('#cancel').addEventListener('click', () => window.slandrShare.cancel())
$('#close').addEventListener('click', () => window.slandrShare.cancel())
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.slandrShare.cancel()
  else if (e.key === 'Enter' && chosen && !e.target.closest('button')) share()
})

let focused = false
let count = 0
window.slandrShare.onOffer(({ kind, sources }) => {
  const section = $(`#${kind}s`)
  section.querySelector('.looking')?.remove()
  section.hidden = !sources.length
  section.querySelector('.grid').append(...sources.map(tile))
  count += sources.length
  if (!focused && sources.length) { focused = true; section.querySelector('.tile').focus() }
})
window.slandrShare.onDone(() => {
  for (const p of document.querySelectorAll('.looking')) p.remove()
  for (const section of document.querySelectorAll('section')) section.hidden = !section.querySelector('.tile')
  $('#none').hidden = count > 0
  if (!focused) $('#cancel').focus()
})
// The windows, looked for again: new ones join the list, ones that have gone leave it.
window.slandrShare.onWindows(({ sources }) => {
  const section = $('#windows')
  const grid = section.querySelector('.grid')
  const now = new Set(sources.map((s) => s.id))
  for (const t of [...grid.querySelectorAll('.tile')]) {
    if (now.has(t.dataset.id)) continue
    if (t.dataset.id === chosen) { chosen = null; shareButton.disabled = true; $('#name-row').hidden = true }
    names.delete(t.dataset.id)
    t.remove()
  }
  const shown = new Set([...grid.querySelectorAll('.tile')].map((t) => t.dataset.id))
  const fresh = sources.filter((s) => !shown.has(s.id))
  grid.append(...fresh.map(tile))
  count += fresh.length
  section.hidden = !grid.querySelector('.tile')
  if (grid.querySelector('.tile')) $('#none').hidden = true
})
window.slandrShare.open().then((offer) => {
  if (!offer) return window.slandrShare.cancel()
  soundCarriesCall = !!offer.soundCarriesCall
  if (offer.ownBar) { document.documentElement.dataset.bar = 'own'; $('#close').hidden = false }
  if (soundCarriesCall) { $('#audio').checked = false; $('#audio-w10').hidden = false }
  document.documentElement.dataset.theme = offer.dark ? 'dark' : 'light'
  for (const [name, value] of Object.entries(offer.theme ?? {})) document.documentElement.style.setProperty(`--${name}`, value)
  soundOffered = !!offer.audio
  $('#audio-row').hidden = !soundOffered
})
