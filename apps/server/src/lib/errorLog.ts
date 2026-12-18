import type Redis from 'ioredis'
import type { HostErrorLine } from '@slandr/shared'
import { cleanLine, cleanText } from './logClean.js'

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

/** The first frame of a stack that's Slandr's own (src/… or dist/…), without the folder it lives in. */
function whereFrom(stack: unknown) {
  if (typeof stack !== 'string') return null
  for (const line of stack.split('\n').slice(1, 12)) {
    const m = /\(?((?:file:\/\/)?[^\s()]*?\/(?:src|dist)\/[^\s()]+:\d+):\d+\)?$/.exec(line.trim())
    if (m && !m[1].includes('node_modules')) return m[1].replace(/^.*?\/((?:src|dist)\/)/, '$1')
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

/** One logged line, in words: its message, the error's name, message and code, where it came from, and the request. */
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
  if (msg) parts.push(msg)
  if (err) {
    const name = typeof err.name === 'string' && err.name !== 'Error' ? err.name : typeof err.type === 'string' && err.type !== 'Error' ? err.type : ''
    // What a failed query was given goes before anything else is done with it: it can be a message's text
    const message = String(err.message).replace(/\n\s*params: [\s\S]*$/, ' params: ‹values›')
    if (!msg || !msg.includes(message)) parts.push(`${name ? `${name}: ` : ''}${message}`)
    else if (name) parts[0] = `${name}: ${parts[0]}`
    if (typeof err.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(err.code)) parts.push(`(${err.code})`)
    // What caused it, when it says (drizzle's DrizzleQueryError wraps Postgres's own error, which says what went wrong)
    const cause = (err as { cause?: unknown }).cause
    if (isErrorLike(cause) && String(cause.message) !== message) {
      const code = typeof cause.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(cause.code) ? ` (${cause.code})` : ''
      parts.push(`caused by: ${String(cause.message).replace(/\n\s*params: [\s\S]*$/, ' params: ‹values›')}${code}`)
    }
    const at = whereFrom(err.stack)
    if (at) parts.push(`at ${at}`)
  }
  const req = obj?.req as { method?: unknown; url?: unknown } | undefined
  if (req && typeof req.method === 'string' && typeof req.url === 'string') parts.push(`· ${req.method} ${req.url.split('?')[0]}`)
  return parts.join(' ').replace(/\s*\n\s*/g, ' ') || 'An error with no message'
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

// What a failed query was given (drizzle's "params: …" after its query), in a message or a stack: up to the stack's
// first frame, or to the end. Taken first: cleanLine's own rule would take a stack's frames with it.
const PARAMS = /\n?[ \t]*params: [\s\S]*?(?=\n\s+at |$)/
const withoutParams = (text: string) => text.replace(PARAMS, ' params: ‹values›')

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

function cleanValue(v: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof v === 'string') return cleanText(withoutParams(v))
  if (!v || typeof v !== 'object') return v
  if (seen.has(v) || depth > DEEPEST) return '[…]'
  if (isErrorLike(v)) return serialize(v, seen, depth)
  seen.add(v)
  if (ArrayBuffer.isView(v)) return `[${v.byteLength} bytes]`
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => cleanValue(x, seen, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) if (!DROP.has(k)) out[k] = cleanValue(x, seen, depth + 1)
  return out
}

function serialize(err: ErrorLike, seen: WeakSet<object>, depth: number): Record<string, unknown> {
  seen.add(err)
  const e = err as Record<string, unknown>
  const named = typeof e.constructor === 'function' && e.constructor !== Object ? (e.constructor as { name?: string }).name : ''
  const type = named || String(e.name ?? 'Error')
  if (isMailError(e)) return { type, ...mailFailure(err) }
  const own = String(err.message)
  const message = cleanText(withoutParams(own))
  let stack = typeof err.stack === 'string' ? err.stack : ''
  // The stack starts with the message: cleaned the same way, so its frames stay
  if (own && stack.includes(own)) stack = stack.split(own).join(message)
  const out: Record<string, unknown> = { type, message, ...(stack && { stack: cleanText(withoutParams(stack)) }) }
  if (Array.isArray(e.errors)) out.aggregateErrors = e.errors.slice(0, 20).map((x) => cleanValue(x, seen, depth + 1))
  for (const key in e) if (!(key in out) && !DROP.has(key) && key !== 'errors') out[key] = cleanValue(e[key], seen, depth + 1)
  // What caused it (drizzle's DrizzleQueryError wraps Postgres's own error), not an own field pino would list
  if (!('cause' in out) && isErrorLike(e.cause)) out.cause = cleanValue(e.cause, seen, depth + 1)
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
  return isErrorLike(err) ? serialize(err, new WeakSet(), 0) : err
}

/** Any value cleaned as errForLog cleans an error's fields (Better Auth's log, which prints what it's given). */
export function cleanForLog(value: unknown) {
  return cleanValue(value, new WeakSet(), 0)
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
  for (let i = at; i < out.length; i++) if (typeof out[i] === 'string') out[i] = cleanLine(withoutParams(out[i] as string))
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
