#!/usr/bin/env node
// The dependency list of a desktop package Slandr handed out, read from the package itself: its resources/app.asar
// holds the node_modules that apps/desktop/scripts/package.mjs resolved when it packaged, and until the release
// workflow kept the staged lockfile nothing else recorded them. Writes desktop-dependencies.json (every package's name, version and licence, Electron's
// version, and the package's own name and SHA-256), which scripts/source/archive.mjs --deps puts in that version's
// source archive. Nothing in the package is run.
//
//   node scripts/source/desktop-deps.mjs <package.deb|.AppImage|-setup.exe> --out <desktop-dependencies.json>
//        [--extract <dir>]   keep the unpacked package there (resources/ and Electron's version file)
//
// A .deb needs dpkg-deb, an AppImage unsquashfs, a Windows installer 7z: whichever is missing is named.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export class StopError extends Error { constructor(message, code = 1) { super(message); this.code = code } }

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function sha256File(file) {
  const h = createHash('sha256'), fd = fs.openSync(file, 'r'), chunk = Buffer.alloc(1 << 20)
  try { for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) h.update(chunk.subarray(0, n)) } finally { fs.closeSync(fd) }
  return h.digest('hex')
}

// --- app.asar ---------------------------------------------------------------------------------------------------------

/**
 * An asar archive's files: Map path → { size, unpacked, buf? } (buf only for files packed in it). The format: a
 * Chromium pickle holding the header's size, then a pickle holding the header's JSON, then the files' bytes.
 */
export function readAsar(buf) {
  if (buf.length < 16 || buf.readUInt32LE(0) !== 4) throw new StopError('not an asar archive (its first pickle isn\'t 4 bytes)')
  const headerSize = buf.readUInt32LE(4)
  const strLen = buf.readUInt32LE(12)
  if (16 + strLen > 8 + headerSize || 8 + headerSize > buf.length) throw new StopError('not an asar archive (its header runs past its end)')
  const header = JSON.parse(buf.subarray(16, 16 + strLen).toString('utf8'))
  const base = 8 + headerSize
  const files = new Map()
  const walk = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (name.includes('/') || name === '..' || name === '.') throw new StopError(`asar: a name "${name}" that isn't a file name`)
      const p = prefix ? `${prefix}/${name}` : name
      if (child.files) walk(child, p)
      else if (child.link) files.set(p, { link: child.link, size: 0, unpacked: false })
      else if (child.unpacked) files.set(p, { size: child.size, unpacked: true })
      else {
        const at = base + Number(child.offset)
        if (!(at >= base && at + child.size <= buf.length)) throw new StopError(`asar: ${p} lies outside the archive`)
        files.set(p, { size: child.size, unpacked: false, buf: buf.subarray(at, at + child.size) })
      }
    }
  }
  walk(header, '')
  return files
}

const PKG = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/@][^/]*\/package\.json$/
const licenceOf = (p) => {
  if (typeof p.license === 'string') return p.license
  if (p.license?.type) return p.license.type
  if (Array.isArray(p.licenses)) return p.licenses.map((l) => l?.type ?? l).join(' OR ')
  return null
}

/**
 * The list from an unpacked package's resources folder: { app, packages, files }. `readUnpacked(path)` gives a file
 * left out of the archive (app.asar.unpacked), or null.
 */
export function listDependencies(asarBuf, readUnpacked = () => null) {
  const files = readAsar(asarBuf)
  const read = (p) => { const f = files.get(p); return f?.buf ?? (f?.unpacked ? readUnpacked(p) : null) }
  const packages = []
  for (const p of [...files.keys()].sort()) {
    if (!PKG.test(p)) continue
    const buf = read(p)
    let j = null
    try { j = buf ? JSON.parse(buf.toString('utf8')) : null } catch { /* a package.json that isn't JSON is listed by its path */ }
    // (a package.json in a package's own folders, test fixtures, isn't a package: only one named with a version)
    if (j && (typeof j.name !== 'string' || typeof j.version !== 'string')) continue
    packages.push({ path: p.slice(0, -'/package.json'.length), name: j?.name ?? null, version: j?.version ?? null, license: j ? licenceOf(j) : null, ...(j ? {} : { unreadable: true }) })
  }
  let app = null
  try {
    const j = JSON.parse(read('package.json').toString('utf8'))
    app = { name: j.name ?? null, version: j.version ?? null, main: j.main ?? null, dependencies: j.dependencies ?? {}, ...(j.slandrBuiltAt ? { slandrBuiltAt: j.slandrBuiltAt } : {}) }
  } catch { /* no package.json at the archive's root: app stays null */ }
  return { app, packages, files: files.size, unpacked: [...files.values()].filter((f) => f.unpacked).length }
}

// --- Opening a package ------------------------------------------------------------------------------------------------

function tool(cmd, args, what) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 1 << 26 })
  if (r.error?.code === 'ENOENT') throw new StopError(`${what} needs ${cmd}, which isn't installed here`, 2)
  if (r.status !== 0) throw new StopError(`${cmd} failed on ${what}: ${String(r.stderr).trim().split('\n').slice(-1)[0]}`)
}

/** Where an AppImage's squashfs starts: just past its ELF runtime (the section headers' end) */
export function appImageOffset(file) {
  const fd = fs.openSync(file, 'r'), h = Buffer.alloc(64)
  try { fs.readSync(fd, h, 0, 64, 0) } finally { fs.closeSync(fd) }
  if (h.readUInt32BE(0) !== 0x7f454c46 || h[4] !== 2) throw new StopError(`${file} isn't a 64-bit ELF AppImage`)
  const shoff = Number(h.readBigUInt64LE(0x28)), shentsize = h.readUInt16LE(0x3a), shnum = h.readUInt16LE(0x3c)
  return shoff + shentsize * shnum
}

