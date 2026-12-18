// The desktop app, driven through Playwright (0.9.7): the first run, signing
// in on an instance's own page inside the app, the instance menu, adding a
// second instance, switching, removing. Needs the development instance
// (pnpm dev:client, pnpm dev:server) and a built client (pnpm --filter
// client build), and an account to sign in with:
//   SLANDR_TEST_EMAIL=… SLANDR_TEST_PASSWORD=… node --test apps/desktop/test
// With SLANDR_TEST_THEME=<an installed theme's name> and an Admin's account, it also turns that theme off and on.
// The second instance is the same development instance at 127.0.0.1, which
// is another origin, so it has its own storage like a real second instance.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import { keyFolderOf } from '../src/origins.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const INSTANCE = process.env.SLANDR_TEST_INSTANCE ?? 'http://localhost:5173'
const SECOND = process.env.SLANDR_TEST_SECOND ?? 'http://127.0.0.1:5173'
const email = process.env.SLANDR_TEST_EMAIL, password = process.env.SLANDR_TEST_PASSWORD

const reachable = await fetch(`${INSTANCE}/api/instance`).then((r) => r.ok).catch(() => false)

/** The page for a view by the origin it shows, waiting for it to appear. */
async function pageFor(app, origin, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const p of app.windows()) if (p.url().startsWith(origin)) return p
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`no page for ${origin}; pages: ${app.windows().map((p) => p.url()).join(', ')}`)
}

