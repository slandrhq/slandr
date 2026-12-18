#!/usr/bin/env node
// The source of one version as Slandr handed it out: a deterministic slandr-X.Y.Z-source.tar.gz of what builds the
// web client and the desktop app at that version's tag, read from the commit's objects alone (paths.json says
// which paths), with a SOURCE-INFO.txt saying what it is and how to build it. It never writes to the repository.
//
//   node scripts/source/archive.mjs --ref <tag|commit> --out <dir> [--deps <desktop-dependencies.json>] [--lock <package-lock.json>]
//   node scripts/source/archive.mjs --index <dir>
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { StopError, topLevel, resolveCommit, lsTree, readBlobs, readFileAt } from './lib/git.mjs'
import { writeTar, gzip } from './lib/tar.mjs'
import { writeIndex } from './lib/index.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const INFO = 'SOURCE-INFO.txt'
export const DEPS = 'apps/desktop/desktop-dependencies.json'
export const LOCK = 'apps/desktop/desktop-lock.json'

const USAGE = `node scripts/source/archive.mjs --ref <tag|commit> --out <dir> [--deps <file>] [--lock <file>] [--paths <file>] [--repo <dir>]
node scripts/source/archive.mjs --index <dir>

  --ref    the version's tag (vX.Y.Z) or a commit. Only that commit's objects are read.
  --out    the folder the archive and its .sha256 go in (made if missing). Never inside the repository.
  --deps   desktop-dependencies.json (scripts/source/desktop-deps.mjs), put in as ${DEPS}
  --lock   the desktop package's staged package-lock.json, put in as ${LOCK}
  --paths  another allow-list (default scripts/source/paths.json, read from the working tree)
  --repo   another repository to read (default the one this script is in)
  --index  writes index.json, index.html and SHA256SUMS for the archives in <dir>, with <dir>/ledger.json's facts

Exit: 0 written; 1 refused (a link or submodule under a listed path, a path that escapes); 2 a usage error.`

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function parseArgs(argv) {
  const o = { ref: null, out: null, deps: null, lock: null, paths: path.join(HERE, 'paths.json'), repo: null, index: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new StopError(`${a} needs a value\n\n${USAGE}`, 2); return v }
    if (a === '--ref') o.ref = value()
    else if (a === '--out') o.out = value()
    else if (a === '--deps') o.deps = value()
    else if (a === '--lock') o.lock = value()
    else if (a === '--paths') o.paths = value()
    else if (a === '--repo') o.repo = value()
    else if (a === '--index') o.index = value()
    else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0) }
    else throw new StopError(`unknown argument ${a}\n\n${USAGE}`, 2)
  }
  if (o.index && (o.ref || o.out)) throw new StopError(`--index works on its own\n\n${USAGE}`, 2)
  if (!o.index && (!o.ref || !o.out)) throw new StopError(`--ref and --out are both needed\n\n${USAGE}`, 2)
  return o
}

/** A listed path: relative, forward slashes, no . or .. segment, nothing empty. Folders end with / */
function checkPath(p, what) {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) throw new StopError(`paths.json: ${what} "${p}" isn't a relative path`, 2)
  const segs = (p.endsWith('/') ? p.slice(0, -1) : p).split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..')) throw new StopError(`paths.json: ${what} "${p}" escapes or has an empty part: refused`, 1)
  return p
}

export function parsePaths(text) {
  let j
  try { j = JSON.parse(text) } catch (e) { throw new StopError(`paths.json: not JSON (${e.message})`, 2) }
  const list = (k) => { const v = j[k] ?? []; if (!Array.isArray(v)) throw new StopError(`paths.json: ${k} isn't a list`, 2); return v }
  const folders = list('folders').map((p) => checkPath(p, 'folder'))
  for (const f of folders) if (!f.endsWith('/')) throw new StopError(`paths.json: the folder "${f}" doesn't end with /`, 2)
  return {
    folders,
    files: list('files').map((p) => checkPath(p, 'file')),
    ifPresent: list('ifPresent').map((p) => checkPath(p, 'file')),
    memberManifests: Boolean(j.memberManifests),
    leaveOutManifests: list('leaveOutManifests').map((p) => checkPath(p, 'manifest')),
    never: list('never').map((p) => checkPath(p, 'never entry')),
  }
}

/** pnpm-workspace.yaml's `packages:` patterns ('apps/*', 'docs', '!x'): only the forms pnpm's own lists here use */
export function workspacePatterns(yaml) {
  const out = []
  let inList = false
  for (const raw of yaml.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (/^packages:\s*$/.test(line)) { inList = true; continue }
    if (!inList) continue
    if (/^\S/.test(line)) break
    const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line)
    if (m) out.push(m[1].trim())
  }
  return out
}

