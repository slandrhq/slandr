// The route inventory (0.10.0, K2 A2): every route in test/routes.json (the server's routes with their guards' names,
// written and checked against the running server by test/integration/route-guards.test.mjs) has a sign-in guard
// (lib/openRoutes.ts' SIGN_IN_GUARDS) or is on OPEN_ROUTES with why; every OPEN_ROUTES entry is still a route and
// still open; every guard has a name, so the file says what guards a route; and (K3) no route has lost an access guard
// test/route-access.json holds, unless route-access.mjs' GUARD_CHANGES says why. No server here: CI's test:unit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONDITIONAL_ROUTES, OPEN_ROUTES, SIGN_IN_GUARDS, TEST_ONLY_ROUTES, signsIn } from '../../src/lib/openRoutes.ts'
import { OPEN_AUTH_PATHS } from '../../src/lib/authPaths.ts'
import { GUARD_CHANGES, ROUTES_REMOVED, compare, grow, readSnapshot, removals } from '../route-access.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const { routes } = JSON.parse(readFileSync(path.join(here, '../routes.json'), 'utf8'))
const key = (method, p) => `${method} ${p}`
const open = new Map(OPEN_ROUTES.map(([method, p, why, flag]) => [key(method, p), { why, flag }]))

/** What the gate says of a list of routes: those with no sign-in guard that aren't open, and unnamed guards. */
function problems(list) {
  return {
    unguarded: list.filter((r) => !r.guards.some(signsIn) && !open.has(key(r.method, r.path))).map((r) => key(r.method, r.path)),
    unnamed: list.filter((r) => r.guards.some((g) => !g || ['preHandler', 'onRequest', 'preValidation', 'anonymous'].includes(g))).map((r) => key(r.method, r.path)),
  }
}

test('every route has a sign-in guard or is on OPEN_ROUTES, and every guard has a name', () => {
  assert.ok(routes.length > 500, `test/routes.json has ${routes.length} routes`)
  assert.deepEqual(problems(routes), { unguarded: [], unnamed: [] },
    'a route with no sign-in guard (requireAuth, …) and not on lib/openRoutes.ts\' OPEN_ROUTES, or a guard with no name (name it: middleware/guardName.ts)')
})

test('every OPEN_ROUTES entry is a route, still has no sign-in guard, and says why', () => {
  const byKey = new Map(routes.map((r) => [key(r.method, r.path), r]))
  for (const [k, { why }] of open) {
    assert.ok(byKey.has(k), `${k} is on OPEN_ROUTES but not in test/routes.json: take it off`)
    assert.ok(!byKey.get(k).guards.some(signsIn), `${k} has a sign-in guard now: take it off OPEN_ROUTES`)
    assert.ok(why.length > 10, `${k} says why it is open`)
  }
  assert.equal(open.size, OPEN_ROUTES.length, 'no route twice on OPEN_ROUTES')
})

test('the test-only routes are in the file, with the flags that make them', () => {
  const byKey = new Set(routes.map((r) => key(r.method, r.path)))
  for (const [method, p, flag] of TEST_ONLY_ROUTES) {
    assert.ok(byKey.has(key(method, p)), `${key(method, p)} in test/routes.json`)
    assert.match(flag, /^[A-Z]+_TEST_ENDPOINTS$/)
    if (open.has(key(method, p))) assert.equal(open.get(key(method, p)).flag, flag)
  }
  for (const [k, { flag }] of open) if (flag) assert.ok(TEST_ONLY_ROUTES.some(([m, p]) => key(m, p) === k), `${k} has a flag: in TEST_ONLY_ROUTES too`)
})

test('the routes a setting decides are in the file, so a server without the setting keeps them there', () => {
  const byKey = new Set(routes.map((r) => key(r.method, r.path)))
  for (const [method, p, setting] of CONDITIONAL_ROUTES) assert.ok(byKey.has(key(method, p)), `${key(method, p)} (${setting}) in test/routes.json`)
})

test('the file is the inventory as written: sorted by path then method, no HEAD, no test plugin\'s route, each once', () => {
  const keys = routes.map((r) => key(r.method, r.path))
  assert.equal(new Set(keys).size, keys.length, 'a route twice')
  // (a loaded plugin's routes are left out by name; CI loads the test plugin)
  assert.equal(routes.filter((r) => r.method === 'HEAD' || r.path.startsWith('/api/plugins/test-plugin')).length, 0)
  const sorted = [...routes].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method < b.method ? -1 : 1))
  assert.deepEqual(routes.map((r) => key(r.method, r.path)), sorted.map((r) => key(r.method, r.path)))
  for (const r of routes) assert.ok(Array.isArray(r.guards) && Object.keys(r).join() === 'method,path,guards', key(r.method, r.path))
})

