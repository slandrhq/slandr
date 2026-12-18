// End to end (0.10.2 win10-sound W3): the share's sound from the Windows 10 helper, all the way, in the real app
// (unpackaged, the built copy in apps/client/dist) on X11 with the helper's Node stand-in in its place
// (SLANDR_TEST_SHARE_SOUND=stub:<test/stand-in/share-sound-stub.mjs>: 1 kHz left, 1.5 kHz right), in a call on a test
// instance with a watcher in a browser:
//   - a screen shared with sound from the app's picker (its sound row ticked, no Windows 10 line): the watcher sees
//     the picture and hears the stand-in's two tones, as one stereo screen_share_audio in LiveKit's view;
//   - one stand-in, and none left after: Stop sharing, the renderer crashed mid-share, the app quit mid-share; a share
//     without sound starts none; Share pressed again while the picker is up opens nothing more;
//   - the stand-in failing mid-share (garbage, stall, die-after:3, huge-length): the share's sound ends, the picture
//     goes on, the page says its sound stopped, the app keeps running and no stand-in is left.
// Not part of `npm test`: it needs a display, the built client (pnpm --filter @slandr/client build), and an instance
// with voice whose API and database the suite makes its accounts in (the server suites' helpers): a test instance
// only, never one in use.
//   SLANDR_TEST_INSTANCE=http://localhost:5195 SLANDR_TEST_TMP=<scratch> API_URL=… DATABASE_URL=… REDIS_URL=…
//   LIVEKIT_HOST=… LIVEKIT_API_KEY=… LIVEKIT_API_SECRET=… xvfb-run -a node apps/desktop/test/share-sound.e2e.mjs
// (with WAYLAND_DISPLAY unset, and TMPDIR short or unset: Electron dies at launch when Chromium's socket path is too long)
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(DESKTOP, 'test/stand-in/share-sound-stub.mjs')
const require = createRequire(`${DESKTOP}/package.json`)
const { _electron: electron, chromium } = require('@playwright/test')
const INSTANCE = process.env.SLANDR_TEST_INSTANCE

if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
if (!INSTANCE || !process.env.API_URL || !process.env.DATABASE_URL || !process.env.LIVEKIT_API_KEY) {
  console.log('SKIP  SLANDR_TEST_INSTANCE, API_URL, DATABASE_URL and LIVEKIT_* name the test instance (none set)')
  process.exit(0)
}
if (process.env.WAYLAND_DISPLAY) {
  console.log('SKIP  WAYLAND_DISPLAY is set: run under xvfb-run with it unset')
  process.exit(0)
}
const { check, finish, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, sleep, PASSWORD } = await import('../../server/test/integration/helpers.mjs')
const { RoomServiceClient, TrackSource } = createRequire(path.resolve(DESKTOP, '../server/package.json'))('livekit-server-sdk')
const lk = new RoomServiceClient(process.env.LIVEKIT_HOST ?? 'http://localhost:7880', process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET)
const P = 'it-desksharesound'
const FAKE = ['--use-fake-device-for-media-stream']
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

await cleanupLeftovers(P)
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-sharesound3-'))
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: INSTANCE, name: 'Workshop', version: '0.10.1', addedAt: new Date().toISOString(), media: 'allowed' },
], current: 'a' }))
let app = null, browser = null, log = ''
const users = []

/** The app, its profile kept between launches (signed in once); `mode` the stand-in's (SLANDR_STUB_MODE). */
async function launch({ mode } = {}) {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', SLANDR_TEST_SHARE_SOUND: `stub:${STUB}` }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT', 'WAYLAND_DISPLAY', 'SLANDR_STUB_MODE']) delete env[k]
  if (mode) env.SLANDR_STUB_MODE = mode
  log = ''
  app = await electron.launch({ args: [DESKTOP, ...FAKE], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
  for (let i = 0; i < 100; i++) {
    const page = app.windows().find((p) => p.url().startsWith(INSTANCE + '/'))
    if (page) return page
    await sleep(200)
  }
  return null
}
async function quit() {
  if (!app) return
  const pid = app.process().pid
  await app.close().catch(() => {})
  app = null
  await until(async () => { try { process.kill(pid, 0); return false } catch { return true } }, 5000)
}
const pickerPage = async () => { for (let i = 0; i < 50; i++) { const p = app.windows().find((w) => w.url().startsWith('slandr-app://share')); if (p) return p; await sleep(200) } return null }
const pickers = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.getTitle() === 'Share your screen').length)
const controls = (page) => page.getByRole('toolbar', { name: 'Voice controls' })
const shareBtn = (page) => controls(page).getByRole('button', { name: 'Share screen' })

