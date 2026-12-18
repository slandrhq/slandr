// The route inventory against the running server (0.10.0, K2 A2). apps/server/test/routes.json is every route the server
// registers with its guards' names in the order they run (HEAD, answered by its GET, and plugins' routes left out), and
// test/unit/route-guards.test.mjs holds it to lib/openRoutes.ts without a server. Here:
//   1. the server's own list (GET /api/test/routes, ROUTES_TEST_ENDPOINTS=on) equals test/routes.json, so the file can't
//      fall behind the code: a route added, removed or guarded differently fails, naming it;
//   1b. (K3) neither the file nor the server's list has lost an access guard test/route-access.json holds (a guard
//      swapped for a weaker one, the file rewritten), unless route-access.mjs' GUARD_CHANGES says why;
//   2. the signed-out sweep: every route not on OPEN_ROUTES, asked once with no cookie (made-up ids, `{}` for a write),
//      answers 401. A 429 counts only for a route whose guards put a rateLimit(...) before its sign-in guard; any other
//      429 is the API's per-address ceiling (RATE_LIMITS=on), waited out and asked again, and said.
// After changing a route's guards on purpose:
//   node apps/server/test/integration/route-guards.test.mjs --write     (against a server with ROUTES_TEST_ENDPOINTS=on)
// Only signed-out requests, which change nothing; no account is made.
import { readFileSync, writeFileSync } from 'node:fs'
import { check, finish, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'
import { CONDITIONAL_ROUTES, OPEN_ROUTES, TEST_ONLY_ROUTES, signsIn } from '../../src/lib/openRoutes.ts'
import { compare, readSnapshot } from '../route-access.mjs'

const FILE = `${REPO}/apps/server/test/routes.json`
const WRITE = process.argv.includes('--write')
const key = (r) => `${r.method} ${r.path}`
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method < b.method ? -1 : a.method > b.method ? 1 : 0)

/** What the inventory keeps of the server's list: no HEAD, no loaded plugin's own routes, sorted by path then method. */
const pluginsOf = (answer) => answer?.plugins ?? []
const pluginRoute = (url, plugins) => plugins.some((name) => url === `/api/plugins/${name}` || url.startsWith(`/api/plugins/${name}/`))
const inventory = (answer) => answer.routes
  .filter((r) => r.method !== 'HEAD' && !pluginRoute(r.url, pluginsOf(answer)))
  .map((r) => ({ method: r.method, path: r.url, guards: r.guards }))
  .sort(byPath)
/** The file: one route a line, so a changed guard is a one-line diff. */
const written = (routes) => `{
  "note": "Every route the server registers, with its guards' names in the order they run (HEAD and plugins' routes left out). Written by: node apps/server/test/integration/route-guards.test.mjs --write. Held to lib/openRoutes.ts by test/unit/route-guards.test.mjs.",
  "routes": [
${routes.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}
  ]
}
`