test('the sign-in guards are middleware\'s, and a local check isn\'t one', () => {
  assert.deepEqual([...SIGN_IN_GUARDS], ['requireAuth', 'requireSignedIn', 'requireInstanceAdmin', 'requireCreator', 'requireInstancePermission(*)'])
  for (const g of ['requireAuth', 'requireSignedIn', 'requireInstanceAdmin', 'requireCreator', 'requireInstancePermission(MANAGE_EMAIL)']) assert.equal(signsIn(g), true, g)
  for (const g of ['requireMember', 'requireMembership', 'requirePermission(MANAGE_ROLES)', 'requireOwner', 'requirePerson', 'searchReaders', 'rateLimit(upload)', '',
    "requireAuth(not the middleware's)", "requireInstancePermission(MANAGE_EMAIL)(not the middleware's)"]) assert.equal(signsIn(g), false, g)
})

test('a made-up route with no guard, one with only requireMember, and an unnamed guard are each caught', () => {
  assert.deepEqual(problems([
    { method: 'GET', path: '/api/servers/:serverId/secret', guards: [] },
    { method: 'PATCH', path: '/api/servers/:serverId', guards: ['requireMember', 'requirePermission(MANAGE_SERVER)'] },
    { method: 'POST', path: '/api/servers/:serverId/thing', guards: ['requireAuth', ''] },
    { method: 'POST', path: '/api/servers/:serverId/other', guards: ['requireAuth', 'preHandler'] },
  ]), {
    unguarded: ['GET /api/servers/:serverId/secret', 'PATCH /api/servers/:serverId'],
    unnamed: ['POST /api/servers/:serverId/thing', 'POST /api/servers/:serverId/other'],
  })
})

test('Better Auth\'s catch-all is one entry each way, its paths lib/authPaths.ts\' to say', () => {
  assert.ok(open.has('GET /api/auth*') && open.has('POST /api/auth*'))
  assert.match(open.get('GET /api/auth*').why, /OPEN_AUTH_PATHS/)
  assert.ok(OPEN_AUTH_PATHS.length > 10)
})

// (0.10.0, K3) A guard swapped for a weaker one rewrites test/routes.json and the comparison with the server agrees
// again; test/route-access.json keeps each route's access guards and only grows, so the loss shows here
test('no route has lost an access guard test/route-access.json holds (unless GUARD_CHANGES says why), and the snapshot is current', () => {
  const { lost, unneeded, missing, gone } = compare(readSnapshot(), routes)
  assert.deepEqual(lost, [], 'a route lost an access guard: put it back, or list it on GUARD_CHANGES in apps/server/test/route-access.mjs with why')
  assert.deepEqual(unneeded, [], 'a GUARD_CHANGES entry that no longer excuses anything, or says no why: take it off')
  assert.deepEqual({ missing, gone }, { missing: [], gone: [] }, 'test/route-access.json is behind test/routes.json: node apps/server/test/route-access.mjs --write')
  for (const c of GUARD_CHANGES) assert.ok(c.why.length > 10, `${c.route} ${c.guard} says why`)
  // (0.10.0 F9a) each route on ROUTES_REMOVED is gone and says why
  assert.deepEqual(removals(readSnapshot(), routes), { unlisted: [], stillThere: [] }, 'a route on ROUTES_REMOVED is still a route, or one gone isn\'t listed')
  for (const r of ROUTES_REMOVED) assert.ok(r.why?.length > 10, `${r.route} says why it went`)
})

// The reader's plants p1 and p2 (0.10.0 K3, fixed in F9a): a guard weakened on a route that also moves to another path,
// or whose param is renamed, with test/routes.json and test/route-access.json both rewritten. Before, the moved route
// was dropped and the renamed one started afresh, each with only its weakened guards, and everything agreed.
test('a route moved to another path can\'t be dropped from the snapshot unless ROUTES_REMOVED says why (p1)', () => {
  const snap = { 'GET /api/servers/:serverId/invites/vanity': ['requireAuth', 'requirePermission(MANAGE_SERVER)'], 'GET /api/x': ['requireAuth'] }
  const moved = [
    { method: 'GET', path: '/api/servers/:serverId/invites/vanity2', guards: ['requireAuth', 'requirePermission(VIEW_CHANNEL)'] },
    { method: 'GET', path: '/api/x', guards: ['requireAuth'] },
  ]
  assert.deepEqual(removals(snap, moved, []), { unlisted: ['GET /api/servers/:serverId/invites/vanity'], stillThere: [] })
  assert.deepEqual(removals(snap, moved, [{ route: 'GET /api/servers/:serverId/invites/vanity', why: 'short' }]).unlisted, ['GET /api/servers/:serverId/invites/vanity'])
  const why = 'moved to /vanity2 with the rest of the vanity routes; it keeps Manage server'
  assert.deepEqual(removals(snap, moved, [{ route: 'GET /api/servers/:serverId/invites/vanity', why }]), { unlisted: [], stillThere: [] })
  // …and an entry for a route that's still there (by any param's name) is refused
  assert.deepEqual(removals(snap, moved, [{ route: 'GET /api/x', why }]).stillThere, ['GET /api/x'])
})

