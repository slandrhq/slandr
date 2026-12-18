// The bad-network harness (0.9.16), for the call suites that need it: the
// test LiveKit (compose.yml here), a second API pointed at it, and a small
// proxy that serves the app as Vite does in development but sends the API
// and LiveKit's signalling to these two. The development API, Vite and
// LiveKit are left alone. See README.md here.
//
//   const calls = await startCalls({ tokenTtl: 20 })
//   calls.app                   where the browsers open the app (http://localhost:5190)
//   await calls.impair('loss', 5) / ('delay', 200, 30) / ('upload', '1mbit') / ('cut') / ('clear')
//   await calls.restartLiveKit() / calls.restartApi()
//   await calls.stop()          the proxy, the API and the containers
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../../..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const LIVEKIT = { host: '172.31.77.10', port: 7880 }

// The repository's .env, for LiveKit's key and secret and the database
const dotenv = existsSync(path.join(REPO, '.env')) ? readFileSync(path.join(REPO, '.env'), 'utf8') : ''
const envVar = (name, fallback) => process.env[name] ?? dotenv.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim() ?? fallback

/**
 * The second API's Redis (0.10.0): CALLS_REDIS_URL, or CALLS_REDIS_DB on the API's own Redis server, from the
 * environment or the repository's .env (.env.example has CALLS_REDIS_DB=1 for development), and never the API under
 * test's own database: the two APIs keep who is in which call there, and the one under test, with no calls on its own
 * LiveKit, would clear the second's. Until 0.10.0 it was database 1 whatever the lane, which a lane's run would share
 * with whoever else used it. Neither set: the harness stops, saying so.
 */
/** Where a Redis URL points, compared as one: its host (localhost as 127.0.0.1), its port (6379 unless said), its database (0 unless said) */
function redisTarget(url) {
  const u = new URL(url)
  const host = u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1' ? '127.0.0.1' : u.hostname
  const db = /^\/?(\d*)$/.exec(u.pathname)?.[1] || u.searchParams.get('db') || '0'
  return `${host}:${u.port || '6379'}/${Number(db)}`
}
function otherDatabase(url) {
  const theirs = redisTarget(url)
  const sameAs = (candidate, what) => {
    if (redisTarget(candidate) === theirs) throw new Error(`${what} is the API under test's own Redis database (${theirs}): the calls API needs another`)
    return candidate
  }
  const own = envVar('CALLS_REDIS_URL')
  if (own) return sameAs(own, 'CALLS_REDIS_URL')
  const db = envVar('CALLS_REDIS_DB')
  if (db === undefined || db === '') {
    throw new Error('Set CALLS_REDIS_DB (in .env, or the environment) to a Redis database of the calls API\'s own, other than the API under test\'s (development: 1, as .env.example has it), or CALLS_REDIS_URL to a Redis of its own')
  }
  if (!/^\d{1,2}$/.test(db.trim())) throw new Error(`CALLS_REDIS_DB must be a Redis database's number (development: 1), not "${db}"`)
  const u = new URL(url)
  u.pathname = `/${Number(db)}`
  return sameAs(u.toString(), 'CALLS_REDIS_DB')
}

