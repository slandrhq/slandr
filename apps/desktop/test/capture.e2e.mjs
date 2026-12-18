// End to end (0.10.2, 0102-capture A13): a capture device shared from the desktop app's own picker, in the real app
// (unpackaged, the built copy in apps/client/dist) on X11, against a real instance, with Chromium's fake cameras
// (fake_device_0 to _2; not its fake permission UI, which would skip the app's question and picker) and
// the app's media question stood in for (answered Allow, counted):
//   - Share in a call opens the picker at once (no menu): Devices after the screens, the call's camera marked;
//   - a device chosen: the picker closes, nothing says "Couldn't share", the capture dialog opens on that device, Go
//     live, and a browser in the call sees the share named after it; the screen picker's own path still shares a screen;
//   - Share again while the picker is up opens nothing more;
//   - what a page could try: another view's list, a frame inside the page, a token never offered, a flood of offers
//     and hostile names, a list left for over 30 s;
//   - started with WAYLAND_DISPLAY set (the portal's path), the page has no share.devices and Share is a menu.
// Not part of `npm test`: it needs a display, the built client (pnpm --filter @slandr/client build), and an instance
// with voice whose API and database the suite makes its accounts in (the server suites' helpers): a test instance
// only, never one in use.
//   SLANDR_TEST_INSTANCE=http://localhost:5193 SLANDR_TEST_SECOND=http://127.0.0.1:5193 SLANDR_TEST_TMP=<scratch> \
//   API_URL=… CLIENT_URL=… DATABASE_URL=… REDIS_URL=… xvfb-run -a node apps/desktop/test/capture.e2e.mjs
// (with WAYLAND_DISPLAY unset: with it set the app takes the portal's path from the start)
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { _electron: electron, chromium } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const INSTANCE = process.env.SLANDR_TEST_INSTANCE
const SECOND = process.env.SLANDR_TEST_SECOND

if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
if (!INSTANCE || !SECOND || !process.env.API_URL || !process.env.DATABASE_URL) {
  console.log('SKIP  SLANDR_TEST_INSTANCE, SLANDR_TEST_SECOND, API_URL and DATABASE_URL name the test instance (none set)')
  process.exit(0)
}
if (process.env.WAYLAND_DISPLAY) {
  console.log('SKIP  WAYLAND_DISPLAY is set: run under xvfb-run with it unset')
  process.exit(0)
}
const { check, finish, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, sleep, PASSWORD } = await import('../../server/test/integration/helpers.mjs')
const P = 'dcap'
const note = (line) => console.log(`      ${line}`)
const until = async (fn, ms = 5000, every = 100) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn().catch(() => false)) return Date.now() - t0; await sleep(every) } return null }

if (!(await http(null, 'GET', '/api/instance')).json?.instance?.voiceEnabled) { console.log('SKIP  voice is off on the instance'); await finish() }
await cleanupLeftovers(P)

const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-capture-'))
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: INSTANCE, name: 'Workshop', version: '0.10.1', addedAt: new Date().toISOString() },
  { id: 'b', origin: SECOND, name: 'Second', version: '0.10.1', addedAt: new Date().toISOString() },
], current: 'a' }))

