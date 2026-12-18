// The development switches (0.10.0 DA, S90): an app run from source reads SLANDR_DEV_CLIENT, SLANDR_UPDATE_URL,
// SLANDR_INSTANCE and SLANDR_SPIKE_OUT; a packaged one reads none of them and names each it was given. SLANDR_DATA_DIR
// and SLANDR_SHARE_OWN_BAR stay in both. Plain Node: env.js takes the app's packaged state as an argument.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEV_SWITCHES, DRIVING_SWITCHES, devEnv, devSwitch, ignoredSwitches, shareSoundSwitch } from '../src/env.js'
import { FEED_URL, feedUrl } from '../src/updateSession.js'

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const env = { SLANDR_DEV_CLIENT: '1', SLANDR_TEST_PUBLIC: '127.0.0.2', SLANDR_TEST_STANDIN_MS: '3000', SLANDR_TEST_HCAPTCHA: 'on', SLANDR_TEST_STRIP: '1', SLANDR_TEST_SHARE_SOUND: 'everything', SLANDR_UPDATE_URL: 'http://127.0.0.1:9/feed', SLANDR_INSTANCE: 'http://127.0.0.1:9', SLANDR_SPIKE_OUT: '/x', SLANDR_DATA_DIR: '/d', SLANDR_SHARE_OWN_BAR: '1', HOME: '/h' }

test('unpackaged, every switch reads as set', () => {
  for (const name of DEV_SWITCHES) assert.equal(devSwitch(name, false, env), env[name])
  assert.equal(devEnv(false, env), env)
  assert.deepEqual(ignoredSwitches(false, env), [])
})

test('packaged, none of the four is read, and each set one is named', () => {
  for (const name of DEV_SWITCHES) assert.equal(devSwitch(name, true, env), undefined)
  assert.deepEqual(Object.keys(devEnv(true, env)).sort(), ['HOME', 'SLANDR_DATA_DIR', 'SLANDR_SHARE_OWN_BAR'])
  assert.deepEqual(ignoredSwitches(true, env), DEV_SWITCHES)
  assert.deepEqual(ignoredSwitches(true, { SLANDR_DATA_DIR: '/d' }), [])
  // The updater's folder: SLANDR_UPDATE_URL only unpackaged
  assert.equal(feedUrl(devEnv(true, env), FEED_URL), FEED_URL)
  assert.equal(feedUrl(devEnv(false, env), FEED_URL), env.SLANDR_UPDATE_URL)
})

test('an empty switch is unset, and a name that isn\'t a switch is never read through devSwitch', () => {
  assert.equal(devSwitch('SLANDR_DEV_CLIENT', false, { SLANDR_DEV_CLIENT: '' }), undefined)
  assert.equal(devSwitch('SLANDR_DATA_DIR', false, env), undefined)
})