/** Unpacks the package's resources and Electron's version file into `dir`; the folder holding them */
export function openPackage(file, dir) {
  const name = path.basename(file)
  fs.mkdirSync(dir, { recursive: true })
  if (name.endsWith('.deb')) {
    tool('dpkg-deb', ['-x', file, dir], name)
    const root = path.join(dir, 'opt')
    const app = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, 'resources', 'app.asar'))) : null
    if (!app) throw new StopError(`${name}: no opt/<app>/resources/app.asar in it`)
    return app
  }
  if (name.endsWith('.AppImage')) {
    const offset = appImageOffset(file)
    // (the app's executable too, named as the package's file is, for the Electron version compiled into it)
    tool('unsquashfs', ['-q', '-n', '-f', '-o', String(offset), '-d', dir, file, 'resources', 'version', name.split('-')[0]], name)
    return dir
  }
  if (name.endsWith('.exe')) {
    tool('7z', ['x', '-y', `-o${path.join(dir, 'nsis')}`, file], name)
    const inner = ['app-64.7z', 'app-32.7z', 'app-arm64.7z'].map((n) => path.join(dir, 'nsis', '$PLUGINSDIR', n)).find((p) => fs.existsSync(p))
    if (!inner) throw new StopError(`${name}: no $PLUGINSDIR/app-64.7z in the installer`)
    tool('7z', ['x', '-y', `-o${path.join(dir, 'app')}`, inner], name)
    return path.join(dir, 'app')
  }
  throw new StopError(`${name}: a .deb, an .AppImage or a -setup.exe`, 2)
}

/**
 * Electron's version: its `version` file where the package kept it, else the "Electron/x.y.z" its executable
 * carries (electron-builder leaves the file out), the one found most often
 */
export function electronVersion(root) {
  const versionFile = path.join(root, 'version')
  if (fs.existsSync(versionFile)) return fs.readFileSync(versionFile, 'utf8').trim()
  const counts = new Map()
  for (const n of fs.readdirSync(root)) {
    const f = path.join(root, n), st = fs.statSync(f)
    if (!st.isFile() || st.size < 20 * 1024 * 1024) continue
    for (const m of fs.readFileSync(f).toString('latin1').matchAll(/Electron\/(\d+\.\d+\.\d+)/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

/** desktop-dependencies.json's content for an unpacked package at `root` */
export function describe(root, pkgFile, pkgSha) {
  const res = path.join(root, 'resources')
  const asar = fs.readFileSync(path.join(res, 'app.asar'))
  const unpackedDir = path.join(res, 'app.asar.unpacked')
  const readUnpacked = (p) => { const f = path.join(unpackedDir, ...p.split('/')); return fs.existsSync(f) ? fs.readFileSync(f) : null }
  const list = listDependencies(asar, readUnpacked)
  const electron = electronVersion(root)
  // The client inside the package, as one hash over its files' hashes: a rebuild's apps/client/dist compares with it
  const clientDir = path.join(res, 'client')
  const rows = []
  const walk = (d, rel) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n), r = rel ? `${rel}/${n}` : n; if (fs.statSync(f).isDirectory()) walk(f, r); else rows.push(`${sha256(fs.readFileSync(f))}  ${r}`) } }
  if (fs.existsSync(clientDir)) walk(clientDir, '')
  rows.sort()
  return {
    about: 'Every package in this desktop package\'s resources/app.asar node_modules, as distributed. Reconstructed from the package named below by scripts/source/desktop-deps.mjs; nothing else recorded them for this version.',
    reconstructedFrom: { file: path.basename(pkgFile), sha256: pkgSha, size: fs.statSync(pkgFile).size },
    electron,
    app: list.app,
    appAsar: { sha256: sha256(asar), files: list.files, unpacked: list.unpacked },
    client: rows.length ? { files: rows.length, sha256: sha256(Buffer.from(rows.join('\n') + '\n')) } : null,
    packages: list.packages,
  }
}

function run(argv) {
  let pkg = null, out = null, extract = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') out = argv[++i]
    else if (a === '--extract') extract = argv[++i]
    else if (a.startsWith('--')) throw new StopError(`unknown argument ${a}`, 2)
    else pkg = a
  }
  if (!pkg || !out) throw new StopError('node scripts/source/desktop-deps.mjs <package> --out <desktop-dependencies.json> [--extract <dir>]', 2)
  const outFile = path.resolve(out)
  // (no temporary folder of the system's: the unpacked package goes beside the output, and is removed after)
  const dir = path.resolve(extract ?? path.join(path.dirname(outFile), `.desktop-deps-${process.pid}`))
  try {
    const root = openPackage(path.resolve(pkg), dir)
    const result = describe(root, pkg, sha256File(pkg))
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, JSON.stringify(result, null, 1) + '\n')
    console.log(`${path.basename(pkg)}: ${result.packages.length} packages, Electron ${result.electron ?? 'unknown'}, app ${result.app?.version ?? 'unknown'} → ${out}`)
  } finally {
    if (!extract) fs.rmSync(dir, { recursive: true, force: true })
  }
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(process.argv.slice(2)) } catch (e) {
    if (!(e instanceof StopError)) throw e
    console.error(`desktop-deps: ${e.message}`)
    process.exitCode = e.code
  }
}
