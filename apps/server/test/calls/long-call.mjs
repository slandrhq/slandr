// The long call (0.9.16): one call kept up for hours, watched every minute for
// anything that grows without bound. Fake participants (browsers with a fake
// tone, and a fake camera for some) and one real browser in the app, the one
// measured: its JS heap (after a garbage collection) and DOM nodes, LiveKit's
// memory (its container's), the API's (the process listening on its port),
// the events the app's socket receives, the presence list and who the API
// says is in the call, and its received audio packets still rising.
// Writes a CSV, a row a sample (a minute, or EVERY_SECONDS), and a summary
// with each one's growth per hour.
//
//   cd apps/server/test/calls
//   node long-call.mjs                      four hours, three fake people (one on camera)
//   HOURS=1 PEOPLE=5 CAMERAS=2 OUT=~/long-call node long-call.mjs
//
// Runs against the development stack: the app from Vite (APP_URL, 5173), the
// API (API_URL, 3000) and its LiveKit container (LIVEKIT_CONTAINER; unset, the one Docker Compose runs as its livekit
// service, which it names <folder>-livekit-1 after the clone's folder). Nothing else should change the API or the app while it
// runs (a watcher restarting the API, or Vite reloading the page, is in the
// numbers). Every browser is muted. Ctrl+C stops early and still writes the summary.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toneFile } from './harness.mjs'

const { REPO, BASE, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, sleep } = await import('../integration/helpers.mjs')
const require = createRequire(`${REPO}/apps/server/package.json`)
const { chromium } = require('@playwright/test')
const Redis = require('ioredis')

const HOURS = Number(process.env.HOURS ?? 4)
const EVERY = Number(process.env.EVERY_SECONDS ?? 60) * 1000
const PEOPLE = Number(process.env.PEOPLE ?? 3)
const CAMERAS = Math.min(PEOPLE, Number(process.env.CAMERAS ?? 1))
const APP = process.env.APP_URL ?? 'http://localhost:5173'
// LiveKit's container: the only running one Docker Compose labels as its `livekit` service, else the name Compose would
// give it from here (COMPOSE_PROJECT_NAME, or the clone's folder in lower case)
const CONTAINER = process.env.LIVEKIT_CONTAINER ?? (() => {
  let names = []
  try { names = execFileSync('docker', ['ps', '--filter', 'label=com.docker.compose.service=livekit', '--format', '{{.Names}}'], { encoding: 'utf8', timeout: 20_000 }).split('\n').filter(Boolean) } catch { /* no Docker here: the name below */ }
  if (names.length === 1) return names[0]
  return `${(process.env.COMPOSE_PROJECT_NAME ?? path.basename(fileURLToPath(new URL('../../../../', import.meta.url)))).toLowerCase().replace(/[^a-z0-9_-]/g, '')}-livekit-1`
})()
const API_PORT = Number(new URL(BASE).port || 80)
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
const OUT = (process.env.OUT ?? path.join(process.cwd(), `long-call-${stamp}`)).replace(/^~(?=\/)/, os.homedir())
mkdirSync(OUT, { recursive: true })
const CSV = path.join(OUT, 'long-call.csv')
const P = 'it-long'

// One row a sample: the counts with `_new` are since the sample before
const COLUMNS = ['sample', 'minutes', 'at', 'heap_mb', 'dom_nodes', 'listeners', 'livekit_mb', 'api_rss_mb', 'socket_events', 'socket_events_new',
  'presence_entries', 'my_sockets', 'in_call_api', 'in_call_livekit_view', 'audio_packets', 'audio_packets_new', 'status']
const say = (...a) => console.log(new Date().toLocaleTimeString(), ...a)

// ---------------------------------------------------------------- what's measured outside the browser
/** "123.4MiB / 15.5GiB" → MB */
function livekitMb() {
  try {
    const usage = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', CONTAINER], { encoding: 'utf8', timeout: 20_000 }).split('/')[0].trim()
    const n = parseFloat(usage), unit = usage.replace(/[\d.\s]/g, '')
    return Math.round(n * ({ B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit] ?? 1) * 10) / 10
  } catch { return null }
}
/** The API's resident memory: the process listening on its port. */
function apiRssMb() {
  try {
    const pid = /pid=(\d+)/.exec(execFileSync('ss', ['-ltnpH', `sport = :${API_PORT}`], { encoding: 'utf8' }))?.[1]
    const kb = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1])
    return Math.round((kb / 1024) * 10) / 10
  } catch { return null }
}

