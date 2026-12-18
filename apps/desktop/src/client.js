// The app's own copy of the web client (0.9.7), served under each instance's
// own origin: the window loads https://kestrel.lan/, and the app answers for
// the page and its files while everything else (the API, sign-in, media, the
// socket, voice) goes to the instance as it would from a browser. So cookies,
// passkeys and the instance's security policy work unchanged, and each
// instance keeps its own storage. The copy must talk to older and newer
// instances; the client compares versions and says so.
import { app, net, protocol } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import * as instances from './instances.js'
import { PROVIDER_ORIGINS, framePolicy, offeredProvider, policyCache } from './policy.js'
import { COPY_SCRIPTS, DEV_BASELINE, FRAME_PAGE, SANDBOX_POLICY, baselinePolicy, canonicalPath, framePageFloor, isClientPath, withPolicy } from './paths.js'
import { servedAs } from './served.js'
import { foreignPlan, initiatorOf, planFor } from './forward.js'
import { isLocalAddress, mayFallBackToHttp } from './addresses.js'
import { addressWatch, mayAnswer } from './watch.js'
import { devSwitch } from './env.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Where the built client is: beside the app in development, in its resources when packaged. */
export const clientDir = app.isPackaged ? path.join(process.resourcesPath, 'client') : path.resolve(here, '../../client/dist')
const welcomeDir = path.join(here, 'welcome')
const stripDir = path.join(here, 'strip')
const shareDir = path.join(here, 'share')
const updatingDir = path.join(here, 'updating')

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' }

/**
 * The instance's own security policy, read once from its front page, so the copy runs under the same rules (policy.js);
 * the last one read from each instance kept in the app's data folder, for a start when it can't be read.
 */
const policiesFile = () => path.join(app.getPath('userData'), 'policies.json')
const policies = policyCache((origin) => net.fetch(`${origin}/`, { bypassCustomProtocolHandlers: true, redirect: 'manual', signal: AbortSignal.timeout(6000) }), {
  read: () => JSON.parse(readFileSync(policiesFile(), 'utf8')),
  write: (all) => { mkdirSync(path.dirname(policiesFile()), { recursive: true }); writeFileSync(policiesFile(), JSON.stringify(all, null, 2)) },
})
const policyFor = policies.policyFor
export const forgetPolicy = policies.forget

