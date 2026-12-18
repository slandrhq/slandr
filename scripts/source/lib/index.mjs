// The folder of source archives as a reader meets it: index.json (for programs), index.html (a plain page, no
// scripts) and SHA256SUMS, made from the archives themselves and ledger.json beside them. The ledger is written by
// hand; this reads it and never adds to it.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { readTar } from './tar.mjs'

export const ARCHIVE = /^slandr-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-source\.tar\.gz$/
/** Any other archive a ledger entry names for its version (a plugin compiled into that version's client) */
const OTHER = /^slandr-[0-9A-Za-z.-]+\.tar\.gz$/

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const semver = (v) => v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x))
export const byVersion = (a, b) => {
  const x = semver(a), y = semver(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? -1) < (y[i] ?? -1) ? -1 : 1
  return 0
}

/** SOURCE-INFO.txt's "Key: value" lines, read from the archive's first member */
export function archiveInfo(buf) {
  const first = readTar(buf)[0]
  if (!first || !first.path.endsWith('/SOURCE-INFO.txt')) return null
  const info = {}
  for (const line of first.buf.toString('utf8').split('\n').slice(2)) {
    const m = /^([A-Za-z][A-Za-z ]+): (.+)$/.exec(line)
    if (!m) break
    info[m[1].toLowerCase().replace(/ (\w)/g, (_, c) => c.toUpperCase())] = m[2]
  }
  return info
}

function writeAtomic(file, buf) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  fs.writeFileSync(tmp, buf, { flag: 'wx' })
  fs.renameSync(tmp, file)
}

/** What the ledger keeps for its keeper alone: where each fact came from, and when the build artifacts expire */
const PRIVATE = new Set(['sources', 'artifactsExpire'])
export const publicFacts = (v) => (Array.isArray(v) ? v.map(publicFacts) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !PRIVATE.has(k)).map(([k, x]) => [k, publicFacts(x)])) : v)

const say = (v) => (v === undefined || v === null || v === '' ? 'unknown' : v)
const span = (r) => (r ? `${say(r.from)} to ${r.to === null ? 'now' : say(r.to)}` : null)

/** The ledger's words for one version, in a sentence or two; nothing where the ledger has nothing */
function distributedText(d) {
  if (!d) return 'Not in the ledger: where this version went is unknown.'
  const out = []
  if (d.browser) out.push(`The web client on ${esc(d.browser.where ?? 'slandr.app')}: ${esc(span(d.browser))}.`)
  if (d.desktop) out.push(`Desktop packages (${esc((d.desktop.packages ?? []).join(', ') || 'unknown')}) at ${esc(d.desktop.where ?? 'slandr.app/desktop')}: ${esc(span(d.desktop))}, ${esc(say(d.desktop.access))}.`)
  else if (d.desktop === null) out.push('No desktop packages were handed out for this version.')
  if (d.uploaded) out.push(`Put here with its desktop packages on ${esc(d.uploaded)} (upload.mjs).`)
  for (const n of d.notes ?? []) out.push(esc(n))
  return out.join(' ')
}

const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

const ABOUT = 'The source of every Slandr version handed out: one archive per version, built from its tag. Each version says where it went, as far as is known.'

/**
 * One version's entry in index.json, from its archive's bytes: `side` is its .sha256 file's text (or null), and
 * `distributed` the ledger's public facts for it (or null). `dir` is where a ledger's other archives for it are read
 * (none without it). Problems go into `warnings`; nothing is changed to match.
 */
