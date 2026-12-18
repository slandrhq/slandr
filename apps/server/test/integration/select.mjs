// Which browser suites a change touches (0.9.21), for run.mjs's --changed, --rotate and --batch: the parts that need
// nothing running, so select.test.mjs can try them on a made-up map. The map itself (.suite-map.json) is what
// record.mjs saw each suite load and call; run.mjs --record makes it.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

// A file (or a route) more than this share of the suites loaded is wide: the app shell, the stores, the routes every
// page calls. Changing one selects nothing by itself; the smoke set and the rotation are what cover it.
export const WIDE_SHARE = 0.6

// ------------------------------------------------------------------
// What the recorder keeps of a request
// ------------------------------------------------------------------
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
/** A path with its ids folded to :id: a UUID anywhere in a part, a number, or a token with digits in it (an invite's code) */
export function foldPath(p) {
  return p.split('/').map((part) => (UUID.test(part) || /^\d+$/.test(part) || (/\d/.test(part) && /^[A-Za-z0-9_-]{6,}$/.test(part)) ? ':id' : part)).join('/')
}
// Where the API answers (through Vite's proxy at 5173 or the build's at 4173, or straight at 3000)
const API_PATH = /^\/(api|auth|media)(\/|$)/
/** A request's route, "GET /api/servers/:id", or null for anything that isn't the API's */
export function routeOf(method, url) {
  let u
  try { u = new URL(url) } catch { return null }
  if (!API_PATH.test(u.pathname)) return null
  return `${method.toUpperCase()} ${foldPath(u.pathname)}`
}
/**
 * The client source file a request to Vite's dev server fetched, as a path in the repo, or null: /src/... is the
 * client's, /@fs/<absolute path> is a package's (@slandr/shared, @slandr/interface are aliased to their source); Vite's
 * own modules, the pre-bundled dependencies and anything in node_modules are left out, and the query (?t=, ?import) too.
 * A file at the root that the client's public/ holds (a font, a theme's picture) counts as that file.
 */
export function clientFileOf(url, { repo, appOrigin, exists = () => false }) {
  let u
  try { u = new URL(url) } catch { return null }
  if (u.origin !== appOrigin) return null
  let p
  try { p = decodeURIComponent(u.pathname) } catch { return null }
  if (p.includes('/node_modules/') || p.startsWith('/@vite/') || p.startsWith('/@id/') || p.startsWith('/@react-refresh') || API_PATH.test(p) || p.startsWith('/socket.io')) return null
  if (p.startsWith('/@fs/')) {
    const abs = p.slice('/@fs'.length)
    return abs.startsWith(`${repo}/`) ? abs.slice(repo.length + 1) : null
  }
  if (p.startsWith('/src/')) return `apps/client${p}`
  if (p === '/' || p === '/index.html') return 'apps/client/index.html'
  const pub = `apps/client/public${p}`
  return exists(pub) ? pub : null
}

/**
 * What Chromium's JS coverage says of each client file (page.coverage.stopJSCoverage's entries): 'ran' when a
 * function of its own other than the module's top-level body was called, 'idle' when it has such functions and none
 * was, 'data' when it has none (constants, a stylesheet: only loading it can tell, so it counts as run). Vite's own
 * additions to a module (the hot-reload callbacks, React Refresh's registrations, a stylesheet's) aren't the file's.
 */
export function coverageOf(entries, { repo, appOrigin }) {
  const out = new Map()
  for (const entry of entries ?? []) {
    const file = clientFileOf(entry.url, { repo, appOrigin })
    if (!file) continue
    const own = (entry.functions ?? []).filter((f) => {
      const whole = f.ranges?.[0]
      if (!whole) return false
      if (whole.startOffset === 0 && !f.functionName) return false
      return !VITE_ADDED.test(entry.source?.slice(whole.startOffset, whole.endOffset) ?? '')
    })
    const state = !own.length ? 'data' : own.some((f) => f.ranges[0].count > 0) ? 'ran' : 'idle'
    const was = out.get(file)
    out.set(file, was === 'ran' || state === 'ran' ? 'ran' : was === 'data' || state === 'data' ? 'data' : 'idle')
  }
  return out
}
// (React Refresh's signature thunks, `function() { return [useTranslation] }`, run as a component is registered)
const VITE_ADDED = /import\.meta\.hot|RefreshRuntime|__vite__|^function\s*\(\)\s*\{\s*return\s*\[[\w$.,\s]*\];?\s*\}$/

