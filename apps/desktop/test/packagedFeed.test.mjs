// The feed address (1.0.0, scripts/packaged-feed.mjs): electron-builder.yml's publish url, the app's FEED_URL and the
// line package.mjs --variant test rewrites all name https://slandr.dev/desktop, and package.mjs's check after
// electron-builder refuses a package whose resources/app-update.yml names anything but the staged config's publish url,
// and a publish url other than FEED_URL (a test build's TEST_FEED).
// Plain Node:
//   node --test apps/desktop/test/packagedFeed.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEED_LINE, TEST_FEED, checkPackagedFeed, publishUrl, unpackedApps } from '../scripts/packaged-feed.mjs'
import { FEED_URL, builtInFeed } from '../src/updateSession.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const config = readFileSync(path.join(here, '../electron-builder.yml'), 'utf8')
const scratch = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-packaged-feed-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// An unpacked app as electron-builder leaves it, with its app-update.yml (electron-builder's own shape)
function unpacked(out, dir, url) {
  mkdirSync(path.join(out, dir, 'resources'), { recursive: true })
  if (url !== undefined) writeFileSync(path.join(out, dir, 'resources', 'app-update.yml'), `provider: generic\nurl: ${url}\nupdaterCacheDirName: slandr-updater\n`)
}
const fresh = (name) => { const d = path.join(scratch, name); mkdirSync(d); return d }

test('the four places name https://slandr.dev/desktop', () => {
  assert.equal(FEED_URL, 'https://slandr.dev/desktop')
  assert.equal(publishUrl(config), 'https://slandr.dev/desktop')
  assert.equal(config.match(FEED_LINE)?.[0], '  url: https://slandr.dev/desktop')
  // upload.mjs reads the feed's address from the same publish line (--feed's record and --check --feed's default
  // --web; a folder over SSH names its own --web)
  assert.equal(config.match(/^publish:[\s\S]*?^\s+url:\s*(\S+)/m)?.[1], FEED_URL)
  assert.doesNotMatch(config, /slandr\.app\/desktop\s*$/m)
})

test('the test variant\'s rewrite takes, and names the test feed (8095, apart from the old app\'s 8092)', () => {
  const test = config.replace(FEED_LINE, `$1${TEST_FEED}`)
  assert.notEqual(test, config)
  assert.equal(publishUrl(test), 'http://127.0.0.1:8095')
  // package.mjs uses the line and the address from packaged-feed.mjs, and stops when a replacement doesn't take
  const pkg = readFileSync(path.join(here, '../scripts/package.mjs'), 'utf8')
  assert.match(pkg, /\[FEED_LINE, `\$1\$\{TEST_FEED\}`, 'the update feed \(publish url\)'\]/)
  assert.match(pkg, /const feed = checkPackagedFeed\(\{ out, platform, expected: publishUrl\(config\), required: variant === 'test' \? TEST_FEED : FEED_URL \}\)\nif \(!feed\.ok\) \{\n[^\n]*\n {2}process\.exit\(1\)\n\}/)
  // the check runs after electron-builder, on what it wrote
  assert.ok(pkg.indexOf("run(builder, [platform, '--config'") < pkg.indexOf('const feed = checkPackagedFeed('))
})

test('publishUrl reads the url under publish: only', () => {
  assert.equal(publishUrl('appId: x\nlinux:\n  url: https://wrong.example\npublish:\n  provider: generic\n  url: https://chat.example.org/desktop\nnsis:\n  oneClick: false\n'), 'https://chat.example.org/desktop')
  assert.equal(publishUrl("publish:\n  provider: generic\n  url: 'https://slandr.dev/desktop'\n"), 'https://slandr.dev/desktop')
  assert.equal(publishUrl('publish:\n  provider: github\nlinux:\n  url: https://x.example\n'), null)
  assert.equal(publishUrl('appId: x\n'), null)
})

test('a package naming the staged publish url passes', () => {
  const out = fresh('good')
  unpacked(out, 'linux-unpacked', FEED_URL)
  const r = checkPackagedFeed({ out, platform: '--linux', expected: FEED_URL })
  assert.deepEqual(r, { ok: true, checked: [{ file: path.join(out, 'linux-unpacked/resources/app-update.yml'), url: FEED_URL }], problems: [] })
  // and the app, given that folder as its resources, reads the same address
  assert.equal(builtInFeed(path.join(out, 'linux-unpacked/resources')), FEED_URL)
  const win = fresh('win')
  unpacked(win, 'win-unpacked', TEST_FEED)
  assert.equal(checkPackagedFeed({ out: win, platform: '--win', expected: TEST_FEED }).ok, true)
})

