import type Redis from 'ioredis'
import { scrubLogLine, type HostErrorLine } from '@slandr/shared'
import { TEXT_MOST, cleanLine, cutText } from './logClean.js'

/**
 * The server's own recent errors (0.9.18), for Instance admin → Health → Recent errors: every line it logs at error
 * or fatal (pino's 50 and 60) is also kept, cleaned (lib/logClean.ts: secrets, tokens, the values a failed query was
 * given, emails, addresses cut to their network), in a Redis list every node shares: the newest 200, none older than
 * 7 days. The server's own log is unchanged; this is a copy for the page, so a Creator can read and copy them without
 * SSH. Taken from the logger's logMethod hook (app.ts), not a stream: in development the logger writes through a
 * transport (pino-pretty), which a stream can't sit beside, and the hook sees the error itself rather than its JSON.
 * Since 1.0.0 each write also drops the lines older than 7 days (DROP_OLD), so none is stored longer, not only shown.
 */

export const ERRORS_KEY = 'slandr:errors'
const KEEP = 200
const DAYS = 7
const KEEP_MS = DAYS * 86_400_000
// A storm of errors (a dead database, every request failing) keeps the list's first lines of each minute, not 10,000
const PER_MINUTE = 120

interface Kept { t: number; lv: 'error' | 'fatal'; m: string }

let redis: Redis | null = null
// Lines logged before Redis was there (while the server starts)
let waiting: Kept[] = []
let minute = 0
let inMinute = 0

/** Where the lines go from now on: Redis, once the server has it (app.ts, after its plugins). */
export function keepErrorsIn(client: Redis) {
  redis = client
  const before = waiting
  waiting = []
  for (const k of before) push(k)
}

/**
 * The list without its lines older than the time given (1.0.0): what's stored is the newest 200 and none older than
 * 7 days, not only what's read (recentErrors). Every line is looked at, not just the oldest end's, since several nodes'
 * clocks can put a line out of order; a line that isn't one (not JSON, no time) goes too, as it would never be shown.
 * At most 200 lines (the LTRIM before it), once per kept error.
 */
const DROP_OLD = `
local cutoff = tonumber(ARGV[1])
local lines = redis.call('LRANGE', KEYS[1], 0, -1)
local kept = {}
for _, raw in ipairs(lines) do
  local ok, k = pcall(cjson.decode, raw)
  if ok and type(k) == 'table' and type(k.t) == 'number' and k.t >= cutoff then kept[#kept + 1] = raw end
end
if #kept == #lines then return 0 end
redis.call('DEL', KEYS[1])
if #kept > 0 then redis.call('RPUSH', KEYS[1], unpack(kept)) end
return #lines - #kept`

function push(k: Kept) {
  if (!redis) {
    if (waiting.length < 50) waiting.push(k)
    return
  }
  // Never logged when it fails (Redis away): the failure would be an error, kept by trying Redis again
  redis.multi().lpush(ERRORS_KEY, JSON.stringify(k)).ltrim(ERRORS_KEY, 0, KEEP - 1).eval(DROP_OLD, 1, ERRORS_KEY, Date.now() - KEEP_MS)
    .pexpire(ERRORS_KEY, KEEP_MS).exec().catch(() => {})
}

type ErrorLike = { name?: unknown; message?: unknown; code?: unknown; stack?: unknown; type?: unknown }
const isErrorLike = (v: unknown): v is ErrorLike => !!v && typeof v === 'object' && typeof (v as ErrorLike).message === 'string'

// What a text is when it's an error's own words (1.0.1). It can hold a whole page of someone's text, or every id of a
// list, and it's cleaned on the server's one thread: each step below reads it once at most, and no pattern is given more
// than TEXT_MOST of it. Until 1.0.1 a page that failed to save held every other request for seconds.

