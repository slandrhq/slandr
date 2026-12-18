// End to end (0.9.18, part two): in the real desktop app, with its window hidden in the tray, a call in a DM rings:
// the window comes forward without being focused, it's flashing, the tray names who is calling, and the page shows
// the ring card; declining stops it, and the tray goes back. Not part of `npm test`: it needs a display and a running
// instance with its client.
//   APP_URL=http://localhost:5173 API_URL=http://localhost:3000 xvfb-run -a node apps/desktop/test/ring.e2e.mjs
// The accounts are the integration suites' (apps/server/test/integration/helpers.mjs: DATABASE_URL for their fixtures).
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(DESKTOP, '../..')
const APP = process.env.APP_URL ?? 'http://localhost:5173'
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const { check, finish, signUp, deleteAccount, cleanupLeftovers, http, joinByInvite } = await import(`${REPO}/apps/server/test/integration/helpers.mjs`)

try { await fetch(`${APP}/api/instance`) } catch {
  console.log(`SKIP  no instance answers at ${APP}`)
  await finish()
}
const P = 'it-dkring'
await cleanupLeftovers(P)
const theo = await signUp(P, 'theo', 'Theo Desk'), mara = await signUp(P, 'mara', 'Mara Rings')
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-'))
let app, serverId
try {
  serverId = (await http(mara.cookie, 'POST', '/api/servers', { name: 'Ring Test' })).json.server.id
  await joinByInvite(mara, serverId, theo)
  const dm = (await http(mara.cookie, 'POST', '/api/dms', { userId: theo.id })).json.channelId

  // SLANDR_DEV_CLIENT: the instance's own client (the one being tested), not the app's built copy
  const env = { ...process.env, SLANDR_DATA_DIR: data, SLANDR_INSTANCE: APP, SLANDR_DEV_CLIENT: '1', ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [DESKTOP], env })
  await app.evaluate(async ({ session }, { url, cookies }) => {
    for (const c of cookies) await session.defaultSession.cookies.set({ url, name: c.name, value: c.value })
  }, { url: APP, cookies: theo.cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('=') } }) })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(APP)); if (!page) await new Promise((r) => setTimeout(r, 200)) }
  check('the app shows the instance', true, !!page)
  await page.goto(`${APP}/home`)
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20000 })
  // Every flash of the taskbar button is written down, and the window put away in the tray
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    globalThis.flashes = []
    const flash = win.flashFrame.bind(win)
    win.flashFrame = (on) => { globalThis.flashes.push(on); flash(on) }
    win.hide()
  })
  const tray = () => page.evaluate(() => window.slandrDesktop.debug.tray())
  check('hidden in the tray, nothing ringing', [false, null], await tray().then((t) => [t.visible, t.ring]))

  check('Mara calls', 200, (await http(mara.cookie, 'POST', `/api/dms/${dm}/call`, {})).status)
  await page.locator('[data-ring]').waitFor({ timeout: 15000 })
  for (let i = 0; i < 50 && !(await tray()).ring; i++) await new Promise((r) => setTimeout(r, 100))
  const ringing = await tray()
  check('the page shows the ring card', true, await page.locator('[data-ring]').isVisible())
  check('the window comes forward, flashing, without the keyboard', [true, ['shown', 'flashing'], false], [ringing.visible, ringing.rang, ringing.focused])
  check('…the tray says who is calling', 'Mara Rings', ringing.ring?.from)
  check('…and the taskbar button flashed', [true], await app.evaluate(() => globalThis.flashes))

  await page.locator('[data-ring]').getByRole('button', { name: 'Decline' }).click()
  for (let i = 0; i < 50 && (await tray()).ring; i++) await new Promise((r) => setTimeout(r, 100))
  check('declined: the tray goes back, the flashing stops, and the window returns to the tray it came from', [null, ['stopped', 'hidden'], [true, false], false],
    await tray().then(async (t) => [t.ring, t.rang, await app.evaluate(() => globalThis.flashes), t.visible]))
} catch (err) {
  console.error(err)
  check('the test ran to the end', true, false)
} finally {
  await app?.close().catch(() => {})
  rmSync(data, { recursive: true, force: true })
  if (serverId) await http(mara.cookie, 'DELETE', `/api/servers/${serverId}`)
  await deleteAccount(theo)
  await deleteAccount(mara)
  await finish()
}
