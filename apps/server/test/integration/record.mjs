// What a browser suite loads, runs and calls (0.9.21), for the suite map run.mjs chooses batch checks from. Loaded only
// when asked, ahead of the suite:
//   SUITE_RECORD_DIR=<dir> node --import ./record.mjs browser-format.test.mjs
// (run.mjs --record <dir> does that for each job). Every context of every browser the suite launches has its requests
// listened to, and when the suite ends, <dir>/<suite>[<engine>].json holds the client's source files Vite served it
// (`loaded`: apps/client/src/..., packages/<name>/src/...) and the API's routes it called ("GET /api/servers/:id"); a
// suite in parts writes one file a part ([<engine>][<part>]), folded together after.
// In Chromium each page's JS coverage runs too, and `ran` is the loaded files a function of which (other than the
// module's top level) was called, or that have no functions to call (constants, stylesheets): the app shell imports
// some 350 files on every page, and `ran` is what tells the suites apart. Coverage is taken before each goto, reload,
// back and forward, and as a page, its context or the browser closes; a document that ends any other way (the app
// reloading itself), or a page left open, leaves the suite with no `ran` (null), and the map falls back to `loaded`.
// Nothing the suite sees changes (but for time: coverage slows Chromium's JavaScript a little), and nothing here can
// fail it: every step is caught, and a file that isn't written is only a suite the map doesn't have yet. Against the
// dev server only: a production build's bundles name no source file. (WebSocket events, the API calls the suite makes
// itself through helpers.mjs, and what the server does inside are not seen.)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const out = path.resolve(process.env.SUITE_RECORD_DIR ?? path.join(here, '.suite-record'))
const suite = path.basename(process.argv[1] ?? 'unknown')
const appOrigin = (() => { try { return new URL(process.env.APP_URL ?? 'http://localhost:5173').origin } catch { return 'http://localhost:5173' } })()
const exists = (p) => { try { return existsSync(path.join(repo, p)) } catch { return false } }
let clientFileOf = () => null
let routeOf = () => null
let coverageOf = () => new Map()
try { ({ clientFileOf, routeOf, coverageOf } = await import('./select.mjs')) } catch { /* nothing to record with */ }

// engine → { files, routes, covered (file → ran, idle or data), pages (coverage started, not yet collected), lost }
const seen = new Map()
const of = (engine) => seen.get(engine) ?? seen.set(engine, { files: new Set(), routes: new Set(), covered: new Map(), pages: new Set(), lost: 0 }).get(engine)
const listened = new WeakSet()
function listen(context, engine) {
  try {
    if (!context || listened.has(context)) return
    listened.add(context)
    const into = of(engine)
    context.on('request', (request) => {
      try {
        const url = request.url()
        const route = routeOf(request.method(), url)
        if (route) return void into.routes.add(route)
        const file = clientFileOf(url, { repo, appOrigin, exists })
        if (file) into.files.add(file)
      } catch { /* a request the recorder can't read is one the map goes without */ }
    })
    if (engine === 'chromium') cover(context, into)
  } catch { /* the same */ }
}

