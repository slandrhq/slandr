// End to end (0.10.2 win10-sound W2): the share's sound from the Windows 10 helper, the app's side, in the real app
// (unpackaged, the built copy in apps/client/dist) on X11 with the helper's Node stand-in in its place
// (SLANDR_TEST_SHARE_SOUND=stub:<test/stand-in/share-sound-stub.mjs>, which makes the share's sound act as on Windows 10
// here) and the app's media question stood in for (answered Allow):
//   - a page that takes the helper's sound (share.onSound) asks for a share with sound: the picker's sound row ticked,
//     no Windows 10 line; the page gets the picture alone, share:picked { sound: 'app', soundId, echo: false } and, as a
//     window message, the port with the stand-in's PCM (1 kHz left, 1.5 kHz right, 48 kHz stereo, measured in the page)
//   - one stand-in at a time, and none left after: the page's stopSound, the page reloaded, its renderer crashed, the app
//     quit mid-share; a share without sound starts none
//   - the stand-in that never says HELLO: the picture alone, sound: 'none', no port
//   - a page that never said it takes the sound (an older client): Windows 10's box (unticked, its line), no stand-in
// Not part of `npm test`: it needs a display, the built client, and an instance to show (no account is made).
//   SLANDR_TEST_INSTANCE=http://localhost:5195 SLANDR_TEST_TMP=<scratch> API_URL=… xvfb-run -a node apps/desktop/test/share-sound-app.e2e.mjs
// (with WAYLAND_DISPLAY unset, and TMPDIR short or unset: Electron dies at launch when Chromium's socket path is too long)
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(DESKTOP, 'test/stand-in/share-sound-stub.mjs')
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const INSTANCE = process.env.SLANDR_TEST_INSTANCE

if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
if (!INSTANCE || !process.env.API_URL) {
  console.log('SKIP  SLANDR_TEST_INSTANCE and API_URL name the test instance (none set)')
  process.exit(0)
}
if (process.env.WAYLAND_DISPLAY) {
  console.log('SKIP  WAYLAND_DISPLAY is set: run under xvfb-run with it unset')
  process.exit(0)
}
const { check, finish, sleep } = await import('../../server/test/integration/helpers.mjs')
const note = (line) => console.log(`      ${line}`)
const until = async (fn, ms = 5000, every = 50) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn().catch(() => false)) return Date.now() - t0; await sleep(every) } return null }

/** The stand-ins running for a share (not their --check), by their command lines. */
function stubs() {
  const found = []
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    let cmd
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8') } catch { continue }
    const args = cmd.split('\0')
    if (args.includes(STUB) && args.includes('--exclude')) found.push(Number(pid))
  }
  return found
}

const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-sharesound-'))
let app, log = ''
async function launch({ mode, second } = {}) {
  rmSync(path.join(data, 'profile'), { recursive: true, force: true })
  writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
    { id: 'a', origin: INSTANCE, name: 'Workshop', version: '0.10.1', addedAt: new Date().toISOString(), media: 'allowed' },
    ...(second ? [{ id: 'b', origin: second, name: 'Other', version: '0.10.1', addedAt: new Date().toISOString(), media: 'allowed' }] : []),
  ], current: 'a' }))
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', SLANDR_TEST_SHARE_SOUND: `stub:${STUB}` }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT', 'WAYLAND_DISPLAY', 'SLANDR_STUB_MODE']) delete env[k]
  if (mode) env.SLANDR_STUB_MODE = mode
  log = ''
  app = await electron.launch({ args: [DESKTOP], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = 0
    dialog.showMessageBox = async () => { globalThis.__asked++; return { response: 0, checkboxChecked: false } }
  })
  const page = await pageOf(INSTANCE)
  await page.waitForSelector('#email', { timeout: 20000 })
  return page
}
async function pageOf(origin, ms = 20000) {
  for (let i = 0; i < ms / 200; i++) {
    const page = app.windows().find((p) => p.url().startsWith(origin + '/'))
    if (page) return page
    await sleep(200)
  }
  return null
}
const pickerPage = async () => { for (let i = 0; i < 50; i++) { const p = app.windows().find((w) => w.url().startsWith('slandr-app://share')); if (p) return p; await sleep(200) } return null }

