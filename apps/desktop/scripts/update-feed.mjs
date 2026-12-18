// The update files of slandr.dev's feed (1.0.0): electron-builder's latest.yml and latest-linux.yml with each package's
// location made absolute, on the release that holds the packages (https://github.com/<repository>/releases/download/
// v<version>/), and nothing else changed. upload.mjs --feed writes them and --check --feed reads them; plain functions
// here, so a unit test runs them (test/updateFeed.test.mjs). The app resolves each `url:` with new URL(url, feed), so an
// absolute one is taken as it is; the signature covers it, and electron-updater checks every package's sha512.
import { isDeepStrictEqual } from 'node:util'

/** A release's download address on GitHub: its repository (owner/name) and version. */
export const GITHUB_RELEASE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/releases\/download\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\/$/
/** A repository as `gh repo view --json nameWithOwner` says it. */
export const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/
/** A package's name: plain, in one folder (electron-builder.yml's artifactName). */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Where the update files say the packages are: `at` (--packages-at) when given, else the release v<version> of
 * `repository`. Returns { base, repository }: `repository` is the GitHub repository whose release is checked, or null
 * for an address that isn't a GitHub release (its packages are then checked over HTTP). Throws on anything else.
 */
export function packagesBase({ at = null, repository = null, version, test = false }) {
  if (at == null) {
    if (!REPOSITORY.test(repository ?? '')) throw new Error(`${JSON.stringify(repository ?? null).slice(0, 120)} isn't a GitHub repository (owner/name)`)
    return { base: `https://github.com/${repository}/releases/download/v${version}/`, repository }
  }
  let url
  try { url = new URL(at) } catch { throw new Error(`--packages-at ${at}: not an address`) }
  if (url.href !== at) throw new Error(`--packages-at ${at}: write it as ${url.href}`)
  if (url.username || url.password || url.search || url.hash) throw new Error(`--packages-at ${at}: no user, query or fragment`)
  if (url.protocol !== 'https:' && !(test && url.protocol === 'http:')) throw new Error(`--packages-at ${at}: https only${test ? '' : ' (plain http is for a test build)'}`)
  if (!url.pathname.endsWith(`/v${version}/`)) throw new Error(`--packages-at ${at}: it ends in /v${version}/, the release's own folder (the app finds Windows' older .blockmap by putting the older version in its place)`)
  const m = GITHUB_RELEASE.exec(at)
  return { base: at, repository: m ? `${m[1]}/${m[2]}` : null }
}

/**
 * An update file as the app reads it, with electron-updater's own parser: its info and the packages it resolves to
 * against `feed` (a URL ending in /). Throws on what it can't check: not UTF-8, not an update file, no version, a web
 * installer's package list, no packages.
 */
export function readUpdateFile(name, bytes, feed, { parseUpdateInfo, resolveFiles }) {
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error(`${name} isn't valid UTF-8 (the app reads it as text, so its signature wouldn't match)`)
  let info
  try { info = parseUpdateInfo(text, name, feed.href) } catch (error) { throw new Error(`${name} isn't an update file the app can read (${String(error.message).split('\n')[0].slice(0, 200)})`, { cause: error }) }
  if (!info || typeof info !== 'object' || typeof info.version !== 'string') throw new Error(`${name} has no version`)
  if (info.packages != null) throw new Error(`${name} has a packages list (a web installer's), which a Slandr release doesn't make`)
  let resolved
  try { resolved = resolveFiles(info, feed) } catch (error) { throw new Error(`${name}: ${String(error.message).split('\n')[0].slice(0, 200)}`, { cause: error }) }
  if (!resolved.length) throw new Error(`${name} lists no packages`)
  return { text, info, resolved }
}

const releasedOf = (info) => (info.releaseDate instanceof Date ? info.releaseDate.toISOString() : typeof info.releaseDate === 'string' ? info.releaseDate : null)
const sizeOf = (file) => (typeof file.size === 'string' && /^\d+$/.test(file.size) ? Number(file.size) : file.size)
const hashed = (file) => typeof file.sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512) && Number.isSafeInteger(sizeOf(file)) && sizeOf(file) >= 0
// Everything the app reads but where the packages are: the parse, less files[].url and path
function withoutLocations(info) {
  const copy = JSON.parse(JSON.stringify(info))
  delete copy.path
  if (Array.isArray(copy.files)) for (const f of copy.files) if (f && typeof f === 'object') delete f.url
  return copy
}

