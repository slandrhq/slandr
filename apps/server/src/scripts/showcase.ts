/**
 * deploy/slandr showcase [folder] (0.9.19): builds a showcase server from a seed (a seed.json and its media folder,
 * ShowcaseSeedSchema in packages/shared), through the API like anyone, as the instance admin who runs it and as the
 * seed's cast, demo accounts that post with tokens. HELP below says how it's run; docs/admins/showcase.md says more.
 */
import { closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from 'node:fs'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { io, type Socket } from 'socket.io-client'
import { Refused, jsonOf, plainFile, readChecked, type CheckedFile } from './seedFiles.js'
import { shown } from '../lib/terminalText.js'
import {
  HELD_LISTED, CHANNEL_PERMISSIONS, Permissions, SHOWCASE_HOST, ShowcaseOverlaySchema, ShowcaseSeedSchema, isShowcaseVideo, mergeShowcaseOverlay, resolveSeedDate, seedText, seedWarnings,
  type ShowcaseChannel, type ShowcaseEvent, type ShowcaseMessage, type ShowcasePage, type ShowcasePost, type ShowcaseReply, type ShowcaseSeed, type ReactionSummary,
} from '@slandr/shared'

// ---------------------------------------------------------------- settings
const HELP = `deploy/slandr showcase [folder] (0.9.19): builds a showcase server from a seed (a seed.json and its media folder,
ShowcaseSeedSchema in packages/shared), through the API like anyone, as the instance Admin who runs it and as the
seed's cast, demo accounts that post with tokens. With no folder it builds Slandr Tour (showcase/slandr-tour).

Each run reconciles, and without --rewrite or --reset deletes no message: it finds the demo accounts by name (making
the missing ones), the server by its name among the admin's own, and tops up what's missing, matched by author and
text; events move to dates from the day it runs; the theme, topics and posting rules are put back as the seed has
them. Real people's messages (members', and yours where they aren't the seed's) are never deleted but by --reset, and
the help channel isn't touched. A server it has just made loses its starting channels. Messages go over the socket; the rest through the API, so every rule the app has applies, and it backs off
when the instance's rate limits answer 429.

  deploy/slandr showcase                        build Slandr Tour, or top it up
  deploy/slandr showcase ./my-tour              a seed of your own (mounted read-only into the server's container)
  … --check                                     only check the seed, and say what's in it
  … --backdate                                  also spread the cast's posts over past days (needs DATABASE_URL)
  … --rewrite chat                              delete the seed's own posts in #chat and post them again (repeatable).
                                                A post a real person replied under, reacted to or voted in stays as it
                                                is, and is named. Pages are changed in place, with their comments. A line of yours in words the seed no longer
                                                has stays beside the new one, and is named: delete it by hand
  … --reset                                     delete the server, everyone's messages in it, and the cast's demo accounts
  … --keep-tokens                               leave the cast's tokens working at the end, and print them

Signing in: an admin who holds Manage users and Public servers (the Creator holds everything), with
  --email E / SHOWCASE_EMAIL and SHOWCASE_PASSWORD (asked for at a keyboard when it's not set; never a flag), or
  --cookie C / SHOWCASE_COOKIE, a session that signed in or confirmed it's you in the last five minutes (two-factor).
Demo accounts and their tokens ask Confirm it's you, so a password sign-in comes first.
  --api URL / SHOWCASE_API         the API (http://localhost:3000, the server's own inside its container)
  --origin URL / SHOWCASE_ORIGIN   the instance's address, sent as Origin (CLIENT_URL)
  --database-url URL / DATABASE_URL  for --backdate: the server is looked up there by its id first, so another
                                   instance's database is never changed
From a checkout: pnpm --filter @slandr/server showcase -- [folder] [flags]`

const argv = process.argv.slice(2)
const has = (name: string) => argv.includes(`--${name}`)
const VALUED = ['api', 'origin', 'email', 'cookie', 'database-url', 'rewrite', 'with']
function opt(name: string, envName?: string, fallback?: string) {
  const i = argv.indexOf(`--${name}`)
  if (i !== -1 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) return argv[i + 1]
  return (envName && process.env[envName]) || fallback
}
const all = (name: string) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []))
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(argv[i - 1].replace(/^--/, ''))))

const HERE = path.dirname(fileURLToPath(import.meta.url))
// src/scripts or dist/scripts: the seeds are two folders up, in showcase/
const BUILT_IN = path.resolve(HERE, '../../showcase/slandr-tour')
const API = (opt('api', 'SHOWCASE_API', 'http://localhost:3000') as string).replace(/\/$/, '')
const ORIGIN = (opt('origin', 'SHOWCASE_ORIGIN', process.env.CLIENT_URL || 'http://localhost:5173') as string).replace(/\/$/, '')
const REWRITE = new Set(all('rewrite'))
const WITH = opt('with')

// (what it prints names members as they named themselves, and the instance's answers: each line escaped, lib/terminalText)
const eachShown = (s: string) => s.split('\n').map(shown).join('\n')
const say = (s: string) => console.log(eachShown(s))
const made: string[] = []
const left: string[] = []
const note = (s: string) => { made.push(s); say(`  + ${shown(s)}`) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- the seed
// Only plain files inside the seed's folder are read, through seedFiles.ts (checked, then read through a handle that
// must be the same file)
const LIMITS = { seed: 2 * 1024 * 1024, overlay: 1024 * 1024, picture: 10 * 1024 * 1024, video: 100 * 1024 * 1024 }
const problemsOf = (issues: { path: (string | number)[]; message: string }[], what: string) => {
  const lines = issues.slice(0, 20).map((i) => `  ${i.path.join('.') || `(the ${what})`}: ${i.message}`)
  return `The ${what} has ${issues.length} problem${issues.length === 1 ? '' : 's'}:\n${lines.join('\n')}`
}

/** The real paths of the seed's files, by the names the seed gives them, each checked */
const files = new Map<string, CheckedFile>()
/** The ids of messages an overlay added or replaced, and the seed's own words for the ones it replaced */
const fromOverlay = new Set<string>()
const replacedText = new Map<string, string>()

function readSeed(folder: string): ShowcaseSeed {
  let root: string
  try { root = realpathSync(folder) } catch { throw new Refused(`No folder ${folder}`) }
  let raw = jsonOf(plainFile(root, 'seed.json', LIMITS.seed), 'seed.json')
  if (WITH) {
    let dir: string
    try { dir = realpathSync(path.dirname(path.resolve(WITH))) } catch { throw new Refused(`No file ${WITH}`) }
    const overlay = ShowcaseOverlaySchema.safeParse(jsonOf(plainFile(dir, path.basename(WITH), LIMITS.overlay), path.basename(WITH)))
    if (!overlay.success) throw new Refused(problemsOf(overlay.error.issues, 'overlay'))
    const merged = mergeShowcaseOverlay(raw, overlay.data)
    if (merged.missing.length) throw new Refused(`The overlay names channels the seed hasn’t: ${merged.missing.map((m) => `#${m}`).join(', ')}`)
    raw = merged.seed
    for (const c of Object.values(overlay.data.channels)) for (const m of c.messages) fromOverlay.add(m.id)
    for (const [id, m] of Object.entries(merged.replaced)) if (m.text) replacedText.set(id, m.text)
  }
  const parsed = ShowcaseSeedSchema.safeParse(raw)
  if (!parsed.success) throw new Refused(problemsOf(parsed.error.issues, WITH ? 'seed with its overlay' : 'seed'))
  for (const f of mediaOf(parsed.data)) files.set(f, plainFile(root, f, isShowcaseVideo(f) ? LIMITS.video : LIMITS.picture))
  return parsed.data
}

/** Every file a seed names: its messages' and posts' `file` fields, the server's icon and banner, the emoji, the video, and pages' pictures */
function mediaOf(seed: ShowcaseSeed) {
  const out = new Set<string>()
  const add = (f: string | undefined) => { if (f) out.add(f) }
  add(seed.server.icon); add(seed.server.banner); add(seed.video?.file)
  for (const e of seed.emoji ?? []) add(e.file)
  for (const ch of channelsOf(seed)) {
    for (const m of ch.messages ?? []) for (const f of m.files ?? []) add(f.file)
    for (const p of ch.posts ?? []) for (const f of p.files ?? []) add(f.file)
    for (const p of ch.pages ?? []) for (const m of p.text.matchAll(/!\[[^\]]*\]\((media\/[^)\s]+)\)/g)) add(m[1])
  }
  return out
}

const channelsOf = (seed: ShowcaseSeed) => seed.categories.flatMap((c) => c.channels.map((ch) => ({ ...ch, category: c.name })))

// ---------------------------------------------------------------- HTTP
type Who = { cookie?: string; token?: string }
// What the API answers: read field by field, as the routes' own shapes aren't exported to scripts
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
type Res = { status: number; json: Json; headers: Headers }
async function request(who: Who | null, method: string, url: string, body?: { json?: unknown; form?: () => FormData }): Promise<Res> {
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { Origin: ORIGIN }
    if (who?.cookie) headers.Cookie = who.cookie
    if (who?.token) headers.Authorization = `Bearer ${who.token}`
    if (body?.json !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(API + url, { method, headers, body: body?.form ? body.form() : body?.json === undefined ? undefined : JSON.stringify(body.json) })
    // The instance's rate limits: wait as long as it says (or longer each time), then again
    if (res.status === 429 && attempt < 12) {
      const wait = Math.min(300, Number(res.headers.get('retry-after')) || 2 ** Math.min(attempt + 1, 8))
      say(`    (the instance asked to slow down on ${method} ${url.split('?')[0]}: waiting ${wait}s)`)
      await sleep(wait * 1000)
      continue
    }
    const text = await res.text()
    let json: Json
    try { json = text ? JSON.parse(text) : null } catch { json = text }
    return { status: res.status, json, headers: res.headers }
  }
}
const http = (who: Who | null, method: string, url: string, json?: unknown) => request(who, method, url, { json })
/** An answer that wasn't a yes, with its status and code for whoever can go on without it */
class Answered extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message) }
}
async function must(who: Who | null, method: string, url: string, json?: unknown) {
  const r = await http(who, method, url, json)
  if (r.status < 200 || r.status > 299) throw new Answered(`${method} ${url}: ${r.status} ${typeof r.json === 'string' ? r.json.slice(0, 200) : JSON.stringify(r.json)?.slice(0, 300)}`, r.status, r.json?.code)
  return r.json
}
/** A video this instance couldn't take (over its file limit, no video tools, its service busy, or not one it can read): what it's in is left out, and said */
class VideoRefused extends Error {}
/** A multipart upload: fields first (the server reads only those before the file), then the file */
async function upload(who: Who, url: string, bytes: Buffer, filename: string, type: string, fields: Record<string, string> = {}) {
  const r = await request(who, 'POST', url, {
    form: () => {
      const f = new FormData()
      for (const [k, v] of Object.entries(fields)) f.append(k, v)
      f.append('file', new Blob([new Uint8Array(bytes)], { type }), filename)
      return f
    },
  })
  if (String(r.json?.code).startsWith('VIDEO_')) throw new VideoRefused(r.json.message ?? r.json.code)
  // Over the instance's file limit: its answer names the limit (a proxy's in front of it may not)
  if (r.status === 413 && type.startsWith('video/')) throw new VideoRefused(r.json?.message ?? (r.json?.limitMb ? `Files can be up to ${r.json.limitMb} MB here.` : 'The file is too large for it.'))
  if (r.status < 200 || r.status > 299) throw new Answered(`upload ${filename} to ${url.split('?')[0]}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`, r.status, r.json?.code)
  return r.json
}