// ---------------------------------------------------------------- the summary
/** Least squares: how much a column grows per hour, from its points after the first few minutes (the call settling). */
function growth(rows, key) {
  const warm = Math.min(5, Math.floor(rows.length / 4))
  const pts = rows.slice(warm).filter((r) => typeof r[key] === 'number').map((r) => [r.minutes / 60, r[key]])
  if (pts.length < 2) return null
  const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n
  const den = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0)
  const slope = den ? pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / den : 0
  const vals = pts.map((p) => p[1])
  return { first: vals[0], last: vals[vals.length - 1], min: Math.min(...vals), max: Math.max(...vals), perHour: Math.round(slope * 100) / 100 }
}
function summarize(rows, meta) {
  const keys = ['heap_mb', 'dom_nodes', 'listeners', 'livekit_mb', 'api_rss_mb', 'socket_events_new', 'presence_entries', 'my_sockets', 'in_call_api']
  const each = Object.fromEntries(keys.map((k) => [k, growth(rows, k)]))
  // Packets a minute, whatever the sampling
  const audio = rows.slice(1).map((r) => r.audio_packets_new * (60_000 / meta.everySeconds / 1000)).filter((x) => Number.isFinite(x)).map(Math.round)
  const silent = audio.filter((x) => x < 100).length
  const statuses = [...new Set(rows.map((r) => r.status))]
  const summary = {
    ...meta, minutes: rows.length ? Math.round(rows[rows.length - 1].minutes) : 0, growth: each,
    audio: { minPacketsPerMinute: audio.length ? Math.min(...audio) : null, samplesUnder100AMinute: silent, flowingAtTheEnd: (audio[audio.length - 1] ?? 0) >= 100 },
    statuses,
  }
  const line = (k, label, unit) => {
    const g = each[k]
    return g ? `| ${label} | ${g.first} | ${g.last} | ${g.min}–${g.max} | ${g.perHour > 0 ? '+' : ''}${g.perHour} ${unit}/h |` : `| ${label} | – | – | – | – |`
  }
  const md = [
    `# The long call, ${meta.startedAt}`, '',
    `${summary.minutes} minutes of ${meta.hours} h planned; ${meta.people} fake people (${meta.cameras} on camera) and one measured browser (Chromium ${meta.browser}); sampled every ${meta.everySeconds} s. Growth is a least-squares line through the samples after the first few minutes.`, '',
    '| What | First | Last | Range | Growth |', '|---|---|---|---|---|',
    line('heap_mb', 'Browser JS heap (after GC)', 'MB'), line('dom_nodes', 'Browser DOM nodes', 'nodes'), line('listeners', 'Browser event listeners', 'listeners'),
    line('livekit_mb', 'LiveKit memory', 'MB'), line('api_rss_mb', 'API resident memory', 'MB'), line('socket_events_new', 'Socket events between samples', 'events'),
    line('presence_entries', 'Presence list (Redis entries)', 'entries'), line('my_sockets', 'The measured person’s sockets', 'sockets'), line('in_call_api', 'In the call, as the API says', 'people'), '',
    `Audio: at least ${summary.audio.minPacketsPerMinute ?? '–'} packets received a minute; ${silent} sample(s) under 100 a minute; ${summary.audio.flowingAtTheEnd ? 'still flowing at the end' : 'NOT flowing at the end'}.`,
    `The measured call's states: ${statuses.join(', ')}.`, '',
  ].join('\n')
  writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  writeFileSync(path.join(OUT, 'summary.md'), md)
  return md
}