export function versionEntry({ name, buf, side = null, distributed = null, otherArchives = [], dir = null, warnings = [] }) {
  const version = ARCHIVE.exec(name)[1]
  const hash = sha256(buf)
  const sideSum = side ? side.split(/\s/)[0] : null
  if (sideSum && sideSum !== hash) warnings.push(`${name}: its bytes' SHA-256 isn't the one in ${name}.sha256`)
  const info = archiveInfo(buf) ?? {}
  if (!info.commit) warnings.push(`${name}: no SOURCE-INFO.txt first in it`)
  const archives = [{ part: 'slandr', name, size: buf.length, sha256: hash, sha256Matches: sideSum ? sideSum === hash : null }]
  // (the place for a second archive of a version: a plugin compiled into that version's client, D3)
  for (const o of (dir && otherArchives) || []) {
    if (!OTHER.test(o.name ?? '') || ARCHIVE.test(o.name)) { warnings.push(`ledger ${version}: otherArchives "${o.name}" isn't an archive name`); continue }
    const f = path.join(dir, o.name)
    if (!fs.existsSync(f)) { warnings.push(`ledger ${version}: ${o.name} is named and not in the folder`); continue }
    const ob = fs.readFileSync(f)
    archives.push({ part: o.part ?? 'other', what: o.what ?? null, name: o.name, size: ob.length, sha256: sha256(ob), sha256Matches: null })
  }
  return { version, tag: info.tag ?? null, commit: info.commit ?? null, date: info.date ?? null, licence: info.licence ?? null, desktopDependencies: info.desktopDependencies ?? null, archives, distributed }
}

/** The three files for an index ({ about, correction, versions }), as bytes: index.json, SHA256SUMS and index.html. */
export function indexFiles(index) {
  const versions = [...index.versions].sort((a, b) => byVersion(b.version, a.version))
  const full = { about: ABOUT, correction: index.correction ?? null, versions }
  const sums = versions.flatMap((v) => v.archives).map((a) => `${a.sha256}  ${a.name}`).sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
  return {
    'index.json': Buffer.from(JSON.stringify(full, null, 1) + '\n'),
    SHA256SUMS: Buffer.from(sums.join('\n') + (sums.length ? '\n' : '')),
    'index.html': Buffer.from(renderHtml(full)),
  }
}

const HEX64 = /^[0-9a-f]{64}$/
/**
 * An index.json as this code writes it, read back (upload.mjs adds a version to one on a server): throws on anything
 * else, so a folder holding some other index.json is never written over.
 */
export function readIndex(text) {
  let j
  try { j = JSON.parse(text) } catch { throw new Error('index.json isn\'t JSON') }
  if (!j || typeof j !== 'object' || !Array.isArray(j.versions)) throw new Error('index.json has no versions list')
  if (j.correction != null && typeof j.correction !== 'string') throw new Error('index.json\'s correction isn\'t text')
  const seen = new Set()
  for (const v of j.versions) {
    if (!v || typeof v.version !== 'string' || !ARCHIVE.test(`slandr-${v.version}-source.tar.gz`)) throw new Error(`index.json names a version that isn't one (${JSON.stringify(v?.version ?? null).slice(0, 40)})`)
    if (seen.has(v.version)) throw new Error(`index.json lists ${v.version} twice`)
    seen.add(v.version)
    if (!Array.isArray(v.archives) || !v.archives.length) throw new Error(`index.json: ${v.version} has no archives`)
    for (const a of v.archives) {
      if (!a || !(ARCHIVE.test(a.name ?? '') || OTHER.test(a.name ?? '')) || !HEX64.test(a.sha256 ?? '') || !Number.isSafeInteger(a.size) || a.size < 0) throw new Error(`index.json: ${v.version} names an archive that isn't one`)
    }
    if (!ARCHIVE.test(v.archives[0].name) || ARCHIVE.exec(v.archives[0].name)[1] !== v.version) throw new Error(`index.json: ${v.version}'s first archive isn't its own`)
  }
  return { about: typeof j.about === 'string' ? j.about : ABOUT, correction: j.correction ?? null, versions: j.versions }
}

/**
 * Reads every archive in `dir` and ledger.json, writes the three files. Returns { versions, archives, warnings }.
 * An archive whose SHA-256 differs from its .sha256 is a warning, and its row says so: nothing is changed to match.
 */