test('a package naming another feed, none, or no app-update.yml at all, stops the build', () => {
  const old = fresh('old')
  unpacked(old, 'linux-unpacked', 'https://slandr.app/desktop')
  const r = checkPackagedFeed({ out: old, platform: '--linux', expected: FEED_URL })
  assert.equal(r.ok, false)
  assert.match(r.problems[0], /linux-unpacked\/resources\/app-update\.yml names https:\/\/slandr\.app\/desktop, not https:\/\/slandr\.dev\/desktop/)
  // a test build that kept the real address is refused just the same
  const real = fresh('real-in-test')
  unpacked(real, 'linux-unpacked', FEED_URL)
  assert.equal(checkPackagedFeed({ out: real, platform: '--linux', expected: TEST_FEED }).ok, false)
  const missing = fresh('missing')
  unpacked(missing, 'linux-unpacked')
  assert.match(checkPackagedFeed({ out: missing, platform: '--linux', expected: FEED_URL }).problems[0], /app-update\.yml isn't there/)
  const garbled = fresh('garbled')
  unpacked(garbled, 'linux-unpacked', 'slandr.dev/desktop')
  assert.match(checkPackagedFeed({ out: garbled, platform: '--linux', expected: FEED_URL }).problems[0], /names no feed/)
  const none = fresh('none')
  assert.match(checkPackagedFeed({ out: none, platform: '--linux', expected: FEED_URL }).problems[0], /no unpacked app \(linux-unpacked\)/)
  assert.equal(checkPackagedFeed({ out: path.join(scratch, 'nowhere'), platform: '--linux', expected: FEED_URL }).ok, false)
  assert.match(checkPackagedFeed({ out: old, platform: '--linux', expected: null }).problems[0], /no publish url/)
})

test('a release build whose electron-builder.yml names another address stops, even when its packages agree with it (fix round 1, N-2)', () => {
  const other = fresh('other-feed')
  unpacked(other, 'linux-unpacked', 'https://chat.example.org/desktop')
  // the packages match the staged config, but the config isn't the address the app is built for
  assert.equal(checkPackagedFeed({ out: other, platform: '--linux', expected: 'https://chat.example.org/desktop' }).ok, true)
  const r = checkPackagedFeed({ out: other, platform: '--linux', expected: 'https://chat.example.org/desktop', required: FEED_URL })
  assert.equal(r.ok, false)
  assert.match(r.problems[0], /the staged electron-builder\.yml's publish url is https:\/\/chat\.example\.org\/desktop, not https:\/\/slandr\.dev\/desktop, the address this build is for/)
  // a test build that kept the real address in its config is refused before its packages are read
  const kept = fresh('kept-real')
  unpacked(kept, 'linux-unpacked', FEED_URL)
  assert.equal(checkPackagedFeed({ out: kept, platform: '--linux', expected: FEED_URL, required: TEST_FEED }).ok, false)
  // and the address each build is for passes
  const good = fresh('required-good')
  unpacked(good, 'linux-unpacked', FEED_URL)
  assert.equal(checkPackagedFeed({ out: good, platform: '--linux', expected: FEED_URL, required: FEED_URL }).ok, true)
  const testGood = fresh('required-test')
  unpacked(testGood, 'win-unpacked', TEST_FEED)
  assert.equal(checkPackagedFeed({ out: testGood, platform: '--win', expected: TEST_FEED, required: TEST_FEED }).ok, true)
})

test('every unpacked app of the platform is checked, and only those', () => {
  const out = fresh('arches')
  unpacked(out, 'linux-unpacked', FEED_URL)
  unpacked(out, 'linux-arm64-unpacked', 'https://slandr.app/desktop')
  unpacked(out, 'win-unpacked', 'https://slandr.app/desktop')
  mkdirSync(path.join(out, 'linux-unpacked-old'))
  assert.deepEqual(unpackedApps(out, '--linux').map((d) => path.basename(d)), ['linux-arm64-unpacked', 'linux-unpacked'])
  const r = checkPackagedFeed({ out, platform: '--linux', expected: FEED_URL })
  assert.equal(r.ok, false)
  assert.equal(r.checked.length, 2)
  assert.match(r.problems.join('\n'), /linux-arm64-unpacked/)
  assert.doesNotMatch(r.problems.join('\n'), /win-unpacked/)
})