/** A picture or a video from the seed's folder, ready to upload: an SVG becomes a PNG (the server makes a video's poster) */
async function picture(file: string) {
  const checked = files.get(file)
  if (!checked) throw new Error(`${file} wasn’t checked`)
  const bytes = readChecked(checked)
  const base = path.basename(file).replace(/\.[a-z]+$/, '')
  if (file.endsWith('.svg')) return { bytes: await sharp(bytes).png().toBuffer(), filename: `${base}.png`, type: 'image/png' }
  const ext = path.extname(file).slice(1)
  if (isShowcaseVideo(file)) return { bytes, filename: path.basename(file), type: `video/${ext}` }
  return { bytes, filename: path.basename(file), type: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' }
}

// ---------------------------------------------------------------- signing in
const cookieOf = (headers: Headers) => headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

async function askHidden(question: string) {
  if (!process.stdin.isTTY) return ''
  process.stdout.write(question)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  let out = ''
  return new Promise<string>((resolve) => {
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { done(); return }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130) }
        if (ch === '\u007f') out = out.slice(0, -1)
        else out += ch
      }
    }
    const done = () => { process.stdin.off('data', onData); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); resolve(out) }
    process.stdin.on('data', onData)
  })
}

type Admin = { id: string; name: string; cookie: string; password?: string; own: boolean }
async function signIn(): Promise<Admin> {
  const cookie = opt('cookie', 'SHOWCASE_COOKIE')
  if (cookie) {
    const me = await http({ cookie }, 'GET', '/api/auth/me')
    if (me.status !== 200) throw new Refused(`That cookie isn’t signed in (${me.status})`)
    return { id: me.json.user.id, name: me.json.user.name, cookie, own: false }
  }
  const email = opt('email', 'SHOWCASE_EMAIL')
  if (!email) throw new Refused('Who runs it? --email you@example.com (and SHOWCASE_PASSWORD, or type it when asked), or --cookie')
  const password = process.env.SHOWCASE_PASSWORD || (await askHidden(`Password for ${email}: `))
  if (!password) throw new Refused('No password: set SHOWCASE_PASSWORD, or run it at a keyboard')
  const r = await http(null, 'POST', '/api/auth/sign-in/email', { email, password })
  if (r.status !== 200) throw new Refused(`Couldn’t sign in as ${email} (${r.status}${r.json?.message ? `: ${r.json.message}` : ''})`)
  if (r.json?.twoFactorRedirect) throw new Refused(`${email} has two-factor on: sign in in a browser and pass its cookie with --cookie (within five minutes)`)
  return { id: r.json.user.id, name: r.json.user.name, cookie: cookieOf(r.headers), password, own: true }
}

/** A call that asks Confirm it's you: with the password at hand, it confirms and tries again */
async function confirmed(admin: Admin, method: string, url: string, json?: unknown) {
  let r = await http(admin, method, url, json)
  if (r.status === 403 && r.json?.code === 'CONFIRM_FIRST') {
    if (!admin.password) throw new Refused('Making demo accounts and their tokens asks Confirm it’s you: sign in again (the cookie is older than five minutes), or use --email')
    await must(admin, 'POST', '/api/users/me/reauth', { password: admin.password })
    r = await http(admin, method, url, json)
  }
  if (r.status < 200 || r.status > 299) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`)
  return r.json
}

// ---------------------------------------------------------------- the cast
type Person = Who & { key: string; id: string; name: string }
const tokens: { id: string; name: string; token: string }[] = []

async function findCast(admin: Admin, seed: ShowcaseSeed, serverMembers: Set<string>) {
  const { users } = await must(admin, 'GET', '/api/instance/users')
  const demo = (users as { id: string; name: string; demo: boolean; bio?: string | null; createdAt: string }[]).filter((u) => u.demo)
  return seed.cast.map((c) => {
    const same = demo.filter((u) => u.name.trim().toLowerCase() === c.name.trim().toLowerCase())
    // Two demo accounts of one name (another showcase's): the one already in this server, else the oldest
    return { seed: c, found: same.find((u) => serverMembers.has(u.id)) ?? same.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null }
  })
}

async function ensureCast(admin: Admin, seed: ShowcaseSeed, serverMembers: Set<string>): Promise<Record<string, Person>> {
  const out: Record<string, Person> = {}
  // One at a time: making them is rate-limited like a bot's
  for (const { seed: c, found } of await findCast(admin, seed, serverMembers)) {
    let id: string, token: string
    if (!found) {
      const r = await confirmed(admin, 'POST', '/api/instance/demo-accounts', { name: c.name, bio: c.about ?? null })
      id = r.user.id; token = r.token
      tokens.push({ id, name: c.name, token })
      note(`demo account ${c.name}`)
    } else {
      id = found.id
      token = (await confirmed(admin, 'POST', `/api/instance/demo-accounts/${id}/token`)).token
      tokens.push({ id, name: c.name, token })
      // Its About as its profile shows it (to itself), put back to the seed's when it differs
      const profile = await http({ token }, 'GET', `/api/users/${id}`)
      const bio = profile.status === 200 ? profile.json?.user?.bio ?? profile.json?.bio ?? null : undefined
      if (bio === undefined || (c.about ?? null) !== bio) {
        await must(admin, 'PATCH', `/api/instance/demo-accounts/${id}`, { bio: c.about ?? null })
        if (bio !== undefined) note(`${c.name}’s About`)
      }
    }
    out[c.key] = { key: c.key, id, name: c.name, token }
  }
  return out
}

async function revokeTokens(admin: Admin) {
  for (const t of tokens.splice(0)) {
    const r = await http(admin, 'DELETE', `/api/instance/demo-accounts/${t.id}/token`).catch(() => null)
    if (r?.status !== 204) console.error(`  ! ${t.name}’s token may still work (${r ? r.status : 'no answer'}): revoke it on Control panel → Users (Turn back, or a new token), or run this again`)
  }
}

// ---------------------------------------------------------------- sockets
const sockets = new Map<string, Promise<Socket>>()
function socketOf(who: Who & { id: string }) {
  let s = sockets.get(who.id)
  if (!s) {
    s = new Promise<Socket>((resolve, reject) => {
      const socket = io(API, {
        ...(who.token ? { auth: { token: who.token } } : {}),
        extraHeaders: { Origin: ORIGIN, ...(who.cookie ? { Cookie: who.cookie } : {}) },
        transports: ['websocket'], reconnection: false, forceNew: true,
      })
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', (e) => reject(new Error(`the socket refused ${'name' in who ? who.name : 'the admin'}: ${e.message}`)))
    })
    sockets.set(who.id, s)
  }
  return s
}
/** A message the server refused, with the code it gave */
class SendRefused extends Error { constructor(message: string, readonly code?: string) { super(message) } }
type Ack = { success: boolean; messageId?: string; error?: string; code?: string; limit?: { seconds?: number }; held?: boolean }
/** Send as someone over the socket, waiting out a rate limit or slow mode. */
async function send(who: Who & { id: string; name?: string }, message: Record<string, unknown>): Promise<string> {
  const socket = await socketOf(who)
  // One nonce for every try: the server answers a repeat with the message it already has (it dedupes per author)
  const body = { nonce: randomUUID(), ...message }
  for (let attempt = 0; attempt < 15; attempt++) {
    const ack: Ack = await socket.timeout(30_000).emitWithAck('message:send', body).catch((e: Error) => ({ success: false, error: e.message, code: 'TIMEOUT' }))
    if (ack.success && ack.messageId) return ack.messageId
    if (ack.success && ack.held) throw new Error(`a message by ${who.name ?? 'the admin'} was held by the server’s filters`)
    if (['RATE_LIMITED', 'SLOW_MODE', 'TIMEOUT'].includes(ack.code ?? '')) { await sleep(Math.min(60, ack.limit?.seconds ?? 2 ** Math.min(attempt, 5)) * 1000); continue }
    throw new SendRefused(`${who.name ?? 'the admin'} couldn’t post: ${ack.error}${ack.code ? ` (${ack.code})` : ''}`, ack.code)
  }
  throw new Error(`${who.name ?? 'the admin'} couldn’t post: still refused after retries`)
}

// ---------------------------------------------------------------- the run
type Ctx = {
  folder: string; seed: ShowcaseSeed; admin: Admin; S: string; base: string
  people: Record<string, Person>; host: Person
  ids: Record<string, string>
  /** seed id -> the message's id on the instance (every seed message, post, reply and page's root this run knows) */
  real: Record<string, string>
  channels: Map<string, { id: string; type: string }>
  emoji: Record<string, string>
  now: Date
}
const authorOf = (ctx: Ctx, key: string): Person => (key === SHOWCASE_HOST ? ctx.host : ctx.people[key])
const textOf = (ctx: Ctx, text: string | undefined) => (text ? seedText(text, ctx.ids, ctx.admin.name).trim() : '')
const emojiOf = (ctx: Ctx, e: string) => {
  const custom = /^:([a-z0-9_]+):$/.exec(e)
  return custom ? (ctx.emoji[custom[1]] ? `custom:${ctx.emoji[custom[1]]}` : null) : e
}

async function react(ctx: Ctx, messageId: string, reactions: Record<string, string[]> | undefined) {
  for (const [e, who] of Object.entries(reactions ?? {})) {
    const emoji = emojiOf(ctx, e)
    if (!emoji) continue
    for (const key of who) await must(authorOf(ctx, key), 'PUT', `/api/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`)
  }
}

type Seen = { id: string; authorId: string | null; by: string; content: string; files: string; states: string[]; reactions: ReactionSummary[]; poll?: { id: string; question: string; total: number; answers: { id: string; text: string }[] }; forward?: unknown; pinnedAt?: string | null; post?: { title: string; pinned?: boolean; pinnedAt?: string | null } }
const seenOf = (m: Json): Seen => ({
  id: m.id, authorId: m.author?.id ?? m.authorId ?? null, by: m.author?.name ?? m.importedAuthor ?? 'a deleted account', content: (m.content ?? '').trim(),
  // A video's, until it's ready: preparing, or failed
  states: (m.attachments ?? []).map((a: { state?: string }) => a.state).filter(Boolean),
  // By name without its extension: the server may store a picture in another format (a PNG as WebP)
  files: (m.attachments ?? []).map((a: { filename?: string }) => (a.filename ?? '').replace(/\.[a-z0-9]+$/i, '')).join(','),
  reactions: m.reactions ?? [], poll: m.poll, forward: m.forward, pinnedAt: m.pinnedAt, post: m.post,
})

/** Every top-level message in a channel (paged, newest first, until there are no more), deleted ones left out */
async function topLevel(ctx: Ctx, channelId: string): Promise<Seen[]> {
  const out: Seen[] = []
  let before: string | undefined
  for (let page = 0; page < 200; page++) {
    const r = await must(ctx.admin, 'GET', `${ctx.base}/channels/${channelId}/messages?limit=100${before ? `&before=${before}` : ''}`)
    const list = r.messages ?? []
    for (const m of list) if (!m.deleted && !m.deletedAt) out.push(seenOf(m))
    if (!r.hasMore || !list.length) break
    before = list[0].id
  }
  return out
}
/** A message's replies, all of them. Never a guess: a thread that can't be read stops the run, as --rewrite deletes by what's in it */
async function threadOf(ctx: Ctx, channelId: string, parentId: string): Promise<Seen[]> {
  return (await must(ctx.admin, 'GET', `${ctx.base}/channels/${channelId}/messages/${parentId}/thread`)).replies.filter((m: Json) => !m.deleted).map(seenOf)
}

type Line = ShowcaseMessage | ShowcaseReply | ShowcasePost
/** Whether a seed's line says what this one on the instance does: the same author and the same words (or title, poll, forward), whatever its files */
function sameWords(ctx: Ctx, m: Line, seen: Seen) {
  if (seen.authorId !== authorOf(ctx, m.by).id) return false
  if ('poll' in m && m.poll) return seen.poll?.question === m.poll.question
  if ('forward' in m && m.forward) return !!seen.forward && seen.content === textOf(ctx, m.text)
  if ('title' in m) return seen.post?.title === m.title
  return seen.content === textOf(ctx, m.text) && !seen.forward && !seen.poll && (!!seen.content || seen.files === fileNamesOf(filesOf(m)))
}
const filesOf = (m: Line) => ('files' in m ? m.files : undefined)
/** Whether it's this one: the same words, and the same files by name */
const matches = (ctx: Ctx, m: Line, seen: Seen) => sameWords(ctx, m, seen) && (('poll' in m && !!m.poll) || ('forward' in m && !!m.forward) || 'title' in m || seen.files === fileNamesOf(filesOf(m)))
/**
 * The seed's line among what's there. One with the same words and other files is an earlier version of it (a picture
 * renamed): it's the same post, unless another of the seed's lines is that one.
 */
function findLine(ctx: Ctx, m: Line, pool: Seen[], lines: Line[]) {
  return pool.find((s) => matches(ctx, m, s))
    ?? pool.find((s) => sameWords(ctx, m, s) && !Object.values(ctx.real).includes(s.id) && !lines.some((o) => o !== m && matches(ctx, o, s)))
}
const fileNamesOf = (files: { file: string }[] | undefined) => (files ?? []).map((f) => path.basename(f.file).replace(/\.[a-z0-9]+$/i, '')).join(',')

async function attach(ctx: Ctx, who: Person, channelId: string, files: { file: string; alt?: string }[] | undefined): Promise<{ attachmentIds?: string[]; alts?: Record<string, string> }> {
  const ids: string[] = [], alts: Record<string, string> = {}
  for (const f of files ?? []) {
    const pic = await picture(f.file)
    try {
      const { attachment } = await upload(who, `/api/attachments?channelId=${channelId}`, pic.bytes, pic.filename, pic.type)
      ids.push(attachment.id)
      if (f.alt) alts[attachment.id] = f.alt
    } catch (e) {
      if (e instanceof VideoRefused) await unattach(who, ids)
      throw e
    }
  }
  return ids.length ? { attachmentIds: ids, ...(Object.keys(alts).length && { alts }) } : {}
}

/** Files uploaded for a post that isn't made after all */
async function unattach(who: Person, ids: string[]) {
  for (const id of ids) await http(who, 'DELETE', `/api/attachments/${id}`)
}

/** The first words of a message, as a line of what's left for the host quotes them: its mentions as the names they show */
const quote = (ctx: Ctx, words: string) => `“${words.replace(/<@([^<>]+)>/g, (_, id) => `@${[ctx.host, ...Object.values(ctx.people)].find((p) => p.id === id)?.name ?? 'someone'}`).replace(/\s+/g, ' ').slice(0, 60)}”`
const wordsOf = (m: Seen) => m.post?.title || m.poll?.question || m.content || 'a post with no words'
/** How such a line names a message or a post */
const nameOf = (ctx: Ctx, m: Seen) => `${quote(ctx, wordsOf(m))} by ${m.by}`

/** The messages this run left out for want of a video, and the replies and forwards that hang off them, by the seed's ids */
const without = new Set<string>()
/**
 * The same, or null when the instance couldn't take a video of it: the rest goes on, and a later run tries again.
 * `old`, when --rewrite would put it in the place of one that's there: that one stays.
 */
async function attachOrSay(ctx: Ctx, who: Person, ch: ShowcaseChannel, channelId: string, m: ShowcaseMessage | ShowcasePost, old?: Seen) {
  try { return await attach(ctx, who, channelId, m.files) } catch (e) {
    if (!(e instanceof VideoRefused)) throw e
    const what = `#${ch.name}: ${'title' in m ? `“${m.title}”` : m.id}`
    if (old) left.push(`${what} stays as it was, as this instance couldn’t take its video: “${e.message}” Run this again with --rewrite ${ch.name} once it can.`)
    else left.push(`${what} wasn’t posted, as this instance couldn’t take its video: “${e.message}” Run this again once it can.`)
    return null
  }
}