/** The workspace members' folders at the commit (not the root): each pattern a folder or `folder/*` */
function members(repo, commit, yaml) {
  const dirs = new Set()
  for (const pat of workspacePatterns(yaml)) {
    if (pat.startsWith('!')) { dirs.delete(pat.slice(1).replace(/\/$/, '')); continue }
    if (pat.endsWith('/*')) {
      const parent = pat.slice(0, -2)
      checkPath(parent, 'workspace pattern')
      for (const e of lsTree(repo, commit, [`${parent}/`], false)) if (e.type === 'tree') dirs.add(e.path)
    } else if (!pat.includes('*')) dirs.add(checkPath(pat.replace(/\/$/, ''), 'workspace pattern'))
    else throw new StopError(`pnpm-workspace.yaml: the pattern "${pat}" isn't one this tool reads (a folder or folder/*)`, 2)
  }
  return [...dirs].sort()
}

const versionOf = (ref, rootPkg) => /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(ref)?.[1] ?? rootPkg?.version ?? null
const json = (buf) => { try { return buf ? JSON.parse(buf.toString('utf8')) : null } catch { return null } }

/** pnpm's version for the tag: package.json's packageManager, else what the tag's workflows set up */
function pnpmVersion(repo, commit, rootPkg) {
  const pm = /^pnpm@(\d+\.\d+\.\d+)/.exec(rootPkg?.packageManager ?? '')
  if (pm) return { version: pm[1], from: 'package.json packageManager' }
  for (const wf of ['.github/workflows/release.yml', '.github/workflows/ci.yml']) {
    const text = readFileAt(repo, commit, wf)?.toString('utf8') ?? ''
    const m = /pnpm\/action-setup@[^\n]*\n(?:[^\n]*\n){0,3}?\s*version:\s*['"]?(\d+\.\d+\.\d+)/.exec(text)
    if (m) return { version: m[1], from: `${wf} at this tag` }
  }
  return { version: null, from: 'not stated at this tag' }
}

/**
 * The archive for one commit, in memory: { name, buf, sha256, version, files, missing, members }.
 * `extra` is [{ path, buf }] added beside the commit's files (the desktop's dependency list or lockfile).
 */
export function makeArchive({ repo, ref, paths, extra = [], depsSource = null }) {
  const { commit, tree, time, date } = resolveCommit(repo, ref)
  const rootPkg = json(readFileAt(repo, commit, 'package.json'))
  const version = versionOf(ref, rootPkg)
  if (!version) throw new StopError(`${ref}: no version (not a vX.Y.Z tag, and no version in package.json)`, 2)
  const top = `slandr-${version}`

  // --- What the commit has under the list ---------------------------------------------------------------------------
  const present = new Set(lsTree(repo, commit, [...paths.folders.map((f) => f.slice(0, -1)), ...paths.files, ...paths.ifPresent], false).map((e) => e.path))
  const missing = [...paths.folders, ...paths.files].filter((p) => !present.has(p.replace(/\/$/, '')))
  const listedFolders = paths.folders.filter((f) => present.has(f.slice(0, -1)))
  const rootFiles = [...paths.files, ...paths.ifPresent].filter((f) => present.has(f))
  const entries = lsTree(repo, commit, [...listedFolders, ...rootFiles], true)
  const memberDirs = [], manifests = []
  const ws = readFileAt(repo, commit, 'pnpm-workspace.yaml')
  if (paths.memberManifests && ws) {
    for (const dir of members(repo, commit, ws.toString('utf8'))) {
      if (listedFolders.some((f) => `${dir}/`.startsWith(f))) continue
      const p = `${dir}/package.json`
      const [e] = lsTree(repo, commit, [p], false).filter((x) => x.path === p)
      if (!e) continue
      memberDirs.push(dir)
      if (paths.leaveOutManifests.includes(p)) continue
      manifests.push(e)
    }
  }
  for (const e of [...entries, ...manifests]) {
    if (e.mode === '120000') throw new StopError(`${e.path} is a symbolic link under a listed path at ${ref}: a link can point anywhere, so the run stops`, 1)
    if (e.mode === '160000' || e.type !== 'blob') throw new StopError(`${e.path} is a submodule under a listed path at ${ref}: an archive holds files only, so the run stops`, 1)
    if (e.badName) throw new StopError(`a path under ${path.posix.dirname(e.path)}/ at ${ref} isn't UTF-8, so the run stops`, 1)
  }
  for (const e of entries) {
    const n = paths.never.find((x) => (x.endsWith('/') ? e.path.startsWith(x) : e.path === x))
    if (n) throw new StopError(`${e.path} is listed and lies under "${n}", which never goes in an archive: fix paths.json`, 1)
  }
  for (const x of extra) if ([...entries, ...manifests].some((e) => e.path === x.path)) throw new StopError(`${x.path} is already in the commit at ${ref}: an added file never replaces one`, 1)

  const blobs = readBlobs(repo, [...entries, ...manifests].map((e) => e.id))
  const files = [...entries, ...manifests].map((e) => ({ path: e.path, buf: blobs.get(e.id), mode: e.mode === '100755' ? 0o755 : 0o644 }))
  for (const x of extra) files.push({ path: x.path, buf: x.buf, mode: 0o644 })
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))

  // --- SOURCE-INFO.txt ----------------------------------------------------------------------------------------------
  const has = (p) => files.some((f) => f.path === p || f.path.startsWith(p))
  const pkgName = (dir) => json(files.find((f) => f.path === `${dir}/package.json`)?.buf)?.name ?? null
  const pnpm = pnpmVersion(repo, commit, rootPkg)
  const node = files.find((f) => f.path === '.nvmrc')?.buf.toString('utf8').trim() ?? null
  const licence = rootPkg?.license ?? null
  // The workspace's own packages whose package.json states another licence than the root's (packages/interface and
  // packages/plugin are MIT from the versions that have them): named on the Licence line, so it isn't read as theirs
  const otherLicences = new Map()
  for (const f of files) {
    if (!/^(?:apps|packages)\/[^/]+\/package\.json$/.test(f.path)) continue
    const l = json(f.buf)?.license
    if (typeof l === 'string' && l && l !== licence) otherLicences.set(l, [...(otherLicences.get(l) ?? []), path.posix.dirname(f.path)])
  }
  const licenceLine = `${licence ?? (files.some((f) => f.path === 'LICENSE') ? 'see LICENSE' : 'none stated at this commit (no LICENSE file, no licence field)')}${otherLicences.size ? ` (the root package.json's; ${[...otherLicences].map(([l, dirs]) => `${dirs.join(' and ')}: ${l}`).join('; ')}, in their own package.json)` : ''}`
  const desktop = has('apps/desktop/')
  const shared = pkgName('packages/shared'), client = pkgName('apps/client')
  const leftOut = memberDirs.filter((d) => !manifests.some((m) => m.path === `${d}/package.json`))
  const kept = (p) => files.some((f) => f.path === p)
  const lines = [
    `Slandr ${version}: the source of what was handed out`,
    '',
    `Version: ${version}`,
    `Tag: ${/^v\d/.test(ref) ? ref : '(none: a commit)'}`,
    `Commit: ${commit}`,
    `Tree: ${tree}`,
    `Date: ${date}`,
    `Licence: ${licenceLine}`,
    `Node: ${node ?? (rootPkg?.engines?.node ? `${rootPkg.engines.node} (package.json engines; no .nvmrc)` : 'not stated')}`,
    `pnpm: ${pnpm.version ?? 'not stated'} (${pnpm.from})`,
    `Desktop dependencies: ${depsSource ? `${DEPS}, from ${depsSource.file} (SHA-256 ${depsSource.sha256})` : kept(LOCK) ? LOCK : desktop ? 'not in this archive (no package of this version was read)' : 'none (no desktop app at this version)'}`,
    '',
    'Every file here is byte for byte the file at that commit, read from its objects by scripts/source/archive.mjs,',
    `except this one${kept(DEPS) ? ` and ${DEPS}` : ''}${kept(LOCK) ? ` and ${LOCK}` : ''}. The Tree line is the whole commit's tree, of which this is a part.`,
    '',
    'What is here',
    '- apps/client: the web client. A Slandr server hands it to every browser that opens the instance.',
    ...(desktop ? ['- apps/desktop: the desktop app, which carries the same client inside it.'] : []),
    `- packages/: the code the client${desktop ? ' and the desktop app are' : ' is'} built with.`,
    `- The root build files: ${rootFiles.filter(kept).join(', ')}${has('interface/') ? ', interface/' : ''}.`,
    ...(manifests.length ? [`- The package.json alone of the workspace's other members (${manifests.map((m) => path.posix.dirname(m.path)).join(', ')}), so that pnpm installs from the lockfile as it is. Their code is not part of what was handed out and is not here.`] : []),
    ...(leftOut.length ? [`- Not here at all: ${leftOut.map((d) => `${d}/package.json`).join(', ')} (a workspace member at this tag whose code wasn't handed out).`] : []),
    ...(missing.length ? ['', `Listed and not at this commit: ${missing.join(', ')}.`] : []),
    '',
    'How to build it',
    `With Node ${node ?? rootPkg?.engines?.node ?? '(see package.json)'} and pnpm ${pnpm.version ?? '(any 9 or 10)'}, in this folder:`,
    `  corepack pnpm@${pnpm.version ?? '10'} install --frozen-lockfile`,
    `  pnpm --filter ${shared ?? '@slandr/shared'} build`,
    `  pnpm --filter ${client ?? '@slandr/client'} build        (the web client, in apps/client/dist)`,
    ...(desktop ? ['  node apps/desktop/scripts/package.mjs --linux    (or --win on Windows: the desktop packages, in apps/dist)'] : []),
    ...(desktop ? [
      '',
      'The desktop app\'s dependencies',
      'package.mjs installs the desktop app\'s dependencies with npm in a staging copy when it packages, and no lockfile',
      'was kept in the repository at this version. ' + (kept(DEPS)
        ? `${DEPS} lists every one (name, version, licence) as the distributed package holds them: it was read from that package's resources/app.asar. package.mjs's npm install takes the newest versions package.json's ranges allow on the day it runs, so a package built now may hold newer patch releases than the list: install the listed versions to match it.`
        : kept(LOCK) ? `${LOCK} is the package-lock.json npm wrote in package.mjs's staging folder (apps/dist/desktop-staging) for the release build, and names the exact version of every dependency the packages carry. package.mjs's own npm install takes the newest versions package.json's ranges allow on the day it runs; to install exactly these instead, copy this file into the staging folder as package-lock.json and run npm ci --omit=dev --ignore-scripts there in place of that npm install.` : 'No package of this version was read for a list of them.'),
    ] : []),
    '',
  ]
  const info = { path: INFO, buf: Buffer.from(lines.join('\n'), 'utf8'), mode: 0o644 }
  const tarFiles = [info, ...files].map((f) => ({ ...f, path: `${top}/${f.path}` }))
  const buf = gzip(writeTar(tarFiles, time))
  return { name: `${top}-source.tar.gz`, buf, sha256: sha256(buf), version, commit, files: files.length + 1, missing, members: memberDirs, leftOut, manifests: manifests.map((m) => m.path) }
}

