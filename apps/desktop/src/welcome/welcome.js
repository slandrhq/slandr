// The first run: an address, a look for the instance there, then its own
// sign-in page in this window (the shell switches to it on add). Also (0.10.0 P1)
// adding another instance for an instance's own pages, which go back on Cancel.
const $ = (id) => document.getElementById(id)
const form = $('form'), input = $('address'), go = $('continue')
const panels = ['checking', 'found', 'found-note', 'not-slandr', 'unreachable', 'http-only', 'bad-address', 'too-old']
let found = null

function show(...ids) {
  for (const id of panels) $(id).hidden = !ids.includes(id)
}
function fill(cls, text) {
  for (const el of document.querySelectorAll('.' + cls)) el.textContent = text
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const address = input.value.trim()
  if (!address) { show('bad-address'); input.focus(); return }
  fill('host', address.replace(/^https?:\/\//i, ''))
  show('checking')
  go.disabled = true
  const result = await window.slandrDesktop.instances.probe(address)
  go.disabled = false
  if (!result.ok && result.reason === 'http-only') {
    // 0.10.0 DA: a host off the home network that answers only over http isn't added without the person typing http://
    try { fill('host', new URL(result.origin).host) } catch { /* the typed address stays */ }
    show('http-only')
    return
  }
  if (!result.ok) { show(result.reason === 'not-slandr' ? 'not-slandr' : result.reason === 'bad-address' ? 'bad-address' : 'unreachable'); return }
  found = result
  const host = new URL(result.origin).host
  fill('host', host)
  if (result.tooOld) {
    fill('version', result.version)
    fill('oldest', '0.9.6')
    show('too-old')
    return
  }
  document.querySelector('#found .tile').textContent = (result.name || host).charAt(0).toUpperCase()
  document.querySelector('#found .name').textContent = result.name || host
  document.querySelector('#found .detail').textContent = `${host} · Slandr ${result.version}`
  show('found', 'found-note')
  $('signin').focus()
})

$('signin').addEventListener('click', async () => {
  if (!found) return
  $('signin').disabled = true
  const result = await window.slandrDesktop.instances.add(found.origin)
  if (!result.ok) { $('signin').disabled = false; show(result.reason === 'too-old' ? 'too-old' : 'unreachable') }
})

input.addEventListener('input', () => { if (found) { found = null; show() } })

// A slandr:// link for an instance this computer doesn't know yet: its address, looked for at once.
const fromLink = new URLSearchParams(location.search).get('address')
if (fromLink) { input.value = fromLink; form.requestSubmit() }

// Adding another instance from an instance's own pages (0.10.0 P1): Cancel, or Escape, goes back to the one on screen
if (new URLSearchParams(location.search).get('adding') === '1') {
  const back = $('back')
  back.hidden = false
  const goBack = async () => {
    const { instances, current } = await window.slandrDesktop.instances.list()
    const to = current ?? instances[0]?.id
    if (to) await window.slandrDesktop.instances.switchTo(to)
  }
  back.addEventListener('click', () => { void goBack() })
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') void goBack() })
}