test('the desktop app: first run, sign-in, the instance menu, a second instance', { skip: !reachable ? `no instance at ${INSTANCE}` : !email ? 'SLANDR_TEST_EMAIL and SLANDR_TEST_PASSWORD not set' : false }, async () => {
  const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-desktop-'))
  // SLANDR_SHARE_OWN_BAR: the share dialog with its own top bar, as on Windows, wherever this runs.
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', SLANDR_SHARE_OWN_BAR: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  // Playwright starts Chromium with the basic password store; the real keyring is asked for, so the keychain path runs.
  const app = await electron.launch({ args: [path.join(here, '..'), ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : [])], env })
  try {
    // The first run: the app's own welcome page asks for an address.
    const welcome = await pageFor(app, 'slandr-app://welcome')
    await welcome.fill('#address', INSTANCE.replace(/^https?:\/\//, ''))
    await welcome.click('#continue')
    await welcome.waitForSelector('#found:not([hidden])', { timeout: 15000 })
    assert.match(await welcome.textContent('#found .detail'), /Slandr \d+\.\d+/)
    await welcome.click('#signin')

    // The instance's own sign-in page, inside the app, served from the app's copy of the client.
    const first = await pageFor(app, INSTANCE)
    await first.waitForSelector('#email', { timeout: 20000 })
    first.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('  [page]', m.type(), m.text().slice(0, 300)) })
    first.on('response', (r) => { if (/\/(auth|api)\//.test(r.url()) && r.status() >= 400) console.log('  [response]', r.status(), r.request().method(), r.url()) })
    first.on('requestfailed', (r) => console.log('  [failed]', r.method(), r.url(), r.failure()?.errorText))
    assert.equal(await first.evaluate(() => typeof window.slandrDesktop), 'object', 'the bridge is on the page')
    assert.equal(await first.evaluate(() => navigator.serviceWorker?.controller ?? null), null, 'no service worker in the app')
    await first.fill('#email', email)
    await first.fill('#password', password)
    await first.click('button[type=submit]')
    await first.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 })

    // The instance menu under the wordmark lists this instance.
    const menuButton = first.locator('button[aria-label$="instances on this computer"]')
    await menuButton.waitFor({ timeout: 20000 })
    await menuButton.click()
    const menu = first.locator('[role=menu][aria-label="Instances on this computer"]')
    await menu.waitFor()
    assert.equal(await menu.locator('[role=menuitem][aria-current=true]').count(), 1, 'the current instance is marked')
    const shots = process.env.SLANDR_TEST_SHOTS
    if (shots) await first.screenshot({ path: path.join(shots, 'instance-menu.png') })

    // Adding a second instance: its address, the look for it, then its own sign-in page.
    await menu.locator('[role=menuitem]', { hasText: 'Add an instance' }).click()
    await first.fill('#add-instance-address', SECOND.replace(/^https?:\/\//, ''))
    await first.click('form button[type=submit]')
    await first.locator('button', { hasText: 'Add and sign in' }).and(first.locator(':not([disabled])')).waitFor({ timeout: 15000 })
    if (shots) await first.screenshot({ path: path.join(shots, 'add-instance.png') })
    await first.locator('button', { hasText: 'Add and sign in' }).click()
    const second = await pageFor(app, SECOND)
    await second.waitForSelector('#email', { timeout: 20000 })
    assert.ok(second.url().includes('/login'), 'the second instance starts signed out: its own session')

    // Both instances are listed; switching back shows the first, still signed in.
    const listed = await second.evaluate(() => window.slandrDesktop.instances.list())
    assert.equal(listed.instances.length, 2)
    assert.equal(listed.current, (await second.evaluate(() => window.slandrDesktop.instance.id)))
    const firstId = listed.instances.find((i) => i.origin === INSTANCE).id
    await second.evaluate((id) => window.slandrDesktop.instances.switchTo(id), firstId)
    assert.equal((await first.evaluate(() => window.slandrDesktop.instances.list())).current, firstId)
    assert.ok(!first.url().includes('/login'), 'the first instance kept its session')

    // Preferences on the device: the notification switch on the first instance's
    // page lands in the app's preferences, not on the account; the second
    // instance's page sees the same preferences; a look changed anywhere
    // changes everywhere, signed in or not.
    await first.goto(`${INSTANCE}/settings/notifications`)
    const soundSwitch = first.locator('button[aria-label="Notification sound"], [role=switch][aria-label="Notification sound"]').first()
    await soundSwitch.waitFor({ timeout: 15000 })
    const wasOn = (await soundSwitch.getAttribute('aria-checked')) === 'true'
    if (shots) await first.screenshot({ path: path.join(shots, 'notifications-on-this-computer.png') })
    // A computer that never set these starts with both on, whatever the account says: the account is read before and after.
    const soundOnAccount = () => first.evaluate(() => fetch('/api/auth/get-session').then((r) => r.json()).then((s) => !!s?.user?.notifySound))
    const accountSound = await soundOnAccount()
    await soundSwitch.click()
    await first.waitForTimeout(500)
    const prefs = await first.evaluate(() => window.slandrDesktop.prefs.read())
    assert.equal(prefs.notifications?.sound, !wasOn, 'the switch is kept on the device')
    assert.ok(prefs.appearance, 'the look was seeded from the account')
    assert.equal(await soundOnAccount(), accountSound, 'the account was not touched')
    assert.equal((await second.evaluate(() => window.slandrDesktop.prefs.read())).notifications?.sound, !wasOn, 'the second instance sees the same preferences')
    await first.evaluate((a) => window.slandrDesktop.prefs.set('appearance', { ...a, theme: 'midnight', accent: 'ocean' }), prefs.appearance)
    await first.waitForFunction(() => document.documentElement.dataset.accent === 'ocean', null, { timeout: 5000 })
    await second.waitForFunction(() => document.documentElement.dataset.accent === 'ocean', null, { timeout: 5000 })

    // An instance's theme stays on that instance: worn on the first instance's pages and never on the
    // second's, not saved as a file, and gone when the instance stops offering it. Needs a theme installed
    // on the instance; skipped without one. Turning it off resets everyone wearing it on that instance, so that
    // part runs only for a theme named in SLANDR_TEST_THEME (one put there for this test), with an Admin's account.
    const offered = await first.evaluate(() => fetch('/api/themes').then((r) => r.json()).then((r) => r.themes ?? [], () => []))
    if (!offered.length) console.log('  (no theme is installed on the instance: the instance theme checks are skipped)')
    else {
      const named = offered.find((t) => t.name === process.env.SLANDR_TEST_THEME)
      const theirs = named ?? offered[0]
      const token = Object.keys(theirs.theme.tokens)[0]
      const worn = (page) => page.evaluate((t) => document.documentElement.style.getPropertyValue(`--${t}`).trim() !== '', token)
      await first.goto(`${INSTANCE}/settings/appearance`)
      const card = first.locator('[role=radiogroup][aria-labelledby="instance-themes-label"] [role=radio]', { hasText: theirs.name }).first()
      await card.waitFor({ timeout: 15000 })
      await card.click()
      await first.waitForFunction((t) => document.documentElement.style.getPropertyValue(`--${t}`).trim() !== '', token, { timeout: 5000 })
      const kept = (await first.evaluate(() => window.slandrDesktop.prefs.read())).appearance
      assert.equal(JSON.parse(kept.instanceThemes?.[INSTANCE] ?? 'null')?.package, theirs.id, 'the theme is kept for this instance')
      assert.equal(kept.theme, 'midnight', "the computer's own look is as it was")
      assert.equal(kept.customTheme ?? null, null, "it isn't the computer's theme file")
      await second.waitForTimeout(500)
      assert.equal(await worn(second), false, "the other instance's page doesn't wear it")
      assert.equal(await second.evaluate(() => document.documentElement.dataset.theme), 'midnight', "…it wears the computer's own look")
      assert.equal(await first.locator('button', { hasText: 'Save the current look as a file' }).isDisabled(), true, "an instance's theme isn't saved as a file")
      if (shots) await first.screenshot({ path: path.join(shots, 'instance-theme-on.png') })
      // A reload starts from what's kept: still on here.
      await first.reload()
      await first.waitForFunction((t) => document.documentElement.style.getPropertyValue(`--${t}`).trim() !== '', token, { timeout: 15000 })
      // The instance turns it off: at the next start the computer's own look is back, and the page says so once.
      const turnedOff = !named ? 0 : await first.evaluate((id) => fetch(`/api/instance/themes/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) }).then((r) => r.status), theirs.id)
      if (!named) console.log('  (SLANDR_TEST_THEME names no installed theme: turning one off is skipped)')
      else if (turnedOff !== 200) console.log(`  (the account can't turn themes off, ${turnedOff}: that part is skipped)`)
      else {
        try {
          await first.reload()
          await first.locator('[role=status]', { hasText: 'is no longer offered on' }).waitFor({ timeout: 15000 })
          assert.equal(await worn(first), false, 'turned off, the theme comes off at the next start')
          assert.equal((await first.evaluate(() => window.slandrDesktop.prefs.read())).appearance.instanceThemes?.[INSTANCE] ?? null, null, "…and isn't kept")
          if (shots) await first.screenshot({ path: path.join(shots, 'instance-theme-gone.png') })
        } finally {
          await first.evaluate((id) => fetch(`/api/instance/themes/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) }), theirs.id)
        }
        // A copy from an app before this one (the theme kept for the whole computer) is claimed by the instance that offers it.
        const now = (await first.evaluate(() => window.slandrDesktop.prefs.read())).appearance
        await first.evaluate(({ a, t }) => window.slandrDesktop.prefs.set('appearance', { ...a, instanceThemes: {}, theme: 'custom', customTheme: JSON.stringify(t) }), { a: now, t: theirs.theme })
        await second.waitForTimeout(500)
        assert.equal(await worn(second), false, "an old copy isn't drawn on an instance that doesn't offer it")
        await first.reload()
        await first.waitForFunction((t) => document.documentElement.style.getPropertyValue(`--${t}`).trim() !== '', token, { timeout: 15000 })
        const claimed = (await first.evaluate(() => window.slandrDesktop.prefs.read())).appearance
        assert.deepEqual([JSON.parse(claimed.instanceThemes?.[INSTANCE] ?? 'null')?.package, claimed.customTheme ?? null, claimed.theme], [theirs.id, null, 'system'], 'the instance that offers it takes it over')
      }
      // Picking a built-in theme takes the instance's off here.
      await first.goto(`${INSTANCE}/settings/appearance`)
      await first.evaluate(() => window.slandrDesktop.prefs.read()).then((p) => first.evaluate((a) => window.slandrDesktop.prefs.set('appearance', { ...a, theme: 'midnight' }), p.appearance))
      await first.locator('[role=radio]', { hasText: 'Dark' }).first().click()
      await first.waitForFunction((t) => document.documentElement.style.getPropertyValue(`--${t}`).trim() === '', token, { timeout: 5000 })
      assert.equal((await first.evaluate(() => window.slandrDesktop.prefs.read())).appearance.instanceThemes?.[INSTANCE] ?? null, null, "a built-in theme takes the instance's off")
      await first.evaluate(() => window.slandrDesktop.prefs.read()).then((p) => first.evaluate((a) => window.slandrDesktop.prefs.set('appearance', { ...a, theme: 'midnight', accent: 'ocean' }), p.appearance))
    }

    // This computer: the page lists the shortcuts and how they work here, and a stored binding shows.
    const stored = await first.evaluate(() => window.slandrDesktop.shortcuts.get())
    assert.ok(['portal', 'hook', 'press-only', 'none'].includes(stored.how), 'the shell says how shortcuts work: ' + stored.how)
    await first.evaluate(() => window.slandrDesktop.prefs.set('shortcuts', { mute: { ctrl: true, shift: true, alt: false, super: false, key: 'M' } }))
    await first.goto(`${INSTANCE}/settings/computer`)
    await first.waitForSelector('h1:has-text("This computer")', { timeout: 15000 })
    await first.waitForSelector('kbd:has-text("Ctrl+Shift+M")', { timeout: 10000 })
    if (shots) await first.screenshot({ path: path.join(shots, 'this-computer.png') })

    // The tray: the page's reports reach it, and closing the window keeps the app running in the tray.
    await first.evaluate(() => { window.slandrDesktop.state.unread(3); window.slandrDesktop.state.call({ channel: 'site-call', server: 'Workshop', muted: false, deafened: false }) })
    await first.waitForTimeout(300)
    let trayState = await first.evaluate(() => window.slandrDesktop.debug.tray())
    assert.equal(trayState.unread, 3, 'the tray counts what the page reported')
    assert.equal(trayState.call?.channel, 'site-call', 'the tray knows the call')
    await first.evaluate(() => window.slandrDesktop.state.call(null))
    if (trayState.tray) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await first.waitForTimeout(800)
      trayState = await first.evaluate(() => window.slandrDesktop.debug.tray())
      assert.equal(trayState.visible, false, 'closing the window hides it (the tray keeps the app)')
      await first.evaluate(() => window.slandrDesktop.window.show())
      await first.waitForTimeout(500)
      assert.equal((await first.evaluate(() => window.slandrDesktop.debug.tray())).visible, true, 'the window comes back')
    } else console.log('  (no tray on this desktop: the closing check was skipped)')

    // slandr:// links: one for a known instance opens there; one for an unknown instance asks.
    assert.equal(await first.evaluate((host) => window.slandrDesktop.debug.link('slandr://' + host + '/i/abc'), new URL(SECOND).host), 'opened')
    await second.waitForURL((u) => u.pathname === '/i/abc', { timeout: 10000 })
    await first.evaluate((id) => window.slandrDesktop.instances.switchTo(id), firstId)
    const asked = first.evaluate(() => window.slandrDesktop.debug.link('slandr://nowhere.test/i/xyz'))
    await first.waitForSelector('text=nowhere.test isn’t on this computer yet', { timeout: 10000 })
    await first.click('button:has-text("Cancel")')
    assert.equal(await asked, 'cancelled')

    // Screen share: the app's picker (Windows and X11; the portal picks on Wayland) lists the sources and answers with the choice.
    const picked = first.evaluate(() => window.slandrDesktop.debug.share())
    const picker = await pageFor(app, 'slandr-app://share', 10000)
    await picker.waitForSelector('#screens .tile', { timeout: 10000 })
    assert.equal(await picker.locator('#windows .tile').count(), 1, 'the window is offered')
    assert.equal(await picker.locator('#screens .tile').count(), 2, 'both screens are offered')
    assert.ok(await picker.evaluate(() => document.querySelector('#windows').compareDocumentPosition(document.querySelector('#screens')) & Node.DOCUMENT_POSITION_FOLLOWING), 'windows come before screens')
    await picker.waitForSelector('.looking', { state: 'detached', timeout: 5000 })
    assert.ok(await picker.locator('#share').isDisabled(), 'nothing is chosen yet')
    assert.deepEqual(await picker.evaluate(() => [document.documentElement.dataset.bar, document.querySelector('#close').hidden, getComputedStyle(document.querySelector('.head')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('.head')).webkitAppRegion]),
      ['own', false, 'drag'], 'the dialog draws its own top bar: the heading drags it, and it has a close button')
    assert.ok(await picker.locator('#missing').isVisible(), 'a line says what to do about a game that isn\'t listed')
    assert.ok(await picker.locator('#name-row').isHidden(), 'no name to show until something is chosen')
    assert.equal(await picker.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()), '#07070a', 'the picker took the page\'s Midnight colors')
    assert.ok(await picker.locator('#devices').isHidden(), 'no devices offered (0.10.2): no Devices row')
    await picker.locator('#screens .tile').first().click()
    assert.ok(await picker.locator('#audio').isChecked(), 'a screen shares the sound by default')
    assert.equal(await picker.locator('#name').inputValue(), '', 'a screen has no name of its own')
    await picker.locator('#windows .tile').first().click()
    assert.equal(await picker.locator('#name').inputValue(), 'A window', 'a window starts with its own title as what others will see')
    await picker.locator('#name').fill('Minecraft')
    // The windows are looked for again while the dialog is open.
    await picker.waitForSelector('#windows .tile[data-id="window:2:0"]', { timeout: 12000 })
    assert.equal(await picker.locator('#windows .tile').count(), 2, 'a window that turned up since is offered')
    assert.equal(await picker.locator('#name').inputValue(), 'Minecraft', 'and the name being typed is left alone')
    assert.ok(await picker.locator('#audio').isChecked(), 'a window shares the sound by default too')
    assert.ok(await picker.locator('#audio-hint').isVisible(), 'and says whose sound that is')
    await picker.locator('#audio').uncheck()
    if (shots) await picker.screenshot({ path: path.join(shots, 'share-picker.png') })
    // The dialog closes on the click, which can beat the click's own return.
    await picker.locator('#share').click({ noWaitAfter: true }).catch(() => {})
    assert.deepEqual(await picked, { id: 'window:1:0', audio: false, name: 'Minecraft' }, 'the choice reaches the shell, with what others will be told it is')
    if (!picker.isClosed()) await picker.waitForEvent('close', { timeout: 5000 })
    const cancelled = first.evaluate(() => window.slandrDesktop.debug.share())
    const again = await pageFor(app, 'slandr-app://share', 10000)
    await again.waitForSelector('.tile', { timeout: 10000 })
    // The window closes on the key going down, so the press's key-up finds no page.
    await again.keyboard.press('Escape').catch(() => {})
    assert.equal(await cancelled, null, 'Escape cancels')
    const closed = first.evaluate(() => window.slandrDesktop.debug.share())
    const third = await pageFor(app, 'slandr-app://share', 10000)
    await third.waitForSelector('.tile', { timeout: 10000 })
    if (shots) await third.screenshot({ path: path.join(shots, 'share-picker-own-bar.png') })
    await third.locator('#close').click({ noWaitAfter: true }).catch(() => {})
    assert.equal(await closed, null, "the dialog's own close button cancels")

    // Devices (0.10.2): the cameras and capture cards a page offers with its request, after the screens, by name only:
    // capture-looking first, at most 16, each name one line of text; choosing one answers with its token, and the
    // dialog's button reads Next, with no sound or name to set (the page's own dialog asks for its sound)
    const hostile = `<img src=x onerror="window.__drawn = 1">${'x'.repeat(10_000)}`
    const made = [
      { deviceId: 'cam', label: 'fake_device_0', groupId: 'g0', camera: true },
      { deviceId: 'web', label: 'Integrated Webcam (0c45:6a10)', groupId: 'g1' },
      { deviceId: 'hd60', label: 'Game Capture HD60 S+ (0fd9:006f)', groupId: 'g2' },
      { deviceId: 'evil', label: hostile, groupId: '' },
      ...Array.from({ length: 1000 }, (_, i) => ({ deviceId: `many-${i}`, label: `Camera ${i}`, groupId: '' })),
    ]
    const device = first.evaluate((made) => window.slandrDesktop.debug.share({ devices: made }), made)
    const dp = await pageFor(app, 'slandr-app://share', 10000)
    await dp.waitForSelector('#devices .tile', { timeout: 10000 })
    await dp.waitForSelector('.looking', { state: 'detached', timeout: 5000 })
    assert.ok(await dp.evaluate(() => document.querySelector('#screens').compareDocumentPosition(document.querySelector('#devices')) & Node.DOCUMENT_POSITION_FOLLOWING), 'Devices come after Screens')
    assert.deepEqual([await dp.locator('#devices h2').textContent(), await dp.locator('#devices-hint').textContent(), await dp.locator('#devices [role=radiogroup]').getAttribute('aria-label')],
      ['Devices', 'A capture card or a camera. You choose its sound next.', 'Devices'], 'the row: its heading, its line, a group of choices')
    const deviceNames = await dp.locator('#devices .tile .name').allTextContents()
    assert.equal(deviceNames.length, 16, '1003 offered: 16 shown')
    assert.deepEqual(deviceNames.slice(0, 5), ['Game Capture HD60 S+', 'fake_device_0', 'Integrated Webcam', hostile.slice(0, 120), 'Camera 0'], 'capture-looking first, then as offered, without the USB ids')
    assert.deepEqual([await dp.locator('#devices img').count(), await dp.evaluate(() => window.__drawn ?? null)], [0, null], 'a name is drawn as text')
    assert.deepEqual(await dp.locator('#devices .tile .note').allTextContents(), ['Your camera in this call'], 'the call’s camera is marked')
    assert.equal(await dp.locator('#devices .tile[data-id="device:1"] .note').count(), 1, '…on its own tile')
    await dp.locator('#devices .tile').first().click()
    assert.deepEqual([await dp.locator('#devices .tile').first().getAttribute('aria-checked'), await dp.locator('#share').textContent(), await dp.locator('#share').isDisabled(), await dp.locator('#name-row').isHidden(), await dp.locator('#audio-row').isHidden()],
      ['true', 'Next', false, true, true], 'a device chosen: Next, no name or sound to set here')
    await dp.locator('#screens .tile').first().click()
    assert.deepEqual([await dp.locator('#share').textContent(), await dp.locator('#name-row').isHidden(), await dp.locator('#audio-row').isHidden()], ['Share', false, false], 'a screen again: Share, its name and sound')
    await dp.locator('#devices .tile').first().click()
    if (shots) await dp.screenshot({ path: path.join(shots, 'share-picker-devices.png') })
    // A double click goes on at once, as for a screen
    await dp.locator('#devices .tile').first().dblclick({ noWaitAfter: true }).catch(() => {})
    assert.deepEqual(await device, { device: 'device:0' }, 'the device’s token reaches the shell, and nothing else')
    if (!dp.isClosed()) await dp.waitForEvent('close', { timeout: 5000 })
    // Enter (the keyboard away from the tiles) goes on with the one chosen; Escape cancels
    const entered = first.evaluate((made) => window.slandrDesktop.debug.share({ devices: made }), made.slice(0, 2))
    const ep = await pageFor(app, 'slandr-app://share', 10000)
    await ep.waitForSelector('#devices .tile', { timeout: 10000 })
    await ep.locator('#devices .tile').nth(1).focus()
    await ep.keyboard.press('Space')
    await ep.evaluate(() => document.activeElement.blur())
    await ep.keyboard.press('Enter').catch(() => {})
    assert.deepEqual(await entered, { device: 'device:1' }, 'Enter goes on with the device chosen')
    if (!ep.isClosed()) await ep.waitForEvent('close', { timeout: 5000 })
    const escaped = first.evaluate((made) => window.slandrDesktop.debug.share({ devices: made }), made.slice(0, 2))
    const xp = await pageFor(app, 'slandr-app://share', 10000)
    await xp.waitForSelector('#devices .tile', { timeout: 10000 })
    await xp.locator('#devices .tile').first().click()
    await xp.keyboard.press('Escape').catch(() => {})
    assert.equal(await escaped, null, 'Escape cancels with a device chosen')
    // Nothing a page could offer makes a row: none, not a list, nothing named
    for (const none of [[], null, 'fake_device_0', [{ deviceId: 'x', label: '   ' }, { deviceId: '', label: 'y' }, { deviceId: 5, label: 'z' }]]) {
      const empty = first.evaluate((devices) => window.slandrDesktop.debug.share({ devices }), none)
      const np = await pageFor(app, 'slandr-app://share', 10000)
      await np.waitForSelector('#screens .tile', { timeout: 10000 })
      await np.waitForSelector('.looking', { state: 'detached', timeout: 5000 })
      assert.deepEqual([await np.locator('#devices').isHidden(), await np.locator('#devices .tile').count()], [true, 0], `no row for ${JSON.stringify(none)}`)
      await np.keyboard.press('Escape').catch(() => {})
      assert.equal(await empty, null)
      if (!np.isClosed()) await np.waitForEvent('close', { timeout: 5000 })
    }

    // The account menu offers no "Install the app": this is the app.
    await first.goto(`${INSTANCE}/`)
    const account = first.locator('button[aria-label^="Account:"]').first()
    await account.waitFor({ timeout: 15000 })
    await account.click()
    await first.locator('[role=menuitem]', { hasText: 'Account settings' }).waitFor({ timeout: 5000 })
    assert.equal(await first.locator('[role=menuitem]', { hasText: 'Install the app' }).count(), 0, 'no install item in the app')
    await first.keyboard.press('Escape')

    // Keys in the system keychain: a record put through the shell comes back, sealed on disk, and goes with a removal.
    const backend = await first.evaluate(() => window.slandrDesktop.keys.backend)
    console.log(`  (keys sealed by: ${backend})`)
    if (backend !== 'none') assert.ok(await first.evaluate(() => window.slandrDesktop.keys.put('devices', 'u1', { userId: 'u1', secret: 'shh' })), 'a record is kept')
    if (backend !== 'none') {
      assert.deepEqual(await first.evaluate(() => window.slandrDesktop.keys.get('devices', 'u1')), { userId: 'u1', secret: 'shh' })
      const onDisk = readFileSync(path.join(data, 'keys', keyFolderOf(INSTANCE), 'devices.json'), 'utf8')
      assert.ok(!onDisk.includes('shh'), 'the record is sealed on disk')
      await first.evaluate(() => window.slandrDesktop.keys.put('groups', 'u1:c1', { key: 'u1:c1' }))
      await first.evaluate(() => window.slandrDesktop.keys.removePrefix('groups', 'u1:'))
      assert.equal(await first.evaluate(() => window.slandrDesktop.keys.get('groups', 'u1:c1')), null, 'a prefix removal takes the group')
    } else console.log('  (no keyring in this run: the sealed-on-disk checks were skipped)')

    // Removing the second instance forgets it.
    const secondId = listed.current
    await first.evaluate((id) => window.slandrDesktop.instances.remove(id), secondId)
    const after = await first.evaluate(() => window.slandrDesktop.instances.list())
    assert.deepEqual(after.instances.map((i) => i.origin), [INSTANCE])
  } finally {
    await app.close().catch(() => {})
    rmSync(data, { recursive: true, force: true })
  }
})