/**
 * The update file for the feed: each package entry's `url:` line under the top-level `files:` list, and the top-level
 * `path:` line, made absolute on `base`; every other byte as it was. Checked after, with the app's parser: every field
 * but files[].url and path equal before and after, and each package resolving against `feed` to exactly `base` + its
 * name, with its sha512 and size. A file not in the form electron-builder writes (a flow-syntax list, CRLF, a quoted
 * key) fails that check, and is refused rather than rewritten some other way. Returns { bytes, lines: [changed line
 * numbers], packages: [{ name, url, sha512, size }] }.
 */
export function rewriteForFeed({ name, bytes, base, feed, reads }) {
  const before = readUpdateFile(name, bytes, feed, reads)
  const names = new Set(before.resolved.map(({ info }) => String(info.url)))
  for (const n of names) if (!PLAIN.test(n)) throw new Error(`${name} names ${JSON.stringify(n).slice(0, 120)}, which isn't a plain package name: only a file electron-builder wrote goes on the feed`)
  const lines = before.text.split('\n')
  const changed = []
  let top = null
  for (const [i, line] of lines.entries()) {
    // (a top-level key: a line at the first column that isn't a comment, a list item or the end of a document)
    if (/^[^\s#-]/.test(line)) top = /^([A-Za-z]+):(.*)$/.exec(line)
    const item = /^( {2}- url: )(\S+)$/.exec(line)
    if (item && top?.[1] === 'files' && top[2] === '' && names.has(item[2])) { lines[i] = `${item[1]}${base}${item[2]}`; changed.push(i + 1); continue }
    const at = /^(path: )(\S+)$/.exec(line)
    if (at && names.has(at[2])) { lines[i] = `${at[1]}${base}${at[2]}`; changed.push(i + 1) }
  }
  const out = Buffer.from(lines.join('\n'), 'utf8')
  const after = readUpdateFile(name, out, feed, reads)
  const form = `${name} isn't in the form electron-builder writes (each package a "  - url:" line under "files:", and "path:"), so its package locations can't be changed alone`
  if (!isDeepStrictEqual(withoutLocations(before.info), withoutLocations(after.info))) throw new Error(`${form}: something besides them would change`)
  if (after.resolved.length !== before.resolved.length) throw new Error(`${form}: its packages would change`)
  const packages = after.resolved.map(({ url, info }, i) => {
    const plain = String(before.resolved[i].info.url)
    if (url.href !== `${base}${plain}` || String(info.url) !== url.href) throw new Error(`${form}: ${plain} would be fetched from ${url.href.slice(0, 200)}`)
    if (!hashed(info) || info.sha512 !== before.resolved[i].info.sha512 || sizeOf(info) !== sizeOf(before.resolved[i].info)) throw new Error(`${form}: ${plain}'s sha512 or size would change`)
    return { name: plain, url: url.href, sha512: info.sha512, size: sizeOf(info) }
  })
  if (before.info.path != null && after.info.path !== `${base}${before.info.path}`) throw new Error(`${form}: its path would be ${String(after.info.path).slice(0, 200)}`)
  return { bytes: out, lines: changed, packages }
}

/**
 * A feed's update file as the app reads it (--check --feed): every package at an absolute address in one release
 * folder ending in /v<version>/ (https; http for a test build), a plain name, its sha512 and size; path one of them.
 * Returns { version, releaseDate, base, packages: [{ name, url, sha512, size }] }.
 */
export function feedPackagesIn(name, bytes, feed, reads, { test = false } = {}) {
  const { info, resolved } = readUpdateFile(name, bytes, feed, reads)
  const packages = resolved.map(({ url, info: file }) => {
    const said = String(file.url)
    const where = url.href.slice(0, url.href.lastIndexOf('/') + 1)
    const fileName = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1))
    if (said !== url.href || (url.protocol !== 'https:' && !(test && url.protocol === 'http:')) || url.search || url.hash || url.username || url.password || !PLAIN.test(fileName) || !where.endsWith(`/v${info.version}/`)) {
      throw new Error(`${name} names ${JSON.stringify(said).slice(0, 160)}, which isn't a package on a release (an absolute https address ending in /v${info.version}/<name>)`)
    }
    if (!hashed(file)) throw new Error(`${name}: ${fileName} has no sha512 or size`)
    return { name: fileName, url: url.href, base: where, sha512: file.sha512, size: sizeOf(file) }
  })
  const bases = [...new Set(packages.map((p) => p.base))]
  if (bases.length !== 1) throw new Error(`${name} names packages in ${bases.length} places (${bases.join(', ').slice(0, 300)}): a release's are in one`)
  if (info.path != null && !packages.some((p) => p.url === String(info.path))) throw new Error(`${name}'s path (${String(info.path).slice(0, 160)}) isn't one of its files`)
  return { version: info.version, releaseDate: releasedOf(info), base: bases[0], packages: packages.map(({ base: _base, ...p }) => p) }
}