/** Writes `buf` to `file` through a temporary name in the same folder, so a reader never sees half of it */
export function writeAtomic(file, buf) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  fs.writeFileSync(tmp, buf, { flag: 'wx' })
  fs.renameSync(tmp, file)
}

function inside(child, parent) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function run(argv) {
  const o = parseArgs(argv)
  if (o.index) {
    const r = writeIndex(path.resolve(o.index))
    console.log(`index: ${r.versions} versions, ${r.archives} archives in ${o.index} (index.json, index.html, SHA256SUMS)`)
    for (const w of r.warnings) console.log(`  ${w}`)
    return 0
  }
  const repo = topLevel(path.resolve(o.repo ?? HERE))
  if (!repo) throw new StopError(`${o.repo ?? HERE} is not inside a git repository`, 2)
  const out = path.resolve(o.out)
  if (inside(out, repo)) throw new StopError(`--out ${o.out} is inside the repository: an archive goes outside it`, 2)
  const paths = parsePaths(fs.readFileSync(path.resolve(o.paths), 'utf8'))
  const extra = []
  let depsSource = null
  if (o.deps) {
    const buf = fs.readFileSync(o.deps)
    const j = json(buf)
    if (!j?.reconstructedFrom?.file || !/^[0-9a-f]{64}$/.test(j.reconstructedFrom.sha256 ?? '')) throw new StopError(`--deps ${o.deps}: not a desktop-dependencies.json (no reconstructedFrom file and sha256)`, 2)
    depsSource = j.reconstructedFrom
    extra.push({ path: DEPS, buf })
  }
  if (o.lock) extra.push({ path: LOCK, buf: fs.readFileSync(o.lock) })
  const a = makeArchive({ repo, ref: o.ref, paths, extra, depsSource })
  fs.mkdirSync(out, { recursive: true })
  writeAtomic(path.join(out, a.name), a.buf)
  writeAtomic(path.join(out, `${a.name}.sha256`), Buffer.from(`${a.sha256}  ${a.name}\n`))
  console.log(`${a.name}: ${a.buf.length} bytes, ${a.files} files, sha256 ${a.sha256}`)
  if (a.missing.length) console.log(`  listed and not at ${o.ref}: ${a.missing.join(', ')}`)
  if (a.leftOut.length) console.log(`  member manifests left out: ${a.leftOut.join(', ')}`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(process.argv.slice(2)) } catch (e) {
    if (!(e instanceof StopError)) throw e
    console.error(`archive: ${e.message}`)
    process.exitCode = e.code
  }
}
