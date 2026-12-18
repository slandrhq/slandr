// End to end (0.9.18, part five): in the real desktop app, a page with a save bar showing holds its changes, and the
// app asks before they're lost, in the page's words: a reload asks (and is kept on "Keep editing", done on "Leave
// without saving"), and so does a quit; with nothing unsaved (after a reload let go, too) a quit asks nothing. The
// app's dialogs are recorded and answered instead of shown.
// Not part of `npm test`: it needs a display and a running instance with its client.
//   APP_URL=http://localhost:5173 API_URL=http://localhost:3000 xvfb-run -a node apps/desktop/test/leave.e2e.mjs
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
const { check, finish, signUp, deleteAccount, cleanupLeftovers, http } = await import(`${REPO}/apps/server/test/integration/helpers.mjs`)

try { await fetch(`${APP}/api/instance`) } catch {
  console.log(`SKIP  no instance answers at ${APP}`)
  await finish()
}
const P = 'it-dkleave'
await cleanupLeftovers(P)
const O = await signUp(P, 'o', 'Olga Owner')
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let app, serverId
try {
  serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Leave Test' })).json.server.id

  // SLANDR_DEV_CLIENT: the instance's own client (the one being tested), not the app's built copy
  const env = { ...process.env, SLANDR_DATA_DIR: data, SLANDR_INSTANCE: APP, SLANDR_DEV_CLIENT: '1', ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [DESKTOP], env })
  let closed = false
  app.on('close', () => { closed = true })
  await app.evaluate(async ({ session }, { url, cookies }) => {
    for (const c of cookies) await session.defaultSession.cookies.set({ url, name: c.name, value: c.value })
  }, { url: APP, cookies: O.cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('=') } }) })
  // Every question the app asks is recorded and answered with globalThis.answer (0: Keep editing, 1: go ahead)
  await app.evaluate(({ dialog }) => {
    globalThis.asked = []
    globalThis.answer = 0
    dialog.showMessageBoxSync = (_win, o) => { globalThis.asked.push(o.message); return globalThis.answer }
    dialog.showMessageBox = async (_win, o) => { globalThis.asked.push(o.message); return { response: globalThis.answer } }
  })
  const asked = () => app.evaluate(() => globalThis.asked.splice(0))
  const answer = (n) => app.evaluate((_e, n) => { globalThis.answer = n }, n)
  const reload = () => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url)).reload(), APP)

  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(APP)); if (!page) await sleep(200) }
  check('the app shows the instance', true, !!page)
  // The page's beforeunload is the app's to answer (will-prevent-unload), not Playwright's: its own handling, which
  // answers a dialog Electron has already taken, is turned off by listening
  page.on('dialog', () => {})
  await page.goto(`${APP}/servers/${serverId}/settings`)
  const name = page.locator('#server-name')
  await name.waitFor({ timeout: 20000 })
  const unsaved = async () => { await name.fill(`Leave Test ${Date.now() % 1000}`); await page.getByRole('button', { name: 'Save changes' }).waitFor({ timeout: 5000 }) }
  await unsaved()
  await page.evaluate(() => { window.leaveMark = true })

  // A reload, with the save bar showing
  await reload()
  await sleep(1000)
  check('a reload with changes unsaved asks, in the page’s words', ['Leave without saving?'], await asked())
  check('…“Keep editing”: no reload, the changes still there', [true, true], [await page.evaluate(() => window.leaveMark === true), await page.getByRole('button', { name: 'Save changes' }).isVisible()])
  await answer(1)
  await reload()
  await name.waitFor({ timeout: 20000 })
  check('…“Leave without saving”: reloaded, the changes gone', [['Leave without saving?'], false, 'Leave Test'],
    [await asked(), await page.evaluate(() => window.leaveMark === true), await name.inputValue()])

  // A quit, with the save bar showing
  await answer(0)
  await unsaved()
  await sleep(300)
  await app.evaluate(({ app }) => app.quit())
  await sleep(1000)
  check('a quit with changes unsaved asks first', ['Quit without saving?'], await asked())
  check('…“Keep editing”: the app is still there, the changes too', [false, true], [closed, await page.getByRole('button', { name: 'Save changes' }).isVisible()])

  // The page let go by a reload holds nothing any more (its word went with it): a quit after it asks nothing
  await answer(1)
  await reload()
  await name.waitFor({ timeout: 20000 })
  check('a reload let go with the changes unsaved', [['Leave without saving?'], 'Leave Test'], [await asked(), await name.inputValue()])
  await answer(0)
  await sleep(300)
  await app.evaluate(({ app }) => app.quit())
  for (let i = 0; i < 50 && !closed; i++) await sleep(200)
  // (A question would have been answered "Keep editing", and the app would still be there)
  check('…then a quit, with nothing unsaved now, asks nothing and quits', true, closed)
} catch (err) {
  console.error(err)
  check('the test ran to the end', true, false)
} finally {
  // (A question still to come is let go, so closing never waits on it)
  await app?.evaluate(() => { globalThis.answer = 1 }).catch(() => {})
  await app?.close().catch(() => {})
  rmSync(data, { recursive: true, force: true })
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  await deleteAccount(O)
  await finish()
}