// ------------------------------------------------------------------
// The server's routes, read from its source: which URLs each folder under apps/server/src/routes/ answers
// ------------------------------------------------------------------
const METHODS = /\bfastify\.(get|post|put|patch|delete|head|options|all)\b/g
const escape = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
const WILD = '\u0000'
// The route's path after `fastify.get` (past a type argument like <{ Params: Params }>), or null when it's a name
// this file doesn't give a plain string to
function pathAfter(src, at, consts) {
  let i = at
  while (/\s/.test(src[i])) i++
  if (src[i] === '<') {
    let depth = 0
    for (; i < src.length; i++) {
      if (src[i] === '<') depth++
      else if (src[i] === '>' && src[i - 1] !== '=') { depth--; if (depth === 0) { i++; break } }
    }
    while (/\s/.test(src[i])) i++
  }
  if (src[i] !== '(') return undefined
  i++
  while (/\s/.test(src[i])) i++
  const q = src[i]
  if (q === "'" || q === '"' || q === '`') {
    const end = src.indexOf(q, i + 1)
    if (end < 0) return null
    const raw = src.slice(i + 1, end)
    return q === '`' ? raw.replace(/\$\{\s*([\w$]+)?[^}]*\}/g, (_, name) => consts[name] ?? WILD) : raw
  }
  const name = src.slice(i).match(/^[A-Za-z_$][\w$]*/)?.[0]
  return name && consts[name] !== undefined ? consts[name] : null
}
const toRe = (full) => new RegExp(`^${full.split(WILD).map((piece) => escape(piece).replace(/:\w+/g, '[^/]+').replace(/\\\*|\*/g, '.*')).join('.*')}/?$`)
function filesUnder(folder) {
  const out = []
  for (const e of readdirSync(folder, { withFileTypes: true })) {
    const p = path.join(folder, e.name)
    if (e.isDirectory()) out.push(...filesUnder(p))
    else if (/\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
/**
 * { folder: [{ method, path, re }] } for every folder under apps/server/src/routes/: each route its files define, at
 * the prefix app.ts registers the plugin it's in at. A route in a function app.ts doesn't register itself (badges'
 * routes, made for each of its scopes) gets every prefix the folder's plugins have: more than it answers, never less;
 * a path given by a name the file doesn't define is taken as everything under the prefix. (read and list stand in for the
 * disk in select.test.mjs.)
 */
export function routeTable(repo, { read = (f) => readFileSync(f, 'utf8'), list = filesUnder } = {}) {
  const src = path.join(repo, 'apps/server/src')
  const app = read(path.join(src, 'app.ts'))
  // app.ts's names for the route plugins: which file each comes from, and as what
  const imported = {}
  for (const m of app.matchAll(/import\s+([\w$\s,{}]+?)\s+from\s+'\.\/(routes\/[^']*)\.js'/g)) {
    const file = path.join(src, `${m[2]}.ts`)
    const def = m[1].match(/^\s*([\w$]+)/)?.[1]
    if (def) imported[def] = { file, as: 'default' }
    for (const one of (m[1].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
      const [name, local = name] = one.split(/\s+as\s+/)
      imported[local] = { file, as: name }
    }
  }
  const atFile = {}
  const atDir = {}
  for (const m of app.matchAll(/\.register\(\s*([\w$]+)\s*(?:,\s*\{([^}]*)\})?\s*\)/g)) {
    const from = imported[m[1]]
    if (!from) continue
    const prefix = m[2]?.match(/prefix:\s*['"`]([^'"`]*)['"`]/)?.[1] ?? ''
    ;((atFile[from.file] ??= {})[from.as] ??= new Set()).add(prefix)
    ;(atDir[path.relative(path.join(src, 'routes'), from.file).split(path.sep)[0]] ??= new Set()).add(prefix)
  }
  const table = {}
  for (const [dir, all] of Object.entries(atDir)) {
    const routes = []
    let files = []
    try { files = list(path.join(src, 'routes', dir)) } catch { /* a folder gone */ }
    for (const file of files) {
      const code = read(file)
      const consts = {}
      for (const m of code.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])([^'"`$]*)\2/g)) consts[m[1]] = m[3]
      const def = code.match(/^export\s+default\s+([\w$]+)\s*$/m)?.[1]
      // The top-level functions and constants, in order: a route belongs to the last one before it
      const decls = [...code.matchAll(/^(export\s+(default\s+)?)?(const|let|async\s+function|function)\s+([\w$]+)/gm)].map((m) => ({ at: m.index, name: m[4], isDefault: !!m[2] }))
      for (const m of code.matchAll(METHODS)) {
        const p = pathAfter(code, m.index + m[0].length, consts)
        if (p === undefined) continue
        const owner = decls.filter((d) => d.at < m.index).pop()
        const own = atFile[file] ?? {}
        const set = (owner && (own[owner.name] ?? ((owner.isDefault || owner.name === def) && own.default))) || all
        for (const prefix of set) {
          const full = p === null ? (prefix ? `${prefix}/${WILD}` : null) : p === '/' || p === '' ? prefix || '/' : `${prefix}${p}`
          if (full === null) continue
          routes.push({ method: m[1].toUpperCase(), path: full.replaceAll(WILD, '*'), re: toRe(full) })
        }
      }
    }
    table[dir] = routes
  }
  return table
}
const sameMethod = (route, recorded) => route.method === 'ALL' || route.method === recorded || (route.method === 'GET' && recorded === 'HEAD')
/** Does a recorded "GET /api/servers/:id" fall under this route? */
export function calls(route, recorded) {
  const at = recorded.indexOf(' ')
  return sameMethod(route, recorded.slice(0, at)) && route.re.test(recorded.slice(at + 1))
}

