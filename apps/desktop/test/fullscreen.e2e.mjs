// End to end (0.10.2 fullscreen): in the real desktop app, full screen fills the screen. With Windows' title strip
// (SLANDR_TEST_STRIP, the same strip and overlaid buttons on Linux), a page's full screen (a share's Full screen) and
// the window's own (F11) hide the strip with no height and give the page the whole window; leaving brings the strip
// back with the page under it, in the colors the page reported meanwhile. Then, without the switch, Linux's layout
// (no strip) is unchanged in both states: the page at the window's content size, as views.js reads it there. Makes no accounts and writes nothing on the instance. Not part of `npm test`:
// it needs a display and a running instance with its client.
//   APP_URL=http://localhost:5173 xvfb-run -a node apps/desktop/test/fullscreen.e2e.mjs
// Under xvfb there's no window manager: the window's own full-screen events still fire (Electron sets the state
// itself), but its content size reads as the size before full screen while it's full; a full window's size is the
// screen's, so with the switch full screen is measured against the screen (views.js lays out so too, under the switch
// only: everywhere else it takes the content size, which a window manager keeps true). Without a window manager the X
// server also takes the window's new size a moment after the event, with no resize after it: a step taken at once
// reads the size before, so each step waits 300 ms once its layout is right (a window manager sends a resize then).
// A real click through the window (the strip's drag region
// left over the page) can't be made here: the owner's hand check on Windows covers it.
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP = process.env.APP_URL ?? 'http://localhost:5173'
// A second instance: the same one under another origin (another view)
const OTHER = APP.replace('//localhost:', '//127.0.0.1:')
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')

