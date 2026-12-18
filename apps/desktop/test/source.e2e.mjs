// End to end (1.0.0, 0103-legal-code S4): /source in the desktop app, the app's own copy of the client. Against an
// instance with GET /api/instance/source it names both: "This app is Slandr <app version>" with its archive, and
// "<instance> runs Slandr <server version>" with the server's. Against one without the route (older than 1.0.0, the
// SLANDR_TEST_OLD_INSTANCE, one that answers it 404 as 0.10.2 does), only the app's own line, and no error. This computer → Legal notices shows the licence,
// a way to /source and the updater's notice. In the real app (unpackaged, the built client in apps/client/dist):
//   SLANDR_TEST_INSTANCE=http://localhost:5193 [SLANDR_TEST_OLD_INSTANCE=http://127.0.0.1:5196] SLANDR_TEST_EMAIL=… \
//     SLANDR_TEST_PASSWORD=… SLANDR_TEST_TMP=<scratch> \
//     [SLANDR_TEST_SHOTS=<folder>] node apps/desktop/test/source.e2e.mjs
// Not part of `npm test`: it needs a display, a running instance and an account on it.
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
const OLD = process.env.SLANDR_TEST_OLD_INSTANCE
const appVersion = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version
// The addresses this tree names (packages/shared/src/brand.ts; the public tree's export sets that line to its own tag)
const ADDRESSES = readFileSync(`${path.join(here, '../../..')}/packages/shared/src/brand.ts`, 'utf8').match(/^const SOURCE_ADDRESSES = \{ home: '([^']+)', archive: '([^']+)' \}$/m)
const archiveOf = (v) => ADDRESSES[2].split('{version}').join(v)
const server = await fetch(`${INSTANCE}/api/instance/source`).then((r) => (r.ok ? r.json() : null)).catch(() => null)

async function pageFor(app, origin, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const p of app.windows()) if (p.url().startsWith(origin)) return p
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`no page for ${origin}; pages: ${app.windows().map((p) => p.url()).join(', ')}`)
}

test('/source and Legal notices in the desktop app', { skip: !server ? `no instance with /api/instance/source at ${INSTANCE}` : !email ? 'SLANDR_TEST_EMAIL and SLANDR_TEST_PASSWORD not set' : false }, async () => {
  const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-source-'))
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [path.join(here, '..')], env })
  const errors = []
  try {
    const welcome = await pageFor(app, 'slandr-app://welcome')
    await welcome.fill('#address', INSTANCE.replace(/^https?:\/\//, ''))
    await welcome.click('#continue')
    await welcome.waitForSelector('#found:not([hidden])', { timeout: 15000 })
    await welcome.click('#signin')
    const page = await pageFor(app, INSTANCE)
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
    await page.setViewportSize({ width: 1080, height: 1920 }).catch(() => {})
    await page.waitForSelector('#email', { timeout: 20000 })
    assert.equal(await page.evaluate(() => typeof window.slandrDesktop), 'object', 'the bridge is on the page')

    // Signed out, from the sign-in page's Source code
    await page.locator('a', { hasText: /^Source code$/ }).first().click()
    await page.waitForURL(/\/source$/, { timeout: 10000 })
    await page.locator('#source-app').waitFor({ timeout: 10000 })
    await page.locator('#source-server').waitFor({ timeout: 10000 })
    const host = new URL(INSTANCE).hostname
    assert.equal((await page.locator('#source-app p').first().textContent()).trim(), `This app is Slandr ${appVersion}, licensed under the GNU AGPL 3.0 only.`)
    assert.equal(await page.locator('#source-app a').getAttribute('href'), archiveOf(appVersion))
    assert.equal((await page.locator('#source-server p').first().textContent()).trim(), `${host} runs Slandr ${server.source.version}.`)
    assert.equal(await page.locator('#source-server a').getAttribute('href'), server.source.official)
    assert.equal(await page.locator('#source-page').count(), 0, 'the app\'s copy is the app: no separate page line')
    await page.locator('summary', { hasText: 'Read the licence' }).click()
    await page.locator('details pre').waitFor({ timeout: 10000 })
    assert.match(await page.locator('details pre').textContent(), /GNU AFFERO GENERAL PUBLIC LICENSE/, '/LICENSE.txt from the app\'s copy')
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-source-both.png'), fullPage: true })

    // Signed in: This computer → Legal notices
    await page.goto(`${INSTANCE}/login`)
    await page.waitForSelector('#email', { timeout: 20000 })
    await page.fill('#email', email)
    await page.fill('#password', password)
    await page.click('button[type=submit]')
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 })
    await page.goto(`${INSTANCE}/settings/computer`)
    const legal = page.locator('#legal-notices')
    await legal.waitFor({ timeout: 20000 })
    assert.match(await legal.textContent(), new RegExp(`This app is Slandr ${appVersion.replace(/\./g, '\\.')}, licensed under the GNU AGPL 3\\.0 only\\.`))
    assert.match(await page.locator('#updater-notice').textContent(), /^Updates come from slandr\.dev and GitHub, whatever instance you use\. Every six hours \(and 10 seconds after the app starts\) this app asks slandr\.dev\/desktop/)
    await legal.scrollIntoViewIfNeeded()
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-this-computer-legal.png') })
    await legal.locator('a', { hasText: 'The licence and the source' }).click()
    await page.waitForURL(/\/source$/, { timeout: 10000 })
    await page.locator('#source-app').waitFor({ timeout: 10000 })
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    await app.close().catch(() => {})
    rmSync(data, { recursive: true, force: true })
  }
})

test("/source against an instance older than 1.0.0: the app's own line only, no error", { skip: !OLD ? 'SLANDR_TEST_OLD_INSTANCE not set' : false }, async () => {
  const answer = await fetch(`${OLD}/api/instance/source`).then((r) => r.status).catch(() => 0)
  assert.equal(answer, 404, 'the old instance has no route')
  const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-source-old-'))
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [path.join(here, '..')], env })
  const errors = []
  try {
    const welcome = await pageFor(app, 'slandr-app://welcome')
    await welcome.fill('#address', OLD.replace(/^https?:\/\//, ''))
    await welcome.click('#continue')
    await welcome.waitForSelector('#found:not([hidden])', { timeout: 15000 })
    await welcome.click('#signin')
    const page = await pageFor(app, OLD)
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
    await page.waitForSelector('#email', { timeout: 20000 })
    await page.locator('a', { hasText: /^Source code$/ }).first().click()
    await page.waitForURL(/\/source$/, { timeout: 10000 })
    await page.locator('#source-app').waitFor({ timeout: 10000 })
    await page.waitForTimeout(1500)
    assert.equal((await page.locator('#source-app p').first().textContent()).trim(), `This app is Slandr ${appVersion}, licensed under the GNU AGPL 3.0 only.`)
    assert.equal(await page.locator('#source-server').count(), 0, 'no server line without the route')
    assert.equal(await page.locator('#source-own').count(), 0)
    if (shots) await page.screenshot({ path: path.join(shots, 'desktop-source-older-instance.png'), fullPage: true })
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    await app.close().catch(() => {})
    rmSync(data, { recursive: true, force: true })
  }
})
