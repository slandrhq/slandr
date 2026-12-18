// The zoom (0.9.16), driven through Playwright: Ctrl and + / − / 0 step
// through Appearance's zooms on the instance's page and the app keeps the
// choice; a change from the page (Appearance) is the same zoom; the next start
// puts it back; the share picker keeps its own. Needs the development instance
// (pnpm dev:client, pnpm dev:server); loads the instance's own client
// (SLANDR_DEV_CLIENT), so no build is needed. With SLANDR_TEST_EMAIL and
// SLANDR_TEST_PASSWORD it also signs in and uses Appearance → Zoom:
//   SLANDR_TEST_EMAIL=… SLANDR_TEST_PASSWORD=… node --test apps/desktop/test/zoom.test.mjs
// SLANDR_TEST_SHOTS=<folder> keeps a picture of Appearance at 80%, 100% and 150%.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
const INSTANCE = process.env.SLANDR_TEST_INSTANCE ?? 'http://localhost:5173'
const email = process.env.SLANDR_TEST_EMAIL, password = process.env.SLANDR_TEST_PASSWORD
const shots = process.env.SLANDR_TEST_SHOTS
const reachable = await fetch(`${INSTANCE}/api/instance`).then((r) => r.ok).catch(() => false)
const mod = process.platform === 'darwin' ? 'meta' : 'control'

async function pageFor(app, origin, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const p of app.windows()) if (p.url().startsWith(origin)) return p
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`no page for ${origin}; pages: ${app.windows().map((p) => p.url()).join(', ')}`)
}