// ---------------------------------------------------------------- whose it is
// The cast's lines, and the seed's lines posted as whoever runs this, are the seed's. Everything else is a real
// person's: a member's, a bot's, and what the one running this wrote in the app.
const isCast = (ctx: Ctx, id: string | null) => !!id && Object.values(ctx.people).some((p) => p.id === id)
const hasVideo = (m: Line) => !!filesOf(m)?.some((f) => isShowcaseVideo(f.file))
/** What a channel's seed has at its top level: its messages outside threads, and its posts */
const topLines = (ch: ShowcaseChannel) => [...(ch.messages ?? []).filter((m) => !m.thread), ...(ch.posts ?? [])]
/** The seed's replies under one of those (or a page); under one the seed hasn't (an older version of it), every reply the channel's seed has */
const replyLines = (ch: ShowcaseChannel, of?: ShowcaseMessage | ShowcasePost | ShowcasePage): (ShowcaseMessage | ShowcaseReply)[] =>
  !of ? [...(ch.messages ?? []).filter((m) => m.thread), ...(ch.posts ?? []).flatMap((p) => p.replies ?? []), ...(ch.pages ?? []).flatMap((p) => p.replies ?? [])]
    : 'title' in of ? of.replies ?? [] : (ch.messages ?? []).filter((m) => m.thread === of.id)
/** Whether a reply says one of these lines (or the seed's own words, where an overlay's stand in for them) */
const isLine = (ctx: Ctx, lines: (ShowcaseMessage | ShowcaseReply)[], r: Seen) =>
  lines.some((l) => sameWords(ctx, l, r) || (replacedText.has(l.id) && sameWords(ctx, { ...l, text: replacedText.get(l.id)! }, r)))
/** Whether a reply is one of the seed's: the cast's, or the host's in the seed's words */
const isSeeds = (ctx: Ctx, lines: (ShowcaseMessage | ShowcaseReply)[], r: Seen) => isCast(ctx, r.authorId) || (r.authorId === ctx.host.id && isLine(ctx, lines, r))
/** One message as it is now, read by `who`; null when it's gone */
const oneOf = async (ctx: Ctx, who: Who, channelId: string, id: string): Promise<Json | null> =>
  (await must(who, 'GET', `${ctx.base}/channels/${channelId}/messages?around=${id}&limit=5`)).messages?.find((m: Json) => m.id === id) ?? null
/** The real people who reacted to any of these messages, by name ('you' for the host, where the seed's line hasn't that reaction of yours) */
async function reactors(ctx: Ctx, seen: Seen[], lines: Line[]) {
  const names = new Set<string>()
  for (const m of seen) {
    const line = lines.find((l) => sameWords(ctx, l, m))
    for (const { emoji, count } of m.reactions) {
      const yours = Object.entries(line?.reactions ?? {}).some(([e, who]) => who.includes(SHOWCASE_HOST) && emojiOf(ctx, e) === emoji)
      const { people } = await must(ctx.admin, 'GET', `/api/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`) as { people: { id: string; name: string }[] }
      for (const p of people) if (!isCast(ctx, p.id) && !(p.id === ctx.host.id && yours)) names.add(p.id === ctx.host.id ? 'you' : p.name)
      // (it names the first 100: more than the cast there are)
      if (count > people.length && !names.size) names.add(`${count} people`)
    }
  }
  return [...names]
}
/** How many real people have voted in a message's poll: everyone counted but the cast (each asked for their own votes, as an anonymous poll names nobody), and the host where the seed has them vote */
async function voters(ctx: Ctx, channelId: string, m: Seen, line: Line | undefined) {
  if (!m.poll?.total) return 0
  let seeds = 0
  for (const who of Object.values(ctx.people)) if ((await oneOf(ctx, who, channelId, m.id))?.poll?.myVotes?.length) seeds++
  const yours = !!line && 'poll' in line && !!line.poll?.answers.some((a) => a.votes?.includes(SHOWCASE_HOST))
  if (yours && (await oneOf(ctx, ctx.admin, channelId, m.id))?.poll?.myVotes?.length) seeds++
  return Math.max(0, m.poll.total - seeds)
}
/**
 * A thread a real person has replied or reacted in, with a line of the cast's the seed no longer has: the seed's lines
 * there were changed since, and the old ones stay for the person's sake, so the new ones aren't added beside them.
 * `root`: the message or post the thread hangs off (a page has none to react to).
 */
async function settled(ctx: Ctx, ch: ShowcaseChannel, channelId: string, of: ShowcaseMessage | ShowcasePost | ShowcasePage, thread: Seen[], root?: string) {
  const lines = replyLines(ch, of)
  if (!thread.some((r) => isCast(ctx, r.authorId) && !isLine(ctx, lines, r)) || lines.every((l) => findLine(ctx, l, thread, lines))) return false
  if (thread.some((r) => !isSeeds(ctx, lines, r)) || (await reactors(ctx, thread, lines)).length) return true
  const top = root && await oneOf(ctx, ctx.admin, channelId, root)
  if (!top) return false
  const seen = seenOf(top), line = of as ShowcaseMessage | ShowcasePost
  return (await reactors(ctx, [seen], [line])).length > 0 || (await voters(ctx, channelId, seen, line)) > 0
}
const saySettled = (ch: ShowcaseChannel, what: string) => left.push(`#${ch.name}: ${what} has a real person’s replies or reactions and older lines of the seed’s under it, so the seed’s newer replies there weren’t added.`)

/** Where the seed has replies that a lock kept out, and how many: said once each, at the end */
const locked = new Map<string, number>()
/** Sends one of the seed's replies. Null where a moderator locked the thread or the post, or turned its replies off: left out, and said */
async function reply(ctx: Ctx, who: Person, channelId: string, parentId: string, body: Record<string, unknown>, where: string): Promise<string | null> {
  try { return await send(who, { channelId, parentId, ...body }) } catch (e) {
    if (!(e instanceof SendRefused)) throw e
    // (replies turned off on a pinned message have no code of their own: the message says so)
    const off = async () => (await must(ctx.admin, 'GET', `${ctx.base}/channels/${channelId}/messages?around=${parentId}&limit=5`)).messages?.find((m: Json) => m.id === parentId)?.repliesLocked
    if (e.code !== 'THREAD_LOCKED' && !await off()) throw e
    locked.set(where, (locked.get(where) ?? 0) + 1)
    return null
  }
}

// ---------------------------------------------------------------- --rewrite
/** The posts left up for that, by channel: said in one line each, at the end */
const unsure = new Map<string, string[]>()
/** What --rewrite leaves up until the video in its newer version has been taken: the seed's id, and what's there */
const replacing = new Map<string, Seen>()

/**
 * Deletes one of the seed's posts and the seed's replies under it. Not when a real person replied there, reacted to any
 * of it or voted in its poll, as all that would go with it: it stays as it is, and is named
 */
