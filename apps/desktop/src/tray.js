// The tray (0.9.7, board 10.5): the app's icon with a dot when something
// waits for you, a tooltip with the count, and a menu: open, the instances
// with their unread counts, the call you're in (mute, deafen, leave),
// starting with the computer, this computer's settings, quit. The pages
// report what the menu shows (bridge.js); the menu's actions go back to
// the page in the call.
import { Menu, Tray, app, nativeImage } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as instances from './instances.js'
import * as startup from './startup.js'
import { firstCall } from './callers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
let tray = null
let actions = null
/** Per instance id: { unread, call: { channel, server, muted, deafened } | null, ring: { from, video } | null } */
const state = new Map()

const icon = (unread) => {
  const size = process.platform === 'win32' ? 32 : 64
  return nativeImage.createFromPath(path.join(here, `../assets/tray-${size}${unread ? '-unread' : ''}.png`))
}

export function unreadTotal() {
  let n = 0
  for (const s of state.values()) n += s.unread ?? 0
  return n
}

// Which pages' calls come first (0.10.0 P1 fix round 1, callers.js firstCall): bridge.js says, by the kind of page
let rankOf = () => 0
export const rankCalls = (fn) => { rankOf = fn }

/** The call one of the pages is in, with its instance, or null: the copy's before an instance's own pages'. */
export function callNow() {
  return firstCall(state, (id) => rankOf(id))
}

/** A call ringing you on one of the pages (0.9.18), with its instance, or null. */
export function ringNow() {
  for (const [id, s] of state) if (s.ring) return { instanceId: id, ...s.ring }
  return null
}

/** actions: { open(instanceId?), settings(), mute(instanceId), deafen(instanceId), leave(instanceId), quit() } */
export function create(handlers) {
  actions = handlers
  if (tray) return tray
  try {
    tray = new Tray(icon(false))
  } catch (err) {
    console.error('tray:', err)
    return null
  }
  tray.setToolTip('Slandr')
  tray.on('click', () => actions.open())
  refresh()
  return tray
}

export const available = () => !!tray && !tray.isDestroyed()

export function update(instanceId, change) {
  const s = state.get(instanceId) ?? { unread: 0, call: null }
  state.set(instanceId, { ...s, ...change })
  refresh()
}

export function forget(instanceId) {
  state.delete(instanceId)
  refresh()
}

export function refresh() {
  const total = unreadTotal()
  try { app.setBadgeCount(total) } catch { /* not every desktop counts */ }
  if (!available()) return
  const call = callNow()
  // Ringing (0.9.18): the icon with its dot and the caller in the tooltip, until it stops
  const ring = ringNow()
  tray.setImage(icon(total > 0 || !!ring))
  tray.setToolTip(ring ? `Slandr · ${ring.from} is calling` : total > 0 ? `Slandr · ${total} unread` : call ? `Slandr · in ${call.channel}` : 'Slandr')
  const list = instances.list()
  const template = [
    ...(ring ? [{ label: `${ring.from} is calling…`, click: () => actions.open(ring.instanceId) }] : []),
    { label: 'Open Slandr', click: () => actions.open() },
    { type: 'separator' },
    ...list.map((i) => {
      const unread = state.get(i.id)?.unread ?? 0
      return { label: unread > 0 ? `${i.name || new URL(i.origin).host} · ${unread} unread` : (i.name || new URL(i.origin).host), click: () => actions.open(i.id) }
    }),
  ]
  if (call) {
    template.push(
      { type: 'separator' },
      { label: `In ${call.channel} · ${call.server}`, enabled: false },
      { label: 'Mute', type: 'checkbox', checked: !!call.muted, click: () => actions.mute(call.instanceId) },
      { label: 'Deafen', type: 'checkbox', checked: !!call.deafened, click: () => actions.deafen(call.instanceId) },
      { label: 'Leave the call', click: () => actions.leave(call.instanceId) },
    )
  }
  template.push(
    { type: 'separator' },
    { label: 'Start when I sign in to this computer', type: 'checkbox', checked: !!startup.get().on, enabled: startup.get().supported, click: (item) => { startup.set({ on: item.checked }) } },
    { label: 'Settings for this computer…', click: () => actions.settings() },
    { label: 'Quit Slandr', click: () => actions.quit() },
  )
  tray.setContextMenu(Menu.buildFromTemplate(template))
}

export function destroy() {
  if (available()) tray.destroy()
  tray = null
}
