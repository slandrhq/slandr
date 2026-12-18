// Global shortcuts on Wayland (0.9.7): through the desktop's GlobalShortcuts
// portal over D-Bus. A compositor doesn't let an app grab keys; the portal
// binds them for it, asks the user once (GNOME shows a dialog listing them,
// KDE binds silently and lists them in System Settings) and reports a press
// and a release, which push to talk needs. Electron 44's own globalShortcut
// never reaches the portal, so this talks to it directly.
import { EventEmitter } from 'node:events'
import { toPortalTrigger } from './keys.js'

const DEST = 'org.freedesktop.portal.Desktop'
const PATH = '/org/freedesktop/portal/desktop'
const IFACE = 'org.freedesktop.portal.GlobalShortcuts'
const DESCRIPTIONS = { talk: 'Push to talk', mute: 'Mute', deafen: 'Deafen' }

export class PortalShortcuts extends EventEmitter {
  constructor() {
    super()
    this.bus = null
    this.iface = null
    this.session = null
    this.dbus = null
    this.counter = 0
  }

  /** Is the portal there at all (a Wayland desktop with xdg-desktop-portal)? */
  static available() {
    return process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY
  }

  async connect() {
    if (this.iface) return
    const mod = await import('dbus-next')
    this.dbus = mod.default ?? mod
    this.bus = this.dbus.sessionBus()
    const object = await this.bus.getProxyObject(DEST, PATH)
    this.iface = object.getInterface(IFACE)
    this.iface.on('Activated', (session, id) => { if (session === this.session) this.emit('shortcut', id, 'down') })
    this.iface.on('Deactivated', (session, id) => { if (session === this.session) this.emit('shortcut', id, 'up') })
    this.iface.on('ShortcutsChanged', (session, shortcuts) => { if (session === this.session) this.emit('changed', shortcuts) })
  }

  /** A request's answer: the portal's Response signal on the request path it will use. */
  waitForResponse(token) {
    const sender = this.bus.name.slice(1).replace(/\./g, '_')
    const path = `${PATH}/request/${sender}/${token}`
    return new Promise((resolve, reject) => {
      const rule = `type='signal',interface='org.freedesktop.portal.Request',member='Response',path='${path}'`
      const onMessage = (msg) => {
        if (msg.path !== path || msg.member !== 'Response') return
        this.bus.removeListener('message', onMessage)
        this.bus._removeMatch(rule).catch(() => {})
        const [code, results] = msg.body
        if (code === 0) resolve(results)
        else reject(new Error(code === 1 ? 'cancelled' : 'failed'))
      }
      // dbus-next keeps match rules behind its proxies; these two are its own, refcounted.
      this.bus._addMatch(rule).then(() => this.bus.on('message', onMessage)).catch(reject)
      setTimeout(() => { this.bus.removeListener('message', onMessage); reject(new Error('timeout')) }, 120000)
    })
  }

  async ensureSession() {
    await this.connect()
    if (this.session) return
    const { Variant } = this.dbus
    const token = `create${++this.counter}`
    const waiting = this.waitForResponse(token)
    await this.iface.CreateSession({ handle_token: new Variant('s', token), session_handle_token: new Variant('s', 'slandr') })
    const results = await waiting
    this.session = results.session_handle?.value ?? results.session_handle
  }

  /**
   * Binds the shortcuts given (name → binding, or null to leave unbound).
   * The portal keeps what the user agreed to; asking again with the same
   * triggers passes without a dialog on GNOME. Returns what it bound,
   * name → the trigger as the desktop describes it.
   */
  async bind(bindings) {
    await this.ensureSession()
    const { Variant } = this.dbus
    const list = Object.entries(bindings).filter(([, b]) => b).map(([name, b]) => [name, { description: new Variant('s', DESCRIPTIONS[name] ?? name), preferred_trigger: new Variant('s', toPortalTrigger(b)) }])
    if (!list.length) return {}
    const token = `bind${++this.counter}`
    const waiting = this.waitForResponse(token)
    await this.iface.BindShortcuts(this.session, list, '', { handle_token: new Variant('s', token) })
    const results = await waiting
    const bound = {}
    for (const [name, props] of (results.shortcuts?.value ?? results.shortcuts ?? [])) bound[name] = props.trigger_description?.value ?? ''
    return bound
  }

  close() {
    if (this.bus) this.bus.disconnect()
    this.bus = null; this.iface = null; this.session = null
  }
}
