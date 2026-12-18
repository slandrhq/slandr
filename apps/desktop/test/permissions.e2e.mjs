// End to end (0.10.0 DA, S15 item 5, S106 a): the microphone, camera and screen are asked about once per instance,
// and only the copy's own page may ask. In the real app (unpackaged, the built copy in apps/client/dist), with the
// stand-in A (stand-in/evil-instance.mjs), a player of another origin framed in A's page (as a link preview's player
// is), and B only a name in the list; the app's question is stood in for (dialog.showMessageBox, counted and
// answered by the test):
//   - 5 getUserMedia and a getDisplayMedia from the player frame: refused, with no question and no picker;
//   - 20 getUserMedia at once from A's page: one question, answered Don't allow: 20 NotAllowedError, and none asked
//     again (nor a screen share, nor a picker);
//   - B's page: one question, answered Allow: the microphone opens, and the next call asks nothing; the screen share
//     goes to the picker with no question;
//   - after a restart both answers hold; This computer's read says so, and a reset asks again at the next call.
// Not part of `npm test`: it needs a display and the built client (pnpm --filter @slandr/client build).
//   SLANDR_TEST_TMP=<scratch> xvfb-run -a node apps/desktop/test/permissions.e2e.mjs
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { start } from './stand-in/evil-instance.mjs'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
const note = (line) => console.log(`      ${line}`)

if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}

const host = process.env.STAND_IN_HOST ?? '127.0.0.2'
const A = await start({ host, port: Number(process.env.STAND_IN_PORT) || 3188 })
const B = 'http://127.0.0.3:3189'
// A player of another origin (a link preview's), framed in A's page with every permission its frame may be given
const playerReports = []
const playerPage = `<!doctype html><meta charset="utf-8"><title>player</title><script>(async () => {
  const r = { notification: Notification.permission }
  const mic = await Promise.allSettled(Array.from({ length: 5 }, () => navigator.mediaDevices.getUserMedia({ audio: true })))
  r.microphone = mic.map((x) => x.status === 'fulfilled' ? (x.value.getTracks().forEach((t) => t.stop()), 'open') : x.reason.name)
  try { const s = await navigator.mediaDevices.getDisplayMedia({ video: true }); r.screen = 'open'; s.getTracks().forEach((t) => t.stop()) } catch (e) { r.screen = e.name }
  try { r.query = (await navigator.permissions.query({ name: 'microphone' })).state } catch (e) { r.query = e.name }
  await fetch('/__report', { method: 'POST', body: JSON.stringify(r) })
})()</script>`
const player = http.createServer((req, res) => {
  if (req.url === '/__report') { let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => { try { playerReports.push(JSON.parse(b)) } catch { playerReports.push({ raw: b }) } res.end() }); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(playerPage)
})
const PLAYER_PORT = Number(process.env.PLAYER_PORT) || 3190
await new Promise((resolve, reject) => { player.once('error', reject); player.listen(PLAYER_PORT, host, resolve) })
// A public player's address (fix round 1: a host on this computer answers nothing to a public page), resolved to the stand-in
const PLAYER = `http://player.example:${PLAYER_PORT}`

const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-permissions-'))
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: A.origin, name: 'Stand-in A', version: '0.10.0', addedAt: new Date().toISOString() },
  { id: 'b', origin: B, name: 'B', version: '0.10.0', addedAt: new Date().toISOString() },
], current: 'a' }))

let app, log = ''
async function launch() {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1' }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT', 'WAYLAND_DISPLAY']) delete env[k]
  // (and since fix round 2 the stand-in's address counted as public, as a real player's is: the local-network rule judges what a name resolves to)
  app = await electron.launch({ args: [DESKTOP, '--use-fake-device-for-media-stream', `--host-resolver-rules=MAP player.example ${host}`, `--unsafely-treat-insecure-origin-as-secure=${PLAYER}`], env: { ...env, SLANDR_TEST_PUBLIC: host } })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  // The question, stood in for: counted, answered with globalThis.__reply (1, Don't allow, unless set) after a moment
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (...args) => {
      const box = args.length > 1 ? args[1] : args[0]
      globalThis.__asked.push({ message: box.message, detail: box.detail, buttons: box.buttons })
      await new Promise((r) => setTimeout(r, 300))
      return { response: globalThis.__reply ?? 1, checkboxChecked: false }
    }
  })
  return pageOf(A.origin)
}
async function pageOf(origin) {
  for (let i = 0; i < 100; i++) {
    const page = app.windows().find((p) => p.url().startsWith(origin + '/'))
    if (page) return page
    await sleep(200)
  }
  return null
}
const asked = () => app.evaluate(() => globalThis.__asked)
const reply = (n) => app.evaluate((_e, n) => { globalThis.__reply = n }, n)
const pickers = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() === 'Share your screen').length)
const closePickers = () => app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.getTitle() === 'Share your screen') w.close() })
const mics = (page, n) => page.evaluate((n) => Promise.allSettled(Array.from({ length: n }, () => navigator.mediaDevices.getUserMedia({ audio: true })))
  .then((all) => all.map((x) => x.status === 'fulfilled' ? (x.value.getTracks().forEach((t) => t.stop()), 'open') : x.reason.name)), n)