// ---------------------------------------------------------------- Chromium's coverage
// A page's coverage lasts as long as its document: the suite's own goto, reload, back and forward take it first (and
// start it again), and closing the page, its context or the browser takes the last. A document that ends any other way
// (the app reloading itself, a link to a new page) takes its coverage with it, so that page counts as lost.
const started = new WeakMap()
const collected = new WeakSet()
const chains = new WeakMap()
const expected = new WeakMap()
const within = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(undefined), ms).unref())])
const startCoverage = (page) => page.coverage.startJSCoverage({ resetOnNavigation: false }).then(() => true, () => false)
// One coverage step a page at a time
const inTurn = (page, step) => {
  const next = (chains.get(page) ?? Promise.resolve()).then(step).catch(() => {})
  chains.set(page, next)
  return next
}
function take(entries, into) {
  for (const [file, state] of coverageOf(entries, { repo, appOrigin })) {
    const was = into.covered.get(file)
    into.covered.set(file, was === 'ran' || state === 'ran' ? 'ran' : was === 'data' || state === 'data' ? 'data' : 'idle')
  }
}
function start(page, into) {
  try {
    if (started.has(page)) return started.get(page)
    into.pages.add(page)
    const ready = startCoverage(page)
    started.set(page, ready)
    // Collected before the page closes (after, the coverage is gone)
    const close = page.close
    page.close = async function (...a) {
      await collect(page, into)
      return close.apply(this, a)
    }
    // And before each navigation the suite asks for
    for (const name of ['goto', 'reload', 'goBack', 'goForward']) {
      const own = page[name]
      if (typeof own !== 'function') continue
      page[name] = async function (...a) {
        await snapshot(page, into)
        return own.apply(this, a)
      }
    }
    // A new document no snapshot came before: the last one's coverage is gone
    let documents = 0
    page.on('domcontentloaded', () => {
      try {
        if (documents++ === 0) return
        if (expected.get(page)) expected.set(page, false)
        else if (!collected.has(page)) into.lost++
      } catch { /* the same */ }
    })
    return ready
  } catch { return Promise.resolve(false) }
}
const snapshot = (page, into) => inTurn(page, async () => {
  if (!started.has(page) || collected.has(page)) return
  const entries = (await started.get(page)) ? await within(page.coverage.stopJSCoverage(), 15000) : undefined
  if (!entries) into.lost++
  else take(entries, into)
  expected.set(page, true)
  const again = startCoverage(page)
  started.set(page, again)
  await again
})
const collect = (page, into) => inTurn(page, async () => {
  if (!started.has(page) || collected.has(page)) return
  collected.add(page)
  into.pages.delete(page)
  const entries = (await started.get(page)) ? await within(page.coverage.stopJSCoverage(), 15000) : undefined
  if (!entries) into.lost++
  else take(entries, into)
})
const collectAll = (context, into) => Promise.all(context.pages().map((p) => collect(p, into))).catch(() => {})
function cover(context, into) {
  try {
    // Every page the context opens (newPage's, a popup's); newPage hands its page back once coverage is on
    context.on('page', (page) => { start(page, into) })
    const newPage = context.newPage
    context.newPage = async function (...a) {
      const page = await newPage.apply(this, a)
      await start(page, into)
      return page
    }
    const close = context.close
    context.close = async function (...a) {
      await collectAll(context, into)
      return close.apply(this, a)
    }
  } catch { /* the same */ }
}

const engineOf = (type) => { try { return type.name() } catch { return 'unknown' } }
function watch(browser, engine) {
  try {
    const newContext = browser.newContext
    browser.newContext = async function (...a) {
      const context = await newContext.apply(this, a)
      listen(context, engine)
      return context
    }
    const newPage = browser.newPage
    browser.newPage = async function (...a) {
      const page = await newPage.apply(this, a)
      try {
        listen(page.context(), engine)
        if (engine === 'chromium') await start(page, of(engine))
      } catch { /* not ours to fail */ }
      return page
    }
    const close = browser.close
    browser.close = async function (...a) {
      try { await Promise.all(browser.contexts().map((c) => collectAll(c, of(engine)))) } catch { /* the same */ }
      return close.apply(this, a)
    }
  } catch { /* the same */ }
  return browser
}

try {
  const { chromium } = await import('@playwright/test')
  const BrowserType = Object.getPrototypeOf(chromium)
  const { launch, launchPersistentContext } = BrowserType
  BrowserType.launch = async function (...a) {
    const browser = await launch.apply(this, a)
    return watch(browser, engineOf(this))
  }
  if (typeof launchPersistentContext === 'function') {
    BrowserType.launchPersistentContext = async function (...a) {
      const context = await launchPersistentContext.apply(this, a)
      listen(context, engineOf(this))
      return context
    }
  }
} catch { /* no Playwright here: nothing to record */ }

process.on('exit', () => {
  try {
    if (!seen.size) return
    mkdirSync(out, { recursive: true })
    const name = suite.replace(/\.test\.mjs$/, '')
    const part = process.env.SHARD_KEY ? `[${process.env.SHARD_KEY}]` : ''
    for (const [engine, { files, routes, covered, pages, lost }] of seen) {
      const loaded = [...files].sort()
      // What ran (Chromium): every page's coverage collected, else none (a page left open, or one that failed)
      const whole = engine === 'chromium' && covered.size > 0 && pages.size === 0 && lost === 0
      writeFileSync(path.join(out, `${name}[${engine}]${part}.json`), JSON.stringify({
        suite, engine, part: process.env.SHARD_KEY ?? null, recorded: new Date().toISOString(), commit: process.env.SUITE_RECORD_COMMIT ?? null,
        loaded, ...(engine === 'chromium' && { ran: whole ? loaded.filter((f) => covered.get(f) !== 'idle') : null, uncovered: pages.size + lost }),
        routes: [...routes].sort(),
      }, null, 1))
    }
  } catch { /* a missing file is fine */ }
})