// ------------------------------------------------------------------
// The choice
// ------------------------------------------------------------------
const SUITE = /^apps\/server\/test\/integration\/(browser[^/]*\.test\.mjs)$/
/**
 * What a change selects, from the map. changed: the repo's paths that differ (browser suites included by the caller,
 * which git can't see); suites: the browser suites there are now. A suite's files are what ran in its Chromium
 * recording (`ran`: a file loaded only to sit there, like the pages the shell imports and never draws, isn't the
 * suite's), else what it loaded in any engine. Returns { picked: Map(suite → [reasons]), wide, quiet (what no suite
 * runs, loads or calls), ignored, unknown (files new since the map: not in its `known`), mapSuites }.
 */
export function choose({ map, changed, suites, routes = {}, wideShare = WIDE_SHARE }) {
  const recorded = Object.entries(map?.suites ?? {})
  const n = recorded.length
  const tooMany = (count) => count > wideShare * n
  const add = (into, f, suite) => (into.get(f) ?? into.set(f, new Set()).get(f)).add(suite)
  // file → the suites that ran it (Chromium's `ran`, else loaded), and → the suites that loaded it at all
  const loaders = new Map()
  const loadedBy = new Map()
  const callers = new Map()
  for (const [suite, byEngine] of recorded) {
    const seen = new Set()
    for (const rec of Object.values(byEngine)) {
      for (const f of rec.loaded ?? rec.files ?? []) add(loadedBy, f, suite)
      for (const r of rec.routes ?? []) seen.add(r)
    }
    const ran = byEngine.chromium?.ran
    for (const f of Array.isArray(ran) ? ran : Object.values(byEngine).flatMap((rec) => rec.loaded ?? rec.files ?? [])) add(loaders, f, suite)
    callers.set(suite, seen)
  }
  // The client's and the packages' files when the map was recorded: one of them no suite loaded is no suite's, one not
  // among them is new
  const known = Array.isArray(map?.known) ? new Set(map.known) : null
  const now = new Set(suites)
  const picked = new Map()
  const pick = (suite, why) => { if (now.has(suite)) (picked.get(suite) ?? picked.set(suite, []).get(suite)).push(why) }
  const wide = [], quiet = [], ignored = [], unknown = []
  for (const file of changed) {
    const suite = file.match(SUITE)?.[1]
    if (suite) { if (now.has(suite)) pick(suite, 'itself changed'); continue }
    // Words and scripts: CI checks them (the locale checks, the scripts' own tests)
    if (/(^|\/)locales\//.test(file) || /(^|\/)scripts\//.test(file)) { ignored.push([file, 'CI checks it']); continue }
    // Shared by every suite: their helpers, the fixtures
    if (/^apps\/server\/test\/integration\/(helpers\.mjs|fixtures\/)/.test(file)) { wide.push([file, 'every suite uses it']); continue }
    // Not the app the suites drive: the docs, the desktop app, deploy and docker files, the API suites (CI), the unit tests
    if (!/^(apps\/client\/|apps\/server\/|packages\/)/.test(file) || /^apps\/(client|server)\/test\//.test(file) || /^packages\/[^/]+\/test\//.test(file)) { ignored.push([file, 'not what the browser suites run']); continue }
    const route = file.match(/^apps\/server\/src\/routes\/([^/]+)\//)?.[1]
    if (route) {
      const table = routes[route]
      if (!table?.length) { wide.push([file, 'routes the map can\'t place']); continue }
      if (n === 0) { wide.push([file, 'no map']); continue }
      const chosen = new Set()
      const many = []
      for (const r of table) {
        const by = [...callers].filter(([, seen]) => [...seen].some((rec) => calls(r, rec))).map(([s]) => s)
        if (tooMany(by.length)) many.push(`${r.method} ${r.path}`)
        else for (const s of by) chosen.add(s)
      }
      if (chosen.size) for (const s of chosen) pick(s, `calls its routes: ${file}`)
      else if (many.length) wide.push([file, `only routes most suites call (${many.slice(0, 2).join(', ')}${many.length > 2 ? ', …' : ''})`])
      else quiet.push([file, 'no browser suite calls its routes'])
      continue
    }
    // The rest of the server (lib, db, the socket, plugins, its migrations and package): shared by everything
    if (file.startsWith('apps/server/')) { wide.push([file, 'shared server code']); continue }
    if (n === 0) { wide.push([file, 'no map']); continue }
    const by = loaders.get(file)
    const servable = /^(apps\/client\/(src|public)\/|apps\/client\/index\.html$|packages\/[^/]+\/src\/)/.test(file)
    // The client's build and settings (its package, Vite's and Tailwind's config), a package's: under everything
    if (!by && !servable) { wide.push([file, 'build or settings']); continue }
    if (by) {
      if (tooMany(by.size)) wide.push([file, `used by ${by.size} of ${n} suites`])
      else for (const s of by) pick(s, `uses ${file}`)
      continue
    }
    if (loadedBy.has(file)) { quiet.push([file, `loaded by ${loadedBy.get(file).size} suites, run by none`]); continue }
    if (known?.has(file)) { quiet.push([file, 'no browser suite loads it']); continue }
    // New since the map was made: the suites that load its folder's files, if they're few
    unknown.push(file)
    const isSource = /^(apps\/client\/src\/|packages\/[^/]+\/src\/)/.test(file)
    const folder = `${path.posix.dirname(file)}/`
    const near = new Set()
    if (isSource) for (const [f, set] of loaders) if (f.startsWith(folder)) for (const s of set) near.add(s)
    if (near.size && !tooMany(near.size)) for (const s of near) pick(s, `new to the map, near ${folder}`)
    else wide.push([file, near.size ? `new to the map, its folder loaded by ${near.size} of ${n} suites` : 'new to the map, no suite loads its folder'])
  }
  return { picked, wide, quiet, ignored, unknown, mapSuites: n }
}

// ------------------------------------------------------------------
// The rotation: every browser suite outside the smoke set in four fixed groups, one group a batch check
// ------------------------------------------------------------------
export const GROUPS = 4
/**
 * The groups, kept from `saved` ({ groups, next }) when there is one: a suite gone is dropped, a new one joins the
 * lightest group, so the groups stay the same from one batch to the next and each suite comes round every four.
 * Without `saved`, made fresh: the longest first, each into the lightest group so far.
 */
export function rotation(files, timeOf, saved) {
  const want = new Set(files)
  const ok = Array.isArray(saved?.groups) && saved.groups.length === GROUPS && saved.groups.every(Array.isArray)
  const groups = ok ? saved.groups.map((g) => g.filter((f) => want.has(f))) : Array.from({ length: GROUPS }, () => [])
  const placed = new Set(groups.flat())
  const load = groups.map((g) => g.reduce((t, f) => t + timeOf(f), 0))
  const rest = files.filter((f) => !placed.has(f)).sort((a, b) => timeOf(b) - timeOf(a) || a.localeCompare(b))
  for (const f of rest) {
    const i = load.indexOf(Math.min(...load))
    groups[i].push(f)
    load[i] += timeOf(f)
  }
  for (const g of groups) g.sort()
  const next = ok && Number.isInteger(saved.next) && saved.next >= 0 ? saved.next % GROUPS : 0
  return { groups, next, load }
}

// ------------------------------------------------------------------
// Folding the recorder's files into the map
// ------------------------------------------------------------------
/** The map with each recording in `folder` in it, replacing what the map had for that suite and engine */
export function fold(map, folder, { commit = null } = {}) {
  const out = { ...map, suites: { ...(map?.suites ?? {}) } }
  const merged = {}
  let names
  try { names = readdirSync(folder).filter((f) => f.endsWith('.json')) } catch { return { map: out, folded: [] } }
  for (const name of names) {
    let rec
    try { rec = JSON.parse(readFileSync(path.join(folder, name), 'utf8')) } catch { continue }
    if (!rec?.suite || !rec?.engine) continue
    const key = `${rec.suite}\u0000${rec.engine}`
    const into = (merged[key] ??= { suite: rec.suite, engine: rec.engine, loaded: new Set(), ran: new Set(), covered: undefined, routes: new Set(), recorded: null, commit: null })
    for (const f of rec.loaded ?? rec.files ?? []) into.loaded.add(f)
    // What ran, from Chromium's coverage: kept only if every part of the suite has it
    if (Array.isArray(rec.ran) && into.covered !== false) { into.covered = true; for (const f of rec.ran) into.ran.add(f) }
    else into.covered = false
    for (const r of rec.routes ?? []) into.routes.add(r)
    const when = rec.recorded ?? (() => { try { return statSync(path.join(folder, name)).mtime.toISOString() } catch { return null } })()
    if (!into.recorded || (when && when > into.recorded)) into.recorded = when
    into.commit = rec.commit ?? into.commit ?? commit
  }
  const folded = []
  for (const m of Object.values(merged)) {
    out.suites[m.suite] = { ...(out.suites[m.suite] ?? {}), [m.engine]: { recorded: m.recorded, commit: m.commit, loaded: [...m.loaded].sort(), ...(m.covered && { ran: [...m.ran].sort() }), routes: [...m.routes].sort() } }
    folded.push(`${m.suite}:${m.engine}`)
  }
  return { map: out, folded }
}
/** The oldest recording in the map, { recorded, commit }, for the summary */
export function oldest(map) {
  let at = null
  for (const byEngine of Object.values(map?.suites ?? {})) for (const rec of Object.values(byEngine)) if (rec.recorded && (!at || rec.recorded < at.recorded)) at = rec
  return at
}