test('a route whose param is renamed keeps the guards it had: one weakened with it is caught (p2)', () => {
  const snap = { 'DELETE /api/servers/:serverId/emoji/:emojiId': ['requireAuth', 'requirePermission(MANAGE_EMOJI)'] }
  const renamed = [{ method: 'DELETE', path: '/api/servers/:serverId/emoji/:eid', guards: ['requireAuth', 'requirePermission(VIEW_CHANNEL)'] }]
  const r = compare(snap, renamed, [])
  assert.deepEqual(r.lost, ['DELETE /api/servers/:serverId/emoji/:eid: requirePermission(MANAGE_EMOJI) (now: requireAuth, requirePermission(VIEW_CHANNEL); it was DELETE /api/servers/:serverId/emoji/:emojiId)'])
  assert.deepEqual(r.gone, [])
  assert.deepEqual(removals(snap, renamed, []), { unlisted: [], stillThere: [] })
  // growing carries the old guards to the new name, so --write can't hide it
  const grown = grow(snap, renamed)
  assert.deepEqual(grown, { 'DELETE /api/servers/:serverId/emoji/:eid': ['requireAuth', 'requirePermission(VIEW_CHANNEL)', 'requirePermission(MANAGE_EMOJI)'] })
  assert.equal(compare(grown, renamed, []).lost.length, 1)
  // renamed with its guards kept: nothing lost, and the snapshot just takes the new name
  const kept = [{ method: 'DELETE', path: '/api/servers/:serverId/emoji/:eid', guards: ['requireAuth', 'requirePermission(MANAGE_EMOJI)'] }]
  assert.deepEqual(compare(snap, kept, []).lost, [])
  assert.deepEqual(Object.keys(grow(snap, kept)), ['DELETE /api/servers/:serverId/emoji/:eid'])
})

test('a guard weakened, dropped, or a sign-in guard lost is caught; a route gained or a guard added grows the snapshot; GUARD_CHANGES excuses one', () => {
  const snap = {
    'PATCH /api/servers/:serverId/vanity': ['requireAuth', 'requirePermission(MANAGE_SERVER)'],
    'DELETE /api/servers/:serverId': ['requireAuth', 'requireOwner'],
    'GET /api/x': ['requireAuth'],
    'GET /api/gone': ['requireAuth'],
  }
  const after = [
    { method: 'PATCH', path: '/api/servers/:serverId/vanity', guards: ['requireAuth', 'requirePermission(VIEW_CHANNEL)'] },
    { method: 'DELETE', path: '/api/servers/:serverId', guards: ['requireAuth', 'rateLimit(x)'] },
    { method: 'GET', path: '/api/x', guards: ['rateLimit(x)', 'requireRoom'] },
    { method: 'GET', path: '/api/new', guards: ['requireAuth', 'requireMember'] },
  ]
  assert.deepEqual(compare(snap, after, []), {
    lost: ['PATCH /api/servers/:serverId/vanity: requirePermission(MANAGE_SERVER) (now: requireAuth, requirePermission(VIEW_CHANNEL))',
      'DELETE /api/servers/:serverId: requireOwner (now: requireAuth)', 'GET /api/x: requireAuth (now: none)'],
    unneeded: [],
    missing: ['PATCH /api/servers/:serverId/vanity: requirePermission(VIEW_CHANNEL)', 'GET /api/new: requireAuth', 'GET /api/new: requireMember'],
    gone: ['GET /api/gone'],
  })
  // growing keeps the lost guards, so --write can't hide a loss
  const grown = grow(snap, after)
  assert.deepEqual(grown['PATCH /api/servers/:serverId/vanity'], ['requireAuth', 'requirePermission(VIEW_CHANNEL)', 'requirePermission(MANAGE_SERVER)'])
  assert.equal(grown['GET /api/gone'], undefined)
  assert.equal(compare(grown, after, []).lost.length, 3)
  const why = 'the vanity link moved to Manage server and below, decided 2026-11-03'
  const changes = [{ route: 'PATCH /api/servers/:serverId/vanity', guard: 'requirePermission(MANAGE_SERVER)', why },
    { route: 'GET /api/x', guard: 'requireAuth', why: 'short' }, { route: 'GET /api/y', guard: 'requireAuth', why }]
  const r = compare(grown, after, changes)
  assert.deepEqual(r.lost, ['DELETE /api/servers/:serverId: requireOwner (now: requireAuth)'])
  assert.deepEqual(r.unneeded, ['GET /api/x requireAuth', 'GET /api/y requireAuth'])
})
