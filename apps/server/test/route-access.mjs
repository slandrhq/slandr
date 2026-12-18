// Each route's access guards, kept so a guard can't be dropped or weakened by rewriting test/routes.json (0.10.0, K3).
// test/routes.json is written from the running server (route-guards.test.mjs --write), so a guard swapped for a weaker
// one (requirePermission(MANAGE_SERVER) → requirePermission(VIEW_CHANNEL)) rewrites it and it agrees again.
// test/route-access.json is a checked-in snapshot of every route's access guards (all but the limits below) that only
// grows: `node apps/server/test/route-access.mjs --write` adds new routes and new guards and drops routes that are gone,
// but never takes a guard off a route that still exists. So a route in test/routes.json that has lost a guard the
// snapshot holds fails test/unit/route-guards.test.mjs (and the live route-guards suite), unless GUARD_CHANGES below
// lists it with why. A checked-in snapshot rather than `git show HEAD:…`: CI's checkout is shallow, and HEAD there is
// the commit that rewrote routes.json, so the old guards aren't in it.
// A route whose param is renamed is the same route (matched by method and path with the params' names left out), so it
// keeps the guards it had; a route gone from test/routes.json (removed, or moved to another path) isn't dropped by
// `--write` until ROUTES_REMOVED below lists it with why, so a guard weakened as its route moves shows in review as that
// list's diff (0.10.0 F9a; before, both started the new route with its own guards).
// What it doesn't see: a guard wrapped under a forged guardName (the access matrix catches that one), and a hand edit of
// test/route-access.json, which shows in review as that file's diff.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const SNAPSHOT = path.join(here, 'route-access.json')
const ROUTES = path.join(here, 'routes.json')