let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
const finish = () => { console.log(`---\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try { await fetch(`${APP}/api/instance`) } catch {
  console.log(`SKIP  no instance answers at ${APP}`)
  finish()
}

let app = null
const dirs = []
async function launch(strip) {
  const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-'))
  dirs.push(data)
  // SLANDR_DEV_CLIENT: the instance's own client (the one being tested), not the app's built copy
  const env = { ...process.env, SLANDR_DATA_DIR: data, SLANDR_INSTANCE: APP, SLANDR_DEV_CLIENT: '1', ELECTRON_DISABLE_SANDBOX: '1' }
  if (strip) env.SLANDR_TEST_STRIP = '1'
  else delete env.SLANDR_TEST_STRIP
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [DESKTOP], env })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(APP)); if (!page) await sleep(200) }
  check(`${strip ? 'with' : 'without'} the strip: the app shows the instance`, true, !!page)
  await page.locator('body *').first().waitFor({ timeout: 20000 })
  // Every full-screen event the window and the views send, and every color given to the overlaid buttons, written down
  await app.evaluate(({ BrowserWindow, webContents, screen, app: electronApp }) => {
    const win = BrowserWindow.getAllWindows()[0]
    globalThis.events = []
    globalThis.overlays = []
    const note = (what) => globalThis.events.push(what)
    for (const e of ['enter-full-screen', 'leave-full-screen']) win.on(e, () => note(`window ${e}`))
    const watch = (wc) => { for (const e of ['enter-html-full-screen', 'leave-html-full-screen']) wc.on(e, () => note(`view ${e}`)) }
    for (const wc of webContents.getAllWebContents()) watch(wc)
    electronApp.on('web-contents-created', (_e, wc) => watch(wc))
    const overlay = win.setTitleBarOverlay.bind(win)
    win.setTitleBarOverlay = (o) => { globalThis.overlays.push({ color: o.color, full: win.isFullScreen() }); overlay(o) }
    // The content size the layout read last, and how often anything asked which screen the window is on (views.js asks
    // only under the switch); look() reads the content size past the spy
    const content = win.getContentSize.bind(win)
    globalThis.contentSize = content
    globalThis.laid = null
    win.getContentSize = () => (globalThis.laid = content())
    globalThis.displayReads = 0
    const matching = screen.getDisplayMatching.bind(screen)
    screen.getDisplayMatching = (r) => { globalThis.displayReads++; return matching(r) }
  })
  return page
}

/** What's on screen, read in the main process: the window, the strip, and the view shown with its page's height. */
const look = () => app.evaluate(async ({ BrowserWindow, screen }) => {
  const win = BrowserWindow.getAllWindows()[0]
  const kids = win.contentView.children
  const strip = kids.find((v) => v.webContents.getURL().startsWith('slandr-app://strip'))
  const shown = kids.filter((v) => v !== strip && v.getVisible())
  const page = shown[0]
  const at = (v) => { const b = v.getBounds(); return [b.x, b.y, b.width, b.height] }
  return {
    full: win.isFullScreen(),
    content: globalThis.contentSize(),
    laid: globalThis.laid,
    displayReads: globalThis.displayReads,
    screen: [screen.getPrimaryDisplay().bounds.width, screen.getPrimaryDisplay().bounds.height],
    strip: strip ? { visible: strip.getVisible(), at: at(strip), bg: await strip.webContents.executeJavaScript("document.documentElement.style.getPropertyValue('--bg')").catch(() => null) } : null,
    shown: shown.length,
    url: page?.webContents.getURL() ?? null,
    page: page ? at(page) : null,
    inner: page ? await page.webContents.executeJavaScript('innerHeight').catch(() => null) : null,
    pageFull: page ? await page.webContents.executeJavaScript('!!document.fullscreenElement').catch(() => null) : null,
    hidden: kids.filter((v) => v !== strip && !v.getVisible()).map((v) => at(v)),
  }
})
/**
 * What the layout should be: with the strip, full screen over the whole screen with the strip hidden, else the strip
 * 30 px and the page under it; without it, the page at the window's content size in both states, as the layout read
 * it (under xvfb the content size read inside the window's full-screen event is the screen's, and read later it's the
 * size from before: the layout's own read is the one it must follow).
 */
function expected(s, { strip, full }) {
  const [w, h] = full && strip ? s.screen : !strip && full ? (s.laid ?? s.content) : s.content
  if (!strip) return { strip: null, page: [0, 0, w, h], inner: h }
  return full
    ? { strip: { visible: false, at: [0, 0, w, 0] }, page: [0, 0, w, h], inner: h }
    : { strip: { visible: true, at: [0, 0, w, 30] }, page: [0, 30, w, h - 30], inner: h - 30 }
}
const shape = (s) => ({ strip: s.strip ? { visible: s.strip.visible, at: s.strip.at } : null, page: s.page, inner: s.inner })
/** Waits (up to 5 s) for the layout to settle as `full` says, then checks it. */
async function expect(name, { strip = true, full }) {
  let s
  for (let i = 0; i < 50; i++) {
    s = await look()
    if (s.full === full) {
      if (JSON.stringify(shape(s)) === JSON.stringify(expected(s, { strip, full }))) break
    }
    await sleep(100)
  }
  check(name, expected(s, { strip, full }), shape(s))
  await sleep(300)
  return s
}
/** Runs code in a view's page as if the person did it (a user gesture, as a click on Full screen is). */
const inView = (prefix, code) => app.evaluate(({ webContents }, [prefix, code]) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(prefix))
  return wc ? wc.executeJavaScript(code, true) : 'no such view'
}, [prefix, code])
// The promise of requestFullscreen isn't waited for: it resolves when the window has changed, and the checks wait for that
const enterHtml = (prefix = APP) => inView(prefix, 'document.documentElement.requestFullscreen().catch((e) => { window.__refused = e.name }); 1')
const leaveHtml = (prefix = APP) => inView(prefix, 'document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : null; 1')
// Esc, pressed in a view's page (focused first, as a person's click there would)
const esc = (prefix = APP) => app.evaluate(({ webContents }, prefix) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(prefix))
  wc.focus()
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
}, prefix)
const setFull = (on) => app.evaluate(({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on), on)
const events = () => app.evaluate(() => globalThis.events.splice(0))

try {
  let page = await launch(true)
  const s0 = await expect('with the strip: before full screen, the strip 30 px and the page under it', { full: false })
  console.log(`INFO  the window ${s0.content.join('x')}, the screen ${s0.screen.join('x')}`)
  await events()

  // 1. The page's own full screen (the stage's Full screen, a video's), and leaving it
  await enterHtml()
  await expect('1. a page in full screen: the strip hidden with no height, the page over the whole screen', { full: true })
  console.log(`INFO  entering a page's full screen sent: ${(await events()).join(', ') || 'nothing'}`)
  await leaveHtml()
  await expect('1. …and left: the strip back, the page 30 px down', { full: false })
  console.log(`INFO  leaving it sent: ${(await events()).join(', ') || 'nothing'}`)
  // …and left by Esc, the way the docs name
  await enterHtml()
  await expect('1. a page in full screen again', { full: true })
  await events()
  await esc()
  const s1 = await expect('1. …and left by Esc: the strip back at 30, the page 30 px down', { full: false })
  check('1. …and the page itself is out of full screen', false, s1.pageFull)
  console.log(`INFO  Esc sent: ${(await events()).join(', ') || 'nothing'}`)

  // 2. The window's own full screen (F11, the menu's togglefullscreen)
  await setFull(true)
  await expect('2. the window in full screen (F11): the strip hidden, the page over the whole screen', { full: true })
  console.log(`INFO  the window's full screen sent: ${(await events()).join(', ') || 'nothing'}`)
  await setFull(false)
  await expect('2. …and left: the strip back, the page 30 px down', { full: false })
  console.log(`INFO  leaving it sent: ${(await events()).join(', ') || 'nothing'}`)

  // 3. The welcome page (Add an instance): the same for the window's full screen; a page's own is refused there
  check('3. the welcome page opens', true, await page.evaluate(() => window.slandrDesktop.instances.openAdd()))
  for (let i = 0; i < 50 && !(await look()).url?.startsWith('slandr-app://welcome'); i++) await sleep(100)
  await expect('3. the welcome page: the strip and the page under it', { full: false })
  await enterHtml('slandr-app://welcome')
  await sleep(1000)
  check('3. the welcome page may not take full screen itself (permissions.js), and nothing moves', [false, null], await look().then((s) => [s.full, s.strip.visible === true && s.page[1] === 30 ? null : s.page]))
  await setFull(true)
  await expect('3. the welcome page with the window in full screen: the strip hidden, the page over the whole screen', { full: true })
  await setFull(false)
  await expect('3. …and left: the strip back over the welcome page', { full: false })
  const first = await inView('slandr-app://welcome', 'window.slandrDesktop.instances.list().then((l) => l.current)')
  await inView('slandr-app://welcome', `window.slandrDesktop.instances.switchTo(${JSON.stringify(first)})`)
  for (let i = 0; i < 50 && !(await look()).url?.startsWith(APP); i++) await sleep(100)
  await expect('3. back to the instance: the strip and the page under it', { full: false })

  // 4. A page's full screen inside a window already in full screen: leaving the page's keeps the window's
  await setFull(true)
  await expect('4. the window in full screen', { full: true })
  await enterHtml()
  for (let i = 0; i < 30 && !(await look()).pageFull; i++) await sleep(100)
  await expect('4. …and a page in full screen inside it: still the whole screen', { full: true })
  await leaveHtml()
  await sleep(1000)
  const s4 = await look()
  console.log(`INFO  after the page left its full screen inside the window's: the window ${s4.full ? 'stays' : 'left'} full screen`)
  await expect(`4. …the page's left: the layout follows the window (${s4.full ? 'still full, the strip still hidden' : 'left too'})`, { full: s4.full })
  await setFull(false)
  await expect('4. …and the window left too: the strip back', { full: false })
  await events()

  // 5. Many at once: twenty enters and leaves as fast as they go, both ways by turns, then the state against the window's
  for (let i = 0; i < 20; i++) {
    if (i % 2) { await setFull(true); await setFull(false) } else { await enterHtml(); await leaveHtml() }
  }
  await sleep(1000)
  let s5 = await look()
  console.log(`INFO  twenty at once, ending out: the window ${s5.full ? 'is' : 'isn’t'} full screen, the page ${s5.pageFull ? 'is' : 'isn’t'}`)
  await expect('5. twenty enters and leaves at once, ending out: the layout matches the window', { full: s5.full })
  for (let i = 0; i < 20; i++) {
    if (i % 2) { await setFull(false); await setFull(true) } else { await leaveHtml(); await enterHtml() }
  }
  await sleep(1000)
  s5 = await look()
  console.log(`INFO  twenty more, ending in: the window ${s5.full ? 'is' : 'isn’t'} full screen, the page ${s5.pageFull ? 'is' : 'isn’t'}`)
  await expect('5. …ending in: the layout matches the window', { full: s5.full })
  await leaveHtml(); await setFull(false)
  await expect('5. …all left: the strip back', { full: false })
  console.log(`INFO  the forty sent ${(await events()).length} events`)

  // 5. Two instances: a page full screen in one, the other shown while it is
  const added = await page.evaluate((other) => window.slandrDesktop.instances.add(other), OTHER)
  for (let i = 0; i < 100 && !(await look()).url?.startsWith(OTHER); i++) await sleep(100)
  await inView(OTHER, 'new Promise((r) => (document.readyState === "complete" ? r() : addEventListener("load", r)))')
  check('5. a second instance (another view) is added and shown', [true, true], [added.ok, (await look()).url?.startsWith(OTHER) ?? false])
  await expect('5. the second instance: the strip and the page under it', { full: false })
  await enterHtml(OTHER)
  await expect('5. the second instance’s page in full screen', { full: true })
  const firstId = await inView(OTHER, 'window.slandrDesktop.instances.list().then((l) => l.instances.find((i) => i.origin !== location.origin).id)')
  await inView(OTHER, `window.slandrDesktop.instances.switchTo(${JSON.stringify(firstId)})`)
  for (let i = 0; i < 50 && !(await look()).url?.startsWith(APP); i++) await sleep(100)
  const s5b = await look()
  check('5. the first instance shown while the other’s page is full screen: the window still full, the view behind hidden', [true, true], [s5b.full, s5b.url.startsWith(APP)])
  await expect('5. …the first instance over the whole screen, the strip hidden', { full: true })
  await setFull(false)
  await expect('5. …F11 then: the window leaves full screen, whatever the hidden page thinks; the strip back, the page under it', { full: false })
  console.log(`INFO  the hidden page still thinks it's full screen: ${await inView(OTHER, '!!document.fullscreenElement')}`)
  const behind = (await look()).hidden
  check('5. …and the views behind (the other instance, the welcome page) sit under the strip too', behind.map(() => [0, 30, s5b.content[0], s5b.content[1] - 30]), behind)
  await leaveHtml(OTHER)
  await sleep(500)
  await expect('5. …the hidden page leaves its full screen later: nothing moves', { full: false })

  // 6. Honest use after all of that: full screen, the page reports a new theme meanwhile, F11 off: the strip and the
  // buttons take it on leaving, and the buttons were left alone while full
  page = app.windows().find((p) => p.url().startsWith(APP))
  await setFull(true)
  await expect('6. full screen again', { full: true })
  await app.evaluate(() => { globalThis.overlays = [] })
  await page.evaluate(() => window.slandrDesktop.setTheme({ paper: '#123456', line: '#234567', ink: '#fedcba' }))
  await sleep(500)
  check('6. a theme reported while full screen: the overlaid buttons aren’t touched', [], await app.evaluate(() => globalThis.overlays))
  await setFull(false)
  const s6 = await expect('6. F11 off: the strip at 30, the page at 30', { full: false })
  check('6. with the switch, the layout asked which screen the window is on while full (the xvfb workaround)', true, s6.displayReads > 0)
  check('6. …the strip in the theme reported while full screen', '#123456', s6.strip.bg)
  check('6. …and the buttons too, once full screen was over', [{ color: '#123456', full: false }], await app.evaluate(() => globalThis.overlays))

  await app.close()
  app = null

  // Without the switch (Linux as it ships): no strip, and the page fills the window (its content size) in both states
  page = await launch(false)
  await expect('Linux: no strip, the page over the whole window', { strip: false, full: false })
  await enterHtml()
  await expect('Linux: a page in full screen: the page at the window’s content size', { strip: false, full: true })
  await leaveHtml()
  await expect('Linux: …left: the page over the whole window', { strip: false, full: false })
  await setFull(true)
  await expect('Linux: the window in full screen: the page at the window’s content size', { strip: false, full: true })
  await setFull(false)
  await expect('Linux: …left: the page over the whole window', { strip: false, full: false })
  check('Linux: the layout never asked which screen the window is on (the content size only)', 0, (await look()).displayReads)
} catch (err) {
  console.error(err)
  check('the test ran to the end', true, false)
} finally {
  await app?.close().catch(() => {})
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  finish()
}