test('the app reads the four switches only through env.js', () => {
  // Every process.env.SLANDR_… the main process reads, by file: only the two kept ones and the splash's own (set, not read)
  const reads = []
  for (const file of ['main.js', 'client.js', 'updater.js', 'updateSession.js', 'views.js', 'bridge.js', 'share.js', 'links.js', 'instances.js', 'updating.js', 'keystore.js', 'spelling.js']) {
    const text = readFileSync(path.join(src, file), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    for (const [, name] of text.matchAll(/process\.env\.(SLANDR_\w+)/g)) reads.push(`${file}:${name}`)
  }
  assert.deepEqual([...new Set(reads)].sort(), ['main.js:SLANDR_DATA_DIR', 'share.js:SLANDR_SHARE_OWN_BAR'])
})

test('the title strip on Linux (SLANDR_TEST_STRIP) is a development switch, read through devSwitch', () => {
  assert.ok(DEV_SWITCHES.includes('SLANDR_TEST_STRIP'))
  assert.equal(devSwitch('SLANDR_TEST_STRIP', false, env), '1')
  assert.equal(devSwitch('SLANDR_TEST_STRIP', true, env), undefined)
  assert.equal(devEnv(true, env).SLANDR_TEST_STRIP, undefined)
  const views = readFileSync(path.join(src, 'views.js'), 'utf8')
  assert.match(views, /const testStrip = process\.platform !== 'win32' && !!devSwitch\('SLANDR_TEST_STRIP', app\.isPackaged\)/)
  assert.match(views, /const withStrip = process\.platform === 'win32' \|\| testStrip/)
})

test('the share\'s sound switch (SLANDR_TEST_SHARE_SOUND, 0.10.2 win10-sound): unpackaged only, four values, a stand-in by absolute path', () => {
  assert.ok(DEV_SWITCHES.includes('SLANDR_TEST_SHARE_SOUND'))
  assert.equal(devSwitch('SLANDR_TEST_SHARE_SOUND', false, env), 'everything')
  assert.equal(devSwitch('SLANDR_TEST_SHARE_SOUND', true, env), undefined)
  assert.equal(devEnv(true, env).SLANDR_TEST_SHARE_SOUND, undefined)
  for (const mode of ['helper', 'everything', 'off']) assert.deepEqual(shareSoundSwitch(mode), { mode, stub: null })
  assert.deepEqual(shareSoundSwitch('stub:/a/share-sound-stub.mjs'), { mode: 'stub', stub: '/a/share-sound-stub.mjs' })
  const said = []
  for (const bad of ['stub:', 'stub:relative/stub.mjs', 'Helper', 'on', '1', 'stub', ' helper']) assert.equal(shareSoundSwitch(bad, (l) => said.push(l)), null, bad)
  assert.equal(said.length, 7)
  assert.match(said[0], /^switches: SLANDR_TEST_SHARE_SOUND="stub:" isn't helper, everything, off or stub:<absolute path>; ignored$/)
  assert.equal(shareSoundSwitch(undefined), null)
  // share.js reads it through devSwitch in main.js, and never takes it in a packaged app (its own check too)
  const main = readFileSync(path.join(src, 'main.js'), 'utf8')
  assert.match(main, /share\.setUpSound\(\{ packaged: app\.isPackaged, resourcesPath: process\.resourcesPath, switchValue: devSwitch\('SLANDR_TEST_SHARE_SOUND', app\.isPackaged\), makeChannel: \(\) => new MessageChannelMain\(\) \}\)/)
  const share = readFileSync(path.join(src, 'share.js'), 'utf8')
  assert.match(share, /const sw = packaged \? null : shareSoundSwitch\(switchValue, log\)/)
  assert.match(share, /exclude: mode === 'everything' && !packaged \? 'self' : process\.pid,/)
})

test('the views take the window\'s content size in full screen too; the screen\'s only under the test switch (xvfb)', () => {
  const views = readFileSync(path.join(src, 'views.js'), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
  assert.match(views, /if \(!full \|\| !testStrip\) return win\.getContentSize\(\)/)
  // The screen's size is read in that one function only
  assert.equal(views.match(/screen\.getDisplay/g)?.length, 1)
})

test('a packaged app drops Chromium\'s DevTools switches before anything else runs', () => {
  const main = readFileSync(path.join(src, 'main.js'), 'utf8')
  const drop = main.indexOf('for (const s of droppedSwitches) app.commandLine.removeSwitch(s)')
  assert.ok(drop > 0)
  assert.ok(drop < main.indexOf('client.registerSchemes()') && drop < main.indexOf('app.whenReady()'))
  assert.match(main, /const droppedSwitches = app\.isPackaged \? DRIVING_SWITCHES\.filter/)
  for (const s of ['remote-debugging-port', 'remote-debugging-pipe', 'ssl-key-log-file', 'ignore-certificate-errors', 'ignore-certificate-errors-spki-list', 'proxy-server', 'host-resolver-rules', 'log-net-log']) assert.ok(DRIVING_SWITCHES.includes(s), s)
  assert.match(main, /delete process\.env\[v\]/)
})
