// The feed a package looks at (1.0.0): electron-builder writes electron-builder.yml's publish url into each package's
// resources/app-update.yml, and the app reads it there (src/updateSession.js, builtInFeed). package.mjs checks, after
// each build, that every unpacked app it made names the staged config's publish url, and that url is the one the app
// itself is built for (a release: src/updateSession.js's FEED_URL, https://slandr.dev/desktop; a test build:
// TEST_FEED), so a release run proves its packages look at that address, and stops otherwise (fix round 1, N-2). A
// self-builder with a feed of their own changes both, electron-builder.yml's url and FEED_URL. Plain functions, so a
// unit test runs them (test/packagedFeed.test.mjs).
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { feedIn } from '../src/updateSession.js'

/** Where a test build looks for updates (package.mjs --variant test; scripts/hand-check.mjs serves it). */
export const TEST_FEED = 'http://127.0.0.1:8095'

/** electron-builder.yml's real publish url line, which the test variant rewrites to TEST_FEED. */
export const FEED_LINE = /^( {2}url: )https:\/\/slandr\.dev\/desktop$/m

/** The url under electron-builder.yml's publish:, or null. */
export function publishUrl(config) {
  const block = String(config ?? '').match(/^publish:[^\n]*\n((?:[ \t]+[^\n]*(?:\n|$))+)/m)?.[1]
  return block?.match(/^[ \t]+url:\s*['"]?([^'"\s]+)/m)?.[1] ?? null
}

/** The unpacked apps electron-builder left in `out` for a platform (--linux or --win): linux-unpacked, win-unpacked… */
export function unpackedApps(out, platform, list = (dir) => readdirSync(dir, { withFileTypes: true })) {
  const os = platform === '--win' ? 'win' : 'linux'
  let entries
  try { entries = list(out) } catch { return [] }
  return entries.filter((e) => e.isDirectory() && new RegExp(`^${os}(-[a-z0-9]+)?-unpacked$`).test(e.name)).map((e) => path.join(out, e.name)).sort()
}

/**
 * Whether every unpacked app in `out` names `expected` in its resources/app-update.yml: { ok, checked: [{ file, url }],
 * problems: [words] }. None found, a file missing or unreadable, or another url, is a problem; so is an `expected`
 * other than `required` (the address the build is for: FEED_URL, or TEST_FEED for a test build) when that's given.
 */
export function checkPackagedFeed({ out, platform, expected, required, list, read = readFileSync }) {
  const problems = []
  const checked = []
  if (!expected) problems.push('the staged electron-builder.yml has no publish url')
  else if (required && expected !== required) problems.push(`the staged electron-builder.yml's publish url is ${expected}, not ${required}, the address this build is for (src/updateSession.js's FEED_URL; a test build's ${TEST_FEED})`)
  const apps = unpackedApps(out, platform, list)
  if (!apps.length) problems.push(`no unpacked app (${platform === '--win' ? 'win' : 'linux'}-unpacked) in ${out}`)
  for (const dir of apps) {
    const file = path.join(dir, 'resources', 'app-update.yml')
    let text
    try { text = read(file, 'utf8') } catch { problems.push(`${file} isn't there`); continue }
    const url = feedIn(text)
    checked.push({ file, url })
    if (url !== expected) problems.push(`${file} names ${url ?? 'no feed'}, not ${expected}`)
  }
  return { ok: problems.length === 0, checked, problems }
}
