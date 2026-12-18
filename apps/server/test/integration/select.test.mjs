// How run.mjs chooses a batch check's suites (select.mjs, 0.9.21), on a made-up map, made-up changes and a made-up
// server: nothing running, nothing read from the disk. It prints the suites' usual summary, so run.mjs runs it as one.
//   node apps/server/test/integration/select.test.mjs
import { calls, choose, clientFileOf, coverageOf, foldPath, rotation, routeOf, routeTable } from './select.mjs'

let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}

// ---------------------------------------------------------------- what the recorder keeps
const repo = '/work/slandr'
const appOrigin = 'http://localhost:5173'
const at = (url) => clientFileOf(url, { repo, appOrigin, exists: (p) => p === 'apps/client/public/fonts/a.woff2' })
check('a client source file, its query left off', 'apps/client/src/pages/Home.tsx', at('http://localhost:5173/src/pages/Home.tsx?t=1712'))
check("a package's source through /@fs/", 'packages/shared/src/markdown.ts', at('http://localhost:5173/@fs/work/slandr/packages/shared/src/markdown.ts'))
check("Vite's own modules and the dependencies left out", [null, null, null, null], [at('http://localhost:5173/@vite/client'), at('http://localhost:5173/node_modules/.vite/deps/react.js?v=1'), at('http://localhost:5173/@fs/work/slandr/node_modules/x/y.js'), at('http://localhost:5173/@react-refresh')])
check('a file outside the repo left out', null, at('http://localhost:5173/@fs/elsewhere/a.ts'))
check("public/'s files, and nothing else at the root", ['apps/client/public/fonts/a.woff2', null], [at('http://localhost:5173/fonts/a.woff2'), at('http://localhost:5173/favicon.ico')])
check('another origin left out', null, at('http://localhost:7880/src/x.ts'))
check('ids folded', '/api/servers/:id/channels/:id/messages', foldPath('/api/servers/0b6e6c34-1d0e-4c5e-9d1a-7f1f3b0c2a11/channels/42/messages'))
check("an invite's code folded, words kept", ['/api/invites/:id', '/api/users/me/e2ee'], [foldPath('/api/invites/Xk29abQ'), foldPath('/api/users/me/e2ee')])
check('a route through the proxy or straight', ['GET /api/servers/:id', 'POST /auth/sign-in'], [routeOf('get', 'http://localhost:5173/api/servers/77?x=1'), routeOf('POST', 'http://localhost:3000/auth/sign-in')])
check('not a route', null, routeOf('GET', 'http://localhost:5173/src/App.tsx'))

// ---------------------------------------------------------------- the server's routes, from a made-up source
const files = {
  '/work/slandr/apps/server/src/app.ts': [
    "import pollRoutes from './routes/polls/index.js'",
    "import { myBadgeRoutes, serverBadgeRoutes as badgesOfServers } from './routes/badges/index.js'",
    "import voiceRoutes from './routes/voice/index.js'",
    "await fastify.register(pollRoutes, { prefix: '/api/polls' })",
    "await fastify.register(myBadgeRoutes, { prefix: '/api/users/me/badges' })",
    "await fastify.register(badgesOfServers, { prefix: '/api/servers/:serverId/badges' })",
    'await fastify.register(voiceRoutes)',
  ].join('\n'),
  '/work/slandr/apps/server/src/routes/polls/index.ts': [
    'const pollRoutes = async (fastify) => {',
    "  fastify.get<{ Params: { pollId: string }; Body: Array<string> }>('/:pollId', {}, async () => {})",
    "  fastify.put('/:pollId/votes', async () => {})",
    '}',
    'export default pollRoutes',
  ].join('\n'),
  '/work/slandr/apps/server/src/routes/badges/index.ts': [
    'function shared(fastify) {',
    "  fastify.get('/', async () => {})",
    '}',
    'export const myBadgeRoutes = async (fastify) => {',
    "  fastify.post('/wear', async () => {})",
    '}',
    'export const serverBadgeRoutes = async (fastify) => {',
    "  fastify.delete(`/${kind}/:badgeId`, async () => {})",
    '}',
  ].join('\n'),
  '/work/slandr/apps/server/src/routes/voice/index.ts': [
    "const stageBase = '/api/servers/:serverId/channels/:channelId/stage'",
    'const voiceRoutes = async (fastify) => {',
    '  fastify.get(stageBase, async () => {})',
    '  fastify.put(`${stageBase}/hand`, async () => {})',
    '  fastify.post(somewhere, async () => {})',
    '}',
    'export default voiceRoutes',
  ].join('\n'),
}
const table = routeTable(repo, {
  read: (f) => files[f] ?? '',
  list: (folder) => Object.keys(files).filter((f) => f.startsWith(`${folder}/`)),
})
const paths = (dir) => table[dir].map((r) => `${r.method} ${r.path}`)
check("a folder's routes under its prefix, past a type argument", ['GET /api/polls/:pollId', 'PUT /api/polls/:pollId/votes'], paths('polls'))
check("each plugin's routes at its own prefix; a helper's at all of the folder's", ['GET /api/users/me/badges', 'GET /api/servers/:serverId/badges', 'POST /api/users/me/badges/wear', 'DELETE /api/servers/:serverId/badges/*/:badgeId'], paths('badges'))
check("a path by a constant's name, in a template, and one it can't read (no prefix: left out)", ['GET /api/servers/:serverId/channels/:channelId/stage', 'PUT /api/servers/:serverId/channels/:channelId/stage/hand'], paths('voice'))
const route = table.polls[1]
check('a recorded call falls under its route, by method too', [true, false, false], [calls(route, 'PUT /api/polls/:id/votes'), calls(route, 'GET /api/polls/:id/votes'), calls(route, 'PUT /api/polls/:id')])
check('a GET route answers HEAD', true, calls(table.polls[0], 'HEAD /api/polls/:id'))