function compose(args, env) {
  return execFileSync('docker', ['compose', '-f', path.join(HERE, 'compose.yml'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000 }).toString()
}

/**
 * Serves the app on `port`: /api, /auth, /media and /socket.io to the API, /livekit to LiveKit (as nginx and
 * Vite do), everything else to Vite. WebSockets pass straight through.
 */
function startProxy({ port, api, vite, apiInApp }) {
  const route = (url) => {
    if (/^\/(api|auth|media|socket\.io)(\/|\?|$)/.test(url)) return { ...api, path: url }
    if (/^\/livekit(\/|\?|$)/.test(url)) return { ...LIVEKIT, path: url.replace(/^\/livekit/, '') || '/' }
    return { ...vite, path: url }
  }
  const server = http.createServer((req, res) => {
    const to = route(req.url)
    // In development the sign-in client names the development API's own address (src/lib/auth-client.ts), which
    // wouldn't take requests from this origin: here it asks this address instead, so sign-in goes to this API too.
    // And where the app's Vite was given an API of its own (VITE_API_URL, as a lane's is: 0.10.0), every module that
    // names it asks this address too, so nothing reaches that API. (Only the app's own modules name it.)
    const authClient = /^\/src\/lib\/auth-client\.ts(\?|$)/.test(req.url) || (apiInApp.length > 0 && /^\/(src|@fs)\//.test(req.url))
    const headers = authClient ? { ...req.headers, 'accept-encoding': 'identity', 'if-none-match': '' } : req.headers
    const up = http.request({ host: to.host, port: to.port, method: req.method, path: to.path, headers }, (answer) => {
      if (!authClient) {
        res.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
        answer.pipe(res)
        return
      }
      const chunks = []
      answer.on('data', (c) => chunks.push(c))
      answer.on('end', () => {
        let body = Buffer.concat(chunks).toString()
        for (const address of ['http://localhost:3000', ...apiInApp]) body = body.replaceAll(`"${address}"`, 'window.location.origin').replaceAll(`'${address}'`, 'window.location.origin')
        const { 'content-length': _, etag: __, ...rest } = answer.headers
        res.writeHead(answer.statusCode ?? 502, { ...rest, 'cache-control': 'no-store' })
        res.end(body)
      })
    })
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  server.on('upgrade', (req, socket, head) => {
    const to = route(req.url)
    const up = net.connect(to.port, to.host, () => {
      const lines = [`${req.method} ${to.path} HTTP/1.1`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      up.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head?.length) up.write(head)
      socket.pipe(up).pipe(socket)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
    up.on('close', () => socket.destroy())
    socket.on('close', () => up.destroy())
  })
  // Keep-alive sockets would hold close() open
  const open = new Set()
  server.on('connection', (s) => { open.add(s); s.on('close', () => open.delete(s)) })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    close: () => new Promise((done) => { for (const s of open) s.destroy(); server.close(() => done()) }),
  })))
}

// (vite: the app's Vite, APP_URL as the browser suites take it, 5173 unless set, 0.10.0)
export async function startCalls({ apiPort = 3990, proxyPort = 5190, vite = process.env.APP_URL ?? 'http://127.0.0.1:5173', tokenTtl, log } = {}) {
  // (asked first, so a missing setting stops it before any container starts)
  const callsRedis = otherDatabase(envVar('REDIS_URL', 'redis://localhost:6379'))
  const env = {
    ...process.env,
    LIVEKIT_API_KEY: envVar('LIVEKIT_API_KEY', 'devkey'),
    LIVEKIT_API_SECRET: envVar('LIVEKIT_API_SECRET', 'dev-secret-dev-secret-dev-secret-00'),
    CALLS_API_PORT: String(apiPort),
  }
  compose(['up', '-d', '--build', '--wait'], env)
  const app = `http://localhost:${proxyPort}`
  // The second API listens on the host's address on `ctl` (0.10.0), where LiveKit's webhooks reach it and the proxy and
  // the suites too, whatever HOST the API under test was given (a lane's is 127.0.0.1, which LiveKit's container can't
  // reach), and nowhere else
  const API_HOST = '172.31.78.1'
  const apiUrl = `http://${API_HOST}:${apiPort}`
  // As the development API runs, but on its own port and Redis database, with this LiveKit (its API over the clean
  // network), and the app's address being the proxy's (sign-in's trusted origin, and where browsers find LiveKit)
  const apiEnv = {
    ...env, PORT: String(apiPort), HOST: API_HOST, CLIENT_URL: app, LIVEKIT_HOST: `http://172.31.78.10:${LIVEKIT.port}`, LIVEKIT_URL: '',
    REDIS_URL: callsRedis,
    ...(tokenTtl && { LIVEKIT_TOKEN_TTL: String(tokenTtl) }),
    // (0.10.0: an unset NODE_ENV is production, test hooks off and limits on; this API is a test's)
    NODE_ENV: envVar('NODE_ENV', 'test'),
  }
  let api = null
  const startApi = async () => {
    api = spawn(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['src/app.ts'], { cwd: path.join(REPO, 'apps/server'), env: apiEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    const sink = (chunk) => log?.(chunk.toString())
    api.stdout.on('data', sink)
    api.stderr.on('data', sink)
    for (let i = 0; i < 120; i++) {
      if (await fetch(`${apiUrl}/api/instance`).then((r) => r.ok).catch(() => false)) return true
      await sleep(500)
    }
    throw new Error(`the calls API didn't start on ${apiPort}`)
  }
  const stopApi = async () => {
    if (!api || api.exitCode !== null) return
    const was = api
    was.kill('SIGTERM')
    await new Promise((r) => { was.once('exit', r); setTimeout(r, 8000) })
    if (was.exitCode === null) was.kill('SIGKILL')
  }
  await startApi()
  const viteUrl = new URL(vite)
  // The address the app's Vite was given for its API, if any (VITE_API_URL; a lane's is its own Vite), in both spellings
  const given = process.env.VITE_API_URL ?? (viteUrl.port !== '5173' ? viteUrl.origin : '')
  const apiInApp = given ? [...new Set([given, given.replace('://127.0.0.1', '://localhost'), given.replace('://localhost', '://127.0.0.1')])] : []
  const proxy = await startProxy({ port: proxyPort, api: { host: API_HOST, port: apiPort }, vite: { host: viteUrl.hostname, port: Number(viteUrl.port) }, apiInApp })

  const impairScript = path.join(HERE, 'impair.sh')
  const impair = async (...args) => execFileSync(impairScript, args.map(String), { stdio: ['ignore', 'pipe', 'pipe'] }).toString()

  return {
    app, apiUrl,
    impair,
    /** LiveKit's process stopped and started again (its rooms are in memory: every call is gone from it). */
    async restartLiveKit() {
      compose(['restart', '-t', '2', 'livekit'], env)
      for (let i = 0; i < 60; i++) {
        if (await fetch(`http://172.31.78.10:${LIVEKIT.port}/`).then((r) => r.ok).catch(() => false)) return
        await sleep(250)
      }
    },
    /** The API stopped, and after `downFor` ms started again; `tokenTtl` changes its tokens' lifetime from then on (null: the usual). */
    async restartApi(downFor = 2000, { tokenTtl: ttl } = {}) {
      await stopApi()
      if (ttl !== undefined) {
        if (ttl) apiEnv.LIVEKIT_TOKEN_TTL = String(ttl)
        else delete apiEnv.LIVEKIT_TOKEN_TTL
      }
      await sleep(downFor)
      await startApi()
    },
    /** Who LiveKit has in a room (its own view, over the clean network), by identity. */
    async inRoom(room) {
      const { RoomServiceClient } = await import(path.join(REPO, 'apps/server/node_modules/livekit-server-sdk/dist/index.js'))
      const service = new RoomServiceClient(`http://172.31.78.10:${LIVEKIT.port}`, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET)
      return (await service.listParticipants(room).catch(() => [])).map((p) => p.identity).sort()
    },
    async stop({ keepContainers = false } = {}) {
      await proxy.close().catch(() => {})
      await stopApi().catch(() => {})
      await impair('clear').catch(() => {})
      if (!keepContainers) compose(['down', '-t', '2'], env)
    },
  }
}

// ---------------------------------------------------------------- the browsers' side

/** A steady 440 Hz tone, five seconds looped, for Chromium's fake microphone (its own beeps go silent in a second call). */
export function toneFile(dir) {
  const rate = 48000, samples = rate * 5
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), 44 + i * 2)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'calls-tone.wav')
  writeFileSync(file, wav)
  return file
}

/**
 * Each engine's launch options for fake media: a tone and a moving picture, no permission prompts, sound allowed to
 * play but silent on the machine's speakers (the statistics are the receiver's WebRTC ones, not what plays).
 */
export function mediaEngines(toneDir) {
  return {
    chromium: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${toneFile(toneDir)}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'] },
    firefox: { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0, 'media.volume_scale': '0.0' } },
    // WebKit has no fake microphone or camera: it joins to listen and watch, where it can join at all
    webkit: {},
  }
}