/** LiveKit's view of a person's share: the picture, its sound (and how many sounds). */
const lkShare = async (room, userId) => {
  const p = await lk.getParticipant(room, userId).catch(() => null)
  const ts = p?.tracks ?? []
  return { video: ts.find((t) => t.source === TrackSource.SCREEN_SHARE) ?? null, sound: ts.find((t) => t.source === TrackSource.SCREEN_SHARE_AUDIO) ?? null, sounds: ts.filter((t) => t.source === TrackSource.SCREEN_SHARE_AUDIO).length }
}
// The watcher: the loudest frequency left and right of a person's share sound (2 s), until it's what's wanted
const peaks = (page, id) => page.evaluate(async (who) => {
  const mst = window.slandrRoom.remoteParticipants.get(who)?.getTrackPublication('screen_share_audio')?.track?.mediaStreamTrack
  if (!mst) return null
  const ctx = new AudioContext()
  await ctx.resume()
  const split = ctx.createChannelSplitter(2)
  ctx.createMediaStreamSource(new MediaStream([mst])).connect(split)
  const an = [0, 1].map((i) => { const a = ctx.createAnalyser(); a.fftSize = 4096; split.connect(a, i); return a })
  await new Promise((r) => setTimeout(r, 2000))
  const peak = (a) => { const d = new Float32Array(a.frequencyBinCount); a.getFloatFrequencyData(d); let best = 1; for (let i = 2; i < d.length; i++) if (d[i] > d[best]) best = i; return Math.round(best * ctx.sampleRate / a.fftSize) }
  const out = { left: peak(an[0]), right: peak(an[1]) }
  await ctx.close()
  return out
}, id)
const near = (hz, want) => Math.abs((hz ?? 0) - want) < 25

