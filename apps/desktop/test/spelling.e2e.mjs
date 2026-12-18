// End to end (0.10.0 DA, decision 4, S106 b): spelling never fetches a dictionary. In the real app (unpackaged, the
// built client in apps/client/dist), with a fresh data folder and Chromium's network log on:
//   - the app's English dictionary is in the session's dictionary folder, byte for byte the one it ships;
//   - nothing in the network log went to a dictionary address (Google's redirector.gvt1.com, any .bdic), nor to any
//     host but the stand-in instance's;
//   - a misspelled word typed in the instance's page is marked (the right-click's misspelledWord), and a right one isn't.
// Before (an app without src/spelling.js), Chromium downloads en-US-10-1.bdic from Google at the first view. Not part
// of `npm test`: it needs a display and the built client. No instance of Slandr is needed.
//   SLANDR_TEST_TMP=<scratch> DISPLAY=… node apps/desktop/test/spelling.e2e.mjs
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { start } from './stand-in/evil-instance.mjs'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// SLANDR_DESKTOP: another tree's app (how the before was measured: one without spelling.js)
const DESKTOP = process.env.SLANDR_DESKTOP ? path.resolve(process.env.SLANDR_DESKTOP) : HERE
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
const SHIPPED = path.join(HERE, 'dictionaries', 'en-US-10-1.bdic')
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

const A = await start({ host: process.env.STAND_IN_HOST ?? '127.0.0.2', port: Number(process.env.STAND_IN_PORT) || 3188 })
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-spelling-'))
const netlog = path.join(data, 'netlog.json')
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: A.origin, name: 'Stand-in A', version: '0.10.0', addedAt: new Date().toISOString() },
], current: 'a' }))

let app
try {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1' }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT']) delete env[k]
  app = await electron.launch({ args: [DESKTOP, `--log-net-log=${netlog}`, '--net-log-capture-mode=Default'], env })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(A.origin)); if (!page) await sleep(200) }
  check('the app shows the stand-in instance', true, !!page)
  await sleep(4000)

  // A right click's spelling, recorded in the main process before the app's own menu shows
  await app.evaluate(({ webContents }, origin) => {
    const w = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))
    globalThis.__spelled = []
    w.on('context-menu', (_e, p) => globalThis.__spelled.push({ word: p.misspelledWord, suggestions: p.dictionarySuggestions.slice(0, 3) }))
  }, A.origin)
  await page.evaluate(() => {
    const t = document.createElement('textarea')
    t.id = 'spell'
    t.spellcheck = true
    t.style.cssText = 'position:fixed;left:20px;top:20px;width:600px;height:80px;z-index:99999;font:20px sans-serif'
    document.body.appendChild(t)
    t.focus()
  })
  await page.keyboard.type('Thsi word is mispeled ', { delay: 20 })
  await sleep(1500)
  // A right click on the word: its place measured with a hidden copy of the text before it, in the box's font
  const rightClickAt = async (word) => {
    const box = await page.evaluate((w) => {
      const t = document.getElementById('spell')
      const span = document.createElement('span')
      span.style.cssText = `font:${getComputedStyle(t).font};position:absolute;visibility:hidden;white-space:pre`
      span.textContent = t.value.slice(0, t.value.indexOf(w))
      document.body.appendChild(span)
      const width = span.getBoundingClientRect().width
      span.remove()
      const r = t.getBoundingClientRect()
      return { x: r.left + 2 + width + 10, y: r.top + 14 }
    }, word)
    await page.mouse.click(box.x, box.y, { button: 'right' })
    await sleep(800)
    await page.keyboard.press('Escape')
    await sleep(300)
  }
  await rightClickAt('mispeled')
  await rightClickAt('word')
  const spelled = await app.evaluate(() => globalThis.__spelled)
  note(`right clicks: ${JSON.stringify(spelled)}`)
  check('a misspelled word is marked, with suggestions', ['mispeled', true], [spelled[0]?.word, (spelled[0]?.suggestions ?? []).length > 0])
  check('a word spelled right isn\'t', '', spelled[1]?.word ?? null)

  const dict = path.join(data, 'Dictionaries', 'en-US-10-1.bdic')
  check('the dictionary folder holds the app\'s own copy', true, existsSync(dict) && sha(dict) === sha(SHIPPED))
  await app.close()
  app = null
  await sleep(500)
  const log = existsSync(netlog) ? readFileSync(netlog, 'utf8') : ''
  check('the network log was written', true, log.length > 1000)
  const urls = [...new Set([...log.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]))]
  const hosts = [...new Set(urls.map((u) => { try { return new URL(u).host } catch { return u } }))]
  note(`hosts in the network log: ${JSON.stringify(hosts)}`)
  const dictionaryRequests = urls.filter((u) => /\.bdic|gvt1\.com|dictionar/i.test(u) && !u.startsWith('slandr-app:'))
  check('no request for a dictionary anywhere', [], dictionaryRequests)
  check('no request to any host but the instance\'s', [], hosts.filter((h) => h && h !== new URL(A.origin).host && !/^slandr-app/.test(h)))
} finally {
  if (app) await app.close().catch(() => {})
  await A.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