async function takeDown(ctx: Ctx, ch: ShowcaseChannel, channelId: string, m: Seen, of: ShowcaseMessage | ShowcasePost | undefined, check = false) {
  const lines = replyLines(ch, of)
  const look = async () => {
    const thread = await threadOf(ctx, channelId, m.id)
    // A reply the server's filters hold for a moderator is under it too
    const { held = [] } = await must(ctx.admin, 'GET', `${ctx.base}/held`)
    const theirs = thread.filter((r) => !isSeeds(ctx, lines, r)), mine = theirs.filter((r) => r.authorId === ctx.host.id)
    const names = [...new Set([
      ...theirs.map((r) => (r.authorId === ctx.host.id ? 'you' : r.by)),
      ...held.filter((h: Json) => h.parentId === m.id && !isCast(ctx, h.author?.id)).map((h: Json) => `${h.author?.name} (a reply waiting for a moderator)`),
    ])]
    const now = await oneOf(ctx, ctx.admin, channelId, m.id)
    const top = now ? seenOf(now) : m
    const reacted = await reactors(ctx, [top, ...thread.filter((r) => isSeeds(ctx, lines, r))], [...(of ? [of] : []), ...lines])
    const voted = await voters(ctx, channelId, top, of)
    if (names.length || reacted.length || voted) {
      const some = (who: string[]) => `${who.slice(0, 5).join(', ')}${who.length > 5 ? ` and ${who.length - 5} more` : ''}`
      const did = [names.length && `${some(names)} replied there`, reacted.length && `${some(reacted)} reacted there`, voted && `${voted === 1 ? 'one real person' : `${voted} real people`} voted in it`].filter(Boolean).join('; ')
      const gone = [names.length && 'their replies then hang off a deleted post', (reacted.length || voted) && 'their reactions and votes go with it'].filter(Boolean).join(', and ')
      const older = mine.length && lines.some((l) => l.by === SHOWCASE_HOST) ? ` If your ${quote(ctx, wordsOf(mine[0]))} there is an older line of the seed’s, delete that one first.` : ''
      left.push(`#${ch.name}: ${nameOf(ctx, m)} stays as it is, with what’s under it: ${did}.${of ? ` To put the seed’s in its place, delete it in the app and run this again: ${gone}.${older}` : ' The seed no longer has it in those words, so its newer version, if it has one, is posted as well.'}`)
      return null
    }
    // As many as the list gives: there may be more it doesn't say
    if (held.length >= HELD_LISTED) { unsure.set(ch.name, [...(unsure.get(ch.name) ?? []), nameOf(ctx, m)]); return null }
    return thread
  }
  const thread = await look()
  if (!thread) return null
  if (check) return 0
  // Its replies first, so a run stopped in between finds the post and adds what's missing under it
  for (const r of thread) await must(ctx.admin, 'DELETE', `${ctx.base}/channels/${channelId}/messages/${r.id}`)
  // Someone may have replied or reacted meanwhile: it stays after all, and the cast's replies are added to it again
  if (thread.length && !await look()) return null
  await must(ctx.admin, 'DELETE', `${ctx.base}/channels/${channelId}/messages/${m.id}`)
  return thread.length + 1
}

/**
 * --rewrite: the seed's own posts here go (the cast's, and the host's in the seed's words), to be posted again. One a
 * real person replied under, reacted to or voted in stays, and one whose new version has a video waits until the instance has taken it. Pages
 * are changed in place (postPages).
 */
async function rewrite(ctx: Ctx, ch: ShowcaseChannel, channelId: string) {
  if (ch.type === 'pages') return
  let gone = 0
  const yours: Seen[] = []
  for (const m of await topLevel(ctx, channelId)) {
    const of = topLines(ch).find((l) => matches(ctx, l, m)) ?? topLines(ch).find((l) => sameWords(ctx, l, m))
    if (!isCast(ctx, m.authorId) && !(of && m.authorId === ctx.host.id)) {
      // (a line an overlay's words are about to take the place of is the seed's still)
      if (m.authorId === ctx.host.id && !isLine(ctx, ch.messages ?? [], m)) yours.push(m)
      continue
    }
    const waits = !!of && hasVideo(of) && !replacing.has(of.id)
    const n = await takeDown(ctx, ch, channelId, m, of, waits)
    if (n === null) continue
    if (waits) replacing.set(of!.id, m)
    gone += n
  }
  if (gone) note(`#${ch.name}: deleted ${gone} of the seed’s posts and replies, to post again`)
  // What the one running this wrote can't be told from a line of theirs the seed had in other words: both stay, and are named
  if (yours.length) left.push(`#${ch.name}: ${yours.length === 1 ? 'a post of yours there isn’t one of the seed’s lines, so it stays' : `${yours.length} posts of yours there aren’t the seed’s lines, so they stay`}: ${yours.slice(0, 5).map((m) => quote(ctx, wordsOf(m))).join(', ')}${yours.length > 5 ? ` and ${yours.length - 5} more` : ''}. If the seed had ${yours.length === 1 ? 'it' : 'one'} before you changed its words, delete it in the app.`)
}

/**
 * One of the seed's posts, made: its files first. With an older one in its place (--rewrite), that one goes once the
 * files are up; when they can't be, or someone has just replied there, it stays and is the one that's there.
 */
async function postNew(ctx: Ctx, ch: ShowcaseChannel, channelId: string, m: ShowcaseMessage | ShowcasePost, body: Record<string, unknown>, under?: { id: string; where: string }) {
  const who = authorOf(ctx, m.by), old = replacing.get(m.id)
  replacing.delete(m.id)
  const carried = await attachOrSay(ctx, who, ch, channelId, m, old)
  if (!carried) return old ? { old } : null
  if (old && await takeDown(ctx, ch, channelId, old, m) === null) {
    await unattach(who, carried.attachmentIds ?? [])
    return { old }
  }
  if (!under) return { id: await send(who, { channelId, ...body, ...carried }) }
  const id = await reply(ctx, who, channelId, under.id, { ...body, ...carried }, under.where)
  if (!id) await unattach(who, carried.attachmentIds ?? [])
  return id ? { id } : null
}

// ---------------------------------------------------------------- forwards
/** How long a forward waits for the video it carries to be prepared (seconds; the tests set it) */
const VIDEO_WAIT = Number(process.env.SHOWCASE_VIDEO_WAIT_SECONDS) || 600

/** Forwards an earlier message, once its video (if it has one) is prepared. Null when there's nothing to forward or the waiting ran out: left out, and said */
async function forward(ctx: Ctx, ch: ShowcaseChannel, channelId: string, m: ShowcaseMessage) {
  const of = m.forward!.of
  const not = (why: string) => { left.push(`#${ch.name}: ${m.id} wasn’t posted, as ${why}`); return null }
  const source = ctx.real[of]
  if (!source) return not(`${of}, which it forwards, isn’t posted.`)
  // Where it is, to read how its video is getting on: in its channel, or in a thread there
  const from = channelsOf(ctx.seed).find((c) => [...topLines(c), ...replyLines(c)].some((l) => l.id === of))!
  const line = from.messages?.find((l) => l.id === of)
  const at = `${ctx.base}/channels/${ctx.channels.get(from.name)!.id}/messages`
  const states = async () => {
    const list = line?.thread ? (await must(ctx.admin, 'GET', `${at}/${ctx.real[line.thread]}/thread`)).replies : (await must(ctx.admin, 'GET', `${at}?around=${source}&limit=5`)).messages
    return list.map(seenOf).find((x: Seen) => x.id === source)?.states ?? []
  }
  const until = Date.now() + VIDEO_WAIT * 1000
  for (let told = false; ; ) {
    const now: string[] = await states()
    if (now.includes('failed')) return not(`this instance couldn’t prepare the video in ${of}, which it forwards. Try that video in another format, then run this again with --rewrite ${from.name}${from.name === ch.name ? '' : ` --rewrite ${ch.name}`}.`)
    let wait = 2000
    if (!now.includes('preparing')) {
      const r = await http(authorOf(ctx, m.by), 'POST', `/api/messages/${source}/forward`, { to: [channelId], note: textOf(ctx, m.text) })
      const done = r.json?.results?.[0]
      if (done?.messageId) return done.messageId as string
      // Started again since, or sending too fast: the same waiting
      if (['RATE_LIMITED', 'SLOW_MODE'].includes(done?.code)) wait = 10_000
      else if (r.json?.code !== 'VIDEO_PREPARING') throw new Error(`${m.id} couldn’t be forwarded: ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`)
    }
    if (Date.now() + wait > until) return not(`the video in ${of}, which it forwards, wasn’t ready after ${VIDEO_WAIT < 120 ? `${VIDEO_WAIT} seconds` : `${Math.round(VIDEO_WAIT / 60)} minutes`}. Run this again once it is.`)
    if (!told) { say(`    (${m.id} waits while the video it forwards is prepared)`); told = true }
    await sleep(wait)
  }
}

/** The words of the message a thread of the seed's hangs off */
const threadWords = (ctx: Ctx, ch: ShowcaseChannel, id: string) => { const of = ch.messages!.find((l) => l.id === id)!; return of.poll?.question ?? (textOf(ctx, of.text) || 'a post with no words') }

async function postMessages(ctx: Ctx, ch: ShowcaseChannel, channelId: string) {
  const existing = await topLevel(ctx, channelId)
  const threads = new Map<string, { replies: Seen[]; settled: boolean }>()
  let added = 0
  for (const m of ch.messages ?? []) {
    if (m.thread && without.has(m.thread)) { without.add(m.id); continue }
    const who = authorOf(ctx, m.by)
    const parent = m.thread ? ctx.real[m.thread] : undefined
    if (m.thread && !parent) throw new Error(`#${ch.name}: ${m.id}’s thread (${m.thread}) isn’t there`)
    let pool: Seen[] = existing, lines: Line[] = topLines(ch), kept = false
    if (parent) {
      const of = topLines(ch).find((l) => l.id === m.thread)!
      if (!threads.has(parent)) {
        const replies = await threadOf(ctx, channelId, parent)
        threads.set(parent, { replies, settled: await settled(ctx, ch, channelId, of, replies, parent) })
        if (threads.get(parent)!.settled) saySettled(ch, of.id)
      }
      pool = threads.get(parent)!.replies
      kept = threads.get(parent)!.settled
      lines = replyLines(ch, of)
    }
    let found = replacing.has(m.id) ? undefined : findLine(ctx, m, pool, lines)
    // An overlay's line in place of one of the seed's: posted already with the seed's words, it's edited to the overlay's
    const was = replacedText.get(m.id)
    if (!found && was && !m.poll && !m.forward && !m.files) {
      const old = pool.find((s) => matches(ctx, { ...m, text: was }, s))
      if (old) {
        await must(who, 'PATCH', `${ctx.base}/channels/${channelId}/messages/${old.id}`, { content: textOf(ctx, m.text) })
        note(`#${ch.name}: ${m.id} edited to the overlay’s words`)
        found = old
      }
    }
    if (!found && kept) { without.add(m.id); continue }
    let id = found?.id
    if (!id) {
      if (m.forward) {
        const forwarded = await forward(ctx, ch, channelId, m)
        if (!forwarded) { without.add(m.id); continue }
        id = forwarded
      } else if (m.poll) {
        id = await send(who, { channelId, content: '', poll: { question: m.poll.question, answers: m.poll.answers.map((a) => ({ text: a.text, ...(a.emoji && { emoji: a.emoji }) })), multiple: !!m.poll.multiple, minutes: (m.poll.days ?? 7) * 1440 } })
      } else {
        const posted = await postNew(ctx, ch, channelId, m, { content: textOf(ctx, m.text) }, parent ? { id: parent, where: `#${ch.name}: ${quote(ctx, threadWords(ctx, ch, m.thread!))}` } : undefined)
        if (!posted) { without.add(m.id); continue }
        found = posted.old
        id = posted.id ?? posted.old!.id
      }
      if (!found) added++
    }
    ctx.real[m.id] = id
    await react(ctx, id, m.reactions)
    if (m.poll) {
      const msg = found ?? (await must(ctx.admin, 'GET', `${ctx.base}/channels/${channelId}/messages?around=${id}&limit=5`)).messages.map(seenOf).find((x: Seen) => x.id === id)
      const poll: Seen['poll'] = msg?.poll
      // Each voter's answers, by the answers' words (a vote replaces the one before, so a second run changes nothing)
      const voters = new Set(m.poll.answers.flatMap((a) => a.votes ?? []))
      if (poll) for (const v of voters) {
        const answerIds = m.poll.answers.filter((a) => (a.votes ?? []).includes(v)).map((a) => poll.answers.find((x) => x.text === a.text)?.id).filter(Boolean)
        await must(authorOf(ctx, v), 'PUT', `/api/polls/${poll.id}/votes`, { answerIds })
      }
    }
    if (m.pin && !found?.pinnedAt) await must(ctx.admin, 'PUT', `${ctx.base}/channels/${channelId}/messages/${id}/pin`, { allowReplies: true })
  }
  if (added) note(`#${ch.name}: ${added} message${added === 1 ? '' : 's'}`)
}