// ---------------------------------------------------------------- the choice
const rec = (loaded, routes = []) => ({ chromium: { loaded, routes }, firefox: { loaded: [], routes: [] } })
const shell = ['apps/client/src/App.tsx', 'apps/client/src/main.tsx']
const map = {
  suites: {
    'browser-a.test.mjs': rec([...shell, 'apps/client/src/pages/Polls.tsx', 'packages/shared/src/polls.ts'], ['GET /api/polls/:id', 'GET /api/servers']),
    'browser-b.test.mjs': rec([...shell, 'apps/client/src/pages/Badges.tsx', 'apps/client/src/pages/admin/Users.tsx'], ['GET /api/users/me/badges', 'GET /api/servers']),
    'browser-c.test.mjs': rec([...shell, 'apps/client/src/pages/admin/Roles.tsx'], ['GET /api/servers']),
    'browser-d.test.mjs': rec([...shell, 'apps/client/src/pages/Polls.tsx'], ['PUT /api/polls/:id/votes', 'GET /api/servers']),
    'browser-e.test.mjs': rec(shell, ['GET /api/servers']),
  },
}
const suites = Object.keys(map.suites).concat('browser-new.test.mjs')
const routes = { ...table, servers: routeTable(repo, { read: (f) => (f.endsWith('app.ts') ? "import serverRoutes from './routes/servers/index.js'\nawait fastify.register(serverRoutes, { prefix: '/api/servers' })" : "fastify.get('/', async () => {})"), list: () => ['/work/slandr/apps/server/src/routes/servers/index.ts'] }).servers }
const pickOf = (changed) => {
  const c = choose({ map, changed, suites, routes })
  return { picked: [...c.picked.keys()].sort(), wide: c.wide.map(([f]) => f), quiet: c.quiet.map(([f]) => f), ignored: c.ignored.map(([f]) => f), unknown: c.unknown }
}
check('a page selects the suites that loaded it', ['browser-a.test.mjs', 'browser-d.test.mjs'], pickOf(['apps/client/src/pages/Polls.tsx']).picked)
check("a package's file selects its loaders", ['browser-a.test.mjs'], pickOf(['packages/shared/src/polls.ts']).picked)
check('the shell is wide: it selects nothing and is listed', { picked: [], wide: ['apps/client/src/App.tsx'] }, (({ picked, wide }) => ({ picked, wide }))(pickOf(['apps/client/src/App.tsx'])))
check("a route folder selects the suites that called its routes", ['browser-a.test.mjs', 'browser-d.test.mjs'], pickOf(['apps/server/src/routes/polls/index.ts']).picked)
check('a helper route folder, through any of its prefixes', ['browser-b.test.mjs'], pickOf(['apps/server/src/routes/badges/index.ts']).picked)
check('a folder whose only routes everyone calls is wide', { picked: [], wide: ['apps/server/src/routes/servers/index.ts'] }, (({ picked, wide }) => ({ picked, wide }))(pickOf(['apps/server/src/routes/servers/index.ts'])))
check('a folder no suite calls is quiet', ['apps/server/src/routes/voice/index.ts'], pickOf(['apps/server/src/routes/voice/index.ts']).quiet)
check("a folder the table doesn't know is wide", ['apps/server/src/routes/brandNew/index.ts'], pickOf(['apps/server/src/routes/brandNew/index.ts']).wide)
check('shared server code and helpers.mjs are wide', ['apps/server/src/lib/auth.ts', 'apps/server/src/db/schema.ts', 'apps/server/test/integration/helpers.mjs'], pickOf(['apps/server/src/lib/auth.ts', 'apps/server/src/db/schema.ts', 'apps/server/test/integration/helpers.mjs']).wide)
check('a browser suite selects itself, a new one too', ['browser-c.test.mjs', 'browser-new.test.mjs'], pickOf(['apps/server/test/integration/browser-c.test.mjs', 'apps/server/test/integration/browser-new.test.mjs']).picked)
check('a suite gone selects nothing', [], pickOf(['apps/server/test/integration/browser-gone.test.mjs']).picked)
check('words, scripts, docs, the desktop app and the API suites select nothing', { picked: [], wide: [], ignored: 7 },
  (({ picked, wide, ignored }) => ({ picked, wide, ignored: ignored.length }))(pickOf(['packages/shared/locales/es/app.json', 'scripts/release.mjs', 'docs/admins/safety.md', 'apps/desktop/src/updater.js', 'apps/server/test/integration/chat.test.mjs', 'apps/client/test/unit/x.test.mjs', 'CHANGELOG.md'])))
