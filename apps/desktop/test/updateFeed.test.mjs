// slandr.dev's feed (1.0.0): scripts/update-feed.mjs makes electron-builder's update files name the packages on the
// release, changing nothing else, and reads them back as the app does. With electron-updater's own parser (the app's).
//   node --test apps/desktop/test/updateFeed.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { feedPackagesIn, packagesBase, rewriteForFeed } from '../scripts/update-feed.mjs'

const fromApp = createRequire(new URL('../package.json', import.meta.url))
const reads = (({ parseUpdateInfo, resolveFiles }) => ({ parseUpdateInfo, resolveFiles }))(fromApp('electron-updater/out/providers/Provider.js'))
const FEED = new URL('https://slandr.dev/desktop/')
const BASE = 'https://github.com/slandrhq/slandr/releases/download/v0.9.7/'

// electron-builder's own, as 0.9.7's release run wrote them (apps/dist)
const LINUX = `version: 0.9.7
files:
  - url: slandr-0.9.7-x86_64.AppImage
    sha512: hWQKPvQ1ZR//kaC6653NIdVWZzMYBxXWfNkAHk97yRBKBz9hfLlx01LV0lj7kh8nmDNC4Vs4r812JOFs++ofuw==
    size: 128864461
    blockMapSize: 135393
  - url: slandr-0.9.7-linux-amd64.deb
    sha512: 6S2WJxN6Ue5m09gduJP0c4tOxea7kEE+MG/y6ddXk9sg1+E3l46SzGBihX2pumtLWUEffo+/8YFb0dZAJOWadw==
    size: 102775676
path: slandr-0.9.7-x86_64.AppImage
sha512: hWQKPvQ1ZR//kaC6653NIdVWZzMYBxXWfNkAHk97yRBKBz9hfLlx01LV0lj7kh8nmDNC4Vs4r812JOFs++ofuw==
releaseDate: '2026-10-07T01:05:33.217Z'
`
const WINDOWS = `version: 0.9.7
files:
  - url: slandr-0.9.7-setup.exe
    sha512: 36PvxHs1yQuue+z5dy0b2FPD/yQUNdDQP/Cvmy6HGCFtNdalWk9WdEKRienpQdzXpHY8PaHmCPwi8e5KFMXtlQ==
    size: 114413657
path: slandr-0.9.7-setup.exe
sha512: 36PvxHs1yQuue+z5dy0b2FPD/yQUNdDQP/Cvmy6HGCFtNdalWk9WdEKRienpQdzXpHY8PaHmCPwi8e5KFMXtlQ==
releaseDate: '2026-10-07T01:04:07.669Z'
`
const rewrite = (text, name = 'latest-linux.yml', base = BASE) => rewriteForFeed({ name, bytes: Buffer.from(text), base, feed: FEED, reads })
const parsed = (text, name = 'latest-linux.yml') => reads.parseUpdateInfo(text, name, FEED.href)
const withoutLocations = (info) => { const c = JSON.parse(JSON.stringify(info)); delete c.path; for (const f of c.files) delete f.url; return c }