async function fileResponse(dir, pathname, extraHeaders = {}) {
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
  const full = path.join(dir, rel)
  if (!full.startsWith(dir)) return null
  try {
    const s = await stat(full)
    if (!s.isFile()) return null
  } catch { return null }
  const ext = path.extname(full).toLowerCase()
  const cache = rel.startsWith('assets' + path.sep) || rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  return new Response(await readFile(full), { headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': cache, ...extraHeaders } })
}

/**
 * The page or file for a path of the copy; a route of the app gets the page. A page runs under the instance's policy
 * and the shell's own beside it (paths.js), whichever way it was asked for (/index.html too).
 */
export async function serveClient(origin, pathname) {
  if (pathname !== '/' && path.extname(pathname) && path.extname(pathname).toLowerCase() !== '.html') {
    const res = await fileResponse(clientDir, pathname)
    return res ?? new Response('Not found', { status: 404 })
  }
  const page = pathname !== '/' && path.extname(pathname) ? pathname : '/index.html'
  if (page === FRAME_PAGE) return serveFramePage(origin)
  const res = await fileResponse(clientDir, page)
  if (!res) return new Response('Not found', { status: 404 })
  const headers = new Headers(res.headers)
  headers.append('content-security-policy', await policyFor(origin))
  headers.append('content-security-policy', baselinePolicy(origin))
  return new Response(res.body, { status: res.status, headers })
}

/**
 * The provider the instance's public answer names for its sign-up check (0.10.0 k4d), asked each time the frame page is
 * (it's loaded once per sign-up or reset form), or null: Off, Built in, an instance too old to say, or no answer; and
 * while hCaptcha isn't offered in this version (k4d-hide, policy.js's HCAPTCHA_OFFERED), null whatever it names, without
 * asking.
 * @param {string} origin
 */
async function providerOf(origin) {
  const testOn = devSwitch('SLANDR_TEST_HCAPTCHA', app.isPackaged) === 'on'
  if (!offeredProvider('hcaptcha', testOn)) return null
  try {
    const res = await net.fetch(`${origin}/api/instance`, { bypassCustomProtocolHandlers: true, redirect: 'manual', signal: AbortSignal.timeout(6000) })
    if (!res.ok) return null
    return offeredProvider((await res.json())?.instance?.signUpCheck?.kind, testOn)
  } catch { return null }
}

/**
 * The sign-up check's frame page (0.10.0 k4d), from the copy: only while the instance names a provider this copy knows,
 * under the frame's own policy (the web image's for it) and the floor's one exception (paths.js's framePageFloor).
 * Otherwise a 404, as the web image answers while its deploy/.env allows no provider.
 * @param {string} origin
 */
async function serveFramePage(origin) {
  const provider = await providerOf(origin)
  const res = provider ? await fileResponse(clientDir, FRAME_PAGE) : null
  if (!provider || !res) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': SANDBOX_POLICY } })
  const headers = new Headers(res.headers)
  headers.append('content-security-policy', framePolicy(provider))
  headers.append('content-security-policy', framePageFloor(origin, PROVIDER_ORIGINS[provider]))
  return new Response(res.body, { status: res.status, headers })
}

/**
 * What a page from the network may be: with SLANDR_DEV_CLIENT (an unpackaged app only, env.js: the instance's own client under
 * test) a client path's answer is the page, under the shell's floor without its script rule (Vite's dev server writes
 * a script of its own into its page). An instance shown with its own pages (0.10.0 P1: its client has plugins and the
 * person chose them, callers.js's pagesOf, as its view was made: served.js) gets its client paths from the network
 * too, for that instance alone, under the whole floor (a built client has no script in its page), and its pages ask
 * the bridge as an instance's own pages. Every other answer from an instance is sandboxed.
 */
const devClient = () => !!devSwitch('SLANDR_DEV_CLIENT', app.isPackaged)
const fromNetwork = (inst) => servedAs(inst.origin) === 'network' || devClient()
const pagePolicy = (inst) => (servedAs(inst.origin) === 'network' ? baselinePolicy(inst.origin) : DEV_BASELINE)

/**
 * A page from the network, its redirect not followed (0.10.0 DA): the redirect goes back to the window, which sees
 * where it leads (views.js), and each address it passes is answered by its own rule. net.fetch follows a redirect
 * itself, so an instance's API could answer under a client path's address (and get a page's policy); and its
 * redirect: 'manual' gives up on one rather than handing it back.
 */
function unfollowed(ses, request, headers, credentials, cache) {
  return new Promise((resolve, reject) => {
    const req = net.request({ session: ses, method: request.method, url: request.url, redirect: 'manual', credentials, useSessionCookies: credentials === 'include', bypassCustomProtocolHandlers: true, ...(cache && { cache }) })
    for (const [name, value] of headers) { try { req.setHeader(name, value) } catch { /* one Chromium sets itself */ } }
    req.on('redirect', (status, _method, location) => {
      req.abort()
      resolve(new Response(null, { status, headers: { location, 'cache-control': 'no-store' } }))
    })
    req.on('response', (incoming) => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) for (const v of [value].flat()) if (typeof v === 'string') headers.append(name, v)
      const empty = [101, 204, 205, 304].includes(incoming.statusCode) || request.method === 'HEAD'
      resolve(new Response(empty ? null : Readable.toWeb(incoming), { status: incoming.statusCode, statusText: incoming.statusMessage, headers }))
    })
    req.on('error', reject)
    req.end()
  })
}

/**
 * Answers for the instances this computer knows, on http and https: their
 * pages and files from the copy, everything else from the network. Other
 * hosts always go to the network. Also the app's own pages (slandr-app://).
 */
// The address each connection really used (fix round 2), from the session's own record of it (webRequest's
// onResponseStarted and onBeforeRedirect give it for the shell's requests too): what a name resolved to when it was
// checked could change before the connection (DNS rebinding). Fix round 3: every request for another host in flight
// watches its URL, and every address a connection for that URL reports while it's in flight counts for it (its own,
// a parallel request's, its preflight's), so none goes unchecked; one that hears of no address at all fails closed
// (watch.js).
const addresses = addressWatch()
function noteAddresses(ses) {
  const seen = (details) => addresses.saw(details.url, details.ip)
  ses.webRequest.onResponseStarted(seen)
  ses.webRequest.onBeforeRedirect(seen)
}
const watch = (url) => addresses.watch(url)
// How long an answer that arrived waits for its connection's address (the event can come a moment after it)
const ADDRESS_WAIT_MS = 2000