try {
  const owner = await signUp(P, 'owner', 'Theo Owner'), member = await signUp(P, 'member', 'Mara Member')
  users.push(owner, member)
  const serverId = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  await joinByInvite(owner, serverId, member)
  const ch = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hangout', type: 'voice' })).json.channel.id
  const url = `${INSTANCE}/channels/${serverId}/${ch}`

  // Theo watches from a browser
  browser = await chromium.launch({ args: [...FAKE, '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await ctx.addCookies(owner.cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('='), url: INSTANCE } }))
  const T = await ctx.newPage()
  await T.goto(url)
  await T.getByRole('button', { name: 'Join voice' }).click()
  await controls(T).waitFor({ timeout: 20000 })
  await T.waitForFunction(() => window.slandrRoom?.state === 'connected', null, { timeout: 15000 })
  const watch = () => until(async () => {
    await T.evaluate((id) => window.slandrVoice.getState().watch(id), member.id)
    return T.evaluate((id) => [...(window.slandrRoom.remoteParticipants.get(id)?.trackPublications.values() ?? [])].some((t) => t.source === 'screen_share' && t.isSubscribed), member.id)
  }, 10000, 500)
  const hears = async (ms = 12000) => {
    const t0 = Date.now()
    let p = null
    while (Date.now() - t0 < ms) { p = await peaks(T, member.id).catch(() => null); if (near(p?.left, 1000) && near(p?.right, 1500)) return { ...p, after: Date.now() - t0 }; await sleep(200) }
    return { ...p, after: null }
  }

  // Mara in the app: signed in once, into the call
  let page = await launch()
  check('the app shows the instance', true, !!page)
  await page.waitForSelector('#email', { timeout: 20000 })
  await page.fill('#email', member.email)
  await page.fill('#password', PASSWORD)
  await page.click('button[type=submit]')
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 })
  const join = async (p) => {
    await p.goto(url)
    await p.getByRole('button', { name: 'Join voice' }).click()
    await controls(p).waitFor({ timeout: 20000 })
    await until(() => shareBtn(p).isEnabled(), 15000)
  }
  await join(page)
  /** Share → the app's picker → the first screen, its sound ticked or not → Share; what the picker showed. */
  const share = async (p, { sound = true, again = false } = {}) => {
    await shareBtn(p).click()
    const picker = await pickerPage()
    if (!picker) return null
    await picker.waitForSelector('#screens .tile', { timeout: 15000 })
    await picker.waitForSelector('.looking', { state: 'detached', timeout: 15000 })
    let twice = null
    if (again) {
      await shareBtn(p).click({ timeout: 3000 }).catch(() => {})
      await sleep(1500)
      twice = await pickers()
    }
    await picker.locator('#screens .tile').first().click()
    const shown = await picker.evaluate(() => ({ row: !document.querySelector('#audio-row').hidden, ticked: document.querySelector('#audio').checked, w10: !document.querySelector('#audio-w10').hidden }))
    if (shown.ticked !== sound) await picker.locator('#audio').setChecked(sound)
    if (process.env.SLANDR_TEST_SHOTS && sound) await picker.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'share-sound-e2e-picker.png') })
    await picker.locator('#share').click({ noWaitAfter: true }).catch(() => {})
    return { ...shown, twice }
  }
  const stopped = () => until(async () => { const s = await lkShare(ch, member.id); return !s.video && !s.sound }, 8000, 200)

  // ------------------------------------------------------------------ T7: shared with sound, heard by the watcher
  const shown = await share(page, { again: true })
  check('the picker: the sound row ticked, no Windows 10 line', { row: true, ticked: true, w10: false }, { row: shown?.row, ticked: shown?.ticked, w10: shown?.w10 })
  check('Share again while the picker is up opens nothing more', 1, shown?.twice)
  const outIn = await until(async () => { const s = await lkShare(ch, member.id); return !!s.video && !!s.sound }, 15000, 200)
  const lk1 = await lkShare(ch, member.id)
  note(`picture and sound at LiveKit ${outIn} ms after Share; ${JSON.stringify({ sounds: lk1.sounds, stereo: lk1.sound?.stereo, red: !lk1.sound?.disableRed, dtx: !lk1.sound?.disableDtx })}`)
  check('the share goes out with its sound: one stereo screen_share_audio beside the picture (LiveKit\'s view)', [true, 1, true], [!!lk1.video, lk1.sounds, !!lk1.sound?.stereo])
  check('one stand-in running', 1, stubs().length)
  await watch()
  const heard = await hears()
  note(`at the watcher: ${JSON.stringify(heard)}`)
  check('the watcher hears the stand-in: 1 kHz left, 1.5 kHz right', true, heard.after !== null)
  check('…and nobody is told it carries the call', false, await T.evaluate(({ c, id }) => window.slandrVoice.getState().participants[c]?.find((p) => p.userId === id)?.screenEcho ?? null, { c: ch, id: member.id }))
  check('nothing said in the app (no problem line)', 0, await page.getByRole('alert').filter({ hasText: /sound/ }).count())
  if (process.env.SLANDR_TEST_SHOTS) await page.screenshot({ path: path.join(process.env.SLANDR_TEST_SHOTS, 'share-sound-e2e-sharing.png') })
  let at = Date.now()
  await controls(page).getByRole('button', { name: 'Stop sharing' }).click()
  const goneIn = await until(async () => stubs().length === 0, 3000)
  check('Stop sharing: the stand-in gone', true, goneIn !== null)
  note(`Stop sharing → stand-in gone: ${Date.now() - at} ms`)
  await stopped()

  // A share without sound starts nothing
  await until(() => shareBtn(page).isEnabled(), 5000)
  await share(page, { sound: false })
  await until(async () => !!(await lkShare(ch, member.id)).video, 15000, 200)
  await sleep(1000)
  check('a share without sound: no stand-in, no sound at LiveKit', [0, 0], [stubs().length, (await lkShare(ch, member.id)).sounds])
  await controls(page).getByRole('button', { name: 'Stop sharing' }).click()
  await stopped()

  // The renderer crashed mid-share
  await until(() => shareBtn(page).isEnabled(), 5000)
  await share(page)
  await until(async () => stubs().length === 1 && !!(await lkShare(ch, member.id)).sound, 15000, 200)
  check('shared with sound again: one stand-in', 1, stubs().length)
  at = Date.now()
  await app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin + '/'))?.forcefullyCrashRenderer(), INSTANCE)
  const crashGone = await until(async () => stubs().length === 0, 3000)
  check('the renderer crashed mid-share: the stand-in gone', true, crashGone !== null)
  note(`renderer crashed → stand-in gone: ${Date.now() - at} ms`)
  await quit()

  // The app quit mid-share
  page = await launch()
  await join(page)
  await share(page)
  await until(async () => stubs().length === 1 && !!(await lkShare(ch, member.id)).sound, 15000, 200)
  check('shared with sound after a fresh start: one stand-in', 1, stubs().length)
  const quitting = quit()
  const quitGone = await until(async () => stubs().length === 0, 7000)
  await quitting
  check('the app quit mid-share: the stand-in gone within 2 s', true, quitGone !== null && quitGone <= 2000)
  note(`app quit → stand-in gone: ${quitGone} ms`)
  await stopped()

  // ------------------------------------------------------------------ T6: the stand-in failing mid-share
  for (const mode of ['garbage', 'stall', 'die-after:3', 'huge-length']) {
    page = await launch({ mode })
    await join(page)
    await share(page)
    const start = Date.now()
    await until(async () => !!(await lkShare(ch, member.id)).video, 15000, 200)
    const said = await until(() => page.getByText('Your share’s sound stopped: the app lost the computer’s sound. The picture is still shared.').isVisible(), 12000, 100)
    const noSound = await until(async () => (await lkShare(ch, member.id)).sounds === 0, 5000, 200)
    await sleep(500)
    const s = await lkShare(ch, member.id)
    const alive = await page.evaluate(() => 1 + 1).catch(() => null)
    const left = stubs().length
    note(`${mode}: said after ${said === null ? 'never' : Date.now() - start} ms; LiveKit ${JSON.stringify({ video: !!s.video, sounds: s.sounds })}; stand-ins ${left}; ${/share-sound: [^\n]*/.exec(log)?.[0] ?? ''}`)
    check(`the stand-in ${mode} mid-share: its sound ends, the picture goes on, the page says so, the app runs, none left`,
      [true, true, true, 0, 2, 0], [said !== null, noSound !== null, !!s.video, s.sounds, alive, left])
    await controls(page).getByRole('button', { name: 'Stop sharing' }).click().catch(() => {})
    await stopped()
    await quit()
    check(`…none left after quitting (${mode})`, 0, stubs().length)
  }
} finally {
  await quit().catch(() => {})
  await browser?.close().catch(() => {})
  for (const pid of stubs()) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  for (const u of users) await deleteAccount(u)
  rmSync(data, { recursive: true, force: true })
}
await finish()