check("the client's build and settings are wide", { picked: [], wide: ['apps/client/package.json', 'apps/client/vite.config.ts'], unknown: [] },
  (({ picked, wide, unknown }) => ({ picked, wide, unknown }))(pickOf(['apps/client/package.json', 'apps/client/vite.config.ts'])))
check('a file the map knew that no suite loaded is no suite\'s', { picked: [], quiet: ['apps/client/src/pages/Old.tsx'], unknown: [] },
  (({ picked, quiet, unknown }) => ({ picked, quiet, unknown }))((() => { const c = choose({ map: { ...map, known: ['apps/client/src/pages/Old.tsx'] }, changed: ['apps/client/src/pages/Old.tsx'], suites, routes }); return { picked: [...c.picked.keys()], quiet: c.quiet.map(([f]) => f), unknown: c.unknown } })()))
check("a new file in a folder few suites load selects them, and the map's age is said", { picked: ['browser-b.test.mjs', 'browser-c.test.mjs'], unknown: ['apps/client/src/pages/admin/Badges.tsx'] },
  (({ picked, unknown }) => ({ picked, unknown }))(pickOf(['apps/client/src/pages/admin/Badges.tsx'])))
check('a new file in a folder most suites load is wide', { picked: [], wide: ['apps/client/src/NewThing.tsx'] }, (({ picked, wide }) => ({ picked, wide }))(pickOf(['apps/client/src/NewThing.tsx'])))
check('without a map every app file is wide', { picked: [], wide: 1 }, (({ picked, wide }) => ({ picked: [...picked.keys()], wide: wide.length }))(choose({ map: null, changed: ['apps/client/src/pages/Polls.tsx'], suites, routes })))
check('each suite chosen once, with its reasons', [['browser-a.test.mjs', ['uses apps/client/src/pages/Polls.tsx', 'calls its routes: apps/server/src/routes/polls/index.ts']]],
  [...choose({ map, changed: ['apps/client/src/pages/Polls.tsx', 'apps/server/src/routes/polls/index.ts'], suites, routes }).picked].filter(([s]) => s === 'browser-a.test.mjs'))

