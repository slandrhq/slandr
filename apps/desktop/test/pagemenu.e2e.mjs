// End to end (0.9.18, part six): in the real desktop app, where the page draws its own right-click menu (a message, a
// person, a channel) the shell's menu stays out, and where the page draws none (the message box) the shell's shows.
// Not part of `npm test`: it needs a display and a running instance with its client.
//   APP_URL=http://localhost:5173 API_URL=http://localhost:3000 xvfb-run -a node apps/desktop/test/pagemenu.e2e.mjs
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
const { check, finish, signUp, deleteAccount, cleanupLeftovers, http, connect, emit } = await import(`${REPO}/apps/server/test/integration/helpers.mjs`)

try { await fetch(`${APP}/api/instance`) } catch {
  console.log(`SKIP  no instance answers at ${APP}`)
  await finish()
}
const P = 'it-dkmenu'
await cleanupLeftovers(P)
const O = await signUp(P, 'o', 'Olga Owner')
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-'))
let app, serverId
try {
  const srv = (await http(O.cookie, 'POST', '/api/servers', { name: 'Shell Test' })).json
  serverId = srv.server.id
  const general = srv.defaultChannelId
  const so = await connect(O)
  await emit(so, 'channel:join', { channelId: general })
  await emit(so, 'message:send', { channelId: general, content: 'A message with its own menu.', nonce: crypto.randomUUID() })
  so.disconnect()

  // SLANDR_DEV_CLIENT: the instance's own client (the one being tested), not the app's built copy
  const env = { ...process.env, SLANDR_DATA_DIR: data, SLANDR_INSTANCE: APP, SLANDR_DEV_CLIENT: '1', ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [DESKTOP], env })
  // Signed in as the account, in the instance's view
  await app.evaluate(async ({ session }, { url, cookies }) => {
    for (const c of cookies) await session.defaultSession.cookies.set({ url, name: c.name, value: c.value })
  }, { url: APP, cookies: O.cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('=') } }) })
  // Every native menu the shell pops is recorded instead of shown
  await app.evaluate(({ Menu }) => {
    globalThis.popped = []
    Menu.prototype.popup = function () { globalThis.popped.push(this.items.filter((i) => i.type !== 'separator').map((i) => i.label)) }
  })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(APP)); if (!page) await new Promise((r) => setTimeout(r, 200)) }
  check('the app shows the instance', true, !!page)
  await page.goto(`${APP}/channels/${serverId}/${general}`)
  const message = page.locator('article', { hasText: 'A message with its own menu.' })
  await message.waitFor({ timeout: 20000 })

  // A right click through the window, as a mouse makes it (sendInputEvent reaches Chromium as a real click)
  const rightClick = async (locator) => {
    const box = await locator.boundingBox()
    await app.evaluate(({ webContents }, [url, x, y]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'right', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 })
    }, [APP, Math.round(box.x + Math.min(200, box.width / 2)), Math.round(box.y + box.height / 2)])
    await page.waitForTimeout(700)
  }
  const popped = () => app.evaluate(() => globalThis.popped.splice(0))

  await rightClick(message)
  check('on a message: the page’s own menu', true, await page.getByRole('menu', { name: /^Message from/ }).isVisible())
  check('…and nothing from the shell', [], await popped())
  await page.keyboard.press('Escape')

  await rightClick(message.getByText('Olga Owner', { exact: true }))
  check('on a person’s name: the page’s own menu', true, await page.getByRole('menu', { name: 'Olga Owner' }).isVisible())
  check('…and nothing from the shell', [], await popped())
  await page.keyboard.press('Escape')

  await rightClick(page.locator('nav a', { hasText: 'chat' }).first())
  check('on a channel: the page’s own menu', true, await page.getByRole('menu', { name: /notifications$/ }).isVisible())
  check('…and nothing from the shell', [], await popped())
  await page.keyboard.press('Escape')

  await rightClick(page.locator('textarea').first())
  const shell = await popped()
  check('in the message box, where the page draws none: the shell’s own menu', true, shell.length === 1 && shell[0].includes('Paste'))
  check('…and no menu of the page’s', 0, await page.getByRole('menu').count())
} catch (err) {
  console.error(err)
  check('the test ran to the end', true, false)
} finally {
  await app?.close().catch(() => {})
  rmSync(data, { recursive: true, force: true })
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  await deleteAccount(O)
  await finish()
}