async function postPosts(ctx: Ctx, ch: ShowcaseChannel, channelId: string) {
  const forum = `${ctx.base}/channels/${channelId}`
  const { tags: haveTags = [] } = await must(ctx.admin, 'GET', `${forum}/tags`)
  const tagIds: Record<string, string> = {}
  for (const t of ch.tags ?? []) {
    let tag = haveTags.find((x: { name: string }) => x.name.toLowerCase() === t.name.toLowerCase())
    if (!tag) { tag = (await must(ctx.admin, 'POST', `${forum}/tags`, { name: t.name, ...(t.color && { color: t.color }), moderated: !!t.moderated })).tag; note(`#${ch.name}: the tag ${t.name}`) }
    tagIds[t.name] = tag.id
  }
  const posts: { id: string; title: string; author: { id: string } | null; pinned?: boolean; pinnedAt?: string | null }[] = []
  for (let offset = 0; offset < 10_000; offset += 50) {
    const r = await must(ctx.admin, 'GET', `${forum}/posts?state=all&limit=50&offset=${offset}`)
    posts.push(...(r.posts ?? []))
    if (!r.more) break
  }
  let added = 0, replies = 0
  for (const p of ch.posts ?? []) {
    const who = authorOf(ctx, p.by)
    const found = posts.find((x) => x.title === p.title && x.author?.id === who.id)
    let id = found?.id
    if (!id || replacing.has(p.id)) {
      const posted = await postNew(ctx, ch, channelId, p, { title: p.title, content: textOf(ctx, p.text), tagIds: (p.tags ?? []).map((t) => tagIds[t]).filter(Boolean) })
      if (!posted) { for (const x of [p, ...(p.replies ?? [])]) without.add(x.id); continue }
      id = posted.id ?? posted.old!.id
      if (posted.id) added++
    }
    ctx.real[p.id] = id
    await react(ctx, id, p.reactions)
    if (p.pin && !(id === found?.id && (found.pinned || found.pinnedAt))) await must(ctx.admin, 'PATCH', `${forum}/posts/${id}`, { pinned: true })
    const thread = id === found?.id ? await threadOf(ctx, channelId, id) : []
    const kept = await settled(ctx, ch, channelId, p, thread, id)
    if (kept) saySettled(ch, `“${p.title}”`)
    for (const r of p.replies ?? []) {
      const rWho = authorOf(ctx, r.by)
      let rid = thread.find((s) => matches(ctx, r, s))?.id
      if (!rid && kept) { without.add(r.id); continue }
      if (!rid) {
        rid = await reply(ctx, rWho, channelId, id, { content: textOf(ctx, r.text) }, `#${ch.name}: “${p.title}”`) ?? undefined
        if (!rid) { without.add(r.id); continue }
        replies++
      }
      ctx.real[r.id] = rid
      await react(ctx, rid, r.reactions)
    }
  }
  if (added || replies) note(`#${ch.name}: ${added} post${added === 1 ? '' : 's'}, ${replies} repl${replies === 1 ? 'y' : 'ies'}`)
}

const PICTURE = /!\[[^\]]*\]\(([^)\s]+)\)/g
/** A page's text as the seed has it, saved as a new version: its pictures uploaded to the page first, and pointed at */
async function savePage(ctx: Ctx, url: string, page: Json, p: ShowcasePage) {
  const who = authorOf(ctx, p.by)
  let md = textOf(ctx, p.text)
  for (const file of new Set([...p.text.matchAll(PICTURE)].map((m) => m[1]))) {
    const pic = await picture(file)
    const { file: stored } = await upload(who, `${url}/${page.id}/files`, pic.bytes, pic.filename, pic.type)
    md = md.split(`](${file})`).join(`](${stored.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`)
  }
  return (await must(who, 'PUT', `${url}/${page.id}`, { title: p.title, content: md, baseVersion: page.version })).page
}

async function postPages(ctx: Ctx, ch: ShowcaseChannel, channelId: string) {
  const url = `/api/channels/${channelId}/pages`
  const { pages: have = [] } = await must(ctx.admin, 'GET', url)
  let added = 0, replies = 0, changed = 0, gone = 0
  // A page's own text while its pictures go up: one that still says only this is a run's that was stopped there
  const UNFINISHED = '…'
  for (const p of ch.pages ?? [] as ShowcasePage[]) {
    const listed = have.find((x: { title: string }) => x.title.toLowerCase() === p.title.toLowerCase())
    let page = listed && (await must(ctx.admin, 'GET', `${url}/${listed.id}`)).page
    const pictures = p.text.match(PICTURE)?.length ?? 0
    // Only a page the cast or the one running this saved last is the seed's to change: one a real member has edited stays
    const ours = !!page?.updatedBy && (isCast(ctx, page.updatedBy.id) || page.updatedBy.id === ctx.admin.id)
    const unfinished = ours && page.content.trim() === UNFINISHED
    if (page && REWRITE.has(ch.name) && !ours) left.push(`#${ch.name}: the page “${page.title}” stays as it is, as ${page.updatedBy?.name ?? 'a deleted account'} saved it last. To put the seed’s in its place, save it once yourself (its History keeps what they wrote) and run this again.`)
    else if (page && (REWRITE.has(ch.name) || unfinished)) {
      const was = await threadOf(ctx, channelId, page.threadRootId)
      const lines = replyLines(ch, p)
      const older = async () => { for (const r of was) if (isCast(ctx, r.authorId) && !isLine(ctx, lines, r) && !(await reactors(ctx, [r], lines)).length) { await must(ctx.admin, 'DELETE', `${ctx.base}/channels/${channelId}/messages/${r.id}`); gone++ } }
      try {
        // In place, as a new version: its comments stay, and its History has the text before
        if (pictures || page.title !== p.title || page.content.trim() !== textOf(ctx, p.text)) { page = await savePage(ctx, url, page, p); changed++ }
        await older()
      } catch (e) {
        if (!(e instanceof Answered)) throw e
        if (e.code === 'PAGE_FILES_FULL') {
          // Never made again in its place, whoever has been there: its History and what waits for a moderator would go with it
          left.push(`#${ch.name}: the page “${page.title}” keeps its text and its pictures: it holds as many pictures as a page may, its earlier versions’ among them. To have the seed’s, delete it in the app (its comments and its History go with it) and run this again.`)
          await older()
        } else if (e.status === 423 || e.status === 409) left.push(`#${ch.name}: the page “${page.title}” stays as it is, as someone is editing it now. Run this again with --rewrite ${ch.name} once they’re done.`)
        else throw e
      }
    }
    if (!page) {
      page = (await must(authorOf(ctx, p.by), 'POST', url, { title: p.title, content: pictures ? UNFINISHED : textOf(ctx, p.text) })).page
      if (pictures) page = await savePage(ctx, url, page, p)
      added++
    }
    const root = page.threadRootId
    ctx.real[p.id] = root
    if (!root) continue
    const thread = await threadOf(ctx, channelId, root)
    const kept = await settled(ctx, ch, channelId, p, thread)
    if (kept) saySettled(ch, `the page “${p.title}”`)
    for (const r of p.replies ?? []) {
      let rid = thread.find((s) => matches(ctx, r, s))?.id
      if (!rid && kept) { without.add(r.id); continue }
      if (!rid) {
        rid = await reply(ctx, authorOf(ctx, r.by), channelId, root, { content: textOf(ctx, r.text) }, `#${ch.name}: the discussion of the page “${p.title}”`) ?? undefined
        if (!rid) { without.add(r.id); continue }
        replies++
      }
      ctx.real[r.id] = rid
      await react(ctx, rid, r.reactions)
    }
  }
  if (changed) note(`#${ch.name}: ${changed} page${changed === 1 ? '' : 's'} changed in place, with ${changed === 1 ? 'its' : 'their'} comments kept`)
  if (gone) note(`#${ch.name}: deleted ${gone} of the cast’s older comments`)
  if (added || replies) note(`#${ch.name}: ${added} page${added === 1 ? '' : 's'}, ${replies} repl${replies === 1 ? 'y' : 'ies'}`)
}

async function ensureEvents(ctx: Ctx) {
  for (const w of seedWarnings(ctx.seed, ctx.now)) left.push(w)
  // Ended ones too (Manage events), so an event of the seed's that has passed is moved on rather than made again
  let r = await http(ctx.admin, 'GET', `${ctx.base}/events?include=past`)
  if (r.status === 403) r = await http(ctx.admin, 'GET', `${ctx.base}/events`)
  const have: { id: string; name: string; startsAt: string; endsAt: string | null; createdBy: { id: string } | null }[] = r.json?.events ?? []
  // Only the seed's own: made by whoever runs this or by the cast, never a member's event that shares a name
  const ours = new Set([ctx.admin.id, ...Object.values(ctx.people).map((p) => p.id)])
  for (const e of ctx.seed.events ?? [] as ShowcaseEvent[]) {
    const startsAt = resolveSeedDate(e.starts, ctx.now, ctx.seed.zone).toISOString()
    const endsAt = e.ends ? resolveSeedDate(e.ends, ctx.now, ctx.seed.zone).toISOString() : null
    // A date that has passed (an ISO date in the seed): left out, and said
    if (new Date(endsAt ?? startsAt).getTime() <= ctx.now.getTime()) continue
    const body = {
      name: e.name, description: textOf(ctx, e.description), startsAt, endsAt, kind: e.kind,
      ...(e.kind === 'place' ? { place: e.place } : { channelId: ctx.channels.get(e.channel!)?.id }),
    }
    let event = have.find((x) => x.name === e.name && x.createdBy && ours.has(x.createdBy.id))
    const when = new Date(startsAt).toLocaleString('en-US', { timeZone: ctx.seed.zone, dateStyle: 'medium', timeStyle: 'short' })
    if (!event) {
      event = (await must(ctx.admin, 'POST', `${ctx.base}/events`, body)).event
      // Whoever makes one is marked Interested; the admin is only running the tool
      if (!(e.interested ?? []).includes(SHOWCASE_HOST)) await http(ctx.admin, 'PUT', `${ctx.base}/events/${event!.id}/interest`, { interested: false })
      note(`event “${e.name}”, ${when}`)
    } else if (event.startsAt !== startsAt || (event.endsAt ?? null) !== endsAt) {
      await must(ctx.admin, 'PATCH', `${ctx.base}/events/${event.id}`, body)
      note(`event “${e.name}” moved to ${when}`)
    }
    for (const key of e.interested ?? []) await must(authorOf(ctx, key), 'PUT', `${ctx.base}/events/${event!.id}/interest`, { interested: true })
  }
}

// Who may post where: the cast's channels are read-mostly (everyone else reacts, votes and reads)
const POSTING = Permissions.SEND_MESSAGES | Permissions.SEND_IN_THREADS | Permissions.CREATE_POLLS | Permissions.EDIT_PAGES
const CAST_MAY = POSTING | Permissions.ATTACH_FILES | Permissions.ADD_REACTIONS