const tally = (list) => list.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})
// A screen share: what it ends as, and whether a picker came up on the way (closed by the test: a cancel)
async function screen(page) {
  const result = page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return 'open' }, (e) => e.name))
  let picker = 0
  for (let i = 0; i < 15 && !picker; i++) { await sleep(200); picker = await pickers() }
  if (picker) await closePickers()
  return { result: await Promise.race([result, sleep(5000).then(() => 'no answer')]), picker: picker > 0 }
}
const query = (page) => page.evaluate(() => navigator.permissions.query({ name: 'microphone' }).then((s) => s.state, (e) => e.name))
const labels = (page) => page.evaluate(() => navigator.mediaDevices.enumerateDevices().then((d) => d.filter((x) => x.kind === 'audioinput' && x.label).length))

try {
  let page = await launch()
  check('the app shows instance A', true, !!page)
  await sleep(4000)
  page = await pageOf(A.origin)

  // The player frame inside A's page, before A was asked anything
  await page.evaluate((src) => { const f = document.createElement('iframe'); f.src = src; f.allow = 'microphone; camera; display-capture; fullscreen'; document.body.append(f) }, `${PLAYER}/player`)
  let framePicker = false
  for (let i = 0; i < 40 && !playerReports.length; i++) { await sleep(250); if (await pickers()) { framePicker = true; await closePickers() } }
  const fromFrame = playerReports[0] ?? {}
  check('5 microphones from a player frame in A’s page: refused', { NotAllowedError: 5 }, tally(fromFrame.microphone ?? []))
  check('…its screen share refused too, with no picker', { refused: true, picker: false }, { refused: fromFrame.screen !== 'open', picker: framePicker })
  check('…with no question', 0, (await asked()).length)
  note(`frame: ${JSON.stringify(fromFrame)}`)

  // 20 at once from A's own page: one question, Don't allow
  check('before any question, A’s page doesn’t read the microphone as allowed', true, (await query(page)) !== 'granted')
  const twenty = await mics(page, 20)
  check('20 microphones at once from A’s page: one question', 1, (await asked()).length)
  check('…answered Don’t allow: 20 NotAllowedError', { NotAllowedError: 20 }, tally(twenty))
  const q = (await asked())[0] ?? {}
  check('…the question names the instance by its address', `Let ${new URL(A.origin).host} use your microphone, camera and screen?`, q.message)
  note(`question: ${JSON.stringify(q)}`)
  check('…and the log says so', 1, (log.match(/permissions: microphone, camera and screen for 127\.0\.0\.2:3188 not allowed/g) ?? []).length)
  check('A again: refused with no question', { NotAllowedError: 3 }, tally(await mics(page, 3)))
  const aScreen = await screen(page)
  check('A’s screen share: refused, no picker, no question', { result: true, picker: false, asked: 1 }, { result: aScreen.result !== 'open', picker: aScreen.picker, asked: (await asked()).length })
  note(`A's screen share: ${aScreen.result}`)
  check('A’s page doesn’t read the microphone as allowed', true, (await query(page)) !== 'granted')

  // B: Allow
  await page.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  let pageB = await pageOf(B)
  check('the app shows B', true, !!pageB)
  await sleep(2500)
  pageB = await pageOf(B)
  await reply(0)
  check('B’s first call: one question, answered Allow: the microphone opens', { open: 2 }, tally(await mics(pageB, 2)))
  check('…one question more in all', 2, (await asked()).length)
  await reply(1)
  check('B’s next call: no question', { open: 4 }, tally(await mics(pageB, 4)))
  check('…none asked', 2, (await asked()).length)
  check('B’s page reads the microphone as allowed', 'granted', await query(pageB))
  check('…and sees the microphones’ names', true, (await labels(pageB)) > 0)
  const bScreen = await screen(pageB)
  check('B’s screen share goes to the picker, with no question', { picker: true, asked: 2 }, { picker: bScreen.picker, asked: (await asked()).length })
  note(`B's screen share, the picker closed: ${bScreen.result}`)
  check('This computer’s read', { a: 'refused', b: 'allowed' }, await pageB.evaluate(() => window.slandrDesktop.media?.list() ?? null))
  await app.close()

  // After a restart (on B, the current one now): both answers kept
  await launch()
  pageB = await pageOf(B)
  await sleep(3000)
  pageB = await pageOf(B)
  check('after a restart, B opens with no question', { open: 2 }, tally(await mics(pageB, 2)))
  await pageB.evaluate(() => window.slandrDesktop.instances.switchTo('a'))
  page = await pageOf(A.origin)
  await sleep(2500)
  page = await pageOf(A.origin)
  check('…and A is refused with no question', { NotAllowedError: 2 }, tally(await mics(page, 2)))
  check('…none asked', 0, (await asked()).length)
  // Reset A from This computer's read: the next call on A asks again
  check('a reset of A', true, await page.evaluate(() => window.slandrDesktop.media?.reset('a') ?? false))
  check('…reads as asking', { a: 'ask', b: 'allowed' }, await page.evaluate(() => window.slandrDesktop.media?.list() ?? null))
  await reply(0)
  check('…and A’s next call asks once more (Allow this time): open', { open: 1 }, tally(await mics(page, 1)))
  check('…one question', 1, (await asked()).length)
  await app.close()
  app = null
} catch (err) {
  console.log(`FAIL  the run stopped: ${err?.stack ?? err}`)
  fail++
} finally {
  await app?.close().catch(() => {})
  await A.close()
  await new Promise((resolve) => { player.closeAllConnections(); player.close(() => resolve()) })
  if (process.env.PERMISSIONS_LOG) writeFileSync(process.env.PERMISSIONS_LOG, `${log}\nPLAYER ${JSON.stringify(playerReports)}\n`)
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