const users = []
let app, browser, log = ''
// Chromium's fake cameras for both; its fake permission UI for the browser only: in the app it would answer for the
// app's own question and pick a screen itself, so neither the question nor the picker would be seen
// (Three: Chromium's second fake camera gives 16-bit depth frames, which preview but never encode, so the share is of the third)
const FAKE = ['--use-fake-device-for-media-stream=device-count=3']
async function launch({ wayland = false } = {}) {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1' }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT', 'WAYLAND_DISPLAY']) delete env[k]
  // The portal's path: the app reads WAYLAND_DISPLAY; the window itself stays on X11 (no Wayland display here)
  if (wayland) env.WAYLAND_DISPLAY = 'slandr-test-no-display'
  // (CAPTURE_DEV_CLIENT=1: the instance's own development client, for its window.slandrRoom when looking into a failure)
  if (process.env.CAPTURE_DEV_CLIENT === '1') env.SLANDR_DEV_CLIENT = '1'
  app = await electron.launch({ args: [DESKTOP, ...FAKE, ...(wayland ? ['--ozone-platform=x11'] : [])], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  // The question, stood in for: counted and answered Allow
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (...args) => {
      const box = args.length > 1 ? args[1] : args[0]
      globalThis.__asked.push(box.message)
      return { response: 0, checkboxChecked: false }
    }
  })
  return pageOf(INSTANCE)
}
async function pageOf(origin, ms = 20000) {
  for (let i = 0; i < ms / 200; i++) {
    const page = app.windows().find((p) => p.url().startsWith(origin + '/'))
    if (page) return page
    await sleep(200)
  }
  return null
}
const pickers = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.getTitle() === 'Share your screen').length)
const pickerPage = async () => { for (let i = 0; i < 50; i++) { const p = app.windows().find((w) => w.url().startsWith('slandr-app://share')); if (p) return p; await sleep(200) } return null }
const asked = () => app.evaluate(() => globalThis.__asked.length)
const controls = (page) => page.getByRole('toolbar', { name: 'Voice controls' })
const shareBtn = (page) => controls(page).getByRole('button', { name: 'Share screen' })
const dialog = (page) => page.getByRole('dialog', { name: 'Share a capture device' })
const couldntShare = (page) => page.getByRole('alert').filter({ hasText: /Couldn.t share/ }).count()
/** The picker's device names once it has listed everything, then closed with Escape. */
async function deviceNamesThenEscape(picker) {
  await picker.waitForSelector('.looking', { state: 'detached', timeout: 15000 })
  const names = await picker.locator('#devices .tile .name').allTextContents()
  await picker.keyboard.press('Escape').catch(() => {})
  if (!picker.isClosed()) await picker.waitForEvent('close', { timeout: 5000 }).catch(() => {})
  return names
}
/** From the page: offer a list, then ask for a share at once (as Share does); the picker's page. */
const offerAndAsk = (page, list) => page.evaluate((list) => {
  window.__asking = navigator.mediaDevices.getDisplayMedia({ video: true })
    .then((s) => { s.getTracks().forEach((t) => t.stop()); return 'open' }, (e) => e.name)
  if (list) window.slandrDesktop.share.devices.offer(list)
}, list)