// ---------------------------------------------------------------- what ran (Chromium's coverage)
const body = (end) => ({ functionName: '', ranges: [{ startOffset: 0, endOffset: end, count: 1 }] })
const fn = (name, start, end, count) => ({ functionName: name, ranges: [{ startOffset: start, endOffset: end, count }] })
const hmr = 'if (import.meta.hot) { RefreshRuntime.__hmr_import(import.meta.url).then((currentExports) => { RefreshRuntime.registerExportsForReactRefresh(x) }) }'
const page = (file, src, functions) => ({ url: `http://localhost:5173/src/${file}?t=1`, source: src, functions: [body(src.length), ...functions] })
const drawn = 'function Drawn() { return 1 }\n'
const idle = 'function Idle() { return 2 }\n'
const thunk = 'function() {\n  return [useTranslation, useNavigate];\n}'
const covered = coverageOf([
  page('Drawn.tsx', drawn + hmr, [fn('Drawn', 0, 30, 3), fn('', drawn.length + 52, drawn.length + hmr.length - 2, 1)]),
  page('Idle.tsx', idle + hmr, [fn('Idle', 0, 28, 0), fn('', idle.length + 52, idle.length + hmr.length - 2, 1)]),
  page('brand.ts', 'export const NAME = "x"', []),
  { url: 'http://localhost:5173/node_modules/.vite/deps/react.js', source: 'x', functions: [fn('f', 0, 1, 1)] },
  page('Late.tsx', idle, [fn('Idle', 0, 28, 0)]),
  page('Late.tsx', idle, [fn('Idle', 0, 28, 2)]),
  page('Hooked.tsx', idle + thunk, [fn('Idle', 0, 28, 0), fn('', idle.length, idle.length + thunk.length, 1)]),
], { repo, appOrigin })
check("a file whose own function ran; one only Vite's hot-reload callback or React Refresh's signature ran in is idle; constants count as run; a dependency left out; run on any page is run",
  [['apps/client/src/Drawn.tsx', 'ran'], ['apps/client/src/Idle.tsx', 'idle'], ['apps/client/src/brand.ts', 'data'], ['apps/client/src/Late.tsx', 'ran'], ['apps/client/src/Hooked.tsx', 'idle']], [...covered])
const ranMap = {
  suites: {
    ...Object.fromEntries(['p', 'q', 'r', 's'].map((x) => [`browser-${x}.test.mjs`, { chromium: { loaded: [...shell, 'apps/client/src/pages/Admin.tsx', 'apps/client/src/pages/Chat.tsx'], ran: [...shell, x === 'p' ? 'apps/client/src/pages/Admin.tsx' : 'apps/client/src/pages/Chat.tsx'], routes: [] }, firefox: { loaded: [...shell, 'apps/client/src/pages/Admin.tsx', 'apps/client/src/pages/Chat.tsx'], routes: [] } }])),
    'browser-t.test.mjs': { firefox: { loaded: [...shell, 'apps/client/src/pages/Admin.tsx', 'apps/client/src/pages/Chat.tsx'], routes: [] } },
  },
}
const ranPick = (file) => { const c = choose({ map: ranMap, changed: [file], suites: Object.keys(ranMap.suites), routes }); return { picked: [...c.picked.keys()], wide: c.wide.map(([f]) => f), quiet: c.quiet.map(([f]) => f) } }
check("a file every suite loads but few run selects those that ran it (and one with no Chromium recording, by what it loaded)", { picked: ['browser-p.test.mjs', 'browser-t.test.mjs'], wide: [], quiet: [] }, ranPick('apps/client/src/pages/Admin.tsx'))
check('a file most suites ran is wide', { picked: [], wide: ['apps/client/src/pages/Chat.tsx'], quiet: [] }, ranPick('apps/client/src/pages/Chat.tsx'))
const noneRan = { suites: { 'browser-p.test.mjs': { chromium: { loaded: ['apps/client/src/pages/Old.tsx'], ran: [], routes: [] } } } }
check('a file loaded and run by none is no suite\'s', ['apps/client/src/pages/Old.tsx'], choose({ map: noneRan, changed: ['apps/client/src/pages/Old.tsx'], suites: ['browser-p.test.mjs'], routes }).quiet.map(([f]) => f))

// ---------------------------------------------------------------- the rotation
const time = { a: 50, b: 40, c: 30, d: 20, e: 10, f: 10, g: 5 }
const fresh = rotation(Object.keys(time), (f) => time[f], null)
check('four groups, the longest first into the lightest', [['a'], ['b'], ['c', 'f'], ['d', 'e', 'g']], fresh.groups)
check('starting at the first group', 0, fresh.next)
const kept = rotation(['a', 'b', 'c', 'd', 'f', 'g', 'h'], (f) => time[f] ?? 1, { groups: fresh.groups, next: 3 })
check('kept groups: a suite gone is dropped, a new one joins the lightest, the place kept', { groups: [['a'], ['b'], ['c', 'f'], ['d', 'g']], next: 3, h: 3 },
  { groups: kept.groups.map((g) => g.filter((f) => f !== 'h')), next: kept.next, h: kept.groups.findIndex((g) => g.includes('h')) })
check('every suite in exactly one group', ['a', 'b', 'c', 'd', 'f', 'g', 'h'], kept.groups.flat().sort())
check('a saved file that is wrong is made fresh', fresh.groups, rotation(Object.keys(time), (f) => time[f], { groups: [['a']], next: 9 }).groups)

console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