// For the tests, in an app run from source only: these addresses count as public (the suites' public-looking names
// resolve to stand-ins on this computer), SLANDR_TEST_PUBLIC=127.0.0.2,127.0.0.9
const testPublic = new Set(String(devSwitch('SLANDR_TEST_PUBLIC', app.isPackaged) ?? '').split(',').filter(Boolean))
const localAddress = (address) => isLocalAddress(address) && !testPublic.has(address)

/**
 * Is this address on this computer or a private network (fix round 2)? By its name (a literal address, or a local
 * name), and by every address the session's resolver gives for it (a public name pointed at 192.168.1.1 is local).
 * A name that doesn't resolve isn't reached anyway.
 */
async function targetIsLocal(ses, url) {
  if (mayFallBackToHttp(url.host) || isLocalAddress(url.hostname)) return true
  try {
    const { endpoints } = await ses.resolveHost(url.hostname)
    return (endpoints ?? []).some((e) => localAddress(e.address))
  } catch { return false }
}

const refused = (url, referrer) => {
  console.log(`client: ${url.host} is on this computer or its network; refused to ${referrer ? new URL(referrer).host : 'a page with no address'}`)
  return Response.error()
}

/**
 * A request to a host that isn't a known instance (fix round 1, forward.js's foreignPlan; fix round 2): a local one
 * only from a local page, judged by its resolved addresses and again by the address the connection used, and anyone
 * else's request signed out with its own Origin, a write as a CORS request. Redirects aren't followed here: a GET's
 * goes back to Chromium, which asks the handler again for the next address (each hop judged), and any other request's
 * fails.
 */
async function foreign(ses, request) {
  const url = new URL(request.url)
  const initiator = initiatorOf(request.referrer)
  let fromLocal = false
  try { fromLocal = !!initiator && mayFallBackToHttp(new URL(initiator).host) } catch { /* not local */ }
  const local = await targetIsLocal(ses, url)
  const plan = foreignPlan({ method: request.method, referrer: request.referrer, url: request.url }, (host) => (host === url.host ? local : mayFallBackToHttp(host)))
  if (plan.refuse) return refused(url, request.referrer)
  const headers = new Headers(request.headers)
  if (!plan.same) headers.set('origin', plan.origin)
  const read = request.method === 'GET' || request.method === 'HEAD'
  // (from a page that isn't local: the address the connection used is checked below, so nothing comes from the HTTP
  // cache, whose answer has no connection, and nothing goes into it)
  const w = fromLocal ? null : watch(request.url)
  const cache = w ? 'no-store' : undefined
  let res
  try {
    if (read && plan.mode !== 'cors') res = await unfollowed(ses, request, headers, plan.same ? 'include' : 'omit', cache)
    else res = await net.fetch(new Request(request.url, { method: request.method, ...(cache && { cache }), headers, credentials: plan.same ? 'include' : plan.credentials, ...(plan.mode && { mode: plan.mode }), redirect: 'manual', ...(!read && { body: request.body, duplex: 'half' }) }), { bypassCustomProtocolHandlers: true })
  } catch (err) { w?.stop(); throw err }
  // The address the connection used, unless a proxy made it (then it's the proxy's, and the proxy resolved the name):
  // any local one heard while this request was in flight refuses it, and so does hearing none
  if (w) {
    try {
      if (!w.addresses.length) await Promise.race([w.heard, new Promise((r) => setTimeout(r, ADDRESS_WAIT_MS))])
      const direct = (await ses.resolveProxy(request.url)) === 'DIRECT'
      if (direct && !mayAnswer(w, localAddress)) {
        await res.body?.cancel().catch(() => {})
        if (!w.addresses.length) console.log(`client: no connection address heard for ${url.host}; refused`)
        return refused(url, request.referrer)
      }
    } finally { w.stop() }
  }
  return res
}