export function writeIndex(dir) {
  const warnings = []
  let ledger = { versions: {} }
  const ledgerFile = path.join(dir, 'ledger.json')
  if (fs.existsSync(ledgerFile)) ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
  else warnings.push('no ledger.json: every version\'s "distributed" is unknown')
  const names = fs.readdirSync(dir).filter((n) => ARCHIVE.test(n) && fs.statSync(path.join(dir, n)).isFile())
  const versions = []
  for (const name of names) {
    const sideFile = path.join(dir, `${name}.sha256`)
    const side = fs.existsSync(sideFile) ? fs.readFileSync(sideFile, 'utf8') : null
    const d = ledger.versions?.[ARCHIVE.exec(name)[1]]
    versions.push(versionEntry({ name, buf: fs.readFileSync(path.join(dir, name)), side, distributed: d ? publicFacts(d) : null, otherArchives: d?.otherArchives, dir, warnings }))
  }
  for (const v of Object.keys(ledger.versions ?? {})) if (!versions.some((x) => x.version === v)) warnings.push(`ledger ${v}: no archive for it in the folder`)
  versions.sort((a, b) => byVersion(b.version, a.version))

  const index = { about: ABOUT, correction: ledger.correction ?? null, versions }
  const files = indexFiles(index)
  for (const n of ['index.json', 'SHA256SUMS', 'index.html']) writeAtomic(path.join(dir, n), files[n])
  const sums = files.SHA256SUMS.toString('utf8').split('\n').filter(Boolean)
  return { versions: versions.length, archives: sums.length, warnings }
}

export function renderHtml(index) {
  const rows = index.versions.map((v) => `
<section id="v${esc(v.version)}">
<h2>Slandr ${esc(v.version)}</h2>
<p class="meta">${v.tag ? `Tag ${esc(v.tag)}, ` : ''}${v.date ? `made ${esc(v.date.slice(0, 10))}, ` : ''}commit <code>${esc((v.commit ?? 'unknown').slice(0, 12))}</code>. Licence: ${esc(v.licence ?? 'see the archive')}.</p>
<p>${distributedText(v.distributed)}</p>
<ul>${v.archives.map((a) => `
<li><a href="${esc(a.name)}">${esc(a.name)}</a> (${kb(a.size)})${a.what ? `: ${esc(a.what)}` : ''}<br><span class="sum">SHA-256 <code>${esc(a.sha256)}</code></span>${a.sha256Matches === false ? ' <strong>Its .sha256 file gives another sum.</strong>' : ''}</li>`).join('')}
</ul>
</section>`).join('\n')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slandr source code, every version</title>
<style>
:root { color-scheme: light dark; }
body { font: 1.05rem/1.55 system-ui, sans-serif; margin: 0 auto; padding: 1.25rem 1rem 3rem; max-width: 46rem; }
h1 { font-size: 1.6rem; line-height: 1.25; }
h2 { font-size: 1.2rem; margin: 2rem 0 0.25rem; }
code { font-size: 0.9em; overflow-wrap: anywhere; }
.meta, .sum { color: GrayText; font-size: 0.95rem; }
li { margin: 0.5rem 0; overflow-wrap: anywhere; }
a { padding: 0.15rem 0; }
.note { border-left: 4px solid currentColor; padding: 0.25rem 0 0.25rem 0.9rem; }
</style>
</head>
<body>
<h1>Slandr source code, every version</h1>
<p>Each archive holds the source of one Slandr version as it was handed out: the web client that the server sends to browsers, the desktop app, and the files that build them, byte for byte as they were at that version's tag. Its SOURCE-INFO.txt says what it holds and how to build it. Download any of them freely, with no account.</p>
${index.correction ? `<p class="note">${esc(index.correction)}</p>\n` : ''}<p>To build one: unpack it, then follow SOURCE-INFO.txt (in short, <code>corepack pnpm install --frozen-lockfile</code>, then build <code>@slandr/shared</code> and <code>@slandr/client</code>). Check a download against <a href="SHA256SUMS">SHA256SUMS</a>. <a href="index.json">index.json</a> holds the same list for programs.</p>
${rows}
</body>
</html>
`
}
