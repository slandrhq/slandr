// Client plugins (0.9.21, the Plugin API's browser side; client modules since 0.9.19): a plugin's browser code, compiled
// into this app's own build. It reaches Slandr only through `@slandr/plugin/client`, which the build points at
// src/pluginApi/ (vite.config.ts's alias), and the build refuses any other import of Slandr's code from a plugin's
// folder (vite.config.ts's guard). SLANDR_CLIENT_PLUGINS names them at build time (and when the dev server starts),
// comma-separated: paths, from this folder (apps/client), or package names installed where this app finds its packages.
// SLANDR_CLIENT_MODULES, the name until 0.9.21, is read too this release, with a warning. Read by vite.config.ts (the
// imports, the guard, the folders the dev server may serve) and tailwind.config.js (the folders whose class names it
// keeps). Unset or empty: nothing changes. A name that isn't there stops the build at once, saying which.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// (built before the client everywhere: the Dockerfile, CI, release.yml, pnpm build)
import { isSourceAddress } from '@slandr/shared'

const here = path.dirname(fileURLToPath(import.meta.url))
const isPath = (spec) => spec.startsWith('.') || spec.startsWith('/')
const list = (value) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
let warned = false

// A package's folder, found as Node finds it (node_modules/<name> here or in a folder above), whatever its exports allow
function packageFolder(spec) {
  for (let dir = here; ; dir = path.dirname(dir)) {
    const folder = path.join(dir, 'node_modules', spec)
    if (existsSync(path.join(folder, 'package.json'))) return realpathSync(folder)
    if (path.dirname(dir) === dir) return null
  }
}

/** Each named plugin: what the build imports, and the folder its files are in (real paths, as the build sees them). */
export function clientPlugins(value = process.env.SLANDR_CLIENT_PLUGINS, old = process.env.SLANDR_CLIENT_MODULES) {
  if (list(old).length && !warned) {
    warned = true
    console.warn('SLANDR_CLIENT_MODULES is now SLANDR_CLIENT_PLUGINS (0.9.21): it is read this release only. Rename it in the environment.')
  }
  return [...new Set([...list(value), ...list(old)])].map((spec) => {
    if (isPath(spec)) {
      const file = path.resolve(here, spec)
      if (!existsSync(file)) throw new Error(`SLANDR_CLIENT_PLUGINS: "${spec}" isn't there (${file}). Paths are from apps/client.`)
      const real = realpathSync(file)
      return { spec, import: real, folder: path.dirname(real) }
    }
    const folder = packageFolder(spec)
    if (!folder) throw new Error(`SLANDR_CLIENT_PLUGINS: "${spec}" isn't a package the client can find (no node_modules/${spec} from apps/client up).`)
    return { spec, import: spec, folder }
  })
}

// Slandr's own packages (the repository's root is "slandr"): a plugin file inside them has no package of its own
const slandrOwn = (name) => name === 'slandr' || (typeof name === 'string' && name.startsWith('@slandr/'))
const short = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined)
const readPackage = (dir) => { try { return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) } catch { return null } }

// The rules below are the server's (apps/server/src/lib/pluginPackage.ts, fix rounds 1 and 2), for a build's files
// (fix round 3, R3-B2): the same layouts are in both packages' tests (plugin-facts.test.mjs, plugin-package.test.mjs).
/** The files a package.json's main and exports (its "." entry, under any condition) name, as paths in `dir`. */
function entriesOf(dir, pkg) {
  const named = []
  const walk = (v, depth) => {
    if (depth > 8) return
    if (typeof v === 'string') named.push(v)
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1)
    else if (v && typeof v === 'object') {
      const keys = Object.keys(v)
      // { ".": … , "./sub": … } takes its "." alone; { import: …, default: … } is "."'s conditions
      if (keys.some((k) => k.startsWith('.'))) walk(v['.'], depth + 1)
      else for (const k of keys) walk(v[k], depth + 1)
    }
  }
  walk(pkg.exports, 0)
  if (typeof pkg.main === 'string') named.push(pkg.main)
  if (!named.length) named.push('index.js')
  const ext = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx']
  return named.flatMap((n) => [...ext.map((e) => `${n}${e}`), ...ext.slice(1).map((e) => path.join(n, `index${e}`))]).map((n) => path.resolve(dir, n))
}
/**
 * The plugin's own package.json: for a package, its folder's, with its name. For a plugin named by a path, only the
 * nearest one from its file's folder up whose main or exports is that file, or one in the file's own folder when the
 * file is that folder's index.*: any other belongs to whatever the file sits inside (a site, a campus's repository) and
 * says nothing true of the plugin.
 */