export function installHandlers(ses) {
  noteAddresses(ses)
  const handler = async (request) => {
    const url = new URL(request.url)
    // The instance whose whole origin this is (scheme, host and port): http and https on one host are two (0.10.0 DA)
    const inst = instances.byOrigin(url.origin)
    if (!inst) return foreign(ses, request)
    // No service worker from an instance, whatever its path (0.10.0 DA): the copy has none, and one would answer for
    // the instance's pages after this
    if (request.headers.get('service-worker') === 'script') {
      console.log(`client: a service worker refused for ${url.origin}`)
      return new Response('Not found', { status: 404, headers: { 'content-security-policy': SANDBOX_POLICY } })
    }
    // A path the shell's floor lets script come from (/assets/, /appearance.js, the worklet: paths.js), written in any
    // way that doesn't read as itself (fix round 2: /assets/..%2fapi%2fevil.js, which the floor counts under /assets/
    // and the URL reads as /api/evil.js), is answered by nothing: the copy never asks for one, and the instance mustn't
    if (url.origin === inst.origin && COPY_SCRIPTS.some((p) => url.pathname.toLowerCase().startsWith(p)) && canonicalPath(url.pathname) !== url.pathname.toLowerCase()) {
      console.log(`client: ${url.origin} asked for ${JSON.stringify(url.pathname.slice(0, 80))}, which isn't one of the copy's files as written; refused`)
      return new Response('Not found', { status: 404, headers: { 'content-security-policy': SANDBOX_POLICY } })
    }
    const clientPath = url.origin === inst.origin && isClientPath(url.pathname)
    if (clientPath && !fromNetwork(inst) && request.method === 'GET') return serveClient(inst.origin, url.pathname)
    // To the network, as whom (0.10.0 DA, S43, forward.js): the handler never sees the page's Origin header, its
    // credentials or its mode, only the page it came from (the referrer). The instance's own page gets its cookies,
    // and its origin back on a write (the instance refuses a write without one); any other page, a frame, or nobody
    // gets none, and its own Origin (or null) on every method, the socket's GET handshake included.
    const plan = planFor({ method: request.method, referrer: request.referrer, hasOrigin: request.headers.has('origin') }, inst)
    const headers = new Headers(request.headers)
    if (plan.origin) headers.set('origin', plan.origin)
    let res
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      res = await net.fetch(new Request(request.url, { method: request.method, headers, body: request.body, duplex: 'half', credentials: plan.credentials, redirect: request.redirect }), { bypassCustomProtocolHandlers: true })
    } else if (clientPath) res = await unfollowed(ses, request, headers, plan.credentials)
    else res = await net.fetch(new Request(request.url, { method: request.method, headers, credentials: plan.credentials, redirect: request.redirect, ...(plan.mode && { mode: plan.mode }) }), { bypassCustomProtocolHandlers: true })
    // …and what comes back can't run as a page beside the bridge (0.10.0 DA): in the main frame or in a frame
    // (the sign-up check's frame page, 0.10.0 k4d: the floor's one exception there too, while the instance names a provider)
    if (clientPath && fromNetwork(inst) && url.pathname === FRAME_PAGE) {
      const provider = await providerOf(inst.origin)
      return withPolicy(res, provider ? framePageFloor(inst.origin, PROVIDER_ORIGINS[provider]) : pagePolicy(inst))
    }
    return withPolicy(res, clientPath && fromNetwork(inst) ? pagePolicy(inst) : SANDBOX_POLICY)
  }
  ses.protocol.handle('https', handler)
  ses.protocol.handle('http', handler)
  ses.protocol.handle('slandr-app', async (request) => {
    const url = new URL(request.url)
    const dirs = { welcome: welcomeDir, strip: stripDir, share: shareDir, updating: updatingDir }
    const dir = Object.hasOwn(dirs, url.host) ? dirs[url.host] : null
    // The stand-in's script is for the shell to copy out, not a page's to load
    if (url.host === 'updating' && url.pathname.toLowerCase().endsWith('.ps1')) return new Response('Not found', { status: 404 })
    if (!dir) return new Response('Not found', { status: 404 })
    const res = await fileResponse(dir, url.pathname === '/' ? '/index.html' : url.pathname, { 'content-security-policy': "default-src 'self'; style-src 'self'; img-src 'self' data:" })
    return res ?? new Response('Not found', { status: 404 })
  })
}

/** Before the app is ready: the app's own scheme behaves like https (storage, fetch). */
export function registerSchemes() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'slandr-app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
}