const launch = (data) => {
  const env = { ...process.env, SLANDR_DATA_DIR: data, SLANDR_INSTANCE: INSTANCE, SLANDR_DEV_CLIENT: '1', ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({ args: [path.join(here, '..')], env })
}
/** The zoom of the view whose page is on `origin`, as the shell sees it. */
const zoomOf = (app, origin) => app.evaluate(({ webContents }, o) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(o))?.getZoomFactor(), origin)
const kept = (data) => { try { return JSON.parse(readFileSync(path.join(data, 'preferences.json'), 'utf8')).zoom } catch { return undefined } }
/** A key press as the window gets one (Playwright's own keyboard goes to the page past the shell, so it never zooms). */
const press = (app, origin, keyCode, modifiers = [mod]) => app.evaluate(({ webContents }, [o, k, m]) => {
  const w = webContents.getAllWebContents().find((c) => c.getURL().startsWith(o))
  w.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m })
  w.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m })
}, [origin, keyCode, modifiers])
/** Waits for the view's zoom to be `want` (a change crosses to the shell and back). */
async function zoomBecomes(app, origin, want) {
  const deadline = Date.now() + 5000
  let now
  while (Date.now() < deadline) {
    now = await zoomOf(app, origin)
    if (Math.abs(now - want) < 0.001) return
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.fail(`zoom ${now}, wanted ${want}`)
}

test('the zoom: the keys, the page, the next start, the small windows', { skip: !reachable ? `no instance at ${INSTANCE}` : false }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), 'slandr-zoom-'))
  let app = await launch(data)
  try {
    let page = await pageFor(app, INSTANCE)
    await page.waitForLoadState('domcontentloaded')
    assert.equal(await zoomOf(app, INSTANCE), 1, 'a new computer starts at 100%')

    // The keys: one step a press, in Appearance's steps, kept by the app
    await press(app, INSTANCE, '=')
    await zoomBecomes(app, INSTANCE, 1.1)
    assert.equal(kept(data), 1.1, 'kept with the preferences')
    await press(app, INSTANCE, 'Plus', [mod, 'shift'])
    await zoomBecomes(app, INSTANCE, 1.25)
    for (let i = 0; i < 4; i++) await press(app, INSTANCE, '-')
    await zoomBecomes(app, INSTANCE, 0.8)
    await press(app, INSTANCE, '-')
    await zoomBecomes(app, INSTANCE, 0.8) // the smallest stays the smallest
    await press(app, INSTANCE, '0')
    await zoomBecomes(app, INSTANCE, 1)
    assert.equal(kept(data), 1)

    // The View menu's items (Alt shows the menu on Windows and Linux) are the same steps
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === 'Zoom In').click())
    await zoomBecomes(app, INSTANCE, 1.1)
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === 'Actual Size').click())
    await zoomBecomes(app, INSTANCE, 1)

    // The page's side (Appearance uses it): the same zoom, and the page hears of a change from the keys
    await page.evaluate(() => window.slandrDesktop.prefs.set('zoom', 1.5))
    await zoomBecomes(app, INSTANCE, 1.5)
    await page.evaluate(() => { window.__zoomHeard = []; window.slandrDesktop.prefs.onChange((s, v) => { if (s === 'zoom') window.__zoomHeard.push(v) }) })
    await press(app, INSTANCE, '-')
    await zoomBecomes(app, INSTANCE, 1.25)
    assert.deepEqual(await page.evaluate(() => window.__zoomHeard), [1.25], 'the page is told')
    // Something that isn't one of the steps is never put on the window
    await page.evaluate(() => window.slandrDesktop.prefs.set('zoom', 3))
    await zoomBecomes(app, INSTANCE, 1)
    await page.evaluate(() => window.slandrDesktop.prefs.set('zoom', 1.25))
    await zoomBecomes(app, INSTANCE, 1.25)

    // The share picker keeps its own zoom
    void page.evaluate(() => window.slandrDesktop.debug.share())
    const picker = await pageFor(app, 'slandr-app://share')
    await picker.waitForLoadState('domcontentloaded')
    assert.equal(await zoomOf(app, 'slandr-app://share'), 1, 'the share picker is not zoomed')
    await picker.keyboard.press('Escape').catch(() => {}) // it may have closed already

    // The next start puts it back
    await app.close()
    app = await launch(data)
    page = await pageFor(app, INSTANCE)
    await page.waitForLoadState('load')
    await zoomBecomes(app, INSTANCE, 1.25)

    // Appearance → Zoom, signed in
    if (email && password) {
      await page.evaluate(() => window.slandrDesktop.prefs.set('zoom', 1))
      // Signed in from here, its cookie handed to the app (the dev client's own sign-in form goes out without an Origin)
      const res = await fetch(`${INSTANCE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: INSTANCE }, body: JSON.stringify({ email, password }) })
      assert.equal(res.status, 200, 'signed in')
      const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0].split('='))
      await app.evaluate(async ({ session }, [url, list]) => { for (const [name, ...v] of list) await session.defaultSession.cookies.set({ url, name, value: v.join('=') }) }, [INSTANCE, cookies])
      await page.goto(`${INSTANCE}/settings/appearance`)
      const zoom = page.getByRole('group', { name: 'Zoom' })
      await zoom.waitFor({ timeout: 20000 })
      await zoom.scrollIntoViewIfNeeded()
      for (const [label, want] of [['80%', 0.8], ['100%', 1], ['150%', 1.5]]) {
        await zoom.getByRole('button', { name: label }).click()
        await zoomBecomes(app, INSTANCE, want)
        assert.equal(await zoom.getByRole('button', { name: label }).getAttribute('aria-pressed'), 'true')
        if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `desktop-appearance-zoom-${label.replace('%', '')}.png`) }) }
      }
      // The keys move the choice Appearance shows, and a screen reader hears the new zoom
      await press(app, INSTANCE, '-')
      await zoomBecomes(app, INSTANCE, 1.25)
      await page.locator('[data-spoken][data-said="Zoom 125%."]').waitFor({ state: 'attached', timeout: 5000 })
      await page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name: '125%' }).and(page.locator('[aria-pressed=true]')).waitFor({ timeout: 5000 })
      await page.evaluate(() => window.slandrDesktop.prefs.set('zoom', 1))
    }
  } finally {
    await app.close().catch(() => {})
    rmSync(data, { recursive: true, force: true })
  }
})