test('where the packages are: this repository\'s release by default; --packages-at ends in /v<version>/, https (http for a test build)', () => {
  assert.deepEqual(packagesBase({ repository: 'slandrhq/slandr', version: '1.0.0' }), { base: 'https://github.com/slandrhq/slandr/releases/download/v1.0.0/', repository: 'slandrhq/slandr' })
  assert.throws(() => packagesBase({ repository: 'not a repo', version: '1.0.0' }), /isn't a GitHub repository/)
  assert.throws(() => packagesBase({ repository: null, version: '1.0.0' }), /isn't a GitHub repository/)
  assert.deepEqual(packagesBase({ at: 'https://github.com/someone/fork/releases/download/v1.0.0/', version: '1.0.0' }), { base: 'https://github.com/someone/fork/releases/download/v1.0.0/', repository: 'someone/fork' })
  assert.deepEqual(packagesBase({ at: 'https://downloads.example.org/slandr/v1.0.0/', version: '1.0.0' }), { base: 'https://downloads.example.org/slandr/v1.0.0/', repository: null })
  assert.throws(() => packagesBase({ at: 'http://127.0.0.1:8096/o/r/releases/download/v1.0.0/', version: '1.0.0' }), /https only \(plain http is for a test build\)/)
  assert.equal(packagesBase({ at: 'http://127.0.0.1:8096/o/r/releases/download/v1.0.0/', version: '1.0.0', test: true }).repository, null)
  assert.throws(() => packagesBase({ at: 'https://github.com/slandrhq/slandr/releases/download/v1.0.0', version: '1.0.0' }), /ends in \/v1\.0\.0\//)
  assert.throws(() => packagesBase({ at: 'https://github.com/slandrhq/slandr/releases/download/v0.10.2/', version: '1.0.0' }), /ends in \/v1\.0\.0\//)
  assert.throws(() => packagesBase({ at: 'https://github.com/slandrhq/slandr/releases/download/v1.0.0/?x=1', version: '1.0.0' }), /no user, query or fragment/)
  assert.throws(() => packagesBase({ at: 'https://GitHub.com/slandrhq/slandr/releases/download/v1.0.0/', version: '1.0.0' }), /write it as https:\/\/github\.com/)
  assert.throws(() => packagesBase({ at: 'ftp://example.org/v1.0.0/', version: '1.0.0', test: true }), /https only/)
})

test('electron-builder\'s own files: only the url: lines and path: change, every other byte and field the same, and each package resolves to the release', () => {
  for (const [name, text] of [['latest-linux.yml', LINUX], ['latest.yml', WINDOWS]]) {
    const out = rewrite(text, name)
    const before = text.split('\n'), after = out.bytes.toString('utf8').split('\n')
    assert.equal(after.length, before.length)
    const differ = before.map((l, i) => (l === after[i] ? null : i + 1)).filter(Boolean)
    assert.deepEqual(differ, out.lines)
    assert.equal(out.lines.length, name === 'latest.yml' ? 2 : 3)
    for (const n of out.lines) assert.equal(after[n - 1], before[n - 1].replace(/^( {2}- url: |path: )/, `$1${BASE}`))
    assert.ok(isDeepStrictEqual(withoutLocations(parsed(text, name)), withoutLocations(parsed(out.bytes.toString('utf8'), name))))
    const resolved = reads.resolveFiles(parsed(out.bytes.toString('utf8'), name), FEED)
    assert.deepEqual(resolved.map((r) => r.url.href), parsed(text, name).files.map((f) => `${BASE}${f.url}`))
    assert.deepEqual(out.packages.map((p) => p.url), resolved.map((r) => r.url.href))
    // read back as --check reads the feed
    const back = feedPackagesIn(name, out.bytes, FEED, reads)
    assert.equal(back.base, BASE)
    assert.equal(back.version, '0.9.7')
    assert.deepEqual(back.packages, out.packages)
  }
})

test('a releaseNotes block hiding url: and path: lines: only the real entries change, the notes byte for byte', () => {
  const notes = 'releaseNotes: |\n  - url: slandr-0.9.7-x86_64.AppImage\n    sha512: forged\n  path: slandr-0.9.7-x86_64.AppImage\n  files:\n  - url: slandr-0.9.7-linux-amd64.deb\n'
  const text = LINUX.replace('releaseDate:', `${notes}releaseDate:`)
  const out = rewrite(text)
  const after = out.bytes.toString('utf8')
  assert.ok(after.includes(notes), 'the notes as they were')
  assert.equal(out.lines.length, 3)
  assert.equal(parsed(after).releaseNotes, parsed(text).releaseNotes)
  assert.ok(isDeepStrictEqual(withoutLocations(parsed(text)), withoutLocations(parsed(after))))
  // notes ahead of the list (a top-level key then files: again would be a duplicate the parser refuses)
  const first = LINUX.replace('files:', `${notes}files:`)
  assert.ok(rewrite(first).bytes.toString('utf8').includes(notes))
})

test('a file not in electron-builder\'s form is refused, never rewritten some other way', () => {
  const exe = 'slandr-0.9.7-x86_64.AppImage'
  // a flow-syntax files list (what Codex's example used): nothing under "files:" to change, so its package stays plain
  const flow = `version: 0.9.7\nfiles: [{url: ${exe}, sha512: ${/sha512: (\S+)/.exec(LINUX)[1]}, size: 128864461}]\npath: ${exe}\nreleaseDate: '2026-10-07T01:05:33.217Z'\n`
  assert.throws(() => rewrite(flow), /isn't in the form electron-builder writes .*: (something besides them would change|slandr-0\.9\.7-x86_64\.AppImage would be fetched from https:\/\/slandr\.dev\/desktop\/)/)
  // CRLF line ends, a quoted key, a url: in a flow scalar spanning lines
  assert.throws(() => rewrite(LINUX.replace(/\n/g, '\r\n')), /isn't in the form electron-builder writes/)
  assert.throws(() => rewrite(LINUX.replace('files:', '"files":')), /isn't in the form electron-builder writes/)
  // a package that isn't a plain name
  assert.throws(() => rewrite(LINUX.replace('url: slandr-0.9.7-linux-amd64.deb', 'url: ../slandr-0.9.7-linux-amd64.deb')), /isn't a plain package name/)
  assert.throws(() => rewrite(LINUX.replace('url: slandr-0.9.7-linux-amd64.deb', 'url: https://elsewhere.example/slandr-0.9.7-linux-amd64.deb')), /isn't a plain package name/)
  // a web installer's list, as before
  assert.throws(() => rewrite(`${WINDOWS}packages:\n  x64:\n    path: other.7z\n    sha512: x\n`, 'latest.yml'), /has a packages list/)
})

test('the feed read back: packages on one release, absolute, https (http for a test build); a folder\'s plain names refused', () => {
  const out = rewrite(LINUX).bytes
  assert.throws(() => feedPackagesIn('latest-linux.yml', Buffer.from(LINUX), FEED, reads), /names "slandr-0\.9\.7-x86_64\.AppImage", which isn't a package on a release/)
  const http = rewrite(LINUX, 'latest-linux.yml', 'http://127.0.0.1:8096/o/r/releases/download/v0.9.7/').bytes
  assert.throws(() => feedPackagesIn('latest-linux.yml', http, FEED, reads), /isn't a package on a release/)
  assert.equal(feedPackagesIn('latest-linux.yml', http, FEED, reads, { test: true }).base, 'http://127.0.0.1:8096/o/r/releases/download/v0.9.7/')
  const split = Buffer.from(out.toString('utf8').replace(`${BASE}slandr-0.9.7-linux-amd64.deb`, 'https://github.com/other/repo/releases/download/v0.9.7/slandr-0.9.7-linux-amd64.deb'))
  assert.throws(() => feedPackagesIn('latest-linux.yml', split, FEED, reads), /names packages in 2 places/)
  const otherVersion = Buffer.from(out.toString('utf8').replaceAll('/download/v0.9.7/', '/download/v0.9.6/'))
  assert.throws(() => feedPackagesIn('latest-linux.yml', otherVersion, FEED, reads), /ending in \/v0\.9\.7\/<name>/)
  const path = Buffer.from(out.toString('utf8').replace(/^path: .*$/m, `path: ${BASE}slandr-0.9.7-other.AppImage`))
  assert.throws(() => feedPackagesIn('latest-linux.yml', path, FEED, reads), /'s path .* isn't one of its files/)
})