// ---------------------------------------------------------------- the call
await cleanupLeftovers(P)
const redis = new Redis(process.env.REDIS_URL ?? (readFileSync(path.join(REPO, '.env'), 'utf8').match(/^REDIS_URL=(.*)$/m)?.[1].trim() ?? 'redis://localhost:6379'))
const users = [], rows = []
let fakes, measured, owner, serverId, stopping = false
const startedAt = new Date().toISOString()
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true })
try {
  owner = await signUp(P, 'me', 'Measured Person')
  users.push(owner)
  for (let i = 0; i < PEOPLE; i++) users.push(await signUp(P, `fake${i}`, `Fake ${i + 1}`, { host: false }))
  serverId = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Long call' })).json.server.id
  await joinByInvite(owner, serverId, ...users.slice(1))
  const channelId = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'marathon', type: 'voice' })).json.channel.id

  const tone = toneFile(path.join(OUT, '.media'))
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${tone}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio']
  fakes = await chromium.launch({ args })
  measured = await chromium.launch({ args })
  const open = async (browser, u, before) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference', permissions: ['microphone', 'camera'] })
    await ctx.addCookies(u.cookie.split('; ').map((c) => { const i = c.indexOf('='); return { name: c.slice(0, i), value: c.slice(i + 1), url: APP } }))
    // The tone is steady, and automatic sensitivity would take it for the room's noise and gate it: the gate open, so voice flows all along
    await ctx.addInitScript(() => { try { localStorage.setItem('slandr.voice', JSON.stringify({ autoSensitivity: false, sensitivity: 0 })) } catch { /* none */ } })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => say(`[${u.name}] page error: ${e.message}`))
    await before?.(page)
    await page.goto(`${APP}/channels/${serverId}/${channelId}`)
    await page.getByRole('button', { name: 'Join voice', exact: true }).click()
    await page.getByRole('toolbar', { name: 'Voice controls' }).waitFor({ timeout: 30_000 })
    return page
  }
  for (let i = 0; i < PEOPLE; i++) {
    const page = await open(fakes, users[i + 1])
    if (i < CAMERAS) await page.getByRole('button', { name: 'Turn on camera' }).first().click().catch(() => say(`Fake ${i + 1}: no camera button`))
  }
  // The measured page: its own DevTools session from before it opens, so the app's socket is seen from the start
  let cdp = null
  const sockets = new Map()
  let events = 0
  const me = await open(measured, owner, async (page) => {
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await cdp.send('Network.enable')
    cdp.on('Network.webSocketCreated', ({ requestId, url }) => sockets.set(requestId, url))
    cdp.on('Network.webSocketFrameReceived', ({ requestId }) => { if (/socket\.io/.test(sockets.get(requestId) ?? '')) events++ })
  })
  say(`in the call: ${PEOPLE} fake people (${CAMERAS} on camera) and the measured browser; ${HOURS} h; writing ${OUT}`)

  writeFileSync(CSV, COLUMNS.join(',') + '\n')
  const start = Date.now()
  let lastEvents = 0, lastPackets = null
  for (let sample = 0; !stopping && Date.now() - start <= HOURS * 3_600_000; sample++) {
    await cdp.send('HeapProfiler.collectGarbage').catch(() => {})
    const { metrics } = await cdp.send('Performance.getMetrics')
    const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]))
    const inPage = await me.evaluate(async () => {
      const room = window.slandrRoom
      let packets = 0
      for (const p of room?.remoteParticipants.values() ?? []) {
        const pub = p.getTrackPublication('microphone')
        const report = pub?.track ? await pub.track.getRTCStatsReport().catch(() => null) : null
        report?.forEach((s) => { if (s.type === 'inbound-rtp') packets += s.packetsReceived ?? 0 })
      }
      return { packets, status: window.slandrVoice?.getState().connection?.status ?? 'none', inRoom: room ? room.remoteParticipants.size + 1 : 0 }
    }).catch(() => ({ packets: null, status: 'page gone', inRoom: null }))
    const voice = (await http(owner.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
    const row = {
      sample, minutes: Math.round(((Date.now() - start) / 60_000) * 100) / 100, at: new Date().toISOString(),
      heap_mb: Math.round((m.JSHeapUsedSize / 1048576) * 10) / 10, dom_nodes: m.Nodes, listeners: m.JSEventListeners,
      livekit_mb: livekitMb(), api_rss_mb: apiRssMb(),
      socket_events: events, socket_events_new: events - lastEvents,
      presence_entries: await redis.hlen('presence'), my_sockets: Number(await redis.hget('presence', owner.id) ?? 0),
      in_call_api: voice?.channels?.[channelId]?.length ?? null,
      in_call_livekit_view: inPage.inRoom,
      audio_packets: inPage.packets, audio_packets_new: lastPackets === null || inPage.packets === null ? null : inPage.packets - lastPackets,
      status: inPage.status,
    }
    lastEvents = events
    lastPackets = inPage.packets
    rows.push(row)
    appendFileSync(CSV, COLUMNS.map((c) => row[c] ?? '').join(',') + '\n')
    // The summary so far, every ten samples, so a run that's stopped hard still leaves one
    if (sample % 10 === 0 && sample > 0) summarize(rows, { startedAt, hours: HOURS, people: PEOPLE, cameras: CAMERAS, everySeconds: EVERY / 1000, browser: measured.version(), livekit: CONTAINER })
    if (sample % 10 === 0) say(`${row.minutes} min: heap ${row.heap_mb} MB, ${row.dom_nodes} nodes, LiveKit ${row.livekit_mb} MB, API ${row.api_rss_mb} MB, ${row.audio_packets_new ?? '–'} audio packets, ${row.in_call_api} in the call, ${row.status}`)
    const next = start + (sample + 1) * EVERY
    while (!stopping && Date.now() < next) await sleep(Math.min(1000, next - Date.now()))
  }
} catch (err) {
  say(`stopped: ${err.stack ?? err}`)
} finally {
  const md = summarize(rows, { startedAt, hours: HOURS, people: PEOPLE, cameras: CAMERAS, everySeconds: EVERY / 1000, browser: measured?.version() ?? '?', livekit: CONTAINER })
  console.log(`\n${md}\nCSV and summary in ${OUT}`)
  await measured?.close().catch(() => {})
  await fakes?.close().catch(() => {})
  if (serverId) await http(owner.cookie, 'DELETE', `/api/servers/${serverId}`).catch(() => {})
  for (const u of users) await deleteAccount(u).catch(() => {})
  redis.disconnect()
  process.exit(0)
}
