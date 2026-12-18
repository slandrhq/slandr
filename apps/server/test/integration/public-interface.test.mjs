// The Public Interface (0.9.21). GET /api/instance/interface serves this release's interface/manifest.json (the server
// image's /app/PUBLIC-INTERFACE.json), signed in or not, as the repository has it. And PUBLIC_ROUTES
// (@slandr/interface, read here from that manifest, which CI keeps equal to it): every route listed is on this server,
// and named in docs/api/. A route is on the server when asking for it (signed out, its ids made up, so nothing is
// done) gets any answer but Fastify's own "Route <METHOD>:<path> not found", the one a path nothing registered gets.
import { readFileSync, readdirSync } from 'node:fs'
import { check, finish, BASE, REPO } from './helpers.mjs'

const res = await fetch(`${BASE}/api/instance/interface`)
const served = await res.json().catch(() => null)
const kept = JSON.parse(readFileSync(`${REPO}/interface/manifest.json`, 'utf8'))
check('GET /api/instance/interface answers, signed out, as JSON kept an hour', [200, true, 'public, max-age=3600'],
  [res.status, /^application\/json/.test(res.headers.get('content-type') ?? ''), res.headers.get('cache-control')])
check('…the manifest this release carries, as the repository has it', true, JSON.stringify(served) === JSON.stringify(kept))
check('…naming the Plugin API, its entry points and every section', ['1.0.0', ['@slandr/interface', '@slandr/plugin/client', '@slandr/plugin/server', '@slandr/plugin/tailwind'], true],
  [served?.pluginApi, served?.entryPoints?.map((e) => e.name).sort(), ['operations', 'events', 'routes', 'schemas'].every((k) => Array.isArray(served?.[k]))])
const plugin = served?.entryPoints?.find((e) => e.name === '@slandr/plugin/server')?.exports.find((x) => x.name === 'definePlugin')
check('…each entry with its signature and since when', [true, '0.9.21'], [typeof plugin?.signature === 'string' && plugin.signature.length > 0, plugin?.since])

// ------------------------------------------------------------ PUBLIC_ROUTES: each on the server
const NIL = '00000000-0000-0000-0000-000000000000'
const urlOf = (route) => route.path.replace(/:(emoji|token)\b/g, 'x').replace(/:[A-Za-z]+/g, NIL)
const registered = async (route) => {
  const res = await fetch(`${BASE}${urlOf(route)}`, { method: route.method, headers: { 'Content-Type': 'application/json' }, ...(route.method !== 'GET' && { body: '{}' }) })
  const body = await res.text()
  return !(res.status === 404 && body.includes(`Route ${route.method}:`) && body.includes('not found'))
}
const routes = kept.routes
check('PUBLIC_ROUTES lists the public API’s routes, each with a since', [true, []], [routes.length >= 80, routes.filter((r) => !/^\d+\.\d+\.\d+$/.test(r.since)).map((r) => `${r.method} ${r.path}`)])
const missing = []
for (const r of routes) if (!(await registered(r))) missing.push(`${r.method} ${r.path}`)
check(`every one of the ${routes.length} is a route of this server`, [], missing)
// …exactly as the server registered it, parameters' names and all (`:serverId`, not `:serverID`), when the server says
// what it registered (ROUTES_TEST_ENDPOINTS, on outside production and in CI)
const listed = await fetch(`${BASE}/api/test/routes`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
// In CI the endpoint is on (ci.yml), so a server that doesn't answer it fails here rather than turning the check off
if (!listed && process.env.CI) check('the server lists its routes (ROUTES_TEST_ENDPOINTS=on, as CI sets)', true, false)
else if (!listed) console.log('SKIP the exact paths: the server lists no routes (ROUTES_TEST_ENDPOINTS=on)')
else {
  const exact = new Set(listed.routes.map((r) => `${r.method} ${r.url}`))
  check('…each as the server registered it, its parameters named the same', [], routes.filter((r) => !exact.has(`${r.method} ${r.path}`)).map((r) => `${r.method} ${r.path}`))
}
// The check itself tells a route that isn't there (a path nobody registered, and a method a path doesn't have)
check('…and a route that isn’t there is told apart', [false, false],
  [await registered({ method: 'GET', path: '/api/servers/:serverId/channelz' }), await registered({ method: 'DELETE', path: '/api/instance/interface' })])

// ------------------------------------------------------------ …and each named in docs/api/
// On one line (a paragraph or a bullet) of a page there: its method, and its path whole, or its end after "…" or a
// backtick (`…/events/:eventId`, `/key-kept`), with <id> as :id
const DOCS = `${REPO}/docs/api`
const lines = readdirSync(DOCS).filter((f) => f.endsWith('.md')).flatMap((f) => readFileSync(`${DOCS}/${f}`, 'utf8').split('\n')).map((l) => l.replace(/<([a-zA-Z]+)>/g, ':$1'))
const named = (route) => {
  const parts = route.path.split('/').filter(Boolean)
  const tails = parts.map((_, i) => '/' + parts.slice(i).join('/'))
  return lines.some((line) => new RegExp(`\\b${route.method}\\b`).test(line) && tails.some((tail, i) => {
    for (let at = line.indexOf(tail); at >= 0; at = line.indexOf(tail, at + 1)) {
      const after = line[at + tail.length] ?? ''
      // Not the start of a longer path or word (`/api/instance` isn't named by `/api/instance/health`)
      if (/[A-Za-z0-9_/-]/.test(after)) continue
      if (i === 0 || line[at - 1] === '…' || line[at - 1] === '`') return true
    }
    return false
  }))
}
check('every one is named in docs/api/, with its method', [], routes.filter((r) => !named(r)).map((r) => `${r.method} ${r.path}`))
check('…and a route the docs don’t name is told apart', false, named({ method: 'GET', path: '/api/servers/:serverId/channelz' }))

// ------------------------------------------------------------ …and the other way: every route docs/api/ names is listed
// (batch 3's read: POST /api/events/:source was documented and missing). A method and an absolute path on one line,
// `<id>` read as `:id`, a query or `[?…]` left off; a plugin's own routes (/api/plugins/<name>/…) are its, not Slandr's.
const listedRoutes = new Set(routes.map((r) => `${r.method} ${r.path}`))
const docNamed = new Set()
for (const line of lines) {
  for (const m of line.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/api\/[^\s`),;[?]*)/g)) docNamed.add(`${m[1]} ${m[2].replace(/[.:]+$/, '')}`)
}
check(`every route docs/api/ names (${docNamed.size}) is in PUBLIC_ROUTES`, [], [...docNamed].filter((r) => !listedRoutes.has(r) && !r.split(' ')[1].startsWith('/api/plugins/')).sort())
check('…the reverse check finds the Plugin API’s signed events', true, docNamed.has('POST /api/events/:source'))
await finish()