/**
 * What a page receives in its call, from the browser's own statistics (getStats through LiveKit's tracks), as
 * running totals per remote track. The difference of two readings is what arrived between them (statsBetween).
 * Needs the development build's window.slandrRoom.
 */
export const readStats = (page) => page.evaluate(async () => {
  const room = window.slandrRoom
  const out = { at: performance.now(), tracks: {}, weak: !!window.slandrVoice?.getState().connection?.weak, quality: room?.localParticipant.connectionQuality ?? null }
  if (!room) return out
  for (const p of room.remoteParticipants.values()) {
    for (const pub of p.trackPublications.values()) {
      if (!pub.track || !pub.isSubscribed || (pub.source !== 'microphone' && pub.source !== 'camera')) continue
      const report = await pub.track.getRTCStatsReport().catch(() => null)
      report?.forEach((s) => {
        if (s.type !== 'inbound-rtp') return
        out.tracks[`${p.identity}:${pub.source}`] = {
          kind: s.kind, packetsLost: s.packetsLost ?? 0, packetsReceived: s.packetsReceived ?? 0,
          concealedSamples: s.concealedSamples ?? 0, totalSamplesReceived: s.totalSamplesReceived ?? 0,
          jitterBufferDelay: s.jitterBufferDelay ?? 0, jitterBufferEmittedCount: s.jitterBufferEmittedCount ?? 0,
          framesDecoded: s.framesDecoded ?? 0, frameWidth: s.frameWidth ?? 0, frameHeight: s.frameHeight ?? 0,
          freezeCount: s.freezeCount ?? 0, totalFreezesDuration: s.totalFreezesDuration ?? 0,
        }
      })
    }
  }
  return out
})