async function ensurePosting(ctx: Ctx, ch: ShowcaseChannel, channelId: string, everyoneRoleId: string) {
  if (!ch.posting || ch.posting === 'everyone') return
  const perms = `${ctx.base}/channels/${channelId}/permissions`
  // Only what applies to this kind of channel (a pages channel has no polls, a forum no pages)
  const applies = CHANNEL_PERMISSIONS[ctx.channels.get(ch.name)!.type as keyof typeof CHANNEL_PERMISSIONS] ?? 0n
  const posting = POSTING & applies, castMay = CAST_MAY & applies
  // Added to what's there, never in its place: a moderator's other choices on these overrides stay
  const { subjects = [] } = await must(ctx.admin, 'GET', perms)
  const now = (kind: string, id: string) => {
    const o = subjects.find((x: { kind: string; id: string }) => x.kind === kind && x.id === id)
    return { allow: BigInt(o?.allow ?? 0), deny: BigInt(o?.deny ?? 0) }
  }
  const put = async (kind: string, id: string, allow: bigint, deny: bigint) => {
    const was = now(kind, id)
    if (was.allow === allow && was.deny === deny) return
    await must(ctx.admin, 'PUT', `${perms}/${kind}/${id}`, { allow: String(allow), deny: String(deny) })
  }
  const all = now('role', everyoneRoleId)
  await put('role', everyoneRoleId, all.allow & ~posting, all.deny | posting)
  if (ch.posting === 'cast') for (const p of Object.values(ctx.people)) {
    const mine = now('user', p.id)
    await put('user', p.id, mine.allow | castMay, mine.deny & ~castMay)
  }
}

async function ensureTheme(ctx: Ctx) {
  const want = ctx.seed.server.theme
  if (!want) return
  const t = await must(ctx.admin, 'GET', `${ctx.base}/theme`)
  const offered: { ref: string; name: string }[] = [
    { ref: 'light', name: 'Light' }, { ref: 'dark', name: 'Dark' }, { ref: 'midnight', name: 'Midnight' },
    ...(t.instance ?? []).map((x: { id: string; name: string; ref?: string }) => ({ ref: x.ref ?? `instance:${x.id}`, name: x.name })),
    ...(t.uploads ?? []).map((x: { id: string; name: string }) => ({ ref: `server:${x.id}`, name: x.name })),
  ]
  const find = (name: string) => offered.find((o) => o.name.toLowerCase() === name.toLowerCase())
  const wears = find(want.wears), partner = want.partner ? find(want.partner) : undefined
  const missing = [want.wears, want.partner].filter((n, i) => n && !(i ? partner : wears))
  if (missing.length) {
    left.push(`The theme: ${missing.join(' and ')} ${missing.length > 1 ? 'aren’t' : 'isn’t'} installed here. Install ${missing.length > 1 ? 'them' : 'it'} (Control panel → Themes; the free packs), then run this again.`)
    return
  }
  if (t.wears === wears!.ref && (t.partner ?? null) === (partner?.ref ?? null)) return
  const r = await http(ctx.admin, 'PUT', `${ctx.base}/theme`, { wears: wears!.ref, partner: partner?.ref ?? null })
  if (r.status !== 200) { left.push(`The theme: ${r.json?.message ?? r.status}`); return }
  note(`theme ${wears!.name}${partner ? `, with ${partner.name} for dark mode` : ''}`)
}

/**
 * The channel list in the seed's order: its categories, each with its channels, then anything else as it was. And an
 * empty category the seed doesn't name goes (a new server's starting ones, left by a run that stopped early).
 */
async function tidyChannels(ctx: Ctx) {
  type Row = { id: string; name: string; type: string; parentId: string | null; position: number }
  let list = (await must(ctx.admin, 'GET', `${ctx.base}/channels`)).channels as Row[]
  const seedCats = new Set(ctx.seed.categories.map((c) => c.name))
  let gone = 0
  for (const c of list) {
    if (c.type === 'category' && !seedCats.has(c.name) && !list.some((x) => x.parentId === c.id)) { await http(ctx.admin, 'DELETE', `${ctx.base}/channels/${c.id}`); gone++ }
  }
  if (gone) {
    note(`removed ${gone} empty categor${gone === 1 ? 'y' : 'ies'}`)
    list = (await must(ctx.admin, 'GET', `${ctx.base}/channels`)).channels
  }
  const byPosition = [...list].sort((a, b) => a.position - b.position)
  const ordered: string[] = [], parents: Record<string, string> = {}
  for (const cat of ctx.seed.categories) {
    const category = list.find((c) => c.type === 'category' && c.name === cat.name)
    if (category) ordered.push(category.id)
    for (const ch of cat.channels) {
      const id = ctx.channels.get(ch.name)?.id
      if (!id) continue
      ordered.push(id)
      if (category && list.find((c) => c.id === id)?.parentId !== category.id) parents[id] = category.id
    }
  }
  for (const c of byPosition) if (!ordered.includes(c.id)) ordered.push(c.id)
  if (ordered.join() !== byPosition.map((c) => c.id).join()) {
    // (five moves between categories at a time, as a later version takes no more in one reorder. They're in place already, as
    // a rule: main() puts each channel in its category first)
    const moves = Object.entries(parents)
    for (let i = 0; i === 0 || i < moves.length; i += 5) await must(ctx.admin, 'PUT', `${ctx.base}/channels/order`, { channelIds: ordered, parents: Object.fromEntries(moves.slice(i, i + 5)) })
    note('the channels in the seed’s order')
  }
}

// ---------------------------------------------------------------- reset
/** The server's demo accounts: the cast that's in it (the members list's own group) */
async function demoMembers(admin: Admin, serverId: string): Promise<string[]> {
  const r = await must(admin, 'GET', `/api/servers/${serverId}/members?demo=1`)
  return (r.members ?? []).map((m: { id?: string; userId?: string }) => m.id ?? m.userId)
}

async function reset(admin: Admin, seed: ShowcaseSeed) {
  say(`Deleting ${seed.server.name} and its cast's demo accounts from ${API}`)
  // A demo server of that name: its own, or (for an admin who holds Delete servers) whoever owns it. A server that
  // isn't marked Demo is never one of them, whatever its name.
  type Row = { id: string; name: string; ownerId?: string; demoAt: string | null; demoAccounts?: number }
  const { servers = [] } = await must(admin, 'GET', '/api/servers')
  const everyServer: Row[] = (await http(admin, 'GET', '/api/instance/servers')).json?.servers ?? []
  const mine = (servers as Row[]).filter((s) => s.name === seed.server.name && s.ownerId === admin.id && s.demoAt)
  const anyone = everyServer.filter((s) => s.name === seed.server.name && s.demoAt)
  const server = mine[0] ?? anyone[0]
  const byAdmin = !mine[0]
  if (!server) {
    say(`  no demo server called ${seed.server.name}: nothing deleted (demo accounts that aren't in one are left for Control panel → Users)`)
    return
  }
  const others = (mine.length ? mine : anyone).filter((s) => s.id !== server.id)
  if (others.length) say(`  ! ${others.length + 1} demo servers are called ${seed.server.name}: this run deletes ${server.id} only (also: ${others.map((o) => o.id).join(', ')})`)
  // A server's demo accounts: as a member, or looking in read-only as an instance admin
  const demoIn = async (id: string, member: boolean) => {
    if (member) return demoMembers(admin, id)
    const view = await http(admin, 'POST', `/api/instance/servers/${id}/view`, { mode: 'view' })
    const them = view.status === 200 || view.status === 409 ? await demoMembers(admin, id).catch(() => null) : null
    if (view.status === 200) await http(admin, 'DELETE', `/api/instance/servers/${id}/view`)
    return them
  }
  const members = (await demoIn(server.id, !byAdmin)) ?? []
  // The demo accounts of every other server that holds any: a cast shared with another showcase stays
  const elsewhere = new Set<string>()
  let unknown = false
  const memberOf = new Set((servers as Row[]).map((s) => s.id))
  for (const s of everyServer.filter((x) => x.id !== server.id && (x.demoAccounts ?? 1) > 0)) {
    const them = await demoIn(s.id, memberOf.has(s.id))
    if (them === null) unknown = true
    else for (const id of them) elsewhere.add(id)
  }
  const r = await http(admin, 'DELETE', byAdmin ? `/api/instance/servers/${server.id}` : `/api/servers/${server.id}`)
  if (r.status !== 204) throw new Refused(`Deleting ${server.name} (${server.id}) was refused (${r.status}${r.json?.message ? `: ${r.json.message}` : ''}): nothing deleted`)
  say(`  server ${server.name} (${server.id}): deleted`)
  // Only the cast that was in it, and only the ones in no other server (a demo account of the same name is reused)
  const inIt = new Set(members)
  for (const { seed: c, found } of await findCast(admin, seed, inIt)) {
    if (!found || !inIt.has(found.id)) { say(`  ${c.name}: no demo account of that name was in it`); continue }
    if (elsewhere.has(found.id)) { say(`  ${c.name} (${found.id}): kept, it's in another server too`); continue }
    if (unknown) { say(`  ${c.name} (${found.id}): kept, another server's demo accounts couldn't be read to be sure it isn't there`); continue }
    const d = await http(admin, 'DELETE', `/api/instance/demo-accounts/${found.id}`)
    say(`  ${c.name} (${found.id}): ${d.status === 204 ? 'deleted' : `${d.status} ${JSON.stringify(d.json)}`}`)
  }
}