try {
  // ------------------------------------------------------------------ the instance: an owner in the app, a watcher in a browser
  const owner = await signUp(P, 'owner', 'Theo Owner'), member = await signUp(P, 'member', 'Mara Member')
  users.push(owner, member)
  const serverId = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  await joinByInvite(owner, serverId, member)
  const ch = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hangout', type: 'voice' })).json.channel.id
  const url = `/channels/${serverId}/${ch}`

  let page = await launch()
  check('the app shows the instance', true, !!page)
  page.on('console', (m) => { if (m.type() === 'error') note(`[app page] ${m.text().slice(0, 200)}`) })
  check('X11: the page has share.devices (the app shows its own picker)', ['object', 'function', 'function'],
    await page.evaluate(() => [typeof window.slandrDesktop?.share?.devices, typeof window.slandrDesktop?.share?.devices?.offer, typeof window.slandrDesktop?.share?.onPicked]))
  await page.waitForSelector('#email', { timeout: 20000 })
  await page.fill('#email', owner.email)
  await page.fill('#password', PASSWORD)
  await page.click('button[type=submit]')
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 })
  await page.goto(`${INSTANCE}${url}`)
  await page.evaluate(() => { window.__picked = []; window.slandrDesktop.share.onPicked((info) => window.__picked.push(info)) })
  await page.getByRole('button', { name: 'Join voice' }).click()
  await controls(page).waitFor({ timeout: 20000 })
  await until(() => shareBtn(page).isEnabled(), 15000)
  check('joining asked the app’s question once (answered Allow)', 1, await asked())
  await controls(page).getByRole('button', { name: 'Turn on camera' }).click()
  check('the camera is on (fake_device_0)', true, (await until(() => controls(page).getByRole('button', { name: 'Camera on', pressed: true }).isVisible(), 10000)) !== null)

  browser = await chromium.launch({ args: [...FAKE, '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await ctx.addCookies(member.cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('='), url: INSTANCE } }))
  const M = await ctx.newPage()
  await M.goto(`${INSTANCE}${url}`)
  await M.getByRole('button', { name: 'Join voice' }).click()
  await controls(M).waitFor({ timeout: 20000 })
  await M.waitForFunction(() => window.slandrRoom?.state === 'connected', null, { timeout: 15000 })

  // ------------------------------------------------------------------ A13: Share → the picker's Devices → the dialog → live
  check('Share is one button here, no menu', null, await shareBtn(page).getAttribute('aria-haspopup'))
  await shareBtn(page).click()
  let picker = await pickerPage()
  check('one click: the app’s picker', true, !!picker)
  await picker.waitForSelector('#devices .tile', { timeout: 15000 })
  await picker.waitForSelector('.looking', { state: 'detached', timeout: 15000 })
  const names = await picker.locator('#devices .tile .name').allTextContents()
  check('Devices: the fake cameras, as the page lists them', ['fake_device_0', 'fake_device_1', 'fake_device_2'], names)
  check('…after the screens', true, await picker.evaluate(() => !!(document.querySelector('#screens').compareDocumentPosition(document.querySelector('#devices')) & Node.DOCUMENT_POSITION_FOLLOWING)))
  check('…the call’s camera marked', ['Your camera in this call'], await picker.locator('#devices .tile[data-id="device:0"] .note').allTextContents())
  check('…tokens, never the ids', ['device:0', 'device:1', 'device:2'], await picker.locator('#devices .tile').evaluateAll((ts) => ts.map((t) => t.dataset.id)))
  note(`screens listed: ${await picker.locator('#screens .tile').count()}, windows: ${await picker.locator('#windows .tile').count()}`)
  // Share again while the picker is up: nothing more opens
  await shareBtn(page).click({ timeout: 3000 }).catch(() => {})
  await sleep(1500)
  check('Share again while the picker is up: still one picker', 1, await pickers())
  await picker.locator('#devices .tile[data-id="device:2"]').click()
  check('a device chosen: Next', 'Next', await picker.locator('#share').textContent())
  if (process.env.SLANDR_TEST_SHOTS) await picker.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'capture-e2e-picker.png') })
  await picker.locator('#share').click({ noWaitAfter: true }).catch(() => {})
  check('…the picker closes', true, (await until(async () => (await pickers()) === 0, 5000)) !== null)
  check('…the capture dialog opens', true, (await until(() => dialog(page).isVisible(), 8000)) !== null)
  check('…on the device chosen', 'Video: fake_device_2', await until(async () => (await dialog(page).getByRole('button', { name: /^Video/ }).getAttribute('aria-label')) === 'Video: fake_device_2', 5000) !== null ? 'Video: fake_device_2' : await dialog(page).getByRole('button', { name: /^Video/ }).getAttribute('aria-label'))
  await sleep(500)
  check('…and nothing says "Couldn’t share"', 0, await couldntShare(page))
  const picked = await page.evaluate(() => window.__picked)
  check('the page was told which device (its id, its name), once', [1, 'fake_device_2', true, false], [picked.length, picked[0]?.device?.label, typeof picked[0]?.device?.deviceId === 'string' && picked[0].device.deviceId.length > 0, picked[0]?.ownWindow])
  const goLive = dialog(page).getByRole('button', { name: 'Go live' })
  check('Go live once the preview shows', true, (await until(() => goLive.isEnabled(), 10000)) !== null)
  await goLive.click()
  const seen = await until(() => M.getByText('Theo Owner is sharing fake_device_2').isVisible(), 15000)
  check('the watcher sees the share, named after the device', true, seen !== null)
  note(`the watcher's line after Go live: ${seen} ms`)
  if (seen === null) note(`the app's page: alerts ${JSON.stringify(await page.getByRole('alert').allTextContents())}, dialog open ${await dialog(page).isVisible()}, Stop sharing ${await controls(page).getByRole('button', { name: 'Stop sharing' }).count()}, published ${JSON.stringify(await page.evaluate(() => window.slandrRoom ? [...window.slandrRoom.localParticipant.trackPublications.values()].map((p) => [p.source, p.isMuted, p.track?.mediaStreamTrack?.readyState, p.track?.mediaStreamTrack?.label]) : 'no slandrRoom'))}, problem ${JSON.stringify(await page.evaluate(() => window.slandrVoice?.getState().mediaProblem ?? 'n/a'))}, sent ${JSON.stringify(await page.evaluate(async () => { const pc = window.slandrRoom?.engine?.pcManager?.publisher?.getPC?.() ?? window.slandrRoom?.engine?.pcManager?.publisher?.pc; if (!pc) return 'no pc'; const out = []; (await pc.getStats()).forEach((r) => { if (r.type === 'outbound-rtp' && r.kind === 'video') out.push([r.mid, r.rid, r.frameWidth, r.framesEncoded, r.bytesSent, r.qualityLimitationReason, r.encoderImplementation, r.active]); if (r.type === 'media-source' && r.kind === 'video') out.push(['source', r.trackIdentifier, r.frames, r.width, r.height, r.framesPerSecond]) }); return { out, tx: pc.getTransceivers().map((t) => [t.mid, t.direction, t.currentDirection, t.sender.track?.label, t.sender.track?.readyState, t.sender.track?.muted, t.sender.track?.enabled, JSON.stringify(t.sender.track?.getSettings?.() ?? {}), JSON.stringify(t.sender.getParameters().encodings), t.sender.getParameters().degradationPreference]) } }).catch((e) => String(e)))}; the watcher's lines ${JSON.stringify(await M.getByText(/is sharing/).allTextContents())}`)
  check('…as a screen share, which they choose to watch', true, (await until(() => M.evaluate(() => [...window.slandrRoom.remoteParticipants.values()].some((p) => [...p.trackPublications.values()].some((t) => t.source === 'screen_share'))), 5000)) !== null)
  await controls(page).getByRole('button', { name: 'Stop sharing' }).click()
  check('Stop sharing: the watcher’s line goes', true, (await until(async () => !(await M.getByText('Theo Owner is sharing').isVisible()), 8000)) !== null)

  // ------------------------------------------------------------------ the screen picker's own path, unchanged
  await until(() => shareBtn(page).isEnabled(), 5000)
  await shareBtn(page).click()
  picker = await pickerPage()
  await picker.waitForSelector('.looking', { state: 'detached', timeout: 15000 })
  const screens = await picker.locator('#screens .tile').count()
  if (screens) {
    await picker.locator('#screens .tile').first().click()
    check('a screen chosen: Share, with its name row', ['Share', false], [await picker.locator('#share').textContent(), await picker.locator('#name-row').isHidden()])
    await picker.locator('#share').click({ noWaitAfter: true }).catch(() => {})
    const line = await until(() => M.getByText(/Theo Owner is sharing/).isVisible(), 15000)
    check('a screen chosen: shared as before', true, line !== null)
    note(`the watcher's line: ${await M.getByText(/Theo Owner is sharing/).first().textContent().catch(() => '?')}`)
    check('…with no capture dialog', false, await dialog(page).isVisible())
    await controls(page).getByRole('button', { name: 'Stop sharing' }).click()
    await until(async () => !(await M.getByText(/Theo Owner is sharing/).isVisible()), 8000)
  } else {
    console.log('SKIP  no screen listed under this display: the screen path not tried')
    await deviceNamesThenEscape(picker)
  }
  const pickedBefore = (await page.evaluate(() => window.__picked)).length
  // What a cancel ends as, for the page (Escape in the picker)
  await offerAndAsk(page, null)
  await deviceNamesThenEscape(await pickerPage())
  const cancelled = await page.evaluate(() => window.__asking)
  note(`a cancel, for the page: ${cancelled}`)
  check('a cancel is a refusal', true, cancelled !== 'open')

  // ------------------------------------------------------------------ what a page could try
  // A token the picker was never offered, sent by the picker's own page: nothing for the page, the request refused
  const t1 = Date.now()
  await offerAndAsk(page, [{ deviceId: 'real-0', label: 'Offered A', groupId: '' }, { deviceId: 'real-1', label: 'Offered B', groupId: '' }])
  picker = await pickerPage()
  await picker.waitForSelector('#devices .tile', { timeout: 15000 })
  note(`one offer of 2 devices, then a share asked: the picker's devices in ${Date.now() - t1} ms`)
  await picker.evaluate(() => window.slandrShare.choose('device:7', false, ''))
  check('a token never offered: the request ends as a cancel does', cancelled, await page.evaluate(() => window.__asking))
  await sleep(500)
  check('…and the page is told of no device', pickedBefore, (await page.evaluate(() => window.__picked)).length)
  // Not a device's token, nor a source's: also nothing
  await offerAndAsk(page, [{ deviceId: 'real-0', label: 'Offered A', groupId: '' }])
  picker = await pickerPage()
  await picker.waitForSelector('#devices .tile', { timeout: 15000 })
  await picker.evaluate(() => window.slandrShare.choose('device:00', false, ''))
  check('"device:00": no source, no device: ends as a cancel', cancelled, await page.evaluate(() => window.__asking))
  check('…nothing told', pickedBefore, (await page.evaluate(() => window.__picked)).length)

  // A flood: 100 offers of 1000 devices with 100-character names, then one last list with names that look like markup
  const flood = Array.from({ length: 1000 }, (_, i) => ({ deviceId: `flood-${i}`, label: `Flood ${i} ${'x'.repeat(90)}`, groupId: '' }))
  const t0 = Date.now()
  await page.evaluate((flood) => { for (let i = 0; i < 100; i++) window.slandrDesktop.share.devices.offer(flood) }, flood)
  const hostile = [
    { deviceId: 'h1', label: '<img src=x onerror="document.title=\'drawn\'">Elgato', groupId: '' },
    { deviceId: 'h2', label: `Long ${'y'.repeat(5000)}`, groupId: '' },
    { deviceId: 'h3', label: 'Cam ‮gnp.exe‬', groupId: '' },
  ]
  await offerAndAsk(page, hostile)
  picker = await pickerPage()
  await picker.waitForSelector('#devices .tile', { timeout: 20000 })
  note(`100 offers of 1000 devices, then a share asked: the picker's devices in ${Date.now() - t0} ms`)
  const hostileNames = await picker.locator('#devices .tile .name').allTextContents()
  check('a flood, then the last list: only the last list shown, capture-looking first', ['<img src=x onerror="document.title=\'drawn\'">Elgato', `Long ${'y'.repeat(115)}`, 'Cam gnp.exe'], hostileNames)
  check('…drawn as text', [0, 'Share your screen'], [await picker.locator('#devices img').count(), await picker.title()])
  if (process.env.SLANDR_TEST_SHOTS) await picker.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'capture-e2e-hostile.png') })
  await deviceNamesThenEscape(picker)
  check('…Escape: a cancel, nothing told', [cancelled, pickedBefore], [await page.evaluate(() => window.__asking), (await page.evaluate(() => window.__picked)).length])
  // A share asked with no new offer: the last request took its list, so none
  await offerAndAsk(page, null)
  check('the next request without an offer: no Devices row', [], await deviceNamesThenEscape(await pickerPage()))

  // A frame inside the page: another origin's is refused by the page's policy (the copy's frame-src) or by its own (the
  // instance's frame-ancestors), and if one loaded it would have no bridge; one with no origin of its own (sandboxed,
  // as the sign-up check's is) has no bridge and can't reach the page's
  const framed = await page.evaluate((src) => new Promise((resolve) => {
    const f = document.createElement('iframe'); f.src = src; document.body.append(f)
    document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), { once: true })
    setTimeout(() => resolve('no violation here'), 4000)
  }), `${SECOND}/login`)
  const other = page.frames().find((f) => f.url().startsWith(SECOND))
  const otherBridge = other ? await other.evaluate(() => typeof window.slandrDesktop).catch((e) => `not reached: ${e.message.slice(0, 60)}`) : 'never loaded'
  note(`a frame of ${SECOND}: ${framed}; inside it, slandrDesktop: ${otherBridge}`)
  check('a frame of another origin inside the page: refused, or with no bridge', true, framed === 'frame-src' || otherBridge !== 'object')
  await page.evaluate(() => new Promise((resolve) => { const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.name = 'sandboxed'; f.src = 'about:blank'; f.onload = resolve; document.body.append(f); setTimeout(resolve, 3000) }))
  const sandboxed = page.frames().find((f) => f.name() === 'sandboxed')
  note(`frames: ${JSON.stringify(page.frames().map((f) => [f.name(), f.url()]))}`)
  check('a sandboxed frame inside the page: no bridge, none through the page', ['undefined', 'SecurityError'],
    sandboxed ? await sandboxed.evaluate(() => { let through; try { through = typeof window.parent.slandrDesktop } catch (e) { through = e.name } return [typeof window.slandrDesktop, through] }) : ['no frame'])
  // A frame inside the page (of the page's own origin, so the browser lets it ask) asking for a share: refused with no
  // picker, and the page's own offer is left for the page's request
  await page.evaluate(() => window.slandrDesktop.share.devices.offer([{ deviceId: 'kept', label: 'Kept for the page', groupId: '' }]))
  await page.evaluate(() => new Promise((resolve) => { const f = document.createElement('iframe'); f.name = 'inner'; f.allow = 'display-capture'; f.src = 'about:blank'; f.onload = resolve; document.body.append(f); setTimeout(resolve, 3000) }))
  const inner = page.frames().find((f) => f.name() === 'inner')
  const innerAsked = inner ? await inner.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return 'open' }, (e) => e.name)) : 'no frame'
  await sleep(1000)
  check('a frame inside the page asks for a share: refused, no picker', [true, 0], [innerAsked !== 'open' && innerAsked !== 'no frame', await pickers()])
  note(`the frame's share: ${innerAsked}`)
  await offerAndAsk(page, null)
  check('…and the page’s own offer is still there for its request', ['Kept for the page'], await deviceNamesThenEscape(await pickerPage()))
  await page.evaluate(() => { for (const f of document.querySelectorAll('iframe')) f.remove() })

  // Another view: B offers a list, then A asks; then A offers, and B asks
  await page.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  let pageB = await pageOf(SECOND)
  await pageB.waitForLoadState('load')
  await until(async () => (await pageB.evaluate(() => typeof window.slandrDesktop?.share?.devices?.offer)) === 'function', 10000)
  await pageB.evaluate(() => window.slandrDesktop.share.devices.offer([{ deviceId: 'from-b', label: 'From the other view', groupId: '' }]))
  await pageB.evaluate(() => window.slandrDesktop.instances.switchTo('a'))
  await sleep(1000)
  await offerAndAsk(page, [{ deviceId: 'own-a', label: 'A’s own', groupId: '' }])
  check('another view’s list is never shown: only the asking page’s own', ['A’s own'], await deviceNamesThenEscape(await pickerPage()))
  await page.evaluate(() => window.slandrDesktop.share.devices.offer([{ deviceId: 'own-a2', label: 'A’s, for A only', groupId: '' }]))
  await page.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  pageB = await pageOf(SECOND)
  await sleep(1000)
  const askedBefore = await asked()
  await offerAndAsk(pageB, null)
  const pickerB = await pickerPage()
  const namesB = pickerB ? await deviceNamesThenEscape(pickerB) : ['no picker']
  check('B asks (after A offered): its picker lists none of A’s, only B’s own offer', ['From the other view'], namesB)
  note(`(B's question answered by the stand-in: ${(await asked()) - askedBefore} more)`)
  await pageB.evaluate(() => window.slandrDesktop.instances.switchTo('a'))
  await sleep(1000)
  // A's list from before B asked: still A's, taken by A's next request
  await offerAndAsk(page, null)
  check('…and A’s own list waits for A’s request', ['A’s, for A only'], await deviceNamesThenEscape(await pickerPage()))

  // A list left over 30 s: not offered
  await page.evaluate(() => window.slandrDesktop.share.devices.offer([{ deviceId: 'old', label: 'Offered 31 s ago', groupId: '' }]))
  await sleep(31_000)
  await offerAndAsk(page, null)
  check('a list offered 31 s before the request: no Devices row', [], await deviceNamesThenEscape(await pickerPage()))
  await page.evaluate(() => window.slandrDesktop.share.devices.offer([{ deviceId: 'new', label: 'Offered 25 s ago', groupId: '' }]))
  await sleep(25_000)
  await offerAndAsk(page, null)
  check('…25 s before: shown', ['Offered 25 s ago'], await deviceNamesThenEscape(await pickerPage()))
  check('the app’s main process answered all along (no stall): a debug read', true, !!(await page.evaluate(() => window.slandrDesktop.debug.tray()).catch(() => null)))
  await app.close()
  app = null

  // ------------------------------------------------------------------ the portal's path (WAYLAND_DISPLAY set): no share.devices, Share is a menu
  page = await launch({ wayland: true })
  await page.waitForLoadState('load')
  await until(async () => (await page.evaluate(() => typeof window.slandrDesktop?.share?.onPicked)) === 'function', 10000)
  check('WAYLAND_DISPLAY set: no share.devices, onPicked kept', ['undefined', 'function'], await page.evaluate(() => [typeof window.slandrDesktop.share.devices, typeof window.slandrDesktop.share.onPicked]))
  await page.goto(`${INSTANCE}${url}`)
  await page.getByRole('button', { name: 'Join voice' }).click()
  await controls(page).waitFor({ timeout: 20000 })
  await until(() => shareBtn(page).isEnabled(), 15000)
  check('…and Share is the menu, as in a browser', 'menu', await until(async () => (await shareBtn(page).getAttribute('aria-haspopup')) === 'menu', 8000) !== null ? 'menu' : await shareBtn(page).getAttribute('aria-haspopup'))
  await app.close()
  app = null
} catch (err) {
  check(`the run stopped: ${err?.stack ?? err}`, true, false)
} finally {
  await app?.close().catch(() => {})
  await browser?.close().catch(() => {})
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers').catch(() => null)
    for (const s of mine?.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`).catch(() => {})
    await deleteAccount(u).catch(() => {})
  }
  if (process.env.CAPTURE_LOG) writeFileSync(process.env.CAPTURE_LOG, log)
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
await finish()