function packageOf(spec, folder, entry) {
  if (!isPath(spec)) {
    const pkg = readPackage(folder)
    return pkg && pkg.name === spec && !slandrOwn(pkg.name) ? pkg : null
  }
  for (let dir = path.dirname(entry); ; dir = path.dirname(dir)) {
    const pkg = readPackage(dir)
    if (pkg) {
      const own = entriesOf(dir, pkg).includes(entry) || (dir === path.dirname(entry) && /^index\.[cm]?[jt]sx?$/.test(path.basename(entry)))
      return own && !slandrOwn(pkg.name) ? pkg : null
    }
    if (path.dirname(dir) === dir) return null
  }
}
/** Where a package says its source is: its repository (git+https://….git read as the https page), else its homepage. */
function sourceOf(pkg) {
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  for (const candidate of [repo, pkg.homepage]) {
    if (typeof candidate !== 'string') continue
    const address = candidate.trim().replace(/^git\+/, '').replace(/\.git$/, '')
    // (as the URL reads it: the host /source prints is the one its link goes to)
    if (address.length <= 500 && isSourceAddress(address)) return new URL(address).href
  }
  return undefined
}

/**
 * The plugins compiled into this build as /source lists them (1.0.0; vite.config.ts defines __SLANDR_CLIENT_PLUGINS__):
 * each one's package name and what its own package.json says of its version, licence and source (its repository, else
 * its homepage, when that's a web address). Never a path: a plugin named by a path with no package.json of its own (or
 * one inside Slandr's folders) is listed by its file's or folder's name alone.
 * @param {{ spec: string, folder: string, import?: string }[]} named what clientPlugins() found (`import`, a path
 *   plugin's file; without it, the file named by `spec` in `folder`)
 * @returns {{ name: string, version?: string, license?: string, source?: string }[]}
 */
export function pluginFacts(named) {
  return named.map(({ spec, folder, import: entry }) => {
    const pkg = packageOf(spec, folder, isPath(spec) ? (entry ?? path.join(folder, path.basename(spec))) : null)
    if (!pkg || typeof pkg.name !== 'string') {
      const file = path.basename(spec).replace(/\.[cm]?[jt]sx?$/, '')
      return { name: isPath(spec) ? (file === 'index' ? path.basename(folder) : file) : spec }
    }
    const facts = { name: short(pkg.name, 214) ?? spec }
    const version = short(pkg.version, 64), license = short(pkg.license, 100), source = sourceOf(pkg)
    if (version) facts.version = version
    if (license) facts.license = license
    if (source) facts.source = source
    return facts
  })
}

/**
 * What a build says of itself at /client.json (0.10.0 P1): the client's own version, and whether it carries plugins
 * (SLANDR_CLIENT_PLUGINS named at least one), with no names and no count. The desktop app reads it to tell an instance
 * with pages of its own from one whose pages are the app's copy; a build from before 0.10.0 has no such file.
 * @param {unknown[]} named what clientPlugins() found
 * @param {string} version this build's version (its package.json)
 */
export const clientMarker = (named, version) => ({ version: String(version), plugins: named.length > 0 })

/**
 * Why a plugin's file may not import this, or null (vite.config.ts's guard): Slandr's own code, by name (`@/…`,
 * `@slandr/shared`) or by where it resolves (the client's src outside pluginApi/, the shared package). `resolved` is
 * the import's real path, when it resolved to a file.
 */
export function forbiddenImport(source, resolved) {
  if (source === '@' || source.startsWith('@/')) return 'the app\'s own files (the @/ alias)'
  if (source === '@slandr/shared' || source.startsWith('@slandr/shared/')) return 'Slandr\'s shared package'
  if (!resolved) return null
  const file = resolved.split('?')[0]
  const inside = (dir) => file === dir || file.startsWith(dir + path.sep)
  const src = path.join(here, 'src')
  if (inside(src) && !inside(path.join(src, 'pluginApi'))) return 'the app\'s own files'
  if (inside(path.resolve(here, '../../packages/shared'))) return 'Slandr\'s shared package'
  return null
}
