// Where the app looks for updates and what goes with the checks (updateSession.js): from 1.0.0 the built-in feed is
// slandr.dev/desktop, the one electron-builder.yml publishes to; a packaged app's own app-update.yml still names its
// feed; SLANDR_UPDATE_URL replaces it; and no session goes with any update request (the sign-in pieces of 0.9.21 are
// gone, and updater.js sets no request headers). Plain Node:
//   node --test apps/desktop/test/updateSession.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as session from '../src/updateSession.js'

const { FEED_URL, builtInFeed, feedIn, feedUrl, hostOf } = session
const here = path.dirname(fileURLToPath(import.meta.url))
const code = (file) => readFileSync(path.join(here, '../src', file), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')

test('the built-in feed is slandr.dev/desktop, electron-builder.yml\'s publish url', () => {
  assert.equal(FEED_URL, 'https://slandr.dev/desktop')
  const yml = readFileSync(path.join(here, '../electron-builder.yml'), 'utf8')
  const publish = yml.slice(yml.indexOf('\npublish:'))
  assert.equal(publish.match(/\n\s+url:\s*(\S+)/)?.[1], FEED_URL)
})

test('a packaged app\'s own app-update.yml names its feed; without one, FEED_URL', () => {
  const yml = (text) => () => text
  assert.equal(builtInFeed('/res', yml('provider: generic\nurl: https://chat.example.org/desktop\nupdaterCacheDirName: slandr-updater\n')), 'https://chat.example.org/desktop')
  assert.equal(builtInFeed('/res', yml("provider: generic\nurl: 'https://slandr.dev/desktop'\n")), FEED_URL)
  assert.equal(builtInFeed('/res', yml('provider: generic\nurl: http://127.0.0.1:8095\n')), 'http://127.0.0.1:8095')
  assert.equal(builtInFeed('/res', yml('provider: github\nowner: x\n')), FEED_URL)
  assert.equal(builtInFeed('/res', () => { throw new Error('ENOENT') }), FEED_URL)
  assert.equal(builtInFeed(undefined), FEED_URL)
  assert.equal(feedIn('url: ftp://x.example/desktop\n'), null)
  assert.equal(feedIn(null), null)
})

test('SLANDR_UPDATE_URL replaces the feed; unset or empty, the built-in one', () => {
  assert.equal(feedUrl({}, FEED_URL), FEED_URL)
  assert.equal(feedUrl({ SLANDR_UPDATE_URL: '' }, FEED_URL), FEED_URL)
  assert.equal(feedUrl({ SLANDR_UPDATE_URL: 'https://slandr.dev/desktop-test' }, FEED_URL), 'https://slandr.dev/desktop-test')
})

test('the feed\'s host, for This computer', () => {
  assert.equal(hostOf(FEED_URL), 'slandr.dev')
  assert.equal(hostOf('http://127.0.0.1:8095'), '127.0.0.1:8095')
  assert.equal(hostOf('not a url'), null)
})

test('no session goes with the update checks: the sign-in pieces are gone and nothing sets a Cookie', () => {
  for (const name of ['sendsSession', 'cookieHeader', 'signInNeeded', 'signInHost']) assert.equal(name in session, false, `${name} is gone`)
  const updater = code('updater.js')
  assert.doesNotMatch(updater, /requestHeaders\s*=/, 'updater.js sets no request headers')
  assert.doesNotMatch(updater, /cookie/i)
  assert.doesNotMatch(updater, /\bsession\b/, 'updater.js reads no Electron session')
  assert.doesNotMatch(updater, /signIn/)
  for (const file of ['updateSession.js', 'updateProvider.js']) assert.doesNotMatch(code(file), /cookie|requestHeaders\s*=/i, file)
})