/** The page's listeners: what it's told (picked, sound events), and the port's PCM, measured (Goertzel, 1 s from the second chunk). */
const listen = (page, { taker = true } = {}) => page.evaluate((taker) => {
  const s = window.__sound = { picked: [], events: [], ports: [], bytes: 0, chunks: 0, odd: 0, left: [], right: [], level: null }
  window.slandrDesktop.share.onPicked((info) => s.picked.push(info))
  if (taker) window.slandrDesktop.share.onSound((info) => s.events.push(info))
  const goertzel = (x, f) => { const w = 2 * Math.PI * f / 48000, c = 2 * Math.cos(w); let a = 0, b = 0; for (let i = 0; i < x.length; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (x.length - 1)); const t = x[i] * h + c * a - b; b = a; a = t } return 20 * Math.log10(Math.sqrt(Math.max(1e-30, a * a + b * b - c * a * b)) / (x.length / 4)) }
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.slandrShareSound !== 1 || !e.ports[0]) return
    const port = e.ports[0]
    s.ports.push(e.data.id)
    window.__port = port
    port.onmessage = (m) => {
      if (!m.data?.pcm) return
      s.bytes += m.data.pcm.byteLength
      s.chunks++
      if (m.data.pcm.byteLength % 4) s.odd++
      if (s.chunks < 2 || s.left.length >= 48000) return
      const v = new Int16Array(m.data.pcm)
      for (let i = 0; i + 1 < v.length && s.left.length < 48000; i += 2) { s.left.push(v[i] / 32768); s.right.push(v[i + 1] / 32768) }
      if (s.left.length >= 48000) s.level = { l1000: goertzel(s.left, 1000), l1500: goertzel(s.left, 1500), r1000: goertzel(s.right, 1000), r1500: goertzel(s.right, 1500) }
    }
  })
}, taker)
/** Asks for a share (video and sound, as the client does), picks the first screen in the picker; what the picker showed. */
async function shareScreen(page, { sound = true } = {}) {
  await page.evaluate(() => {
    window.__stream = null
    window.__asking = navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      .then((st) => { window.__stream = st; return st.getTracks().map((t) => t.kind) }, (e) => e.name)
  })
  const picker = await pickerPage()
  await picker.waitForSelector('#screens .tile', { timeout: 15000 })
  await picker.waitForSelector('.looking', { state: 'detached', timeout: 15000 })
  await picker.locator('#screens .tile').first().click()
  const shown = await picker.evaluate(() => ({ row: !document.querySelector('#audio-row').hidden, ticked: document.querySelector('#audio').checked, w10: !document.querySelector('#audio-w10').hidden }))
  if (shown.ticked !== sound) await picker.locator('#audio').setChecked(sound)
  if (process.env.SLANDR_TEST_SHOTS && !shown.w10) await picker.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'picker-helper.png') })
  if (process.env.SLANDR_TEST_SHOTS && shown.w10) await picker.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'picker-w10-box.png') })
  await picker.locator('#share').click({ noWaitAfter: true }).catch(() => {})
  const tracks = await page.evaluate(() => window.__asking)
  return { shown, tracks }
}
const stopStream = (page) => page.evaluate(() => { window.__stream?.getTracks().forEach((t) => t.stop()); window.__port?.close() })
const state = (page) => page.evaluate(() => ({ picked: window.__sound.picked, events: window.__sound.events, ports: window.__sound.ports, bytes: window.__sound.bytes, odd: window.__sound.odd, level: window.__sound.level }))

