// A public server full of made-up content for every feature, so features can be tried and looked at in the app as they
// come online: "Test Grounds", eight mock people and two more for a held member, a channel per feature, DMs, friends,
// reports and a held message. It works through the API as those people (sign-up with instance invites the Creator makes,
// messages over the socket), so everything it makes goes through the app's own rules.
//
//   node apps/server/scripts/seed-test-server.mjs                 make it, or top it up (a second run adds nothing twice)
//   node apps/server/scripts/seed-test-server.mjs --reset         delete the server and the mock accounts, nothing else
//   node apps/server/scripts/seed-test-server.mjs --backdate      also spread the messages over past days (needs the database)
//
// Settings (flag or environment variable):
//   --api URL               SEED_API              the API (default http://localhost:3000)
//   --origin URL            SEED_ORIGIN           the instance's own address, sent as Origin and used in links
//                                                 (default CLIENT_URL from the repo's .env, else http://localhost:5173)
//   --creator-email E       SEED_CREATOR_EMAIL    the instance's Creator (or an Admin with Manage access and Public servers):
//   --creator-password P    SEED_CREATOR_PASSWORD   makes the instance invites the mock people sign up with, and approves
//                                                 the server's public listing. Not needed for --reset.
//   --creator-cookie C      SEED_CREATOR_COOKIE   a signed-in Creator's Cookie header instead (when it has two-factor on)
//   --password P            SEED_PASSWORD         the mock people's shared password (default test-grounds-2026)
//   --domain D              SEED_DOMAIN           their address domain (default test-grounds.example): mock-<name>@<domain>
//   --long N                SEED_LONG             messages in #long-channel (default 3600)
//   --database-url URL      DATABASE_URL          for --backdate only (else the repo's .env); the server's id is looked
//                                                 up there first, so another instance's database is never changed
//
// What it marks as its own: the server named "Test Grounds" owned by mock-mara@<domain>, and accounts whose addresses
// start with mock- at the domain. --reset deletes the server, then those accounts (their DMs and friendships go with them).
//
// Rate limits: run it against an instance with RATE_LIMITS off (the default outside production). With them on it backs
// off on every 429 and still gets there, but uploads (20 every ten minutes) make it slow (its sign-ups go through group
// invites, 0.10.0 k4c, so they aren't held to 10 an hour; with the sign-up check on, each answers it).
//
// The second round (2026-10-25, seed-content.mjs): thirteen more #gallery posts, one of them a short pixel-art video,
// and eight more #handbook pages, added to what's there by title, so a run on an older Test Grounds tops it up. The
// video plays only where the server can prepare videos, which takes ffmpeg and ffprobe (FFMPEG_PATH / FFPROBE_PATH, or
// on the PATH); without them it's skipped and the summary says so.
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { secondRound, VIDEO_POST } from './seed-content.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const fromServer = createRequire(`${REPO}/apps/server/package.json`)
const sharp = fromServer('sharp')
const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')

// ---------------------------------------------------------------- settings
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const opt = (name, envName, fallback) => {
  const i = argv.indexOf(`--${name}`)
  if (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  return process.env[envName] ?? fallback
}
if (flag('help') || flag('h')) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''))
  process.exit(0)
}
const dotenv = existsSync(`${REPO}/.env`) ? readFileSync(`${REPO}/.env`, 'utf8') : ''
const fromDotenv = (name) => dotenv.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim()
const API = opt('api', 'SEED_API', 'http://localhost:3000').replace(/\/$/, '')
const ORIGIN = opt('origin', 'SEED_ORIGIN', fromDotenv('CLIENT_URL') ?? 'http://localhost:5173').replace(/\/$/, '')
const PASSWORD = opt('password', 'SEED_PASSWORD', 'test-grounds-2026')
const DOMAIN = opt('domain', 'SEED_DOMAIN', 'test-grounds.example')
const LONG = Number(opt('long', 'SEED_LONG', '3600'))
const RESET = flag('reset')
const BACKDATE = flag('backdate')
const SERVER_NAME = 'Test Grounds'
const PREFIX = 'mock-'

// ---------------------------------------------------------------- bookkeeping
const made = []      // what this run made, for the summary
const skipped = []   // what it couldn't make, and why
const note = (s) => { made.push(s); console.log(`  + ${s}`) }
const skip = (what, why) => { skipped.push(`${what}: ${why}`); console.log(`  - skipped ${what}: ${why}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function step(name, fn) {
  console.log(`· ${name}`)
  try { return await fn() } catch (err) { skip(name, err.message); return undefined }
}

// A seeded random, so the same run writes the same words
let seed = 20261021
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (list) => list[Math.floor(rnd() * list.length)]
const pickSome = (list, n) => [...list].sort(() => rnd() - 0.5).slice(0, n)

// ---------------------------------------------------------------- HTTP
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
async function request(cookie, method, url, { json, form, extra = {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    const headers = { Origin: ORIGIN, ...(cookie && { Cookie: cookie }), ...(json !== undefined && { 'Content-Type': 'application/json' }), ...(typeof extra === 'function' ? await extra() : extra) }
    const res = await fetch(API + url, { method, headers, body: form ? form() : json === undefined ? undefined : JSON.stringify(json) })
    if (res.status === 429 && attempt < 12) {
      const wait = Math.min(120, Number(res.headers.get('retry-after')) || 2 ** Math.min(attempt, 6))
      console.log(`    (429 on ${method} ${url}: waiting ${wait}s)`)
      await sleep(wait * 1000)
      continue
    }
    const text = await res.text()
    let body
    try { body = text ? JSON.parse(text) : null } catch { body = text }
    return { status: res.status, json: body, res }
  }
}
const http = (who, method, url, json) => request(who?.cookie ?? who, method, url, { json })
/**
 * The sign-up check's answer (0.10.0 k4c), when the instance asks one: its challenge solved here as the app solves it
 * (SHA-256 of salt + n up to its range, lib/signUpCheck.ts), sent as X-Slandr-Check. None while the check is off (404).
 */
async function checkAnswer(purpose = 'sign-up') {
  const res = await fetch(`${API}/api/sign-up-check/challenge?for=${purpose}`, { headers: { Origin: ORIGIN } })
  if (res.status === 404) return {}
  if (res.status !== 200) throw new Error(`the sign-up check's challenge: ${res.status}`)
  const c = await res.json()
  for (let n = 0; n <= c.maxnumber; n++) {
    if (createHash('sha256').update(c.salt + n).digest('hex') === c.challenge) {
      return { 'X-Slandr-Check': Buffer.from(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature })).toString('base64') }
    }
  }
  throw new Error('the sign-up check: no number in its range answers it')
}
/** A call that must work: returns its JSON, else throws with what the server said. */
async function must(who, method, url, json, ok = [200, 201, 204]) {
  const r = await http(who, method, url, json)
  if (!ok.includes(r.status)) throw new Error(`${method} ${url}: ${r.status} ${typeof r.json === 'string' ? r.json.slice(0, 200) : JSON.stringify(r.json)?.slice(0, 300)}`)
  return r.json
}
/** A multipart upload: text fields first (the server reads only the ones before the file), then the file. */
async function upload(who, url, { bytes, filename, type, fields = {} }) {
  const r = await request(who.cookie, 'POST', url, {
    form: () => {
      const f = new FormData()
      for (const [k, v] of Object.entries(fields)) f.append(k, v)
      f.append('file', new Blob([bytes], { type }), filename)
      return f
    },
  })
  if (![200, 201].includes(r.status)) throw new Error(`upload ${filename} to ${url}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`)
  return r.json
}

