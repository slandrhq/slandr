// The server image's production packages without drizzle-kit (0.10.0 K6): the Dockerfile runs it on `pnpm deploy`'s
// output. drizzle-kit is the server's development tool (migrations are written with it, run by dist/db/migrate.js
// through drizzle-orm), but Better Auth names it as an optional peer, so pnpm links it into Better Auth's packages and
// deploy carries it into the image with what only it brings: two esbuild versions and their Go binaries, which nothing
// in the image runs and which held most of the image's fixable advisories (Trivy). Here the link is cut and every
// package nothing else reaches is removed. Then, loudly (the build stops):
//   - every package left has each of its dependencies beside it (none was removed from under it);
//   - every package Slandr's own code imports (each bare import in dist/) loads from here, Better Auth's included, so
//     none of them reaches what was removed.
//   node apps/server/scripts/prune-deploy.mjs /out/server
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const CUT = new Set(['drizzle-kit'])
const dir = path.resolve(process.argv[2] ?? '.')
const modules = path.join(dir, 'node_modules')
const store = path.join(modules, '.pnpm')
const fail = (why) => { console.error(`prune-deploy: ${why}`); process.exit(1) }
if (!existsSync(store)) fail(`${store} isn't there: run it on pnpm deploy's output`)

/** The packages in a node_modules folder: name → its path (scoped ones as @scope/name), .pnpm and .bin left out. */
const packagesIn = (folder) => {
  const out = new Map()
  if (!existsSync(folder)) return out
  for (const entry of readdirSync(folder)) {
    if (entry.startsWith('.')) continue
    if (entry.startsWith('@')) for (const sub of readdirSync(path.join(folder, entry))) out.set(`${entry}/${sub}`, path.join(folder, entry, sub))
    else out.set(entry, path.join(folder, entry))
  }
  return out
}
/** Which .pnpm folder a package's real path is in (…/.pnpm/<folder>/node_modules/<name>). */
const storeFolder = (real) => { const rel = path.relative(store, real); return rel.startsWith('..') ? null : rel.split(path.sep)[0] }
const du = (p) => Number(spawnSync('du', ['-sm', p], { encoding: 'utf8' }).stdout.split('\t')[0])

const before = readdirSync(store).length, mbBefore = du(modules)
// Everything the server's own dependencies reach, without following a link named in CUT
const reached = new Set(), queue = [...packagesIn(modules).values()]
while (queue.length) {
  const link = queue.pop()
  if (!existsSync(link)) continue
  const folder = storeFolder(realpathSync(link))
  if (!folder || reached.has(folder)) continue
  reached.add(folder)
  for (const [name, dep] of packagesIn(path.join(store, folder, 'node_modules'))) if (!CUT.has(name)) queue.push(dep)
}
const removed = readdirSync(store).filter((f) => !reached.has(f) && statSync(path.join(store, f)).isDirectory() && f !== 'node_modules')
for (const f of removed) rmSync(path.join(store, f), { recursive: true, force: true })
// The links to what went (Better Auth's drizzle-kit among them)
let links = 0
for (const folder of reached) {
  for (const [, dep] of packagesIn(path.join(store, folder, 'node_modules'))) {
    if (lstatSync(dep).isSymbolicLink() && !existsSync(dep)) { rmSync(dep); links++ }
  }
}
for (const [, dep] of packagesIn(path.join(store, 'node_modules'))) if (lstatSync(dep).isSymbolicLink() && !existsSync(dep)) { rmSync(dep); links++ }
// …and the commands that ran them (pnpm's .bin shims name their target as "$basedir/../…")
const bins = spawnSync('find', [modules, '-type', 'd', '-name', '.bin'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
for (const bin of bins) {
  for (const entry of readdirSync(bin)) {
    const p = path.join(bin, entry)
    if (lstatSync(p).isSymbolicLink()) { if (!existsSync(p)) { rmSync(p); links++ } continue }
    const target = /"\$basedir\/(\.\.\/[^"]+)"/.exec(readFileSync(p, 'utf8'))?.[1]
    if (target && !existsSync(path.join(bin, target))) { rmSync(p); links++ }
  }
}

// Every package left has its dependencies beside it
const missing = []
for (const folder of reached) {
  for (const [name, pkgPath] of packagesIn(path.join(store, folder, 'node_modules'))) {
    if (lstatSync(pkgPath).isSymbolicLink()) continue
    const pkg = JSON.parse(readFileSync(path.join(pkgPath, 'package.json'), 'utf8'))
    const optional = new Set(Object.keys(pkg.optionalDependencies ?? {}))
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (optional.has(dep)) continue
      if (!existsSync(path.join(store, folder, 'node_modules', dep))) missing.push(`${name} (${folder}) needs ${dep}`)
    }
  }
}
if (missing.length) fail(`a package left lost a dependency:\n  ${missing.join('\n  ')}`)

// Every package Slandr's code imports loads from here
const specifiers = new Set()
const scan = (folder) => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const p = path.join(folder, entry.name)
    if (entry.isDirectory()) { if (entry.name !== 'locales' && entry.name !== 'migrations') scan(p); continue }
    if (!entry.name.endsWith('.js')) continue
    // (esbuild's output: an import or export statement at the start of a line, a bare `import "x"`, or `import("x")`)
    const text = readFileSync(p, 'utf8')
    for (const re of [/^(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"'./\s][^"'\s]*)["']/gm, /^import\s*["']([^"'./\s][^"'\s]*)["']/gm, /\bimport\(\s*["']([^"'./\s][^"'\s]*)["']\s*\)/g]) {
      for (const m of text.matchAll(re)) if (!m[1].startsWith('node:')) specifiers.add(m[1])
    }
  }
}
scan(path.join(dir, 'dist'))
if (specifiers.size === 0) fail(`no imports found in ${path.join(dir, 'dist')}: copy the server's dist in first`)
const builtins = new Set((await import('node:module')).builtinModules)
const toLoad = [...specifiers].filter((s) => !builtins.has(s)).sort()
const probe = `for (const s of ${JSON.stringify(toLoad)}) { try { await import(s) } catch (err) { console.error(s + ': ' + err.message); process.exitCode = 1 } }`
const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } })
if (loaded.status !== 0) fail(`a package Slandr imports doesn't load without what was removed:\n${loaded.stderr.trim()}`)

const binaries = spawnSync('find', [store, '-type', 'f', '-name', 'esbuild', '-path', '*@esbuild*'], { encoding: 'utf8' }).stdout.trim()
if (binaries) fail(`esbuild binaries left:\n${binaries}`)
console.log(`prune-deploy: ${before} → ${readdirSync(store).length} packages in .pnpm (${removed.length} removed, ${links} links and commands to them), ${mbBefore} → ${du(modules)} MB; the ${toLoad.length} packages Slandr imports load`)