const listed = await fetch(`${BASE}/api/test/routes`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
// Routes a server registers only with a test flag or a setting on (lib/openRoutes.ts): one without them may lack them,
// and the file keeps them. Whether voice is on, the server says (GET /api/instance's voiceEnabled).
// (0.10.0, K3: a failed read of it isn't taken for voice off in CI, where that would forgive the voice route's absence)
const voiceRead = await fetch(`${BASE}/api/instance`).then((r) => (r.ok ? r.json() : null)).then((j) => (j?.instance ? !!j.instance.voiceEnabled : null)).catch(() => null)
if (voiceRead === null && process.env.CI) check('GET /api/instance answers, so whether voice is on is known (CI)', true, false)
const voiceOn = !!voiceRead
const settings = { VOICE: voiceOn }
const maybeAbsent = new Set([...TEST_ONLY_ROUTES.map(([method, path]) => `${method} ${path}`),
  ...CONDITIONAL_ROUTES.filter(([, , setting]) => !settings[setting]).map(([method, path]) => `${method} ${path}`)])
if (WRITE) {
  if (!listed?.routes?.[0]?.guards) {
    console.error('The server lists no routes with their guards: start it with ROUTES_TEST_ENDPOINTS=on (on outside production)')
    process.exit(2)
  }
  const routes = inventory(listed)
  // a test-only or conditional route this server lacks stays as the file had it
  const before = (() => { try { return JSON.parse(readFileSync(FILE, 'utf8')).routes } catch { return [] } })()
  const have = new Set(routes.map(key))
  const keptOver = before.filter((r) => maybeAbsent.has(key(r)) && !have.has(key(r)))
  const all = [...routes, ...keptOver].sort(byPath)
  writeFileSync(FILE, written(all))
  console.log(`wrote ${all.length} routes to apps/server/test/routes.json${keptOver.length ? ` (${keptOver.map(key).join(', ')} kept from the file: this server doesn't register it)` : ''}`)
  process.exit(0)
}

const kept = JSON.parse(readFileSync(FILE, 'utf8')).routes

// ------------------------------------------------------------ 1. the file is what the server registers
// In CI the endpoint is on (ci.yml), so a server that doesn't answer fails here rather than turning the check off
let live = null
if (!listed && process.env.CI) check('the server lists its routes (ROUTES_TEST_ENDPOINTS=on, as CI sets)', true, false)
else if (!listed) console.log('SKIP the comparison with the server: it lists no routes (ROUTES_TEST_ENDPOINTS=on); the sweep reads test/routes.json')
else {
  live = inventory(listed)
  const liveBy = new Map(live.map((r) => [key(r), r])), keptBy = new Map(kept.map((r) => [key(r), r]))
  // a test-only route may be missing from a server without its flag, a conditional one without its setting
  const added = live.filter((r) => !keptBy.has(key(r))).map(key)
  const removed = kept.filter((r) => !liveBy.has(key(r)) && !maybeAbsent.has(key(r))).map(key)
  const reguarded = live.filter((r) => keptBy.has(key(r)) && JSON.stringify(keptBy.get(key(r)).guards) !== JSON.stringify(r.guards))
    .map((r) => `${key(r)}: ${keptBy.get(key(r)).guards.join(', ') || '(none)'} → ${r.guards.join(', ') || '(none)'}`)
  const same = !added.length && !removed.length && !reguarded.length
  if (!same) {
    console.log('test/routes.json is not what the server registers:')
    for (const r of added) console.log(`  added: ${r}`)
    for (const r of removed) console.log(`  removed: ${r}`)
    for (const r of reguarded) console.log(`  re-guarded: ${r}`)
    console.log('  If that was meant: node apps/server/test/integration/route-guards.test.mjs --write, and commit the file with the change')
  }
  check(`test/routes.json is the server's ${live.length} routes, each with its guards`, { added: [], removed: [], reguarded: [] }, { added, removed, reguarded })
  // HEAD: Fastify answers each with its GET's handler, and so its GET's guards (a prefix's own route, `/`, gets a HEAD
  // at both /api/servers and /api/servers/, and one GET in the list)
  const gets = new Map(listed.routes.filter((r) => r.method === 'GET').map((r) => [r.url, r.guards]))
  const heads = listed.routes.filter((r) => r.method === 'HEAD' && !pluginRoute(r.url, pluginsOf(listed)))
  check(`each of the ${heads.length} HEAD routes has its GET, with the same guards`, [],
    heads.filter((h) => JSON.stringify(gets.get(h.url) ?? gets.get(h.url.replace(/(.)\/$/, '$1'))) !== JSON.stringify(h.guards)).map((h) => h.url))
  check('…the server names its guards (requireAuth, requirePermission(…))', true,
    live.some((r) => r.guards.includes('requireAuth')) && live.some((r) => r.guards.some((g) => /^requirePermission\([A-Z_|]+\)$/.test(g))))
}

// ------------------------------------------------------------ 1b. no access guard lost (0.10.0, K3)
// The comparison above agrees again once the file is rewritten; the snapshot only grows (route-access.mjs)
{
  const snapshot = readSnapshot()
  const lost = [...new Set([...compare(snapshot, kept).lost, ...(live ? compare(snapshot, live).lost : [])])]
  if (lost.length) console.log('  If a guard was taken off on purpose: list it on GUARD_CHANGES in apps/server/test/route-access.mjs with why')
  check(`no route has lost an access guard test/route-access.json holds (${Object.keys(snapshot).length} routes kept)`, [], lost)
}

// ------------------------------------------------------------ 2. the signed-out sweep
const open = new Set(OPEN_ROUTES.map(([method, path]) => `${method} ${path}`))
const guarded = (live ?? kept).filter((r) => !open.has(key(r)))
const NIL = '00000000-0000-0000-0000-000000000000'
const urlOf = (path) => path.replace(/:[A-Za-z]+/g, NIL).replace(/\*/g, 'x')
/** Whether a rateLimit(...) runs before the route's first sign-in guard (so a 429 is its refusal too). */
const limitFirst = (r) => {
  const at = r.guards.findIndex(signsIn)
  return r.guards.slice(0, at < 0 ? r.guards.length : at).some((g) => g.startsWith('rateLimit('))
}
const ask = (r) => fetch(`${BASE}${urlOf(r.path)}`, {
  method: r.method, redirect: 'manual',
  headers: { Origin: ORIGIN, 'Accept-Language': 'en', ...(r.method !== 'GET' && { 'Content-Type': 'application/json' }) },
  ...(r.method !== 'GET' && { body: '{}' }),
})

const answers = new Map()
const hits = []
const started = Date.now()
for (const r of guarded) {
  let res = await ask(r)
  // The per-address ceiling (only with RATE_LIMITS=on): waited out (a second past what Retry-After says, which counts
  // whole seconds), then asked again; never taken for a refusal
  for (let tries = 0; res.status === 429 && !limitFirst(r) && tries < 3; tries++) {
    const wait = Math.min(65, Number(res.headers.get('retry-after')) || 5) + 1
    hits.push(`${key(r)} after ${answers.size} (Retry-After ${res.headers.get('retry-after')})`)
    await res.body?.cancel()
    await sleep(wait * 1000)
    res = await ask(r)
  }
  answers.set(key(r), { route: r, status: res.status })
  await res.body?.cancel()
}
const seconds = ((Date.now() - started) / 1000).toFixed(1)
if (hits.length) console.log(`NOTE  the sweep met the API's per-address ceiling ${hits.length} time(s) (RATE_LIMITS=on), waited each out and asked again: ${hits.join('; ')}`)
const statuses = {}
for (const { status } of answers.values()) statuses[status] = (statuses[status] ?? 0) + 1
console.log(`the sweep: ${guarded.length} routes in ${seconds} s, answers ${JSON.stringify(statuses)}`)
const wrong = [...answers.values()].filter(({ route, status }) => !(status === 401 || (status === 429 && limitFirst(route))))
check(`every one of the ${guarded.length} routes not on OPEN_ROUTES answers 401 signed out (429 only behind a limit of its own)`, [],
  wrong.map(({ route, status }) => `${key(route)} → ${status} [${route.guards.join(', ') || 'no guard'}]`))
check('…as many 401s as routes with a sign-in guard before any limit', guarded.filter((r) => !limitFirst(r)).length,
  [...answers.values()].filter((a) => a.status === 401).length)
// The sweep itself tells an open route apart: one OPEN_ROUTES has, asked the same way, isn't refused
const instance = await ask({ method: 'GET', path: '/api/instance' })
check('…while an open route, asked the same way, answers (GET /api/instance: 200)', 200, instance.status)
await instance.body?.cancel()
await finish()
