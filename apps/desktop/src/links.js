// slandr:// links (0.9.7, board 10.12): an invite, a vanity link or a message
// link opens in the app on the right instance. slandr://kestrel.lan/i/7fk2qa
// is https://kestrel.lan/i/7fk2qa (http is tried too when https doesn't
// answer, only on a home or private network, as when adding an instance:
// addresses.js, 0.10.0 DA; any other host that answers only over http
// opens in the browser). An instance this computer doesn't
// know yet is offered: add it and the link opens there after sign-in, or
// open the link in the browser.
import { app } from 'electron'
import path from 'node:path'
import * as instances from './instances.js'
import * as views from './views.js'
import { isClientPath } from './paths.js'
import { forgettingNow } from './keystore.js'

const SCHEME = 'slandr'
let askPage = null
/** A link waiting for an instance's page to load: { instanceId, path }. */
let pending = null

/** { host, path } for a slandr:// link, or null. */
export function parse(url) {
  if (typeof url !== 'string' || !url.toLowerCase().startsWith(`${SCHEME}://`)) return null
  try {
    const u = new URL(url)
    if (!u.host) return null
    return { host: u.host, path: `${u.pathname || '/'}${u.search}${u.hash}` }
  } catch { return null }
}

/** The slandr:// link in a process's arguments, if any. */
export const fromArgv = (argv) => argv.map(parse).find(Boolean) ?? null

/** Registered as the computer's handler for slandr:// links (Windows; Linux declares it in the desktop entry). */
export function register() {
  if (process.platform === 'win32') {
    // In development the executable is Electron and the app is the folder, which the registration must carry.
    try {
      if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME)
      else app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])])
    } catch { /* not allowed here */ }
  }
}

export function setAsker(fn) { askPage = fn }

/** The page's answer to an unknown instance: 'add' | 'browser' | 'cancel'. */
export async function open(link) {
  const known = instances.forLink(link.host)
  if (known) {
    instances.setCurrent(known.id)
    views.showWindow(known.id)
    navigateWhenReady(known.id, link.path)
    return 'opened'
  }
  // Nobody to ask yet: the first run page, with the address filled in.
  const shownId = views.shownInstance()
  const contents = shownId ? views.webContentsOf(shownId) : null
  if (!contents || !askPage) {
    views.showWelcome(link.host)
    pending = { host: link.host, path: link.path }
    views.showWindow()
    return 'welcome'
  }
  views.showWindow()
  const answer = await askPage(contents, link)
  if (answer === 'browser') { views.openOutside(`https://${link.host}${link.path}`); return 'browser' }
  if (answer !== 'add') return 'cancelled'
  const found = await instances.probe(link.host)
  if (!found.ok || found.tooOld) { views.openOutside(`https://${link.host}${link.path}`); return 'browser' }
  // Not while its removal is still under way (fix round 2, as the bridge's instances:add)
  if (forgettingNow(found.origin)) { console.log(`links: ${link.host} is being removed; not added again yet`); return 'cancelled' }
  const inst = instances.add(found)
  views.show(inst.id)
  navigateWhenReady(inst.id, link.path)
  return 'added'
}

/** The page navigates once it's there: at once if loaded, else when its first load finishes. */
function navigateWhenReady(instanceId, wanted) {
  // Only a page of the copy (fix round 1): another path (an instance's own /api/…) goes to the front page instead, or
  // the copy's router would sit on an address the bridge doesn't answer (callers.js)
  let path = '/'
  try { if (typeof wanted === 'string' && wanted.startsWith('/') && isClientPath(new URL(wanted, 'http://x').pathname)) path = wanted } catch { /* the front page */ }
  const contents = views.webContentsOf(instanceId)
  if (!contents) return
  if (!contents.isLoading()) { contents.send('navigate', path); return }
  contents.once('did-finish-load', () => contents.send('navigate', path))
}

/** An instance was added from the first run page while a link waited for it. */
export function instanceAdded(inst) {
  if (!pending || new URL(inst.origin).host !== pending.host) return
  const path = pending.path
  pending = null
  navigateWhenReady(inst.id, path)
}