/**
 * What arrived between two readings, per kind: for voice the share of samples concealed (made up by the
 * receiver for packets that didn't come in time), packets lost and the jitter buffer's mean delay; for video
 * frames per second, the smallest picture received (its height), and freezes. The worst track of each kind.
 */
export function statsBetween(a, b) {
  const seconds = (b.at - a.at) / 1000
  const audio = [], video = []
  for (const [id, now] of Object.entries(b.tracks)) {
    const was = a.tracks[id]
    if (!was) continue
    const d = (k) => now[k] - was[k]
    const lost = d('packetsLost'), got = d('packetsReceived')
    const common = { id, lossShare: lost + got > 0 ? Math.max(0, lost) / (lost + got) : 0 }
    if (now.kind === 'audio') {
      audio.push({ ...common, concealedShare: d('totalSamplesReceived') > 0 ? d('concealedSamples') / d('totalSamplesReceived') : 1,
        bufferMs: d('jitterBufferEmittedCount') > 0 ? (1000 * d('jitterBufferDelay')) / d('jitterBufferEmittedCount') : null })
    } else {
      video.push({ ...common, fps: d('framesDecoded') / seconds, height: now.frameHeight, freezes: d('freezeCount'), frozenSeconds: d('totalFreezesDuration') })
    }
  }
  const worst = (list, key, dir) => list.reduce((w, x) => (w === null || (dir > 0 ? x[key] > w : x[key] < w) ? x[key] : w), null)
  return {
    seconds: Math.round(seconds * 10) / 10,
    audio: { tracks: audio.length, concealedShare: worst(audio, 'concealedShare', 1), lossShare: worst(audio, 'lossShare', 1), bufferMs: worst(audio.filter((x) => x.bufferMs !== null), 'bufferMs', 1) },
    video: { tracks: video.length, fps: worst(video, 'fps', -1), slowest: video.reduce((w, x) => (!w || x.fps < w.fps ? x : w), null)?.id ?? null, height: worst(video, 'height', -1), freezes: worst(video, 'freezes', 1), frozenSeconds: worst(video, 'frozenSeconds', 1), lossShare: worst(video, 'lossShare', 1) },
  }
}

/**
 * The ports a page's call uses on this machine: its ends of the connections to LiveKit (the publisher's and the
 * subscriber's), from the browser's own statistics. What impair(…, '--ports', …) needs to touch one person's call.
 */
export const callPorts = (page) => page.evaluate(async () => {
  const pcs = window.slandrRoom?.engine?.pcManager
  const ports = []
  for (const transport of [pcs?.publisher, pcs?.subscriber]) {
    const report = await transport?.getStats()?.catch(() => null)
    if (!report) continue
    let pair = null
    report.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = report.get(s.selectedCandidatePairId) })
    if (!pair) report.forEach((s) => { if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.selected || s.nominated)) pair = s })
    const local = pair && report.get(pair.localCandidateId)
    if (local?.port) ports.push(local.port)
  }
  return [...new Set(ports)].sort((a, b) => a - b)
})