// ---------------------------------------------------------------- backdating (optional, straight to the database)
// The API stamps every message with the time it's sent. With --backdate, the seed's posts in each channel (the ones
// this run matched or made, nothing else) are spread over its spread_days, in the order they were sent, with what hangs
// off them (files, reactions, polls, pins) moved by the same amount; the cast joined before all of it.
async function backdate(ctx: Ctx) {
  // In the server's container DATABASE_URL is set; from a checkout, the repository's .env has it
  const dotenv = path.resolve(HERE, '../../../../.env')
  const url = opt('database-url', 'DATABASE_URL') ?? (existsSync(dotenv) ? /^DATABASE_URL=(.*)$/m.exec(readFileSync(dotenv, 'utf8'))?.[1].trim() : undefined)
  if (!url) throw new Refused('--backdate needs DATABASE_URL (or --database-url)')
  const { default: pg } = await import('pg')
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  let seed = 20261026
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  try {
    const found = await db.query('select 1 from servers where id = $1', [ctx.S])
    if (!found.rowCount) throw new Refused(`The server ${ctx.S} isn’t in that database: it belongs to another instance, so nothing was changed`)
    const ours = new Set(Object.values(ctx.real))
    // A forward comes after what it forwards: seed id -> the forwarded message's seed id
    const forwards = new Map<string, string>()
    for (const ch of channelsOf(ctx.seed)) for (const m of ch.messages ?? []) if (m.forward && ctx.real[m.id]) forwards.set(ctx.real[m.id], ctx.real[m.forward.of])
    const when = new Map<string, number>()
    const end = Date.now() - 20 * 60_000
    /** n times between two instants, in order, at waking hours mostly, a minute apart at least */
    const spread = (n: number, from: number, to: number) => {
      const times = Array.from({ length: n }, () => from + rnd() * (to - from)).map((t) => {
        const hour = new Date(t).getUTCHours()
        // Night in the Americas (6:00 to 14:00 UTC) moves to the afternoon
        return Math.min(to, t + (hour >= 6 && hour < 14 ? 9 * 3_600_000 : 0))
      }).sort((a, b) => a - b)
      for (let i = 1; i < times.length; i++) if (times[i] <= times[i - 1]) times[i] = times[i - 1] + 60_000
      return times
    }
    await db.query('begin')
    let moved = 0
    for (const ch of channelsOf(ctx.seed)) {
      const channelId = ctx.channels.get(ch.name)?.id
      if (!channelId || ch.name === ctx.seed.server.help_channel) continue
      const { rows } = await db.query('select id from messages where channel_id = $1 and deleted_at is null order by created_at, id', [channelId])
      const ids = rows.map((r: { id: string }) => r.id).filter((id: string) => ours.has(id))
      if (!ids.length) continue
      const times = spread(ids.length, end - (ch.spread_days ?? 7) * 86_400_000, end)
      // A forward earlier than its source: it and what follows it here are spread again after the source
      for (let i = 0; i < ids.length; i++) {
        const source = when.get(forwards.get(ids[i]) ?? '')
        if (source !== undefined && times[i] <= source) times.splice(i, times.length - i, ...spread(ids.length - i, Math.min(source + 10 * 60_000, end - 60_000), end))
      }
      ids.forEach((id: string, i: number) => when.set(id, times[i]))
      const stamps = times.map((t) => new Date(t).toISOString())
      await db.query(`with v as (select * from unnest($1::uuid[], $2::timestamptz[]) as v(id, t))
        update messages m set created_at = v.t,
          edited_at = case when m.edited_at is null then null else v.t + interval '4 minutes' end,
          pinned_at = case when m.pinned_at is null then null else v.t + interval '30 minutes' end
        from v where m.id = v.id`, [ids, stamps])
      await db.query(`update attachments a set created_at = m.created_at, sent_at = case when a.sent_at is null then null else m.created_at end from messages m where a.message_id = m.id and m.id = any($1)`, [ids])
      await db.query(`update message_reactions r set created_at = m.created_at + interval '10 minutes' from messages m where r.message_id = m.id and m.id = any($1)`, [ids])
      await db.query(`update polls p set created_at = m.created_at from messages m where p.message_id = m.id and m.id = any($1)`, [ids])
      moved += ids.length
    }
    // A page was written when its discussion began; its saves a minute apart from then
    const roots = channelsOf(ctx.seed).flatMap((c) => (c.pages ?? []).map((p) => ctx.real[p.id])).filter(Boolean)
    if (roots.length) {
      await db.query(`update page_versions v set created_at = m.created_at + make_interval(mins => v.version) from pages p join messages m on m.id = p.thread_root_id where v.page_id = p.id and p.thread_root_id = any($1)`, [roots])
      await db.query(`update pages p set created_at = m.created_at, updated_at = coalesce((select max(v.created_at) from page_versions v where v.page_id = p.id), m.created_at) from messages m where m.id = p.thread_root_id and p.thread_root_id = any($1)`, [roots])
    }
    // A forward shows when what it carries was sent
    await db.query(`update message_forwards f set sent_at = m.created_at from messages m where m.id = f.source_message_id and f.message_id = any($1)`, [[...forwards.keys()]])
    const cast = Object.values(ctx.people).map((p) => p.id)
    const oldest = Math.max(...channelsOf(ctx.seed).map((c) => c.spread_days ?? 7)) + 1
    await db.query(`update server_members set joined_at = now() - make_interval(days => $3) where server_id = $1 and user_id = any($2)`, [ctx.S, cast, oldest])
    await db.query('commit')
    note(`backdated ${moved} posts over past days`)
  } catch (err) {
    await db.query('rollback').catch(() => {})
    throw err
  } finally {
    await db.end()
  }
}