// ---------------------------------------------------------------- generated media
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`)
const gradient = (id, a, b, vertical = false) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`
const font = 'font-family="DejaVu Sans, Verdana, sans-serif" font-weight="700"'
function avatarPng(initials, a, b) {
  return sharp(svg(256, 256, `${gradient('g', a, b)}<rect width="256" height="256" fill="url(#g)"/><circle cx="205" cy="50" r="72" fill="#fff" opacity=".13"/>
    <text x="128" y="128" dy=".35em" text-anchor="middle" ${font} font-size="100" fill="#fff">${initials}</text>`)).png().toBuffer()
}
const PALETTES = [
  ['#fbbf24', '#fde68a', ['#65a30d', '#3f6212', '#1a2e05'], '#fff7ed'],
  ['#1e3a8a', '#93c5fd', ['#334155', '#1e293b', '#0f172a'], '#f8fafc'],
  ['#f97316', '#fecaca', ['#9a3412', '#7c2d12', '#431407'], '#fef3c7'],
  ['#0f766e', '#99f6e4', ['#115e59', '#134e4a', '#042f2e'], '#ecfeff'],
  ['#6d28d9', '#f0abfc', ['#5b21b6', '#4c1d95', '#2e1065'], '#fdf4ff'],
  ['#0369a1', '#e0f2fe', ['#94a3b8', '#64748b', '#334155'], '#ffffff'],
  ['#be123c', '#fda4af', ['#881337', '#4c0519', '#1c0410'], '#fff1f2'],
  ['#ca8a04', '#fef9c3', ['#a16207', '#713f12', '#422006'], '#fffbeb'],
]
/** A landscape picture: a sky, a sun and hills, different every time (JPEG, a few dozen KB). */
function landscape(w, h, palette = pick(PALETTES)) {
  const [sky1, sky2, hills, sun] = palette
  const layers = hills.map((c, i) => {
    const base = h * (0.42 + i * 0.16)
    let d = `M0 ${h} L0 ${base}`
    for (let x = 0; x < w; x += w / 7) d += ` Q${(x + w / 14).toFixed(0)} ${(base - 30 - rnd() * h * 0.14).toFixed(0)} ${(x + w / 7).toFixed(0)} ${(base - rnd() * h * 0.05).toFixed(0)}`
    return `<path d="${d} L${w} ${h} Z" fill="${c}"/>`
  }).join('')
  const stars = sky1.startsWith('#1e') || sky1.startsWith('#6d') ? Array.from({ length: 30 }, () => `<circle cx="${(rnd() * w).toFixed(0)}" cy="${(rnd() * h * 0.35).toFixed(0)}" r="${(1 + rnd() * 2).toFixed(1)}" fill="#fff" opacity=".7"/>`).join('') : ''
  return sharp(svg(w, h, `${gradient('s', sky1, sky2, true)}<rect width="${w}" height="${h}" fill="url(#s)"/>${stars}<circle cx="${(w * (0.2 + rnd() * 0.6)).toFixed(0)}" cy="${(h * 0.28).toFixed(0)}" r="${(Math.min(w, h) * 0.09).toFixed(0)}" fill="${sun}"/>${layers}`)).jpeg({ quality: 80 }).toBuffer()
}
/** A card with a big word on it: the server's icon, banner and search picture. */
function card(w, h, title, sub, a = '#14532d', b = '#22c55e') {
  return sharp(svg(w, h, `${gradient('c', a, b)}<rect width="${w}" height="${h}" fill="url(#c)"/>
    ${Array.from({ length: 6 }, (_, i) => `<circle cx="${(w * (i + 0.5)) / 6}" cy="${h * (i % 2 ? 0.85 : 0.15)}" r="${h * 0.35}" fill="#fff" opacity=".06"/>`).join('')}
    <text x="50%" y="${sub ? '46%' : '50%'}" dy=".35em" text-anchor="middle" ${font} font-size="${Math.round(h * (sub ? 0.22 : 0.42))}" fill="#fff">${title}</text>
    ${sub ? `<text x="50%" y="70%" dy=".35em" text-anchor="middle" font-family="DejaVu Sans, Verdana, sans-serif" font-size="${Math.round(h * 0.08)}" fill="#ecfdf5">${sub}</text>` : ''}`)).png().toBuffer()
}
const EMOJI = {
  tg_star: '<polygon points="64,8 80,46 120,48 88,74 100,116 64,92 28,116 40,74 8,48 48,46" fill="#facc15" stroke="#a16207" stroke-width="5"/>',
  tg_check: '<circle cx="64" cy="64" r="58" fill="#16a34a"/><path d="M34 66 L56 88 L96 42" stroke="#fff" stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  tg_flame: '<path d="M64 6 C78 40 106 52 100 88 C96 112 78 122 64 122 C44 122 26 108 26 84 C26 60 46 50 50 26 C58 40 60 50 64 6 Z" fill="#f97316"/><path d="M64 60 C72 78 86 84 82 102 C80 112 72 118 64 118 C54 118 46 110 46 98 C46 86 58 78 64 60 Z" fill="#fde047"/>',
  tg_heart: '<path d="M64 112 L14 62 C-2 44 10 12 36 14 C50 15 58 24 64 34 C70 24 78 15 92 14 C118 12 130 44 114 62 Z" fill="#e11d48"/>',
  tg_logo: '<rect x="4" y="4" width="120" height="120" rx="28" fill="#15803d"/><text x="64" y="64" dy=".35em" text-anchor="middle" font-family="DejaVu Sans, Verdana, sans-serif" font-weight="700" font-size="56" fill="#fff">TG</text>',
}
const emojiPng = (name) => sharp(svg(128, 128, EMOJI[name])).png().toBuffer()
/** A short sound: a few tones with a soft start and end (16-bit WAV, mono, 22,050 Hz). */
function wav(notes, { rate = 22050, noise = false } = {}) {
  const total = notes.reduce((s, n) => s + n.ms, 0)
  const samples = Math.round((total / 1000) * rate)
  const data = Buffer.alloc(samples * 2)
  let at = 0
  for (const n of notes) {
    const count = Math.round((n.ms / 1000) * rate)
    for (let i = 0; i < count && at < samples; i++, at++) {
      const t = i / rate
      const env = Math.min(1, i / (rate * 0.01)) * Math.min(1, (count - i) / (rate * 0.06))
      const v = noise ? (rnd() * 2 - 1) * Math.exp(-t * 18) : Math.sin(2 * Math.PI * n.hz * t) * 0.6 + Math.sin(4 * Math.PI * n.hz * t) * 0.15
      data.writeInt16LE(Math.round(v * env * 0.7 * 32767), at * 2)
    }
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}
const SOUNDS = {
  'Ding': () => wav([{ hz: 1318, ms: 500 }]),
  'Level up': () => wav([{ hz: 523, ms: 120 }, { hz: 659, ms: 120 }, { hz: 784, ms: 120 }, { hz: 1047, ms: 380 }]),
  'Sad trombone': () => wav([{ hz: 392, ms: 280 }, { hz: 370, ms: 280 }, { hz: 349, ms: 280 }, { hz: 330, ms: 700 }]),
  'Drum hit': () => wav([{ hz: 0, ms: 400 }], { noise: true }),
}
/** A one-page PDF with a few lines of text, its offsets counted so readers open it. */
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i ? 12 : 18} Tf 56 ${760 - i * 26} Td (${l.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => { const at = Buffer.byteLength(out); out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const xref = Buffer.byteLength(out)
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}

// ---------------------------------------------------------------- the cast
// Server roles: 'provost' and 'proctor' are the two every server starts with (0.9.21; the Ministrator and the Moderator
// before), found by their mark whatever they're called; the rest are made here, by name.
const CAST = [
  { key: 'mara', name: 'Mara Lind', owner: true, nick: 'Mara (host)', colors: ['#15803d', '#4ade80'], bio: 'Runs Test Grounds. Gardener, board gamer, breaker of things on purpose.', serverBio: 'Ask me anything about this place.', custom: { emoji: '🌱', text: 'Watering the test beds' }, roles: ['Builders'], adult: true },
  { key: 'theo', name: 'Theo Okafor', nick: 'Theo', colors: ['#1d4ed8', '#60a5fa'], bio: 'Backend by day, synth noodling by night.', serverBio: 'Provost. I fix the channels when they break.', custom: { emoji: '🎹', text: 'Patching a synth' }, roles: ['provost', 'Night Owls'], adult: true },
  { key: 'priya', name: 'Priya Rao', nick: 'Priya ✦ mod', colors: ['#7c3aed', '#c084fc'], bio: 'Moderator, illustrator, tea snob.', serverBio: 'Proctor. Ping me if something looks off.', custom: { emoji: '🍵', text: 'Second pot of the day' }, roles: ['proctor', 'Artists'], adult: false },
  { key: 'jonas', name: 'Jonas Berg', nick: 'Jonas', colors: ['#b45309', '#fbbf24'], bio: 'Woodworking, bikes, and the occasional sourdough disaster.', serverBio: 'Proctor on weekends.', custom: { emoji: '🪚', text: 'Sanding the cabinet doors' }, roles: ['proctor', 'Builders'], adult: false },
  { key: 'nadia', name: 'Nadia Vance', nick: 'Nadia draws', colors: ['#db2777', '#f9a8d4'], bio: 'Comics and character design. Will draw your cat.', serverBio: 'Gallery regular.', custom: null, roles: ['Artists', 'Playtesters'], adult: true, status: 'away' },
  { key: 'oskar', name: 'Oskar Moreau', nick: 'Oskar', colors: ['#0f766e', '#5eead4'], bio: 'Speedrunner. Currently 3 seconds off my best.', serverBio: 'Up at 3 a.m. more than I should be.', custom: { emoji: '🎮', text: 'Practising the skip' }, roles: ['Night Owls', 'Playtesters'], adult: true },
  { key: 'ines', name: 'Ines Sato', nick: 'Ines', colors: ['#0369a1', '#7dd3fc'], bio: 'Climbing, cameras, and spreadsheets for fun.', serverBio: 'I organise the meetups.', custom: { emoji: '🧗', text: 'At the wall till 8' }, roles: ['Builders', 'Artists'], adult: false },
  { key: 'felix', name: 'Felix Novak', nick: 'felix', colors: ['#525252', '#a3a3a3'], bio: 'new here', serverBio: null, custom: null, roles: [], adult: false },
  // For the held member: Sam is banned, and comes back from the same device as Sam Again
  { key: 'sam', name: 'Sam Spammer', nick: null, colors: ['#991b1b', '#f87171'], bio: 'Not a real person: banned for the held-member check.', custom: null, roles: [], extra: true },
  { key: 'sam2', name: 'Sam Again', nick: null, colors: ['#9a3412', '#fdba74'], bio: 'Not a real person: comes back after a ban, and waits.', custom: null, roles: [], extra: true },
]
const emailOf = (key) => `${PREFIX}${key}@${DOMAIN}`
const SAM_DEVICE = 'mock-sam-device-mark-0001'
const P = {} // key -> { id, cookie, name, ... }

// ---------------------------------------------------------------- accounts
async function signIn(email, password) {
  const r = await request(null, 'POST', '/api/auth/sign-in/email', { json: { email, password } })
  if (r.status !== 200) return null
  if (r.json?.twoFactorRedirect) throw new Error(`${email} has two-factor on: pass --creator-cookie instead`)
  return { id: r.json.user.id, cookie: cookieOf(r.res), email }
}
let creator = null
async function creatorSession() {
  if (creator) return creator
  const cookie = opt('creator-cookie', 'SEED_CREATOR_COOKIE')
  if (cookie) {
    const me = await http(cookie, 'GET', '/api/auth/me')
    if (me.status !== 200) throw new Error(`the Creator cookie isn't signed in (${me.status})`)
    creator = { id: me.json.user.id, cookie, email: me.json.user.email, own: false }
  } else {
    const email = opt('creator-email', 'SEED_CREATOR_EMAIL'), password = opt('creator-password', 'SEED_CREATOR_PASSWORD')
    if (!email || !password) throw new Error('give the Creator: --creator-email and --creator-password (or SEED_CREATOR_EMAIL / SEED_CREATOR_PASSWORD, or --creator-cookie)')
    const s = await signIn(email, password)
    if (!s) throw new Error(`couldn't sign in as ${email}`)
    creator = { ...s, own: true }
  }
  return creator
}
async function ensurePerson(c) {
  const email = emailOf(c.key)
  let s = await signIn(email, PASSWORD)
  let fresh = false
  if (!s) {
    const cr = await creatorSession()
    // (a group invite, 0.10.0 k4c: the seed signs everyone up from one address, past its 10 an hour; an older server
    // ignores the field. Each try, a 429's again included, with an answer of its own: a spent one is refused)
    const { invite } = await must(cr, 'POST', '/api/instance/invites', { maxUses: 1, expiresInHours: 1, grantsHost: !!c.owner, forGroup: true })
    const r = await request(null, 'POST', '/api/auth/sign-up/email', { json: { email, password: PASSWORD, name: c.name, inviteCode: invite.code, acceptAbout: true }, extra: () => checkAnswer('sign-up') })
    await http(cr, 'DELETE', `/api/instance/invites/${invite.id}`) // used up either way: leave no invite behind
    if (r.status !== 200) throw new Error(`sign-up ${email}: ${r.status} ${JSON.stringify(r.json)}`)
    s = await signIn(email, PASSWORD)
    if (!s) throw new Error(`signed up ${email} but can't sign in (email confirmation on?)`)
    fresh = true
  }
  P[c.key] = { ...c, ...s, email, fresh }
  return P[c.key]
}
async function dressPerson(p) {
  if (p.fresh) {
    await upload(p, '/api/users/me/avatar', { bytes: await avatarPng(p.name.split(' ').map((w) => w[0]).join('').slice(0, 2), ...p.colors), filename: 'avatar.png', type: 'image/png' })
    await must(p, 'POST', '/api/auth/update-user', { bio: p.bio })
    for (const tip of ['home', 'guide', 'notifications', 'communities']) await http(p, 'POST', '/api/users/me/tips', { tip })
    if (p.key === 'mara' || p.key === 'nadia') {
      await upload(p, '/api/users/me/banner', { bytes: await landscape(960, 384), filename: 'banner.jpg', type: 'image/jpeg' }).catch((e) => skip(`${p.name}'s profile banner`, e.message))
    }
  }
  if (p.custom) await http(p, 'PUT', '/api/users/me/custom-status', p.custom)
  if (p.status) await http(p, 'PUT', '/api/users/me/status', { status: p.status })
  // The age question is answered once; a second answer is refused, which is fine
  if (p.adult !== undefined && p.adult) await http(p, 'PUT', '/api/users/me/adult', { adult: true })
}

// ---------------------------------------------------------------- sockets and messages
const sockets = new Map()
function socketOf(p) {
  if (sockets.has(p.key)) return sockets.get(p.key)
  const s = new Promise((resolve, reject) => {
    const socket = io(API, { extraHeaders: { Cookie: p.cookie, Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
    socket.on('connect', () => resolve(socket))
    socket.on('connect_error', reject)
  })
  sockets.set(p.key, s)
  return s
}
/** Send as someone; waits out the rate limit and slow mode. Returns the ack ({ messageId } or { held }). */
async function send(p, channelId, body) {
  const socket = await socketOf(p)
  const message = { nonce: randomUUID(), channelId, ...(typeof body === 'string' ? { content: body } : body) }
  for (let attempt = 0; attempt < 12; attempt++) {
    const ack = await socket.timeout(20000).emitWithAck('message:send', message).catch((e) => ({ success: false, error: e.message, code: 'TIMEOUT' }))
    if (ack.success) return ack
    if (['RATE_LIMITED', 'SLOW_MODE', 'TIMEOUT'].includes(ack.code)) { await sleep(Math.min(30, ack.limit?.seconds ?? 2 ** attempt) * 1000); continue }
    throw new Error(`${p.name} in ${channelId}: ${ack.error}${ack.code ? ` (${ack.code})` : ''}`)
  }
  throw new Error(`${p.name} in ${channelId}: still refused after retries`)
}
const react = (p, messageId, emoji) => http(p, 'PUT', `/api/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`)
async function attach(p, channelId, bytes, filename, type) {
  return (await upload(p, `/api/attachments?channelId=${channelId}`, { bytes, filename, type })).attachment
}
/** How many top-level messages a channel has (paged, newest first), up to `max`. */
async function countMessages(p, base, channelId, max = Infinity) {
  let n = 0, before
  while (n < max) {
    const r = await http(p, 'GET', `${base}/channels/${channelId}/messages?limit=100${before ? `&before=${before}` : ''}`)
    const list = r.json?.messages ?? []
    if (!list.length) break
    n += list.length
    before = list.reduce((a, m) => (a.createdAt <= m.createdAt ? a : m)).id
    if (list.length < 100) break
  }
  return n
}

// ---------------------------------------------------------------- words
const SUBJECTS = ['The new keyboard', 'My sourdough starter', 'The co-op campaign', 'That boss fight', 'The raised garden bed', "Tonight's playlist", 'The 3D printer', 'My bike commute', 'The library book sale', 'Our board game shelf', 'The weekend hike', 'The cabinet doors', 'My tomato plants', 'The speedrun route', 'The new sketchbook', 'The climbing gym', 'The coffee grinder', 'The laptop fan', 'My little synth', 'The puzzle box', 'The camping stove', 'The bread oven', 'The kayak trip', 'That indie game', 'The new paint set']
const PREDICATES = ['finally behaved today', 'is taking way longer than I planned', 'deserves its own channel at this point', 'turned out better than expected', 'needs one more weekend', 'made me laugh out loud', 'is officially my new obsession', 'broke in the most interesting way', 'is going surprisingly well', 'ate my whole evening', 'got a small upgrade', 'is back from the repair shop', 'survived the rain', 'won me over', 'needs a second opinion', 'is almost done', 'taught me something new', 'was worth the wait', 'is on sale this week, by the way', 'went sideways again']
const TAILS = ['', '', '', ' Anyone else?', ' 😅', ' Photos later.', ' Will report back.', ' Ten out of ten.', ' Send help.', ' More soon.', ' Not even mad.', ' 🙌']
const SHORT = ['ha, same', 'congrats!', 'wait, really?', 'that tracks', 'love that', 'oh no 😂', 'nice work', 'saving this for later', 'good call', 'agreed', 'this is the way', 'brb, coffee', 'morning all', 'night all 👋', 'can confirm', 'big if true', 'ooh', 'same here honestly', 'let’s do it', 'noted!']
const chatter = () => (rnd() < 0.3 ? pick(SHORT) : `${pick(SUBJECTS)} ${pick(PREDICATES)}.${pick(TAILS)}`)
const LOG_TOPICS = ['build', 'test run', 'checkpoint', 'standup', 'playtest', 'deploy', 'garden', 'reading', 'practice', 'sketch']
const longLine = (i) => (i % 9 === 0 ? `Day ${Math.floor(i / 30) + 1}, entry ${i + 1}: ${pick(LOG_TOPICS)} notes. ${chatter()}` : i % 13 === 0 ? `**Checkpoint ${i + 1}.** ${chatter()}` : chatter())

// ---------------------------------------------------------------- reset
async function reset() {
  console.log(`Removing ${SERVER_NAME} and the ${PREFIX}*@${DOMAIN} accounts from ${API}`)
  const owner = await signIn(emailOf('mara'), PASSWORD)
  if (owner) {
    const { servers = [] } = (await http(owner, 'GET', '/api/servers')).json ?? {}
    for (const s of servers.filter((s) => s.name === SERVER_NAME && s.ownerId === owner.id)) {
      const r = await http(owner, 'DELETE', `/api/servers/${s.id}`)
      console.log(`  server ${s.name} (${s.id}): ${r.status}`)
    }
  }
  // Everyone signed in first: a conversation drops out of the list once the other person is gone
  const people = []
  for (const c of CAST) {
    const p = await signIn(emailOf(c.key), PASSWORD)
    if (p) people.push(p)
    else console.log(`  ${emailOf(c.key)}: not there`)
  }
  // A deleted account's messages stay (as Deleted User): leave the groups (the last one out deletes a group), and
  // blank everyone's own messages in one-to-one conversations, so nothing they wrote is left behind
  for (const p of people) {
    for (const convo of (await http(p, 'GET', '/api/dms')).json?.conversations ?? []) {
      if (convo.group) { await http(p, 'DELETE', `/api/dms/${convo.channelId}/members/${p.id}`); continue }
      for (const m of (await http(p, 'GET', `/api/dms/${convo.channelId}/messages?limit=100`)).json?.messages ?? []) {
        if ((m.authorId ?? m.author?.id) === p.id && !m.deletedAt) await http(p, 'DELETE', `/api/dms/${convo.channelId}/messages/${m.id}`)
      }
    }
  }
  for (const p of people) {
    const r = await http(p, 'POST', '/api/auth/delete-user', { password: PASSWORD })
    console.log(`  ${p.email}: ${r.status === 200 ? 'deleted' : `${r.status} ${JSON.stringify(r.json)}`}`)
  }
}

// ---------------------------------------------------------------- the run
async function main() {
  const health = await fetch(`${API}/api/instance`).catch(() => null)
  if (!health?.ok) throw new Error(`no Slandr API at ${API}`)
  const instance = (await health.json()).instance
  if (RESET) return reset()
  console.log(`Seeding ${SERVER_NAME} on ${API} (${instance.name}), as seen from ${ORIGIN}`)

  // -------------------------------------------------------------- people
  console.log('· people')
  for (const c of CAST) {
    const p = await ensurePerson(c)
    if (p.fresh) note(`account ${p.name} <${p.email}>`)
    await dressPerson(p).catch((e) => skip(`${p.name}'s profile`, e.message))
  }
  const { mara, theo, priya, jonas, nadia, oskar, ines, felix, sam, sam2 } = P
  const cast = [mara, theo, priya, jonas, nadia, oskar, ines, felix]

  // -------------------------------------------------------------- the server
  console.log('· server')
  let server = ((await http(mara, 'GET', '/api/servers')).json?.servers ?? []).find((s) => s.name === SERVER_NAME && s.ownerId === mara.id)
  if (!server) {
    const r = await must(mara, 'POST', '/api/servers', { name: SERVER_NAME, iconColor: 'pine', iconLabel: 'TG' })
    server = r.server
    await must(mara, 'PATCH', `/api/servers/${server.id}/channels/${r.defaultChannelId}`, { name: 'general' })
    note(`server ${SERVER_NAME} (${server.id})`)
  }
  const S = server.id, base = `/api/servers/${S}`
  const description = 'Mock content for testing: every channel here shows one Slandr feature, written by seed-test-server.mjs. The people are made up.'
  await must(mara, 'PATCH', base, { description, bannerInApp: true })
  const full = (await http(mara, 'GET', base)).json?.server ?? server
  if (full.iconStyle !== 'upload') await step('server icon', async () => { await upload(mara, `${base}/icon`, { bytes: await card(512, 512, 'TG'), filename: 'icon.png', type: 'image/png' }); note('server icon') })
  if (!full.bannerUrl) await step('server banner', async () => { await upload(mara, `${base}/banner`, { bytes: await card(1500, 500, SERVER_NAME, 'a server full of mock content'), filename: 'banner.png', type: 'image/png', fields: { crop: JSON.stringify({ x: 0, y: 0, w: 1, h: 1 }) } }); note('server banner') })
  // Spam limits are on in a new server; a seed posts faster than people do, so off while it runs and back after
  const safety = (await http(mara, 'GET', `${base}/safety`)).json
  const spamWasOn = safety?.spamLimits ?? safety?.safety?.spamLimits ?? true
  await http(mara, 'PATCH', `${base}/safety`, { spamLimits: false })

  // -------------------------------------------------------------- members
  console.log('· members')
  const invites = (await http(mara, 'GET', `${base}/invites`)).json?.invites ?? []
  let invite = invites.find((i) => i.maxUses == null && i.expiresAt == null && !i.grantsHost)
  if (!invite) invite = (await must(mara, 'POST', `${base}/invites`, { maxUses: null, expiresInHours: null })).invite
  for (const p of cast.slice(1)) await must(p, 'POST', `/api/invites/${invite.code}/accept`)
  await step('held member (ban evasion)', async () => {
    const bans = JSON.stringify((await http(mara, 'GET', `${base}/bans`)).json ?? {})
    if (bans.includes(sam.id)) return
    await must(sam, 'POST', '/api/users/me/device', { mark: SAM_DEVICE })
    await must(sam, 'POST', `/api/invites/${invite.code}/accept`)
    await must(mara, 'PUT', `${base}/bans/${sam.id}`, { reason: 'Spamming invite links (mock ban, for testing)' })
    await must(sam2, 'POST', `/api/invites/${invite.code}/accept`, { deviceMark: SAM_DEVICE })
    await http(sam2, 'POST', '/api/users/me/device', { mark: SAM_DEVICE })
    note('Sam Spammer banned; Sam Again joined from the same device and waits as a held member')
  })

  // -------------------------------------------------------------- roles
  console.log('· roles')
  const roleList = async () => (await http(mara, 'GET', `${base}/roles`)).json.roles
  const ROLES = [
    { name: 'Builders', color: '#d97706', mentionable: true },
    { name: 'Artists', color: '#db2777', pickable: true },
    { name: 'Night Owls', color: '#4f46e5', pickable: true, mentionable: true },
    { name: 'Playtesters', color: '#0d9488', pickable: true },
  ]
  let roles = await roleList()
  for (const r of ROLES) {
    if (roles.some((x) => x.name === r.name)) continue
    const { role } = await must(mara, 'POST', `${base}/roles`, { name: r.name, color: r.color })
    if (r.pickable || r.mentionable) await must(mara, 'PATCH', `${base}/roles/${role.id}`, { ...(r.pickable && { pickable: true }), ...(r.mentionable && { mentionable: true }) })
    note(`role ${r.name}`)
  }
  roles = await roleList()
  // The two seeded roles by their mark (0.9.21), whatever the server calls them; the others by name
  const role = (name) => (name === 'provost' || name === 'proctor' ? roles.find((r) => r.seeded === name) : roles.find((r) => r.name.toLowerCase() === name.toLowerCase()))
  const everyone = roles.find((r) => r.isEveryone || r.position === 0)
  for (const p of cast) for (const name of p.roles) {
    if (role(name)) await http(mara, 'PUT', `${base}/roles/${role(name).id}/members/${p.id}`)
    else skip(`role "${name}" for ${p.name}`, 'the server has no such role')
  }
  for (const p of cast) if (p.nick || p.serverBio) await http(p, 'PUT', `${base}/profiles/me`, { nickname: p.nick, bio: p.serverBio })

  // -------------------------------------------------------------- emoji, sounds, theme
  const emoji = {}
  await step('custom emoji', async () => {
    const have = (await http(mara, 'GET', `${base}/emoji`)).json?.emoji ?? []
    for (const name of Object.keys(EMOJI)) {
      const found = have.find((e) => e.name === name)
      if (found) { emoji[name] = found; continue }
      emoji[name] = (await upload(mara, `${base}/emoji`, { bytes: await emojiPng(name), filename: `${name}.png`, type: 'image/png', fields: { name } })).emoji
      note(`emoji :${name}:`)
    }
  })
  await step('soundboard', async () => {
    const have = (await http(mara, 'GET', `${base}/sounds`)).json?.sounds ?? []
    for (const [name, make] of Object.entries(SOUNDS)) {
      if (have.some((s) => s.name === name)) continue
      await upload(theo, `${base}/sounds`, { bytes: make(), filename: `${name.toLowerCase().replace(/\s+/g, '-')}.wav`, type: 'audio/wav', fields: { name } })
      note(`sound "${name}"`)
    }
  })
  await step('server theme', async () => {
    const themes = (await http(mara, 'GET', '/api/themes')).json?.themes ?? []
    const choice = ['Daybreak', 'Sorbet', 'Papyrus', 'Notebook'].map((n) => themes.find((t) => t.name === n)).find(Boolean) ?? themes[0]
    const wears = choice ? `instance:${choice.id}` : 'light'
    const now = (await http(mara, 'GET', `${base}/theme`)).json
    if (now?.wears === wears) return
    await must(mara, 'PUT', `${base}/theme`, { wears })
    note(`server theme ${choice ? choice.name : 'Light'}`)
  })

  // -------------------------------------------------------------- channels
  console.log('· channels')
  async function channelList() { return (await http(mara, 'GET', `${base}/channels`)).json.channels }
  let channels = await channelList()
  const fresh = new Set()
  async function ensure(name, body, after = {}) {
    let ch = channels.find((c) => c.name === name && (body.type ?? 'text') === c.type)
    if (!ch) {
      ch = (await must(mara, 'POST', `${base}/channels`, { name, ...body })).channel
      channels.push(ch)
      fresh.add(ch.id)
      note(`${body.type === 'category' ? 'category' : 'channel'} ${body.type === 'category' ? name : `#${name}`}`)
    }
    if (Object.keys(after).length) await must(mara, 'PATCH', `${base}/channels/${ch.id}`, after).catch((e) => skip(`#${name} settings ${JSON.stringify(after)}`, e.message))
    return ch
  }
  const cat = {}
  for (const name of ['Start here', 'Talk', 'Make and share', 'Voice', 'Staff']) cat[name] = await ensure(name, { type: 'category' })
  const welcome = await ensure('welcome', { topic: 'Read-only announcements: react and reply in threads.', parentId: cat['Start here'].id })
  const rules = await ensure('rules', { topic: 'The rules, read-only. Questions go in a thread.', parentId: cat['Start here'].id })
  const general = channels.find((c) => c.name === 'general' && c.type === 'text') ?? await ensure('general', {})
  await must(mara, 'PATCH', `${base}/channels/${general.id}`, { parentId: cat.Talk.id, topic: 'Everything and nothing: replies, threads, polls, pins, files and links.' })
  const longCh = await ensure('long-channel', { topic: `${LONG.toLocaleString('en-US')}+ messages, for scrolling a long history.`, parentId: cat.Talk.id })
  const helpDesk = await ensure('help-desk', { type: 'forum', topic: 'A forum: one question a post, with tags.', parentId: cat.Talk.id })
  const townSquare = await ensure('town-square', { topic: 'Slow mode (10 seconds) and a word filter that holds giveaway bait for the moderators.', parentId: cat.Talk.id })
  const afterDark = await ensure('after-dark', { topic: 'Age-restricted: say you are 18 or older to come in.', parentId: cat.Talk.id })
  const gallery = await ensure('gallery', { type: 'forum', forumLayout: 'gallery', topic: 'A gallery: every post starts with a picture.', parentId: cat['Make and share'].id })
  const handbook = await ensure('handbook', { type: 'pages', topic: 'Pages: the handbook and a photo tour.', parentId: cat['Make and share'].id })
  const eventsCh = await ensure('events', { topic: 'What’s coming up. The Events list has upcoming, live and past ones.', parentId: cat['Make and share'].id })
  const lounge = await ensure('lounge', { type: 'voice', parentId: cat.Voice.id }, { talkLimit: 3 })
  const townHall = await ensure('town-hall', { type: 'stage', parentId: cat.Voice.id })
  await ensure('duo-room', { type: 'voice', memberLimit: 2, parentId: cat.Voice.id })
  const modRoom = await ensure('mod-room', { isPrivate: true, topic: 'Private: the Proctor and Provost roles only.', parentId: cat.Staff.id })
  await step('empty starting categories', async () => {
    // A new server starts with categories of its own; the ones left empty here only add clutter
    channels = await channelList()
    const mine = new Set(Object.values(cat).map((c) => c.id))
    for (const c of channels.filter((c) => c.type === 'category' && !mine.has(c.id) && !channels.some((x) => x.parentId === c.id))) {
      await must(mara, 'DELETE', `${base}/channels/${c.id}`)
      note(`removed the empty category ${c.name}`)
    }
  })
  await step('read-only #welcome and #rules', async () => {
    const SEND = 2n, REACT = 1n << 27n, THREADS = 1n << 28n
    for (const ch of [welcome, rules]) await must(mara, 'PUT', `${base}/channels/${ch.id}/permissions/role/${everyone.id}`, { allow: String(REACT | THREADS), deny: String(SEND) })
  })
  await step('private #mod-room', async () => {
    await must(mara, 'PATCH', `${base}/channels/${modRoom.id}`, { isPrivate: true })
    for (const name of ['proctor', 'provost']) await must(mara, 'PUT', `${base}/channels/${modRoom.id}/access`, { kind: 'role', subjectId: role(name).id })
  })

  // -------------------------------------------------------------- onboarding
  await step('onboarding', async () => {
    await must(mara, 'PUT', `${base}/onboarding`, {
      enabled: true,
      welcome: 'Welcome to **Test Grounds**! Everything here is mock content for trying Slandr: each channel shows one feature. Look around, poke things, break things.',
      rules: '1. Be kind. The people here are made up, you are not.\n2. Keep each channel to its feature, so it stays useful for testing.\n3. Spoilers go in ||spoiler tags||.\n4. Report anything that looks wrong: that is a feature too.',
      rulesRequired: true,
      question: 'What do you want to try first?',
      startChannelIds: [welcome.id, general.id, eventsCh.id],
    })
    for (const p of cast.slice(1)) {
      const o = (await http(p, 'GET', `${base}/onboarding`)).json
      if (o?.me?.mustAccept || o?.me?.rulesAcceptedVersion == null) await http(p, 'POST', `${base}/onboarding/accept`, { version: o?.onboarding?.rulesVersion ?? 0 })
      const picks = p.roles.map(role).filter((r) => r?.pickable).map((r) => r.id)
      if (picks.length) await http(p, 'PUT', `${base}/onboarding/roles`, { roleIds: picks })
      if (!o?.me?.onboardedAt) await http(p, 'POST', `${base}/onboarding/done`)
    }
  })

  const isEmpty = async (ch) => (await countMessages(mara, base, ch.id, 1)) === 0
  const emojiToken = (name) => (emoji[name] ? `<:${name}:${emoji[name].id}>` : '')
  const someReactions = async (messageId, n = 3, extra = []) => {
    const pool = ['👍', '❤️', '😂', '🎉', '👀', '🔥', ...extra]
    for (const p of pickSome(cast, n)) await react(p, messageId, pick(pool))
  }

  // -------------------------------------------------------------- #welcome and #rules
  await step('#welcome', async () => {
    if (!(await isEmpty(welcome))) return
    const a = await send(mara, welcome.id, `<!everyone> Welcome to **Test Grounds** ${emojiToken('tg_logo')}\n\nThis server is mock content for testing Slandr. Each channel shows one feature:\n- **#general**: replies, threads, reactions, polls, pins, files, links\n- **#long-channel**: a very long history\n- **#help-desk**: a forum with tags\n- **#gallery**: pictures in a masonry grid\n- **#handbook**: pages\n- **#town-square**: slow mode and a word filter\n- **#after-dark**: an age-restricted channel\n- **Voice**: a talking limit, a stage and a room for two\n\nRead-only here, but reactions and threads work. Say hi in a thread below!`)
    await must(mara, 'PUT', `${base}/channels/${welcome.id}/messages/${a.messageId}/pin`, { allowReplies: true })
    for (const p of cast.slice(1)) await react(p, a.messageId, pick(['👋', '🎉', '❤️']))
    if (emoji.tg_heart) for (const p of [theo, nadia, ines]) await react(p, a.messageId, `custom:${emoji.tg_heart.id}`)
    for (const [p, t] of [[theo, 'Hi all! Channels are set up, shout if one looks off.'], [nadia, 'Hello! Already lost an hour in the gallery 🎨'], [felix, 'hey, just found this place'], [ines, 'Welcome Felix! The handbook has the meetup schedule.']]) await send(p, welcome.id, { content: t, parentId: a.messageId })
    const b = await send(mara, welcome.id, '**This week:** game night on Friday in #lounge, and the town hall on the stage next week. Details in the Events list.')
    await someReactions(b.messageId, 4)
    note('#welcome: an announcement, pinned, with reactions and a thread')
  })
  await step('#rules', async () => {
    if (!(await isEmpty(rules))) return
    const r = await send(mara, rules.id, '**The rules**\n\n1. Be kind. The people here are made up, you are not.\n2. Keep each channel to its feature.\n3. Spoilers go in ||spoiler tags||.\n4. No spam, no scams, no giveaway bait.\n5. Report anything that looks wrong.\n\n_Last changed: today._')
    await must(mara, 'PUT', `${base}/channels/${rules.id}/messages/${r.messageId}/pin`, { allowReplies: true })
    for (const p of cast.slice(1)) await react(p, r.messageId, '✅')
    await send(felix, rules.id, { content: 'does rule 2 mean no memes in #general?', parentId: r.messageId })
    await send(priya, rules.id, { content: 'Memes are fine in #general, just keep them out of the feature channels 🙂', parentId: r.messageId })
    note('#rules: pinned, with reactions and a thread')
  })

  // -------------------------------------------------------------- #general
  await step('#general', async () => {
    if (!(await isEmpty(general))) return
    const g = general.id
    const keep = {}
    const say = async (p, body, key) => { const a = await send(p, g, body); if (key) keep[key] = a.messageId; return a.messageId }
    const fill = async (n) => { for (let i = 0; i < n; i++) { const id = await say(pick(cast), chatter()); if (rnd() < 0.25) await someReactions(id, 1 + Math.floor(rnd() * 3)) } }
    const thread = async (parent, replies) => { for (const [p, t] of replies) await send(p, g, { content: t, parentId: parent }) }

    await say(mara, 'Morning, everyone! This is the place for anything. Try replying, reacting, starting threads.', 'hello')
    await fill(40)
    const plan = await say(theo, `Planning the next meetup. <@&${role('Builders').id}> who can bring tools? And <@${ines.id}>, can you book the room?`, 'plan')
    await thread(plan, [[ines, 'Booked! Saturday 2 to 6.'], [jonas, 'I’ll bring the clamps and the small saw.'], [mara, 'I can bring snacks and the label maker.'], [oskar, 'I’ll be late, there’s a race that morning.'], [theo, 'Perfect, thanks all. I’ll post a checklist.']])
    await someReactions(plan, 5)
    await fill(30)
    await say(oskar, `Night owls assemble: <@&${role('Night Owls').id}> anyone up for co-op at 11?`)
    await say(nadia, 'Markdown check: **bold**, *italic*, ~~strike~~, `inline code`, and a spoiler: ||the cake is a lie||\n> a quote, for good measure\n- a list\n- with two items')
    await say(theo, 'Here’s the script I use to rename my photos:\n```js\nimport { readdirSync, renameSync } from \'node:fs\'\nfor (const [i, name] of readdirSync(\'.\').entries()) {\n  renameSync(name, `photo-${String(i).padStart(3, \'0\')}.jpg`)\n}\n```\nRun it in the folder, not your home directory 😅', 'code')
    await fill(20)
    await say(ines, 'Some links worth a look: https://en.wikipedia.org/wiki/Bouldering and the gear list on https://github.com/', 'links')
    await say(jonas, 'This one is a classic: https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    await say(priya, 'Colour reference I keep coming back to: https://developer.mozilla.org/en-US/docs/Web/CSS/color_value')
    await fill(20)
    // A poll that stays open, and one that's closed
    const open = await send(mara, g, { poll: { question: 'What should Friday’s game night be?', answers: [{ text: 'Co-op shooter', emoji: '🔫' }, { text: 'Board games', emoji: '🎲' }, { text: 'Party games', emoji: '🎉' }, { text: 'Speedrun races', emoji: '⏱️' }], hours: 168 } })
    const closed = await send(theo, g, { poll: { question: 'Which day for the town hall?', answers: [{ text: 'Tuesday' }, { text: 'Wednesday' }, { text: 'Thursday' }], hours: 24, multiple: true } })
    const msgs = (await http(mara, 'GET', `${base}/channels/${g}/messages?limit=5`)).json.messages
    const pollOf = (id) => msgs.find((m) => m.id === id)?.poll
    const openPoll = pollOf(open.messageId), closedPoll = pollOf(closed.messageId)
    for (const p of [theo, priya, jonas, nadia, oskar, ines]) await http(p, 'PUT', `/api/polls/${openPoll.id}/votes`, { answerIds: [pick(openPoll.answers).id] })
    for (const p of [mara, priya, jonas, nadia, oskar, ines, felix]) await http(p, 'PUT', `/api/polls/${closedPoll.id}/votes`, { answerIds: pickSome(closedPoll.answers, 1 + Math.floor(rnd() * 2)).map((a) => a.id) })
    await must(theo, 'POST', `/api/polls/${closedPoll.id}/end`)
    await say(theo, 'Poll’s closed: Wednesday it is. See you on the stage!')
    await fill(35)
    // Files: pictures, a PDF and a text file
    const pics = [await attach(nadia, g, await landscape(1200, 800), 'sunset-study.jpg', 'image/jpeg'), await attach(nadia, g, await landscape(800, 1100), 'night-hills.jpg', 'image/jpeg'), await attach(nadia, g, await landscape(1000, 1000), 'square-crop.jpg', 'image/jpeg')]
    const picMsg = await send(nadia, g, { content: 'Three thumbnails from this week’s sketch session. Which one should I paint?', attachmentIds: pics.map((a) => a.id), alts: { [pics[0].id]: 'Orange hills under a pale sun', [pics[1].id]: 'Dark blue hills and stars' } })
    await thread(picMsg.messageId, [[priya, 'The night one, no question.'], [mara, 'Square crop! It would look great as the banner.'], [nadia, 'Night one it is, thanks!']])
    await someReactions(picMsg.messageId, 5, [`custom:${emoji.tg_star?.id}`].filter((e) => !e.endsWith('undefined')))
    const notes = await attach(ines, g, pdf(['Test Grounds: meetup notes', 'Saturday, 2 to 6, the community room.', 'Bring: clamps, the small saw, snacks, the label maker.', 'Next time: a repair cafe table?']), 'meetup-notes.pdf', 'application/pdf')
    await send(ines, g, { content: 'Notes from the planning call, as a PDF:', attachmentIds: [notes.id] })
    const list = await attach(jonas, g, Buffer.from('Packing list\n- clamps (4)\n- small saw\n- sandpaper, 120 and 220\n- extension cord\n- first aid kit\n'), 'packing-list.txt', 'text/plain')
    await send(jonas, g, { content: 'And my packing list, as a text file.', attachmentIds: [list.id] })
    await fill(30)
    // Edited messages, a reported one, emoji and an @everyone was in #welcome
    const typo = await say(oskar, 'Ths new route saves almost two seconds')
    await must(oskar, 'PATCH', `${base}/channels/${g}/messages/${typo}`, { content: 'This new route saves almost **two seconds** (edited: typo)' })
    const plans = await say(ines, 'Meetup is on Saturday at 3.')
    await must(ines, 'PATCH', `${base}/channels/${g}/messages/${plans}`, { content: 'Meetup is on Saturday at **2**, not 3. Sorry!' })
    await say(mara, `Custom emoji test: ${emojiToken('tg_star')} ${emojiToken('tg_check')} ${emojiToken('tg_flame')} ${emojiToken('tg_heart')}`)
    keep.rude = await say(felix, 'honestly this server is kind of dead, you all type like robots lol')
    await thread(keep.rude, [[priya, 'Hey Felix, let’s keep it friendly. Plenty of people around in the evenings.'], [felix, 'whatever']])
    await fill(25)
    const tip = await say(priya, 'Tip: you can pin messages, and the pins list is at the top of the channel. Pinning this one!', 'tip')
    await must(priya, 'PUT', `${base}/channels/${g}/messages/${tip}/pin`, { allowReplies: true })
    await must(theo, 'PUT', `${base}/channels/${g}/messages/${keep.code}/pin`, { allowReplies: true })
    const long = await say(theo, 'Long thread time: what’s everyone working on this week?')
    await thread(long, cast.map((p) => [p, chatter()]).concat([[mara, 'Love seeing all of this. Keep the photos coming!']]))
    await someReactions(long, 6)
    await fill(25)
    // A forward: the #welcome announcement, brought here with a note
    const firstWelcome = (await http(oskar, 'GET', `${base}/channels/${welcome.id}/messages?limit=10`)).json.messages?.[0]
    if (firstWelcome) await must(oskar, 'POST', `/api/messages/${firstWelcome.id}/forward`, { to: [g], note: 'In case anyone missed the tour of the channels 👇' })
    await fill(45)
    await say(felix, `ok fine, this place is alright ${emojiToken('tg_check')}`)
    await say(mara, 'That’s the spirit, Felix. Welcome aboard!')
    note(`#general: ${await countMessages(mara, base, g)} messages with threads, reactions, polls (one closed), pins, edits, files, links, code, a spoiler and a forward`)
    general.rude = keep.rude
  })

  // -------------------------------------------------------------- #long-channel
  await step('#long-channel', async () => {
    const have = await countMessages(mara, base, longCh.id, LONG)
    if (have >= LONG) return
    const lanes = cast.slice(0, 6)
    let next = have
    const started = Date.now()
    await Promise.all(lanes.map(async (p) => {
      for (let i = next++; i < LONG; i = next++) {
        await send(p, longCh.id, longLine(i))
        if (i % 500 === 0) console.log(`    #long-channel ${i}/${LONG}`)
      }
    }))
    note(`#long-channel: topped up from ${have} to ${LONG} messages in ${Math.round((Date.now() - started) / 1000)}s`)
  })

  // -------------------------------------------------------------- #help-desk (forum)
  await step('#help-desk', async () => {
    const base2 = `${base}/channels/${helpDesk.id}`
    const tags = (await http(mara, 'GET', `${base2}/tags`)).json?.tags ?? []
    const tag = async (name, color, moderated = false) => tags.find((t) => t.name === name) ?? (await must(mara, 'POST', `${base2}/tags`, { name, color, moderated })).tag
    const bug = await tag('Bug', 'red'), question = await tag('Question', 'iris'), idea = await tag('Idea', 'amber'), solved = await tag('Solved', 'pine', true)
    const posts = (await http(mara, 'GET', `${base2}/posts?state=all`)).json?.posts ?? []
    if (posts.length) return
    const POSTS = [
      [mara, 'Read first: how to ask a good question', 'Say what you tried, what you expected and what happened. One question a post. Tag it, and mark it **Solved** when it is.', [question], [[theo, 'Pinned this so it stays on top.']], { pinned: true }],
      [felix, 'Can’t find where to change my nickname', 'I joined yesterday and my name is just my account name. Where do I change it for this server?', [question], [[priya, 'Click the server name at the top, then **Edit server profile**.'], [felix, 'found it, thanks!'], [priya, 'Marking this solved.']], { tagIds: [question.id, solved.id], closed: true }],
      [oskar, 'Voice cuts out when I alt-tab', 'Only in the desktop app, only when a game is fullscreen. Anyone else?', [bug], [[theo, 'Which OS?'], [oskar, 'Windows 11, latest drivers.'], [jonas, 'Same here last week, a driver update fixed it for me.']], null],
      [nadia, 'Idea: a monthly art challenge', 'A theme on the first of the month, posts in #gallery, a poll at the end. Who’s in?', [idea], [[ines, 'Yes! I’d do the photography side.'], [mara, 'Love it. Let’s start next month.'], [priya, 'I can make the theme posts.'], [oskar, 'Pixel art counts, right?']], null],
      [jonas, 'Best glue for a cracked chair leg?', 'Oak, cracked along the grain. Wood glue and clamps, or epoxy?', [question], [[ines, 'Wood glue if the crack is clean and you can clamp it.'], [mara, 'Epoxy if there’s a gap to fill.']], null],
      [priya, 'Archived: the old meetup thread', 'Moved to #general. Locked so it stays as it was.', [idea], [], { locked: true }],
    ]
    for (const [p, title, content, tagList, replies, after] of POSTS) {
      const post = await send(p, helpDesk.id, { title, content, tagIds: tagList.map((t) => t.id) })
      for (const [r, t] of replies) await send(r, helpDesk.id, { content: t, parentId: post.messageId })
      await someReactions(post.messageId, 2)
      if (after) await must(mara, 'PATCH', `${base2}/posts/${post.messageId}`, after)
    }
    note('#help-desk: a forum with four tags and six posts (one pinned, one solved and closed, one locked)')
  })

  // -------------------------------------------------------------- #gallery
  await step('#gallery', async () => {
    const posts = (await http(mara, 'GET', `${base}/channels/${gallery.id}/posts?state=all`)).json?.posts ?? []
    if (posts.length) return
    const SHOTS = [
      [nadia, 'Golden hour study', 'Quick colour study from the bus.', [1200, 800], 'Warm orange hills under a low sun', false],
      [ines, 'From the top of the climb', null, [800, 1200], 'Tall view of layered blue mountains', false],
      [oskar, 'Pixel-perfect sunset', 'Made this in an evening.', [900, 900], null, false],
      [priya, 'Moodboard for the art challenge', 'Purples, mostly.', [1200, 700], 'Purple dusk over dark hills', false],
      [nadia, 'Teal valley', null, [700, 1000], 'A teal sky over a valley', false],
      [jonas, 'Finished the bench!', 'Not a picture of the bench, I know. The bench is shy.', [1100, 750], null, false],
      [ines, 'Storm coming in', 'Shot this right before the rain.', [1000, 1300], 'Grey hills under a pale sky', false],
      [mara, 'Garden, after the frost', 'Content note: dead tomatoes. Marked sensitive, as a test.', [1200, 900], 'Red hills at dusk', true],
    ]
    let i = 0
    for (const [p, title, content, [w, h], alt, sensitive] of SHOTS) {
      const pic = await attach(p, gallery.id, await landscape(w, h, PALETTES[i++ % PALETTES.length]), `${(title ?? 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.jpg`, 'image/jpeg')
      const post = await send(p, gallery.id, { ...(title && { title }), content: content ?? '', attachmentIds: [pic.id], ...(alt && { alts: { [pic.id]: alt } }), sensitive })
      await someReactions(post.messageId, 2 + Math.floor(rnd() * 4), emoji.tg_star ? [`custom:${emoji.tg_star.id}`] : [])
      if (i % 3 === 1) for (const r of pickSome(cast.filter((x) => x !== p), 2)) await send(r, gallery.id, { content: pick(['Love the colours.', 'This is gorgeous.', 'Wallpaper material.', 'The light here!']), parentId: post.messageId })
    }
    note('#gallery: eight picture posts (alt text on most, one Sensitive)')
  })

  // -------------------------------------------------------------- #handbook (pages)
  await step('#handbook', async () => {
    const pagesUrl = `/api/channels/${handbook.id}/pages`
    const have = (await http(mara, 'GET', pagesUrl)).json?.pages ?? []
    if (have.length) return
    const { page: hb } = await must(mara, 'POST', pagesUrl, {
      title: 'Handbook',
      content: `# The Test Grounds handbook\n\nEverything here is **mock content**, made to try Slandr's features.\n\n## Channels\n\n| Channel | What it shows |\n|---|---|\n| #general | Everyday chat: threads, polls, pins, files |\n| #long-channel | A very long history |\n| #help-desk | A forum with tags |\n| #gallery | Pictures, masonry |\n| #town-square | Slow mode and a word filter |\n\n## Meetups\n\n- Every other Saturday, 2 to 6\n- Bring what you're working on\n- [ ] Book the room\n- [x] Make the packing list\n\n## Contact\n\nAsk a moderator, or read [the Slandr docs](https://github.com/).\n\n---\n\n_Edit this page to see versions and history._`,
    })
    const { page: tour } = await must(nadia, 'POST', pagesUrl, { title: 'Photo tour', content: 'Loading…' }).catch(async () => must(mara, 'POST', pagesUrl, { title: 'Photo tour', content: 'Loading…' }))
    const editor = tour.createdBy?.id === nadia.id ? nadia : mara
    const files = []
    for (const [name, w, h] of [['the-room', 1200, 800], ['the-view', 900, 1200]]) files.push((await upload(editor, `${pagesUrl}/${tour.id}/files`, { bytes: await landscape(w, h), filename: `${name}.jpg`, type: 'image/jpeg' })).file)
    const md = (f, text) => `![${text}](${f.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`
    const current = (await http(editor, 'GET', `${pagesUrl}/${tour.id}`)).json.page
    await must(editor, 'PUT', `${pagesUrl}/${tour.id}`, { title: 'Photo tour', content: `# A photo tour\n\nThe community room, where the meetups happen:\n\n${md(files[0], 'the room')}\n\nAnd the view from the window:\n\n${md(files[1], 'the view')}\n\n_Pictures are generated, like everything here._`, baseVersion: current.version, note: 'Added two pictures' })
    for (const [p, t] of [[theo, 'Handy, thanks for writing this up.'], [felix, 'the table is really useful']]) await send(p, handbook.id, { content: t, parentId: hb.threadRootId })
    note('#handbook: a handbook page and a photo tour with two pictures')
  })

  // -------------------------------------------------------------- the second round (seed-content.mjs)
  const round = await secondRound(sharp)
  const who = { mara, theo, priya, jonas, nadia, oskar, ines, felix }
  await step('#gallery, second round', async () => {
    const posts = (await http(mara, 'GET', `${base}/channels/${gallery.id}/posts?state=all`)).json?.posts ?? []
    const have = new Set(posts.map((p) => p.title))
    // The suites' 2-second test clip, posted by earlier runs: the pixel-art video takes its place
    const oldClip = posts.find((p) => p.title === 'A tiny clip')
    if (oldClip) await must(oskar, 'DELETE', `${base}/channels/${gallery.id}/messages/${oldClip.id}`)
    let added = 0
    const post = async (p, title, words, alt, bytes, filename, type) => {
      const file = await attach(p, gallery.id, bytes, filename, type)
      if (type.startsWith('video/') && !file.video) {
        await http(p, 'DELETE', `/api/attachments/${file.id}`)
        return skip('gallery video', 'this server can’t prepare videos (no ffmpeg/ffprobe), so a video would only be a download')
      }
      const sent = await send(p, gallery.id, { title, content: words ?? '', attachmentIds: [file.id], alts: { [file.id]: alt } })
      await someReactions(sent.messageId, 2 + Math.floor(rnd() * 5), emoji.tg_star ? [`custom:${emoji.tg_star.id}`] : [])
      if (added % 3 === 1) for (const r of pickSome(cast.filter((x) => x !== p), 2)) await send(r, gallery.id, { content: pick(['Love the colours.', 'This is gorgeous.', 'Wallpaper material.', 'How long did this take?', 'Saving this one.']), parentId: sent.messageId })
      added++
    }
    // In the preview's order: two pixel forests, then the video, then the rest
    for (const [i, g] of round.gallery.entries()) {
      if (i === 2 && !have.has(VIDEO_POST.title)) await post(who[VIDEO_POST.who], VIDEO_POST.title, VIDEO_POST.words, VIDEO_POST.alt, readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), VIDEO_POST.file)), 'pixel-forest-night.mp4', 'video/mp4')
      if (have.has(g.title)) continue
      await post(who[g.who], g.title, g.words, g.alt, g.bytes, `${g.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.jpg`, 'image/jpeg')
    }
    if (added) note(`#gallery: ${added} more posts (pixel art, studies, a skyline, the sea, a keyboard, a poster, seedlings${have.has(VIDEO_POST.title) ? '' : ', a pixel-art video'})`)
  })
  await step('#handbook, second round', async () => {
    const pagesUrl = `/api/channels/${handbook.id}/pages`
    const have = new Set(((await http(mara, 'GET', pagesUrl)).json?.pages ?? []).map((p) => p.title))
    let added = 0
    for (const pg of round.pages) {
      if (have.has(pg.title)) continue
      // Written by the person the page names, or by Mara where they can't make pages
      const { page } = await must(who[pg.who], 'POST', pagesUrl, { title: pg.title, content: pg.pics.length ? 'Loading…' : pg.md }).catch(() => must(mara, 'POST', pagesUrl, { title: pg.title, content: pg.pics.length ? 'Loading…' : pg.md }))
      if (pg.pics.length) {
        const editor = page.createdBy?.id === who[pg.who].id ? who[pg.who] : mara
        let md = pg.md
        for (const name of pg.pics) {
          const { file } = await upload(editor, `${pagesUrl}/${page.id}/files`, { bytes: round.pagePics[name], filename: `${name}.jpg`, type: 'image/jpeg' })
          md = md.replace(`{img:${name}}`, `![${name}](${file.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`)
        }
        const current = (await http(editor, 'GET', `${pagesUrl}/${page.id}`)).json.page
        await must(editor, 'PUT', `${pagesUrl}/${page.id}`, { title: pg.title, content: md, baseVersion: current.version, note: 'Added pictures' })
      }
      added++
    }
    if (added) note(`#handbook: ${added} more pages (getting started, the meetup schedule, checklists, the art challenge, the gear library, recipes, a code of conduct, an FAQ)`)
  })

  // -------------------------------------------------------------- events
  await step('events', async () => {
    const have = ((await http(mara, 'GET', `${base}/events`)).json?.events ?? []).map((e) => e.name)
    const at = (hours) => new Date(Date.now() + hours * 3600_000).toISOString()
    const EVENTS = [
      { name: 'Friday game night', description: 'Co-op games in the lounge. The poll in #general picks the game.', startsAt: at(50), endsAt: at(53), kind: 'voice', channelId: lounge.id },
      { name: 'Town hall: roadmap Q&A', description: 'Questions about what’s next, on the stage.', startsAt: at(120), endsAt: at(121.5), kind: 'stage', channelId: townHall.id },
      { name: 'Meetup at the community room', description: 'Bring what you’re working on.', startsAt: at(220), kind: 'place', place: 'Community room, 12 Mill Lane' },
      { name: 'Drop-in co-working (happening now)', description: 'Started a little while ago, join any time.', startsAt: at(1), endsAt: at(3), kind: 'voice', channelId: lounge.id, move: { startsAt: at(-0.5), endsAt: at(1.5) } },
      { name: 'Last night’s playtest (over)', description: 'Thanks to everyone who came!', startsAt: at(2), endsAt: at(3), kind: 'voice', channelId: lounge.id, move: { startsAt: at(-6), endsAt: at(-4) } },
    ]
    for (const { move, ...e } of EVENTS) {
      if (have.includes(e.name)) continue
      const { event } = await must(e.kind === 'stage' ? theo : mara, 'POST', `${base}/events`, e)
      if (move) await must(mara, 'PATCH', `${base}/events/${event.id}`, move)
      for (const p of pickSome(cast, 3 + Math.floor(rnd() * 4))) await http(p, 'PUT', `${base}/events/${event.id}/interest`, { interested: true })
      note(`event "${e.name}"`)
    }
    if (await isEmpty(eventsCh)) {
      await send(mara, eventsCh.id, '**Coming up:** Friday game night in #lounge, the town hall on the stage, and the meetup next week. Mark yourself Interested in the Events list!')
      await send(ines, eventsCh.id, 'I’ll bring the projector to the meetup.')
    }
  })

  // -------------------------------------------------------------- #town-square: a filter that holds, and slow mode
  await step('#town-square', async () => {
    const filters = (await http(mara, 'GET', `${base}/safety`)).json
    const hasFilter = JSON.stringify(filters ?? {}).includes('Giveaway bait')
    if (!hasFilter) {
      await must(mara, 'POST', `${base}/filters`, { name: 'Giveaway bait', words: ['free nitro', 'giveaway*'], action: 'hold', scope: 'only', channelIds: [townSquare.id] })
      note('filter "Giveaway bait" (holds for the moderators, in #town-square)')
    }
    if (await isEmpty(townSquare)) {
      for (const [p, t] of [[mara, 'Slow mode is on here: one message every 10 seconds each.'], [theo, 'Good for big announcements days.'], [nadia, 'Testing, testing.'], [oskar, 'It really does make you think before you type.']]) await send(p, townSquare.id, t)
    }
    const held = (await http(mara, 'GET', `${base}/held`)).json?.held ?? []
    if (!held.length) {
      const ack = await send(felix, townSquare.id, 'FREE NITRO giveaway!!! first ten people to DM me win')
      if (ack.held) note('a held message from Felix in #town-square, waiting for the moderators')
      else skip('held message', 'the filter didn’t hold it')
    }
    await must(mara, 'PATCH', `${base}/channels/${townSquare.id}`, { slowModeSeconds: 10 })
  })

  // -------------------------------------------------------------- #after-dark (age-restricted)
  await step('#after-dark', async () => {
    const posters = [mara, theo, nadia, oskar]
    if (afterDark.ageRestricted) return
    if (fresh.has(afterDark.id) || (await countMessages(mara, base, afterDark.id, 1)) === 0) {
      for (const [p, t] of [[mara, 'This channel is age-restricted: you were asked if you’re 18 or older to come in.'], [oskar, 'Horror game night thread goes here, it gets gory.'], [nadia, 'And the figure drawing references.'], [theo, 'Nothing actually spicy, it’s mock content 😄']]) await send(p, afterDark.id, t)
    }
    await must(mara, 'PATCH', `${base}/channels/${afterDark.id}`, { ageRestricted: true })
    note(`#after-dark is age-restricted (${posters.map((p) => p.name.split(' ')[0]).join(', ')} answered 18 or older; Priya, Jonas, Ines and Felix haven't)`)
  })

  // -------------------------------------------------------------- #mod-room
  await step('#mod-room', async () => {
    if (!(await isEmpty(modRoom))) return
    for (const [p, t] of [[priya, 'Felix’s message in #general got reported, have a look in the Reports queue.'], [jonas, 'Looked: rude but not ban-worthy. A friendly word did it.'], [theo, 'There’s also a held message in #town-square, giveaway bait. Leaving it for the demo.'], [priya, 'And Sam Again is waiting as a held member: same device as the banned Sam.']]) await send(p, modRoom.id, t)
    note('#mod-room: private to the Proctor and the Provost')
  })

  // -------------------------------------------------------------- reports
  await step('reports', async () => {
    const open = (await http(mara, 'GET', `${base}/reports?status=open`)).json?.reports ?? []
    if (open.length) return
    const rude = general.rude ?? (await http(ines, 'GET', `${base}/search?q=robots`)).json?.results?.[0]?.id
    if (rude) {
      await must(ines, 'POST', '/api/reports', { messageId: rude, reason: 'harassment', details: 'Calling everyone robots. Mild, but reporting for the demo.' })
      note('a message report (Ines on Felix’s message)')
    } else skip('message report', 'couldn’t find Felix’s message')
    await must(nadia, 'POST', '/api/reports', { userId: felix.id, serverId: S, reason: 'spam', details: 'Posted giveaway bait in #town-square.' })
    note('a person report (Nadia on Felix)')
  })

  // -------------------------------------------------------------- friends
  await step('friends', async () => {
    const already = ((await http(theo, 'GET', '/api/friends')).json?.friends ?? []).length
    if (already) return
    for (const [a, b] of [[theo, mara], [priya, mara], [ines, nadia], [oskar, theo]]) {
      const r = await http(a, 'POST', '/api/friends/requests', { userId: b.id })
      if (r.json?.state !== 'friends') await http(b, 'POST', `/api/friends/requests/${a.id}/accept`)
    }
    // Waiting for an answer: Nadia and Felix asked Theo
    for (const [a, b] of [[nadia, theo], [felix, theo]]) await http(a, 'POST', '/api/friends/requests', { userId: b.id })
    note('friends: Theo–Mara, Priya–Mara, Ines–Nadia, Oskar–Theo; Nadia and Felix wait for Theo to accept')
  })

  // -------------------------------------------------------------- DMs and a group
  const dmIds = []
  await step('DMs and a group DM', async () => {
    const dm = async (a, b, lines) => {
      const { channelId } = await must(a, 'POST', '/api/dms', { userId: b.id })
      dmIds.push(channelId)
      const have = (await http(a, 'GET', `/api/dms/${channelId}/messages`)).json?.messages ?? []
      if (have.length) return channelId
      for (const [p, body] of lines) await send(p === 'a' ? a : b, channelId, body)
      note(`DM ${a.name.split(' ')[0]}–${b.name.split(' ')[0]}`)
      return channelId
    }
    await dm(theo, mara, [['b', 'Hey Theo, can you look at the channel order when you have a minute?'], ['a', 'Sure, after lunch.'], ['a', 'Done: voice channels are at the bottom now.'], ['b', 'You’re a star ⭐'], ['b', 'Also, the town hall: you or me hosting?'], ['a', 'You host, I’ll run the stage.']])
    const withPriya = await dm(priya, theo, [['a', 'Quick one: are the new tags in #help-desk okay?'], ['b', 'Look good to me. Solved should be moderators only, I set that.'], ['a', 'Perfect.']])
    if (withPriya && ((await http(priya, 'GET', `/api/dms/${withPriya}/messages`)).json?.messages ?? []).length === 3) {
      const pic = await attach(priya, withPriya, await landscape(900, 600), 'sketch.jpg', 'image/jpeg')
      await send(priya, withPriya, { content: 'Also, the sketch I mentioned:', attachmentIds: [pic.id] })
    }
    const convos = (await http(theo, 'GET', '/api/dms')).json?.conversations ?? []
    let group = convos.find((c) => c.group?.name === 'Weekend crew')
    if (!group) {
      const { channelId } = await must(theo, 'POST', '/api/dms/groups', { userIds: [nadia.id, oskar.id, ines.id], name: 'Weekend crew' })
      group = { id: channelId }
      for (const [p, t] of [[theo, 'Made a group for the weekend plans.'], [nadia, 'Hiking Saturday morning?'], [ines, 'I’m in! Meet at the trailhead at 8?'], [oskar, '8 is early for me 😴 but okay'], [theo, 'Bring water, it’s supposed to be warm.'], [nadia, 'And snacks. Lots of snacks.'], [ines, 'I’ll drive, I have room for three.'], [oskar, 'Calling shotgun.']]) await send(p, group.id, t)
      note('group DM "Weekend crew" (Theo, Nadia, Oskar, Ines)')
    }
    dmIds.push(group.id ?? group.channelId)
  })
  skip('encrypted DM', 'turning on encryption needs a browser’s keys (MLS); a script can only fake them, which would leave the conversation unreadable for real devices')

  // -------------------------------------------------------------- public
  await step('public listing', async () => {
    let pub = (await http(mara, 'GET', `${base}/public`)).json?.public
    if (!pub?.public) {
      const cr = await creatorSession()
      if (!instance.publicServers) { await must(cr, 'PATCH', '/api/instance', { publicServers: true }); note('instance: public servers turned on') }
      await must(mara, 'PUT', `${base}/public`, { action: 'ask', showMemberCount: true })
      await must(cr, 'POST', `/api/instance/public-servers/${S}/approve`, { note: 'Mock server for testing.' })
      pub = (await http(mara, 'GET', `${base}/public`)).json?.public
      note('public: asked and approved by the Creator')
    }
    await must(mara, 'PATCH', base, { searchTitle: 'Test Grounds: try every Slandr feature', searchDescription: 'Mock content for testing: a channel per feature, made-up people, generated pictures.' })
    if (!pub?.search?.image) {
      await upload(mara, `${base}/search-image`, { bytes: await card(1200, 630, SERVER_NAME, 'mock content for testing'), filename: 'search.png', type: 'image/png', fields: { crop: JSON.stringify({ x: 0, y: 0, w: 1, h: 1 }) } })
      note('search and sharing: title, description and picture')
    }
  })

  await step('vanity link', async () => {
    const v = (await http(mara, 'GET', `${base}/invites/vanity`)).json?.vanity
    if (v?.slug) return
    if (v && v.allowed === false) return skip('vanity link', 'this instance doesn’t allow servers their own link')
    await must(mara, 'PUT', `${base}/invites/vanity`, { slug: 'test-grounds' })
    note('vanity link test-grounds')
  })

  if (spamWasOn) await http(mara, 'PATCH', `${base}/safety`, { spamLimits: true })

  // -------------------------------------------------------------- backdating
  if (BACKDATE) await step('backdating', () => backdate(S, [general, longCh, helpDesk, gallery, welcome, rules, eventsCh, townSquare, afterDark, modRoom], dmIds))

  // -------------------------------------------------------------- summary
  for (const s of sockets.values()) (await s.catch(() => null))?.disconnect()
  const pub = (await http(mara, 'GET', `${base}/public`)).json?.public
  console.log(`\n================ ${SERVER_NAME} ================`)
  console.log(`server id   ${S}`)
  console.log(`invite      ${ORIGIN}/i/${invite.code}   (for your own account: open it signed in)`)
  if (pub?.slug) console.log(`public page ${ORIGIN}/s/${pub.slug}`)
  console.log(`password    ${PASSWORD}   (every mock account)`)
  console.log('accounts')
  for (const c of CAST) console.log(`  ${emailOf(c.key).padEnd(40)} ${c.name.padEnd(13)} ${[c.owner && 'owner', ...c.roles.map((r) => ({ provost: 'Provost', proctor: 'Proctor' })[r] ?? r)].filter(Boolean).join(', ')}${c.key === 'sam' ? 'banned' : c.key === 'sam2' ? 'held member' : ''}`)
  console.log(`made this run (${made.length})`)
  for (const m of made) console.log(`  + ${m}`)
  console.log(`skipped (${skipped.length})`)
  for (const s of skipped) console.log(`  - ${s}`)
  for (const p of Object.values(P)) await http(p, 'POST', '/api/auth/sign-out', {})
  if (creator?.own) await http(creator, 'POST', '/api/auth/sign-out', {})
}

// ---------------------------------------------------------------- backdating (optional, straight to the database)
// The API stamps every message with the time it was sent. With --backdate, the messages the mock people wrote in these
// channels are spread over past days, in the order they were sent, with what hangs off them moved by the same amount.
async function backdate(serverId, chans, dmIds) {
  const url = opt('database-url', 'DATABASE_URL', fromDotenv('DATABASE_URL'))
  if (!url) throw new Error('--backdate needs DATABASE_URL (or --database-url)')
  const pg = fromServer('pg')
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    const found = await db.query('select 1 from servers where id = $1', [serverId])
    if (!found.rowCount) throw new Error(`server ${serverId} isn't in that database: it belongs to another instance, so nothing was changed`)
    const authors = Object.values(P).map((p) => p.id)
    const SPANS = { general: 14, 'long-channel': 120, 'help-desk': 10, gallery: 12, welcome: 20, rules: 20, events: 3, 'town-square': 4, 'after-dark': 6, 'mod-room': 5 }
    const plan = [...chans.map((c) => [c.id, SPANS[c.name] ?? 7]), ...dmIds.map((id) => [id, 4])]
    await db.query('begin')
    let moved = 0
    for (const [channelId, days] of plan) {
      const { rows } = await db.query('select id from messages where channel_id = $1 and author_id = any($2) and deleted_at is null order by created_at, id', [channelId, authors])
      if (!rows.length) continue
      // Times in the day (8:00 to 23:30, UTC), sorted, the newest twenty minutes ago
      const end = Date.now() - 20 * 60_000, start = end - days * 86_400_000
      const times = rows.map(() => {
        const day = start + Math.floor(rnd() * days) * 86_400_000
        const dayStart = day - (day % 86_400_000)
        return Math.min(end, dayStart + (8 + rnd() * 15.5) * 3_600_000)
      }).sort((a, b) => a - b)
      for (let i = 1; i < times.length; i++) if (times[i] <= times[i - 1]) times[i] = times[i - 1] + 1000
      const ids = rows.map((r) => r.id), stamps = times.map((t) => new Date(Math.min(t, end)).toISOString())
      await db.query(`with v as (select * from unnest($1::uuid[], $2::timestamptz[]) as v(id, t)), old as (select m.id, m.created_at, v.t from messages m join v on v.id = m.id)
        update messages m set created_at = old.t, edited_at = case when m.edited_at is null then null else old.t + interval '4 minutes' end,
          pinned_at = case when m.pinned_at is null then null else old.t + interval '30 minutes' end
        from old where m.id = old.id`, [ids, stamps])
      await db.query(`update attachments a set created_at = m.created_at, sent_at = case when a.sent_at is null then null else m.created_at end from messages m where a.message_id = m.id and m.id = any($1)`, [ids])
      await db.query(`update message_reactions r set created_at = m.created_at + interval '10 minutes' from messages m where r.message_id = m.id and m.id = any($1)`, [ids])
      await db.query(`update polls p set created_at = m.created_at from messages m where p.message_id = m.id and m.id = any($1)`, [ids])
      moved += ids.length
    }
    // Members since before all of it, so the history reads as already there when they joined
    await db.query(`update server_members set joined_at = now() - interval '121 days' where server_id = $1 and user_id = any($2)`, [serverId, authors])
    await db.query('commit')
    note(`backdated ${moved} messages over past days`)
  } catch (err) {
    await db.query('rollback').catch(() => {})
    throw err
  } finally {
    await db.end()
  }
}

main().then(() => process.exit(0), (err) => { console.error(`\nseed-test-server: ${err.message}`); process.exit(1) })