/** What a failed query was given (drizzle's "params: …", which it writes last) taken out, to the text's end */
function withoutParams(text: string) {
  const at = text.indexOf('params: ')
  return at < 0 ? text : `${text.slice(0, at).trimEnd()} params: ‹values›`
}
// A value Postgres quotes back, last in its message: to the end, as it's quoted with nothing escaped (a " in it)
const QUOTED = /^(invalid input (?:syntax|value) for [^":]{1,200}: |malformed \w+ literal: |date\/time field value out of range: |value )"[\s\S]*?("( is out of range for type [\w ]{1,60})?)?$/
/** An error's words as a log may keep them */
function cleanWords(text: string) {
  return scrubLogLine(cutText(withoutParams(text)).replace(QUOTED, (_all, before: string, _end, range?: string) => `${before}‹value›${range ?? ''}`))
}
// Postgres's own fields about a failed row (its error's detail and where), which quote it: what it says of them stays
const FIELDS: Record<string, (text: string) => string> = {
  detail: (text) => {
    if (/^Failing row contains \(/.test(text)) return 'Failing row contains (‹values›).'
    const key = /^(Key \([^)]{0,1000}\)=\()[\s\S]*?(\) (?:already exists|is not present in table "[^"]*"|is still referenced from table "[^"]*")\.)?$/.exec(text)
    return key ? `${key[1]}‹value›${key[2] ?? ''}` : text
  },
  where: (text) => text.replace(/^(JSON data, line \d+: )[\s\S]*$/, '$1‹value›'),
}

const FRAMES_MOST = 50
const FRAME_LENGTH = 1_000
/**
 * A stack's frames, after the error's own words, which it starts with: those can hold lines that look like frames. None
 * when it starts with something else (an error whose message was changed after it was made).
 */
function framesOf(err: ErrorLike): { name: string; frames: string[] } | null {
  const { stack, message } = err
  if (typeof stack !== 'string' || typeof message !== 'string') return null
  const at = stack.indexOf(message)
  if (at < 0 || at > 200 || stack.slice(0, at).includes('\n')) return null
  const rest = stack.slice(at + message.length)
  if (rest && rest[0] !== '\n') return null
  const frames = rest.slice(0, FRAMES_MOST * FRAME_LENGTH).split('\n').slice(0, FRAMES_MOST + 1).filter((l) => l.length <= FRAME_LENGTH && /^\s+at /.test(l))
  return { name: stack.slice(0, at), frames }
}

/** The first frame of a stack that's Slandr's own (src/… or dist/…), without the folder it lives in. */
function whereFrom(err: ErrorLike) {
  for (const line of framesOf(err)?.frames.slice(0, 11) ?? []) {
    const m = /([^\s()]+:\d+):\d+\)?$/.exec(line.trim())
    const ours = m ? m[1].search(/\/(?:src|dist)\//) : -1
    if (m && ours >= 0 && !m[1].includes('node_modules')) return m[1].slice(ours + 1)
  }
  return null
}

/**
 * A request as the server's log names it (0.9.19, part eleven): its method and path, never its query string, which can
 * carry a magic link's `?token=`, a sign-in provider's `?code=&state=` or what someone searched for; never the visitor's
 * address or the body.
 */
export function requestForLog(req: { method: string; url: string }) {
  return { method: req.method, url: String(req.url ?? '').split('?')[0] }
}

// How much of the 1,000 characters a kept line has (logClean.ts) an error's message and its cause's may take, so a long
// query leaves room for what went wrong and where
const MESSAGE_MOST = 500
const CAUSE_MOST = 250
const short = (text: string, most: number) => (text.length <= most ? text : `${text.slice(0, most)}…${text.endsWith('params: ‹values›') ? ' params: ‹values›' : ''}`)

/**
 * One logged line, in words: its message, the error's name, message and code, where it came from, and the request.
 * Each is cleaned on its own, so what's taken out of one (all a query was given) doesn't take what follows with it.
 */
export function errorText(args: unknown[]): string {
  let obj: Record<string, unknown> | null = null
  let rest = args
  if (args[0] && typeof args[0] === 'object') {
    obj = args[0] as Record<string, unknown>
    rest = args.slice(1)
  }
  // printf-style arguments, as pino takes them ("%s failed", name)
  let msg = typeof rest[0] === 'string' ? rest[0] : ''
  let i = 1
  msg = msg.replace(/%[sdifjoO]/g, (m) => (i < rest.length ? String(rest[i++]) : m))
  const err = obj instanceof Error ? (obj as ErrorLike) : isErrorLike(obj?.err) ? obj.err : isErrorLike(obj?.error) ? obj.error : null
  const parts: string[] = []
  if (msg) parts.push(msg = short(cleanWords(msg), MESSAGE_MOST))
  if (err) {
    const name = typeof err.name === 'string' && err.name !== 'Error' ? err.name : typeof err.type === 'string' && err.type !== 'Error' ? err.type : ''
    // What a failed query was given goes before anything else is done with it: it can be a message's text
    const message = short(cleanWords(String(err.message)), MESSAGE_MOST)
    if (!msg || !msg.includes(message)) parts.push(`${name ? `${name}: ` : ''}${message}`)
    else if (name) parts[0] = `${name}: ${parts[0]}`
    if (typeof err.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(err.code)) parts.push(`(${err.code})`)
    // What caused it, when it says (drizzle's DrizzleQueryError wraps Postgres's own error, which says what went wrong)
    const cause = (err as { cause?: unknown }).cause
    const causeWords = isErrorLike(cause) ? short(cleanWords(String(cause.message)), CAUSE_MOST) : ''
    if (isErrorLike(cause) && causeWords !== message) {
      const code = typeof cause.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(cause.code) ? ` (${cause.code})` : ''
      parts.push(`caused by: ${causeWords}${code}`)
    }
    const at = whereFrom(err)
    if (at) parts.push(`at ${at}`)
  }
  const req = obj?.req as { method?: unknown; url?: unknown } | undefined
  if (req && typeof req.method === 'string' && typeof req.url === 'string') parts.push(`· ${req.method} ${req.url.split('?')[0]}`)
  return parts.join(' ').replace(/\s+/g, (space) => (space.includes('\n') ? ' ' : space)) || 'An error with no message'
}

/** The logger's logMethod hook (app.ts): a line at error or fatal is also kept for Recent errors. */
export function keepError(args: unknown[], level: number) {
  if (level < 50) return
  const now = Date.now()
  const m = Math.floor(now / 60_000)
  if (m !== minute) { minute = m; inMinute = 0 }
  if (++inMinute > PER_MINUTE) return
  try {
    push({ t: now, lv: level >= 60 ? 'fatal' : 'error', m: cleanLine(errorText(args)) })
  } catch { /* a line that can't be turned into words isn't worth failing the log for */ }
}

/**
 * A mail's failure as a log may keep it (0.10.0, F7, S99): only what kind it was, its code, the mail server's answer's
 * number and the verb of the command it was on. The transport's error carries the server's answer, the rejected
 * recipients and the command in full, any of which can hold an address. Its message is left out too.
 */
export function mailFailure(err: unknown) {
  const { code, responseCode, command } = (err ?? {}) as { code?: unknown; responseCode?: unknown; command?: unknown }
  return {
    ...(typeof code === 'string' && { code }),
    ...(typeof responseCode === 'number' && { responseCode }),
    ...(typeof command === 'string' && { command: command.split(' ')[0] }),
  }
}
// A mail transport's error (nodemailer's): it says which command it was on, what the server answered, or whom it refused
const isMailError = (e: Record<string, unknown>) =>
  typeof e.responseCode === 'number' || typeof e.command === 'string' || Array.isArray(e.rejected) || Array.isArray(e.rejectedErrors)

// Never written, wherever they are: what a query was given; the original error (pino's own serializer keeps it, unlisted)
const DROP = new Set(['params', 'raw'])
const DEEPEST = 4
const LIST_MOST = 50
const KEYS_MOST = 200
// The text of one error cleaned in all, its fields' and its causes' together (1.0.1); what's past it is left out
const ROOM = 10 * TEXT_MOST
interface Walk { seen: WeakSet<object>; room: number }
const walk = (): Walk => ({ seen: new WeakSet(), room: ROOM })

function cleanValue(v: unknown, w: Walk, depth: number): unknown {
  if (typeof v === 'string') {
    if (v && w.room <= 0) return '[…]'
    w.room -= Math.min(v.length, TEXT_MOST)
    return cleanWords(v)
  }
  if (!v || typeof v !== 'object') return v
  if (w.seen.has(v) || depth > DEEPEST) return '[…]'
  if (isErrorLike(v)) return serialize(v, w, depth)
  w.seen.add(v)
  if (ArrayBuffer.isView(v)) return `[${v.byteLength} bytes]`
  if (Array.isArray(v)) return v.slice(0, LIST_MOST).map((x) => cleanValue(x, w, depth + 1))
  const out: Record<string, unknown> = {}
  let keys = 0
  for (const k in v) {
    if (DROP.has(k) || !Object.hasOwn(v, k)) continue
    if (++keys > KEYS_MOST) break
    out[k] = cleanValue((v as Record<string, unknown>)[k], w, depth + 1)
  }
  return out
}

function serialize(err: ErrorLike, w: Walk, depth: number): Record<string, unknown> {
  w.seen.add(err)
  const e = err as Record<string, unknown>
  const named = typeof e.constructor === 'function' && e.constructor !== Object ? (e.constructor as { name?: string }).name : ''
  const type = named || String(e.name ?? 'Error')
  if (isMailError(e)) return { type, ...mailFailure(err) }
  const message = cleanValue(String(err.message), w, depth)
  // The stack starts with the message: that goes in as cleaned above, and its frames stay
  const at = framesOf(err)
  const stack = at ? [`${cleanWords(at.name)}${message}`, ...(at.frames.length ? [scrubLogLine(cutText(at.frames.join('\n')))] : [])].join('\n')
    : typeof err.stack === 'string' && err.stack ? cleanValue(err.stack, w, depth) : null
  const out: Record<string, unknown> = { type, message, ...(stack !== null && { stack }) }
  if (Array.isArray(e.errors)) out.aggregateErrors = e.errors.slice(0, 20).map((x) => cleanValue(x, w, depth + 1))
  let keys = 0
  for (const key in e) {
    if (key in out || DROP.has(key) || key === 'errors') continue
    if (++keys > KEYS_MOST) break
    const v = e[key]
    out[key] = cleanValue(typeof v === 'string' && Object.hasOwn(FIELDS, key) ? FIELDS[key](v.slice(0, TEXT_MOST)) : v, w, depth + 1)
  }
  // What caused it (drizzle's DrizzleQueryError wraps Postgres's own error), not an own field pino would list
  if (!('cause' in out) && isErrorLike(e.cause)) out.cause = cleanValue(e.cause, w, depth + 1)
  return out
}

/**
 * The logger's `err` (and `error`) serializer (0.10.0, F7, S99), for the server's own log, which Docker keeps by size
 * alone: an error as pino writes one (its type, message, stack and own fields, what caused it), each text cleaned as
 * Health's copy is (lib/logClean.ts: secrets by value, tokens, Postgres's "Key (…)=(…)" values, email addresses,
 * network addresses cut), and what a failed query was given never written. A mail transport's error is only its kind
 * (mailFailure). Anything that isn't an error is left as it is.
 */
export function errForLog(err: unknown) {
  return isErrorLike(err) ? serialize(err, walk(), 0) : err
}

/** Any value cleaned as errForLog cleans an error's fields (Better Auth's log, which prints what it's given). */
export function cleanForLog(value: unknown) {
  return cleanValue(value, walk(), 0)
}

/**
 * A warning's or an error's words, cleaned before the server's log writes them (0.10.0, F7, S99; app.ts's logMethod
 * hook): the line's message and any printf arguments. An error logged on its own gets its message as pino would give
 * it, cleaned (a mail transport's: only its kind).
 */
export function cleanLogArgs(args: unknown[]): unknown[] {
  const out = args.slice()
  let at = 0
  if (out[0] && typeof out[0] === 'object') {
    at = 1
    const first = out[0] as Record<string, unknown>
    if (isErrorLike(first) && typeof out[1] !== 'string') {
      const mail = isMailError(first) ? mailFailure(first) : null
      out.splice(1, 0, mail ? `A mail failed (${mail.code ?? 'no code'})` : String(first.message))
    }
  }
  for (let i = at; i < out.length; i++) if (typeof out[i] === 'string') out[i] = cleanWords(out[i] as string).slice(0, 1000)
  return out
}

/**
 * The kept lines in the last `withinMs` (a day by default), oldest first, a line said again and again in a row shown
 * once with how many times (as the helper's logs are, lib/hostHealth.ts).
 */
export async function recentErrors(client: Redis, withinMs = 86_400_000): Promise<HostErrorLine[]> {
  const raw = await client.lrange(ERRORS_KEY, 0, KEEP - 1)
  const since = Date.now() - Math.min(withinMs, KEEP_MS)
  const lines: HostErrorLine[] = []
  for (const r of raw.reverse()) {
    let k: Kept
    try { k = JSON.parse(r) as Kept } catch { continue }
    if (typeof k?.t !== 'number' || typeof k.m !== 'string' || k.t < since) continue
    // Cleaned again as it's read: the rules may have grown since it was written
    const text = cleanLine(k.m)
    const last = lines[lines.length - 1]
    if (last && last.text === text && last.level === (k.lv === 'fatal' ? 'fatal' : 'error')) {
      last.count++
      last.at = new Date(k.t).toISOString()
      continue
    }
    lines.push({ at: new Date(k.t).toISOString(), level: k.lv === 'fatal' ? 'fatal' : 'error', text, count: 1 })
  }
  return lines
}

/** How many errors the server kept in the last day. */
export async function errorCount(client: Redis) {
  return (await recentErrors(client)).reduce((n, l) => n + l.count, 0)
}