// ---------------------------------------------------------------- main
async function main() {
  if (has('help') || has('h')) {
    say(HELP)
    return
  }
  const folder = path.resolve(positional[0] ?? BUILT_IN)
  const seed = readSeed(folder)
  const all = channelsOf(seed)
  if (has('check')) {
    const count = (f: (c: ShowcaseChannel) => number) => all.reduce((n, c) => n + f(c), 0)
    say(`${seed.server.name}: the seed is fine.`)
    say(`  ${seed.cast.length} demo accounts (${seed.cast.map((c) => c.name).join(', ')}), ${all.length} channels, ${count((c) => (c.messages ?? []).length)} messages, ${count((c) => (c.posts ?? []).length)} posts with ${count((c) => (c.posts ?? []).reduce((n, p) => n + (p.replies ?? []).length, 0))} replies, ${count((c) => (c.pages ?? []).length)} pages, ${(seed.events ?? []).length} events`)
    for (const e of seed.events ?? []) say(`  ${e.name}: ${resolveSeedDate(e.starts, new Date(), seed.zone).toLocaleString('en-US', { timeZone: seed.zone, dateStyle: 'full', timeStyle: 'short' })} (${seed.zone})`)
    if (fromOverlay.size) say(`  with ${fromOverlay.size} line${fromOverlay.size === 1 ? '' : 's'} from ${WITH}`)
    for (const w of seedWarnings(seed)) say(`  ! ${w}`)
    return
  }
  for (const name of REWRITE) if (!all.some((c) => c.name === name)) throw new Refused(`--rewrite ${name}: the seed has no #${name}`)
  if (seed.server.help_channel && REWRITE.has(seed.server.help_channel)) throw new Refused(`--rewrite ${seed.server.help_channel}: the help channel is real people’s, and never touched`)

  const health = await fetch(`${API}/api/instance`).catch(() => null)
  if (!health?.ok) throw new Refused(`No Slandr at ${API}`)
  takeLock()
  // Stopped part way (Ctrl-C, a kill): the same tidying as at the end, then out
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => {
      state.stopped = code
      console.error(`\nshowcase: stopped (${signal}); revoking the cast's tokens and putting spam limits back`)
      cleanup().finally(() => process.exit(code))
    })
  }
  const admin = await signIn()
  state.admin = admin
  try {
    if (has('reset')) return await reset(admin, seed)
    say(`Building ${seed.server.name} on ${API} as ${admin.name}, from ${folder}${WITH ? `, with ${WITH}` : ''}`)

    // ------------------------------------------------------------ the server
    // Only a demo server: one of the admin's own of that name that isn't marked Demo is someone's real server
    const { servers = [] } = await must(admin, 'GET', '/api/servers')
    const named = servers.filter((s: { name: string; ownerId: string }) => s.name === seed.server.name && s.ownerId === admin.id)
    const demoNamed = named.filter((s: { demoAt: string | null }) => s.demoAt)
    let server = demoNamed[0]
    if (demoNamed.length > 1) left.push(`You own ${demoNamed.length} demo servers called “${seed.server.name}”: this run worked on ${server.id} (the others: ${demoNamed.slice(1).map((s: { id: string }) => s.id).join(', ')}). Rename or delete the ones you don’t want.`)
    if (!server && named.length) throw new Refused(`You own a server called “${seed.server.name}” that isn’t a demo server, so it was left alone and nothing was changed. If it is the showcase, mark it a demo server on Control panel → Servers and run this again; otherwise rename one of them (or the seed’s server).`)
    let fresh = false
    if (!server) {
      server = (await must(admin, 'POST', '/api/servers', { name: seed.server.name, ...(seed.server.icon_color && { iconColor: seed.server.icon_color }), ...(seed.server.icon_label && { iconLabel: seed.server.icon_label }) })).server
      // Marked at once, so a run that stops before the end still finds it next time
      const marked = await http(admin, 'POST', `/api/instance/servers/${server.id}/demo`, { helpChannelId: null })
      if (marked.status !== 200) {
        const gone = await http(admin, 'DELETE', `/api/servers/${server.id}`)
        throw new Refused(`Marking it a demo server was refused (${marked.status}): running this takes Public servers as well as Manage users. ${gone.status === 204 ? 'Nothing was left behind.' : `The server it made (${server.id}) couldn’t be deleted again (${gone.status}): delete it on Control panel → Servers.`}`)
      }
      fresh = true
      note(`server ${seed.server.name} (${server.id}), marked a demo server`)
    }
    const S: string = server.id, base = `/api/servers/${S}`
    const members = new Set(await demoMembers(admin, S))

    // ------------------------------------------------------------ the cast
    say('· the cast')
    const people = await ensureCast(admin, seed, members)
    const host: Person = { key: SHOWCASE_HOST, id: admin.id, name: admin.name, cookie: admin.cookie }
    const ids: Record<string, string> = { [SHOWCASE_HOST]: admin.id }
    for (const p of Object.values(people)) ids[p.key] = p.id
    const ctx: Ctx = { folder, seed, admin, S, base, people, host, ids, real: {}, channels: new Map(), emoji: {}, now: new Date() }

    say('· the server')
    const s = seed.server
    await must(admin, 'PATCH', base, {
      ...(s.description !== undefined && { description: textOf(ctx, s.description) }),
      ...(s.icon_color && { iconColor: s.icon_color }), ...(s.icon_label && { iconLabel: s.icon_label }),
      ...(s.banner && { bannerInApp: true }),
    })
    const full = (await must(admin, 'GET', base)).server ?? server
    if (s.banner && !full.bannerUrl) {
      const pic = await picture(s.banner)
      await upload(admin, `${base}/banner`, pic.bytes, pic.filename, pic.type, { crop: JSON.stringify({ x: 0, y: 0, w: 1, h: 1 }) })
      note('banner')
    }
    if (s.icon && full.iconStyle !== 'upload') {
      const pic = await picture(s.icon)
      await upload(admin, `${base}/icon`, pic.bytes, pic.filename, pic.type)
      note('icon')
    }
    await ensureTheme(ctx)
    // A new server's spam limits are on; the cast posts faster than people do, so off while it runs and back after
    const safety = (await http(admin, 'GET', `${base}/safety`)).json
    const spamWasOn = safety?.spamLimits ?? safety?.safety?.spamLimits ?? true
    if (spamWasOn) {
      state.spamBase = base
      await http(admin, 'PATCH', `${base}/safety`, { spamLimits: false })
    } else left.push('The server’s spam limits are off, and this run left them so. If you didn’t turn them off, a run that was killed did: turn them on in Server settings → Safety.')

    try {
      // ---------------------------------------------------------- roles and emoji
      say('· roles and emoji')
      let roles = (await must(admin, 'GET', `${base}/roles`)).roles as { id: string; name: string; color?: string | null; isEveryone?: boolean; position: number }[]
      const everyone = roles.find((r) => r.isEveryone || r.position === 0)!
      for (const r of seed.roles ?? []) {
        let role = roles.find((x) => x.name === r.name)
        if (!role) { role = (await must(admin, 'POST', `${base}/roles`, { name: r.name, ...(r.color && { color: r.color }) })).role; note(`role ${r.name}`) }
        else if (r.color && role.color?.toLowerCase() !== r.color.toLowerCase()) await must(admin, 'PATCH', `${base}/roles/${role.id}`, { color: r.color })
      }
      roles = (await must(admin, 'GET', `${base}/roles`)).roles
      const { emoji: haveEmoji = [] } = await must(admin, 'GET', `${base}/emoji`)
      for (const e of seed.emoji ?? []) {
        let found = haveEmoji.find((x: { name: string }) => x.name === e.name)
        if (!found) {
          const pic = await picture(e.file)
          found = (await upload(admin, `${base}/emoji`, pic.bytes, `${e.name}.png`, pic.type, { name: e.name })).emoji
          note(`emoji :${e.name}:`)
        }
        ctx.emoji[e.name] = found.id
      }

      // ---------------------------------------------------------- channels
      say('· channels')
      const before = (await must(admin, 'GET', `${base}/channels`)).channels as { id: string; name: string; type: string; parentId: string | null; topic: string | null; forumLayout?: string; memberLimit?: number | null; slowModeSeconds?: number }[]
      const list = [...before]
      for (const cat of seed.categories) {
        let category = list.find((c) => c.type === 'category' && c.name === cat.name)
        if (!category || (fresh && before.includes(category))) {
          category = (await must(admin, 'POST', `${base}/channels`, { name: cat.name, type: 'category' })).channel
          list.push(category!)
          note(`category ${cat.name}`)
        }
        for (const ch of cat.channels) {
          const type = ch.type === 'gallery' ? 'forum' : ch.type
          // Found by name and kind (a server just made has a starting #general of its own: a new one is made)
          let channel = list.find((c) => c.name === ch.name && c.type === type && !(fresh && before.includes(c)))
          if (!channel) {
            channel = (await must(admin, 'POST', `${base}/channels`, {
              name: ch.name, type, parentId: category!.id,
              ...(ch.topic && { topic: textOf(ctx, ch.topic) }),
              ...(ch.type === 'gallery' && { forumLayout: 'gallery' }),
              ...(ch.member_limit && { memberLimit: ch.member_limit }),
            })).channel
            list.push(channel!)
            note(`#${ch.name}${ch.type !== 'text' ? ` (${ch.type})` : ''}`)
          }
          const patch: Record<string, unknown> = {}
          if (channel!.parentId !== category!.id) patch.parentId = category!.id
          if (ch.topic !== undefined && (channel!.topic ?? '') !== textOf(ctx, ch.topic)) patch.topic = textOf(ctx, ch.topic)
          if (ch.slow_mode !== undefined && (channel!.slowModeSeconds ?? 0) !== ch.slow_mode) patch.slowModeSeconds = ch.slow_mode
          if (ch.member_limit !== undefined && channel!.memberLimit !== ch.member_limit) patch.memberLimit = ch.member_limit
          if (Object.keys(patch).length) await must(admin, 'PATCH', `${base}/channels/${channel!.id}`, patch)
          ctx.channels.set(ch.name, { id: channel!.id, type })
        }
      }
      // A server it has just made: its starting channels go, so only the seed's are left
      if (fresh) {
        for (const c of before.filter((c) => c.type !== 'category')) await http(admin, 'DELETE', `${base}/channels/${c.id}`)
        for (const c of before.filter((c) => c.type === 'category')) await http(admin, 'DELETE', `${base}/channels/${c.id}`)
        if (before.length) note(`removed the ${before.length} starting channels`)
      }
      await tidyChannels(ctx)

      // ---------------------------------------------------------- members
      say('· members')
      const missing = Object.values(people).filter((p) => !members.has(p.id))
      if (missing.length) {
        const { invite } = await must(admin, 'POST', `${base}/invites`, { maxUses: missing.length, expiresInHours: 1 })
        for (const p of missing) await must(p, 'POST', `/api/invites/${invite.code}/accept`)
        await http(admin, 'DELETE', `${base}/invites/${invite.id}`)
        note(`${missing.map((p) => p.name).join(', ')} joined`)
      }
      for (const r of seed.roles ?? []) {
        const role = roles.find((x) => x.name === r.name)
        if (role) for (const key of r.members) await must(admin, 'PUT', `${base}/roles/${role.id}/members/${authorOf(ctx, key).id}`)
      }
      for (const ch of all) {
        const c = ctx.channels.get(ch.name)!
        await ensurePosting(ctx, ch, c.id, everyone.id)
      }

      // ---------------------------------------------------------- posts, in the seed's order
      for (const ch of all) {
        const c = ctx.channels.get(ch.name)!
        if (ch.name === seed.server.help_channel) continue
        if (!ch.messages?.length && !ch.posts?.length && !ch.pages?.length) continue
        say(`· #${ch.name}`)
        if (REWRITE.has(ch.name)) await rewrite(ctx, ch, c.id)
        if (ch.messages?.length) await postMessages(ctx, ch, c.id)
        if (ch.posts?.length) await postPosts(ctx, ch, c.id)
        if (ch.pages?.length) await postPages(ctx, ch, c.id)
      }

      say('· events')
      await ensureEvents(ctx)
    } finally {
      await restoreSpamLimits()
    }

    // ------------------------------------------------------------ a demo server, its help channel
    say('· a demo server')
    const help = s.help_channel ? ctx.channels.get(s.help_channel)?.id ?? null : null
    const demo = await http(admin, 'GET', `/api/instance/servers/${S}/demo`)
    if (demo.status === 403) left.push('Marking it a demo server takes Public servers: an admin who holds it marks it on Control panel → Servers.')
    else if (!demo.json?.demoAt || demo.json.helpChannelId !== help) {
      await must(admin, 'POST', `/api/instance/servers/${S}/demo`, { helpChannelId: help })
      note(`marked a demo server${s.help_channel ? `, its help channel #${s.help_channel}` : ''}`)
    }

    // ------------------------------------------------------------ search and sharing, and the tour video (a public server's)
    const isPublic = !!(await http(admin, 'GET', `${base}/public`)).json?.public?.public
    if (s.search && isPublic) {
      const now = (await must(admin, 'GET', base)).server ?? {}
      if ((s.search.title !== undefined && now.searchTitle !== s.search.title) || (s.search.description !== undefined && now.searchDescription !== s.search.description)) {
        await must(admin, 'PATCH', base, { ...(s.search.title !== undefined && { searchTitle: s.search.title }), ...(s.search.description !== undefined && { searchDescription: s.search.description }) })
        note('search and sharing: its title and description')
      }
    } else if (s.search) left.push('Search and sharing’s title and description go in once it’s public: run this again then.')

    if (seed.video) {
      const tour = (await http(admin, 'GET', `${base}/tour`)).json?.tour
      if (!isPublic) left.push(`The tour video (${seed.video.file}) goes on a public server’s page: once it’s public, run this again.`)
      else if (!tour) {
        const bytes = readChecked(files.get(seed.video.file)!)
        const up = await upload(admin, `${base}/tour`, bytes, path.basename(seed.video.file), seed.video.file.endsWith('.webm') ? 'video/webm' : 'video/mp4').then(() => true, (e) => {
          if (!(e instanceof VideoRefused)) throw e
          left.push(`The tour video wasn’t put up, as this instance couldn’t take it: “${e.message}” Run this again once it can.`)
        })
        if (up) note('the tour video')
        if (up && seed.video.poster_at !== undefined) left.push(`The tour video’s poster: pick the frame at ${seed.video.poster_at}s in Server settings → Overview → Search and sharing.`)
      }
    }

    // ------------------------------------------------------------ the bot
    if (seed.bot) {
      const { bots = [] } = (await http(admin, 'GET', `${base}/bots`)).json ?? {}
      const bot = bots.find((b: { name: string }) => b.name.toLowerCase() === seed.bot!.name.toLowerCase())
      if (!bot) left.push(`${seed.bot.name} isn’t a member yet: add the bot (Server settings → Bots), then run this again to check.`)
      else say(`  ${seed.bot.name} is a member`)
      if (seed.bot.answers_in) left.push(`${seed.bot.name}: answer every message in #${seed.bot.answers_in} (its settings page).`)
      for (const l of seed.bot.lines ?? []) {
        if (ctx.channels.get(l.channel) && all.find((c) => c.name === l.channel)?.posting === 'host') left.push(`${seed.bot.name} may post in #${l.channel} (Channel settings → Permissions), and says there:\n      ${textOf(ctx, l.text)}`)
        else left.push(`${seed.bot.name} says in #${l.channel}:\n      ${textOf(ctx, l.text)}`)
      }
    }

    for (const [where, n] of locked) left.push(`${where} is locked, or its replies are turned off, so ${n === 1 ? 'one of the seed’s replies there wasn’t added' : `${n} of the seed’s replies there weren’t added`}. Unlock it in the app and run this again to have ${n === 1 ? 'it' : 'them'}.`)
    for (const [ch, posts] of unsure) left.push(`#${ch}: ${posts.slice(0, 5).join(', ')}${posts.length > 5 ? ` and ${posts.length - 5} more` : ''} ${posts.length === 1 ? 'stays as it is' : 'stay as they are'}: ${HELD_LISTED} messages or more wait for a moderator on this server, too many for this run to see whether one is a reply there. Answer some (the server’s Reports → Held), then run this again with --rewrite ${ch}.`)

    if (has('backdate')) { say('· backdating'); await backdate(ctx) }

    // ------------------------------------------------------------ the summary
    if (!isPublic) left.push('It’s private: make it public when it’s ready (Server settings → Overview → Search and sharing; an admin approves).')
    say(`\n================ ${seed.server.name} ================`)
    say(`server      ${S}`)
    say(`open it     ${ORIGIN}/channels/${S}`)
    say(`cast        ${Object.values(people).map((p) => p.name).join(', ')} (demo accounts)`)
    say(`made or changed this run (${made.length})${made.length ? '' : ': nothing, it was all there'}`)
    for (const m of made) say(`  + ${shown(m)}`)
    if (left.length) { say(`left for you (${left.length})`); for (const l of left) say(`  - ${shown(l)}`) }
    say('to remove it (development): the same command with --reset')
  } finally {
    await cleanup()
  }
}

// ---------------------------------------------------------------- tidying up, and one run at a time
const state: { admin?: Admin; spamBase?: string; lock?: string; stopped?: number } = {}
async function restoreSpamLimits() {
  const base = state.spamBase
  if (!base || !state.admin) return
  state.spamBase = undefined
  const r = await http(state.admin, 'PATCH', `${base}/safety`, { spamLimits: true }).catch(() => null)
  if (r?.status !== 200) console.error(`  ! the server's spam limits may still be off (${r ? r.status : 'no answer'}): Server settings → Safety`)
}
/**
 * At the end, or when stopped: sockets closed, spam limits back, the cast's tokens revoked, signed out, unlocked. Once,
 * however many ask (a stop and the run's own end or failure): each waits for the same tidying.
 */
let tidying: Promise<void> | null = null
const cleanup = () => (tidying ??= tidy())
async function tidy() {
  for (const s of sockets.values()) (await s.catch(() => null))?.disconnect()
  await restoreSpamLimits()
  if (state.admin) {
    if (has('keep-tokens')) {
      if (tokens.length) say('\ntokens, kept working (--keep-tokens):')
      for (const t of tokens) say(`  ${t.name.padEnd(16)} ${t.token}`)
    } else await revokeTokens(state.admin)
    if (state.admin.own) await http(state.admin, 'POST', '/api/auth/sign-out', {}).catch(() => null)
  }
  if (state.lock) try { unlinkSync(state.lock) } catch { /* gone already */ }
}
/**
 * One run at a time against an instance from this machine (or container): a lock file with the run's process id. A
 * file left by a run that was killed outright is taken over once its process is gone. deploy/slandr holds a lock on
 * the host too, so runs in different containers wait for each other there.
 */
function takeLock() {
  const lock = path.join(os.tmpdir(), `slandr-showcase-${createHash('sha256').update(API).digest('hex').slice(0, 12)}.lock`)
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = openSync(lock, 'wx', 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      state.lock = lock
      return
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const pid = Number(readFileSync(lock, 'utf8').trim())
      let alive = false
      try { if (pid) { process.kill(pid, 0); alive = true } } catch (err) { alive = (err as NodeJS.ErrnoException).code === 'EPERM' }
      if (alive) throw new Refused(`Another showcase run (process ${pid}) is going against ${API}: one run at a time. (${lock})`)
      unlinkSync(lock)
    }
  }
  throw new Refused(`Couldn’t take the lock ${lock}`)
}

main().then(async () => {
  await cleanup().catch(() => {})
  process.exit(state.stopped ?? 0)
}, async (err) => {
  // Stopped: what failed after is the stop's doing (a socket closed, a token revoked); the stop says so itself
  if (!state.stopped) console.error(eachShown(`\nshowcase: ${err instanceof Refused ? err.message : err?.stack ?? err}`))
  await cleanup().catch(() => {})
  process.exit(state.stopped ?? 1)
})