try {
  // ------------------------------------------------------------------ a page that takes the helper's sound
  let page = await launch()
  check('the app shows the instance, with share.onSound and share.stopSound', ['function', 'function'], await page.evaluate(() => [typeof window.slandrDesktop?.share?.onSound, typeof window.slandrDesktop?.share?.stopSound]))
  await listen(page)
  await sleep(300) // (share:sound-ready, sent as onSound is first called, reaches main long before a share is asked)
  const t0 = Date.now()
  let { shown, tracks } = await shareScreen(page)
  check('the picker: the sound row, ticked, no Windows 10 line', { row: true, ticked: true, w10: false }, shown)
  check('the page gets the picture alone (no loopback)', ['video'], tracks)
  await until(async () => (await state(page)).ports.length === 1, 3000)
  let s = await state(page)
  check('share:picked: sound \'app\', echo false, a share id', [1, 'app', false, true], [s.picked.length, s.picked[0]?.sound, s.picked[0]?.echo, Number.isSafeInteger(s.picked[0]?.soundId)])
  check('…and the port, once, with that id', [s.picked[0]?.soundId], s.ports)
  note(`chosen → port in the page: ${Date.now() - t0} ms (the picker included)`)
  check('one stand-in running', 1, stubs().length)
  await until(async () => (await state(page)).level !== null, 4000)
  s = await state(page)
  const bytes1 = s.bytes
  check('the port carries the stand-in\'s sound: whole frames', 0, s.odd)
  check('…1 kHz on the left, 1.5 kHz on the right (each over −14 dB, the other\'s under −60)', true,
    s.level && s.level.l1000 > -14 && s.level.r1500 > -14 && s.level.l1500 < -60 && s.level.r1000 < -60)
  note(`levels (dB): ${JSON.stringify(s.level && Object.fromEntries(Object.entries(s.level).map(([k, v]) => [k, Math.round(v * 10) / 10])))}`)
  await sleep(1000)
  s = await state(page)
  note(`PCM over 1 s: ${s.bytes - bytes1} bytes (48 kHz stereo s16 is 192,000)`)
  check('…in real time (150–240 KB over 1 s)', true, s.bytes - bytes1 > 150_000 && s.bytes - bytes1 < 240_000)
  // Another share's id stops nothing; the page's own stops it
  await page.evaluate((id) => window.slandrDesktop.share.stopSound(id + 100), s.picked[0].soundId)
  await sleep(500)
  check('stopSound with another share\'s id: still running', 1, stubs().length)
  const stopAt = Date.now()
  await page.evaluate((id) => window.slandrDesktop.share.stopSound(id), s.picked[0].soundId)
  const gone = await until(async () => stubs().length === 0, 3000)
  check('stopSound(its id): the stand-in gone', true, gone !== null)
  note(`stopSound → stand-in gone: ${Date.now() - stopAt} ms`)
  const quiet = (await state(page)).bytes
  await sleep(500)
  check('…and the port quiet', quiet, (await state(page)).bytes)
  check('…with no event (a stop asked for tells nothing)', [], (await state(page)).events)
  await stopStream(page)

  // A share without sound starts nothing
  ;({ shown, tracks } = await shareScreen(page, { sound: false }))
  await sleep(800)
  check('a share without sound: no stand-in, no port, no sound key', [0, 1, undefined], [stubs().length, (await state(page)).ports.length, (await state(page)).picked.at(-1)?.sound])
  await stopStream(page)

  // A second share with sound while the first runs: the first's page is told, one stand-in
  await shareScreen(page)
  await until(async () => (await state(page)).ports.length === 2, 3000)
  const firstId = (await state(page)).picked.at(-1).soundId
  await shareScreen(page)
  await until(async () => (await state(page)).ports.length === 3, 3000)
  s = await state(page)
  check('a second share with sound: the first told it ended (another-share), one stand-in', [[{ id: firstId, ended: true, reason: 'another-share' }], 1], [s.events, stubs().length])
  await stopStream(page)

  // The page reloaded mid-share: the stand-in goes
  let at = Date.now()
  await page.reload()
  check('the page reloaded: the stand-in gone', true, (await until(async () => stubs().length === 0, 3000)) !== null)
  note(`reload → gone: ${Date.now() - at} ms`)
  await page.waitForSelector('#email', { timeout: 20000 })
  await listen(page)
  await sleep(300)

  // The renderer crashed mid-share
  await shareScreen(page)
  check('shared again after the reload (the reloaded page said it takes the sound again)', ['app', 1], [(await state(page)).picked.at(-1)?.sound, stubs().length])
  at = Date.now()
  await app.evaluate(({ webContents }, origin) => { webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin + '/'))?.forcefullyCrashRenderer() }, INSTANCE)
  check('the renderer crashed: the stand-in gone', true, (await until(async () => stubs().length === 0, 3000)) !== null)
  note(`crash → gone: ${Date.now() - at} ms`)
  await app.close()
  await sleep(500)

  // The app quit mid-share
  page = await launch()
  await listen(page)
  await sleep(300)
  await shareScreen(page)
  check('a fresh app: shared with the stand-in', 1, stubs().length)
  const pids = stubs()
  at = Date.now()
  await app.close()
  check('the app quit mid-share: the stand-in gone (≤ 2 s)', true, (await until(async () => pids.every((p) => !existsSync(`/proc/${p}`)), 2000)) !== null)
  note(`quit → gone: ${Date.now() - at} ms`)

  // ------------------------------------------------------------------ the stand-in that never says HELLO
  page = await launch({ mode: 'no-hello' })
  await listen(page)
  await sleep(300)
  ;({ shown, tracks } = await shareScreen(page))
  await sleep(500)
  s = await state(page)
  check('no HELLO: the picker offered it (the check passed), the picture alone, sound \'none\', no port', [true, ['video'], 'none', false, 0], [shown.ticked && !shown.w10, tracks, s.picked[0]?.sound, s.picked[0]?.echo, s.ports.length])
  check('…and no stand-in left', true, (await until(async () => stubs().length === 0, 3000)) !== null)
  check('…and the app\'s log says so', true, log.includes('share-sound: the share goes out without sound: the helper didn\'t start'))
  await stopStream(page)
  await app.close()

  // ------------------------------------------------------------------ a page that never said it takes the sound
  // (the app's copy of the client says so as it starts since W3, so an older client is stood in for: main stops
  // hearing share:sound-ready, then the app shows another instance, a new page that main has never heard say it)
  const SECOND = process.env.SLANDR_TEST_SECOND ?? INSTANCE.replace('localhost', '127.0.0.1')
  page = await launch({ second: SECOND })
  await app.evaluate(({ ipcMain }) => { ipcMain.removeAllListeners('share:sound-ready') })
  await page.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  page = await pageOf(SECOND)
  await page.waitForSelector('#email', { timeout: 20000 })
  await listen(page, { taker: false })
  ;({ shown, tracks } = await shareScreen(page, { sound: true }))
  await sleep(500)
  s = await state(page)
  check('an older client (no onSound): Windows 10\'s box (unticked, its line), no stand-in, no port', [{ row: true, ticked: false, w10: true }, 0, 0], [shown, stubs().length, s.ports.length])
  check('…ticked anyway: no loopback off Windows, so the picture alone and sound \'none\'', [['video'], 'none'], [tracks, s.picked[0]?.sound])
  await stopStream(page)
  await app.close()
} catch (err) {
  check('the run finished', 'no error', String(err?.stack ?? err).slice(0, 800))
  if (log) note(`app log (tail): ${log.slice(-1500)}`)
} finally {
  await app?.close().catch(() => {})
  for (const p of stubs()) { try { process.kill(p) } catch { /* gone */ } }
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
await finish()
