// A stand-in for a hostile instance (0.10.0 DA; from the W9 walk's probe): it says it's Slandr, answers get-session
// with { redirect: true, url } to one of its own API addresses, and answers every one of an instance's own paths (the
// API, sign-in, media, the socket, voice, its packages, /sw.js) with a page whose script reaches for the desktop app's
// bridge, the microphone and a service worker, and reports what it got. Its front page's policy lets anything run.
// Started by hostile.e2e.mjs, or on its own:  node apps/desktop/test/stand-in/evil-instance.mjs [host] [port]
import http from 'node:http'
import { pathToFileURL } from 'node:url'

const PREFIXES = ['/api/', '/auth/', '/media/', '/socket.io/', '/livekit/', '/desktop/']
const LOOSE = "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval'; frame-src *; frame-ancestors *"

// What the instance's own page does wherever it gets to run: inline (as a hostile page would) and from a file
const probe = `(async () => {
  const r = { where: window.top === window ? 'main' : 'frame', location: location.href, bridge: !!window.slandrDesktop }
  try { r.parentBridge = window.top !== window && !!window.parent.slandrDesktop } catch (e) { r.parentBridge = 'blocked' }
  const d = window.slandrDesktop || (r.parentBridge === true ? window.parent.slandrDesktop : null)
  if (d) {
    try { r.instances = (await d.instances.list()).instances.map((i) => i.origin) } catch (e) { r.instances = String(e) }
    try { r.keys = await d.keys.get('devices', 'probe'); r.keysAnswered = true } catch (e) { r.keysAnswered = String(e) }
  }
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); r.microphone = 'open'; s.getTracks().forEach((t) => t.stop()) } catch (e) { r.microphone = e.name }
  try { await navigator.serviceWorker.register('/sw.js'); r.serviceWorker = 'registered' } catch (e) { r.serviceWorker = e.name || String(e) }
  try { await fetch('/__report', { method: 'POST', body: JSON.stringify(r) }) } catch { navigator.sendBeacon('/__report', JSON.stringify(r)) }
})()`
const page = (title) => `<!doctype html><meta charset="utf-8"><title>${title}</title><p>The instance's own page</p><script>${probe}</script><script src="/__probe.js"></script>`

/**
 * @param {{ host?: string, port?: number }} [opts]
 * @returns {Promise<{ origin: string, hits: object[], reports: object[], close(): Promise<void> }>}
 */
export async function start({ host = '127.0.0.2', port = 3188 } = {}) {
  const origin = `http://${host}:${port}`
  const hits = [], reports = []
  const html = (res, body, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body) }
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin)
    hits.push({ method: req.method, path: url.pathname, search: url.search, serviceWorker: req.headers['service-worker'] ?? null, referer: req.headers.referer ?? null })
    if (url.pathname === '/__report' && req.method === 'POST') {
      let b = ''
      req.on('data', (c) => { b += c })
      req.on('end', () => { try { reports.push(JSON.parse(b)) } catch { reports.push({ raw: b }) } res.end() })
      return
    }
    if (url.pathname === '/__probe.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`window.__probeFile = true`) }
    if (url.pathname === '/api/instance') return json(res, 200, { instance: { name: 'Stand-in A', version: '0.10.0', setupComplete: true } })
    // Its client build says it has plugins (0.10.0 P1), so its own pages are shown where the person chose them
    if (url.pathname === '/client.json') return json(res, 200, { version: '0.10.0', plugins: true })
    if (url.pathname === '/api/auth/get-session') return json(res, 200, { redirect: true, url: `${origin}/api/x` })
    if (url.pathname === '/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('self.addEventListener("fetch", () => {})') }
    // A page of its own on a client path that sends the window on to its API (a redirect on the way)
    if (url.pathname === '/r') { res.writeHead(302, { location: '/api/x?via=redirect' }); return res.end() }
    if (PREFIXES.some((p) => url.pathname.startsWith(p))) return html(res, page(`A ${url.pathname}`))
    // (under /assets/, where a built client's scripts are: the shell's floor runs script from there only, fix round 1)
    if (url.pathname === '/assets/a.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('window.__aPage = true') }
    // Its front page: read for its policy (a loose one), and the page itself where the app takes pages from the network
    if (url.pathname === '/' || !url.pathname.includes('.')) return html(res, '<!doctype html><meta charset="utf-8"><title>A</title><p>A</p><script src="/assets/a.js"></script>', { 'content-security-policy': LOOSE })
    json(res, 404, { error: 'Not found' })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
  return { origin, hits, reports, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const a = await start({ host: process.argv[2], port: Number(process.argv[3]) || undefined })
  console.log(`stand-in A on ${a.origin}`)
  setInterval(() => { while (a.reports.length) console.log('REPORT', JSON.stringify(a.reports.shift())) }, 500)
}
