import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSourceAddress, type SourcePlugin } from '@slandr/shared'

/**
 * What a server plugin's package.json says of it, for /source (1.0.0, lib/pluginSources.ts): its version, licence and
 * source (its repository, else its homepage, when that's a web address). Never a path on the machine: a plugin named by
 * a path with no package.json of its own, or one inside Slandr's own folders, gets nothing here and is listed by its
 * name alone. No Slandr state, so its unit test runs in plain Node.
 */
interface PackageJson { name?: unknown; version?: unknown; license?: unknown; repository?: unknown; homepage?: unknown; main?: unknown; exports?: unknown }
const isPath = (spec: string) => spec.startsWith('.') || spec.startsWith('/')
// Slandr's own packages (the repository's root is "slandr"): a plugin file inside them has no package of its own
const slandrOwn = (name: unknown) => name === 'slandr' || (typeof name === 'string' && name.startsWith('@slandr/'))
const short = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined)

/**
 * The entry file a specifier imports, as the plugin loader finds it (a path from the working directory), or null. Its
 * real path (fix round 4): a link is read where it leads, as Node resolves a package and as the client's build does.
 */
function entryOf(spec: string): string | null {
  try {
    if (isPath(spec)) return realpathSync(path.resolve(process.cwd(), spec))
    return fileURLToPath(import.meta.resolve(spec))
  } catch {
    return null
  }
}

const EXT = ['', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']
/** The files a package.json's main and exports (its "." entry, under any condition) name, as paths in `dir`. */
function entriesOf(dir: string, pkg: PackageJson): string[] {
  const named: string[] = []
  const walk = (v: unknown, depth: number) => {
    if (depth > 8) return
    if (typeof v === 'string') named.push(v)
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      const keys = Object.keys(o)
      // { ".": … , "./sub": … } takes its "." alone; { import: …, default: … } is "."'s conditions
      if (keys.some((k) => k.startsWith('.'))) walk(o['.'], depth + 1)
      else for (const k of keys) walk(o[k], depth + 1)
    }
  }
  walk(pkg.exports, 0)
  if (typeof pkg.main === 'string') named.push(pkg.main)
  if (!named.length) named.push('index.js')
  // (fix round 4: with the endings Node 24 loads, TypeScript's too, as the client's rule does with its build's)
  return named.flatMap((n) => [...EXT.map((e) => `${n}${e}`), ...EXT.slice(1).map((e) => path.join(n, `index${e}`))]).map((n) => path.resolve(dir, n))
}

/**
 * The plugin's own package.json, read from its entry file's folder up: for a package, the one with its name. For a
 * plugin named by a path (fix round 1, B3), only the nearest one whose main or exports is that file, or one in the
 * file's own folder when the file is that folder's index.js (.mjs, .cjs, .ts, .mts, .cts; fix round 2: a one-file plugin beside a
 * repository's own package.json isn't that package): any other belongs to whatever the file sits inside (a site, a
 * campus's repository) and says nothing true of the plugin, so the plugin gets nothing from it.
 */
async function packageOf(spec: string): Promise<PackageJson | null> {
  const entry = entryOf(spec)
  if (!entry) return null
  for (let dir = path.dirname(entry); ; dir = path.dirname(dir)) {
    let pkg: PackageJson | null = null
    try { pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as PackageJson } catch { /* none here */ }
    if (pkg && !isPath(spec) && pkg.name === spec) return slandrOwn(pkg.name) ? null : pkg
    if (pkg && isPath(spec)) {
      const own = entriesOf(dir, pkg).includes(entry) || (dir === path.dirname(entry) && /^index\.[cm]?[jt]s$/.test(path.basename(entry)))
      return own && !slandrOwn(pkg.name) ? pkg : null
    }
    if (path.dirname(dir) === dir) return null
  }
}

/** Where a package says its source is: its repository (git+https://….git read as the https page), else its homepage. */
function sourceOf(pkg: PackageJson): string | undefined {
  const repo = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository as { url?: unknown } | null)?.url
  for (const candidate of [repo, pkg.homepage]) {
    if (typeof candidate !== 'string') continue
    const address = candidate.trim().replace(/^git\+/, '').replace(/\.git$/, '')
    // (as the URL reads it, fix round 2, N4: the host /source prints is the one its link goes to)
    if (address.length <= 500 && isSourceAddress(address)) return new URL(address).href
  }
  return undefined
}

export async function packageFacts(spec: string): Promise<Omit<SourcePlugin, 'name'>> {
  const pkg = await packageOf(spec)
  if (!pkg) return {}
  const facts: Omit<SourcePlugin, 'name'> = {}
  const version = short(pkg.version, 64), license = short(pkg.license, 100), source = sourceOf(pkg)
  if (version) facts.version = version
  if (license) facts.license = license
  if (source) facts.source = source
  return facts
}