/** Guards that limit rather than decide who may: not kept (a rate limit or a disk check comes and goes). */
const LIMITS = [/^rateLimit\(/, /^requireRoom$/, /^memberListLimit$/]
export const tracked = (g) => !LIMITS.some((re) => re.test(g))

/**
 * A guard taken off a route on purpose: { route: 'METHOD /path', guard: the guard the snapshot holds, why }.
 * Each stays while the snapshot holds that guard and the route lacks it; one no longer needed fails, to be taken off.
 */
export const GUARD_CHANGES = []

/**
 * A route taken away, or moved to another path, on purpose: { route: 'METHOD /path' as the snapshot holds it, why }.
 * `--write` drops a route gone from test/routes.json only once it's here; each must be gone and say why.
 */
export const ROUTES_REMOVED = [
  { route: 'POST /api/e2ee/devices/:deviceId/skip', why: '0.10.0 E2 (S12): "Continue without earlier messages" needed nothing and put the device in every encrypted conversation; it became POST /api/e2ee/start-over, behind confirmedRecently' },
]

const key = (r) => `${r.method} ${r.path}`
/** A route's key with its params' names left out: `DELETE /api/x/:a` and `DELETE /api/x/:b` are one route. */
export const shapeOf = (route) => route.replace(/:[^/\s]+/g, ':')
/** Where each snapshot route is now: itself, or the route it became by a param renamed; undefined when it's gone. */
function placesOf(snapshot, routes) {
  const all = new Set(routes.map(key)), byShape = new Map(routes.map((r) => [shapeOf(key(r)), key(r)]))
  return new Map(Object.keys(snapshot).map((route) => [route, all.has(route) ? route : byShape.get(shapeOf(route))]))
}

/** The snapshot test/routes.json would give: each route's tracked guards, in the order they run. */
export function accessOf(routes) {
  return Object.fromEntries(routes.map((r) => [key(r), r.guards.filter(tracked)]).filter(([, g]) => g.length))
}

/**
 * What the snapshot says of the routes: guards lost (not on GUARD_CHANGES), entries on GUARD_CHANGES not needed, and
 * what the snapshot lacks (new routes and guards, routes gone: `--write` adds and drops those).
 */
export function compare(snapshot, routes, changes = GUARD_CHANGES) {
  const now = accessOf(routes), places = placesOf(snapshot, routes)
  const excused = new Set(changes.map((c) => `${c.route} ${c.guard}`))
  const lost = [], used = new Set()
  for (const [was, guards] of Object.entries(snapshot)) {
    const route = places.get(was)
    if (!route) continue
    for (const g of guards) {
      if ((now[route] ?? []).includes(g)) continue
      if (excused.has(`${route} ${g}`)) used.add(`${route} ${g}`)
      else lost.push(`${route}: ${g} (now: ${(now[route] ?? []).join(', ') || 'none'}${route === was ? '' : `; it was ${was}`})`)
    }
  }
  const unneeded = changes.filter((c) => !used.has(`${c.route} ${c.guard}`) || !(c.why?.length > 10)).map((c) => `${c.route} ${c.guard}`)
  const missing = Object.entries(now).flatMap(([route, guards]) => guards.filter((g) => !(snapshot[route] ?? []).includes(g)).map((g) => `${route}: ${g}`))
  const gone = Object.keys(snapshot).filter((route) => !places.get(route))
  return { lost, unneeded, missing, gone }
}

/**
 * Whether `--write` may drop the routes gone from test/routes.json: each must be on ROUTES_REMOVED with why. An entry
 * whose route is still there (or is there by another param's name) is refused too.
 */
export function removals(snapshot, routes, removed = ROUTES_REMOVED) {
  const { gone } = compare(snapshot, routes, [])
  const listed = new Map(removed.map((r) => [r.route, r]))
  const unlisted = gone.filter((route) => !(listed.get(route)?.why?.length > 10))
  const shapes = new Set(routes.map((r) => shapeOf(key(r))))
  const stillThere = removed.filter((r) => shapes.has(shapeOf(r.route))).map((r) => r.route)
  return { unlisted, stillThere }
}

/** The snapshot grown to the routes: new routes and guards added, routes gone dropped, no guard of a route taken off. */
export function grow(snapshot, routes) {
  const now = accessOf(routes), all = new Set(routes.map(key)), next = {}
  // (a route whose param was renamed carries the guards it had under its old name)
  const from = new Map([...placesOf(snapshot, routes)].filter(([was, route]) => route && route !== was).map(([was, route]) => [route, was]))
  for (const route of [...all].sort()) {
    const had = snapshot[route] ?? snapshot[from.get(route)] ?? [], have = now[route] ?? []
    const guards = [...have, ...had.filter((g) => !have.includes(g))]
    if (guards.length) next[route] = guards
  }
  return next
}

/** One route a line, so a changed guard is a one-line diff. */
export const written = (snapshot) => `{
${Object.entries(snapshot).map(([route, guards]) => `  ${JSON.stringify(route)}: ${JSON.stringify(guards)}`).join(',\n')}
}
`

export const readSnapshot = () => JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
export const readRoutes = () => JSON.parse(readFileSync(ROUTES, 'utf8')).routes

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--write')) {
  const before = (() => { try { return readSnapshot() } catch { return {} } })()
  const routes = readRoutes()
  // A route gone is dropped only once ROUTES_REMOVED says why (0.10.0 F9a): moved to another path, its guards would
  // otherwise go with it unseen
  const { unlisted, stillThere } = removals(before, routes)
  if (unlisted.length || stillThere.length) {
    if (unlisted.length) console.error(`not written: these routes are gone from apps/server/test/routes.json; list each on ROUTES_REMOVED in apps/server/test/route-access.mjs with why (removed, or moved: say where, and that its new route keeps the guards):\n  ${unlisted.join('\n  ')}`)
    if (stillThere.length) console.error(`not written: on ROUTES_REMOVED but still a route:\n  ${stillThere.join('\n  ')}`)
    process.exit(1)
  }
  const next = grow(before, routes)
  writeFileSync(SNAPSHOT, written(next))
  const { lost } = compare(next, routes)
  console.log(`wrote ${Object.keys(next).length} routes to apps/server/test/route-access.json`)
  if (lost.length) console.log(`still lost (put each on GUARD_CHANGES in apps/server/test/route-access.mjs with why, or put the guard back):\n  ${lost.join('\n  ')}`)
}
